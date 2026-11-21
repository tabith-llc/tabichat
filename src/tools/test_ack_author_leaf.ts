// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
// F-1765-c — the seat-side receipt board must take a receipt's author from the TOPIC LEAF, the same
// rule the room board and the tail board already ship. Run: bun src/tools/test_ack_author_leaf.ts
// (exit 1 on any failure).
//
// WHY THIS FILE IS SHAPED LIKE THIS. The site lives inside `export default function (pi)` in
// index.ts, and index.ts cannot be imported at this base (`@earendil-works/pi-ai@1.6.0` exports no
// `Type`, so the module load fails before any handler exists), and the loopback broker fixture
// cannot be stood up from this seat (docker.sock is root:docker and this uid is not in the group —
// the verbatim refusal is in the leg report). So this file proves the three halves it CAN execute,
// and pins the fourth as wiring with a negative control that runs against a REAL pre-fix face:
//   1. the decision itself, on shipped bytes, both directions;
//   2. the shipped journal/display pair (`recordAck` -> `queryAcks`/`renderAck`) fed by the author
//      each face chooses, so "what a human would see" is a printed string, not a claim;
//   3. that the two boards whose reader/writer pairs already agree are untouched by this diff;
//   4. that index.ts delegates to (1) — and the SAME scanner finding the payload-authorship shape
//      in `preview-ext/tabichat/index.ts`, which is a real face that still has it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ackAuthorFromTopic, ackAuthorVerdict } from "../extensions/tabichat/ackauth.ts";
import {
  ackPayload,
  ackTopic,
  controlTopic,
  isAck,
  queryAcks,
  recordAck,
  renderAck,
  sanitizeAckId,
} from "../extensions/tabichat/roommsg.ts";
import { adminResultTopic } from "../extensions/tabichat/laneadmin.ts";
import { authorVerdict, histTopic, msgTopic, nickFromHistTopic } from "../extensions/tabichat/roommsg.ts";

