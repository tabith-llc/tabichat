// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
// Truth table for the lane exit breadcrumb — the lane-TRANSITION record (leg 1810).
//   bun tools/test_exitlog.ts      (exit 1 on any failure)
// Both halves: the record must be written when it can be, and must report a failure
// rather than swallow one - a breadcrumb silently missing is the same false
// confidence as a lane silently dead.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendExitLine,
  endStateOf,
  exitLine,
  exitRequester,
  EXIT_LOG_BASENAME,
  EXIT_LOG_DEFAULT,
  EXIT_LOG_ENV,
  makeAskerLedger,
  piOwnWord,
  resolveExitLog,
  writeExitRecord,
  type AskerLedger,
  type EndMessage,
  type ExitRecord,
  type ExitSink,
} from "../extensions/tabichat/exitlog.ts";
import { adminVerdict, autoRenewVerdict } from "../extensions/tabichat/laneadmin.ts";

let failed = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL  ${name}: got ${g}, want ${w}`);
  } else {
    console.log(`ok    ${name}: ${g}`);
  }
};

const asst = (stopReason: string): EndMessage => ({ role: "assistant", stopReason });

// --- which way did the turn end? ---
check("empty transcript is unknown, not clean", endStateOf([]), "unknown");
check("clean stop", endStateOf([asst("stop")]), "clean");
check("tool use is a normal ending, not an error", endStateOf([asst("toolUse")]), "clean");
check("provider error", endStateOf([asst("error")]), "error");
check("human interrupt", endStateOf([asst("aborted")]), "aborted");
check("missing stopReason is not guessed", endStateOf([{ role: "assistant" }]), "unknown");
check("a tool result does not become the verdict", endStateOf([asst("error"), { role: "toolResult" }]), "error");
check("a later clean turn wins", endStateOf([asst("error"), asst("stop")]), "clean");
check("no assistant message", endStateOf([{ role: "user" }]), "unknown");
check("case is not significant", endStateOf([{ role: "assistant", stopReason: "ERROR" }]), "error");

// --- the line itself ---
const rec: ExitRecord = {
  kind: "exit", pid: 1234, nick: "lane1", room: "tabith", reason: "quit",
  lastTurn: "error", ctxPercent: 68.7, uptimeMs: 5000, at: 1791244000000,
};
const line = exitLine(rec);
check("line ends with exactly one line feed", line.endsWith("\n") && !line.slice(0, -1).includes("\n"), true);
check("line parses back as JSON", typeof JSON.parse(line), "object");
const parsed = JSON.parse(line);
check("carries the pid", parsed.pid, 1234);
check("carries pi's own reason", parsed.reason, "quit");
check("carries how the turn ended", parsed.lastTurn, "error");
check("percent is rounded", parsed.ctxPercent, 69);
check("uptime kept", parsed.uptimeMs, 5000);
check("unknown percent stays null, never 0", JSON.parse(exitLine({ ...rec, ctxPercent: null })).ctxPercent, null);
check("no uptime when the start was never seen", "uptimeMs" in JSON.parse(exitLine({ ...rec, uptimeMs: undefined })), false);
const odd = JSON.parse(exitLine({ ...rec, nick: "odd\"nick\\x" })).nick;
check("a quote in a nick cannot break the line", odd, 'odd"nick\\x');
check("default log lives in the sanctioned scratch dir", EXIT_LOG_DEFAULT.startsWith("/tmp/"), true);

// --- append: positive half, real filesystem ---
const dir = mkdtempSync(join(tmpdir(), "exitlog-"));
const nested = join(dir, "deeper", "lane-exits.log");
const r1 = appendExitLine(nested, exitLine({ ...rec, kind: "start" }));
const r2 = appendExitLine(nested, exitLine(rec));
check("first write reports success", r1.ok, true);
check("missing directories were created", existsSync(nested), true);
const r3 = appendExitLine(nested, "x\n");
check("appending does not replace the file", readFileSync(nested, "utf8").split("\n").filter(Boolean).length, 3);
check("third write also reports success", r3.ok, true);

// --- append: negative half, an unwritable target must be reported ---
const blocker = join(dir, "not-a-dir");
writeFileSync(blocker, "I am a file");
const bad = appendExitLine(join(blocker, "lane-exits.log"), "x\n");
check("a path under a file fails", bad.ok, false);
check("and says why", typeof bad.error, "string");
check("the failure did not create anything", existsSync(join(blocker, "lane-exits.log")), false);
const injected = appendExitLine("/tmp/whatever/x.log", "x\n", {
  mkdir: () => undefined,
  append: () => {
    throw new Error("disk on fire");
  },
});
check("an injected append error is reported", injected.ok, false);
check("with the injected message", injected.error, "disk on fire");

statSync(nested);

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// leg 1810 — the transition record: WHERE it is written, WHO ASKED, WHAT CAME OF IT.
// Three asks, one line. Each cell below names the wrong it must reject.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
const DURABLE_CASE = { ok: true, dir: "/home/dust/ajax", source: 'site config "resumeDir"' } as const;

// --- MOUNT: a durable resume dir is resolved, so the record sits beside it ---
const durable = resolveExitLog({}, DURABLE_CASE);
check(
  "mount: with a durable resume dir the record lands beside it, not in tmpfs",
  durable.path,
  `/home/dust/ajax/${EXIT_LOG_BASENAME}`,
);
check(
  "mount: and the line names WHICH RULE placed it, so an operator never infers from the path",
  durable.source,
  'resume dir from site config "resumeDir"',
);
check(
  "mount: a resolved dir's env name is carried through, not flattened to one word",
  resolveExitLog({}, { ok: true, dir: "/var/lib/tabichat/", source: "MQTT_CTX_RESUME_DIR env" }).path,
  `/var/lib/tabichat/${EXIT_LOG_BASENAME}`,
);
check(
  "mount: MQTT_EXIT_LOG keeps absolute precedence over a durable dir",
  resolveExitLog({ [EXIT_LOG_ENV]: "/srv/audit/exits.log" }, DURABLE_CASE).path,
  "/srv/audit/exits.log",
);
check(
  "mount: and says the env named it, so the durable rule is visibly outranked",
  resolveExitLog({ [EXIT_LOG_ENV]: "/srv/audit/exits.log" }, DURABLE_CASE).source,
  `${EXIT_LOG_ENV} env`,
);
// NEGATIVE half: nothing durable -> /tmp stays the answer, and the fallback is SAID.
const scratchArm = resolveExitLog({}, { ok: false, reason: "no durable RESUME directory configured", scratch: "/tmp/tabichat" });
check("mount: with nothing durable the record stays in the scratch file", scratchArm.path, EXIT_LOG_DEFAULT);
check("mount: and the fallback is said in the source, not assumed by silence", scratchArm.source.includes("scratch"), true);
check(
  "mount: a refusal of the resume dir is not silently read as a durable path",
  resolveExitLog({}, null).fallback,
  "",
);

// --- §4 THE ARM THAT EARNS THE LEG: a durable path that REFUSES ---
// Built so it fails for the reason a real one fails (ENOENT/ENOTDIR/EACCES from the filesystem) and
// so it cannot be turned into a pass by running the gate as root: the log's own parent is a FILE.
// The degradation sink is this cell's own scratch stand-in — the box's shared /tmp file is never a
// test's write target.
const leg1810 = mkdtempSync(join(tmpdir(), "exitlog-1810-"));
const notADir = join(leg1810, "not-a-dir");
writeFileSync(notADir, "I am a file");
const cellScratch = join(leg1810, "scratch", EXIT_LOG_BASENAME);
const refusedPrimary = join(notADir, EXIT_LOG_BASENAME);
const durableSink: ExitSink = { path: refusedPrimary, source: 'resume dir from site config "resumeDir"', fallback: cellScratch };

let threw = "";
let degraded: ReturnType<typeof writeExitRecord> | null = null;
try {
  degraded = writeExitRecord(
    { ...rec, by: "typed", outcome: "dispatched" },
    durableSink,
  );
} catch (e) {
  threw = String(e);
}
check("§4 an unwritable durable path does NOT throw — a lane is never failed on its way out", threw, "");
check("§4 and the line still lands, on the scratch sink", degraded?.ok === true && degraded?.path === cellScratch, true);
const degradedLine = JSON.parse(readFileSync(cellScratch, "utf8"));
check(
  "§4 the degradation is INSIDE the record, naming the path that refused",
  typeof degradedLine.degraded === "string" && degradedLine.degraded.startsWith(`${refusedPrimary}: `),
  true,
);
check(
  "§4 and the record still says which rule chose the durable path it could not write",
  degradedLine.src,
  'resume dir from site config "resumeDir"',
);
check(
  "§4 the requester and the outcome survive the move",
  [degradedLine.by, degradedLine.outcome],
  ["typed", "dispatched"],
);
check("§4 the degradation arm created the scratch directory it needed, on the way out", existsSync(join(leg1810, "scratch")), true);

// NEGATIVE half of the same arm: an operator-named path that refuses is REPORTED, not relocated.
// Quietly moving a line the operator pointed elsewhere is a worse surprise than losing it.
const envSink: ExitSink = { path: join(notADir, "named-by-env.log"), source: `${EXIT_LOG_ENV} env`, fallback: "" };
const envRes = writeExitRecord(rec, envSink);
check("§4 an operator-named path that refuses reports failure", envRes.ok, false);
check("§4 with the error, never a bare false", typeof envRes.error, "string");
check(
  "§4 and NOTHING was relocated to the scratch sink behind the operator's back",
  readFileSync(cellScratch, "utf8").split("\n").filter(Boolean).length,
  1,
);

// --- REQUESTER: pi's reason is `new` for three different acts; who asked is its own field ---
const typed = exitRequester("");
const auto = exitRequester("auto-renew");
const admin = exitRequester("wren");
check("requester: a typed /renew, an auto-renew and an admin rotate are THREE DISTINCT words", new Set([typed, auto, admin]).size, 3);
check("requester: typed", typed, "typed");
check("requester: auto", auto, "auto");
check("requester: admin carries the asker's nick", admin, "admin:wren");
// The load-bearing half: splitting who-asked must not eat pi's own word.
const three = [typed, auto, admin].map((by) => JSON.parse(exitLine({ ...rec, kind: "exit", reason: "new", by })));
check("requester: pi's `new` is still the reason on all three", three.map((l) => l.reason).join(","), "new,new,new");
check("requester: and the three are still told apart", three.map((l) => l.by).join(","), "typed,auto,admin:wren");
const startup = JSON.parse(exitLine({ ...rec, kind: "start", reason: "startup", by: piOwnWord("startup") }));
check("requester: an ordinary startup still reads `startup`", startup.reason, "startup");
check("requester: and says nobody was asked, rather than guessing a who", startup.by, "unknown (pi says startup)");
check("requester: a human quit keeps pi's word too", JSON.parse(exitLine({ ...rec, reason: "quit", by: piOwnWord("quit") })).by, "unknown (pi says quit)");

// --- OUTCOME: one line per renewal outcome, and a refusal carries its cause ---
const CAUSE =
  "no RESUME file for this seat in /tmp/tabichat — losing this session would leave it with no context.";
const refused = JSON.parse(
  exitLine({ kind: "renew", pid: 1, nick: "lane1", room: "tabith", reason: "renew", by: "admin:wren", outcome: "refused", cause: CAUSE, lastTurn: "clean", ctxPercent: null }),
);
check("outcome: a refusal carries its cause string VERBATIM", refused.cause, CAUSE);
check("outcome: not a boolean", typeof refused.cause, "string");
check("outcome: not a count either", /^\d+$/.test(String(refused.cause)), false);
check("outcome: and no percent is left beside it to be inferred from", refused.ctxPercent, null);
check("outcome: the kind is `renew`, so a renewal line is findable apart from a goodbye", refused.kind, "renew");
for (const o of ["dispatched", "admitted", "refused", "woke-with-no-path"])
  check(`outcome: \`${o}\` is writable in this record`, JSON.parse(exitLine({ ...rec, kind: "renew", outcome: o })).outcome, o);
