// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * Truth table for the tabichat dispatch module (legs 1651, 1677).
 *   bun src/tools/test_dispatch.ts        (exit 1 on any failure)
 *
 * WHAT THIS GATE HOLDS, and why each half is paired. The rulings it builds to are O1342–O1349 for the
 * lock, the clock and the identity, plus the four owner words of 2026-11-20 (O1406–O1410) for the
 * per-job settings. They are: a double-run prevented by a LOCK, with a per-job `overlap` field that
 * decides only the fate of a fire that lost the lock; a per-job catch-up setting whose absence means
 * skip-and-log; the scheduler on-room as `dispatch`; a host that is DERIVED and never named; state
 * stored in UTC; and a sender identity that is checked before it posts. Each is a gate, and every gate
 * here gets its rejection case, because a check that only passes the happy path is the class this
 * project has been bitten by.
 *
 *   (a) a second fire while the lock is held produces no duplicate post   → a free lock does fire
 *   (b) a stale lock taken over emits the named event                     → a live holder is not taken
 *   (c) a job that declares no catch-up setting is accepted, and takes     → a job that declares `asap`
 *       skip-and-log (O1407)                                                 still fires late
 *   (c2) an `overlap=` value that is not one of the two is refused         → the same line with a
 *       (O1406), and neither value runs while the lock is held               declared value is accepted
 *   (d) a wall-time authoring round-trip prints the UTC value             → a bad zone is refused, and a
 *                                                                          UTC entry echoes UTC with no
 *                                                                          conversion to make
 *   (e) no fleet name, fleet path or guest name in the shipped surface    → the same predicate sees the
 *                                                                          token when it is present
 *   (f) a sender identity that would be rewritten into another topic leaf → the default nick posts as
 *       is refused before it connects (O1408, O1410)                       itself, and is granted as
 *                                                                          itself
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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// (c) — catch-up: O1407 makes the column optional, so the absence is an answer, not a refusal.
check("CELL (c) a job that declares NO catch-up column is accepted and takes skip",
  ((r) => (r.ok ? [r.entry.missed, r.entry.overlap] : `refused — ${r.error}`))(
    S.parseScheduleLine("0 8 * * * cron bot-a id=x hello there", 1)),
  ["skip", "hold-and-log"]);
check("CELL (c) POSITIVE CONTROL — the same line with `asap` parses as asap (so the default is the column's absence)",
  ((r) => (r.ok ? r.entry.missed : "refused"))(S.parseScheduleLine("0 8 * * * cron asap bot-a id=x hello there", 7)),
  "asap");
check("CELL (c) and skip declared is the same answer as saying nothing, which is what a default must be",
  ((r) => (r.ok ? r.entry.missed : "refused"))(S.parseScheduleLine("0 8 * * * cron skip bot-a id=x hello", 7)),
  "skip");
check("CELL (c) A MISSPELT CATCH-UP VALUE IS STILL REFUSED AT AUTHORING — the columns shift, the recipient " +
      "slot eats the typo, and the required id= is then gone",
  refusal("0 8 * * * cron maybe bot-a id=x hello there").startsWith("no id="), true);
check("CELL (c) …and so is `stack`, the option the lock replaced: it is read as a recipient, not honoured",
  refusal("0 8 * * * cron stack bot-a id=x hello there").startsWith("no id="), true);
check("CELL (c) the default is not negotiable from the option list either — `missed=` is not an option",
  refusal("0 8 * * * cron asap bot-a id=x missed=skip hello").startsWith("unknown option"), true);

// (c2) — overlap: O1406 makes it per-job, O1409 gives it a default, R-3020 bounds its values.
check("CELL (c2) a declared `overlap=hold-and-log` is the entry's answer",
  ((r) => (r.ok ? r.entry.overlap : "refused"))(
    S.parseScheduleLine("0 8 * * * cron asap bot-a id=x overlap=hold-and-log hello", 1)),
  "hold-and-log");
check("CELL (c2) and a declared `overlap=drop-and-log` is a different, observably different answer",
  ((r) => (r.ok ? r.entry.overlap : "refused"))(
    S.parseScheduleLine("0 8 * * * cron asap bot-a id=x overlap=drop-and-log hello", 1)),
  "drop-and-log");
