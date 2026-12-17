#!/bin/sh
# check_extension_load.sh — tabichat#12: the real load of index.ts through PI, as a deploy-gate member.
#
# WHY THIS EXISTS. Every other check in the walk reads index.ts as TEXT or transpiles it: `bun build` is
# transpile-only ("Bundled 11 modules" was measured at rc 0 on bytes pi refuses to load), bun's own importer
# LOADED the known-bad specimen (rc 0) where pi's loader produced ParseError, and no GATES member executes the
# entrypoint — the fleet outage of 2026-10-24 walked through all thirteen green gates. The one file every seat
# executes must be loaded by the one loader every seat uses: pi. This gate stages the tree, loads it through
# pi, and decides on the LOAD VERDICT, never on the exit code alone (a provider 403 AFTER a successful load
# is evidence the load worked; trap 4 below records why rc is not the verdict).
#
# AC3 — MQTT_TLS_CAFILE/CERTFILE/KEYFILE are UNSET ON PURPOSE inside the run: the extension then refuses to
# connect, which keeps this gate off the wire and out of every real room. The room name is a per-run scratch
# value (clerk-gate-probe-$$), never the site's room. Do not "fix" either into something that reaches live.
#
# THE FOUR TRAPS, each with the command that reproduces it (AC4):
#  1. pi -e at the REPO path dies "Cannot find module 'mqtt'" — the repo source carries no node_modules.
#     Repro: pi --no-extensions -e <repo>/preview-ext/tabichat/index.ts --tabichat --room x --model m -p OK
#     That failure is NOT a verdict about the code, which is why this gate STAGES a tree that can resolve.
#  2. The tracked twin's node_modules is a symlink into ONE USER'S HOME (/home/dust/.pi/agent/extensions/...).
#     Repro: git ls-tree -r --name-only HEAD -- preview-ext | grep node_modules ; readlink -f on it.
#     A gate that only works for the symlink owner cannot run from a lane account — hence the candidate
#     chain below and the loud refusal when nothing resolves.
#  3. pi -e at a staged copy WITHOUT --no-extensions dies 'Flag "--room" conflicts' because the live copy
#     registers the flag a second time. This gate always passes --no-extensions.
#  4. --model resolution from a plain shell: on 2026-10-24 no model form gave rc 0 for the whole recipe
#     (tabith/worker-v1 -> Model not found; opencode/beam-free -> loads, then 403 FreeTierError at the
#     provider call). Repro: run any of those forms by hand. Consequence baked in here: the verdict reads
#     the LOAD lines, and rc is printed beside them as context, never as the decision.
#
# AC5 — the gate depends on NO single account's home: candidates are probed in order (env override first,
# then the running account's deployed extension dir, then the tracked twin IF it resolves), and a missing
# node_modules is a loud REFUSAL naming the traps, never a skip that could read as green. The physical
# second-account cell is DO-NOT-RUN until an owner-present session (ticket AC5) and is recorded in the
# leg report instead.
#
# Exit: 0 loaded; 1 the load FAILED (lines naming index.ts and the loader's own words); 2 this gate could
# not run (pi absent, tree short, no resolvable node_modules) — a gate that did not run never reads as passed.
# AC6 record (attempted, this leg): pi 1.10.0 exposes no load-only shape — `pi --help` carries no dry-run/load
# flag, `-p` always processes a prompt through the provider, and an interactive form without -p waits on a
# terminal (stdin /dev/null ends it without ever reaching the provider call being observable). So the gate
# keeps the ticket recipe's one-shot form and decides on the LOAD lines; the provider noise after them is
# printed as context, never judged.
set -u
say() { printf '%s\n' "$1"; }
die() { printf 'REFUSED: %s\n' "$1" >&2; exit 2; }

