// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
// Truth table for the startup version read (`readExtVersion` in index.ts).
//   bun src/tools/test_ext_version.ts      (exit 1 on any failure)
//
// Ruling: the version banner must never render a placeholder as if it were a number, and every
// failure must name its own cause (§2 paired negatives). Both halves live here: the shape that
// MUST produce a version, and the shapes that must each produce a DISTINCT, cause-naming
// refusal — otherwise a reader that always answers "unknown" would keep this gate green.
//
// The injected-source form lets this file EXECUTE the shipped expression itself. The three
// package externals are supplied the way `test_diaglog_routing.ts` already supplies them: stub
// modules onto the bare specifiers, every relative import resolving for real. Importing the entry
// runs no factory, so no sink is touched; the cells below call the exported reader directly.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plugin } from "bun";

const stubDir = mkdtempSync(join(tmpdir(), "extver-stubs-"));
writeFileSync(join(stubDir, "mqtt.ts"), "export default { connect() { return { on() {}, publish() {}, subscribe() {}, end() {} }; } };\n");
writeFileSync(join(stubDir, "pi-ai.ts"), "const T = new Proxy(function () {}, { get: () => T, apply: () => ({ type: \"object\" }) });\nexport const Type = T;\n");
writeFileSync(join(stubDir, "pi-ca.ts"), "export const defineTool = (t) => t;\nexport const isToolCallEventType = () => false;\n");
// SINKS FIRST (test_sink_guard.ts G3): this file LOADS the shipped entry, so both durable sinks are
// pointed at private scratch BEFORE the mount. The deploy runner arms scratch sinks for the whole loop,
// but a cell run alone must provision itself — otherwise its own walk writes the box-shared files.
const sinkDir = mkdtempSync(join(tmpdir(), "extver-sinks-"));
process.env.MQTT_DIAG_LOG = join(sinkDir, "diag.log");
process.env.MQTT_EXIT_LOG = join(sinkDir, "lane-exits.log");
plugin({
  name: "ext-version-externals",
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
const { readExtVersion, EXT_VERSION_CAUSES } = await import("../extensions/tabichat/index.ts");

let failed = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL ${name}\n  got  ${g}\n  want ${w}`);
  } else {
    console.log(`ok   ${name}`);
  }
};

// The positive half: a real version comes back as a version, trimmed.
check(
  "good json yields the version",
  readExtVersion(() => '{"name":"tabichat","version":"0.1.5"}'),
  { ok: true, version: "0.1.5", cause: "" },
);

// Negative 1 — the file is absent. Cause must say so, not glue a "v" onto a placeholder.
check(
  "absent file names absence",
  readExtVersion(() => {
    const err = new Error("ENOENT") as Error & { code: string };
    err.code = "ENOENT";
    throw err;
  }),
  { ok: false, version: "", cause: EXT_VERSION_CAUSES["no-package-file"] },
);

// Negative 2 — the file exists but cannot be read. A permission denial is NOT a missing file;
// telling one as the other would send an operator to the wrong door.
check(
  "unreadable file names refusal, not absence",
  readExtVersion(() => {
    const err = new Error("EACCES") as Error & { code: string };
    err.code = "EACCES";
    throw err;
  }),
  { ok: false, version: "", cause: EXT_VERSION_CAUSES["unreadable-package-file"] },
);

// Negative 3 — malformed JSON. Distinct cause again: the file is there and readable.
check(
  "malformed json names malformed",
  readExtVersion(() => "{oops"),
  { ok: false, version: "", cause: EXT_VERSION_CAUSES["malformed-json"] },
);

// Negative 4 — valid JSON with no version field, or a non-string / empty one. All three render
// the same honest words, and none of them renders as a version.
check("empty object names the missing field", readExtVersion(() => "{}"), { ok: false, version: "", cause: EXT_VERSION_CAUSES["missing-version-field"] });
check("empty version string is the missing field", readExtVersion(() => '{"version":""}'), { ok: false, version: "", cause: EXT_VERSION_CAUSES["missing-version-field"] });
check("non-object json names the missing field", readExtVersion(() => '"0.1.5"'), { ok: false, version: "", cause: EXT_VERSION_CAUSES["missing-version-field"] });

// Every cause must carry its own rendered words, and no two causes may share a sentence —
// a cause map that collapses causes back into one string rebuilds the silent fallback.
const texts = Object.values(EXT_VERSION_CAUSES);
check("each cause has words", texts.every((t) => typeof t === "string" && t.length > 0), true);
check("cause sentences are distinct", new Set(texts).size, texts.length);
check("no cause text pretends to be a version", texts.every((t) => !/^v?\d/.test(t.trim())), true);

// Verdict carriage: `process.exitCode`, never a top-level `process.exit()` — that is the rule
// test_exit_class.ts exists to hold (a top-level exit kills every later file of a combined run, and
// truncates a red run's own report). Setting the code keeps the teeth: this file run alone still
// exits 1 on any FAIL, and the deploy loop's `|| die` still dies on it.
if (failed > 0) console.log(`FAIL ${failed} cell(s)`);
else console.log("all cells ok");
process.exitCode = failed === 0 ? 0 : 1;
