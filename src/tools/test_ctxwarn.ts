// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
// Truth table for the fresh-session advisory.
//   bun tools/test_ctxwarn.ts      (exit 1 on any failure)
// Positive and negative halves both required.
// TEST-ENV SENTRY — same reason and same form as tools/test_steer.ts: `LEAD_NICK` is
// frozen at module load, a lead seat's shell exports MQTT_LEAD_NICK, and 4 honest checks read RED.
// Scrub first, then import the module-under-test dynamically (a static import hoists above the scrub).
// `import type` below is erased at compile time, so it pulls in the type without evaluating the module.
delete process.env.MQTT_LEAD_NICK;
delete process.env.MQTT_OWNER_NICK;
import type { CtxSample } from "../extensions/tabichat/ctxwarn.ts";
const {
  absoluteSessionDue,
  ctxDeclarationLine,
  ctxEffectiveFloor,
  ctxModelLabel,
  ctxRewarnStep,
  ctxStatusText,
  ctxTokenThreshold,
  ctxWarnLine,
  ctxWarnTargets,
  ctxWarnThreshold,
  ctxForceThreshold,
  bashAllowedWhileForced,
  forceBlockNote,
  forceDue,
  forceRoomLine,
  giveUpLine,
  handoffDoorNote,
  pickResumeHandoff,
  giveUpNow,
  rearmForce,
  RESUME_TEMPLATE,
  resumePath,
  resumeWritten,
  freshSessionDue,
  printedAdvisoryVerdict,
  // iid 17 — the payload and leg bar
  currentLeg,
  LEG_ENV,
  RESUME_MIN_BYTES,
  legInName,
  legInLine,
  legInHead,
  RESUME_MIN_SECTIONS,
  RESUME_SECTIONS,
  resumeSectionTerms,
  resumeSectionsPresent,
  handoffContentVerdict,
} = await import("../extensions/tabichat/ctxwarn.ts");
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

/** Assert a substring is present (wording checks). */
const says = (name: string, hay: string, needle: string) => check(name, hay.includes(needle), true);

const sample = (percent: number | null, tokens: number | null = 186_000, contextWindow = 262_144): CtxSample => ({
  tokens,
  contextWindow,
  percent,
});

// The incident this file's absolute rule was written for: a 262,144-token model whose serving
// host stops far short of that. pi divides by the DECLARED window, so 58k tokens reads as 22% and
// nothing ever fires — not the advisory, and not pi's own compaction.
const lying = (tokens: number, declared = 262_144): CtxSample => ({
  tokens,
  contextWindow: declared,
  percent: (tokens / declared) * 100,
});

// threshold parsing (MQTT_CTX_WARN)
check("threshold default is the shipped number", ctxWarnThreshold(undefined), 60);
check("threshold override", ctxWarnThreshold("80"), 80);
check("threshold zero allowed", ctxWarnThreshold("0"), 0);
check("threshold clamped high", ctxWarnThreshold("150"), 99);
check("threshold garbage falls back to 60", ctxWarnThreshold("banana"), 60);

// due / not due, threshold 65, never warned
check("64.9% not due (negative half)", freshSessionDue(sample(64.9), 65, -1), false);
check("65% due (positive half)", freshSessionDue(sample(65), 65, -1), true);
check("92% due", freshSessionDue(sample(92), 65, -1), true);
check("null percent not due", freshSessionDue(sample(null), 65, -1), false);
check("null tokens not due", freshSessionDue(sample(70, null), 65, -1), false);
check("undeclared window not due", freshSessionDue(sample(70, 100, 0), 65, -1), false);
check("68% after a 65% advisory not due (anti-noise)", freshSessionDue(sample(68), 65, 65), false);
check("75% after a 65% advisory due", freshSessionDue(sample(75), 65, 65), true);
check("68% after a 90% advisory not due", freshSessionDue(sample(68), 65, 90), false);
check("60% below an 80% threshold not due", freshSessionDue(sample(60), 80, -1), false);

// who gets told
check("worker tells lead + owner", ctxWarnTargets("lane1", "owner"), ["lead-agent", "owner"]);
check("lead tells owner only", ctxWarnTargets("lead-agent", "owner"), ["owner"]);

// the room line
const worker = ctxWarnLine(sample(68), ctxWarnTargets("lane1", "owner"));
const lead = ctxWarnLine(sample(68), ctxWarnTargets("lead-agent", "owner"));
check("worker line addresses lead and owner", worker.startsWith("@lead-agent @owner "), true);
check("lead line addresses owner only", lead.startsWith("@owner "), true);
check("worker line carries the percent", worker.includes("CONTEXT 68%"), true);
check("worker line carries tokens/window", worker.includes("(182k/256k, 68% of the window)"), true);
check("worker line states the ask", worker.includes("fresh session needed"), true);
check("room line has no newline", worker.includes("\n"), false);

