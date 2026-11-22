// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * Lane exit breadcrumb.
 *
 * What is already known from measurement: nothing in this project has a crash record
 * (~/.pi/agent/crashes.json has never existed), no lane has a supervisor, and every
 * lane that vanished during a one-hour watch left an offline presence record within a
 * few seconds. So the lanes are exiting, not crashing - but "exiting" still covers a
 * human quit, a signal, and a terminal dying under the process, and those three want
 * different fixes.
 *
 * The discriminator is a start line paired with an exit line. A lane that writes
 * neither, or writes a start and no exit, was killed too hard to say goodbye; a lane
 * that writes an exit carries pi's own reason ("quit", "reload", "new", "resume",
 * "fork") plus how its last turn ended, which is what tells a stall apart from a stop.
 *
 * The record building is pure; only appendExitLine touches the filesystem, and it never
 * throws - a lane must never fail on its way out because a log file was unwritable.
 *
 * Three facts ride on one line, because they are one question - "what happened to this lane?":
 * WHERE the line was written (`src`, and a durable place when the box has one), WHO ASKED for the
 * transition (`by`, since pi's own reason is the same word `new` for a typed /renew, an auto-renew
 * and a remote admin rotate), and WHAT CAME OF it (`outcome`, with a refusal carrying its cause
 * string rather than a boolean).
 */

import { appendFileSync, mkdirSync as fsMkdir } from "node:fs";
import type { ResumeDirResolution } from "./ctxwarn.ts";

/** How the most recent turn finished. */
export type EndState = "clean" | "error" | "aborted" | "unknown";

/** Where a lane writes its breadcrumb when nothing better is known. /tmp is the sanctioned scratch area. */
export const EXIT_LOG_DEFAULT = "/tmp/tabichat/lane-exits.log";

/** The one knob that overrides the location, with the same absolute precedence `MQTT_CTX_RESUME_DIR` has. */
export const EXIT_LOG_ENV = "MQTT_EXIT_LOG";

/** The file name, wherever the record is resolved to live. One source, so the two faces agree. */
export const EXIT_LOG_BASENAME = EXIT_LOG_DEFAULT.slice(EXIT_LOG_DEFAULT.lastIndexOf("/") + 1);

export type EndMessage = { role?: string; stopReason?: string };

/**
 * Read back to the last assistant message - it is the decision point - and name how
 * the turn ended. An `aborted` ending is a human interrupt; anything other than a
 * recognized reason stays `unknown` rather than being guessed at.
 */
export const endStateOf = (messages: readonly EndMessage[]): EndState => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== "assistant") continue;
    const reason = String(m.stopReason ?? "").trim().toLowerCase();
    if (reason === "error") return "error";
    if (reason === "aborted") return "aborted";
    if (reason === "") return "unknown";
    return "clean";
  }
  return "unknown";
};

export type ExitRecord = {
  /** a boot, a goodbye, or the result of one transition request */
  kind: "start" | "exit" | "renew";
  pid: number;
  nick: string;
  room: string;
  /** pi's own word for a start/exit line; the action word for a transition line. Never overwritten. */
  reason: string;
  lastTurn: EndState;
  ctxPercent: number | null;
  /** WHO ASKED: `typed` / `auto` / `admin:<nick>`, or `unknown (pi says <reason>)` when no door stamped it. */
  by?: string;
  /** for a transition line: `admitted` / `dispatched` / `refused` / `woke-with-no-path`. */
  outcome?: string;
  /** the cause string beside a `refused` outcome - verbatim, never a boolean and never a count. */
  cause?: string;
  /** which rule placed this file: `env`, `resume dir from <source>`, or the scratch fallback. Stamped by writeExitRecord. */
  src?: string;
  /** set only when a durable path refused and the line went to scratch instead: `<path>: <error>`. */
  degraded?: string;
  uptimeMs?: number;
  at?: number;
};