let failed = 0;
let cells = 0;
const check = (name: string, got: unknown, want: unknown) => {
  cells++;
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL  ${name}: got ${g}, want ${w}`);
  } else console.log(`ok    ${name}: ${g}`);
};

const ROOM = "tabith";
const ID = "lane1-7-ab12cd34";

// --- 1. the predicate, both directions ---------------------------------------------------------
check("own leaf names its writer", ackAuthorFromTopic(ackTopic(ROOM, "lane1", ID), ROOM), "lane1");
check("round-trips for every ackTopic the writer can build",
  ["lane1", "flash4", "dust-6", "wren", "my_room"].map((n) => ackAuthorFromTopic(ackTopic(ROOM, n, ID), ROOM)),
  ["lane1", "flash4", "dust-6", "wren", "my_room"]);
// the flat control topic is where the in-flight copy of every receipt also goes out
check("NEGATIVE flat control topic names nobody", ackAuthorFromTopic(controlTopic(ROOM), ROOM), "");
// the retired one-level board addresses an id, not a sender
check("NEGATIVE retired _ctl/<id> names nobody", ackAuthorFromTopic(`${controlTopic(ROOM)}/${ID}`, ROOM), "");
// a lane-admin outcome is three levels and its middle segment is not a sender
check("NEGATIVE admin outcome topic is not a sender leaf",
  ackAuthorFromTopic(adminResultTopic(ROOM, "lane1", "r-1"), ROOM), "");
check("  (that topic really is three levels deep — the shape the rule reads)",
  adminResultTopic(ROOM, "lane1", "r-1").startsWith(`${controlTopic(ROOM)}/lane1/`), true);
check("NEGATIVE a wildcard echo is not a nick", ackAuthorFromTopic(`${controlTopic(ROOM)}/+/+`, ROOM), "");
check("NEGATIVE a topic in another room is not ours",
  ackAuthorFromTopic(ackTopic("otherroom", "lane1", ID), ROOM), "");
check("NEGATIVE an unsanitised nick leaf is nobody's signature",
  ackAuthorFromTopic(`${controlTopic(ROOM)}/Lane 1/${ID}`, ROOM), "");
check("  and the sanitised form IS the writer ackTopic writes",
  ackAuthorFromTopic(`${controlTopic(ROOM)}/${sanitizeAckId("Lane 1")}/${ID}`, ROOM), "Lane_1");

// --- 2. the verdict, as the site uses it -------------------------------------------------------
const ok = ackAuthorVerdict(ackTopic(ROOM, "lane1", ID), ROOM, "lane1");
check("honest receipt: ok, author is the leaf", [ok.ok, ok.by, ok.mismatch], [true, "lane1", false]);
const forge = ackAuthorVerdict(ackTopic(ROOM, "lane1", ID), ROOM, "wren");
check("FORGED authorship refused", [forge.ok, forge.by, forge.mismatch], [false, "lane1", true]);
check("  the refusal names BOTH sides", [forge.why.includes("lane1"), forge.why.includes("wren")], [true, true]);
const flat = ackAuthorVerdict(controlTopic(ROOM), ROOM, "wren");
check("flat copy attests nothing, so it is refused rather than believed", [flat.ok, flat.by], [false, ""]);
const noid = ackAuthorVerdict(`${controlTopic(ROOM)}/${ID}`, ROOM, "wren");
check("retired one-level copy likewise", [noid.ok, noid.by], [false, ""]);
const noby = ackAuthorVerdict(ackTopic(ROOM, "lane1", ID), ROOM, "");
check("EMPTY payload by: the topic still speaks, and the gap is said",
  [noby.ok, noby.by, noby.mismatch, noby.why !== ""], [true, "lane1", true, true]);

// --- 3. what a human would have SEEN, through the shipped journal pair -------------------------
// The base site built the Ack with `by: msg.by as string`; the tip builds it with `by: au.by`.
// Same frame, same shipped recordAck/renderAck, so the two rows below are the defect and the fix.
const frame = { ...ackPayload(ID, "lane1", "lane9", 1700000000000), by: "wren" }; // lane1's leaf, forged by
check("the frame still passes isAck (this diff does not move the shape gate)", isAck(frame), true);
const baseLog = recordAck([], { kind: "ack", id: frame.id, to: frame.to, by: frame.by as string, ts: frame.ts }, 50);
check("BASE would journal the forged author", queryAcks(baseLog, { id: ID }).map((a) => a.by), ["wren"]);
check("BASE would DISPLAY it to a human", renderAck(baseLog[0]).includes("wren received"), true);
const verdict = ackAuthorVerdict(ackTopic(ROOM, "lane1", ID), ROOM, frame.by as string);
const tipLog = verdict.ok
  ? recordAck([], { kind: "ack", id: frame.id, to: frame.to, by: verdict.by, ts: frame.ts }, 50)
  : [];
check("TIP journals NOTHING for that frame", tipLog.length, 0);
check("TIP therefore displays no line at all", queryAcks(tipLog, { id: ID }).length, 0);
// and the honest frame, recorded the way the site now records it, is byte-identical to base
const honest = ackPayload(ID, "lane1", "lane9", 1700000000000);
const b = { kind: "ack", id: honest.id, to: honest.to, by: honest.by, ts: honest.ts };
const hv = ackAuthorVerdict(ackTopic(ROOM, "lane1", ID), ROOM, honest.by);
const t = { kind: "ack", id: honest.id, to: honest.to, by: hv.ok ? hv.by : "", ts: honest.ts };
check("honest ack records identically at both faces (modulo nothing — same ts handed in)",
  JSON.stringify(b), JSON.stringify(t));

// --- 4. the other two boards are untouched by this diff ---------------------------------------
const mv = authorVerdict(msgTopic(ROOM, "lane1"), ROOM, "lane1");
check("room board: its own writer still passes (authorVerdict unmoved)", [mv.ok, mv.author], [true, "lane1"]);
check("tail board: histTopic/nickFromHistTopic still pair", nickFromHistTopic(histTopic(ROOM, "lane1"), ROOM), "lane1");

// --- 5. the SITE, pinned against a real pre-fix face ------------------------------------------
const SRC = join(import.meta.dirname, "..", "extensions", "tabichat", "index.ts");
const PREVIEW = join(import.meta.dirname, "..", "..", "preview-ext", "tabichat", "index.ts");
const scan = (src: string) => ({
  delegates: src.includes("ackAuthorVerdict(topic, room, msg.by as string)"),
  payloadAuthor: src.includes("by: msg.by as string"),
  leafAuthor: src.includes("by: au.by"),
  shapeGate: src.includes("if (!isAck(msg)) return;"),
  stillRecords: src.includes("recordAck(acks, a, BUFFER_MAX)"),
});
const shipped = scan(readFileSync(SRC, "utf8"));
check("shipped site delegates the decision to the leaf", shipped.delegates, true);
check("shipped site builds the Ack from the verdict", shipped.leafAuthor, true);
check("shipped site no longer hands the payload's by into the board", shipped.payloadAuthor, false);
check("shipped site keeps isAck's shape gate", shipped.shapeGate, true);
check("shipped site still records through recordAck", shipped.stillRecords, true);
// NEGATIVE CONTROL: the same scanner over a face that still carries the defect must report it.
const prev = scan(readFileSync(PREVIEW, "utf8"));
check("NEGATIVE CONTROL the preview face is still flagged for payload authorship", prev.payloadAuthor, true);
check("NEGATIVE CONTROL and it has no delegate to find", prev.delegates, false);
check("the import that makes the delegation real is in the entry", /from "\.\/ackauth\.ts"/.test(readFileSync(SRC, "utf8")), true);

if (failed) {
  console.log(`\n${failed} of ${cells} check(s) FAILED`);
  process.exitCode = 1;
} else console.log(`\nall checks pass (${cells} cells)`);