check("CELL (c2) NEGATIVE — a value that would stack two runs is refused, by name",
  refusal("0 8 * * * cron asap bot-a id=x overlap=stack hello").startsWith("overlap 'stack' is not one of"), true);
check("CELL (c2) NEGATIVE — so is `run-anyway`, the other shape of the same request",
  refusal("0 8 * * * cron asap bot-a id=x overlap=run-anyway hello").includes("nothing here runs a second copy"), true);
check("CELL (c2) NEGATIVE — and an empty `overlap=` is a refusal, not a silent default",
  refusal("0 8 * * * cron asap bot-a id=x overlap= hello").startsWith("overlap ''"), true);
check("CELL (c2) the two values are the whole set: no third value exists to stack with",
  S.OVERLAP_VALUES, ["hold-and-log", "drop-and-log"]);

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

// ─── 1b. THE BOTH-HALVES TABLE: each per-job setting, its accepted forms and its refusals ────
// One table, three fields, every value in both directions. The accepted half names the answer the
// entry must carry; the refused half names the sentence the author must be told.
const accepted: [string, [string, string, string]][] = [
  ["0 8 * * * cron asap bot-a id=t1 hi",                 ["asap", "hold-and-log", "bot-a"]],
  ["0 8 * * * cron skip bot-a id=t2 hi",                 ["skip", "hold-and-log", "bot-a"]],
  ["0 8 * * * cron bot-a id=t3 hi",                       ["skip", "hold-and-log", "bot-a"]],
  ["0 8 * * * cron bot-a id=t4 overlap=hold-and-log hi",  ["skip", "hold-and-log", "bot-a"]],
  ["0 8 * * * cron bot-a id=t5 overlap=drop-and-log hi",  ["skip", "drop-and-log", "bot-a"]],
  ["0 8 * * * cron asap bot-a id=t6 overlap=drop-and-log hi", ["asap", "drop-and-log", "bot-a"]],
  ["0 8 * * * cron skip wren,courier id=t7 overlap=hold-and-log hi", ["skip", "hold-and-log", "wren,courier"]],
];
for (const [line, want] of accepted) {
  const r = S.parseScheduleLine(line, 1);
  check(`table ACCEPT ${line}`, r.ok ? [r.entry.missed, r.entry.overlap, r.entry.to] : `refused — ${r.error}`, want);
}
const refused: [string, string][] = [
  ["0 8 * * * cron asap bot-a id=t8 overlap=hold hi", "overlap 'hold' is not one of"],
  ["0 8 * * * cron asap bot-a id=t9 overlap=DROP-AND-LOG hi", "overlap 'DROP-AND-LOG' is not one of"],
  ["0 8 * * * cron asap bot-a id=t10 overlap=drop-and-log,hold hi", "overlap 'drop-and-log,hold' is not one of"],
  ["0 8 * * * cron asap all id=t11 hi", "is the room-wide value"],
  ["0 8 * * * cron asap @all id=t12 hi", "is the room-wide value"],
  ["0 8 * * * cron asap bot-a id=t13 tz=Local hi", "is not an IANA name"],
  ["0 8 * * * cron asap bot-a id=t14 stale=0 hi", "stale '0' is not a positive number"],
  ["0 8 * * * cron asap bot-a overlap=drop-and-log hi", "no id="],
  ["0 8 * * * cron asap bot-a id=t15 id=t16 hi", "appears twice"],
];
for (const [line, needle] of refused)
  check(`table REFUSE ${line}`, refusal(line).startsWith(needle) || refusal(line).includes(needle), true);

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

check("row 1 — the lock answers the double-run, and a held fire does not run whatever its entry says",
  v(morning, { acquired: heldAcq as never }).event, S.DISPATCH_EVENT.heldLock);
check("row 1b — under the default `hold-and-log` the slot is kept, the hold is logged, and nothing runs",
  ((x) => [x.fire, x.hold, x.drop, x.event, x.reason.includes("held by"), x.reason.includes("retried")])(
    v(morning, { acquired: heldAcq as never })),
  [false, true, false, S.DISPATCH_EVENT.heldLock, true, true]);