// footer status text
check("status unknown when no sample", ctxStatusText(null), "ctx: unknown");
check("status unknown when percent null", ctxStatusText(sample(null)), "ctx: unknown");
check("status floors the percent and shows the fraction", ctxStatusText(sample(68.7)), "ctx 68% (182k/256k)");
check("status omits nothing when tokens are unknown", ctxStatusText({ tokens: null, contextWindow: 262_144, percent: 12 }), "ctx 12% (0k/256k)");

// --- absolute token tripwire (MQTT_CTX_TOKENS): fires on tokens, at a floor the declaration can
// still be trusted to leave room beneath ------------------------------------------------------
check("token threshold off by default", ctxTokenThreshold(undefined), 0);
check("token threshold parsed", ctxTokenThreshold("200000"), 200000);
check("token threshold blank is off", ctxTokenThreshold(""), 0);
check("token threshold junk is off", ctxTokenThreshold("banana"), 0);
check("token threshold negative is off", ctxTokenThreshold("-5"), 0);
check("absolute OFF means never due (negative half)", absoluteSessionDue(lying(500_000), 0, -1), false);
check("absolute below the floor not due (negative half)", absoluteSessionDue(lying(199_999), 200_000, -1), false);
check("absolute at the floor due (positive half)", absoluteSessionDue(lying(200_000), 200_000, -1), true);
// THIS CELL WAS REVERSED, not deleted, at a prior leg, and the reason is the defect it addressed: the same
// reading (a floor crossed at a fifth of the declared window) is the false alarm that was halting
// staffed lanes, and the guard it was meant to provide is kept by the two cells under it — the lie
// that is caught is one whose declaration puts it in the band, not one read at 20%.
check(
  "THE LIE, 20% of a 1M declaration: no longer due — this was the false-alarm class",
  absoluteSessionDue(lying(200_000, 1_000_000), 200_000, -1),
  false,
);
check(
  "and the percent rule agrees nothing was due there (why the floor moved, not vanished)",
  freshSessionDue(lying(200_000, 1_000_000), 65, -1),
  false,
);
check("absolute unknown tokens not due", absoluteSessionDue({ tokens: null, contextWindow: 262_144, percent: null }, 200_000, -1), false);
check("absolute anti-noise: same count twice not due", absoluteSessionDue(lying(201_000), 200_000, 201_000), false);
check(
  "absolute anti-noise: under one tenth of the window, not due again",
  absoluteSessionDue(lying(221_000), 200_000, 201_000),
  false,
);
check(
  "absolute anti-noise: one scaled step on (26,214 = 10% of a 262,144 declaration) is due again",
  absoluteSessionDue(lying(227_214), 200_000, 201_000),
  true,
);

