// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * tabichat iid 28 (second half) — the gate must REFUSE an entry-mounting cell whose sinks
 * are unset, so the protection is a check and not a memory.
 *   bun tools/test_sink_guard.ts        (exit 1 on any refusal)
 *
 * WHY A GATE AND NOT A COMMENT. A cell that mounts the shipped entry (`src/extensions/tabichat/
 * index.ts`) with `MQTT_DIAG_LOG` and `MQTT_EXIT_LOG` unset does not get "off" — it gets the BOX
 * DEFAULTS, and the box defaults are shared files every seat writes to:
 *   `diaglog.ts:33`   `export const DIAG_DEFAULT_SUBPATH = ".pi/agent/tabichat-diag.log";`  — resolved
 *                     under the real `HOME` (`resolveDiagTarget`: `if (v === "") continue;`, then the
 *                     default branch), so an empty assignment is an ABSENCE, not a value; and
 *   `exitlog.ts:30`   `export const EXIT_LOG_DEFAULT = "/tmp/tabichat/lane-exits.log";` — read at
 *                     `index.ts:872` as `process.env.MQTT_EXIT_LOG || EXIT_LOG_DEFAULT`, an absolute
 *                     path, so a scratch `cwd` does not redirect it either.
 * Both files are mode `0664` on a box where every seat runs as the same user. A later seat greps them
 * for lane traffic and reads a cell's line as something a lane said. a prior leg pointed the mounters at
 * scratch; that is the memory half. This file is the check: a new arm written into either sink lands on
 * the box file only if this gate is silently skipped.
 *
 * HOW THE MOUNT SET IS DERIVED (the method a prior leg recorded — reused, not reinvented). The predicate is
 * **"a dynamic import whose argument resolves to the entry"**, never a literal-path grep. A grep for
 * `tabichat/index.ts` names `test_broker.ts` (which `readFileSync`s the entry's BYTES to assert on their
 * shape) and `test_fsgate.ts` (which holds the path inside a `classify()` fixture string), and MISSES
 * every real mounter, because a mounter builds the path with
 * `join(import.meta.dirname, "..", "extensions", "tabichat", "index.ts")` and imports the identifier.
 * Writing `process.env.MQTT_DIAG_LOG = …` into those two files would satisfy such a grep and protect
 * nothing — that is making a check pass by fitting the code to a bad instrument. Cells 2 and 3 below
 * keep both directions pinned, so the wrong instrument reddens THIS file rather than shipping quiet.
 *
 * NAMED LIMITS, stated because a gate that hides its own blind spot is a rumour. (1) The text arm reads
 * the literal env names; a cell that sets a sink through a computed key (`process.env[DIAG_ENV]`)
 * escapes it — cell 4 is the behavioural net for exactly that case. (2) A mount through a path assembled
 * some other way (a variable holding the whole directory, or a child process that loads the extension)
 * escapes the predicate too, and a prior leg says so of its own census; this gate inherits that limit rather
 * than claiming past it. (3) Cell 4 spawns the mounters, so it measures what a run does today; the text
 * arms are what catch a cell that has not been run yet. Each spawn is walked N times and EVERY run's rc
 * is printed, so a physically timing-flaky member reads as published variance instead of as a hazard:
 * the walk refuses only on N-of-N non-clean runs, or on any non-clean run whose failing cell names a sink.
 *
 * THE BOX FILES ARE OBSERVED, NOT ASSERTED. An earlier shape asserted "a mounter's run adds 0 bytes to
 * the shared box file", which presumes a QUIET WINDOW on a file every seat appends to; the premise leg
 * attributed that red family to exactly this stale premise (peer boot traffic landing inside the window,
 * proven byte-range by nick field) while the members' own self-arming measured clean. What the gate
 * exists to give — a gate member writing OUTSIDE its own scratch — is asserted instead against a PRIVATE
 * watched target per spawn (HOME redirected, so growth there is the member's growth and no peer's traffic
 * can land in it), and the shared-box deltas are printed beside it with the newest line's nick field as
 * the tie-break: a nick that is not the member's own session is the box's traffic, not this member.
 *
 * THE NOT-RUN CHANNEL (tabichat#59). Measured on the test host at dev 316eaa10: a seat with no lane
 * identity pair made one member answer `[2, 2, 2]` deterministically — rc 2 is that member's OWN
 * documented NOT-RUN (its header: "exit 2 with a loud NOT-RUN … a result, not a pass"), printed with
 * the loud `NOT RUN <reason>` line naming the unreachable precondition, and the walk read that vector
 * as a hazard. Two states collapsed into one signal: `cannot-run-here` and `hazard`. This file now
 * separates them WITHOUT weakening either: a run whose exit status is 2 AND whose output carries the
 * member's own loud `NOT RUN` declaration is counted as a documented NOT-RUN — published loudly with
 * its reason verbatim, present in the walk vector, counted in the footer, and named nowhere as success;
 * it does not count toward the N-of-N hazard arm. An UNDECLARED exit 2, or any other non-zero without
 * the declaration, still refuses exactly as before; only the documented state gets the channel. No
 * threshold was invented, no filename whitelisted, and "no hazard found" is never read as permission:
 * a member that errored for another reason keeps refusing. Stated limit: the declaration form is the
 * member's own first `NOT RUN`-led output line — a member reporting its inability to run in some other
 * shape falls to the hazard arm, which catches persistent break.
 */
import { closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, appendFileSync, openSync, readSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { DIAG_DEFAULT_SUBPATH, DIAG_ENV } from "../extensions/tabichat/diaglog.ts";
import { EXIT_LOG_DEFAULT } from "../extensions/tabichat/exitlog.ts";

let failed = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL  ${name}: got ${g}, want ${w}`);
  } else console.log(`ok    ${name}: ${g}`);
};

const TOOLS = import.meta.dirname;
const SRC = join(TOOLS, "..");
const ENTRY = join(SRC, "extensions", "tabichat", "index.ts");
const SINKS = [DIAG_ENV, "MQTT_EXIT_LOG"];

/** Byte offsets of every `await import(` whose argument resolves to the entry. See the header. */
const MOUNT_ARG = /await import\(\s*(`[^`]*`|"[^"]*"|[A-Za-z_]\w*)/g;
const ENTRY_SHAPE = /extensions[/"]+,?\s*"?tabichat[/"]+,?\s*"?index\.ts|"extensions",\s*"tabichat",\s*"index\.ts"/;
const mountOffsets = (src: string): number[] => {
  const hits: number[] = [];
  for (const m of src.matchAll(MOUNT_ARG)) {
    const arg = m[1];
    if (arg[0] === "`" || arg[0] === '"') {
      if (ENTRY_SHAPE.test(arg)) hits.push(m.index as number);
    } else {
      const decl = new RegExp(`(const|let)\\s+${arg}\\s*=\\s*.*`).exec(src);
      if (decl && ENTRY_SHAPE.test(decl[0])) hits.push(m.index as number);
    }
  }
  return hits;
};

/** An ASSIGNMENT of a sink to a non-empty value: the literal name, `=`, and a right-hand side that is
 *  neither empty nor `""`. `delete process.env.X` has no `=` and is correctly not an assignment. */
const assignOffsets = (src: string, name: string): number[] => {
  const re = new RegExp(
    `process\\.env\\.${name}\\s*=\\s*([^;\\n]+)|process\\.env\\[\\s*"${name}"\\s*\\]\\s*=\\s*([^;\\n]+)`,
    "g",
  );
  const hits: number[] = [];
  for (const m of src.matchAll(re)) {
    const rhs = (m[1] ?? m[2] ?? "").trim();
    if (rhs === "" || rhs === '""' || rhs === "''" || rhs === "undefined") continue;
    hits.push(m.index as number);
  }
  return hits;
};

const files: string[] = readdirSync(TOOLS).filter((f) => f.endsWith(".ts")).sort();

/** Members whose EVERY planned run answered their own documented NOT-RUN (see the header §59). */
const notRunMembers: string[] = [];

// ─── 1 — the surface this gate reads must exist, or a zero means the predicate lost its target ───
check("G1 the entry the census resolves against is present", existsSync(ENTRY), true);
// Vacuity guard for the whole file: if TOOLS pointed at the wrong place the list would be empty and
// every arm below would pass on nothing. The guard asserts its OWN presence, which only holds when
// `import.meta.dirname` is the real src/tools directory.
check(`G1b the census read a real tools directory (${files.length} .ts files, this file among them)`,
  files.includes("test_sink_guard.ts"), true);
const mounts = files
  .map((f) => ({ file: f, offsets: mountOffsets(readFileSync(join(TOOLS, f), "utf8")) }))
  .filter((m) => m.offsets.length > 0);
check(`G1c the census finds mounters at all (positive control: ${mounts.map((m) => m.file).join(", ")})`,
  mounts.length > 0, true);

// ─── 2 — the WRONG instrument, pinned: a literal-path grep names non-mounters ───────────────────
// These two files contain the literal `tabichat/index.ts` and must NOT be classed as mounters. If a
// later edit makes this gate's predicate a substring test, this cell is where it goes red.
const LITERAL = "tabichat/index.ts";
for (const read of ["test_broker.ts", "test_fsgate.ts"]) {
  const src = readFileSync(join(TOOLS, read), "utf8");
  check(`G2 ${read} carries the literal path a grep would hit (${src.includes(LITERAL)}), so a grep is not a mount test`,
    src.includes(LITERAL), true);
  check(`G2b and this census does NOT call ${read} a mounter (it reads bytes / holds a fixture string)`,
    mounts.some((m) => m.file === read), false);
}

// ─── 3 — the sink arms: every mounter assigns BOTH sinks BEFORE its first mount ──────────────────
for (const m of mounts) {
  const src = readFileSync(join(TOOLS, m.file), "utf8");
  const first = Math.min(...m.offsets);
  for (const s of SINKS) {
    const offs = assignOffsets(src, s);
    const before = offs.filter((o) => o < first);
    check(`G3 ${m.file} assigns ${s} before the mount (assignments ${offs.length}, first mount at byte ${first})`,
      before.length > 0, true);
  }
}
check("G3c the mount set the refusal arms judged is the set the census printed", mounts.length > 0, true);

// ─── 4 — the behavioural arm: a PRIVATE watched target per spawn, plus a published rc walk ─────────
const HOME = process.env.HOME ?? "";
const BOX: Record<string, string> = {
  diag: HOME ? join(HOME, DIAG_DEFAULT_SUBPATH) : "",
  exit: EXIT_LOG_DEFAULT,
};
/** Byte size, or -1 for absent — a file that appears during a run is growth, not a missing baseline. */
const sizeOf = (p: string): number => (p && existsSync(p) ? statSync(p).size : -1);
const grow = (p: string, run: () => void): { before: number; after: number; delta: number } => {
  const before = sizeOf(p);
  run();
  const after = sizeOf(p);
  return { before, after, delta: (after < 0 ? 0 : after) - (before < 0 ? 0 : before) };
};

// CONTROL FIRST, on a scratch file, because a +0 from an instrument that cannot see a byte is silence
// and the box file is shared: this box's diag log has live writers, so the instrument is proved here
// and never mutated on the box's own bytes.
const CONTROL = join(mkdtempSync(join(tmpdir(), "iid28-sinkguard-")), "control.log");
const planted = "iid28 control line — instrument check, not a lane\n";
const ctl = grow(CONTROL, () => appendFileSync(CONTROL, planted));
check(`G4a CONTROL the delta instrument sees a planted write on the same object (${Buffer.byteLength(planted)} bytes)`,
  ctl.delta, Buffer.byteLength(planted));

/** How many walks each mounter gets. The spec floor is N>=3; every rc is printed whichever it is. */
const RC_WALK_N = 3;

/** A failing cell NAMES a sink when a FAIL-formatted line of the child's own output carries a sink
 *  variable name. Only FAIL lines are scanned: these suites announce passes with `ok` lines whose text
 *  may legitimately quote the variables (every mounter's source assigns them), and scanning those would
 *  turn the sink arm into a false-refusal generator. The limit is stated, not claimed past: a member
 *  reporting a sink failure in some other shape falls to the N-of-N arm, which catches persistent break.
 */
const sinkNamedInFailures = (out: string): boolean =>
  out.split("\n").some((l) => /^\s*FAIL/.test(l) && SINKS.some((s) => l.includes(s)));

/** Best-effort nick extraction from a growth window, for the OBSERVATION tie-break only. Diag lines
 *  lead with `stamp nick LEVEL`; exit entries are JSONL carrying `"nick":"…"`. Never load-bearing. */
const windowNicks = (p: string, fromByte: number, toByte: number): string[] => {
  try {
    if (!p || toByte <= fromByte) return [];
    const st = statSync(p);
    if (st.size < toByte) return [];
    const buf = Buffer.alloc(Math.min(toByte - fromByte, 65536));
    const fh = openSync(p, "r");
    try {
      readSync(fh, buf, 0, buf.length, fromByte);
    } finally {
      closeSync(fh);
    }
    const text = buf.toString("utf8");
    const found = new Set<string>();
    for (const mLine of text.matchAll(/^\S+\s+(\S+)\s+(?:INFO|WARN|ERROR)/gm)) found.add(mLine[1] as string);
    for (const mJson of text.matchAll(/"nick":"([^"]+)"/g)) found.add(mJson[1] as string);
    return [...found];
  } catch {
    return [];
  }
};

for (const m of mounts) {
  // The private watched target for THIS spawn: HOME redirected, so the diag default resolves inside a
  // directory only this run writes to. A member that self-arms writes its own scratch and never touches
  // this path; one that does not self-arm resolves DIAG_DEFAULT_SUBPATH under this HOME and lands here —
  // caught, and peer traffic cannot pollute it. Removed after the measurement, teeth and all.
  const privHome = mkdtempSync(join(tmpdir(), `iid28-priv-${m.file.replace(/[^A-Za-z0-9]/g, "_")}-`));
  const privDiag = join(privHome, DIAG_DEFAULT_SUBPATH);
  mkdirSync(dirname(privDiag), { recursive: true });
  // Seed the ONE home-resolved file a member may legitimately need: the site-config door
  // (`$HOME/.pi/agent/tabichat.json`, read by name in the members' own source). Without it a
  // config-reading member answers NOT RUN under the redirected HOME — refusing a healthy member for an
  // artifact of the watch. A SYMLINK, so no second copy of those bytes exists anywhere; it goes with
  // privHome when the measurement ends.
  const siteReal = join(HOME, ".pi", "agent", "tabichat.json");
  if (HOME && existsSync(siteReal)) {
    try {
      symlinkSync(siteReal, join(dirname(privDiag), "tabichat.json"));
    } catch {
      console.log(`G4 note ${m.file}: the site-config symlink could not be made — a member reading it may answer NOT RUN under this walk`);
    }
  }
  const privBefore = sizeOf(privDiag);

  // Observation baselines on the SHARED files: printed with a nick tie-break, never asserted (§ header).
  const boxBefore: Record<string, number> = {};
  for (const [label, path] of Object.entries(BOX)) boxBefore[label] = sizeOf(path);

  const rcs: number[] = [];
  let sinkNamed = false;
  // Per-run classification (#59): the rc PLUS whether this run answered the member's OWN documented
  // NOT-RUN — exit status 2 together with the member's loud `NOT RUN <reason>` declaration. Only that
  // pairing opens the channel; an undeclared exit 2 classifies as an ordinary hazard-class run.
  const runs: { rc: number; notRun: boolean; reason: string }[] = [];
  for (let i = 0; i < RC_WALK_N; i++) {
    const env: Record<string, string> = { ...process.env } as Record<string, string>;
    for (const s of SINKS) delete env[s]; // the run must rely on the CELL's own assignment, not the shell's
    env.HOME = privHome; // the private watched target above
    const res = spawnSync(process.execPath, [`tools/${m.file}`], { cwd: SRC, env, encoding: "utf8" });
    const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
    const rc = res.status ?? -1;
    rcs.push(rc);
    const nrLine = out.split("\n").find((l) => /^NOT RUN\b/.test(l)) ?? "";
    runs.push({ rc, notRun: rc === 2 && nrLine !== "", reason: nrLine.trim() });
    if (sinkNamedInFailures(out)) {
      // A failing cell that NAMES a sink refuses on THAT run — the remaining walks would measure a
      // known hazard three times over. The probability filter lives only on the NON-sink channel.
      sinkNamed = true;
      break;
    }
  }
  const nonClean = rcs.filter((r) => r !== 0).length;
  // #59: the hazard arm counts only runs that are non-clean WITHOUT the member's own loud declaration.
  // A documented NOT-RUN neither refuses nor passes: it is published as its own state below.
  const hazardRuns = runs.filter((r) => r.rc !== 0 && !r.notRun).length;
  const allNotRun = runs.length === RC_WALK_N && runs.every((r) => r.notRun);
  const refuse = hazardRuns === RC_WALK_N || sinkNamed;
  console.log(`G4 walk ${m.file}: rcs [${rcs.join(", ")}] of ${RC_WALK_N} planned — ${nonClean} non-clean, failing cells naming a sink: ${sinkNamed}, documented NOT-RUN runs: ${runs.filter((r) => r.notRun).length}${allNotRun ? " — ALL PLANNED RUNS DOCUMENTED NOT-RUN (published below; NOT a pass)" : ""}`);
  check(`G4 ${m.file} refuses only on ${RC_WALK_N}-of-${RC_WALK_N} hazard-class non-clean OR a sink-named failing cell (per-run rcs and NOT-RUN count printed above)`,
    refuse, false);
  if (allNotRun) {
    notRunMembers.push(m.file);
    console.log(`G4 NOT-RUN ${m.file}: every planned run answered the member's OWN documented NOT-RUN — exit 2 with its loud declaration, reproduced verbatim below. This is NOT A PASS and NOT a hazard: the member produced NO RESULT on this box because its precondition is unreachable here. The rc vector above counts these runs; nothing in this line may be read as success.`);
    for (const r of runs) console.log(`G4 NOT-RUN ${m.file}: the run said: ${r.reason}`);
  }

  // The assertion: zero bytes landed on the PRIVATE target across the whole walk. Growth here is the
  // member's own growth — peers cannot reach a directory only this run made.
  const privAfter = sizeOf(privDiag);
  const privDelta = (privAfter < 0 ? 0 : privAfter) - (privBefore < 0 ? 0 : privBefore);
  check(`G4b ${m.file} adds 0 bytes to its PRIVATE diag target across all ${RC_WALK_N} runs (${privDiag}: ${privBefore} -> ${privAfter})`,
    privDelta, 0);
  rmSync(privHome, { recursive: true, force: true });

  // The observation: shared-file deltas printed beside it, tie-broken by the window's nick fields.
  for (const [label, path] of Object.entries(BOX)) {
    if (!path) continue;
    const after = sizeOf(path);
    const delta = (after < 0 ? 0 : after) - (boxBefore[label] < 0 ? 0 : boxBefore[label]);
    if (delta === 0) {
      console.log(`G4b-OBS ${m.file}: shared ${label} box file unchanged during the walk (${path}: ${after} B)`);
    } else {
      const nicks = windowNicks(path, boxBefore[label] < 0 ? 0 : boxBefore[label], after);
      console.log(`G4b-OBS ${m.file}: shared ${label} box file grew ${delta} B during the walk (${path}: ${boxBefore[label]} -> ${after}) — OBSERVATION, not a refusal; nick fields in the window: ${nicks.length ? nicks.join(", ") : "none extracted"}. A nick that is not this member's own session is the box's traffic, not this member.`);
    }
  }
}

console.log(failed ? `REFUSED: ${failed} check(s) failed — each FAIL line above names the assertion that refused (G3 sink arm, G4 rc-walk verdict, or G4b private-target delta); a gate member wrote outside its own scratch or failed the walk outright` : `all checks pass${notRunMembers.length ? ` — with ${notRunMembers.length} member(s) answering documented NOT-RUN (${notRunMembers.join(", ")}): those members produced NO RESULT on this box, see their G4 NOT-RUN banners; "all checks pass" describes the gate's own assertions only and is NOT a claim that those members ran` : ""}`);
if (failed) process.exitCode = 1;