// The same tick, the same held lock, the other declared value: R-3020 says the only thing that may
// differ is what becomes of the slot, so these two cells are the pair that proves it.
const dropJob = entryOf("0 8 * * * cron asap bot-a id=drop-once overlap=drop-and-log keep the queue tidy");
const dropHeld = v(dropJob, { acquired: heldAcq as never });
const holdHeld = v(morning, { acquired: heldAcq as never });
check("row 1c — and under `drop-and-log` the fire STILL does not run: the field cannot switch the lock off",
  [dropHeld.fire, dropHeld.hold, dropHeld.event], [false, true, S.DISPATCH_EVENT.heldLock]);
check("row 1c …but the hold is observable as a different decision, in the verdict and in the reason line",
  [dropHeld.drop, dropHeld.reason !== holdHeld.reason, dropHeld.reason.includes("given up")], [true, true, true]);
check("row 1d NEITHER VALUE LOSES THE RECORD — both still name the event that a reader sees",
  [holdHeld.event === S.DISPATCH_EVENT.heldLock, dropHeld.event === S.DISPATCH_EVENT.heldLock], [true, true]);
check("row 1e — so a tick, per job, can produce at most one run: two askers, one acquired",
  [holdHeld.fire, dropHeld.fire].filter(Boolean).length, 0);
check("row 1 — overlap is a lock outcome, and the verdict has no skip-or-stack option",
  v(morning, { acquired: heldAcq as never }).event, S.DISPATCH_EVENT.heldLock);
check("row 5 — a slept-through slot with missed=asap fires late and says late",
  ((x) => [x.fire, x.event, x.lateMs])(v(morning, { nowMs: NOW + 3_600_000 })), [true, S.DISPATCH_EVENT.late, 3_600_000]);
check("row 6 — the same slot with missed=skip does not fire late, and posts the skip",
  ((x) => [x.fire, x.event, x.reason.includes("skip until next fire")])(v(scan, { nowMs: NOW + 3_600_000 })),
  [false, S.DISPATCH_EVENT.skipped, true]);
check("row 5/6 POSITIVE CONTROL — a slot due right now is neither late nor skipped, for either setting",
  [v(morning, {}).event, v(scan, {}).event], [S.DISPATCH_EVENT.fired, S.DISPATCH_EVENT.fired]);
// CELL (c) at the fire end: the catch-up default must be proven by what a job DOES, not only by what
// it parses to. A job that declares nothing is the quiet case O1407 named.
const quietJob = entryOf("0 8 * * * cron bot-a id=undeclared check the queue");
check("row 6b — a job that declares NO catch-up setting does not fire late; it skips and says how late",
  ((x) => [x.fire, x.event, x.reason.includes("missed 3600s"), x.reason.includes("skip until next fire")])(
    v(quietJob, { nowMs: NOW + 3_600_000 })),
  [false, S.DISPATCH_EVENT.skipped, true, true]);
check("row 6b POSITIVE CONTROL — the same slept-through slot with `asap` declared DOES fire late",
  ((x) => [x.fire, x.event])(v(morning, { nowMs: NOW + 3_600_000 })), [true, S.DISPATCH_EVENT.late]);
check("row 6c — the slot is given up by a skip and by a dropped hold, and is kept by a held lock and by an " +
      "addressee that is away",
  [S.slotIsGivenUp(v(quietJob, { nowMs: NOW + 3_600_000 })), S.slotIsGivenUp(dropHeld),
   S.slotIsGivenUp(holdHeld), S.slotIsGivenUp(v(morning, { targetPresent: false }))],
  [true, true, false, false]);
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
check("a fire that lost the lock under `drop-and-log` is journalled as dropped, never as a silent nothing",
  ((x) => [x.outcome, x.reason.includes("held by")])(S.ledgerRow(dropJob, dropHeld, { nowMs: NOW })),
  ["dropped", true]);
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

// ─── 6b. CELL (f): the sender identity is checked as an identity, not rewritten as a string ────
check("CELL (f) the shipped default nick is `dispatch` (O1408)", S.DISPATCH_NICK, "dispatch");
check("CELL (f) the default is topic-leaf-safe as written, so its grant and its topic name one lane",
  ((x) => [x.ok, x.nick])(S.senderNickVerdict(S.DISPATCH_NICK)), [true, "dispatch"]);
