// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * leg 2014 — ONE LIVE SESSION PER NICK AT THE BROKER. Seat truth table, no network.
 *
 *   bun src/tools/test_single_session.ts        (exit 1 on any failure)
 *
 * The shipped half under test is in `index.ts`: the seat connects on the STABLE id `pi-<nick>`, and
 * a server DISCONNECT 0x8E ("Session taken over") is FATAL — the loser stops reconnecting, publishes
 * nothing further, and prints ONE line. Every cell here is the shipped factory mounted over a
 * recording mqtt stub (the `test_hold_journal.ts` shape, unshared: this file's stub keeps `options`,
 * because the takeover arm writes `options.reconnectPeriod`, and it delivers real listener semantics
 * because the cells EMIT the server packets). The broker side of the same two facts — takeover closes
 * the loser, the CONNACK tells the WINNER nothing — is measured, not asserted here: see the leg report.
 *
 * WHAT WOULD MAKE A GREEN HERE WORTHLESS, and the paired cells that refuse it:
 *   - an arm that fires on EVERY disconnect would kill reconnect on an ordinary network drop. N1/N2
 *     are that regression: a close with no server packet, and a server packet with another code, must
 *     leave the socket on its normal reconnect path.
 *   - a line that prints on every retry is the ping-pong the rule exists to end. N3 counts it: once.
 *   - an arm reading the factory-scoped `client` live would let a REPLACED run's late 0x8E end the
 *     renewed socket — the collision bug in a new coat. N4 is that guard.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { plugin } from "bun";
import { adminClientId } from "../extensions/tabichat/laneadmin.ts";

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

const SCRATCH = mkdtempSync(join(tmpdir(), "leg2014-"));
const EXT_INDEX = join(import.meta.dirname, "..", "extensions", "tabichat", "index.ts");
const ROOM = "t2014room";

process.env.MQTT_ROOM = ROOM;
process.env.MQTT_URL = "mqtt://127.0.0.1:1883";
process.env.MQTT_OWNER_NICK = "t2014owner";
process.env.MQTT_DIAG_LOG = join(SCRATCH, "diag.log");
process.env.MQTT_EXIT_LOG = join(SCRATCH, "exit.log");
process.env.MQTT_CTX_RESUME_DIR = join(SCRATCH, "resume");
process.env.TABICHAT_CONFIG = join(SCRATCH, "no-site-file.json");
delete process.env.MQTT_LEAD_NICK;
delete process.env.MQTT_SENDER_TOPIC;
delete process.env.MQTT_HIST_BOARD;
const { TLS_ENV } = await import("../extensions/tabichat/tlsopts.ts");
for (const name of Object.values(TLS_ENV)) delete process.env[name as unknown as string];

