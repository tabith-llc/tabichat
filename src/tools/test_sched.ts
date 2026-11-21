// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * Truth table for the tabichat scheduler (leg 1651).
 *   bun src/tools/test_sched.ts        (exit 1 on any failure)
 *
 * WHAT THIS GATE HOLDS, and why each half is paired. The rulings it builds to (O1342–O1349) are:
 * overlap prevented by a LOCK rather than decided per tick; a missed-fire setting carried by EVERY
 * entry and refused when it is missing; the scheduler on-room as `scheduler`; a host that is DERIVED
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
 * fire-history table there (see `stateDir` in sched.mjs and the design note's §4).
 *
 * THE SOURCE-SHAPE HALF is a grep and says so, in the `laneadmin.ts` tradition: a module can be
 * perfectly tested and still be dead code, so these cells assert the daemon really takes the lock,
 * really asks the verdict, really releases it, really refuses without a broker, and never sets `steer`;
 * and that this file is actually registered in the deploy gate list. They keep the shape. They are not
 * the proof — the physical "a line reached a lane and its ack says so" check is a later leg.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ackTopic, nickFromAckTopic, topicLeaf } from "../extensions/tabichat/roommsg.ts";
import * as S from "./sched.ts";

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
const shippedExample = S.parseSchedule(readFileSync(join(import.meta.dir, "schedule.example.cron"), "utf8"));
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
const dir = mkdtempSync(join(tmpdir(), "tabichat-sched-"));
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
  const v2 = S.schedVerdict({ entry: morning, nowMs: NOW + 60_000, dueMs: NOW + 60_000, acquired: second, targetPresent: true });
  check("CELL (a) and the verdict on a held lock posts NOTHING", [v2.fire, v2.hold, v2.event], [false, true, S.SCHED_EVENT.heldLock]);
  check("CELL (a) so across the two askers exactly ONE fire is possible, and this gate ran it with no broker at all",
    [first, second].filter((a) => a.kind === "acquired").length, 1);
  const freeVerdict = S.schedVerdict({
    entry: morning, nowMs: NOW, dueMs: NOW, targetPresent: true,
    acquired: S.acquireLock(dir, scan, holderB, NOW, NOW, alive),
  });
  check("CELL (a) POSITIVE CONTROL — a job with a free lock DOES fire, so the hold above is the lock and not the predicate",
    [freeVerdict.fire, freeVerdict.event], [true, S.SCHED_EVENT.fired]);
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
  const vTook = S.schedVerdict({ entry: staleJob, nowMs: NOW + 121_000, dueMs: NOW + 121_000, acquired: later, targetPresent: true });
  check("CELL (b) and the takeover emits the NAMED event", [vTook.event, vTook.tookOver], [S.SCHED_EVENT.takeover, true]);
  check("CELL (b) the takeover line carries the event name, so a stopped job is readable in the room",
    S.takeoverMessage(staleJob, later as { kind: "took-over"; why: string }).startsWith(S.SCHED_EVENT.takeover), true);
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
const v = (e: S.SchedEntry, over: Partial<Parameters<typeof S.schedVerdict>[0]>) =>
  S.schedVerdict({ entry: e, nowMs: NOW, dueMs: NOW, acquired: acquired(e), targetPresent: true, ...over });

check("row 1 — overlap is a lock outcome, and the verdict has no skip-or-stack option",
  v(morning, { acquired: heldAcq as never }).event, S.SCHED_EVENT.heldLock);
check("row 5 — a slept-through slot with missed=asap fires late and says late",
  ((x) => [x.fire, x.event, x.lateMs])(v(morning, { nowMs: NOW + 3_600_000 })), [true, S.SCHED_EVENT.late, 3_600_000]);
check("row 6 — the same slot with missed=skip does not fire late, and posts the skip",
  ((x) => [x.fire, x.event, x.reason.includes("skip until next fire")])(v(scan, { nowMs: NOW + 3_600_000 })),
  [false, S.SCHED_EVENT.skipped, true]);
check("row 5/6 POSITIVE CONTROL — a slot due right now is neither late nor skipped, for either setting",
  [v(morning, {}).event, v(scan, {}).event], [S.SCHED_EVENT.fired, S.SCHED_EVENT.fired]);