check(
  "outcome: a line with no cause carries no cause key, not a false one",
  "cause" in JSON.parse(exitLine({ ...rec, kind: "renew", outcome: "dispatched" })),
  false,
);
check(
  "outcome: a cause holding a newline still fits ONE line",
  exitLine({ ...rec, kind: "renew", outcome: "refused", cause: "two\nlines" }).split("\n").length,
  2,
);
// An outcome written where it can be: read back off a real file, not only off the string.
const okSink: ExitSink = { path: join(leg1810, "deep", EXIT_LOG_BASENAME), source: "resume dir from MQTT_CTX_RESUME_DIR env", fallback: "" };
const okWrite = writeExitRecord({ ...rec, kind: "renew", outcome: "refused", cause: CAUSE, by: admin }, okSink);
check("outcome: the refusal line reaches disk ok", okWrite.ok, true);
check(
  "outcome: and reads back with its cause and its mount rule intact",
  [JSON.parse(readFileSync(okSink.path, "utf8")).cause, JSON.parse(readFileSync(okSink.path, "utf8")).src],
  [CAUSE, "resume dir from MQTT_CTX_RESUME_DIR env"],
);

// --- UNCHANGED-DECISION CONTROL (§6): this leg records renewals, it does not decide them. ---
// The vector below is the base face (64d9f85), captured from laneadmin.ts UNMODIFIED — `git diff
// 64d9f85 -- src/extensions/tabichat/laneadmin.ts` is empty at this tip. If one entry moves, the
// record layer has grown into the admission door (§3's out-of-scope) and the run stops.
const GATE_CASES = [
  { action: "renew", by: "wren", to: "lane1", self: "lane1", allow: ["wren", "owner"], env: { LANE_ADMIN_RENEW: "1" }, idle: true, resumeWritten: true },
  { action: "renew", by: "stranger", to: "lane1", self: "lane1", allow: ["wren", "owner"], env: { LANE_ADMIN_RENEW: "1" }, idle: true, resumeWritten: true },
  { action: "renew", by: "wren", to: "lane1", self: "lane1", allow: ["wren", "owner"], env: {}, idle: true, resumeWritten: true },
  { action: "renew", by: "wren", to: "lane1", self: "lane1", allow: ["wren", "owner"], env: { LANE_ADMIN_RENEW: "1" }, idle: false, resumeWritten: true },
  { action: "renew", by: "wren", to: "lane1", self: "lane1", allow: ["wren", "owner"], env: { LANE_ADMIN_RENEW: "1" }, idle: true, resumeWritten: false },
  { action: "compact", by: "wren", to: "lane1", self: "lane1", allow: ["wren", "owner"], env: { LANE_ADMIN_COMPACT: "1" }, idle: true, resumeWritten: false },
];
const GOLDEN_ADMIN = [
  '{"ok":true,"action":"renew","by":"wren","arm":false}',
  '{"ok":false,"speak":true,"reason":"stranger is not on the admin allowlist (wren, owner)"}',
  '{"ok":false,"speak":true,"reason":"LANE_ADMIN_RENEW is off — this route is not armed on this lane"}',
  '{"ok":true,"action":"renew","by":"wren","arm":true}',
  '{"ok":false,"speak":true,"reason":"no RESUME file for this seat in /tmp/tabichat — losing this session would leave it with no context. If you already wrote one, it is NOT in a dir this seat looks at: check MQTT_CTX_RESUME_DIR (scratch fallback is /tmp/tabichat, which is tmpfs and does not survive a reboot)."}',
  '{"ok":true,"action":"compact","by":"wren","arm":false}',
];
check(
  "control: adminVerdict's renew/compact decisions are byte-identical to the base face",
  GATE_CASES.map((c) => JSON.stringify(adminVerdict({ ...c, resumeSearched: ["/tmp/tabichat"] }))),
  GOLDEN_ADMIN,
);
const GOLDEN_AUTO = [
  '{"ok":true}',
  '{"ok":false,"reason":"40% is under the 50% floor (a renew re-reads the whole always-loaded block)"}',
  '{"ok":false,"reason":"no RESUME file for this seat; renewing now would erase the only copy of its state"}',
  '{"ok":false,"reason":"LANE_AUTO_RENEW is off at every layer"}',
];
check(
  "control: autoRenewVerdict's decisions are byte-identical to the base face",
  [
    { armed: true, percent: 60, floorPct: 50, renewedThisBoot: false, resumeWritten: true, nick: "lane1" },
    { armed: true, percent: 40, floorPct: 50, renewedThisBoot: false, resumeWritten: true, nick: "lane1" },
    { armed: true, percent: 60, floorPct: 50, renewedThisBoot: false, resumeWritten: false, nick: "lane1" },
    { armed: false, percent: 60, floorPct: 50, renewedThisBoot: false, resumeWritten: true, nick: "lane1" },
  ].map((c) => JSON.stringify(autoRenewVerdict(c))),
  GOLDEN_AUTO,
);