// --- the tripwire respects a window it cannot possibly be guarding ------------------------------
// The field faces are the acceptance instrument (lane11-652-note-false-positive-face-20261028.md):
// three published lines between 29% and 51% of a 1,000,000-token declaration that commanded a
// restart which was NOT due, and two true faces — a seat renewal-due at 55% of that same window,
// and a seat at 76% of a 262,144 declaration. Silencing all five would be a weakened check, so the
// cells below take each observed line by its own number.
const big = (tokens: number, declared = 1_000_000): CtxSample => ({
  tokens,
  contextWindow: declared,
  percent: (tokens / declared) * 100,
});
// the configured floor of the box is MQTT_CTX_TOKENS=256000; every row below uses it
const FLOOR_SET = 256_000;
check("652 FALSE face: 29% (288k/977k) is silent", absoluteSessionDue(big(288_000), FLOOR_SET, -1), false);
check("652 FALSE face: 41% (410k/977k) is silent", absoluteSessionDue(big(410_000), FLOOR_SET, -1), false);
check("652 FALSE face: 51% (510k/977k) is silent", absoluteSessionDue(big(510_000), FLOOR_SET, -1), false);
check("652 FALSE face: the measured 25.6% (256k/977k) is silent", absoluteSessionDue(big(256_000), FLOOR_SET, -1), false);
check("652 ...and the percent rule agrees none of those were due", [410_000, 510_000].map((t) => freshSessionDue(big(t), 60, -1)), [false, false]);
check("652 TRUE face: 55% (554k/977k) still trips", absoluteSessionDue(big(554_000), FLOOR_SET, -1), true);
check("652 ...and the percent rule alone would NOT have caught it there", freshSessionDue(big(554_000), 60, -1), false);
check("652 TRUE face: 76% of a real 262,144 declaration still trips", absoluteSessionDue(lying(199_000), FLOOR_SET, -1) || freshSessionDue(lying(199_000), 60, -1), true);
check("652 ...that face is carried by the percentage rule, not the tripwire", freshSessionDue(lying(199_000), 60, -1), true);
check("652 THE LIE, small window: a 200k floor under a 262,144 declaration still trips at 200k", absoluteSessionDue(lying(200_000), 200_000, -1), true);
check("652 THE LIE, 3x over: a seat declaring 786k that dies at 500k still trips at its floor", absoluteSessionDue(big(500_000, 786_432), FLOOR_SET, -1), true);
check("652: a floor that already sits over the band is left alone, so it never trips early", absoluteSessionDue(big(500_000), 900_000, -1), false);
check("652: =0 keeps the off-switch, near the ceiling and everywhere else", absoluteSessionDue(big(900_000), 0, -1), false);
check("652: junk and negative thresholds are off on a big window too", absoluteSessionDue(big(900_000), ctxTokenThreshold("banana"), -1), false);
check("652: unknown tokens stay silent on a big window", absoluteSessionDue({ tokens: null, contextWindow: 1_000_000, percent: null }, FLOOR_SET, -1), false);
check("652: no declaration at all keeps the configured floor exactly", ctxEffectiveFloor(0, FLOOR_SET), 256_000);
// the re-warn step is the other half of the noise: a fixed 20,000 is 2% of a 1,000,000 window, so a
// crossed lane re-nagged every two points. It now scales with the declaration; 20,000 is its floor.
check("652: re-warn step is 10% of a 262,144 declaration", ctxRewarnStep(262_144), 26_214);
check("652: re-warn step is 10% of a 1,000,000 declaration", ctxRewarnStep(1_000_000), 100_000);
check("652: the 20,000 floor still applies where the window is tiny", ctxRewarnStep(100_000), 20_000);
check("652: an honest 1M seat does not re-nag inside one tenth of its window", absoluteSessionDue(big(600_000), FLOOR_SET, 554_000), false);
check("652: ...and it does re-nag a tenth of the window later", absoluteSessionDue(big(654_000), FLOOR_SET, 554_000), true);
// the line must name the number that actually fired, not the raw config value
check("652: the room line names the EFFECTIVE floor, in the same k() form as every other number here", ctxWarnLine(big(554_000), ["lead", "owner"], "tokens", ctxEffectiveFloor(1_000_000, FLOOR_SET)).includes("over the 537k absolute limit"), true);
check("652: ...and it is NOT the raw configured number the false alarm used to print", ctxWarnLine(big(554_000), ["lead", "owner"], "tokens", ctxEffectiveFloor(1_000_000, FLOOR_SET)).includes("over the 250k absolute limit"), false);
check("652: ...and the effective floor is 550k on a 1M window, 256k on a 262k one", [ctxEffectiveFloor(1_000_000, FLOOR_SET), ctxEffectiveFloor(262_144, FLOOR_SET)], [550_000, 256_000]);

// the room line names which rule fired, so a lead never has to guess
const absLine = ctxWarnLine(lying(200_000, 1_000_000), ["lead-agent", "owner"], "tokens", 200_000);
says("absolute line names the tripwire", absLine, "over the 195k absolute limit");
says("percent line names the window", worker, "68% of the window");
check("absolute line has no newline", absLine.includes("\n"), false);

// --- naming the denominator -------------------------------------------------------------------
check("model label is provider/id", ctxModelLabel({ provider: "opencode", id: "qwen3.8-flash" }), "opencode/qwen3.8-flash");
check("model label without a provider", ctxModelLabel({ id: "x" }), "?/x");
check("model label when there is no model", ctxModelLabel(undefined), "unknown model");
check("model label for a null model", ctxModelLabel(null), "unknown model");
const decl = ctxDeclarationLine(lying(58_000), "opencode/qwen3.8-flash", 65, 200_000);
says("declaration line gives the fraction", decl, "22% = 58000/262144");
says("declaration line names the model", decl, "opencode/qwen3.8-flash");
says("declaration line says it is not measured", decl, "DECLARED");
const declUnknown = ctxDeclarationLine({ tokens: null, contextWindow: 262_144, percent: null }, "tabith/lead-agent", 65, 0);
says("unknown-usage declaration still names the window", declUnknown, "window 262144 declared");
says("unknown-usage declaration says so", declUnknown, "unknown until the first response");
check(
  "no-window declaration turns the percent advisory off in words",
  ctxDeclarationLine(null, "tabith/lead-agent", 65, 0).includes("advisory OFF"),
  true,
);

