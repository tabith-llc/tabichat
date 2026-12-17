// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the LICENSE file in the repository
// root. SPDX-License-Identifier: BUSL-1.1
// seat state: bun src/tools/seat-state.mjs [seconds] — one line per seat: nick, liveness, age, task state.
//
// tabichat#40 — the HUMAN half of the seat task state. It subscribes to a room's retained per-seat state
// records (`chat/<room>/_ctl/+/state`) and presence beats, then prints what the dispatch loop otherwise
// guesses: who is working, who is waiting ON WHOM, who is idle, who is blocked and why. It runs anywhere
// the broker is reachable — no pi session, no room client, no extension loaded. That is what makes #40 a
// product feature and not a fleet patch. Plain JavaScript on purpose: this file must run under bare node
// semantics for its imports the way sub.mjs does, so no TypeScript syntax lives here.
//
// THE RANKING AND AGING CODE IS NOT REIMPLEMENTED HERE. Every word below comes from the same pure
// functions the extension renders its peers board with (roommsg.ts: peerState / peerAge /
// renderStateColumn), so "two readers, one command apart" agree by construction and not by coincidence —
// pinned by src/tools/test_seat_state.ts and proved physically in the leg report.
//
// Broker location follows sub.mjs exactly: site config "mqttUrl" -> MQTT_URL -> REFUSE (exit 2, naming
// both doors). No shipped default. A TLS-scheme URL gets the same transport decision the extension makes
// (tlsopts.transportDecision); plaintext stays plaintext because the site said so, not because this
// script chose it.
import mqtt from "mqtt";
import { readFileSync } from "node:fs";
import { resolveBrokerFromDisk } from "../extensions/tabichat/broker.ts";
import { transportDecision } from "../extensions/tabichat/tlsopts.ts";
import {
  controlTopic,
  presenceWild,
  peerRecordWins,
  peerState,
  peerAge,
  renderStateColumn,
  isSeatTaskState,
} from "../extensions/tabichat/roommsg.ts";

const ROOM = process.env.MQTT_ROOM ?? "tabith";
const SECONDS = Number(process.argv[2]) || 30;

const broker = resolveBrokerFromDisk();
if (!broker.ok) {
  console.error(broker.message);
  process.exit(2);
}
if (broker.note) console.error(`[tabichat] ${broker.note} — it may hold the setting you meant.`);

const TRANSPORT = transportDecision(broker.url, process.env, (path) => readFileSync(path, "utf8"));
if (TRANSPORT.mode === "refuse") {
  console.error(`[tabichat] transport refused: ${(TRANSPORT.reasons || []).join(" | ") || "no reason recorded"}`);
  process.exit(2);
}

const peers = new Map();
const states = new Map();
// TOOLS keep random client ids (the stable `pi-<nick>` id is the seats' single-session mechanism, not
// ours): a screen that took a seat over would be a restart path wearing a clothespin, and restart paths
// are out of scope for #40 by the ticket's own words.
const c = mqtt.connect(TRANSPORT.url, { ...(TRANSPORT.tls || {}), clientId: `seat-state-${process.pid}-${Date.now()}` });

const upsert = (map, who, rec) => {
  if (!who) return;
  if (!peerRecordWins(map.get(who), rec)) return;
  map.set(who, rec);
};

c.on("message", (topic, payload) => {
  let msg;
  try {
    msg = JSON.parse(payload.toString());
  } catch {
    return; // a non-JSON body on these topics attests nothing
  }
  const ctlPre = `${controlTopic(ROOM)}/`;
  if (topic.startsWith(ctlPre) && isSeatTaskState(msg)) {
    // authorship is the TOPIC LEAF — the same F-1765-c rule the room applies: a payload naming another
    // seat on someone else's leaf is dropped, never ranked.
    const parts = topic.slice(ctlPre.length).split("/");
    const leaf = parts.length === 2 && parts[1] === "state" ? parts[0] : "";
    if (!leaf || leaf !== msg.nick) return;
    const rec = { status: msg.state, ts: typeof msg.ts === "number" ? msg.ts : 0 };
    if (typeof msg.detail === "string") rec.detail = msg.detail;
    if (msg.detailUnheard === true) rec.detailUnheard = true;
    upsert(states, leaf, rec);
    return;
  }
  if (topic.startsWith(`chat/${ROOM}/presence/`) || topic === `chat/${ROOM}/presence`) {
    upsert(peers, typeof msg.nick === "string" ? msg.nick : "", {
      status: msg.status === "offline" ? "offline" : "online",
      ts: typeof msg.ts === "number" ? msg.ts : 0,
    });
  }
});

const print = () => {
  const now = Date.now();
  const nicks = [...new Set([...peers.keys(), ...states.keys()])].sort();
  console.log(`seat state in ${ROOM} @ ${new Date(now).toISOString()} — measured: the records THIS run heard from the broker; a beat is not a process check`);
  if (!nicks.length) console.log("  (no seats heard yet — retained records replay on subscribe; give the broker a moment)");
  for (const nick of nicks) {
    const seen = peers.get(nick);
    const st = peerState(seen, now);
    const age = seen ? peerAge(seen, now) : "no beat";
    const col = renderStateColumn(st, states.get(nick), now);
    console.log(`  ${nick}  ${st}  age=${age}  ${col}`);
  }
};

c.on("connect", () => {
  c.subscribe(`${controlTopic(ROOM)}/+/state`);
  c.subscribe(presenceWild(ROOM));
  print();
});
// Re-print on an interval so a standing watch sees ages move; the run always ends by itself.
const tick = setInterval(print, Math.min(SECONDS, 5) * 1000);
setTimeout(() => {
  clearInterval(tick);
  c.end(true);
  process.exit(0);
}, SECONDS * 1000);