check("CELL (f) a nick that sanitises to a DIFFERENT leaf is refused — that is the silent-grant case",
  ((x) => [x.ok, x.why.includes("sanitises to")])(S.senderNickVerdict("dis patch")), [false, true]);
check("CELL (f) …and so is one carrying a topic wildcard, which would address levels it does not own",
  S.senderNickVerdict("dispatch/#").ok, false);
check("CELL (f) and an empty value is refused, not borrowed back from the default at publish time",
  ((x) => [x.ok, x.nick])(S.senderNickVerdict("   ")), [false, ""]);
check("CELL (f) POSITIVE CONTROL — the env form a site actually sets is accepted unchanged",
  ((x) => [x.ok, x.nick])(S.senderNickVerdict("sched-nightly")), [true, "sched-nightly"]);

// ─── 6c. CELL (e): the shipped surface names no site (B4) ─────────────────────────────────────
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
check("CELL (f) the daemon checks its identity BEFORE it connects, and exits non-zero on a bad one",
  [/S\.senderNickVerdict\(dispatchNick\)/.test(tool), /refusing to start/.test(tool)], [true, true]);
check("CELL (f) and the writer honours the room's own per-sender gate instead of always writing the flat topic",
  [/senderTopicEnabled\(env\)/.test(tool), /S\.writeTarget\(\{ room, nick: dispatchNick, senderTopic: senderTopicEnabled\(env\) \}\)/.test(tool)], [true, true]);
check("CELL (f) POSITIVE CONTROL — the flat topic is still the shipped default arm, so nothing moves alone",
  /const flat = `chat\/\$\{o\.room\}`/.test(ext), true);
check("a slot given up by `skip` or by a dropped hold is advanced, so neither is retried forever",
  /if \(S\.slotIsGivenUp\(v\)\) job\.dueMs = S\.nextFireUtc\(e, job\.dueMs\)/.test(tool), true);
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
      tool.indexOf("const via = await carriage") < tool.indexOf("outcome: verdict.outcome"),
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

// ─── 8. #54 — PUBACK is not carriage: the delivery row says what was OBSERVED ─────────────────
// The 0.1.5 live trial measured the hole: a publish to a leaf its certificate is not granted is
// answered with a PUBACK and routed nowhere — the ledger held 16 `sent` rows and the room held zero
// delivery lines. The fix adds the observables the trial itself named (the publisher's own echo, and
// a peer's receipt) and a third outcome for their absence. The echo observable is physically measured
// on the fixture by test_hold_journal_broker.ts; these cells hold the verdict logic and the wiring shape.
const CRUISE_ID = "dispatch-7-abcdef";
const vEcho = S.carriageVerdict({ carriage: "echo", waitMs: 10_000, topic: "chat/tabith", id: CRUISE_ID });
const vAck = S.carriageVerdict({ carriage: "ack", waitMs: 10_000, topic: "chat/tabith", id: CRUISE_ID });
const vNone = S.carriageVerdict({ carriage: "none", waitMs: 10_000, topic: "chat/tabith", id: CRUISE_ID });
check("#54 an echo IS carriage: the row says sent and names the subscription the echo came back on",
  [vEcho.outcome, vEcho.reason.includes("echoed it back on chat/tabith")], ["sent", true]);
check("#54 a peer's receipt IS carriage at the far side: sent, and the reason says WHICH observable arrived",
  [vAck.outcome, vAck.reason.includes("receipt"), vAck.reason.includes(CRUISE_ID)], ["sent", true, true]);
check("#54 PAIRED NEGATIVE — no echo and no receipt is `unconfirmed`, NEVER `sent`, and says treat as NOT delivered",
  [vNone.outcome, vNone.outcome === S.DELIVERY.sent, vNone.reason.includes("NOT delivered"),
   vNone.reason.includes("routing-denied"), vNone.reason.includes(CRUISE_ID), vNone.reason.includes("10000ms")],
  ["unconfirmed", false, true, true, true, true]);
check("#54 the outcome vocabulary is exactly three, and `failed` still means the write itself was refused",
  [Object.keys(S.DELIVERY).sort(), S.DELIVERY.failed, S.DELIVERY.sent, S.DELIVERY.unconfirmed],
  [["failed", "sent", "unconfirmed"], "failed", "sent", "unconfirmed"]);