// --- the wiring in index.ts -------------------------------------------------------------------
const index = readFileSync(join(import.meta.dir, "..", "extensions", "tabichat", "index.ts"), "utf8");
says("index reads MQTT_CTX_TOKENS", index, "process.env.MQTT_CTX_TOKENS");
says("index asks the absolute rule", index, "absoluteSessionDue(");
says("index names the model in the report", index, "ctxModelLabel(ctx.model)");
says("index states the declaration at session start", index, "ctxDeclarationLine(");
// OWNER ORDER ("GET RID OF THE CTX REPORT!"): the cell that used to sit here asserted the footer DID
// carry the fraction. It is DELETED, not left to fail and not softened into a pass — an assertion that
// contradicts an owner-ordered behaviour change is a false check, and the honest act is to remove it and say
// so. BOTH halves of the new rule are stated so this file still bites: the widget must be ABSENT from
// index.ts, and the advisory that replaced it must still be there.
check("the footer NO LONGER sets a ctx status entry", index.includes('setStatus("ctx"'), false);
check("the ctx advisory still addresses lead + owner", index.includes("ctxWarnTargets("), true);
check("ctxStatusText itself survives as an exported, tested helper", ctxStatusText(sample(68.7)), "ctx 68% (182k/256k)");
says("both counters advance together", index, "lastCtxWarnTokens = s.tokens");
says("compaction resets the absolute counter", index, "lastCtxWarnTokens = -1");

// --- FORCED handoff at 75 percent (raised from the 70 first discussed). At the threshold the
// lane must write a RESUME file; reads, writes to that file, and read-only git stay available; the block
// lifts on its own once the file exists; and after three unanswered refusals the gate gives up loudly.
const at = (pct: number) => ({ tokens: Math.round((pct / 100) * 262144), contextWindow: 262144, percent: pct });
check("force default is the shipped 75", ctxForceThreshold(undefined, 60), 75);
check("force override parses", ctxForceThreshold("80", 60), 80);
check("force never sits BELOW the warn threshold", ctxForceThreshold("50", 60), 60);
check("force clamped high", ctxForceThreshold("150", 60), 99);
check("force junk falls back to 75", ctxForceThreshold("banana", 60), 75);
check("one point under the force threshold is not due", forceDue(at(74), 75, false), false);
check("at the threshold it is due", forceDue(at(75), 75, false), true);
check("...and a second firing in the same crossing does not re-arm", forceDue(at(80), 75, true), false);
check("no reading means not due", forceDue({ tokens: null, contextWindow: 262144, percent: null }, 75, false), false);
check("pi compacting (percent well back) re-arms the force", rearmForce(true, 62, 75), false);
check("a small drop does NOT re-arm (no second blocking in one decline)", rearmForce(true, 70, 75), true);
check("an unarmed force stays unarmed", rearmForce(false, 10, 75), false);
check("resume path is named by nick and boot tag", resumePath("/home/u/resume/", "lane1", "abc123"), "/home/u/resume/RESUME-lane1-abc123.md");
check("a missing file is not written", resumeWritten(false, 0), false);
check("a stub file is not written (too small to help the next seat)", resumeWritten(true, 199), false);
check("a real file counts", resumeWritten(true, 200), true);
check("two refusals is not yet giving up", giveUpNow(2, false), false);
check("three refusals with no file gives up", giveUpNow(3, false), true);
check("once the file exists the gate never gives up", giveUpNow(9, true), false);
check("read-only git stays available while blocked", bashAllowedWhileForced("git status --short"), true);
check("...and so does a read-only chain", bashAllowedWhileForced("git status && git diff --stat"), true);
check("git commit is NOT read-only", bashAllowedWhileForced("git commit -m x"), false);
check("git push is NOT read-only", bashAllowedWhileForced("git status && git push"), false);
check("a redirect out of git is not read-only", bashAllowedWhileForced("git status > /tmp/x"), false);
check("an unrelated command is blocked", bashAllowedWhileForced("rm -rf build"), false);
check("an empty command is blocked", bashAllowedWhileForced("   "), false);
check("the block reason names the exact file to write", forceBlockNote("/home/u/resume/RESUME-lane10-0000aa.md").includes("RESUME-lane10-0000aa.md"), true);
check("...and carries the template's HOLD-flag line", forceBlockNote("/x").includes("HOLD flags"), true);
check("...and says nothing was killed", forceBlockNote("/x").includes("Nothing is lost and nothing was killed"), true);
check("the template asks for uncommitted/unpushed state", RESUME_TEMPLATE.includes("uncommitted or unpushed"), true);
check("the trigger line addresses the lead", forceRoomLine("lane1", at(76), 75, "/r/RESUME-lane1-000001.md", ["lead-agent", "lane16"]).includes("@lead-agent"), true);
check("...and carries the path", forceRoomLine("lane1", at(76), 75, "/r/RESUME-lane1-000001.md", ["lane16"]).includes("/r/RESUME-lane1-000001.md"), true);
// ─── iid 47 — the give-up line prints the READING, with the floor beside it ──────────────────────
// The old shape was called with Math.floor(CTX_FORCE) as its only number, so every stalled lane read
// the same "hit 15%" whatever its sample: three room lines inside one hour (15%, 15%, 15%) belonged
// to lanes at 19%, 40% and 55%. Both facts are printed now, and they are two facts.
const GIVE_UP_PATH = "/r/RESUME-lane1-000001.md";
check(
  "the give-up line names the lane and the file",
  giveUpLine("lane1", 75, 50, GIVE_UP_PATH).includes("did not write its RESUME file"),
  true,
);
check(
  "47 POSITIVE: a lane's own reading is the number after `hit`",
  giveUpLine("flash1", 55.4, 50, GIVE_UP_PATH).includes("hit 55% context"),
  true,
);
check(
  "47 POSITIVE: ...and the floor is named as a floor, not as the hit",
  giveUpLine("flash1", 55.4, 50, GIVE_UP_PATH).includes("over its 50% handoff floor"),
  true,
);
check(
  "47 NEGATIVE: the reading is never the floor when the two differ — 19% does not print 50% as its hit",
  /hit 50%/.test(giveUpLine("flash2", 19.2, 50, GIVE_UP_PATH)),
  false,
);
check(
  "47 NEGATIVE: two different samples give two different lines (the fault this row records)",
  giveUpLine("flash1", 19.2, 50, GIVE_UP_PATH) === giveUpLine("flash1", 55.4, 50, GIVE_UP_PATH),
  false,
);
check(
  "47 NEGATIVE: no reading at all says there is none instead of printing a figure",
  [
    giveUpLine("flash3", null, 50, GIVE_UP_PATH).includes("has no readable context figure"),
    /hit \d+%/.test(giveUpLine("flash3", null, 50, GIVE_UP_PATH)),
  ],
  [true, false],
);
// The bar the ticket names: the fix must not quiet the line, drop the path, or change who hears it.
const GU = giveUpLine("flash1", 55.4, 50, GIVE_UP_PATH);
check("47 BAR: exactly one sentence, no embedded newline", GU.split("\n").length, 1);
check("47 BAR: it still addresses the lead", GU.startsWith("@lead-agent "), true);
check("47 BAR: it still names the path to write", GU.includes(GIVE_UP_PATH), true);
check("47 BAR: it still ends on what the owner is needed for", GU.endsWith("this lane needs the owner"), true);