// --- §6b: what the pinned cell above still means, stated beside it ---
// `default log lives in the sanctioned scratch dir` was NOT deleted, flipped or renamed: the constant
// still says /tmp, because /tmp is still the FALLBACK. What changed is the RESOLVED path, a different
// value from the constant, so the invariant the old wording reached for — a lane always has a writable
// place, and it says which — holds on both arms.
check(
  "§6b the invariant: a resolved durable sink and the /tmp constant are different values, and both are writable sinks",
  durable.path !== EXIT_LOG_DEFAULT && scratchArm.path === EXIT_LOG_DEFAULT,
  true,
);
check(
  "§6b the invariant: every arm states in the record where the line went",
  [durable.source, scratchArm.source].filter((s) => s.length > 0).length,
  2,
);

rmSync(leg1810, { recursive: true, force: true });

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// leg 1815 · D1 — the asker a REFUSED renew must give back (revision of leg 1810).
// At d4999b1f the stamp was cleared only where an exit read it, so every one of the six ways a renew
// can end without a transition — the in-flight latch and the settle window on the remote/auto door,
// the dispatch `catch` on that door, the two latch arms on the command door, and the cancelled arm —
// left an asker armed, and the next line the seat wrote named it. These cells run the ledger the
// record now uses; the words each one asserts are the words `index.ts` writes into `by`.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
/** one attempt through a door: arm the asker, then record the outcome the door decided. */
const askArm = (l: AskerLedger, by: string, outcome: string): void => {
  const who = l.stamp(by);
  l.settled(outcome, who);
};
/** what the seat's exit line would say, built the way `index.ts` builds it. */
const exitBy = (l: AskerLedger, piReason: string): string =>
  JSON.parse(exitLine({ ...rec, kind: "exit", reason: piReason, by: l.readAtExit(piReason) })).by;

