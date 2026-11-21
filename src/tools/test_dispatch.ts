// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * Truth table for the tabichat dispatch module (legs 1651, 1677).
 *   bun src/tools/test_dispatch.ts        (exit 1 on any failure)
 *
 * WHAT THIS GATE HOLDS, and why each half is paired. The rulings it builds to (O1342–O1349) are:
 * overlap prevented by a LOCK rather than decided per tick; a missed-fire setting carried by EVERY
 * entry and refused when it is missing; the module on-room as `dispatch`; a host that is DERIVED
 * and never named; and state stored in UTC. Each is a gate, and every gate here gets its rejection
 * case, because a check that only passes the happy path is the class this project has been bitten by.
 *
 *   (a) a second fire while the lock is held produces no duplicate post   → a free lock does fire
 *   (b) a stale lock taken over emits the named event                     → a live holder is not taken
 *   (c) an entry missing its missed-fire setting is refused at authoring  → the same line with `asap`
 *                                                                          parses, and a made-up value
 *                                                                          is refused too
 *   (d) a wall-time authoring round-trip prints the UTC value             → a bad zone is refused, and a
 *                                                                          UTC entry echoes UTC with no
 *                                                                          conversion to make
 *   (e) no fleet name, fleet path or guest name in the shipped surface    → the same predicate sees the
 *                                                                          token when it is present
 *
 * THE CLOCK AND THE BROKER ARE NEVER PRESENT HERE. Every decision takes `nowMs` as a number, so no
 * cell waits, and no cell needs a broker — which is also the proof of the bar that the lock must work
 * on one box without the room. The scratch directories this file writes live under the system temp
 * path because they are the gate's own props; the PRODUCT never puts schedule state, locks, or the
 * fire-history table there (see `stateDir` in dispatch.mjs and the design note's §4).
 *
 * THE SOURCE-SHAPE HALF is a grep and says so, in the `laneadmin.ts` tradition: a module can be
 * perfectly tested and still be dead code, so these cells assert the daemon really takes the lock,
 * really asks the verdict, really releases it, really refuses without a broker, and never sets `steer`;
 * and that this file is actually registered in the deploy gate list. They keep the shape. They are not
 * the proof — the physical "a line reached a lane and its ack says so" check is a later leg.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ackTopic, nickFromAckTopic, topicLeaf } from "../extensions/tabichat/roommsg.ts";
import * as S from "../extensions/tabichat-dispatch/dispatch.ts";

/** The module moved under its own add-on directory (R-3028); every source-shape cell below reads it there. */
const MOD = join(import.meta.dir, "..", "extensions", "tabichat-dispatch");