// ─── iid 17 — the payload bar and leg currency ──────────────────────────────────────
// The row: the renew bar admitted a handoff by BOOT, so a sheet written early in a boot for an
// earlier leg passed for the leg about to be lost, and a fresh file of headings with nothing under it
// cleared the byte floor. Both halves get their refusal case AND their acceptance case here, and every
// fixture is a string — this gate never reads the disk, so no cell can pass on one lane's /tmp.
console.log("\n== iid 17: leg currency, read from the name and the head ==");
check("a plain `leg 954` in a sentence answers", legInLine("lane3 resume: leg 954 — CLOSED, nothing in flight"), "954");
check("the block form answers too", legInLine("leg 959"), "959");
check("...and so does `Leg: 959 — verdict`", legInLine("Leg: 959 — verdict"), "959");
check("NEGATIVE: a branch slug `by-leg-17` is NOT a leg — it would answer for the wrong number", legInLine("Branch `feature/handoff-bar-by-leg-17`"), null);
check("NEGATIVE: a bare number with no leg word before it is not a leg either", legInLine("959-leg handoff"), null);
check("a `-leg959` filename slug answers", legInName("RESUME-lane3-0554ee-leg959.md"), "959");
check("a trailing all-digit component answers — this box has sheets named that way", legInName("RESUME-lane14-01a1a325-940.md"), "940");
check("NEGATIVE: a hex BOOT tag is not a leg. That is the key this row says is the wrong key", legInName("RESUME-lane3-0554ee.md"), null);
check("NEGATIVE: and digits nowhere in the name means no leg in the name", legInName("RESUME-lane3-next-s141.md"), null);
check("legInHead reads in order and takes the first", legInHead("title line\nleg 959\nleg 12\n"), "959");
check("currentLeg pulls the digits out of a hand-written launcher value", currentLeg({ MQTT_LEG: "leg-959" }), "959");
check("...and the plain form", currentLeg({ MQTT_LEG: "959" }), "959");
check("NEGATIVE: unset is empty, not zero", currentLeg({}), "");
check("NEGATIVE: garbage declares NO leg rather than a wrong one", currentLeg({ MQTT_LEG: "soon" }), "");
check("the knob the refusal names is the knob this reads", LEG_ENV, "MQTT_LEG");

console.log("\n== iid 17: the blocks, and what counts as answering one ==");
check("every block resolves to a real line of the template (a rename goes RED, not unchecked)",
  resumeSectionTerms().every((d) => d.terms.length > 2), true);
check("and each block's fragment identifies EXACTLY ONE template line (no overlap, no orphan)",
  RESUME_SECTIONS.map((s) => [s.label, RESUME_TEMPLATE.split("\n").filter((l) => l.toLowerCase().includes(s.line.toLowerCase())).length]),
  [
    ["venue", 1],
    ["task", 1],
    ["branch", 1],
    ["mid-flight", 1],
    ["next steps", 1],
    ["report", 1],
    ["HOLD", 1],
  ]);
