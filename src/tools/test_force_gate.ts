// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * Truth table for the ctx force-gate's tool_call handler (F7, leg 2337).
 *   bun src/tools/test_force_gate.ts      (exit 1 on any failure)
 *
 * Past the ctx floor the gate blocks every tool call except reads, writes to the
 * lane's own RESUME path, and read-only git. The exemptions read the tool input off
 * the event: pi 1.8.0 names that field `input` (the shipped SDK types carry no
 * `rawInput`), while the gate read `rawInput`, so input extracted as {} and the
 * RESUME-path exemption never fired — the seat was blocked from the one write that
 * lifts the block. These cells run the SHIPPED handler (the entry mounted, the way
 * test_diaglog_routing.ts mounts it) with both event shapes, and pin the paired
 * negative: a write to a near-miss path under the input shape must still be
 * REFUSED, so the fix cannot widen the exemption to any path.
 *
 * TEST-ENV SENTRY — house form (test_ctxwarn.ts / test_steer.ts): the routing nicks
 * are frozen at module load, scrub first, then import the entry dynamically.
 */
delete process.env.MQTT_LEAD_NICK;
delete process.env.MQTT_OWNER_NICK;
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plugin } from "bun";

// --- the three externals the shipped entry needs (test_diaglog_routing.ts pattern) ---
const stubDir = mkdtempSync(join(tmpdir(), "force-gate-stubs-"));
writeFileSync(join(stubDir, "mqtt.ts"), `export default { connect() {\n  const kept = (globalThis.__tabichatStubListeners ??= []);\n  const c = { on(ev, fn) { kept.push({ ev, fn }); return c; }, publish() {}, subscribe() {}, end() {}, removeAllListeners() {}, connected: false };\n  return c;\n} };\n`);
writeFileSync(join(stubDir, "pi-ai.ts"), `const T = new Proxy(function () {}, { get: () => T, apply: () => ({ type: "object" }) });\nexport const Type = T;\n`);
writeFileSync(join(stubDir, "pi-ca.ts"), `export const defineTool = (t) => t;\nexport const isToolCallEventType = () => false;\n`);

// EVERY SINK POINTED AT SCRATCH BEFORE THE ENTRY IS MOUNTED (the lesson test_diaglog_routing.ts
// paid for: the shipped entry appends to the shared diag and exit logs from whatever the process has).
const sinkDir = mkdtempSync(join(tmpdir(), "force-gate-sinks-"));
process.env.MQTT_DIAG_LOG = join(sinkDir, "diag.log");
process.env.MQTT_EXIT_LOG = join(sinkDir, "lane-exits.log");
process.env.MQTT_ROOMLOG = join(sinkDir, "journal.jsonl");
// The RESUME dir is the scratch mount the entry reads (MQTT_CTX_RESUME_DIR), so the armed
// resumeFile is a scratch path no real lane would ever write.
const resumeDir = mkdtempSync(join(tmpdir(), "force-gate-resume-"));
process.env.MQTT_CTX_RESUME_DIR = resumeDir;
process.env.MQTT_NICK = "fixture-nick";
// Arm at a low floor: the cell fires percent 60, which is over 50 and under the shipped 75,
// so the cell tests the handler, not the threshold table (that is test_ctxwarn.ts's truth table).
process.env.MQTT_CTX_FORCE = "50";
// The shipped floor is the MAXIMUM of the force and warn thresholds, so pinning only the force one
// leaves the other to whatever shell launched this file: a runner exporting a warn threshold above
// the cell's 60-percent sample lifts the floor past it, the gate never arms, and every cell below
// fails its precondition. Both halves are pinned here so the fixture reads one floor wherever it runs.
// Pinning rather than deleting: unset inherits DEFAULT_CTX_WARN, which happens to sit exactly at the
// sample today and would silence these cells again the day that default moves.
process.env.MQTT_CTX_WARN = "50";

plugin({
  name: "force-gate-externals",
  setup(b) {
    b.onLoad({ filter: /[/\\]extensions[/\\]tabichat[/\\]index\.ts$/ }, (a) => ({
      loader: "ts",
      contents: readFileSync(a.path, "utf8")
        .replace(`from "mqtt"`, `from "${join(stubDir, "mqtt.ts")}"`)
        .replace(`from "@earendil-works/pi-ai"`, `from "${join(stubDir, "pi-ai.ts")}"`)
        .replace(`from "@earendil-works/pi-coding-agent"`, `from "${join(stubDir, "pi-ca.ts")}"`),
    }));
  },
});
const ENTRY = await import("../extensions/tabichat/index.ts");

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