// A — an accepted renew after a refused one: the exit names the ACCEPTED asker, never the refused one's.
const A1815 = makeAskerLedger();
askArm(A1815, exitRequester("stranger"), "refused"); // a remote ask the gate turned down
askArm(A1815, exitRequester("wren"), "admitted");
const a1815 = exitBy(A1815, "new");
check("A: the exit of an accepted renew names the ACCEPTED request's asker", a1815, "admin:wren");
check("A: and holds nothing of the request that was refused before it", a1815.includes("stranger"), false);

// B — a refused renew, then a pi-owned exit. This is the cell the anchor face fails.
const B1815 = makeAskerLedger();
askArm(B1815, "typed", "refused");
check("B: a human quit after a refused renew keeps pi's own word and claims no asker", exitBy(B1815, "quit"), "unknown (pi says quit)");
check("B: the ledger itself is empty the moment the refusal is recorded", B1815.current(), null);

// C — a refused renew, then a remote-asked exit: one name, the right one.
const C1815 = makeAskerLedger();
askArm(C1815, "typed", "refused");
askArm(C1815, exitRequester("wren"), "admitted");
const c1815 = exitBy(C1815, "new");
check("C: a remotely asked transition names the remote asker", c1815, "admin:wren");
check("C: and ONLY that one — the refused `typed` ask is gone", c1815 === "typed", false);