check("the template now asks the lane for its leg, in the same notice the bar reads",
  RESUME_TEMPLATE.includes("leg <n> this handoff describes"), true);
check("a sheet of headings with nothing under it answers NOTHING",
  resumeSectionsPresent(Array.from({ length: 40 }, (_, i) => `## block ${i}`).join("\n")), []);
check("an empty string answers nothing", resumeSectionsPresent(""), []);
check("NEGATIVE: the template copied out VERBATIM is unfilled slots, not answers",
  resumeSectionsPresent("# handoff\n" + RESUME_TEMPLATE + "\n"), []);
check("a heading is not a value", resumeSectionsPresent("next steps:\nvenue:\nreport:\nHOLD:\nbranch:\n"), []);

const GOOD = `lane3 report: the renew bar is current by leg, not by boot
leg 954 — payload floor and leg currency are in
  venue: work5/tabichat-959 (my tabichat clone, branch feature/handoff-bar-by-leg-17)
  task and the spec path it came from: specs/handoff-bar-by-leg-959.md
  branch tip 580572c, nothing uncommitted or unpushed
  mid-flight right now: writing the cells, next command is the stage run
  next steps: faces 2 to 8, then the report, then push both faces
  report path: specs/handoff-bar-by-leg-959-report.md
  HOLD flags — no merge, no tag, no deploy verb at the live destination
`;
const NOLEG = GOOD.replace("leg 954 — payload floor and leg currency are in\n", "");
check("a genuine sheet answers all seven blocks", resumeSectionsPresent(GOOD).length, 7);
check("NEGATIVE for the n-of-m choice: one block missing still PASSES, because four-block real handoffs are on this box",
  resumeSectionsPresent(GOOD.replace(/  HOLD flags[^\n]*\n/, "")).length >= RESUME_MIN_SECTIONS, true);
check("RESUME_MIN_SECTIONS is the derived 4, not a picked number", RESUME_MIN_SECTIONS, 4);
check("and seven blocks are enumerated", RESUME_SECTIONS.length, 7);

console.log("\n== iid 17: handoffContentVerdict — both doors, both ways ==");
const stale = handoffContentVerdict("RESUME-lane3-0554ee.md", GOOD, "961");
check("RENEW REFUSED: a sheet for leg 954 cannot stand for leg 961, same boot and all", stale.ok, false);
says("...and the refusal prints the leg the sheet describes", stale.reason, "leg 954");
says("...and the leg the key holds", stale.reason, "leg 961");
// #821 — the advice was re-paired, not deleted. The old text told the seat to write a sheet for the
// declared leg; when the declared leg is a stale BOOT pin, that instruction is for a leg that is over.
says("...and it says the declared leg can be the stale half — check the ACTUAL leg first", stale.reason, "check which leg this seat is ACTUALLY running");
says("...and it names the fix that moves the key: the leg argument of lane_admin.mjs", stale.reason, "optional leg argument of lane_admin.mjs");
says("...and keeps the iid-17 reference", stale.reason, "iid 17");
check("NEGATIVE (#821): the refusal no longer tells a seat to write a sheet for the leg it holds",
  stale.reason.includes("Write a handoff for leg 961"), false);
const match = handoffContentVerdict("RESUME-lane3-0554ee.md", GOOD, "954");
check("PASSES: the same sheet, for the leg the seat is running", match.ok, true);
says("...and the accepted reason says what it checked", match.reason, "names leg 954");
check("a sheet that names NO leg is refused when the seat declares one",
  handoffContentVerdict("RESUME-lane3-0554ee.md", NOLEG, "954").ok, false);
const nolane = handoffContentVerdict("RESUME-lane3-0554ee.md", NOLEG, "");
check("NEGATIVE: with no leg declared it is NOT refused — that would strand every lane on a box that never set MQTT_LEG",
  nolane.ok, true);
says("...and the accept line says the leg was read, not compared", nolane.reason, "READ, not COMPARED");
says("...and names the knob that would make it bite", nolane.reason, "MQTT_LEG=<n>");
const padded = handoffContentVerdict("RESUME-lane3-0000aa.md", "x".repeat(400), "");
check("RENEW REFUSED: a 400-byte sheet that answers nothing — over the byte floor, under the payload one", padded.ok, false);
says("...and the refusal lists what is missing", padded.reason, "venue");
says("...and states that the byte floor was NOT the fix", padded.reason, "200 is unchanged on purpose");
check("THE FLOOR THIS ROW FORBADE: RESUME_MIN_BYTES is still 200 — the byte measure was not raised to reach green",
  RESUME_MIN_BYTES, 200);