check("row 8 — a job addressed to a seat that is not present is recorded NOT-DELIVERED, not pending",
  ((x) => [x.fire, x.hold, x.event, x.reason.includes("not-delivered")])(v(morning, { targetPresent: false })),
  [false, true, S.SCHED_EVENT.offline, true]);
check("row 4 — an intake entry is read and held with the watcher named, never dropped in silence",
  ((x) => [x.hold, x.event, x.reason.includes("watcher")])(
    v(entryOf("*/5 * * * * intake asap bot-a id=watch /home/agent/intake/"), {})),
  [true, S.SCHED_EVENT.watcher, true]);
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
const row = S.ledgerRow(morning, v(morning, {}), { nowMs: NOW, msgId: "scheduler-1-aaaa11", present: true });
check("the row carries exactly the table's columns, in order", Object.keys(row), S.LEDGER_COLUMNS);
check("every stamp it stores is UTC", [row.utc.endsWith("+00:00") || row.utc.endsWith("Z"), row.slot.endsWith("Z")], [true, true]);
check("an on-time fire is journalled as fired, with the message id that went out",
  [row.outcome, row.msgId], ["fired", "scheduler-1-aaaa11"]);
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
const SHIPPED = ["sched.ts", "sched.mjs", "schedule.example.cron"];
const grepHits = (text: string): string[] => BANNED.filter((b) => text.includes(b));
const shippedHits = SHIPPED.map((f) => {
  const t = readFileSync(join(import.meta.dir, f), "utf8");
  return { f, hits: grepHits(t) };
}).filter((x) => x.hits.length);
check("CELL (e) the shipped scheduler surface names no fleet host, no fleet path, no guest name",
  shippedHits, []);
check("CELL (e) …and it scanned the whole set, so an empty answer is coverage and not silence",
  SHIPPED.map((f) => readFileSync(join(import.meta.dir, f), "utf8").length > 400), [true, true, true]);
check("CELL (e) POSITIVE CONTROL — the same predicate sees a token when a file does name a site",
  grepHits(`state lives in /home/agent/${BANNED[0]} on ${BANNED[5]}`).length, 2);

// ─── 7. SOURCE-SHAPE (a grep, and it says so): the daemon really runs the gate ───────────────
const tool = readFileSync(join(import.meta.dir, "sched.mjs"), "utf8");
const ext = readFileSync(join(import.meta.dir, "sched.ts"), "utf8");
const deploy = readFileSync(join(import.meta.dir, "deploy-tabichat.sh"), "utf8");
check("the daemon takes the lock, asks the verdict, and releases it",
  [/S\.acquireLock\(/.test(tool), /S\.schedVerdict\(/.test(tool), /S\.releaseLock\(/.test(tool)], [true, true, true]);
check("routing is the recipient FIELD, and the field predicate is the room's own",
  [/recipientField\(/.test(ext), /from "\.\.\/extensions\/tabichat\/mention\.ts"/.test(ext)], [true, true]);
check("the payload is built by the room's own builder, with an id from the room's own minter",
  [/roomPayload\(/.test(tool), /msgId\(/.test(tool)], [true, true]);
check("no scheduler path ever sets steer — a timer must not interrupt a lane mid-turn",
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
  [/.pi\/agent\/tabichat-scheduler/.test(tool), /tmpdir\(\)/.test(tool)], [true, false]);
check("and the fire history is a table, so the columns named in the design are the columns written",
  [/LEDGER_COLUMNS/.test(ext), /ledgerLine\(/.test(tool)], [true, true]);
check("THIS GATE IS REGISTERED, or it is a check nobody runs (the census is the reason it exists)",
  /GATES\+=\((?:[^\n]*\s)?test_sched\.ts(?:\s[^\n]*)?\)/.test(deploy), true);
check("POSITIVE CONTROL for the registration grep: the same predicate sees a gate that is not there",
  /GATES\+=\((?:[^\n]*\s)?test_a_gate_that_does_not_exist\.ts(?:\s[^\n]*)?\)/.test(deploy), false);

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
check("the daemon reads the sender off the TOPIC and puts THAT in the ledger, not the payload's word",
  [senderAt > -1, /ackPayload\(o\.id, sender, schedNick/.test(tool), /ackPayload\(o\.id, o\.by/.test(tool)],
  [true, true, false]);
check("POSITIVE CONTROL these greps read a real file: the same predicates see the shape they are aimed at",
  [tool.includes("nickFromAckTopic"), tool.includes("schedNick")], [true, true]);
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