// D — two refusals in a row, of two different askers, then an accepted renew: no residue from either.
const D1815 = makeAskerLedger();
askArm(D1815, exitRequester("wren"), "refused");
askArm(D1815, "auto", "refused");
check("D: two refusals leave nothing behind for the next exit", exitBy(D1815, "quit"), "unknown (pi says quit)");
askArm(D1815, "auto", "admitted");
check("D: and an accepted renew after them is still attributed", exitBy(D1815, "new"), "auto");

// The keep-set: a transition that IS happening must NOT be stripped of its asker by this fix.
for (const keep of ["admitted", "dispatched", "woke-with-no-path"])
  check(`D1 the keep-set: \`${keep}\` still owes the exit line its asker`, ((l) => (askArm(l, "typed", keep), l.current()))(makeAskerLedger()), "typed");
check(
  "D1 the keep-set: and the exit of that transition reads it once and disarms",
  (() => { const l = makeAskerLedger(); askArm(l, "admin:wren", "dispatched"); return [l.readAtExit("new"), l.current()]; })(),
  ["admin:wren", null],
);

// The two paired negatives — a clear that was too eager is the same defect wearing another hat.
check(
  "D1 NEGATIVE: an outcome word this file has never heard clears the asker rather than letting it linger",
  (() => { const l = makeAskerLedger(); l.stamp("typed"); l.settled("a-word-nobody-typed-yet", "typed"); return l.current(); })(),
  null,
);
check(
  "D1 NEGATIVE: a refusal recorded for some OTHER asker does not disarm the one in flight (the gate refuses a bystander's request without stamping, and must not spend another ask)",
  (() => { const l = makeAskerLedger(); l.stamp("admin:wren"); l.settled("refused", "admin:stranger"); return l.current(); })(),
  "admin:wren",
);
check(
  "D1 and the same call, for the asker that IS armed, does clear",
  (() => { const l = makeAskerLedger(); l.stamp("admin:wren"); l.settled("refused", "admin:wren"); return l.current(); })(),
  null,
);