check("and the payload bar is a SEPARATE bar, so the byte floor still bites on its own", resumeWritten(true, 199), false);

// ── iid 45 — one predicate for the English answer: the door's line names what the scan found, ─
// ── and a notice may name only the path its own branch tested.                          ─
{
  const NICK = "wren";
  const BOOT = "01b53e";
  const bootPath = `/tabith/resume/RESUME-${NICK}-${BOOT}.md`;
  const priorName = `RESUME-${NICK}-01a21f0d.md`;
  const bootStart = Date.now() - 3_600_000;

  // AC1 — the glob branch accepted a prior-boot sheet (fresh, over the floor) while this boot's
  // exact path is absent: the emitted text names the boot tag it found, and the sheet this boot
  // has not written, beside it.
  const glob = pickResumeHandoff([{ name: priorName, bytes: 7795, mtimeMs: Date.now() - 60_000 }], NICK, bootStart);
  check("AC1 fixture: the glob branch picks the prior-boot sheet", glob.ok && glob.picked === priorName, true);
  const noteGlob = handoffDoorNote(glob.picked, glob.reason, bootPath);
  check("AC1 the door line names the earlier boot tag it found", noteGlob.includes("01a21f0d"), true);
  check("AC1 the door line names this boot's absent sheet beside it", noteGlob.includes(bootPath) && noteGlob.includes("not written yet"), true);

  // AC2 — paired negative: a STALE prior-boot sheet satisfies nothing, and the line carries the
  // scan's own STALE reason rather than a new one.
  const stale = pickResumeHandoff([{ name: priorName, bytes: 7795, mtimeMs: bootStart - 1000 }], NICK, bootStart);
  check("AC2 the stale prior sheet is refused by the scan", stale.ok, false);
  check("AC2 the refusal reason is the STALE one the scan computes", stale.reason.includes("STALE"), true);
  check("AC2 the door line says no handoff, carrying the scan's reason", handoffDoorNote(null, stale.reason, bootPath).includes("STALE"), true);

  // AC3 — paired negative, opposite direction: only the current boot's exact path present.
  const noteExact = handoffDoorNote(`/tabith/resume/RESUME-${NICK}-${BOOT}.md`, "exact boot-tag match", bootPath);
  check("AC3 the exact-hit line names THIS boot's sheet", noteExact.startsWith("this boot's handoff is on disk"), true);

  // AC4 — the same-turn contradiction is impossible by construction: no emitted door line may
  // carry the old blanket claim that a notice naming the absent boot path then cancels.
  const OLD_ROOM = "handoff is on disk, this seat";
  const OLD_TERMINAL = "the handoff is on disk — dispatching";
  for (const note of [noteGlob, noteExact, handoffDoorNote(null, "no RESUME file for wren", bootPath)]) {
    check(
      `AC4 no blanket claim in: ${note.slice(0, 48)}`,
      !note.includes(OLD_ROOM) && !note.includes(OLD_TERMINAL) && !note.startsWith("the handoff is on disk"),
      true,
    );
  }
  const giveUp = giveUpLine(NICK, 15, 15, bootPath);
  check(
    "AC4 where the give-up line fires, the door line agrees the boot sheet is absent — the surfaces no longer cancel",
    noteGlob.includes("not written yet") && giveUp.includes(bootPath) && giveUp.includes("did not write its RESUME file"),
    true,
  );

  // AC5 — the shared byte bar stays shared at the source: the door's fast path still calls
  // wakePathFor with RESUME_MIN_BYTES (the harness cells in test_laneadmin.ts pin the call).
  const indexSrc = readFileSync(join(import.meta.dir, "..", "extensions", "tabichat", "index.ts"), "utf8");
  check("AC5 the door's fast path still pins the shared byte bar by call", indexSrc.includes("wakePathFor(resumeCandidates(), RESUME_MIN_BYTES)"), true);

  // AC6 — the live census shape on a FIXTURE COPY (never the real dir): one seat, several boot
  // tags, the current boot's sheet absent. Both surfaces run on it and read differently now:
  // the door names the earlier boot it found; the notice names the path this boot has not written.
  const census = [
    { name: `RESUME-${NICK}-01a21f0d.md`, bytes: 7795, mtimeMs: Date.now() - 120_000 },
    { name: `RESUME-${NICK}-01ee38.md`, bytes: 5100, mtimeMs: bootStart - 5000 },
  ];
  const censusPick = pickResumeHandoff(census, NICK, bootStart);
  check("AC6 fixture: the census copy picks the fresh prior-boot sheet", censusPick.ok && censusPick.picked === census[0].name, true);
  const censusNote = handoffDoorNote(censusPick.picked, censusPick.reason, bootPath);
  const censusGiveUp = giveUpLine(NICK, 15, 15, bootPath);
  check("AC6 the door names the earlier boot; the notice names this boot's absent path", censusNote.includes("01a21f0d") && censusGiveUp.includes(bootPath) && !censusGiveUp.includes("01a21f0d"), true);
}