/**
 * One record as one line of JSON plus the line feed. Nothing inside may carry a raw
 * newline, or the log stops being line-per-event.
 */
export const exitLine = (r: ExitRecord): string => {
  const rec = {
    at: r.at ?? Date.now(),
    kind: r.kind,
    pid: r.pid,
    nick: r.nick,
    room: r.room,
    reason: r.reason,
    lastTurn: r.lastTurn,
    ctxPercent: r.ctxPercent === null ? null : Math.round(r.ctxPercent),
    uptimeMs: r.uptimeMs,
    by: r.by,
    outcome: r.outcome,
    cause: r.cause,
    src: r.src,
    degraded: r.degraded,
  };
  return JSON.stringify(rec) + "\n";
};

/**
 * Append one line. Returns whether it landed so the caller can be loud about a miss -
 * a silently missing breadcrumb is the same false confidence as a silently dead lane.
 */
export type ExitIo = {
  mkdir?: (p: string, o: { recursive: boolean }) => void;
  append?: (p: string, d: string) => void;
};

export const appendExitLine = (
  path: string,
  line: string,
  io?: ExitIo,
): { ok: boolean; error?: string } => {
  try {
    const dir = path.slice(0, path.lastIndexOf("/")) || ".";
    (io?.mkdir ?? defaultMkdir)(dir, { recursive: true });
    (io?.append ?? defaultAppend)(path, line);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

// Both defaults promise `void` and the node:fs calls they forward to do not all keep it:
// `appendFileSync` returns the byte count. A value-producing body under an explicit `void`
// annotation is the type error, so the bodies are blocks and the count is discarded here,
// which is what `appendExitLine` already does with it at the call site above.
const defaultMkdir = (p: string, o: { recursive: boolean }): void => {
  fsMkdir(p, o);
};
const defaultAppend = (p: string, data: string): void => {
  appendFileSync(p, data);
};

/**
 * WHO ASKED, in the three words the record uses. pi's own reason cannot say this - it is `new` for all
 * of them - and the door that opened knows: `auto-renew` arrives from the seat's own policy, a
 * requester nick arrives from a remote admin route, and nobody at all arrives when a human typed it.
 */
export const exitRequester = (by: string): string =>
  by === "auto-renew" ? "auto" : by ? `admin:${by}` : "typed";

/**
 * What to write when no door could name a requester - a plain startup, a human quit. pi's word is
 * kept, and the line says THAT is all it has, rather than guessing at a who.
 */
export const piOwnWord = (piReason: string): string => `unknown (pi says ${piReason})`;

/**
 * THE ASKER LEDGER - one seat's `by` stamp, held in one object, so the rule the record rests on is a
 * mechanism rather than a statement somebody has to remember at every exit.
 *
 * WHY THIS EXISTS. The first face kept the asker in a bare `let` and cleared it where a refusal
 * `return`ed - and there were six ways a renew can end without a transition: the in-flight latch and
 * the settle window on the remote/auto door, the `catch` around the dispatch on that door (the one
 * that falls out of the function without saying `return`), the two latch arms on the command door, and
 * the cancelled arm where pi refused the session change. None of them cleared it, so the asker of a
 * refused request stayed armed and the NEXT line the seat wrote claimed an asker that never asked -
 * the record's own subject, wrong (graded as D1 at leg 1812, revised at leg 1815).
 *
 * Here an asker is given back as its refusal's record is written, so a seventh path cannot be
 * forgotten about, and an outcome word this file has never heard behaves like a refusal rather than
 * like an asker: the fail-safe direction is a line that says pi's own word, never a line that names
 * the wrong human.
 */
export type AskerLedger = {
  /** who is armed right now; null when no door has armed one */
  current: () => string | null;
  /** a door opened: arm this asker, and hand back the word the record uses */
  stamp: (by: string) => string;
  /** an outcome line was written for `by`. Keep the asker only where a transition really is happening. */
  settled: (outcome: string, by: string) => void;
  /** the session is ending: read the armed asker once, then disarm. */
  readAtExit: (piReason: string) => string;
};

/** The outcomes that prove a transition is on its way, so the exit line must still name its asker. */
const KEEPS_ASKER = new Set(["admitted", "dispatched", "woke-with-no-path"]);

export const makeAskerLedger = (): AskerLedger => {
  let armed: string | null = null;
  return {
    current: () => armed,
    stamp: (by: string): string => {
      armed = by;
      return by;
    },
    settled: (outcome: string, by: string): void => {
      if (!KEEPS_ASKER.has(outcome) && armed === by) armed = null;
    },
    readAtExit: (piReason: string): string => {
      const who = armed;
      armed = null;
      return who ?? piOwnWord(piReason);
    },
  };
};

/**
 * WHERE the record goes, in one pure function - and it reuses the decision the RESUME bar already
 * made (`ctxwarn.ts:resolveResumeDir`) rather than resolving a directory a second time, because two
 * implementations are how the handoff dir and the audit dir start disagreeing about where this box's
 * durable dir is.
 *
 * The order is `MQTT_EXIT_LOG` (absolute precedence, exactly as `MQTT_CTX_RESUME_DIR` has it) -> beside
 * the resolved durable resume dir -> the `/tmp` scratch fallback. `"not by default when somewhere
 * durable is configured"` is the whole ask, so `/tmp` stays the answer on a box with nothing durable,
 * and `source` says which rule answered so an operator never has to guess.
 *
 * `fallback` is the sink a REFUSING primary may degrade to, and it is deliberately empty on two arms:
 * on the scratch arm there is nowhere lower to go, and on the `env` arm the operator named this path
 * to the letter - relocating a line they pointed elsewhere would be a quieter surprise than losing it.
 */
export type ExitSink = { path: string; source: string; fallback: string };

export const resolveExitLog = (
  env: Record<string, string | undefined>,
  resume?: ResumeDirResolution | null,
): ExitSink => {
  const fromEnv = (env[EXIT_LOG_ENV] ?? "").trim();
  if (fromEnv) return { path: fromEnv, source: `${EXIT_LOG_ENV} env`, fallback: "" };
  if (resume?.ok)
    return {
      path: `${resume.dir.replace(/\/+$/, "")}/${EXIT_LOG_BASENAME}`,
      source: `resume dir from ${resume.source}`,
      fallback: EXIT_LOG_DEFAULT,
    };
  return { path: EXIT_LOG_DEFAULT, source: `scratch fallback ${EXIT_LOG_DEFAULT} (no durable RESUME dir)`, fallback: "" };
};

/**
 * Write one record, and let the place it goes never decide whether it is written at all.
 *
 * THE ARM THAT MATTERS MOST: a durable path can refuse - a read-only mount, a directory the seat has
 * no rights to create - and the moment it refuses is a lane's way out, the worst possible moment to
 * fail it. So the line falls back to `sink.fallback` WITH THE DEGRADATION INSIDE THE LINE: a record
 * that quietly relocated is a record an operator then reads as durable. Never throws, like
 * `appendExitLine`, and returns where the line actually landed.
 */
export const writeExitRecord = (
  r: ExitRecord,
  sink: ExitSink,
  io?: ExitIo,
): { ok: boolean; path: string; degraded?: string; error?: string } => {
  const first = appendExitLine(sink.path, exitLine({ ...r, src: r.src ?? sink.source }), io);
  if (first.ok) return { ok: true, path: sink.path };
  if (!sink.fallback || sink.fallback === sink.path)
    return { ok: false, path: sink.path, error: first.error };
  const why = `${sink.path}: ${first.error ?? "write failed"}`;
  const second = appendExitLine(sink.fallback, exitLine({ ...r, src: sink.source, degraded: why }), io);
  return { ok: second.ok, path: sink.fallback, degraded: why, error: second.error };
};