REPO=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd) || die "cannot resolve the repo root"
INDEX="$REPO/src/extensions/tabichat/index.ts"
[ -f "$INDEX" ] || die "the entrypoint is not in this clone ($INDEX) — nothing to load-check"
command -v pi >/dev/null 2>&1 || die "pi is absent from PATH — the loader that produced the 2026-10-24 outage is the only judge here, so an absent pi is a refusal, not a pass"

# Candidate node_modules sources (AC5): override first, then this account's deployed extension dir, then the
# tracked twin if — and only if — it actually resolves mqtt for whoever runs this.
NM=""
for cand in "${TABICHAT_GATE_NODE_MODULES:-}" \
            "${HOME:-}/.pi/agent/extensions/tabichat/node_modules" \
            "$REPO/preview-ext/tabichat/node_modules"; do
  [ -n "$cand" ] && [ -f "$cand/mqtt/package.json" ] && { NM="$cand"; break; }
done
[ -n "$NM" ] || die "no resolvable node_modules among: TABICHAT_GATE_NODE_MODULES, \${HOME}/.pi/agent/extensions/tabichat/node_modules, $REPO/preview-ext/tabichat/node_modules — see traps 1 and 2 above; set TABICHAT_GATE_NODE_MODULES to a tree whose mqtt resolves for THIS account"

STAGE=$(mktemp -d "${TMPDIR:-/tmp}/extload-XXXXXX") || die "cannot mktemp the staging root"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT INT TERM HUP
mkdir -p "$STAGE/ext" || die "cannot create the staging dir"
cp -R "$REPO/src/extensions/tabichat/." "$STAGE/ext/" || die "staging the arm failed"
ln -s "$NM" "$STAGE/ext/node_modules" || die "linking node_modules failed"
# Negative-demonstration override used by the leg report's paired runs: stage a known-bad specimen over the
# repo bytes. Default (unset) is the repo tree itself — the bytes a deploy would ship.
if [ -n "${TABICHAT_GATE_SPECIMEN:-}" ]; then
  [ -f "${TABICHAT_GATE_SPECIMEN}" ] || die "TABICHAT_GATE_SPECIMEN names no such file"
  cp "${TABICHAT_GATE_SPECIMEN}" "$STAGE/ext/index.ts" || die "specimen staging failed"
fi

ROOM="clerk-gate-probe-$$"   # AC3: scratch room, never the site's
OUT=$( cd "$STAGE" && env -u MQTT_TLS_CAFILE -u MQTT_TLS_CERTFILE -u MQTT_TLS_KEYFILE \
      timeout 180 pi --no-extensions -e "$STAGE/ext/index.ts" \
        --tabichat --room "$ROOM" --model opencode/beam-free \
        --no-mcp --no-session --no-tools -p "Reply: OK" </dev/null 2>&1 )
RC=$?

say "extension-load gate: pi $(pi --version 2>/dev/null | head -1), room $ROOM, node_modules from $NM"
say "run rc=$RC (context only — the verdict below reads the LOAD lines, trap 4)"
BAD=0
case "$OUT" in
  *"Failed to load extension"*|*"ParseError"*) BAD=1 ;;
esac
case "$OUT" in
  *"Unknown options"*) BAD=1 ;;   # the flags of the very extension under test were rejected = it did not register
esac
case "$OUT" in
  *"Cannot find module"*) BAD=1 ;;
esac
if [ "$BAD" = 1 ]; then
  printf '%s\n' "$OUT" | grep -E 'Failed to load|ParseError|Unknown options|Cannot find module|index\.ts' | head -8 | sed 's/^/    /' >&2
  printf 'extension-load gate: FAILED — src/extensions/tabichat/index.ts does not LOAD through pi; the loader words are above, and a seat launched against these bytes fails at startup exactly as 2026-10-24 did\n' >&2
  exit 1
fi
say "loader output (first lines, for the record):"
printf '%s\n' "$OUT" | head -3 | sed 's/^/    /'
say "load ok: pi accepted the entrypoint and its flags (no loader refusal above; post-load provider noise is not this gate's subject — trap 4)"
exit 0