// ─── tabichat#34 — the printed verdict is a function of the values printed beside it ───────────
// The defect (ticket §1, reproduced at base 90b35eb with the shipped pair): two consecutive prints on
// one declared window gave OPPOSITE verdicts as tokens rose — 404,884 printing DUE and 409,642
// printing not-due, both above the stated absolute face — because the latched pair takes re-warn
// HISTORY into the verdict. These cells pin the primitive that has no history parameter: same
// inputs, same verdict, always, and a reader holding only the printed line can re-derive it (AC3).
{
  const W = 1_000_000; // the ticket's declared window
  const WARN = 45; // the ticket's stated percent threshold
  const TOKS = 400_000; // the ticket's stated absolute face
  const V = (tokens: number, percent: number) =>
    printedAdvisoryVerdict({ tokens, percent, contextWindow: W, warnPct: WARN, thresholdTokens: TOKS });

  // AC5 regression cell #1: the reproduced five-print sequence is IMPOSSIBLE under the primitive.
  // The §1 pattern ends in an inversion (DUE at 404,884 then not-due at 409,642); here every sample
  // at or over the printed floor answers DUE, so the inversion the log showed cannot be produced.
  const seq = [343_528, 391_095, 404_884, 409_642, 417_373].map((t) => V(t, Math.floor((t / W) * 100)));
  check("#34 AC5: the §1 inversion is impossible — verdicts follow the samples monotonically",
    seq.map((v) => v.due), [false, false, true, true, true]);
  check("#34 AC5: and the inversion PAIR itself — higher tokens, opposite verdict — is asserted impossible by name",
    [seq[2].due && !seq[3].due, seq[3].due === seq[2].due], [false, true]);

  // AC5 regression cell #2 / AC2: the MONOTONIC pair stays required behaviour — lower count not due,
  // higher count over the same printed floor DUE. The defect is the inversion, not the band.
  check("#34 AC2: the monotonic pair still fires — 391,095 not due, 404,884 due on the same printed line shape",
    [V(391_095, 39).due, V(404_884, 40).due], [false, true]);

  // Boundary enumeration (the spec's four cases), each pinned to its outcome:
  check("#34 boundary: exactly AT the printed absolute floor is due", V(ctxEffectiveFloor(W, TOKS, WARN), 40).due, true);
  check("#34 boundary: one token BELOW the floor is not due", V(ctxEffectiveFloor(W, TOKS, WARN) - 1, 39).due, false);
  check("#34 boundary: one token ABOVE the floor is due", V(ctxEffectiveFloor(W, TOKS, WARN) + 1, 40).due, true);
  check("#34 boundary: percent exactly at the printed threshold is due via the PERCENT rule",
    V(1, WARN).trigger, "percent");
  check("#34 boundary: one point below the percent threshold with tokens below the floor is NOT due",
    V(1, WARN - 1).due, false);

  // AC3 determinism: called twice on one input, the verdict is the same object shape — there is no
  // state to disagree with, which is the whole point of removing the history parameters.
  check("#34 AC3: same inputs twice, same verdict — no hidden state exists to diverge",
    JSON.stringify(V(404_884, 40)), JSON.stringify(V(404_884, 40)));

  // AC4 construction half: a verdict is computed against the WINDOW PRINTED WITH IT. Two faces that
  // disagree about the window produce their own verdicts from their own printed numbers — the
  // primitive reads the window ONLY from its input, never from module state.
  const narrow = printedAdvisoryVerdict({ tokens: 395_000, percent: 40, contextWindow: 977_000, warnPct: WARN, thresholdTokens: 300_000 });
  const wide = printedAdvisoryVerdict({ tokens: 395_000, percent: 40, contextWindow: W, warnPct: WARN, thresholdTokens: 300_000 });
  check("#34 AC4: 395,000 tokens is due against a 977k printed floor (390,800) and NOT due against a 1,000,000 printed floor (400,000)",
    [ctxEffectiveFloor(977_000, 300_000, WARN), ctxEffectiveFloor(W, 300_000, WARN), narrow.due, wide.due],
    [390_800, 400_000, true, false]);

  // Unknown is not due, on either rule — mirrored from both shipped guards.
  check("#34 unknown tokens are not due, and an unknown percent does not blur the trigger",
    [printedAdvisoryVerdict({ tokens: null, percent: null, contextWindow: W, warnPct: WARN, thresholdTokens: TOKS }).due,
     printedAdvisoryVerdict({ tokens: 500_000, percent: null, contextWindow: W, warnPct: WARN, thresholdTokens: TOKS }).trigger],
    [false, "tokens"]);
}

console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks pass");
process.exitCode = failed ? 1 : 0;
