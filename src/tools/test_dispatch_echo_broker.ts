// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the LICENSE file in the repository root. SPDX-License-Identifier: BUSL-1.1
// tabichat#54 REWORK — PHYSICAL proof that the fire SEES ITS OWN ECHO even when the echo beats the
// acknowledgement, and that the routing-denied write still reads `unconfirmed`. Run:
//   bun src/tools/test_dispatch_echo_broker.ts        (exit 1 on any failure)
//
// WHY THIS EXISTS. Nothing drove `dispatch.mjs` against a broker before this file: the #54 verdict at
// 849100ad was earned by reading the order of two awaits, and flash6's review measured on a loopback
// fixture that the echo ARRIVES FIRST (1579 ms against a PUBACK resolving at 1580 ms), so a wait opened
// only after the publish returned missed exactly the prompt fires and called every one of them
// `unconfirmed`. This file runs the shipped daemon itself against the throwaway mosquitto and reads
// the delivery row off the LEDGER — the artifact the operator trusts — never a stub of the module.
//
// THE TWO ARMS ARE THE PAIR, and neither survives alone:
//   ARM A (the case that reddened): sender-topic ON, the generated phase-2 ACL grants the leaf, the
//     broker answers promptly → the delivery row must say `sent`. Under the old order this arm is the
//     race the rework exists to win.
//   ARM B (the paired negative): the SAME broker, sender-topic OFF, so the fire writes the FLAT topic
//     the per-sender ACL does not grant. A routing-denied write is answered WITH a PUBACK and routed
//     nowhere — patching only the ORDER must NOT flip this arm to `sent`, because no echo ever returns
//     for a write that went nowhere, and `sent` requires PUBACK AND a carriage observable.
//
// BOUNDED, AND ONLY EVER OURS. The fixture record is scoped to a per-process owner, teardown runs on
// every exit path including a throw, every wait carries a deadline, and the spawned daemon is killed
// by explicit pid after each arm. No live broker is contacted: 127.0.0.1 on a port the fixture chose.
// Key CONTENTS are read only to hand to mqtt.js, never printed (fleet law: key-file content is one
// designated lane's work alone).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mqtt from "mqtt";

