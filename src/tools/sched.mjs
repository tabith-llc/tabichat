#!/usr/bin/env bun
// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
// tabichat scheduler — a crontab that posts reminders into the room.
//
//   bun src/tools/sched.mjs --check     validate the schedule file and print each job's next fire in
//                                       UTC. No broker, no network: this is the authoring gate, and it
//                                       is the half that works on a box with the room down.
//   bun src/tools/sched.mjs             run the ticker. Refuses without a broker, like every other
//                                       entry point: site config "mqttUrl" → MQTT_URL → exit 2, both
//                                       doors named. There is no shipped default address.
//
// WHAT IT IS AND WHAT IT IS NOT. A fired job is a REMINDER addressed through the recipient field. It
// is not a dispatch and it creates no work: root §11 of the fleet law stands, and a timer does not
// amend it. It never sets `steer`, never touches the lane-admin control topics, and takes no
// instruction from anything but its own schedule file — the payload of a job is authored in a tracked
// file, by a person, and reviewed like one.
//
// IT SPEAKS AS A SEAT. The nick is `dispatch` (default; MQTT_SCHED_NICK moves it), it holds a
// retained presence beat with a last-will that says offline, it reads the room's presence records to
// decide whether its addressee is there, and its posts answer to the same length cap as any other
// sender. No special topic, no special authority. The nick is checked where it is read: an identity
// with no topic-leaf-safe form is a refusal at start, never a rewrite at publish time, and whatever
// launches this process must carry the same name in its own line and in its env, or the identity and
// the grant disagree and every post quietly loses its attribution.
//
// EVERY LOCATION IS DERIVED, never named — that is the site-agnostic ruling (B4). No host name, no
// fleet path, no guest name appears in this file or in sched.mjs's two siblings, and the gate greps
// for them rather than trusting the prose:
//
//   broker   resolveBrokerFromDisk()      room  MQTT_ROOM        nick  MQTT_SCHED_NICK
//   state    TABICHAT_SCHED_STATE         file  TABICHAT_SCHED_FILE      ledger  TABICHAT_SCHED_LEDGER
//   tick     SCHED_TICK_S                 zone  SCHED_DISPLAY_TZ         stale   per entry (`stale=`)
//   overlap  per entry (`overlap=`)       catch-up  per entry (the `missed` column)  sender  MQTT_SENDER_TOPIC
//
// The state directory defaults under the user's agent directory, beside the room journal's own default
// (extensions/tabichat/roomlog.ts), and NEVER under a temp path: a schedule that dies on a reboot is a
// schedule that cannot be trusted to fire on a Friday. Point TABICHAT_SCHED_FILE at a file you track in
// git and the schedule state is reviewed, per installation.
//
// THE LOCK IS THE OVERLAP RULE (B1, and the per-job field O1406 added): a job's fire takes a per-job
// lock file before it publishes and releases it after, so a second fire cannot start while the first is
// running. What a job may choose is only what becomes of a fire that LOST that lock — `hold-and-log`
// (the default) keeps the slot and retries it, `drop-and-log` gives it up — and both write the fire
// history, so no value runs a second copy. A lock left behind by a dead holder is judged, and a
// takeover is announced on the room — see sched.ts, which owns all of it.
import { mkdirSync, appendFileSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import mqtt from "mqtt";
import { resolveBrokerFromDisk } from "../extensions/tabichat/broker.ts";
import { makePemReader, redactUrl, senderTopicEnabled, transportDecision } from "../extensions/tabichat/tlsopts.ts";
import {
  PEER_STALE_AFTER_MS_DEFAULT,
  ackPayload,
  bootTag,
  controlTopic,
  isAck,
  msgId,
  msgTopic,
  nickFromAckTopic,
  peerRecordWins,
  peerState,
  postLengthVerdict,
  postMax,
  presenceTopic,
  presenceWild,
  roomPayload,
  topicLeaf,
} from "../extensions/tabichat/roommsg.ts";
import * as S from "./sched.ts";

const env = process.env;
const room = env.MQTT_ROOM ?? "tabith";
const stateDir = env.TABICHAT_SCHED_STATE || join(homedir(), ".pi/agent/tabichat-scheduler", room);
const scheduleFile = env.TABICHAT_SCHED_FILE || join(stateDir, "schedule.cron");
const ledgerFile = env.TABICHAT_SCHED_LEDGER || join(stateDir, "ledger.jsonl");
const lockDir = join(stateDir, "locks");
const schedNick = env.MQTT_SCHED_NICK || S.SCHEDULER_NICK;
// The identity is customer-settable, so it is checked here, once, before a socket exists. A nick that
// sanitises to a different leaf is the quiet case: the line still posts, and the per-sender grant a
// reader relies on is the one that stopped applying to it.
const identity = S.senderNickVerdict(schedNick);
if (!identity.ok) {
  console.error(`sched: refusing to start — the sender identity ${identity.why} (MQTT_SCHED_NICK, default ${S.SCHEDULER_NICK})`);
  process.exit(2);
}
// The write arm is the room's own rule, not a scheduler rule. With MQTT_SENDER_TOPIC=1 this process
// writes only chat/<room>/msg/<its own nick> — the leaf its certificate is granted — so a reader takes
// the author from the topic rather than from a string typed into a payload. Default off, like every
// other entry point, because a sender that writes there alone goes unread by clients that have not
// migrated.
const SENDER_TOPIC = senderTopicEnabled(env);
const displayTz = env.SCHED_DISPLAY_TZ || "UTC";
const tickMs = (Number.parseInt(env.SCHED_TICK_S ?? "", 10) || 60) * 1000;
const seq = { n: 0 };
const BOOT = bootTag();
const self = { boot: BOOT, pid: process.pid };
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM"; // it is there and it is not ours
  }
};
const selfFor = { boot: BOOT, pidAlive };