check("#54 the echo window parses from env, and a non-number or a non-positive value keeps the default — a zero window would call every carried fire unconfirmed",
  [S.echoWaitMs("5000"), S.echoWaitMs(undefined), S.echoWaitMs("abc"), S.echoWaitMs("0"), S.echoWaitMs("-5"), S.ECHO_WAIT_ENV],
  [5000, S.ECHO_WAIT_MS_DEFAULT, S.ECHO_WAIT_MS_DEFAULT, S.ECHO_WAIT_MS_DEFAULT, S.ECHO_WAIT_MS_DEFAULT, "MQTT_DISPATCH_ECHO_WAIT_MS"]);
const baseRow = S.ledgerRow(entryOf(MORNING), { fire: true, lateMs: 0, hold: false, drop: false, event: "", reason: "", slot: "08:00" },
  { nowMs: NOW, msgId: CRUISE_ID, present: true });
const unconfRow = S.deliveryRow(baseRow, { ok: false, nowMs: NOW + 1, outcome: vNone.outcome, reason: vNone.reason });
check("#54 the unconfirmed row keeps every attempt column and speaks with the verdict's own voice",
  [unconfRow.outcome, unconfRow.job, unconfRow.msgId, unconfRow.to, unconfRow.present, unconfRow.reason === vNone.reason],
  ["unconfirmed", baseRow.job, CRUISE_ID, baseRow.to, "yes", true]);
const legacySent = S.deliveryRow(baseRow, { ok: true, nowMs: NOW + 1 });
const legacyFailed = S.deliveryRow(baseRow, { ok: false, nowMs: NOW + 1, reason: "socket closed" });
check("#54 the legacy mapping is unchanged for callers that pass no outcome: ok->sent with the PUBACK reason, else failed with the given reason",
  [legacySent.outcome, legacySent.reason, legacyFailed.outcome, legacyFailed.reason],
  ["sent", "broker acknowledged the write (PUBACK)", "failed", "socket closed"]);
check("#54 the daemon subscribes to the topic it writes — the echo is the carriage signal and it arrives on that subscription",
  /client\.subscribe\(WRITE\.topic\)/.test(tool), true);