let failed = 0;
let ran = 0;
const check = (name: string, got: unknown, want: unknown) => {
  ran++;
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL  ${name}: got ${g}, want ${w}`);
  } else {
    console.log(`ok    ${name}: ${g}`);
  }
};

const REPO = join(import.meta.dirname, "..", "..");
const FIXTURE_OWNER = `dispatch-echo-${process.pid}`;
// The pair is DECLARED here, never inherited from the site-neutral default: the broker takes the nick
// from the certificate subject, so a cell that runs `dispatch` as an identity must mint that identity.
const DISPATCH_NICK = "dispatch";
const WITNESS = "witness";
const sh = (args: string[]) => {
  const r = spawnSync("sh", args, {
    encoding: "utf8",
    cwd: REPO,
    env: { ...process.env, TABICHAT_FIXTURE_OWNER: FIXTURE_OWNER, TABICHAT_FIXTURE_NICKS: `${WITNESS} ${DISPATCH_NICK}` },
  });
  return (r.stdout ?? "") + (r.stderr ?? "");
};
const envOf = (h: string, k: string) => new RegExp(`${k}=(.*)`).exec(h)?.[1]?.trim() ?? "";

const SCRATCHES: string[] = [];
const PIDS: number[] = [];
const teardown = () => {
  sh(["src/tools/broker-fixture.sh", "down"]);
  for (const p of PIDS) {
    try {
      process.kill(p, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  for (const d of SCRATCHES) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  }
};
process.on("exit", teardown);

const up = sh(["src/tools/broker-fixture.sh", "up", "phase2"]);
if (!up.includes("FIXTURE_PORT=")) {
  console.log(up.trimEnd());
  // NOT RUN is not a pass: the fixture could not start, so no arm executed. The sibling physical
  // gates say the same words and carry the same shape (test_exit_class.ts guards the rule).
  process.exitCode = 0;
  throw new Error("STOP-NOT-RUN");
}
const DIR = envOf(up, "FIXTURE_DIR");
const PORT = envOf(up, "FIXTURE_PORT");
const ROOM = envOf(up, "FIXTURE_ROOM");
const URL = `mqtts://127.0.0.1:${PORT}`;
const tlsFor = (nick: string) => ({
  ca: readFileSync(join(DIR, "pki/ca/ca.crt"), "utf8"),
  cert: readFileSync(join(DIR, `pki/clients/${nick}/cert.pem`), "utf8"),
  key: readFileSync(join(DIR, `pki/clients/${nick}/key.pem`), "utf8"),
});

// ─── the witness: presence-online (a fire refuses to an absent addressee), and a far-side ear on
// both topics the arms write, so "routed nowhere" is observed at the far side, not inferred ─────────
const heard: string[] = [];
const connect = (nick: string): Promise<mqtt.MqttClient> =>
  new Promise((resolve, reject) => {
    const c = mqtt.connect(URL, { ...tlsFor(nick), clientId: `${nick}-witness-${process.pid}`, keepalive: 15 });
    c.once("connect", () => resolve(c));
    c.once("error", reject);
  });
const witness = await connect(WITNESS);
await new Promise<void>((resolve) =>
  witness.subscribe([`chat/${ROOM}/msg/${DISPATCH_NICK}`, `chat/${ROOM}`], () => resolve()),
);
witness.on("message", (topic, payload) => heard.push(`${topic}|${payload.toString()}`));
const announceSelf = () =>
  witness.publish(`chat/${ROOM}/presence/${WITNESS}`, JSON.stringify({ nick: WITNESS, status: "online", ts: Date.now() }), { qos: 1 });

// ─── one arm: write the schedule, seed a stale ledger slot so the job is DUE now, run the shipped
// daemon until its delivery row lands, then kill it by pid. Every wait is bounded ──────────────────
interface ArmResult {
  row: Record<string, unknown> | null;
  out: string;
}
const runArm = async (name: string, senderTopic: boolean, marker: string): Promise<ArmResult> => {
  const scratch = mkdtempSync(join(tmpdir(), `tabichat-dispatch-cell-${process.pid}-${name}-`));
  SCRATCHES.push(scratch);
  // Columns: min hour dom mon dow type [missed] to <options> text. `asap` because the seeded anchor
  // puts the due slot in the past, past the 90 s grace: the fire must arrive LATE, not be skipped.
  writeFileSync(
    join(scratch, "schedule.cron"),
    `* * * * * cron asap ${WITNESS} id=t1 rework cell probe ${marker}\n`,
  );
  const staleSlot = new Date(Date.now() - 300_000).toISOString();
  writeFileSync(join(scratch, "ledger.jsonl"), `${JSON.stringify({ job: "t1", slot: staleSlot })}\n`);
  const env: Record<string, string> = {
    ...process.env,
    // THE LIVE-BROKER FENCE. A site config on this box can carry a real `mqttUrl`, and the site
    // layer outranks the env — so the daemon is pointed at a path that does NOT exist, which makes
    // the read fail silently and `MQTT_URL` (the fixture's port) the only layer that answers.
    TABICHAT_CONFIG: join(scratch, "no-such-site-config.json"),
    MQTT_URL: URL,
    MQTT_ROOM: ROOM,
    MQTT_TLS_CAFILE: join(DIR, "pki/ca/ca.crt"),
    MQTT_TLS_CERTFILE: join(DIR, `pki/clients/${DISPATCH_NICK}/cert.pem`),
    MQTT_TLS_KEYFILE: join(DIR, `pki/clients/${DISPATCH_NICK}/key.pem`),
    MQTT_DISPATCH_NICK: DISPATCH_NICK,
    TABICHAT_DISPATCH_STATE: scratch,
    TABICHAT_DISPATCH_FILE: join(scratch, "schedule.cron"),
    TABICHAT_DISPATCH_LEDGER: join(scratch, "ledger.jsonl"),
    DISPATCH_TICK_S: "1",
    MQTT_DISPATCH_ECHO_WAIT_MS: "4000",
  };
  delete env.NODE_ENV;
  if (senderTopic) env.MQTT_SENDER_TOPIC = "1";
  else delete env.MQTT_SENDER_TOPIC;
  const proc = spawn("bun", [join(REPO, "src/extensions/tabichat-dispatch/dispatch.mjs")], {
    cwd: REPO,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  PIDS.push(proc.pid as number);
  let out = "";
  proc.stdout.on("data", (d) => (out += d));
  proc.stderr.on("data", (d) => (out += d));
  // THE ADDRESSEE IS PRESENT BEFORE THE FIRST TICK CAN FIRE: a fire refuses to an absent addressee
  // (offline -> `held`, never delivered), so the witness announces itself only once the daemon has
  // printed its start line — connected, subscribed, beat answered — bounded by its own deadline.
  const readyDeadline = Date.now() + 30_000;
  while (Date.now() < readyDeadline && !out.includes("next fire") && proc.exitCode === null) {
    await new Promise((r) => setTimeout(r, 250));
  }
  announceSelf();
  // Bound: the seeded slot is due immediately, the tick is 1 s, so anything past 90 s is a hang, not
  // a slow broker. The deadline is the guard, and a hung arm fails instead of holding the gate.
  const deadline = Date.now() + 90_000;
  let row: Record<string, unknown> | null = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      for (const line of readFileSync(join(scratch, "ledger.jsonl"), "utf8").split("\n")) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (parsed.job === "t1" && ["sent", "unconfirmed", "failed"].includes(String(parsed.outcome))) {
          row = parsed;
          break;
        }
      }
    } catch {
      /* torn line mid-write: keep waiting */
    }
    if (row) break;
    if (proc.exitCode !== null) break;
  }
  try {
    process.kill(proc.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
  return { row, out };
};

// ─── ARM A: the granted leaf. Prompt broker, echo seen or beaten by the ack — either way `sent` ────
heard.length = 0;
const armA = await runArm("granted", true, "ARM-A-GRANTED");
check(
  "ARM A — the fire to a GRANTED leaf says `sent`: PUBACK plus a carriage observable, however they race",
  [armA.row?.outcome ?? "NO ROW IN 90s", typeof armA.row?.reason === "string"],
  ["sent", true],
);
check(
  "ARM A — the row names WHICH observable carried it (echo on this subscription, or a receipt at the far side)",
  [/echoed it back|carriage observed/.test(String(armA.row?.reason ?? "")), true],
  [true, true],
);

// ─── ARM B: the paired negative. Same broker, sender-topic OFF, so the write aims at the FLAT topic
// the per-sender ACL does not grant: PUBACK yes, route nowhere, NO flip to `sent` ─────────────────────
heard.length = 0;
const armB = await runArm("denied", false, "ARM-B-DENIED");
check(
  "ARM B — a routing-denied write stays `unconfirmed` even though the broker answered the PUBACK",
  [armB.row?.outcome ?? "NO ROW IN 90s"],
  ["unconfirmed"],
);
check(
  "ARM B — the far side heard NOTHING on the flat topic inside the window: routed nowhere, observed, not inferred",
  heard.filter((h) => h.includes("ARM-B-DENIED")).length,
  0,
);
check(
  "ARM B — the unconfirmed row says treat as NOT delivered, in the verdict's own voice",
  [/NOT delivered/.test(String(armB.row?.reason ?? "")), true],
  [true, true],
);
// CONTROL THAT THE ARM COULD HAVE FAILED THE OTHER WAY: ARM A proves the same wiring reports `sent`
// when the leaf is granted, so ARM B's `unconfirmed` is the ACL's doing, not a dead fixture.
check(
  "CONTROL — the same fixture and code path said `sent` in ARM A, so ARM B's silence is the ACL, not a dead broker",
  [armA.row?.outcome === "sent", armB.row?.outcome === "unconfirmed"],
  [true, true],
);

// THE CLIENTS ARE ENDED SO THE PROCESS CAN END OF ITS OWN WEIGHT: the witness connection would
// otherwise hold the event loop open forever, and a gate that never returns is not a gate member.
witness.end(true);

console.log();
if (failed > 0) {
  console.log(`${failed} of ${ran} checks FAILED`);
  // process.exitCode, never process.exit(): tools/test_exit_class.ts is the guard on that rule.
  process.exitCode = 1;
} else {
  console.log(`all checks pass (${ran} cells)`);
}