const stubDir = mkdtempSync(join(tmpdir(), "leg2014-stub-"));
const MQTT_STUB = join(stubDir, "mqtt.ts");
writeFileSync(
  MQTT_STUB,
  [
    "const clients = [];",
    "const factory = {",
    "  connect(url, opts) {",
    "    const listeners = {};",
    "    const c = {",
    // `options` mirrors mqtt.js: the shipped arm writes options.reconnectPeriod on the client, and
    // the stub is the client, so the write must land somewhere a cell can read back.
    "      url, opts, options: opts, connected: true, publishes: [], listeners, ended: null,",
    "      on(ev, fn) { (listeners[String(ev)] ??= []).push(fn); },",
    "      subscribe() {}, unsubscribe() {},",
    "      publish(t, p, o, cb) { this.publishes.push({ topic: String(t) }); if (typeof cb === \"function\") cb(null); },",
    "      end(force) { this.ended = force === true; },",
    "      removeAllListeners(ev) { delete listeners[String(ev)]; },",
    "      emit(ev, ...a) { for (const f of listeners[String(ev)] ?? []) f(...a); },"
    ,
    "    };",
    "    clients.push(c);",
    "    return c;",
    "  },",
    "};",
    "export default factory;",
    "export const lastClient = () => clients[clients.length - 1];",
    "export const clientCount = () => clients.length;",
  ].join("\n"),
);
writeFileSync(join(stubDir, "pi-ai.ts"), 'const T = new Proxy(function () {}, { get: () => T, apply: () => ({ type: "object" }) });\nexport const Type = T;\n');
writeFileSync(join(stubDir, "pi-ca.ts"), 'export const defineTool = (t) => t;\nexport const isToolCallEventType = () => false;\n');
plugin({
  name: "leg2014-externals",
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

type Stub = {
  options: { reconnectPeriod?: number; clientId?: string };
  publishes: { topic: string }[];
  listeners: Record<string, ((...a: unknown[]) => void)[]>;
  ended: boolean | null;
  emit(ev: string, ...a: unknown[]): void;
};
const factory = ((await import(EXT_INDEX)) as { default: (pi: unknown) => void }).default;
const { lastClient, clientCount } = (await import(MQTT_STUB)) as {
  lastClient: () => Stub; clientCount: () => number;
};

/** One mount = one seat: a factory pass plus its session_start, which is the shipped connect call. */
const mount = async (who: string) => {
  process.env.MQTT_NICK = who;
  process.env.MQTT_ROOMLOG = join(SCRATCH, `journal-${who}-${clientCount()}.jsonl`);
  const notices: string[] = [];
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
    ui: { notify: (t: string) => void notices.push(String(t)), setStatus: () => undefined },
    isIdle: () => true,
    hasPendingMessages: () => false,
    waitForIdle: async () => undefined,
    newSession: async () => ({ cancelled: true }),
    getContextUsage: () => null,
    model: { provider: "test", id: "test-model" },
  };
  factory(pi);
  const before = clientCount();
  for (const h of handlers.filter((x) => x.ev === "session_start")) await h.fn({ reason: "new" }, ctx);
  // The shipped session_start is async, so the connect lands after its awaits settle. Poll for a
  // NEW client rather than sleeping a fixed tick: reading `lastClient()` too early returns the
  // PREVIOUS mount's object, and every cell below would then measure a dead socket and call it green.
  for (let i = 0; i < 200 && clientCount() === before; i++) await new Promise((r) => setTimeout(r, 10));
  const client = lastClient();
  if (clientCount() <= before) throw new Error(`mount ${who}: session_start never reached mqtt.connect`);
  return {
    client,
    notices,
    // the shipped teardown clears the heartbeat and ack-sweep intervals a connect armed; a cell
    // that emits `connect` without running it leaves a live setInterval and the process never
    // drains — measured: this gate hung the deploy loop until every mount was shut down below.
    shutdown: async () => {
      for (const h of handlers.filter((x) => x.ev === "session_shutdown")) await h.fn({ reason: "quit" }, ctx);
    },
  };
};

// ─── A — the connect identity ────────────────────────────────────────────────────────────────────
const s1 = await mount("t2014a");
// A4 runs FIRST on a live mount, before any later mount unhooks it: `endPriorClient` on the next
// session_start deletes these listeners by design, so reading them off a superseded client proves
// nothing about what the ACTIVE socket carries.
check("A4 the takeover arm is a real listener on the socket",
  Object.keys(s1.client.listeners).sort().join(","), "connect,disconnect,error,message");
const s2 = await mount("t2014a"); // same nick, second construction
check("A1 the seat connects on the stable per-nick id, with no random suffix",
  s2.client.options.clientId, "pi-t2014a");
check("A2 NEGATIVE: a second window of the same nick gets the SAME id — that is the rule, not a bug",
  [s1.client.options.clientId === s2.client.options.clientId, s2.client.options.clientId], [true, "pi-t2014a"]);
const s3 = await mount("t2014b"); // different nick
check("A3 a different nick never lands on pi-t2014a", s3.client.options.clientId, "pi-t2014b");

// ─── B — the takeover is fatal ───────────────────────────────────────────────────────────────────
const loser = await mount("t2014loser");
loser.client.emit("connect"); // arm the beat/sweep timers the shipped connect starts, as a real socket would
const pubBefore = loser.client.publishes.length;
loser.client.emit("disconnect", { cmd: "disconnect", reasonCode: 0x8e });
const takeoverLines = loser.notices.filter((n) => n.includes("TAKEOVER"));
check("B1 0x8E force-closes the seat", loser.client.ended, true);
check("B2 0x8E zeroes the reconnect period before the close handler reads it",
  loser.client.options.reconnectPeriod, 0);
check("B3 exactly one line names the takeover", takeoverLines.length, 1);
check("B3 and the line says it will NOT reconnect (the ping-pong sentence the operator needs)",
  takeoverLines[0]?.includes("will NOT reconnect"), true);
const pubAfter = loser.client.publishes.length;
loser.client.emit("disconnect", { cmd: "disconnect", reasonCode: 0x8e }); // a late repeat
check("B4 a repeat 0x8E prints nothing further",
  loser.notices.filter((n) => n.includes("TAKEOVER")).length, 1);
check("B5 after the takeover the seat publishes nothing new (the beat is dead, the handle is null)",
  loser.client.publishes.length, pubAfter >= pubBefore ? pubAfter : "shrink");

// ─── N — the paired negatives: ordinary drops keep reconnecting ─────────────────────────────────
const blip = await mount("t2014blip");
blip.client.emit("connect");
// mqtt.js emits `disconnect` ONLY for a server-sent DISCONNECT (handlers/index.js:82); a network drop
// reaches the socket as close/offline. Simulate the drop the shipped arm can see: no disconnect packet.
blip.client.emit("close");
blip.client.emit("offline");
check("N1 a network drop prints no takeover line", blip.notices.filter((n) => n.includes("TAKEOVER")).length, 0);
check("N1 and the socket is NOT force-closed by the arm", blip.client.ended, null);
check("N1 and the reconnect period is untouched (mqtt.js keeps its default retry)",
  blip.client.options.reconnectPeriod, undefined);
const other = await mount("t2014other");
other.client.emit("disconnect", { cmd: "disconnect", reasonCode: 0x8f });
check("N2 a server DISCONNECT for ANY other reason is not the takeover arm's business",
  [other.notices.filter((n) => n.includes("TAKEOVER")).length, other.client.ended,
    other.client.options.reconnectPeriod], [0, null, undefined]);
// N3: the connect line fires per reconnect; the takeover line must not multiply across reconnects.
const flap = await mount("t2014flap");
flap.client.emit("connect");
flap.client.emit("connect");
const singleLines = flap.notices.filter((n) => n.includes("single-session id"));
check("N3 the winner's single-session line prints once, not per reconnect", singleLines.length, 1);

// ─── N4 — the zombie guard: a replaced run's 0x8E must not kill the renewed socket ───────────────
// The renewal path: session_start re-runs (the factory re-arms), endPriorClient closes the OLD
// client, the NEW client takes the store. An old socket's late 0x8E — arriving after the swap — must
// be silent: it reads `MQTT_CLIENT.current !== self` and returns.
const renewed = await mount("t2014zombie");
const zombie = renewed.client;
const r2 = await mount("t2014zombie"); // same nick: the re-arm closes the first and builds the second
check("N4 the renewal built a second client and force-ended the first", [r2.client !== zombie, zombie.ended], [true, true]);
const noticesR2 = r2.notices.length;
zombie.emit("disconnect", { cmd: "disconnect", reasonCode: 0x8e }); // the zombie's late packet
check("N4 and the zombie's 0x8E neither ends the live socket nor prints on it",
  [r2.client.ended, r2.notices.filter((n) => n.includes("TAKEOVER")).length, r2.notices.length >= noticesR2],
  [null, 0, true]);
// and the fresh client still dies correctly on ITS OWN takeover
r2.client.emit("disconnect", { cmd: "disconnect", reasonCode: 0x8e });
check("N4 control: the renewed socket DOES answer its own 0x8E",
  [r2.client.ended, r2.notices.filter((n) => n.includes("TAKEOVER")).length], [true, 1]);

// ─── C — the tool ids stay out of the rule ───────────────────────────────────────────────────────
check("C1 a tool connect can never mint the seat shape",
  [adminClientId("t2014a", "abc123") === "pi-t2014a", adminClientId("t2014a", "abc123")],
  [false, "lane-admin-t2014a-abc123"]);
const toolSrc = readFileSync(join(import.meta.dirname, "lane_admin.mjs"), "utf8");
check("C2 lane_admin.mjs still connects on a RANDOM tool id (the rule is seats only)",
  /clientId:\s*adminClientId\([^)]*Math\.random/.test(toolSrc), true);

// Drain the process: every mount that emitted `connect` armed real interval timers through the
// shipped handler. Shut each one down on the shipped path so the loop empties and the gate EXITS —
// a gate that prints its verdict and then hangs is a deploy loop that never returns (measured).
for (const m of [s1, s2, s3, loser, blip, other, flap, renewed, r2]) await m.shutdown();

console.log(`\nsingle-session gate: ${okCount} ok, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
