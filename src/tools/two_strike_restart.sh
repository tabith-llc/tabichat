#!/usr/bin/env bash
# Copyright (c) 2026 Tabith LLC.
# Licensed under the Business Source License 1.1 (the "License"); you may not use this file
# except in compliance with the License. You may obtain a copy of the License at the LICENSE
# file in the repository root. SPDX-License-Identifier: BUSL-1.1
#
# two-strike restart hook — tabichat#25.
#   bash src/tools/two_strike_restart.sh --session <session-id> [--meta-dir <dir>] [--pid <pid>]
#
# WHAT THIS IS. The half of the row that counts. A provider death is recorded by
# src/extensions/pi-400-meta-capture.ts, which now keeps a per-session strike count over a ten-second
# window and appends one line per death to <META_DIR>/strikes.log. Two deaths inside that span are one
# episode; this script reads that record and answers the only question the count exists for: is there
# evidence enough to end this session and let the lane come back fresh?
#
# WHAT THIS IS NOT. Not an alarm channel — it publishes nothing, notifies nobody, and writes no room
# line. Not a detector — it cannot see a live provider error, it reads what the instrument already
# wrote. And the HARNESS-SIDE WIRING IS OUT OF THIS SCRIPT'S REACH on purpose: whoever owns
# src/extensions/tabichat/index.ts next decides when to call it. Nothing here imports the extension.
#
# THE DECISION, stated so it can be argued rather than trusted:
#   * no strikes.log, or no line for this session ............ rc 3, nothing ended
#   * newest line for this session has fires=false .......... rc 3, nothing ended (one death is not an
#     episode; the count starts at the first, so a lone death can never look like a pair)
#   * fires=true ............................................. the episode closed: print the evidence,
#     and WITHOUT --pid stop there at rc 0 having changed nothing
#   * fires=true AND --pid named ............................ prove that pid is a pi session, then ask
#     it to end. Never a pattern, never a pkill: the pid is named by the caller and verified with
#     `ps -p <pid> -o args=` before anything is signalled, because a wrong pid here would end somebody
#     else's seat. rc 0 ended, rc 4 the pid could not be proved.
#
# Exit codes: 0 nothing owed or the session was ended · 2 usage · 3 no evidence of an episode ·
#             4 the named pid is not the process it claims to be.
set -uo pipefail

usage() {
	echo "usage: bash $0 --session <session-id> [--meta-dir <dir>] [--pid <pid>]" >&2
	exit 2
}

SESSION=""
PID=""
META_DIR="${PI400_META_DIR:-/tmp/tabichat/400meta}"
WINDOW_MS=10000

while [ $# -gt 0 ]; do
	case "$1" in
		--session) SESSION="${2:-}"; shift 2 ;;
		--pid) PID="${2:-}"; shift 2 ;;
		--meta-dir) META_DIR="${2:-}"; shift 2 ;;
		--window-ms) WINDOW_MS="${2:-}"; shift 2 ;;
		-h|--help) usage ;;
		*) echo "unknown argument: $1" >&2; usage ;;
	esac
done

[ -n "$SESSION" ] || usage
case "$SESSION" in
	*/* | *..*) echo "refusing a session id carrying a path: $SESSION" >&2; exit 2 ;;
esac

LOG="$META_DIR/strikes.log"
if [ ! -f "$LOG" ]; then
	echo "no episode evidence: $LOG does not exist" >&2
	exit 3
fi

# Newest line for THIS session. grep is anchored on the quoted id so a longer id sharing a prefix
# cannot answer for it, and the last match is the newest because the instrument appends.
NEWEST="$(grep -F "\"session_id\":\"$SESSION\"" "$LOG" | tail -n 1)"
if [ -z "$NEWEST" ]; then
	echo "no episode evidence: $LOG holds no line for session $SESSION" >&2
	exit 3
fi

FIRES="$(printf '%s' "$NEWEST" | sed -n 's/.*"fires":\([a-z]*\).*/\1/p')"
STRIKES="$(printf '%s' "$NEWEST" | sed -n 's/.*"strikes":\([0-9]*\).*/\1/p')"
GAP="$(printf '%s' "$NEWEST" | sed -n 's/.*"gap_ms":\([0-9]*\|null\).*/\1/p')"
WHEN="$(printf '%s' "$NEWEST" | sed -n 's/.*"ts_utc":"\([^"]*\)".*/\1/p')"

echo "strike record for $SESSION"
echo "  at        ${WHEN:-unreadable}"
echo "  deaths    ${STRIKES:-unreadable} inside a ${WINDOW_MS}ms window"
echo "  gap       ${GAP:-unreadable}"

if [ "$FIRES" != "true" ]; then
	echo "verdict: no episode — the newest death for this session did not close a pair"
	exit 3
fi

echo "verdict: EPISODE CLOSED — two provider deaths inside ${WINDOW_MS}ms (${GAP:-?}ms apart)"

if [ -z "$PID" ]; then
	echo "action: none taken. This hook reports; ending a session needs an explicit --pid so the"
	echo "        caller, not this script, names what may end."
	exit 0
fi

# PROVE the pid before touching it. Substring matching on "pi" is NOT proof and this script measured
# that: a shell whose command line merely CONTAINED those letters anywhere passed it. The proof is a
# launch shape — `pi`, a path ending in /pi, or the package that ships it — anchored at a word boundary,
# so an unrelated process that happens to spell the letters cannot answer for a session.
ARGS="$(ps -p "$PID" -o args= 2>/dev/null)"
if [ -z "$ARGS" ]; then
	echo "no such process: pid $PID" >&2
	exit 4
fi
if ! printf '%s' "$ARGS" | grep -Eq '(^|[ /])(pi)([[:space:]]|$)|pi-coding-agent'; then
	echo "refusing: pid $PID is not a pi session (its launch shape does not name pi)" >&2
	echo "  seen: $ARGS" >&2
	exit 4
fi

echo "ending pid $PID (proved: $ARGS)"
kill -TERM "$PID" || {
	echo "could not signal pid $PID" >&2
	exit 4
}
echo "signalled; the lane's own supervisor brings it back"
exit 0