let failed = 0;
let okCount = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL  ${name}: got ${g}, want ${w}`);
  } else {
    okCount++;
    console.log(`ok    ${name}: ${g}`);
  }
};

/** Parse a line and hand back the entry, or fail the cell that asked for it. */
const entryOf = (line: string, name = "j"): S.SchedEntry => {
  const got = S.parseScheduleLine(line, 1);
  if (!got.ok) throw new Error(`${name}: refused — ${got.error}`);
  return got.entry;
};

const NOW = Date.parse("2026-11-19T08:00:00.000Z"); // a Thursday, 08:00 UTC, MST all day
const MORNING = "0 8 * * * cron asap bot-a id=morning check the intake directory for new jobs";
const FRIDAY = "0 9 * * 5 cron skip bot-b id=scan tz=America/Denver run the third-party dependency scan";

// ─── 1. the schedule file, both halves ────────────────────────────────────────────────────────
const ok = S.parseScheduleLine(MORNING, 1);
check("a well-formed UTC entry parses", [ok.ok, ok.ok && ok.entry.missed, ok.ok && ok.entry.tz], [true, "asap", "UTC"]);

const refusal = (line: string): string => {
  const r = S.parseScheduleLine(line, 7);
  return r.ok ? `PARSED (${r.entry.id})` : r.error;
};

// (c) — the field the ruling made mandatory.
check("CELL (c) an entry with NO missed-fire setting is refused at authoring",
  refusal("0 8 * * * cron bot-a id=x hello there").startsWith("no missed-fire setting"), true);
check("CELL (c) POSITIVE CONTROL — the same line with `asap` parses (so the refusal is the field's absence)",
  S.parseScheduleLine("0 8 * * * cron asap bot-a id=x hello there", 7).ok, true);
check("CELL (c) and a made-up value is refused too — `maybe` is not a missed-fire setting",
  refusal("0 8 * * * cron maybe bot-a id=x hello").startsWith("no missed-fire setting"), true);
check("CELL (c) NEITHER CLASS DEFAULT EXISTS: an author cannot ask for stacking, the option the lock replaced",
  refusal("0 8 * * * cron stack bot-a id=x hello").startsWith("no missed-fire setting"), true);

check("an unknown job type is refused", refusal("0 8 * * * daily asap bot-a id=x hi").startsWith("unknown job type"), true);
check("the room-wide recipient value is refused — a cron line cannot author a broadcast",
  refusal("0 8 * * * cron asap all id=x hi").includes("cannot author a broadcast"), true);
check("an @ in the recipient column is normalised away, and the field still names the same lane",
  ((r) => [r.ok, r.ok ? r.entry.to : ""])(S.parseScheduleLine("0 8 * * * cron asap @bot-a id=x hi there", 1)),
  [true, "bot-a"]);
check("…and the room-wide value is refused WITH its @ too",
  refusal("0 8 * * * cron asap @all id=x hi there").includes("cannot author a broadcast"), true);
check("a recipient that names nobody is refused",
  refusal("0 8 * * * cron asap !!! id=x hi").includes("names nobody"), true);
check("a missing id= is refused — ids key the lock and the ledger",
  refusal("0 8 * * * cron asap bot-a hello there").startsWith("no id="), true);
check("an id that is not lock-name-safe is refused (it becomes a file name)",
  refusal("0 8 * * * cron asap bot-a id=../escape hi").includes("lock-name-safe"), true);
check("an unknown option is refused rather than swallowed as prompt text",
  refusal("0 8 * * * cron asap bot-a id=x mised=asap hi").includes("unknown option"), true);
check("a bad cron field is refused with the field named",
  refusal("99 8 * * * cron asap bot-a id=x hi").includes("bad minute field"), true);
check("a range the other way round is refused, not reordered",
  refusal("30-10 * * * * cron asap bot-a id=x hi").includes("bad minute field"), true);
check("a step of zero is refused", refusal("0/0 * * * * cron asap bot-a id=x hi").includes("bad minute field"), true);
check("7 is Sunday, and it normalises to the same value the matcher compares",
  ((r) => (r.ok ? r.entry.dow : "refused"))(S.parseScheduleLine("0 0 * * 7 cron asap bot-a id=x hi there", 1)), [0]);
check("POSITIVE CONTROL for the field parser: a list and a range both parse",
  [S.parseCronField("3,6", 0, 7), S.parseCronField("1-3", 1, 12)], [[3, 6], [1, 2, 3]]);
check("a line with too few columns is refused instead of guessing the text",
  refusal("0 8 * * * cron asap").startsWith("expected"), true);
check("a zone that is not an IANA name is refused — times must not fall through to box-local",
  refusal("0 8 * * * cron asap bot-a id=x tz=Mars/Nowhere hi").includes("IANA name"), true);

// whole-file load, and the identity collision that would share one lock
const twoSameId = S.parseSchedule(`${MORNING}\n0 9 * * * cron asap bot-a id=morning second line\n`);
check("two entries sharing an id are refused (one id is one lock)",
  twoSameId.ok ? "PARSED" : twoSameId.errors.filter((e) => e.includes("already used on line")).length, 1);
const shippedExample = S.parseSchedule(readFileSync(join(MOD, "dispatch.example.cron"), "utf8"));
check("the shipped example schedule loads with no refusal",
  shippedExample.ok ? shippedExample.entries.length : shippedExample, 3);
check("and its three jobs carry distinct ids",
  shippedExample.ok ? [...new Set(shippedExample.entries.map((e) => e.id))].length : 0, 3);

// ─── 2. the clock: UTC, the zone column, and the conversion ───────────────────────────────────
check("wall parts of a UTC instant in UTC", S.wallParts(NOW, "UTC"), {
  year: 2026, month: 11, day: 19, hour: 8, minute: 0, weekday: 4,
});
check("the same instant in America/Denver is 01:00 MST, same day",
  ((p) => [p.hour, p.day, p.month])(S.wallParts(NOW, "America/Denver")), [1, 19, 11]);
check("next fire of the 08:00 UTC job seen from 03:00Z the same day is 08:00Z that day",
  new Date(S.nextFireUtc(entryOf(MORNING), Date.parse("2026-11-19T03:00:00.000Z")) as number).toISOString(),
  "2026-11-19T08:00:00.000Z");
check("POSITIVE CONTROL — asked at 08:00Z exactly, the next fire is TOMORROW's, not the one just had",
  new Date(S.nextFireUtc(entryOf(MORNING), NOW) as number).toISOString(), "2026-11-20T08:00:00.000Z");

// (d) — authoring prints the converted value.
const scan = entryOf(FRIDAY);
const confirmNov = S.authorConfirm(scan, Date.parse("2026-11-19T03:00:00.000Z"));
check("CELL (d) a wall-time authoring round-trip prints the UTC value",
  [confirmNov.includes("next fire 2026-11-20T16:00:00.000Z (UTC)"), confirmNov.includes("stored UTC")], [true, true]);
check("CELL (d) the same entry in July converts to the OTHER offset — the zone is consulted per fire, not frozen at authoring",
  new Date(S.nextFireUtc(scan, Date.parse("2026-07-01T00:00:00.000Z")) as number).toISOString(),
  "2026-07-03T15:00:00.000Z");
check("CELL (d) NEGATIVE — a bad zone never reaches a confirmation line",
  refusal("0 9 * * 5 cron skip bot-b id=scan tz=Denver run it").includes("IANA name"), true);
check("CELL (d) a UTC entry echoes UTC and says no zone was consulted",
  [S.authorConfirm(entryOf(MORNING), Date.parse("2026-11-19T03:00:00.000Z")).includes("in UTC"),
   S.authorConfirm(entryOf(MORNING), Date.parse("2026-11-19T03:00:00.000Z")).includes("(UTC)")],
  [true, true]);

// a wall time the zone does not have is skipped, not invented (spring-forward 2026-03-08 in Denver)
const halfTwo = entryOf("30 2 * * * cron asap bot-a id=late-night tz=America/Denver sweep the temp list");
const spring = S.nextFireUtc(halfTwo, Date.parse("2026-03-07T12:00:00.000Z"));
check("02:30 on the spring-forward day does not exist in the zone, so no instant is invented for it",
  ((p) => [p.day, p.hour, p.minute, p.month])(S.wallParts(spring as number, "America/Denver")), [9, 2, 30, 3]);
check("and the same wall time in UTC is simply 02:30Z, one day after the epoch instant asked about",
  new Date(S.nextFireUtc(entryOf("30 2 * * * cron asap bot-a id=late-night-utc sweep the temp list"), 0) as number).toISOString(),
  "1970-01-01T02:30:00.000Z");
check("an impossible date answers null, and authoring says so instead of printing a fire",
  [S.nextFireUtc(entryOf("0 0 30 2 * cron asap bot-a id=leap never fires"), NOW),
   S.authorConfirm(entryOf("0 0 30 2 * cron asap bot-a id=leap never fires"), NOW).includes("nothing in the next 400 days")],
  [null, true]);

// ─── 3. THE LOCK (cells a and b) — real files, no broker anywhere near this ──────────────────
const dir = mkdtempSync(join(tmpdir(), "tabichat-dispatch-"));
const staleJob = entryOf("*/5 * * * * cron asap bot-a id=quick stale=120 keep the directory check current");
const morning = entryOf(MORNING);
const holderA = { boot: "aaaa11", pid: 4101 };
const holderB = { boot: "bbbb22", pid: 4102 };
const alive = { boot: "bbbb22", pidAlive: () => true };
const dead = { boot: "aaaa11", pidAlive: () => false };

try {
  const first = S.acquireLock(dir, morning, holderA, NOW, NOW, alive);
  check("CELL (a) the first fire takes the lock", first.kind, "acquired");
  const second = S.acquireLock(dir, morning, holderB, NOW + 60_000, NOW + 60_000, alive);
  check("CELL (a) a second fire while it is held is told HELD — overlap is prevented, not decided",
    second.kind, "held");
  const v2 = S.dispatchVerdict({ entry: morning, nowMs: NOW + 60_000, dueMs: NOW + 60_000, acquired: second, targetPresent: true });
  check("CELL (a) and the verdict on a held lock posts NOTHING", [v2.fire, v2.hold, v2.event], [false, true, S.DISPATCH_EVENT.heldLock]);
  check("CELL (a) so across the two askers exactly ONE fire is possible, and this gate ran it with no broker at all",
    [first, second].filter((a) => a.kind === "acquired").length, 1);
  const freeVerdict = S.dispatchVerdict({
    entry: morning, nowMs: NOW, dueMs: NOW, targetPresent: true,
    acquired: S.acquireLock(dir, scan, holderB, NOW, NOW, alive),
  });
  check("CELL (a) POSITIVE CONTROL — a job with a free lock DOES fire, so the hold above is the lock and not the predicate",
    [freeVerdict.fire, freeVerdict.event], [true, S.DISPATCH_EVENT.fired]);
  check("and a lock is one file per job identity, named by the id the author wrote",
    [S.lockPath(dir, "morning").endsWith("/morning.lock"), S.lockPath(dir, "morning") !== S.lockPath(dir, "scan")],
    [true, true]);

  check("release cannot reach another holder's lock", S.releaseLock(dir, morning.id, holderB), false);
  check("…and the file is still there to prove nothing was deleted", S.readLock(dir, morning.id).state, "held");
  check("the holder releases its own lock", S.releaseLock(dir, morning.id, holderA), true);
  check("…and the lock is then free", S.readLock(dir, morning.id).state, "free");
  check("NEGATIVE — releasing a lock that is not there is false, not a crash", S.releaseLock(dir, "never-taken", holderA), false);

  // (b) stale locks: the age half
  const took = S.acquireLock(dir, staleJob, holderA, NOW, NOW, alive);
  const later = S.acquireLock(dir, staleJob, holderB, NOW + 121_000, NOW + 121_000, alive);
  check("CELL (b) a lock past its deadline is TAKEN OVER", [took.kind, later.kind], ["acquired", "took-over"]);
  const vTook = S.dispatchVerdict({ entry: staleJob, nowMs: NOW + 121_000, dueMs: NOW + 121_000, acquired: later, targetPresent: true });
  check("CELL (b) and the takeover emits the NAMED event", [vTook.event, vTook.tookOver], [S.DISPATCH_EVENT.takeover, true]);
  check("CELL (b) the takeover line carries the event name, so a stopped job is readable in the room",
    S.takeoverMessage(staleJob, later as { kind: "took-over"; why: string }).startsWith(S.DISPATCH_EVENT.takeover), true);
  check("CELL (b) POSITIVE CONTROL — the same holder well inside its deadline is NOT taken over",
    S.acquireLock(dir, staleJob, holderB, NOW + 60_000, NOW + 60_000, alive).kind, "held");
  check("…and a long fire that is still running inside `stale=` keeps the lock",
    S.lockIsStale(S.readLock(dir, staleJob.id), NOW + 60_000, alive).stale, false);
  S.releaseLock(dir, staleJob.id, holderB);

  // (b) stale locks: the dead-holder half, which does not wait for the deadline
  const deadA = S.acquireLock(dir, morning, holderA, NOW, NOW, alive);
  const tookDead = S.acquireLock(dir, morning, holderB, NOW + 1_000, NOW + 1_000, dead);
  check("CELL (b) half 2 — the holder's pid is gone from the same boot, so the lock is taken over at once",
    [deadA.kind, tookDead.kind], ["acquired", "took-over"]);
  check("…and the reason names the holder, not just the age",
    (tookDead as { kind: "took-over"; why: string }).why.includes("is gone from this box"), true);
  check("CELL (b) NEGATIVE — that same pid, known ALIVE, is never taken over",
    S.acquireLock(dir, morning, holderB, NOW + 2_000, NOW + 2_000, alive).kind, "held");
  check("…and a lock written by ANOTHER boot is judged by age only, since a pid means nothing there",
    S.lockIsStale(S.readLock(dir, morning.id), NOW + 3_000, { boot: "cccc33", pidAlive: () => false }).stale, false);
  S.releaseLock(dir, morning.id, holderB);

  // a lock that cannot be read is judged, never trusted as free
  writeFileSync(S.lockPath(dir, "quick"), "not json at all\n");
  const torn = S.acquireLock(dir, staleJob, holderB, NOW + 5_000, NOW + 5_000, alive);
  check("an unreadable lock payload is judged by the file's own clock, not read as free",
    [torn.kind, (torn as { kind: "took-over"; why: string }).why.includes("unreadable")], ["took-over", true]);
  check("…and the same predicate on a directory with no lock says free, which is a different answer",
    S.readLock(dir, "nothing-here").state, "free");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// ─── 4. the verdict table, restated against the lock (design note §6) ─────────────────────────
const heldAcq = { kind: "held", why: "held by aaaaaa/1 since now" } as const;
const acquired = (e: S.SchedEntry) => ({ kind: "acquired", lock: S.newLock(e, holderA, NOW, NOW) }) as const;
const v = (e: S.SchedEntry, over: Partial<Parameters<typeof S.dispatchVerdict>[0]>) =>
  S.dispatchVerdict({ entry: e, nowMs: NOW, dueMs: NOW, acquired: acquired(e), targetPresent: true, ...over });

check("row 1 — overlap is a lock outcome, and the verdict has no skip-or-stack option",
  v(morning, { acquired: heldAcq as never }).event, S.DISPATCH_EVENT.heldLock);
check("row 5 — a slept-through slot with missed=asap fires late and says late",
  ((x) => [x.fire, x.event, x.lateMs])(v(morning, { nowMs: NOW + 3_600_000 })), [true, S.DISPATCH_EVENT.late, 3_600_000]);
check("row 6 — the same slot with missed=skip does not fire late, and posts the skip",
  ((x) => [x.fire, x.event, x.reason.includes("skip until next fire")])(v(scan, { nowMs: NOW + 3_600_000 })),
  [false, S.DISPATCH_EVENT.skipped, true]);
check("row 5/6 POSITIVE CONTROL — a slot due right now is neither late nor skipped, for either setting",
  [v(morning, {}).event, v(scan, {}).event], [S.DISPATCH_EVENT.fired, S.DISPATCH_EVENT.fired]);
check("row 8 — a job addressed to a seat that is not present is recorded NOT-DELIVERED, not pending",
  ((x) => [x.fire, x.hold, x.event, x.reason.includes("not-delivered")])(v(morning, { targetPresent: false })),
  [false, true, S.DISPATCH_EVENT.offline, true]);
check("row 4 — an intake entry is read and held with the watcher named, never dropped in silence",
  ((x) => [x.hold, x.event, x.reason.includes("watcher")])(
    v(entryOf("*/5 * * * * intake asap bot-a id=watch /home/agent/intake/"), {})),
  [true, S.DISPATCH_EVENT.watcher, true]);
check("a slot not yet due is not a fire and not an event either",
  ((x) => [x.fire, x.hold, x.event])(v(morning, { dueMs: NOW + 600_000 })), [false, false, ""]);
check("and nothing scheduled at all answers the same way (a `Feb 30` entry can never fire)",
  ((x) => [x.fire, x.event])(v(morning, { dueMs: null })), [false, ""]);

// the fired text: a reminder with its origin re-readable, and no dispatch wording
const firedLine = S.firedMessage(morning, v(morning, {}));
check("a fired line is a reminder, names its job, and carries the author's text",
  [firedLine.includes("scheduled reminder"), firedLine.includes("job morning"), firedLine.includes("check the intake directory")],
  [true, true, true]);
check("NEGATIVE — a fired line never claims to assign, dispatch or steer anybody",
  ["dispatch", "steer", "spec"].filter((w) => firedLine.toLowerCase().includes(w)), []);
check("a late fire says how late and when it was due, in UTC",
  ((x) => [x.includes("late by 3600s"), x.includes("was due 2026-11-19T08:00:00.000Z")])(
    S.firedMessage(morning, v(morning, { nowMs: NOW + 3_600_000 }))), [true, true]);

// ─── 5. the fire-history table ────────────────────────────────────────────────────────────────
const row = S.ledgerRow(morning, v(morning, {}), { nowMs: NOW, msgId: "dispatch-1-aaaa11", present: true });
check("the row carries exactly the table's columns, in order", Object.keys(row), S.LEDGER_COLUMNS);
check("every stamp it stores is UTC", [row.utc.endsWith("+00:00") || row.utc.endsWith("Z"), row.slot.endsWith("Z")], [true, true]);
check("an on-time fire is journalled as fired, with the message id that went out",
  [row.outcome, row.msgId], ["fired", "dispatch-1-aaaa11"]);
check("a held fire is journalled as held, and keeps the reason that explains it",
  ((x) => [x.outcome, x.reason.includes("held by")])(S.ledgerRow(morning, v(morning, { acquired: heldAcq as never }), { nowMs: NOW })),
  ["held", true]);
check("the ledger anchor reads the newest slot for ITS OWN job and ignores another job's rows",
  S.lastSlotMs(
    `${S.ledgerLine({ ...row, job: "other", slot: "2026-11-18T08:00:00.000Z" })}\n${S.ledgerLine({ ...row, slot: "2026-11-19T08:00:00.000Z" })}\n`,
    "morning",
  ),
  NOW);
check("NEGATIVE — a naive stamp is not an anchor: box-local time never re-enters through the history file",
  S.lastSlotMs(`${S.ledgerLine({ ...row, slot: "2026-11-19 08:00:00", utc: "2026-11-19 08:00:00" })}\n`, "morning"), null);
check("…and the same instant WITH an offset is read, so the rule is the offset and not the value",
  S.lastSlotMs(`${S.ledgerLine({ ...row, slot: "2026-11-19T08:00:00+00:00" })}\n`, "morning"), NOW);
check("a torn line is skipped, not fatal, and its neighbour still anchors",
  S.lastSlotMs(`not json\n${S.ledgerLine({ ...row, slot: "2026-11-19T08:00:00.000Z" })}\n`, "morning"), NOW);
check("dueSlotFor with no history at all anchors on the boot instant, so a fresh install fires nothing ASAP",
  [S.lastSlotMs("", "morning"), S.dueSlotFor(morning, NOW, "")],
  [null, Date.parse("2026-11-20T08:00:00.000Z")]);

// ─── 6. CELL (e): the shipped surface names no site (B4) ─────────────────────────────────────
// The banned tokens are HEX-ENCODED so neither this gate nor the files it reads can contain the
// plaintext they forbid — the same reason .githooks/forbidden-strings.hex is hex. Re-derive one with:
//   printf '<token>' | xxd -p
const BANNED_HEX = [
  "696461686f",                                     // a fleet host
  "77796f6d696e67",                                // a fleet host
  "6d6f6e74616e61",                                // a fleet host
  "75746168",                                      // a fleet host
  "636f6c6f7261646f",                              // a fleet host
  "2f7461626974682f",                              // a fleet path, with its slashes
  "76656e79612d636f7265",                          // a guest name
  "776f726b35",                                    // this pen's venue directory
];
const BANNED = BANNED_HEX.map((h) => Buffer.from(h, "hex").toString("utf8"));
const SHIPPED = ["dispatch.ts", "dispatch.mjs", "dispatch.example.cron"];
const grepHits = (text: string): string[] => BANNED.filter((b) => text.includes(b));
const shippedHits = SHIPPED.map((f) => {
  const t = readFileSync(join(MOD, f), "utf8");
  return { f, hits: grepHits(t) };
}).filter((x) => x.hits.length);
check("CELL (e) the shipped dispatch surface names no fleet host, no fleet path, no guest name",
  shippedHits, []);
check("CELL (e) …and it scanned the whole set, so an empty answer is coverage and not silence",
  SHIPPED.map((f) => readFileSync(join(MOD, f), "utf8").length > 400), [true, true, true]);
// The add-on ships as a DIRECTORY, so the bar is over the directory — every file in it, including the ones
// a ship-set list could forget — and the file count is printed beside the zero so the answer is coverage.
const moduleFiles = readdirSync(MOD).filter((f) => existsSync(join(MOD, f)) && statSync(join(MOD, f)).isFile()).sort();
check("CELL (e) the whole module DIRECTORY names no fleet host, fleet path or guest name",
  moduleFiles.flatMap((f) => grepHits(readFileSync(join(MOD, f), "utf8")).map((b) => `${f}: ${b}`)), []);
check("CELL (e) …and that scan walked every file it found, not a hand-carried three",
  [moduleFiles.length >= SHIPPED.length + 1, moduleFiles.includes("package.json")], [true, true]);
check("CELL (e) POSITIVE CONTROL — the same predicate sees a token when a file does name a site",
  grepHits(`state lives in /home/agent/${BANNED[0]} on ${BANNED[5]}`).length, 2);

// ─── 6b. THE RETIRED ENTITY NAMES (R-3030 says the name lands ONCE), over the same directory-as-a-set bar ─
// The release merge this branch waits on is the route a retired name comes back by: the neighbouring line
// writes `console.error("sched: receipt not journalled …")`, and hand-resolving that onto this side brings the
// prefix back while every other cell stays green. So the bar below walks the module DIRECTORY (not a ship list)
// plus the shipped words, for the exact tokens the rename retired. The English noun for the role stays legal on
// purpose — `docs/repository-map.md:18` and `INSTALL.md:83` both read "the `dispatch` scheduler" — because a
// sweep that refuses prose is a sweep someone edits away the first time it annoys them, and the ruling was
// about the name, not the noun.
const RETIRED = ["SCHED_EVENT", "SCHEDULER_NICK", "MQTT_SCHED_NICK", "TABICHAT_SCHED", "SCHED_TICK_S",
  "SCHED_DISPLAY_TZ", "schedVerdict", "schedNick", "sched:"];
const retiredIn = (text: string) => RETIRED.filter((t) => text.includes(t));
const walkFiles = (path: string): string[] =>
  statSync(path).isFile() ? [path] : readdirSync(path).flatMap((n) => walkFiles(join(path, n)));
const ROOT_DIR = join(import.meta.dir, "..", "..");
// A stripped tree is a RED CELL, not a stack trace: a missing word-file or `docs/` drops out of the walk and
// the coverage cell below answers with a count that no longer adds up. (Measured: an earlier draft threw
// ENOENT from `walkFiles` when run against a copy that carried `src/` only.)
const RETIRED_SURFACE = [
  ...moduleFiles.map((f) => join(MOD, f)),
  ...(existsSync(join(ROOT_DIR, "docs")) ? walkFiles(join(ROOT_DIR, "docs")).sort() : []),
  join(ROOT_DIR, "INSTALL.md"),
  join(ROOT_DIR, "CHANGELOG.md"),
].filter((f) => existsSync(f));
const shortOf = (f: string) => f.slice(ROOT_DIR.length + 1);
check("CELL (r) nothing on the shipped surface calls the entity a name it carried before R-3030",
  RETIRED_SURFACE.flatMap((f) => retiredIn(readFileSync(f, "utf8")).map((t) => `${shortOf(f)}: ${t}`)), []);
check("CELL (r) …and the scan covered the module DIRECTORY plus the shipped words, so that zero is coverage",
  [RETIRED_SURFACE.filter((f) => shortOf(f).startsWith("src/extensions/tabichat-dispatch/")).length,
    RETIRED_SURFACE.length >= moduleFiles.length + 10],
  [moduleFiles.length, true]);
check("CELL (r) POSITIVE CONTROL — the predicate sees the merge's own log prefix and a re-named constant",
  [retiredIn('console.error("sched: receipt not journalled — see the exit log");').length,
    retiredIn("export const SCHEDULER_NICK = \"scheduler\";").length], [1, 1]);

// ─── 7. SOURCE-SHAPE (a grep, and it says so): the daemon really runs the gate ───────────────
const tool = readFileSync(join(MOD, "dispatch.mjs"), "utf8");
const ext = readFileSync(join(MOD, "dispatch.ts"), "utf8");
const deploy = readFileSync(join(import.meta.dir, "deploy-tabichat.sh"), "utf8");
check("the daemon takes the lock, asks the verdict, and releases it",
  [/S\.acquireLock\(/.test(tool), /S\.dispatchVerdict\(/.test(tool), /S\.releaseLock\(/.test(tool)], [true, true, true]);
// The second half is the sibling import path, which the add-on move re-pointed (the module now reads its
// installed neighbour, not the source tree's layout). What the cell guards is unchanged: the module borrows
// the room's OWN addressing predicate rather than re-implementing it.
check("routing is the recipient FIELD, and the field predicate is the room's own",
  [/recipientField\(/.test(ext), /from "\.\.\/tabichat\/mention\.ts"/.test(ext)], [true, true]);
check("the payload is built by the room's own builder, with an id from the room's own minter",
  [/roomPayload\(/.test(tool), /msgId\(/.test(tool)], [true, true]);
check("no dispatch path ever sets steer — a timer must not interrupt a lane mid-turn",
  /steer:\s*(true|1)/.test(tool), false);
check("POSITIVE CONTROL for that grep: steer is a real key the lanes do set",
  /steer/.test(readFileSync(join(import.meta.dir, "..", "extensions", "tabichat", "roommsg.ts"), "utf8")), true);
check("the daemon refuses WITHOUT a broker, non-zero, and says nothing about a default address",
  [/if \(!broker\.ok\)[\s\S]{0,160}process\.exit\(2\)/.test(tool), /mqtt:\/\/(127|localhost)/.test(tool)], [true, false]);
check("…and the transport decision is the shared one, so a scheduler cannot travel a route a lane would refuse",
  [/transportDecision\(/.test(tool), /makePemReader\(/.test(tool)], [true, true]);
check("the presence beat is retained and the last-will says offline, which is what a seat is",
  [/will:\s*\{[\s\S]{0,200}status:\s*"offline"/.test(tool), /retain:\s*true/.test(tool)], [true, true]);
check("the ledger is written before the publish, on the same lost-work principle as the exit log",
  tool.indexOf("ledgerAppend(isFire") < tool.indexOf("await publish(S.firedMessage"), true);
check("state is never a temp path in the product: the default hangs off the home agent dir",
  [/.pi\/agent\/tabichat-dispatch/.test(tool), /tmpdir\(\)/.test(tool)], [true, false]);
check("and the fire history is a table, so the columns named in the design are the columns written",
  [/LEDGER_COLUMNS/.test(ext), /ledgerLine\(/.test(tool)], [true, true]);
// The arm this module ships in, sliced the way test_deploy_closure.ts slices the tabichat one: the case
// block first, then the arrays read INSIDE it. `tabichat-dispatch)` does not match that file's
// `\n\s*tabichat\)\n` anchor, so the two arms cannot count into each other.
const dispatchArm = (deploy.match(/\n\s*tabichat-dispatch\)\n([\s\S]*?)\n\s*;;/) ?? [, ""])[1];
const armArray = (arm: string, key: string): string[] =>
  (arm.match(new RegExp(`^\\s*${key}=\\((.*)\\)$`, "m")) ?? [, ""])[1].trim().split(/\s+/).filter(Boolean);
check("THIS GATE IS REGISTERED in its own arm's GATES literal, or it is a check nobody runs (iid 13's census)",
  armArray(dispatchArm, "GATES").includes("test_dispatch.ts"), true);
check("POSITIVE CONTROL for the registration grep: the same predicate sees a gate that is not there",
  armArray(dispatchArm, "GATES").includes("test_a_gate_that_does_not_exist.ts"), false);
check("…and the arm ships the module as an add-on: LOADCHECK names the decision module, not the daemon",
  armArray(dispatchArm, "LOADCHECK"), ["dispatch.ts"]);
check("…and every member of the arm's ship set exists on disk, so `deploy` cannot be pointed at a name that left the tree",
  armArray(dispatchArm, "FILES").map((f) => existsSync(join(MOD, f))),
  armArray(dispatchArm, "FILES").map(() => true));
check("…and nothing stayed behind at the old core-tools path — a shim there is a second face (R-3028)",
  ["sched.ts", "sched.mjs", "schedule.example.cron", "test_sched.ts"].map((f) => existsSync(join(import.meta.dir, f))),
  [false, false, false, false]);

// ─── 8. the write and its outcome (spec §3: the two faults leg 1653 journalled) ──────────────
// The truth table proves the decisions; the source-shape pair under it proves the ticker makes them, and
// every grep there carries a control that reads the opposite answer when the token is gone.
{
  const flat = "chat/tabith";
  // The three states the shipped seat's predicate has, in the module that used to have none of them.
  const off = S.writeTarget({ room: "tabith", nick: "dispatch", senderTopic: false });
  const on = S.writeTarget({ room: "tabith", nick: "dispatch", senderTopic: true });
  // `topicLeaf` STRIPS what it cannot use rather than refusing, so an empty leaf needs a nick with nothing
  // safe in it at all — a name that still yields "snowman" is a leaf, and testing that one proves nothing.
  const noLeaf = S.writeTarget({ room: "tabith", nick: "\u2603\u2744\u2602", senderTopic: true });
  check("the setting OFF still writes the flat room topic — the shipped default, not a private one", [off.topic, on.topic], [flat, "chat/tabith/msg/dispatch"]);
  check("…and the per-sender leaf is the room's OWN builder's shape, not a string this module assembled",
    on.topic, `chat/${"tabith"}/msg/${"dispatch"}`);
  check("a nick with nothing topic-leaf-safe in it falls back to the flat topic AND SAYS SO, the way index.ts does",
    [noLeaf.topic === flat, /per-sender ACL does NOT apply/.test(noLeaf.why)], [true, true]);
  check("NEGATIVE — no answer this function gives is a trailing-separator topic, which is a post nobody reads",
    [off, on, noLeaf].map((x) => x.topic.endsWith("/")), [false, false, false]);
  check("…and every answer names what a silence on that topic would mean (R-3034: the module must not run deaf)",
    [off, on, noLeaf].map((x) => x.why.length > 20), [true, true, true]);
  check("POSITIVE CONTROL for the topic predicate: a nick that IS leaf-safe is not the fallback case",
    on.topic === flat, false);

  const attempt = S.ledgerRow(morning, v(morning, {}), { nowMs: NOW, msgId: "dispatch-9-cc09cc", present: true });
  const sent = S.deliveryRow(attempt, { ok: true, nowMs: NOW + 40 });
  const failedRow = S.deliveryRow(attempt, { ok: false, nowMs: NOW + 40, reason: "no PUBACK for chat/tabith within 10000ms" });
  const blank = S.deliveryRow(attempt, { ok: false, nowMs: NOW + 40, reason: "   " });
  check("an attempt row is never a delivery: what the verdict writes says fired|late, never sent",
    ["sent", "acked"].includes(attempt.outcome), false);
  check("`sent` exists only on the answered write, and it keeps the fire it belongs to",
    [sent.outcome, sent.job, sent.slot, sent.msgId, sent.to],
    ["sent", attempt.job, attempt.slot, attempt.msgId, attempt.to]);
  check("a refused or unanswered write is journalled `failed`, with the cause as the reason a test can read",
    [failedRow.outcome, failedRow.reason.includes("no PUBACK")], ["failed", true]);
  check("NEGATIVE — a failure with no words still says so, so a `failed` row can never be an empty cell",
    blank.reason, "no reason recorded");
  check("…and the reason is bounded, because a stack trace is not a ledger column",
    S.deliveryRow(attempt, { ok: false, nowMs: NOW + 1, reason: "x".repeat(400) }).reason.length <= 200, true);
  check("…and the transition never rewrites the attempt it follows — the file stays append-only",
    [attempt.outcome, attempt.reason], ["fired", v(morning, {}).reason]);
  check("the write is QoS 1 and the wait is bounded: a 3.1.1 denial answers with nothing at all",
    [S.PUBLISH_QOS, S.PUBACK_WAIT_MS_DEFAULT > 0], [1, true]);
}
{
  // Source-shape halves of the same pair: the truth table above proves the decisions, these prove the
  // ticker actually makes them, and each has a control that reads the opposite answer when the token goes.
  const has = (re: RegExp) => re.test(tool);
  check("the ticker asks the room's OWN per-sender predicate which topic it writes — the setting R-3034 says it ignored",
    has(/senderTopicEnabled\(/) && has(/S\.writeTarget\(/), true);
  check("POSITIVE CONTROL for that grep: the same predicate calls it absent when the token is not there",
    /senderTopicEnabledNeverCalled\(/.test(tool), false);
  check("no publish leaves this process at QoS 0 or unawaited — every one goes through the PUBACK wait",
    [/client\.publish\(/.test(tool), /client\.publishAsync\(`chat\/`/.test(tool), has(/qos: S\.PUBLISH_QOS/)],
    [false, false, true]);
  check("the fire's terminal row is written AFTER the publish and the attempt row BEFORE it",
    tool.indexOf("ledgerAppend(isFire") < tool.indexOf("await publish(S.firedMessage") &&
      tool.indexOf("await publish(S.firedMessage") < tool.indexOf("S.deliveryRow({ ...row, msgId: id }, { ok: true"),
    true);
  check("…and the refusal path journals `failed`, not a silence",
    has(/deliveryRow\(\{ \.\.\.row, msgId: id \}, \{ ok: false/), true);
  check("the presence beat is awaited like any other post, and a beat that stops answering is said once",
    [/await beat\(\)/.test(tool), /beatLost/.test(tool)], [true, true]);
  check("the module REFUSES to start when its own presence write is unanswered — no pretty, deaf ticker",
    [/DISPATCH_REFUSED the broker did not answer/.test(tool), /process\.exit\(2\)/.test(tool)], [true, true]);
  check("POSITIVE CONTROL: that same pair of greps is false about a file that only logs",
    [/DISPATCH_REFUSED the broker did not answer/.test("console.log('hi')"), /process\.exit\(2\)/.test("console.log('hi')")],
    [false, false]);
  check("…and the start line names the topic it will write, before the first fire rather than after the last miss",
    has(/writing \$\{WRITE\.topic\}/), true);
}

// ─── 8. THE ACK SENDER: the topic leaf is the author, never the payload (leg 1762) ──────────────
// A seat publishes a receipt TWICE (`index.ts`: the flat `_ctl` copy, and a retained copy pinned under
// `_ctl/<sender>/<id>`). The scheduler took `by` out of the JSON, so a lane could write its OWN leaf,
// name anybody it liked in the payload, and have the fire ledger say that lane received it — while the
// fire itself was cleared, so the reminder silently stopped being awaited. `ackTopic` already calls a
// receipt that does not carry its writer "the forgery-addressable topic this change exists to remove",
// and the seat already reads authorship off the leaf for the two shapes beside it (`nickFromHistTopic`,
// `nickFromMsgTopic`: "the leaf is chosen by the ACL the certificate authenticated, not by the JSON the
// sender typed"). These cells pin the reader half of `ackTopic` and the daemon's use of it, in that
// shape. The physical half — a forged receipt dropped on a live broker, an honest one journalled
// byte-identically to the old row — is the leg's fixture run, and it is recorded in the report.
const AROOM = "fixture";
check("nickFromAckTopic answers with the writer the leaf names",
  nickFromAckTopic(`chat/${AROOM}/_ctl/lead-agent/m-1`, AROOM), "lead-agent");
check("…and it round-trips with the minter whose output it reads",
  nickFromAckTopic(ackTopic(AROOM, "tlstest-a", "scheduler-1-abcdef"), AROOM), topicLeaf("tlstest-a"));
check("NEGATIVE the FLAT control topic attests no sender, so that copy of a receipt journals nothing",
  nickFromAckTopic(`chat/${AROOM}/_ctl`, AROOM), "");
check("NEGATIVE a lane-admin outcome is three levels deep, and its \"admin\" level is not read as a writer",
  nickFromAckTopic(`chat/${AROOM}/_ctl/tlstest-a/admin/m-1`, AROOM), "");
check("NEGATIVE a subscription filter is not a receipt, and neither is an empty leaf or another room's topic",
  [nickFromAckTopic(`chat/${AROOM}/_ctl/+`, AROOM),
   nickFromAckTopic(`chat/${AROOM}/_ctl//m-1`, AROOM),
   nickFromAckTopic(`chat/other/_ctl/lane-a/m-1`, AROOM)], ["", "", ""]);