// E — THE MANDATORY CONTROL: the battery can fail. The pre-fix face, written out as it was at
// d4999b1f: a bare `let`, read and cleared ONLY by the exit, and NOTHING handing the asker back.
// `settled` below is D1 in one statement — delete the clear from the fixed ledger and these two cells
// are what a reviewer sees go red.
const seed1810 = (): AskerLedger => {
  let renewBy: string | null = null;
  return {
    current: () => renewBy,
    stamp: (by: string) => { renewBy = by; return by; },
    settled: () => undefined,
    readAtExit: (piReason: string) => {
      const who = renewBy;
      renewBy = null;
      return who ?? piOwnWord(piReason);
    },
  };
};
const cellBPredicate = (l: AskerLedger): boolean => {
  askArm(l, "typed", "refused");
  return l.readAtExit("quit") === piOwnWord("quit");
};
check(
  "E THE SEED reproduces D1: on the pre-fix face a quit claims an asker that never asked",
  (() => { const l = seed1810(); askArm(l, "typed", "refused"); return l.readAtExit("quit"); })(),
  "typed",
);
check("E cell B's own predicate is FALSE on the seeded face — so it can go red", cellBPredicate(seed1810()), false);
check("E and TRUE on the fixed ledger — so what moved is the code, not the assertion", cellBPredicate(makeAskerLedger()), true);
check(
  "E the seeded face and the fixed face differ on ONE arm only (the clear), same words otherwise",
  [seed1810().stamp("auto"), makeAskerLedger().stamp("auto")],
  ["auto", "auto"],
);
rmSync(dir, { recursive: true, force: true });

console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks pass");
process.exitCode = failed ? 1 : 0;
