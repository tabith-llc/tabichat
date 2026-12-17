// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * leg 1123 — a room publish must journal itself, on every path that writes the room.
 *   bun tools/test_hold_journal.ts      (exit 1 on any failure)
 *
 * THE DEFECT THIS MEASURES. The pre-renew lead hold reaches the socket on its own callback rather
 * than through `publishRoom`, so it consumed a counter number and reached every peer while the
 * SENDING seat's own journal held nothing. The author then could not answer "did I send that?" about
 * a line it had in fact sent — and a check that reads journal absence as evidence says the wrong
 * thing about a real line. The fix shares one tail (`roomSendTail`) between the fire-and-forget arms
 * and the awaited hold, and keeps the await: `session_shutdown` closes the socket about a second per
 * publish, so an unawaited hold races the session change it exists to announce.
 *
 * WHAT IS REAL HERE. The shipped entry is LOADED and its shipped handlers run: the `/renew` command
 * does the hold publish, the socket `message` callback does the inbound journaling, `/say` does an
 * ordinary room send, and `session_shutdown` does the presence write. The journal is a REAL file
 * under a scratch dir (`MQTT_ROOMLOG` names it; `roomlog.ts` refuses tmpfs only for the DEFAULT
 * path, so a scratch dir is a normal target), read back row by row. Stubbed: the three package
 * externals, and the pi API/context — the same load-time shape `test_owed_notice.ts` established.
 *
 * WHY EACH CELL IS PAIRED. A journal row that appears is easy to fake by journalling everything;
 * rows that must NOT appear are the other half. So every positive here has a partner: the hold is in
 * the author's journal (N1) while receipts, the heartbeat and the offline record are not (N5); the
 * hold is counted once (N3) and not counted at all when the socket refused it (N2).
 *
 * WHAT THIS FILE CANNOT SEE, said plainly: the peer's `dir=in` row is produced by feeding the AUTHOR'S
 * OWN PUBLISHED BYTES into the shipped inbound arm of a second mount. That is the shipped reader and
 * the shipped bytes, but it is not a broker round trip — the delivery question (does the write come
 * back on the publisher's own subscription) belongs to `test_ack_watch_broker.ts`, which runs the
 * loopback fixture. This file measures journalling, not the wire.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plugin } from "bun";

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

const SCRATCH = mkdtempSync(join(tmpdir(), "leg1123-"));
mkdirSync(join(SCRATCH, "resume"), { recursive: true });
const EXT_INDEX = join(import.meta.dirname, "..", "extensions", "tabichat", "index.ts");
const ROOM = "t1123room";
const ROOM_TOPIC = `chat/${ROOM}`;
// `ctxwarn.ts` pins the lead's nick to this when MQTT_LEAD_NICK is unset, and
// `laneadmin.ts:shouldHoldBeforeRenew` is `self === leadNick` — so the only mount that can reach the
// pre-renew hold is one whose own nick IS the lead's. That is what `LEAD` is; `PEER` is N4's mount.
const LEAD = "lead-agent";
const PEER = "t1123peer";
const NOTICE = "nothing was published";

// One scratch journal PER MOUNT. The shipped default keys one file per seat per room; a mount that
// reused a neighbour's file would read rows a previous cell wrote, which is the false-pass shape.
let mountN = 0;
const journalOf = (who: string) => join(SCRATCH, `journal-${who}-${(mountN += 1)}.jsonl`);

process.env.MQTT_ROOM = ROOM;
process.env.MQTT_URL = "mqtt://127.0.0.1:1883";
process.env.MQTT_OWNER_NICK = "t1123owner";
process.env.MQTT_DIAG_LOG = "off";
process.env.MQTT_EXIT_LOG = join(SCRATCH, "exit.log");
process.env.MQTT_CTX_RESUME_DIR = join(SCRATCH, "resume");
process.env.TABICHAT_CONFIG = join(SCRATCH, "no-site-file.json");
delete process.env.MQTT_LEAD_NICK;
delete process.env.MQTT_SENDER_TOPIC;
delete process.env.MQTT_HIST_BOARD;
const { TLS_ENV } = await import("../extensions/tabichat/tlsopts.ts");
for (const name of Object.values(TLS_ENV)) delete process.env[name as string];