check("NEGATIVE a leaf that is not the sanitised form `ackTopic` could have written is nobody's receipt",
  nickFromAckTopic(`chat/${AROOM}/_ctl/CN=lead-agent/m-1`, AROOM), "");

const senderAt = tool.indexOf("const sender = nickFromAckTopic(topic, room);");
const noLeafAt = tool.indexOf("if (!sender) {");
const retAfterNoLeaf = tool.indexOf("return;", noLeafAt);
const conflictAt = tool.indexOf("authorship conflict");
const clearAt = tool.indexOf("inflight.delete(o.id)");
const ackedAt = tool.indexOf('outcome: "acked"');
// These two cells read the module's own identity name. R-3030 retired the `sched` family from this
// surface, so the predicate — the sender the TOPIC named goes into the ledger, never the payload's word —
// is asserted against `dispatchNick`, the name this module actually carries.
check("the daemon reads the sender off the TOPIC and puts THAT in the ledger, not the payload's word",
  [senderAt > -1, /ackPayload\(o\.id, sender, dispatchNick/.test(tool), /ackPayload\(o\.id, o\.by/.test(tool)],
  [true, true, false]);
check("POSITIVE CONTROL these greps read a real file: the same predicates see the shape they are aimed at",
  [tool.includes("nickFromAckTopic"), tool.includes("dispatchNick")], [true, true]);
check("a receipt with no sender leaf returns BEFORE the ledger write and BEFORE the in-flight clear",
  [noLeafAt > senderAt, retAfterNoLeaf > noLeafAt, retAfterNoLeaf < clearAt, retAfterNoLeaf < ackedAt],
  [true, true, true, true]);
check("a payload that disagrees with its leaf is refused, NAMED out loud, and cannot settle the fire",
  [conflictAt > noLeafAt, conflictAt < clearAt, /return;\s*\}\s*const fired = inflight\.get\(o\.id\);/.test(tool)],
  [true, true, true]);
check("the refusal says both names, so the reader can tell a forgery from a typo",
  /topic names "\$\{sender\}", payload by "\$\{o\.by\}"/.test(tool), true);

// Leg 1766 (F-1765-a): the writer used to be wider than the reader, so a receipt from a nick carrying
// `.` `:` `~` `=` wrote a leaf nobody read back — and the daemon said NOTHING about it. The grammar is
// shared now (`ackTopic` composes `topicLeaf` over `sanitizeAckId` for the sender level), and the one
// silence that remains is the FLAT copy every honest ack carries (`index.ts` publishes it beside the
// pinned one), which is a duplicate rather than a miss. So the daemon distinguishes them by level count:
// two levels and unreadable is said out loud; the flat copy and the three-level lane-admin outcome are not.
check("an unreadable SENDER LEAF is refused LOUDLY — two levels under the control topic",
  [/levels\.length === 2/.test(tool), /is not a sender leaf the room's grammar writes/.test(tool)], [true, true]);
check("…and the line names the leaf it could not read, so an operator can see WHICH peer is wide",
  tool.includes('receipt not journalled: "${levels[0]}"'), true);
check("POSITIVE CONTROL that grep: the same shape with a different index does not match",
  tool.includes('receipt not journalled: "${levels[9]}"'), false);
check("the FLAT copy stays quiet (it is every honest ack's duplicate, not a miss), and it returns before the loud arm",
  [tool.indexOf("const under = topic.startsWith(") > tool.indexOf("const sender = nickFromAckTopic"),
   tool.indexOf("levels.length === 2") > tool.indexOf("const under =")], [true, true]);
check("no path in the ack arm can journal without a sender the topic named — the payload's word is never used",
  [/ackPayload\(o\.id, sender,/.test(tool), /, o\.by,/.test(tool)], [true, false]);

console.log();
if (failed) {
  console.log(`${failed} check(s) FAILED`);
  process.exitCode = 1;
} else {
  console.log(`all checks pass (${okCount} cells)`);
}
