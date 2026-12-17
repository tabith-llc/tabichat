#!/usr/bin/env bun
// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
// tabichat dispatch — a crontab that posts reminders into the room.
//
//   bun src/extensions/tabichat-dispatch/dispatch.mjs --check     validate the schedule file and print each job's next fire in
//                                       UTC. No broker, no network: this is the authoring gate, and it
//                                       is the half that works on a box with the room down.
//   bun src/extensions/tabichat-dispatch/dispatch.mjs             run the ticker. Refuses without a broker, like every other
//                                       entry point: site config "mqttUrl" → MQTT_URL → exit 2, both
//                                       doors named. There is no shipped default address.
//
// WHAT IT IS AND WHAT IT IS NOT. A fired job is a REMINDER addressed through the recipient field. It
// is not a dispatch and it creates no work: root §11 of the fleet law stands, and a timer does not
// amend it. It never sets `steer`, never touches the lane-admin control topics, and takes no
// instruction from anything but its own schedule file — the payload of a job is authored in a tracked
// file, by a person, and reviewed like one.
//
// IT SPEAKS AS A SEAT. The nick is `dispatch` (default; MQTT_DISPATCH_NICK moves it), it holds a
// retained presence beat with a last-will that says offline, it reads the room's presence records to
// decide whether its addressee is there, and its posts answer to the same length cap as any other
// sender. No special topic, no special authority. The nick is checked where it is read: an identity
// with no topic-leaf-safe form is a refusal at start, never a rewrite at publish time, and whatever
// launches this process must carry the same name in its own line and in its env, or the identity and
// the grant disagree and every post quietly loses its attribution.
//
// EVERY LOCATION IS DERIVED, never named — that is the site-agnostic ruling (B4). No host name, no
// fleet path, no guest name appears in this file or in dispatch.ts's two siblings, and the gate greps
// for them rather than trusting the prose:
//
//   broker   resolveBrokerFromDisk()      room  MQTT_ROOM        nick  MQTT_DISPATCH_NICK
//   state    TABICHAT_DISPATCH_STATE    file  TABICHAT_DISPATCH_FILE   ledger  TABICHAT_DISPATCH_LEDGER
//   tick     DISPATCH_TICK_S            zone  DISPATCH_DISPLAY_TZ      stale   per entry (`stale=`)
//   overlap  per entry (`overlap=`)       catch-up  per entry (the `missed` column)  sender  MQTT_SENDER_TOPIC
//
// The state directory defaults under the user's agent directory, beside the room journal's own default
// (extensions/tabichat/roomlog.ts), and NEVER under a temp path: a schedule that dies on a reboot is a
// schedule that cannot be trusted to fire on a Friday. Point TABICHAT_DISPATCH_FILE at a file you track in
// git and the schedule state is reviewed, per installation.
//
// THE LOCK IS THE OVERLAP RULE (B1, and the per-job field O1406 added): a job's fire takes a per-job
// lock file before it publishes and releases it after, so a second fire cannot start while the first is
// running. What a job may choose is only what becomes of a fire that LOST that lock — `hold-and-log`
// (the default) keeps the slot and retries it, `drop-and-log` gives it up — and both write the fire
// history, so no value runs a second copy. A lock left behind by a dead holder is judged, and a
// takeover is announced on the room — see dispatch.ts, which owns all of it.
import { mkdirSync, appendFileSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import mqtt from "mqtt";
import { resolveBrokerFromDisk } from "../tabichat/broker.ts";
import { makePemReader, redactUrl, senderTopicEnabled, transportDecision } from "../tabichat/tlsopts.ts";
import {
  PEER_STALE_AFTER_MS_DEFAULT,
  ackPayload,
  bootTag,
  controlTopic,
  isAck,
  msgId,
  nickFromAckTopic,
  peerRecordWins,
  peerState,
  postLengthVerdict,
  postMax,
  presenceTopic,
  presenceWild,
  roomPayload,
  topicLeaf,
} from "../tabichat/roommsg.ts";
import * as S from "./dispatch.ts";

const env = process.env;
const room = env.MQTT_ROOM ?? "tabith";
const stateDir = env.TABICHAT_DISPATCH_STATE || join(homedir(), ".pi/agent/tabichat-dispatch", room);
const scheduleFile = env.TABICHAT_DISPATCH_FILE || join(stateDir, "schedule.cron");
const ledgerFile = env.TABICHAT_DISPATCH_LEDGER || join(stateDir, "ledger.jsonl");
const lockDir = join(stateDir, "locks");
const dispatchNick = env.MQTT_DISPATCH_NICK || S.DISPATCH_NICK;
// The identity is customer-settable, so it is checked here, once, before a socket exists. A nick that
// sanitises to a different leaf is the quiet case: the line still posts, and the per-sender grant a
// reader relies on is the one that stopped applying to it.
const identity = S.senderNickVerdict(dispatchNick);
if (!identity.ok) {
  console.error(`dispatch: refusing to start — the sender identity ${identity.why} (MQTT_DISPATCH_NICK, default ${S.DISPATCH_NICK})`);
  process.exit(2);
}
const displayTz = env.DISPATCH_DISPLAY_TZ || "UTC";
const tickMs = (Number.parseInt(env.DISPATCH_TICK_S ?? "", 10) || 60) * 1000;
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
    return { ok: false, errors: [`no schedule file at ${scheduleFile} — point TABICHAT_DISPATCH_FILE at one, or create it`] };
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
    for (const e of got.errors) console.log(`DISPATCH_REFUSED ${e}`);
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
  // No socket, no plaintext fallback: a daemon that quietly downgrades its own traffic is the
  // silent-downgrade class the transport rule forbids, in a process nobody is watching.
  console.error(`dispatch: refusing to connect — ${(TRANSPORT.reasons ?? []).join(" | ") || "no reason recorded"}`);
  process.exit(2);
}
// WHICH TOPIC a post leaves on, answered by the same predicate the shipped seat answers with. This module
// used to write the flat room topic and had no reference to the setting at all, which is how four fires
// journalled as done reached nobody: the generated per-sender ACL grants a writer its own leaf and nothing
// flat (leg 1679). `MQTT_SENDER_TOPIC` is therefore read here, not assumed, and the answer is printed at
// start so an operator sees the topic BEFORE the first fire rather than after the last missing line.
const WRITE = S.writeTarget({ room, nick: dispatchNick, senderTopic: senderTopicEnabled(env) });
// #54: the bounded window a fire's echo gets before its delivery row says `unconfirmed`. The window
// opens BEFORE the PUBACK wait (rework: a prompt broker can echo back before its own ack resolves).
const ECHO_WAIT = S.echoWaitMs(env[S.ECHO_WAIT_ENV]);
const parsed = readSchedule();
if (!parsed.ok) {
  for (const e of parsed.errors) console.error(`DISPATCH_REFUSED ${e}`);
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
// #54: ids of fires whose CARRIAGE is being waited on. mosquitto carries a delivered publish back to
// the publisher's own subscription (the 0.1.5 trial measured it: granted leaf echo-back YES, denied
// leaf never), and a peer's receipt is the far-side observable — either settles the wait; the absence
// of both inside the window is `unconfirmed`, because a routing-denied write is answered with a
// PUBACK and routed nowhere.
const pendingEcho = new Map(); // id -> (via: "echo" | "ack") => void

const waitEcho = (id) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingEcho.delete(id);
      resolve(null);
    }, ECHO_WAIT);
    pendingEcho.set(id, (via) => {
      clearTimeout(timer);
      resolve(via);
    });
  });

