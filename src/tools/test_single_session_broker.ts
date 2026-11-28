// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * leg 2014 — PHYSICAL two-window gate: the shipped seat code, the real broker door, two windows.
 *
 *   bun src/tools/test_single_session_broker.ts      (exit 1 on any failure; exit 2 with a loud
 *                                                      NOT-RUN when this seat has no broker door)
 *
 * WHY A SEPARATE FILE FROM test_single_session.ts: the unit gate proves the arms against a recording
 * stub; the RULE is a broker fact. Three things can only be seen here: mosquitto at the real door
 * closes the loser with a server DISCONNECT 0x8E (not silently, never both-accept), the loser with
 * the SHIPPED arm then STAYS dead across ≥ 2 reconnect windows — the ping-pong this leg exists to
 * prevent — and a seat whose socket merely drops keeps reconnecting, the one regression a fatal
 * takeover arm could hide. Cells run as separate PROCESSES because the rule is about two windows:
 * two mounts in one process share the process-scoped client holder and are a renewal, not a collision.
 *
 * SIDE EFFECTS, stated rather than assumed: the children connect to the site broker as SCRATCH nicks
 * with this lane's own certificate. Reads (subscribes) are the room's ordinary grants; the presence
 * beat a scratch nick attempts is refused by the per-nick ACL as a silent QoS-0 void, so nothing is
 * published and nothing is retained on the room. No deployed seat is restarted by this file.
 */