const stubDir = mkdtempSync(join(tmpdir(), "leg1123-stub-"));
const MQTT_STUB = join(stubDir, "mqtt.ts");
writeFileSync(
  MQTT_STUB,
  [
    "const clients = [];",
    "const factory = {",
    "  connect(url, opts) {",
    "    const listeners = {};",
    "    const c = {",
    "      url, opts, connected: true, publishes: [], listeners, ended: false,",
    "      on(ev, fn) { (listeners[String(ev)] ??= []).push(fn); },",
    "      subscribe() {}, unsubscribe() {},",
    "      publish(t, p, o, cb) { this.publishes.push({ topic: String(t), payload: String(p), opts: o }); if (typeof cb === \"function\") cb(globalThis.__fail_publish ? new Error(\"stub: the socket refused the write\") : null); },",
    "      end(force) { this.ended = force === true; },",
    "      removeAllListeners(ev) { delete listeners[String(ev)]; },",
    "      emit(ev, ...a) { for (const f of listeners[String(ev)] ?? []) f(...a); },",
    "    };",
    "    clients.push(c);",
    "    return c;",
    "  },",
    "};",
    "export default factory;",
    "export const lastClient = () => clients[clients.length - 1];",
  ].join("\n"),
);
writeFileSync(join(stubDir, "pi-ai.ts"), 'const T = new Proxy(function () {}, { get: () => T, apply: () => ({ type: "object" }) });\nexport const Type = T;\n');
writeFileSync(join(stubDir, "pi-ca.ts"), 'export const defineTool = (t) => t;\nexport const isToolCallEventType = () => false;\n');
plugin({
  name: "leg1123-externals",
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
  publishes: { topic: string; payload: string }[];
  listeners: Record<string, ((...a: unknown[]) => void)[]>;
  emit(ev: string, ...a: unknown[]): void;
};
const factory = ((await import(EXT_INDEX)) as { default: (pi: unknown) => void }).default;
const { lastClient } = (await import(MQTT_STUB)) as { lastClient: () => Stub };

/** One factory pass = one seat with its own closure state and its own journal file. */
const mount = async (who: string) => {
  const jPath = journalOf(who);
  process.env.MQTT_NICK = who;
  process.env.MQTT_ROOMLOG = jPath;
  const handlers: { ev: string; fn: (a: unknown, c: unknown) => unknown }[] = [];
  const commands: Record<string, (args: unknown, ctx: unknown) => unknown> = {};
  const sends: string[] = [];
  const notices: string[] = [];
  const base: Record<string, unknown> = {
    on: (ev: string, fn: (a: unknown, c: unknown) => unknown) => void handlers.push({ ev, fn }),
    getFlag: (name: string) => (name === "tabichat" ? true : undefined),
    registerFlag: () => undefined,
    registerCommand: (name: string, def: { handler: (a: unknown, c: unknown) => unknown }) =>
      void (commands[name] = def.handler),
    registerTool: () => undefined,
    sendUserMessage: (content: string) => void sends.push(String(content)),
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
  const dispatch = async (ev: string, event: unknown) => {
    for (const h of handlers.filter((x) => x.ev === ev)) await h.fn(event, ctx);
  };
  factory(pi);
  await dispatch("session_start", { reason: "new" });
  const client = lastClient();
  if (!client) throw new Error("mount: the shipped session_start never reached mqtt.connect");
  return {
    client,
    notices,
    dispatch,
    say: async (t: string) => void (await commands.say(t, ctx)),
    renew: async () => void (await commands.renew("", ctx)),
    /** The shipped inbound arm: a line addressed to THIS seat. This is what owes the turn its notice
     *  (`owedTurns` is written by the inbound arm and cleared by the notice), so a cell that counts
     *  the notice must arm first — test_owed_notice.ts C0b is the witness for that. */
    arm: () =>
      client.emit("message", ROOM_TOPIC, Buffer.from(JSON.stringify({
        nick: "someoneelse", message: `@${who} answer this`, id: `leg1123-arm-${mountN}`, ts: Date.now(),
      }))),
    rows: () => {
      let raw = "";
      try {
        raw = readFileSync(jPath, "utf8");
      } catch {
        return [];
      }
      return raw.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Record<string, unknown>);
    },
  };
};

/** The hold's own published bytes: the room write whose payload carries the hold text and to=all. */
const holdSend = (c: Stub) =>
  c.publishes.find((p) => {
    if (p.topic !== ROOM_TOPIC) return false;
    const o = JSON.parse(p.payload) as Record<string, unknown>;
    return typeof o.message === "string" && o.message.includes("hold all comms");
  });

// ─── N1 — #44: a LEAD renew publishes NOTHING room-wide, and the journal tail still runs ────────
// RE-PAIRED, NOT DELETED. Every cell here used to hang off one publish: the pre-renew lead hold.
// Fleet law R-3007 retired that line and the emit is gone, so the same instrument now proves the
// rule that replaced it — the coordinating seat's session change reaches no peer on the room topic —
// and keeps the half of the old proof that still has a subject: an ordinary room publish journals
// itself in the author's own file, byte-identical to what went on the wire.
{
  const lead = await mount(LEAD);
  await lead.dispatch("agent_start", {});
  await lead.renew();
  check("#44 N1 CONTROL the shipped /renew on a LEAD mount wrote NOTHING to the room topic",
    lead.client.publishes.filter((p) => p.topic === ROOM_TOPIC).length, 0);
  check("#44 N1 and no comms-state text exists anywhere in those writes (hold OR restore shape)",
    lead.client.publishes.some((p) => /hold all comms|open again/.test(p.payload)), false);
  check("#44 N1 NEGATIVE CONTROL the mount is not idle-by-accident: the same seat CAN publish a room line",
    await (async () => {
      await lead.say("leg1123 the seat still speaks");
      return lead.client.publishes.filter((p) => p.topic === ROOM_TOPIC).length;
    })(), 1);
  const rows = lead.rows();
  check("and that one ordinary publish is the only out row — the tail runs once per publish",
    rows.filter((r) => r.dir === "out").length, 1);
  const said = JSON.parse(lead.client.publishes.find((p) => p.topic === ROOM_TOPIC)!.payload) as Record<string, unknown>;
  const outRow = rows.find((r) => r.dir === "out") ?? {};
  check("the row is the SAME LINE: id, nick and text equal the bytes on the wire",
    [outRow.id, outRow.nick, outRow.text], [said.id, said.nick, said.message]);

  // the peer half, unchanged in what it proves: the AUTHOR'S OWN BYTES through a second seat's arm.
  const peer = await mount(PEER);
  peer.client.emit("message", ROOM_TOPIC, Buffer.from(JSON.stringify(said)));
  check("a peer hearing those bytes journals dir=in with the SAME id and text",
    peer.rows().map((r) => [r.dir, r.id, r.text, r.nick]), [["in", said.id as string, said.message as string, LEAD]]);
}

// ─── N2 — #44: the refused-write branch this file used to drive is GONE with the emit ───────────
// The old N2 made the stub refuse the hold's write and asserted the handler said so loudly and
// journalled nothing. There is no awaited room publish left to refuse, so the honest cell is the
// absence: no hold text, no hold notice, and a renew that still completes its session change.
{
  const m = await mount(LEAD);
  m.arm();
  await m.dispatch("agent_start", {});
  globalThis.__fail_publish = true;
  await m.renew();
  globalThis.__fail_publish = false;
  check("#44 N2 with the socket refusing EVERY write, the renew still publishes no room line",
    m.client.publishes.filter((p) => p.topic === ROOM_TOPIC).length, 0);
  check("#44 N2 and neither hold notice exists (success OR failure wording)",
    m.notices.filter((t) => /lead hold/.test(t)).length, 0);
  check("#44 N2 NEGATIVE CONTROL the mount is live and silent BY CHOICE, not broken: one ordinary /say",
    await (async () => {
      await m.say("leg1123 line on a refusing socket");
      return [m.client.publishes.filter((p) => p.topic === ROOM_TOPIC).length, m.rows().filter((r) => r.dir === "out").length];
    })(), [1, 1]);
  // STATED, because it is the opposite of what the removed hold did and a reader will look for it:
  // the fire-and-forget arm hands the tail no callback, so an ordinary publish journals on ATTEMPT.
  // The awaited hold could not do that — its tail ran only after the socket answered. One tail, two
  // delivery shapes, and this cell names the difference instead of letting a future reader find it.
  check("#44 N2 and the renew itself bought neither a write nor a row on that same refusing socket",
    m.rows().filter((r) => r.dir === "out").length, 1);
}

// ─── N3 — one room publish, ONE counter step (the double-count trap) ───────────────────────────
{
  const m = await mount(PEER);
  m.arm();
  await m.dispatch("agent_start", {});
  await m.say("leg1123 one ordinary line");
  const rows = m.rows();
  check("N3 one /say publish -> exactly one out row (the tail runs once per publish, not twice)",
    [m.client.publishes.filter((p) => p.topic === ROOM_TOPIC).length, rows.filter((r) => r.dir === "out").length], [1, 1]);
  check("N3 and the turn that published it owes no notice", await (async () => {
    m.notices.length = 0;
    await m.dispatch("agent_end", { messages: [] });
    return m.notices.filter((t) => t.includes(NOTICE)).length;
  })(), 0);
  // #44 re-paired: a turn with TWO ordinary writes and a renew is still two publishes and two rows —
  // the renew contributes neither now, and a tail called twice for one write would show as rows > sends.
  const both = await mount(LEAD);
  both.arm();
  await both.dispatch("agent_start", {});
  await both.say("leg1123 first line");
  await both.say("leg1123 second line");
  await both.renew();
  check("N3 two room writes plus a renew: TWO out rows, and the renew added neither (rows == sends)",
    [both.client.publishes.filter((p) => p.topic === ROOM_TOPIC).length, both.rows().filter((r) => r.dir === "out").length], [2, 2]);
}

// ─── N4 — a non-lead seat renewing publishes NOTHING to the room (unchanged behaviour) ─────────
{
  const m = await mount(PEER);
  m.arm();
  await m.dispatch("agent_start", {});
  await m.renew();
  check("N4 a worker seat's renew sends no room line at all", m.client.publishes.filter((p) => p.topic === ROOM_TOPIC).length, 0);
  check("N4 and it therefore writes no out row", m.rows().filter((r) => r.dir === "out").length, 0);
  check("N4 CONTROL the handler still ran to its own end (the session change is what it is)", await (async () => {
    m.notices.length = 0;
    await m.dispatch("agent_end", { messages: [] });
    return m.notices.filter((t) => t.includes(NOTICE)).length;
  })(), 1);
}

// ─── N5 — transport noise is not room text: receipts, beats and the offline record stay out ────
{
  const m = await mount(PEER);
  // inbound line addressed to THIS seat: the shipped arm journals dir=in and answers with a receipt
  // (publishCtl + publishCtlRetained). The connect heartbeat beat already fired once at connect.
  m.arm();
  const ctlPublishes = m.client.publishes.filter((p) => p.topic !== ROOM_TOPIC);
  check("N5 CONTROL receipts really went out on the control topic (this is not an empty path)",
    ctlPublishes.length > 0, true);
  check("N5 and NONE of the control writes entered the journal — room lines only",
    m.rows().filter((r) => r.dir === "out").length, 0);
  check("N5 …while the room line it heard IS journaled, once, as dir=in",
    m.rows().map((r) => [r.dir, r.id]), [["in", `leg1123-arm-${mountN}`]]);
  // session_shutdown: the retained offline presence record, then the socket close.
  const before = m.rows().length;
  await m.dispatch("session_shutdown", { reason: "renew" });
  const offline = m.client.publishes.filter((p) => p.topic.startsWith(`${ROOM_TOPIC}/presence/`));
  check("N5 CONTROL the offline presence record was published (a retained write, not chat)", offline.length, 1);
  check("N5 and the presence record added no journal row", m.rows().length, before);
  // clearMyReceipts and publishCtlRetained are control-child writes; neither is a room line, and the
  // journal holds no row for either — asserted above by "room lines only" plus the counts here.
}

// ─── structural — one tail, one counter bump, the await kept ───────────────────────────────────
{
  const src = readFileSync(EXT_INDEX, "utf8");
  check("the journal write lives in ONE shared tail (journalAppend(\"out\") has one site)",
    (src.match(/journalAppend\("out"/g) || []).length, 1);
  check("and the counter has ONE bump site — the hand-moved bump beside the tail is gone",
    (src.match(/publishedThisTurn\+\+/g) || []).length, 1);
  // #44 — those three cells pinned the AWAITED hold: its await, its refusal to call publishRoom, and
  // its own ack watch. R-3007 removed the publish, so the same structural block now proves the emit
  // stayed removed and that the shared tail is the only room-write tail left.
  check("#44 the awaited hold publish is gone (no hand-rolled room write left in the renew path)",
    /holdPayload/.test(src), false);
  check("#44 NEGATIVE CONTROL the file still contains the shared tail, so this is an absence and not a strip",
    /const roomSendTail = \(payload: Record<string, unknown>\): void =>/.test(src), true);
  check("#44 and exactly one journal-append site remains — the tail — so no path journals around it",
    (src.match(/journalAppend\("out"/g) || []).length, 1);
}

rmSync(SCRATCH, { recursive: true, force: true });
rmSync(stubDir, { recursive: true, force: true });
if (failed) {
  console.log(`${failed} check(s) FAILED of ${failed + okCount}`);
  // process.exitCode, never process.exit(): test_exit_class.ts is the guard.
  process.exitCode = 1;
} else {
  console.log(`all checks pass (${okCount} cells)`);
}
