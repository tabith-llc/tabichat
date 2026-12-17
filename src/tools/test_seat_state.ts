// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the LICENSE file in the repository
// root. SPDX-License-Identifier: BUSL-1.1
/**
 * tabichat#40 — the seat task state: working / waiting / idle / blocked, published on the seat's own
 * retained control record and read beside the liveness word on the peers board.
 *
 * WHY THIS CELL EXISTS AND WHAT IT CAN NEVER PROVE. Every rule below is pure logic in roommsg.ts — the
 * same split the receipt board and the presence beats use — so this cell pins the RULES with paired
 * negatives (root §2: every gate gets what SHOULD be rejected, beside what should pass). It cannot prove
 * the wire half: that a real broker retains the record, replays it to a cold subscriber, and that the
 * script and `chat_read scope=peers` agree in the same second. Those proofs are PHYSICAL and live in the
 * leg report (flash5-report-40-*), run against a reachable broker with no pi session — unit-green here is
 * necessary and not sufficient, stated at the top because this file is the part someone will quote alone.
 *
 * The acceptance items this cell carries, each with its negative pair:
 *   - the state SET is closed: four names, anything else refused (isSeatTaskState + manualStateVerdict);
 *   - an unnamed waiting/blocked refuses — it would hold silently, the fault the row exists to close;
 *   - authorship is the TOPIC LEAF: stateTopic/nickFromStateTopic round-trip, and every near-miss shape
 *     (flat _ctl, ack receipt form, three-level admin result, misrouted room) yields "" — never a record
 *     attributed to a seat that did not write it;
 *   - the guarantee machinery is SHARED, not copied: StateSeen rides peerRecordWins/peerState ranking;
 *   - a seat whose presence is not online reads state=stale over even a FRESH retained record — a dropped
 *     connection mid-task never shows the last state it left behind (acceptance item 3, render layer);
 *   - ADDITIVITY (acceptance item 6): without a states map every peers row is byte-identical to the
 *     pre-#40 face — a caller that never heard of task state gets today's board back exactly.
 */
import {
  TASK_STATES,
  isSeatTaskState,
  stateTopic,
  nickFromStateTopic,
  manualStateVerdict,
  seatKnown,
  renderStateColumn,
  renderPeers,
  renderPeersBoard,
  peerRecordWins,
  controlTopic,
  PEERS_INSTRUMENT,
  type PeerSeen,
  type StateSeen,
} from "../extensions/tabichat/roommsg.ts";