check("#54 the fire path waits on the echo and journals the verdict's outcome and reason — `sent` never appears from a bare PUBACK again",
  [/const carriage = waitEcho\(id\)/.test(tool), /carriageVerdict\(\{ carriage: via \?\? "none"/.test(tool), /outcome: verdict\.outcome/.test(tool)],
  [true, true, true]);
check("#54 BOTH settle paths exist and name their observable: the echo branch settles \"echo\", the journalled-receipt path settles \"ack\"",
  [tool.includes('settle("echo")'), tool.includes('wait("ack")')], [true, true]);
check("#54 the fire goes in-flight when published, so a receipt arriving mid-wait is journalled and can settle it",
  [tool.indexOf("await publish(S.firedMessage") < tool.indexOf("inflight.set(id,")], [true]);
// REWORK (#54, flash6's DEFECTS at 849100ad): the observable arms BEFORE the PUBACK wait, because a
// prompt broker echoes back before its own ack resolves (measured ECHO 1579 ms vs PUBACK 1580 ms) —
// the old order missed exactly those fires and called every prompt fire unconfirmed. The control below
// reads the OPPOSITE answer if the arm moves back after the publish.
check("#54 the carriage observable is armed BEFORE the PUBACK wait, so an echo that beats the acknowledgement is still seen",
  [tool.indexOf("const carriage = waitEcho(id)") < tool.indexOf("await publish(S.firedMessage")], [true]);
check("#54 POSITIVE CONTROL that the arm-order grep reads a real file: the publish is awaited after the arm, and the wait is collected after the publish",
  [tool.indexOf("await publish(S.firedMessage") > tool.indexOf("const carriage = waitEcho(id)"),
   tool.indexOf("const via = await carriage") > tool.indexOf("await publish(S.firedMessage")],
  [true, true]);
check("#54 NEGATIVE control: the ack arm's non-journalled paths cannot settle the wait — the settle sits after the sender checks",
  [tool.indexOf('wait("ack")') > tool.indexOf("const sender = nickFromAckTopic"),
   tool.indexOf('wait("ack")') > tool.indexOf("topicLeaf(o.by) !== sender")], [true, true]);

// ─── tabichat#55 — slot dedup across tickers: the lock serialises, the shared history remembers ─────
// The measured defect: two processes shared one schedule, one ledger and one lock; at the boundary
// both owed the same slot, each fired it once through the freed lock, and both fired rows reached the
// journal. The lock was never wrong about concurrency — it simply cannot remember ownership, and the
// verdict took no history-derived input. These cells pin the repaired contract in every direction.
{
  const j55 = entryOf(MORNING);
  const t55 = Date.parse("2026-12-17T02:00:00.000Z");
  const row55 = (outcome: string, slotIso: string, job = j55.id) =>
    S.ledgerLine({ utc: slotIso, job, slot: slotIso, outcome, reason: "", msgId: `dispatch-1-aabb${outcome.length}cd`, to: j55.to, present: "yes" });
  const hist55 = [
    row55("fired", "2026-12-17T01:00:00.000Z"),
    row55("held", "2026-12-17T02:00:00.000Z"),
    row55("fired", "2026-12-17T02:00:00.000Z"),
    row55("sent", "2026-12-17T02:00:00.000Z"),
    row55("skipped", "2026-12-17T03:00:00.000Z"),
  ].join("\n") + "\n";
  check("#55 slotFiredMs reads ONLY fire-attempt rows — a held/skipped/delivery row does not consume a slot",
    S.slotFiredMs(hist55, j55.id), t55);
  check("#55 and a history holding only non-fire rows answers null — the first ticker is never refused",
    [S.slotFiredMs(row55("held", "2026-12-17T02:00:00.000Z") + "\n", j55.id),
     S.slotFiredMs(row55("skipped", "2026-12-17T02:00:00.000Z") + "\n", j55.id),
     S.slotFiredMs("", j55.id)],
    [null, null, null]);
  check("#55 a naive stamp is skipped, never read against this box's clock (root §13)",
    S.slotFiredMs(S.ledgerLine({ utc: "2026-12-17 02:00:00", job: j55.id, slot: "2026-12-17 02:00:00", outcome: "fired", reason: "", msgId: "x", to: j55.to, present: "yes" }) + "\n", j55.id),
    null);
  check("#55 torn lines skip and another job's rows are invisible to this job's history",
    [S.slotFiredMs(`not json\n${row55("fired", "2026-12-17T01:30:00.000Z")}\n`, j55.id),
     S.slotFiredMs(row55("fired", "2026-12-17T01:30:00.000Z", "other-job") + "\n", j55.id)],
    [Date.parse("2026-12-17T01:30:00.000Z"), null]);

  // The verdict face, one acquired lock reused as a pure argument.
  const ldir55 = join(dir, "locks-55");
  mkdirSync(ldir55, { recursive: true });
  const acq55 = S.acquireLock(ldir55, j55, holderA, t55, t55, alive);
  const base55 = { entry: j55, nowMs: t55, dueMs: t55, acquired: acq55, targetPresent: true };
  const dup55 = S.dispatchVerdict({ ...base55, consumedMs: t55 });
  check("#55 a slot EQUAL to the newest fired slot is refused as a duplicate — the trial's own shape",
    [dup55.fire, dup55.hold, dup55.drop, dup55.event],
    [false, false, true, S.DISPATCH_EVENT.duplicate]);
  check("#55 and the refusal NAMES both slots — the row a reader gets says what was answered and by when",
    [dup55.slot, dup55.reason.includes(new Date(t55).toISOString()), dup55.reason.includes("refused duplicate")],
    [new Date(t55).toISOString(), true, true]);
  check("#55 an OLDER due slot than the history is refused too — the boundary does not move backwards",
    S.dispatchVerdict({ ...base55, dueMs: t55 - 3_600_000, consumedMs: t55 }).event,
    S.DISPATCH_EVENT.duplicate);
  check("#55 POSITIVE CONTROL that the check is the history and not the predicate: a newer due slot fires unchanged",
    [S.dispatchVerdict({ ...base55, nowMs: t55 + 3_600_000, dueMs: t55 + 3_600_000, consumedMs: t55 }).fire,
     S.dispatchVerdict({ ...base55, nowMs: t55 + 3_600_000, dueMs: t55 + 3_600_000, consumedMs: t55 }).event],
    [true, S.DISPATCH_EVENT.fired]);
  check("#55 UNKNOWN history falls through to the shipped behaviour — omitted field and explicit null agree",
    [S.dispatchVerdict(base55).fire, S.dispatchVerdict({ ...base55, consumedMs: null }).fire,
     S.dispatchVerdict(base55).event],
    [true, true, S.DISPATCH_EVENT.fired]);
  check("#55 the duplicate row is journalled as its own outcome — the refusal is visible, never silence",
    S.ledgerRow(j55, dup55, { nowMs: t55 + 1 }).outcome, "duplicate");
  check("#55 the refused slot is GIVEN UP, so the clock moves on and cannot spin on an answered boundary",
    S.slotIsGivenUp(dup55), true);

  // The trial shape end-to-end on real files: A fires and journals under the lock; B acquires the
  // FREED lock, consults the shared history exactly as the runner wiring does, and is refused.
  const dirB = mkdtempSync(join(tmpdir(), "tabichat-dispatch-55b-"));
  const locksB = join(dirB, "locks");
  mkdirSync(locksB, { recursive: true });
  const ledgerB = join(dirB, "ledger.jsonl");
  writeFileSync(ledgerB, "");
  const nowB = Date.UTC(2026, 11, 17, 2, 0, 0);
  const selfB55 = { boot: "cccc33", pid: 4203 };
  const aliveB = { boot: "cccc33", pidAlive: () => true };
  // ticker A: owns the lock, fires, journals write-first, releases.
  const acqA = S.acquireLock(locksB, j55, holderA, nowB, nowB, alive);
  const vA = S.dispatchVerdict({ entry: j55, nowMs: nowB, dueMs: nowB, acquired: acqA, targetPresent: true });
  writeFileSync(ledgerB, S.ledgerLine(S.ledgerRow(j55, vA, { nowMs: nowB + 290, msgId: "dispatch-1-00af0d", present: true })) + "\n");
  S.releaseLock(locksB, j55.id, holderA);
  // ticker B: the freed lock hands it a green acquire with the SAME in-memory inputs it had at boot…
  const acqB = S.acquireLock(locksB, j55, selfB55, nowB + 70, nowB, aliveB);
  check("#55 B really did acquire the freed lock — the exclusion handed it a green door, as in the trial",
    acqB.kind, "acquired");
  // …but the wiring consults the shared history before the verdict, and the history answers.
  const consumedB = S.slotFiredMs(readFileSync(ledgerB, "utf8"), j55.id);
  const vB = S.dispatchVerdict({ entry: j55, nowMs: nowB + 70, dueMs: nowB, acquired: acqB, targetPresent: true, consumedMs: consumedB });
  writeFileSync(ledgerB, readFileSync(ledgerB, "utf8") + S.ledgerLine(S.ledgerRow(j55, vB, { nowMs: nowB + 360, present: true })) + "\n");
  S.releaseLock(locksB, j55.id, selfB55);
  const rowsB = readFileSync(ledgerB, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  check("#55 TWO TICKERS ON ONE SLOT produce exactly ONE fired row AND one visible duplicate row — not two fires, not silence",
    [rowsB.filter((r) => r.outcome === "fired" || r.outcome === "late").length,
     rowsB.filter((r) => r.outcome === "duplicate").length],
    [1, 1]);
  // No starvation: A's next boundary is newer than the consumed slot and still fires.
  const nextSlot = S.nextFireUtc(j55, nowB);
  const vNext = S.dispatchVerdict({ entry: j55, nowMs: nextSlot as number, dueMs: nextSlot, acquired: acqA, targetPresent: true, consumedMs: consumedB });
  check("#55 NO STARVATION introduced: the very next boundary after a consumed slot fires normally",
    [vNext.fire, vNext.event], [true, S.DISPATCH_EVENT.fired]);
  rmSync(dirB, { recursive: true, force: true });
  rmSync(ldir55, { recursive: true, force: true });
  S.releaseLock(dir, j55.id, holderA);
}

console.log();
if (failed) {
  console.log(`${failed} check(s) FAILED`);
  process.exitCode = 1;
} else {
  console.log(`all checks pass (${okCount} cells)`);
}