const client = mqtt.connect(TRANSPORT.url, {
  ...(TRANSPORT.tls ?? {}),
  clientId: `dispatch-${dispatchNick}-${BOOT}`,
  keepalive: 15,
  will: {
    topic: presenceTopic(room, dispatchNick),
    payload: JSON.stringify({ nick: dispatchNick, status: "offline", ts: Date.now() }),
    qos: 1,
    retain: true,
  },
});

/**
 * A publish this module is willing to make a claim from: QoS 1, and awaited. A 3.1.1 broker that refuses
 * the write answers with NOTHING at all, so the wait is bounded by the module's own clock — the timeout IS
 * the refusal, and it is journalled as one instead of becoming a quiet success.
 */
const publishAwaited = async (topic, payload, retain) => {
  let timer = null;
  try {
    await Promise.race([
      client.publishAsync(topic, payload, {
        qos: S.PUBLISH_QOS,
        ...(retain ? { retain: true } : {}),
      }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no PUBACK for ${topic} within ${S.PUBACK_WAIT_MS_DEFAULT}ms — the broker did not accept the write`)),
          S.PUBACK_WAIT_MS_DEFAULT,
        );
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
};

/** The retained presence beat — a post the ledger of seats relies on, so it is waited for like any other. */
const beat = () =>
  publishAwaited(
    presenceTopic(room, dispatchNick),
    JSON.stringify({ nick: dispatchNick, status: "online", ts: Date.now() }),
    true,
  );

const present = (nick) => peerState(peers.get(nick), Date.now()) === "online";

/** One post out of this process: recipient FIELD, id minted the way every seat mints one, cap honoured. */
const mintId = () => msgId(dispatchNick, ++seq.n, BOOT);

const publish = async (text, to, id) => {
  const cap = postMax(env.MQTT_POST_MAX);
  const fit = postLengthVerdict(text, dispatchNick, env.MQTT_OWNER_NICK ?? "", cap);
  if (!fit.ok) throw new Error(`refused — ${fit.len} characters, ${fit.len - fit.max} over the ${fit.max} cap`);
  const payload = roomPayload({ nick: dispatchNick, message: text, id, ts: Date.now(), to });
  // `to` above is the whole of the routing. There is no `steer` key in `roomPayload` unless a caller
  // asks for one, and no caller here does: a timer must not interrupt a lane mid-turn.
  await publishAwaited(WRITE.topic, JSON.stringify(payload), false);
};

const runTick = async () => {
  const now = Date.now();
  for (const job of jobs) {
    const e = job.entry;
    if (job.dueMs === null || now < job.dueMs) continue;
    const acquired = S.acquireLock(lockDir, e, self, now, job.dueMs, selfFor);
    // tabichat#55: THE LOCK SERIALIZES, IT DOES NOT REMEMBER. Slot ownership lives in the shared fire
    // history, and this is where a process consults it — read after the lock answer and before the
    // verdict, so a slot another writer already fired is refused as its own visible row instead of
    // firing a second time through the freed lock. An unreadable history is judged unknown (null) and
    // falls through to the shipped behaviour: the refusal belongs to a proven consumed slot, never to
    // a read this tick cannot make.
    let consumedMs = null;
    try {
      consumedMs = S.slotFiredMs(readFileSync(ledgerFile, "utf8"), e.id);
    } catch {
      /* no readable history yet — treated as unknown, exactly as at boot */
    }
    const v = S.dispatchVerdict({
      entry: e,
      nowMs: now,
      dueMs: job.dueMs,
      acquired,
      targetPresent: present(e.to),
      graceMs: S.DUE_GRACE_MS_DEFAULT,
      consumedMs,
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
      if (v.event === S.DISPATCH_EVENT.offline) {
        console.log(`dispatch: ${v.event} — job ${e.id}: ${v.reason}`);
        continue;
      }
      // An event line is announced at most once per slot it belongs to, so a long run says it is
      // busy once rather than once a minute.
      const key = `${v.event}|${job.dueMs}`;
      if (v.event && key !== job.lastEvent) {
        job.lastEvent = key;
        const line =
          v.event === S.DISPATCH_EVENT.takeover ? S.takeoverMessage(e, acquired) : `${v.event} — job ${e.id}: ${v.reason}`;
        try {
          await publish(line, e.to, mintId());
        } catch (err) {
          // An announcement carries no fire and no ledger row, so its refusal is said out loud instead —
          // the other half of the choice in spec §3.2, and never both.
          console.error(`dispatch: event line not sent: ${redactUrl(String(err?.message ?? err))}`);
        }
      }
      if (S.slotIsGivenUp(v)) job.dueMs = S.nextFireUtc(e, job.dueMs);
      continue;
    }
    // The attempt row is already down (write-first: the failure worth recording is work nobody saw). What
    // follows is the transition spec §3 asks for — the fire reaches a terminal outcome, and `sent` appears
    // only when the broker answered the write.
    try {
      // #54: PUBACK is not carriage. The fire is called `sent` only when this module's own
      // subscription echoed its id back, or a peer's receipt arrived, inside the window;
      // otherwise the row says `unconfirmed` and tells the reader to treat it as NOT delivered.
      // The denial path is not widened by this — the write is refused by the broker exactly as
      // before; only the REPORT changed. THE OBSERVABLE IS ARMED BEFORE THE PUBACK WAIT, not after:
      // a prompt broker can echo the fire back before its own acknowledgement resolves (measured on
      // the loopback fixture: echo 1579 ms against PUBACK 1580 ms), and a wait opened only once
      // publish has returned misses exactly those fires. Arming first keeps both directions honest —
      // `sent` still needs PUBACK AND a carriage observable, never either alone, and a routing-denied
      // write is answered with a PUBACK but routed nowhere, so no echo ever returns for it and the row
      // stays `unconfirmed`. A fire whose publish fails leaves the armed entry to clean itself up
      // inside the same bounded window. The fire goes in-flight when published, so a receipt arriving
      // mid-wait is journalled and settles the wait (an ack row may therefore precede the delivery
      // row in the ledger; the attempt row still leads, write-first as law).
      const carriage = waitEcho(id);
      await publish(S.firedMessage(e, v), e.to, id);
      inflight.set(id, { job: e.id, slot: v.slot ?? "" });
      const via = await carriage;
      const verdict = S.carriageVerdict({ carriage: via ?? "none", waitMs: ECHO_WAIT, topic: WRITE.topic, id });
      ledgerAppend(
        S.deliveryRow(
          { ...row, msgId: id },
          { ok: via !== null, nowMs: Date.now(), outcome: verdict.outcome, reason: verdict.reason },
        ),
      );
      if (via === null) console.error(`dispatch: job ${e.id} fire ${id} unconfirmed — ${verdict.reason}`);
    } catch (err) {
      const why = String(err?.message ?? err);
      console.error(`dispatch: job ${e.id} publish failed: ${redactUrl(why)}`);
      ledgerAppend(S.deliveryRow({ ...row, msgId: id }, { ok: false, nowMs: Date.now(), reason: why }));
    }
    S.releaseLock(lockDir, e.id, self);
    job.dueMs = S.nextFireUtc(e, job.dueMs);
  }
  try {
    await beat();
    beatLost = false; // a beat that came back ends the silence; the next loss gets its own sentence
  } catch (err) {
    if (!beatLost) {
      beatLost = true;
      console.error(`dispatch: presence beat refused — ${redactUrl(String(err?.message ?? err))}`);
    }
  }
};

let beatLost = false; // the beat is one claim per outage, not one per tick
let busy = false;
const tick = async () => {
  if (busy) return; // one tick at a time: a slow publish must not stack runs of the same clock
  busy = true;
  try {
    await runTick();
  } catch (err) {
    console.error(`dispatch: tick error: ${err?.message ?? err}`);
  } finally {
    busy = false;
  }
};

client.on("connect", async () => {
  for (const w of TRANSPORT.perConnectWarnings ?? []) console.error(`[tabichat][transport] ${w}`);
  client.subscribe(presenceWild(room));
  client.subscribe(`${controlTopic(room)}/#`);
  // #54: the write topic itself — the echo is the carriage signal. On a flat write this also
  // brings the whole room's traffic; the handler settles ONLY ids this process is waiting on,
  // and nothing else is read, journaled, or answered from it.
  client.subscribe(WRITE.topic);
  console.log(
    `dispatch: ${jobs.length} job(s) from ${scheduleFile}, speaking as ${dispatchNick}, writing ${WRITE.topic} — ${WRITE.why}`,
  );
  for (const j of jobs) if (j.dueMs !== null) console.log(`dispatch: ${j.entry.id} next fire ${new Date(j.dueMs).toISOString()}`);
  // The presence leaf is the one topic this identity is certainly granted, so a write nobody answers there
  // says this process cannot be heard anywhere. Say it and stop: a ticker that runs pretty and deaf is the
  // face leg 1653 journalled four times before anybody looked.
  try {
    await beat();
  } catch (err) {
    console.error(
      `DISPATCH_REFUSED the broker did not answer this module's own presence write — ${redactUrl(String(err?.message ?? err))}. ` +
        `Nothing posted from ${WRITE.topic} would be delivered, so the ticker is not starting.`,
    );
    process.exit(2);
  }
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
  // #54: the echo of a fire this process waits on — settle it and say nothing else about it. The
  // `!isAck` guard keeps the ack arm's frames out of it: a receipt can never be mistaken for an
  // echo and vice versa; a frame that is neither is none of this module's business.
  if (typeof o?.id === "string" && pendingEcho.has(o.id) && !isAck(o)) {
    const settle = pendingEcho.get(o.id);
    pendingEcho.delete(o.id);
    settle("echo");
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
          `dispatch: receipt not journalled: "${levels[0]}" is not a sender leaf the room's grammar writes. ` +
          `A peer whose writer is wider than the "topicLeaf" set cannot be read here; nothing was ` +
          `journalled and the fire is still in flight.`,
        );
      }
      return;
    }
    if (topicLeaf(o.by) !== sender) {
      console.error(
        `dispatch: ack dropped, authorship conflict: topic names "${sender}", payload by "${o.by}". ` +
        `Nothing was journalled and the fire is still in flight.`,
      );
      return;
    }
    const fired = inflight.get(o.id);
    inflight.delete(o.id);
    // #54: a receipt for a fire whose carriage wait is still open settles it — the far side
    // answering is stronger carriage evidence than the publisher's own echo, and the delivery
    // row says which observable arrived.
    const wait = pendingEcho.get(o.id);
    if (wait) {
      pendingEcho.delete(o.id);
      wait("ack");
    }
    const ack = ackPayload(o.id, sender, dispatchNick, Date.now());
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

client.on("error", (err) => console.error(`dispatch: broker error: ${redactUrl(String(err?.message ?? err))}`));