type Rec = { ev: string; fn: (...a: never[]) => unknown };
const makePi = () => {
  const handlers: Rec[] = [];
  const flags: Record<string, unknown> = { tabichat: true, room: "fixture-nick" };
  const base: Record<string, unknown> = {
    on: (ev: string, fn: (...a: never[]) => unknown) => void handlers.push({ ev, fn }),
    getFlag: (name: string) => flags[name],
    registerFlag: () => undefined,
    registerCommand: () => undefined,
    registerTool: () => undefined,
    sendUserMessage: () => undefined,
  };
  const pi = new Proxy(base, {
    get(t, p: string) {
      if (p in t) return t[p];
      return () => undefined;
    },
  });
  return { pi, handlers };
};
const USAGE = { percent: 60, tokens: 600, contextWindow: 1_000 };
const mkCtx = (notifies: string[]) =>
  new Proxy(
    {
      ui: { setStatus: () => undefined, notify: (t: string) => void notifies.push(String(t)), setWidget: () => undefined },
      cwd: resumeDir,
      sessionId: "fixture-nick",
      isIdle: () => true,
      getContextUsage: () => USAGE,
    } as Record<string, unknown>,
    { get(t, p: string) { if (p in t) return t[p]; return () => undefined; } },
  );

/** Mount a FRESH entry and arm the gate by firing agent_end over the floor. */
const armAndMount = async () => {
  const g = makePi();
  ENTRY.default(g.pi as never);
  const notifies: string[] = [];
  let armError = "";
  for (const h of g.handlers.filter((x) => x.ev === "agent_end")) {
    try {
      await (h.fn as (e: unknown, c: unknown) => Promise<unknown>)({ type: "agent_end" }, mkCtx(notifies));
    } catch (e) {
      armError = String(e);
    }
  }
  const m = notifies.join("\n").match(/FORCED HANDOFF — write (\S+) \(tools blocked/);
  return { g, resumeFile: m ? m[1] : "", armError };
};

/** Fire one tool_call at the mounted entry; undefined means ALLOWED, {block:true} means REFUSED. */
const fireTool = async (g: ReturnType<typeof makePi>, event: Record<string, unknown>): Promise<unknown> => {
  let result: unknown = "NOT-REGISTERED";
  for (const h of g.handlers.filter((x) => x.ev === "tool_call")) {
    result = await (h.fn as (e: unknown, c: unknown) => Promise<unknown>)(event, mkCtx([]));
  }
  return result;
};

// --- the four cases. Each mounts a FRESH entry so one case's refusals can never feed another's
// give-up count: GIVE_UP_AFTER is 3, and a shared mount would let a refused cell trip the
// fail-safe inside a later cell and redden it for the wrong reason.
const runCase = async (name: string, build: (resumeFile: string) => Record<string, unknown>, wantAllowed: boolean) => {
  const { g, resumeFile, armError } = await armAndMount();
  check(`${name} — precondition: the gate armed with a scratch RESUME path`, armError === "" && resumeFile !== "", true);
  const result = await fireTool(g, build(resumeFile));
  check(name, result === undefined, wantAllowed);
};

await runCase(
  "case (a) a write to the named RESUME path under the input shape is ALLOWED",
  (rf) => ({ type: "tool_call", toolName: "write", input: { path: rf } }),
  true,
);
await runCase(
  "case (b) the same write under the rawInput shape is ALLOWED (the old field keeps working)",
  (rf) => ({ type: "tool_call", toolName: "write", rawInput: { path: rf } }),
  true,
);
await runCase(
  "case (c) a write to a NEAR-MISS path under the input shape is still REFUSED (the exemption must not widen)",
  (rf) => ({ type: "tool_call", toolName: "write", input: { path: `${rf}.not-the-resume` } }),
  false,
);
await runCase(
  "case (d) read-only git under the input shape is ALLOWED",
  () => ({ type: "tool_call", toolName: "bash", input: { command: "git status" } }),
  true,
);

console.log(failed ? `\n${failed} check(s) FAILED` : "\nall force-gate checks pass");
process.exitCode = failed ? 1 : 0;