const readSchedule = () => {
  if (!existsSync(scheduleFile))
    return { ok: false, errors: [`no schedule file at ${scheduleFile} — point TABICHAT_SCHED_FILE at one, or create it`] };
  return S.parseSchedule(readFileSync(scheduleFile, "utf8"));
};

const ledgerAppend = (row) => {
  mkdirSync(stateDir, { recursive: true });
  appendFileSync(ledgerFile, `${S.ledgerLine(row)}\n`);
};

// ─── --check: the authoring gate, offline ──────────────────────────────────────────────────────
// A configuration error must fail loudly at authoring rather than default quietly at fire time, so
// this path is the load-time refusal with a non-zero exit, and the confirmation line is the converted
// UTC value the author is meant to see before they walk away from the edit.
if (process.argv.includes("--check")) {
  const got = readSchedule();
  if (!got.ok) {
    for (const e of got.errors) console.log(`SCHED_REFUSED ${e}`);
    process.exit(2);
  }
  const now = Date.now();
  for (const e of got.entries) console.log(S.authorConfirm(e, now, displayTz));
  console.log(`${got.entries.length} job(s) accepted from ${scheduleFile}`);
  process.exit(0);
}

// ─── the ticker ────────────────────────────────────────────────────────────────────────────────
const broker = resolveBrokerFromDisk();
if (!broker.ok) {
  console.error(broker.message);
  process.exit(2);
}
const TRANSPORT = transportDecision(broker.url, env, makePemReader((path) => readFileSync(path, "utf8")));
if (TRANSPORT.mode === "refuse") {
  // No socket, no plaintext fallback: a scheduler that quietly downgrades its own traffic is the
  // silent-downgrade class the transport rule forbids, in a process nobody is watching.
  console.error(`sched: refusing to connect — ${(TRANSPORT.reasons ?? []).join(" | ") || "no reason recorded"}`);
  process.exit(2);
}
const parsed = readSchedule();
if (!parsed.ok) {
  for (const e of parsed.errors) console.error(`SCHED_REFUSED ${e}`);
  process.exit(2);
}
mkdirSync(lockDir, { recursive: true });

// Per-job clock. `dueMs` is the next slot the job is owed; it survives a fire by moving past the slot
// it filled, and it survives a reboot by being re-derived from the ledger's own history, so a box that
// slept through Friday answers once according to its entry's missed-fire setting and not twice.
const jobs = parsed.entries.map((entry) => {
  let anchor = null;
  try {
    anchor = S.lastSlotMs(readFileSync(ledgerFile, "utf8"), entry.id);
  } catch {
    /* no history yet */
  }
  return { entry, dueMs: S.nextFireUtc(entry, anchor ?? Date.now()), lastEvent: "" };
});

const peers = new Map();
const inflight = new Map(); // message id -> { job, slot }, so an ack can be journalled against its fire

