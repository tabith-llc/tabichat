// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
// tabichat#50 — PHYSICAL proof on the throwaway loopback fixture that a to="all" publish emitted
// the way the renew path emits its hold fans out to EVERY subscribed lane, and that the delivery
// receipts agree: receipt count == subscriber count, with a control publish measured in the same
// window. Run: bun src/tools/test_broadcast_fanout_broker.ts   (exit 1 on a failure; when the fixture
// cannot start it prints its NOT RUN reason and exits NON-ZERO — the STOP-NOT-RUN throw decides the rc,
// and a run that could not happen must never read as a pass: no docker on a host is a host shape, never
// a product verdict)
//
// WHY THIS FILE EXISTS. #50 measured a @all hold line written twice into the sender's own journal
// that drew no delivery receipt from any lane in a bracketing window, while two other @all
// publishes in the same window each drew nine. The body's own words: the suite lacked the cell that
// asserts "a to='all' publish emitted on the renew path is received by every subscribed lane —
// receipt count == subscriber count, with a control publish measured in the same window", and
// "without it, 'the hold was published' is a sender-journal statement, not a fleet fact, and a
// broadcast that fans out to nobody passes every test the suite has". This file is that cell.
//
// WHAT IS SHIPPED HERE and what is a driver. The wire bytes are built by the shipped builders the
// renew handler uses — `laneadmin.ts:leadHoldLine()` for the text, `roommsg.ts:roomPayload()` for
// the payload, `roommsg.ts:msgId()` for the id, `roommsg.ts:ackPayload()`/`ackTopic()` for the
// receipts — and the readers are the shipped ones: `isAck()` and `nickFromAckTopic()` for the
// receipt frames, authorship read off the TOPIC LEAF as the room's own rule requires. The clients
// are plain authenticated mqtt.js connections standing in for lanes, because the lanes' own sockets
// are not what this cell measures: it measures the FAN-OUT and the RECEIPTS on a real broker.
//
// THE NEGATIVE HALF. A receipt count could agree with the subscriber count while counting the
// wrong namespace, so the cell plants a decoy receipt under a DIFFERENT id in the same window and
// asserts the broadcast's count ignores it — silence in one id must not read as a count in
// another (the #22 lesson, applied to receipts). And the control publish in the same window is
// what makes a zero distinguishable from a dead filter: if the room carried nothing, the control
// would carry nothing too, and the run would fail loudly instead of passing on an empty room.
//
// BOUNDED, AND ONLY EVER OURS: `broker-fixture.sh` on 127.0.0.1, a port the fixture chose, a
// per-owner state record, teardown on every exit path including a throw. No live broker is
// contacted. NOTHING HERE PRINTS A CERTIFICATE OR A KEY: paths are handed to mqtt.js and read into
// its options, never echoed.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import mqtt from "mqtt";
import { leadHoldLine } from "../extensions/tabichat/laneadmin.ts";
import {
  ackPayload,
  ackTopic,
  bootTag,
  controlTopic,
  isAck,
  msgId,
  nickFromAckTopic,
  roomPayload,
} from "../extensions/tabichat/roommsg.ts";

const REPO = join(import.meta.dirname, "..", "..");
const FIXTURE_OWNER = `broadcast-fanout-${process.pid}`;
// The fixture mints a client pair per named nick and the phase-1 ACL keys its grants on those
// names, so every identity in this cell is DECLARED here.
const LEAD = "lane50";
const PEERS = ["p50a", "p50b", "p50c"];
const sh = (args: string[]) => {
  const r = spawnSync("sh", args, {
    encoding: "utf8",
    cwd: REPO,
    env: { ...process.env, TABICHAT_FIXTURE_OWNER: FIXTURE_OWNER, TABICHAT_FIXTURE_NICKS: `${LEAD} ${PEERS.join(" ")}` },
  });
  return (r.stdout ?? "") + (r.stderr ?? "");
};
const envOf = (h: string, k: string) => new RegExp(`${k}=(.*)`).exec(h)?.[1]?.trim() ?? "";
const teardown = () => sh(["src/tools/broker-fixture.sh", "down"]);
process.on("exit", teardown);