import { spawnSync, spawn as nodeSpawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const TOOLS = import.meta.dirname;
const REPO = join(TOOLS, "..", "..");
const CHILD = join(TOOLS, "test_single_session_broker.ts");
const EXT_INDEX = join(TOOLS, "..", "extensions", "tabichat", "index.ts");
const SCRATCH = mkdtempSync(join(tmpdir(), "leg2014-phys-"));

// ─── child mode: one seat window — real mqtt, real shipped index.ts, fake pi ─────────────────────
// argv: --seat <nick> <runMs> [dropAfterMs]  — prints "EVENT <ms> <KIND>" lines; exit code is noise.
if (process.argv[2] === "--seat") {
  const nick = process.argv[3];
  const runMs = Number.parseInt(process.argv[4] ?? "6000", 10);
  const dropAfter = Number.parseInt(process.argv[5] ?? "0", 10);
  const { plugin } = await import("bun");
  const stubDir = mkdtempSync(join(tmpdir(), "leg2014-child-"));
  // ONLY the two pi externals are rewritten; `mqtt` resolves for real — that is the whole point.
  writeFileSync(join(stubDir, "pi-ai.ts"), 'const T = new Proxy(function () {}, { get: () => T, apply: () => ({ type: "object" }) });\nexport const Type = T;\n');
  writeFileSync(join(stubDir, "pi-ca.ts"), 'export const defineTool = (t) => t;\nexport const isToolCallEventType = () => false;\n');
  plugin({
    name: "leg2014-child-pi",
    setup(b) {
      b.onLoad({ filter: /[/\\]extensions[/\\]tabichat[/\\]index\.ts$/ }, (a) => ({
        loader: "ts",
        contents: readFileSync(a.path, "utf8")
          .replace(`from "@earendil-works/pi-ai"`, `from "${join(stubDir, "pi-ai.ts")}"`)
          .replace(`from "@earendil-works/pi-coding-agent"`, `from "${join(stubDir, "pi-ca.ts")}"`),
      }));
    },
  });
  process.env.MQTT_NICK = nick;
  if (!process.env.MQTT_ROOM) process.env.MQTT_ROOM = "tabith";
  process.env.MQTT_ROOMLOG = join(SCRATCH, `journal-${nick}.jsonl`);
  process.env.MQTT_DIAG_LOG = join(SCRATCH, `diag-${nick}.log`);
  process.env.MQTT_EXIT_LOG = join(SCRATCH, `exit-${nick}.log`);
  const factory = ((await import(EXT_INDEX)) as { default: (pi: unknown) => void }).default;
  const handlers: { ev: string; fn: (a: unknown, c: unknown) => unknown }[] = [];
  const base: Record<string, unknown> = {
    on: (ev: string, fn: (a: unknown, c: unknown) => unknown) => void handlers.push({ ev, fn }),
    getFlag: (name: string) => (name === "tabichat" ? true : undefined),
    registerFlag: () => undefined,
    registerCommand: () => undefined,
    registerTool: () => undefined,
    sendUserMessage: () => undefined,
  };
  const pi = new Proxy(base, { get: (t, p: string) => (p in t ? t[p] : () => undefined) });
  const ctx = {
    ui: {
      notify: (t: string) => {
        const s = String(t);
        // TAKEOVER first and exclusively: the shipped takeover line itself names the OTHER window
        // "connected as <nick>", and a filter that read that phrase as a CONNECTED line would
        // report the loser as having reconnected — a false red on the very cell that matters.
        if (s.includes("TAKEOVER")) console.log(`EVENT ${Date.now()} TAKEOVER`);
        else if (s.includes("connected as")) console.log(`EVENT ${Date.now()} CONNECTED`);
      },
      setStatus: () => undefined,
    },
    isIdle: () => true,
    hasPendingMessages: () => false,
    waitForIdle: async () => undefined,
    newSession: async () => ({ cancelled: true }),
    getContextUsage: () => null,
    model: { provider: "test", id: "test-model" },
  };
  factory(pi);
  for (const h of handlers.filter((x) => x.ev === "session_start")) await h.fn({ reason: "new" }, ctx);
  if (dropAfter > 0) {
    // An ordinary network drop, caused CLIENT-side with no server DISCONNECT anywhere: destroy this
    // seat's own transport stream. Reconnect must survive it — that is the cell.
    setTimeout(() => {
      const store = (globalThis as Record<PropertyKey, unknown>)[Symbol.for("tabichat.mqttClient")] as
        { current: { stream?: { destroy?: () => unknown } } | null } | undefined;
      const stream = store?.current?.stream;
      console.log(`EVENT ${Date.now()} DROP_${stream ? "SENT" : "NOSTREAM"}`);
      try { stream?.destroy?.(); } catch { /* the drop IS the test */ }
    }, dropAfter);
  }
  // The child never calls process.exit (test_exit_class.ts scans every test_*.py file in tools/ for
  // that needle and it fires on summary exits; a deadline exit for a socket-holding child is neither).
  // It marks its verdict, signals itself down at its deadline, and the parent's SIGTERM/SIGKILL pair
  // is the backstop. The child must outlive its connect to witness its own takeover, so it cannot
  // simply return: the seat's socket and timers hold the loop open on purpose.
  process.exitCode = 0;
  setTimeout(() => {
    try { process.kill(process.pid, "SIGTERM"); } catch { /* the parent already ended us */ }
  }, runMs + 200);
} else {
  // ─── parent mode ───────────────────────────────────────────────────────────────────────────────
  const siteFile = process.env.TABICHAT_CONFIG ?? join(process.env.HOME ?? "", ".pi/agent/tabichat.json");
  // Precondition refusals set the status and stop the branch — a result, not a pass, and never
  // `process.exit` (the repo's exit-code guard). Nothing below the refusal runs because the cells
  // live inside this same block after the early `return`… which a module top level cannot do, so
  // the refusal paths use a thrown stop caught at the bottom of the file.
  let stop: number | null = null;
  if (!process.env.MQTT_URL && !existsSync(siteFile)) {
    console.log(`NOT RUN  no broker door: neither MQTT_URL nor a site config at ${siteFile}`);
    stop = 2;
  } else if (!process.env.MQTT_TLS_CERTFILE) {
    console.log("NOT RUN  no lane TLS pair in the env (MQTT_TLS_CERTFILE) — the mqtts door cannot be opened");
    stop = 2;
  }
  let failed = 0;
  let okCount = 0;
  const check = (name: string, got: unknown, want: unknown) => {
    const g = JSON.stringify(got);
    const w = JSON.stringify(want);
    if (g !== w) { failed++; console.log(`FAIL  ${name}: got ${g}, want ${w}`); }
    else { okCount++; console.log(`ok    ${name}: ${g}`); }
  };
  const spawn = (nick: string, runMs: number, dropAfter = 0) =>
    new Promise<string[]>((res) => {
      const p = nodeSpawn(
        process.execPath, [CHILD, "--seat", nick, String(runMs), ...(dropAfter ? [String(dropAfter)] : [])],
        { cwd: REPO });
      let out = "";
      p.stdout.on("data", (d: Buffer) => (out += String(d)));
      p.stderr.on("data", () => { /* child noise is not evidence */ });
      p.on("close", () => res(out.split("\n").filter((l) => String(l).startsWith("EVENT ")).map((l) => l.trim())));
      // the child holds a live socket on purpose (it must survive to witness its own takeover), so
      // the PARENT ends it at its deadline; SIGTERM after stdout has drained, hard kill 3 s later.
      setTimeout(() => { try { p.kill("SIGTERM"); } catch { /* gone */ } }, runMs);
      setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* gone */ } }, runMs + 3000);
    });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const ts = (l: string) => Number(l.split(" ")[1]);

  if (stop === null) {
    const probe = spawnSync(process.execPath, [CHILD, "--seat", "leg2014probe", "3500"],
      { encoding: "utf8", timeout: 15000, cwd: REPO });
    const first = (probe.stdout ?? "").split("\n").some((l) => l.includes("CONNECTED"));
    if (!first) {
      console.log("STOP  the probe window never connected to the real door — nothing below measures the rule");
      console.log((probe.stderr ?? "").split("\n").slice(-4).join("\n"));
      stop = 1;
    }
  }

  if (stop === null) {

  // ── T1: same nick, two windows — the loser dies ONCE and stays dead ────────────────────────────
  const pA = spawn("leg2014w1", 9000);
  await sleep(3000); // A is up and connected well inside this window (the probe just measured it)
  const pB = spawn("leg2014w1", 5000);
  const [evA, evB] = await Promise.all([pA, pB]);
  const takeLine = evA.find((l) => l.includes("TAKEOVER"));
  const aConnects = evA.filter((l) => l.includes("CONNECTED")).length;
  const bConnects = evB.filter((l) => l.includes("CONNECTED")).length;
  const bTakes = evB.filter((l) => l.includes("TAKEOVER")).length;
  const connectsAfterTake = takeLine ? evA.filter((l) => l.includes("CONNECTED") && ts(l) > ts(takeLine) + 100).length : -1;
  check("T1 the loser connected before the collision, exactly once across its whole 9 s", aConnects, 1);
  check("T1 the broker ACCEPTED the second window on the same nick id (bConnects)", bConnects, 1);
  check("T1 the loser printed the takeover line exactly once (bTakes: the winner prints none)", [!!takeLine, bTakes], [true, 0]);
  check("T1 and stayed dead for ≥ 2 reconnect windows (A lives ~6 s after the take, period is 1 s)",
    connectsAfterTake, 0);
  console.log(`      T1 evidence: A=${JSON.stringify(evA)} B=${JSON.stringify(evB)}`);

  // ── T2: different nicks, both live ─────────────────────────────────────────────────────────────
  const pC = spawn("leg2014w2a", 6000);
  await sleep(1500);
  const pD = spawn("leg2014w2b", 4500);
  const [evC, evD] = await Promise.all([pC, pD]);
  check("T2 different nicks: both connect, NEITHER sees a takeover",
    [evC.filter((l) => l.includes("CONNECTED")).length, evD.filter((l) => l.includes("CONNECTED")).length,
      evC.filter((l) => l.includes("TAKEOVER")).length + evD.filter((l) => l.includes("TAKEOVER")).length],
    [1, 1, 0]);

  // ── T3: an ordinary drop keeps reconnecting (the regression the fatal arm could hide) ──────────
  const evE = await spawn("leg2014w3", 9000, 2500); // destroy own socket at +2.5 s
  const eConnects = evE.filter((l) => l.includes("CONNECTED")).length;
  const eTakes = evE.filter((l) => l.includes("TAKEOVER")).length;
  check("T3 a client-side network drop prints NO takeover line", eTakes, 0);
  check("T3 and the seat reconnects after it (≥ 2 CONNECTED in 9 s)", eConnects >= 2, true);
    console.log(`      T3 evidence: ${JSON.stringify(evE)}`);
  }

  console.log(`\nsingle-session physical gate: ${okCount} ok, ${failed} failed`);
  process.exitCode = stop ?? (failed ? 1 : 0);
}