const client = mqtt.connect(TRANSPORT.url, {
  ...(TRANSPORT.tls ?? {}),
  clientId: `sched-${schedNick}-${BOOT}`,
  keepalive: 15,
  will: {
    topic: presenceTopic(room, schedNick),
    payload: JSON.stringify({ nick: schedNick, status: "offline", ts: Date.now() }),
    qos: 1,
    retain: true,
  },
});

const beat = () =>
  client.publish(presenceTopic(room, schedNick), JSON.stringify({ nick: schedNick, status: "online", ts: Date.now() }), {
    retain: true,
  });

const present = (nick) => peerState(peers.get(nick), Date.now()) === "online";

/** One post out of this process: recipient FIELD, id minted the way every seat mints one, cap honoured. */
const mintId = () => msgId(schedNick, ++seq.n, BOOT);

const publish = async (text, to, id) => {
  const cap = postMax(env.MQTT_POST_MAX);
  const fit = postLengthVerdict(text, schedNick, env.MQTT_OWNER_NICK ?? "", cap);
  if (!fit.ok) throw new Error(`refused — ${fit.len} characters, ${fit.len - fit.max} over the ${fit.max} cap`);
  const payload = roomPayload({ nick: schedNick, message: text, id, ts: Date.now(), to });
  // `to` above is the whole of the routing. There is no `steer` key in `roomPayload` unless a caller
  // asks for one, and no caller here does: a timer must not interrupt a lane mid-turn.
  await client.publishAsync(SENDER_TOPIC ? msgTopic(room, schedNick) : `chat/${room}`, JSON.stringify(payload));
};

const runTick = async () => {
  const now = Date.now();
  for (const job of jobs) {
    const e = job.entry;
    if (job.dueMs === null || now < job.dueMs) continue;
    const acquired = S.acquireLock(lockDir, e, self, now, job.dueMs, selfFor);
    const v = S.schedVerdict({
      entry: e,
      nowMs: now,
      dueMs: job.dueMs,
      acquired,
      targetPresent: present(e.to),
      graceMs: S.DUE_GRACE_MS_DEFAULT,
    });
    const silent = v.event === "" && !v.fire;
    if (silent) continue;

    // The ledger record goes down BEFORE the publish: the failure worth recording is work nobody saw.
    const isFire = v.fire;
    const row = S.ledgerRow(e, v, { nowMs: now, present: present(e.to) });
    const id = isFire ? mintId() : "";
    ledgerAppend(isFire ? { ...row, msgId: id } : row);
    if (acquired.kind !== "held" && !isFire) {
      // We hold the lock and we are not doing the work: put it back, or a held tick stops the job.
      S.releaseLock(lockDir, e.id, self);
    }
    if (!isFire) {
      // An offline addressee gets no room line: there is nobody there to read it, and a held message
      // that arrives an hour later reads as a fresh duty. The journal row and the console carry it.
      if (v.event === S.SCHED_EVENT.offline) {
        console.log(`sched: ${v.event} — job ${e.id}: ${v.reason}`);
        continue;
      }
      // An event line is announced at most once per slot it belongs to, so a long run says it is
      // busy once rather than once a minute.
      const key = `${v.event}|${job.dueMs}`;
      if (v.event && key !== job.lastEvent) {
        job.lastEvent = key;
        const line =
          v.event === S.SCHED_EVENT.takeover ? S.takeoverMessage(e, acquired) : `${v.event} — job ${e.id}: ${v.reason}`;
        try {
          await publish(line, e.to, mintId());
        } catch (err) {
          console.error(`sched: event line not sent: ${redactUrl(String(err?.message ?? err))}`);
        }
      }
      if (S.slotIsGivenUp(v)) job.dueMs = S.nextFireUtc(e, job.dueMs);
      continue;
    }
    try {
      await publish(S.firedMessage(e, v), e.to, id);
      inflight.set(id, { job: e.id, slot: v.slot ?? "" });
    } catch (err) {
      console.error(`sched: job ${e.id} publish failed: ${redactUrl(String(err?.message ?? err))}`);
      ledgerAppend({ ...row, outcome: "failed", reason: String(err?.message ?? err).slice(0, 200) });
    }
    S.releaseLock(lockDir, e.id, self);
    job.dueMs = S.nextFireUtc(e, job.dueMs);
  }
  beat();
};