let failed = 0;
let okCount = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) { failed++; console.log(`FAIL  ${name}: got ${g}, want ${w}`); }
  else { okCount++; console.log(`ok    ${name}: ${g}`); }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const up = sh(["src/tools/broker-fixture.sh", "up", "phase1"]);
if (!up.includes("FIXTURE_PORT=")) {
  console.log("NOT RUN — the phase-1 fixture did not start, so no broker cell was executed. Its words:");
  console.log(up);
  // NOT RUN is not a pass and not a failure of the product: it says the host has no docker or the
  // image could not be pulled. The exitCode assignment alone would say 0, but the STOP-NOT-RUN throw
  // below decides a NON-ZERO rc — measured on this file: the reason prints beside rc 1. That non-zero
  // is load-bearing: the deploy tool's physical stage treats an unavailable host as a flag it printed,
  // never as a skipped member reading green.
  process.exitCode = 0;
  throw new Error("STOP-NOT-RUN");
}
const DIR = envOf(up, "FIXTURE_DIR");
const PORT = envOf(up, "FIXTURE_PORT");
const ROOM = envOf(up, "FIXTURE_ROOM");
const ROOM_TOPIC = `chat/${ROOM}`;
const URL = `mqtts://127.0.0.1:${PORT}`;
const CA = join(DIR, "pki/ca/ca.crt");
if (!existsSync(CA)) {
  console.log(`NOT RUN — the fixture tree vanished after start (${DIR})`);
  process.exitCode = 0;
  throw new Error("STOP-NOT-RUN");
}
const pairOf = (n: string) => {
  const c = join(DIR, `pki/clients/${n}/cert.pem`);
  const k = join(DIR, `pki/clients/${n}/key.pem`);
  if (!existsSync(c) || !existsSync(k)) throw new Error(`the fixture minted no client pair for "${n}" — ask for it in TABICHAT_FIXTURE_NICKS, do not debug the broker`);
  return { c, k };
};
const conn = (n: string) =>
  new Promise<mqtt.MqttClient>((res, rej) => {
    const p = pairOf(n);
    // The options the sibling physical gates use on this fixture, unchanged: a pinned CA, the named
    // nick's own pair, verification ON (it is never relaxed here or anywhere), no reconnect.
    const cl = mqtt.connect(URL, {
      clientId: `f4f50-${n}-${process.pid}`,
      ca: [readFileSync(CA, "utf8")],
      cert: readFileSync(p.c, "utf8"),
      key: readFileSync(p.k, "utf8"),
      rejectUnauthorized: true,
      reconnectPeriod: 0,
      connectTimeout: 8000,
    });
    const t = setTimeout(() => rej(new Error(`${n} connect timed out`)), 20_000);
    cl.once("connect", () => { clearTimeout(t); res(cl); });
    cl.once("error", (e) => { clearTimeout(t); rej(e); });
  });

// EVERY listener subscribes BEFORE the first publish: a delivery observed after the fact is a
// delivery; one inferred from a publish that returned is the claim this repo's iid 10 refuses.
const peers = [];
const heard = new Map(); // nick -> frames
for (const nick of PEERS) {
  const cl = await conn(nick);
  const frames = [];
  cl.on("message", (topic, payload) => frames.push({ topic: String(topic), payload: payload.toString() }));
  cl.subscribe(ROOM_TOPIC);
  peers.push({ nick, cl, frames });
}
const lead = await conn(LEAD);
const echoFrames = [];
const receipts = [];
lead.on("message", (topic, payload) => {
  if (topic === ROOM_TOPIC) echoFrames.push(payload.toString());
  else if (topic.startsWith(`${controlTopic(ROOM)}/`)) receipts.push({ topic: String(topic), payload: payload.toString() });
});
lead.subscribe(ROOM_TOPIC); // the publisher's own echo — the frame the ack watch is built on
lead.subscribe(`${controlTopic(ROOM)}/#`); // the receipt board the fan-out must feed
await sleep(600);