let failed = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL  ${name}: got ${g}, want ${w}`);
  } else console.log(`ok    ${name}: ${g}`);
};

// One fixed clock for the whole file: ages are arithmetic, never wall time.
const NOW = Date.UTC(2026, 11, 17, 4, 0, 0);
const SEEN = (status: string, ts: number, extra?: Partial<StateSeen>): StateSeen => ({ status, ts, ...extra });

// ─── 1 — the state set is closed ─────────────────────────────────────────────────────────────────────
check("G1 the set is exactly the four names the docs carry", [...TASK_STATES], ["working", "waiting", "idle", "blocked"]);
const good = { kind: "state", nick: "lane1", state: "working", ts: NOW };
check("G1b a well-formed record passes the shape gate", isSeatTaskState(good), true);
check("G1c and a detail rides with it", isSeatTaskState({ ...good, state: "waiting", detail: "wren", detailUnheard: true }), true);
// PAIRED NEGATIVES — every way a payload can fail the gate, one field at a time.
check("N1 the wrong kind never opens the channel", isSeatTaskState({ ...good, kind: "ack" }), false);
check("N2 a state outside the set is refused even when everything else is right", isSeatTaskState({ ...good, state: "sleeping" }), false);
check("N3 a missing state is refused", isSeatTaskState({ kind: "state", nick: "lane1", ts: NOW }), false);
check("N4 an empty nick is refused", isSeatTaskState({ ...good, nick: "" }), false);
check("N5 a non-finite stamp is refused", isSeatTaskState({ ...good, ts: Number.NaN }), false);
check("N6 a non-string detail is refused", isSeatTaskState({ ...good, detail: 42 }), false);
check("N7 a non-boolean unheard flag is refused", isSeatTaskState({ ...good, detailUnheard: "yes" }), false);
check("N8 null is refused, not guessed at", isSeatTaskState(null), false);

// ─── 2 — the topic grammar: writer and reader are ONE pair ───────────────────────────────────────────
const ROOM = "lane40-room";
check("G2 the writer composes the seat's OWN sender level of the control family", stateTopic(ROOM, "lane1"), `${controlTopic(ROOM)}/lane1/state`);
check("G2b the reader recovers that sender from the topic", nickFromStateTopic(stateTopic(ROOM, "lane1"), ROOM), "lane1");
// PAIRED NEGATIVES — shapes that must yield "" rather than attribute a record to the wrong seat.
check("N9 a nick with nothing topic-leaf-safe writes nowhere (refuse, do not misroute)", stateTopic(ROOM, "!!!"), "");
check("N9b and an empty nick writes nowhere", stateTopic(ROOM, ""), "");
check("N10 the reader refuses the flat control topic — it attests nothing about a seat", nickFromStateTopic(controlTopic(ROOM), ROOM), "");
check("N11 the reader refuses the receipt-board form (_ctl/<sender>/<id>)", nickFromStateTopic(`${controlTopic(ROOM)}/lane1/msg-7`, ROOM), "");
check("N12 the reader refuses the three-level admin-result form", nickFromStateTopic(`${controlTopic(ROOM)}/lane1/admin/r1`, ROOM), "");
check("N13 the reader refuses another room's tree", nickFromStateTopic(`chat/other/_ctl/lane1/state`, ROOM), "");
check("N14 the reader refuses a sender outside its own sanitised grammar", nickFromStateTopic(`${controlTopic(ROOM)}/a.b/state`, ROOM), "");

// ─── 3 — the guarantee machinery is SHARED: ranking and aging come from the beat's own functions ─────
check("G3 a newer record outranks an older one (peerRecordWins, the beat's own rule)", peerRecordWins(SEEN("working", NOW - 5_000), SEEN("idle", NOW)), true);
check("N15 an older record never rolls a newer one back", peerRecordWins(SEEN("idle", NOW), SEEN("working", NOW - 5_000)), false);
check("N16 an unstamped record never outranks a stamped one — the P5 law, restated for states", peerRecordWins(SEEN("working", NOW), SEEN("blocked", 0)), false);

// ─── 4 — the rendered column: every rule, and the acceptance that matters ────────────────────────────
check("G4 a fresh record renders its value", renderStateColumn("online", SEEN("working", NOW - 1_000), NOW), "state=working");
check("G4b waiting names the seat it waits on", renderStateColumn("online", SEEN("waiting", NOW - 1_000, { detail: "wren" }), NOW), "state=waiting(wren)");
check("G4c blocked names its blocker", renderStateColumn("online", SEEN("blocked", NOW - 1_000, { detail: "#59 door" }), NOW), "state=blocked(#59 door)");
check("G4d an unheard waiting is LABELLED inside the token, never held silently", renderStateColumn("online", SEEN("waiting", NOW - 1_000, { detail: "ghost-seat", detailUnheard: true }), NOW), "state=waiting(ghost-seat, no beat heard)");
check("G4e a seat that never declared reads NO CLAIM, never idle", renderStateColumn("online", undefined, NOW), "state=none");
// PAIRED NEGATIVES — the acceptance item: presence not live means the last state is NEVER shown.
check("N17 presence OFFLINE over a fresh record reads stale — dropped mid-task, not last-value", renderStateColumn("offline", SEEN("working", NOW - 1_000), NOW), "state=stale");
check("N18 presence STALE over a fresh record reads stale too", renderStateColumn("stale", SEEN("working", NOW - 1_000), NOW), "state=stale");
check("N19 an aged record of its own reads stale (the beat's allowance, shared)", renderStateColumn("online", SEEN("working", NOW - 200_000), NOW), "state=stale");
check("N20 a stamp ahead of our clock is unrankable and reads stale — the P5 law again", renderStateColumn("online", SEEN("working", NOW + 600_000), NOW), "state=stale");

// ─── 5 — ADDITIVITY: the board without a states map is byte-identical to today ───────────────────────
const peers = [
  ["lane9", SEEN("online", NOW - 10_000)],
  ["lane2", SEEN("online", NOW - 400_000)],
] as [string, PeerSeen][];
const rowsLegacy = renderPeers(peers, NOW, "lane10");
check("G5 the legacy row face is pinned byte-for-byte (age arithmetic included)", rowsLegacy, [
  "* lane9 online 10s",
  "? lane2 stale 6m40s",
]);
check("G5b an EMPTY map is the opted-in face: every row carries state=none (no claim) and nothing else moves", renderPeers(peers, NOW, "lane10", undefined, new Map()), [
  "* lane9 online 10s state=none",
  "? lane2 stale 6m40s state=none",
]);
const withStates = new Map<string, StateSeen>([["lane9", SEEN("working", NOW - 2_000)]]);
const rowsState = renderPeers(peers, NOW, "lane10", undefined, withStates);
check("G5c with the map, the column rides the SAME row — value appended, liveness untouched", rowsState, [
  "* lane9 online 10s state=working",
  "? lane2 stale 6m40s state=none",
]);
check("N21 and the column never reorders the rows: rank stays liveness-first", rowsState.map((r) => r.split(" ")[1]), rowsLegacy.map((r) => r.split(" ")[1]));

// ─── 6 — the board surface keeps its instrument line verbatim (pinned elsewhere, re-pinned here) ──────
const board = renderPeersBoard(peers, NOW, "lane10", ROOM, withStates);
check("G6 the instrument sentence still travels with the rows, verbatim", board.split("\n").some((l) => l === PEERS_INSTRUMENT), true);
check("G6b and the board carries the column through to its string face", board.includes("* lane9 online 10s state=working"), true);

// ─── 7 — the one-line manual override: shape verdicts, both directions ───────────────────────────────
for (const w of TASK_STATES) {
  const arg = w === "waiting" || w === "blocked" ? `${w} something` : w;
  const v = manualStateVerdict(arg);
  check(`G7 /state ${arg} is accepted`, [v.ok, v.state], [true, w]);
}
check("G7b detail rides along and the word is case-insensitive", (() => { const v = manualStateVerdict("Waiting Wren"); return [v.ok, v.state, v.detail]; })(), [true, "waiting", "Wren"]);
check("N22 an unknown word is refused, naming the set", (() => { const v = manualStateVerdict("sleeping"); return [v.ok, v.why?.includes("working / waiting / idle / blocked")]; })(), [false, true]);
check("N23 an unnamed WAITING refuses — it would hold silently", (() => { const v = manualStateVerdict("waiting"); return [v.ok, v.why?.includes("would hold silently")]; })(), [false, true]);
check("N24 an unnamed BLOCKED refuses for the same reason", (() => { const v = manualStateVerdict("blocked"); return [v.ok, v.why?.includes("would hold silently")]; })(), [false, true]);
check("N25 empty input refuses rather than defaulting to anything", manualStateVerdict("   ").ok, false);

// ─── 8 — seatKnown: who this reader can vouch for ────────────────────────────────────────────────────
check("G8 self is always known", seatKnown("lane10", ["lane9"], "lane10"), true);
check("G8b a heard nick is known, case-folded", seatKnown("LANE9", ["lane9"], "lane10"), true);
check("N26 a nick no beat was ever heard from is NOT known — the labelling trigger", seatKnown("ghost", ["lane9"], "lane10"), false);
check("N27 an empty name is never known", seatKnown("", [], "lane10"), false);

console.log(failed ? `REFUSED: ${failed} check(s) failed` : `all checks pass (${TASK_STATES.length} states, paired negatives above)`);
if (failed) process.exitCode = 1;