let busy = false;
const tick = async () => {
  if (busy) return; // one tick at a time: a slow publish must not stack runs of the same clock
  busy = true;
  try {
    await runTick();
  } catch (err) {
    console.error(`sched: tick error: ${err?.message ?? err}`);
  } finally {
    busy = false;
  }
};

client.on("connect", () => {
  for (const w of TRANSPORT.perConnectWarnings ?? []) console.error(`[tabichat][transport] ${w}`);
  client.subscribe(presenceWild(room));
  client.subscribe(`${controlTopic(room)}/#`);
  console.log(
    `sched: ${jobs.length} job(s) from ${scheduleFile}, speaking as ${schedNick} on ` +
      `${SENDER_TOPIC ? `chat/${room}/msg/${identity.nick}` : `chat/${room}`} (sender topic: ${SENDER_TOPIC ? "per-nick" : "flat"})`,
  );
  for (const j of jobs) if (j.dueMs !== null) console.log(`sched: ${j.entry.id} next fire ${new Date(j.dueMs).toISOString()}`);
  beat();
  tick();
  setInterval(tick, tickMs);
});

client.on("message", (topic, payload) => {
  let o;
  try {
    o = JSON.parse(payload.toString());
  } catch {
    return;
  }
  if (topic.startsWith(`chat/${room}/presence/`) && o?.nick) {
    peers.set(o.nick, peerRecordWins(peers.get(o.nick), o) ? o : peers.get(o.nick));
    return;
  }
  if (isAck(o) && inflight.has(o.id)) {
    // AUTHORSHIP IS THE TOPIC LEAF, never the payload. `ackTopic`'s own note calls a receipt that does
    // not carry its writer "the forgery-addressable topic this change exists to remove", and the seat
    // already applies that rule to the two other shapes it reads (`index.ts`, `nickFromHistTopic` and
    // `nickFromMsgTopic`: the leaf is "what the broker's ACL let that certificate write"). So: read the
    // sender off the topic, and a payload that names anybody else is dropped and said out loud — the
    // fire stays in flight, which is the truth, because nobody acknowledged it.
    // The FLAT copy of a receipt (`index.ts` publishes `_ctl` and `_ctl/<nick>/<id>`) has no sender to
    // read, so it attests nothing and the per-sender copy is the one that journals. For an honest lane
    // the journalled row is unchanged: `sender` equals the `by` it would have taken from the payload.
    const sender = nickFromAckTopic(topic, room);
    if (!sender) {
      // Two different silences live here, and only one of them is correct. Every honest ack arrives
      // TWICE (`index.ts` publishes the flat `_ctl` copy and the pinned `_ctl/<sender>/<id>` copy), and
      // the flat one has no sender to read — that copy is not a miss, so it returns quietly exactly as
      // the tail board returns for a topic that is not a board (`index.ts:2194`). A two-level topic
      // whose sender level does not parse IS a miss: it is a peer whose writer is wider than the room's
      // leaf grammar, and a receipt nobody can read must not look like no receipt at all.
      const under = topic.startsWith(`${controlTopic(room)}/`)
        ? topic.slice(controlTopic(room).length + 1) : "";
      const levels = under ? under.split("/") : [];
      if (levels.length === 2) {
        console.error(
          `sched: receipt not journalled: "${levels[0]}" is not a sender leaf the room's grammar writes. ` +
          `A peer whose writer is wider than the "topicLeaf" set cannot be read here; nothing was ` +
          `journalled and the fire is still in flight.`,
        );
      }
      return;
    }
    if (topicLeaf(o.by) !== sender) {
      console.error(
        `sched: ack dropped, authorship conflict: topic names "${sender}", payload by "${o.by}". ` +
        `Nothing was journalled and the fire is still in flight.`,
      );
      return;
    }
    const fired = inflight.get(o.id);
    inflight.delete(o.id);
    const ack = ackPayload(o.id, sender, schedNick, Date.now());
    ledgerAppend({
      utc: new Date(ack.ts).toISOString(),
      job: fired.job,
      slot: fired.slot,
      outcome: "acked",
      reason: `${ack.by} received it`,
      msgId: ack.id,
      to: ack.by,
      present: "yes",
    });
  }
});

client.on("error", (err) => console.error(`sched: broker error: ${redactUrl(String(err?.message ?? err))}`));