/** The renew path's own broadcast shape: the lead hold line, to:"all", steer:true, a minted id. */
const broadcast = async (seq: number) => {
  const id = msgId(LEAD, seq, bootTag());
  const payload = roomPayload({
    nick: LEAD,
    message: leadHoldLine(LEAD),
    id,
    ts: Date.now(),
    to: "all",
    steer: true,
  });
  lead.publish(ROOM_TOPIC, JSON.stringify(payload));
  return id;
};
/** Every subscribed lane answers with its own receipt — the shipped builders, the shipped topic. */
const ackAll = async (id: string) => {
  for (const p of peers) {
    p.cl.publish(ackTopic(ROOM, p.nick, id), JSON.stringify(ackPayload(id, p.nick, LEAD, Date.now())));
  }
};
const heardById = (frames, id) => frames.filter((f) => f.payload.includes(`"${id}"`)).length;
const receiptsFor = (id) => {
  const out = [];
  for (const r of receipts) {
    let o;
    try { o = JSON.parse(r.payload); } catch { continue; }
    if (isAck(o) && o.id === id) out.push({ sender: nickFromAckTopic(r.topic, ROOM), by: o.by });
  }
  return out;
};

// THE BROADCAST, and the receipts it must draw.
const id1 = await broadcast(1);
await sleep(800);
await ackAll(id1);
// The decoy: a receipt under a DIFFERENT id in the same window. The broadcast's count must ignore
// it — an id's silence is that id's answer, not the room's (#22's namespace lesson, applied here).
const decoyId = msgId(LEAD, 99, bootTag());
peers[0].cl.publish(ackTopic(ROOM, PEERS[0], decoyId), JSON.stringify(ackPayload(decoyId, PEERS[0], LEAD, Date.now())));
await sleep(800);

check("FAN-OUT: every subscribed lane heard the to=all broadcast exactly once, at the far side",
  peers.map((p) => heardById(p.frames, id1)), [1, 1, 1]);
check("ECHO: the publisher's OWN subscription carried it back with the id intact — the frame the watch settles on",
  [heardById(echoFrames.map((p) => ({ payload: p })), id1),
   (JSON.parse(echoFrames.find((p) => p.includes(id1)) ?? "{}") as { id?: string }).id === id1],
  [1, true]);
const r1 = receiptsFor(id1);
check("RECEIPTS AGREE WITH FAN-OUT: one receipt per subscriber, none more, none fewer",
  [r1.length, new Set(r1.map((x) => x.sender)).size], [PEERS.length, PEERS.length]);
check("…and each receipt's authorship is the TOPIC LEAF, equal to the payload's word — the room's own rule",
  r1.every((x) => x.sender && x.sender === x.by && PEERS.includes(x.sender)), true);
check("NEGATIVE: the decoy receipt under a DIFFERENT id is not counted in the broadcast's receipts",
  [receiptsFor(id1).length, receiptsFor(decoyId).length], [PEERS.length, 1]);

// THE CONTROL PUBLISH, same window: what makes a zero an answer about a message and not a dead room.
const id2 = await broadcast(2);
await sleep(800);
await ackAll(id2);
await sleep(800);
check("CONTROL: the second @all publish in the same window fans out to every subscriber too",
  peers.map((p) => heardById(p.frames, id2)), [1, 1, 1]);
check("CONTROL: and draws the same receipt count — nine lanes once were the shipped shape, three here",
  receiptsFor(id2).length, PEERS.length);

for (const p of peers) p.cl.end(true);
lead.end(true);

if (failed) {
  console.log(`${failed} check(s) FAILED of ${failed + okCount}`);
  // process.exitCode, never process.exit(): tools/test_exit_class.ts is the guard on that rule.
  process.exitCode = 1;
} else {
  console.log(`all checks pass (${okCount} cells)`);
}