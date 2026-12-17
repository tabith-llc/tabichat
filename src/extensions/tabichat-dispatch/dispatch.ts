// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * The dispatch module's decisions: schedule parsing, the cron match, the per-entry missed-fire setting,
 * the authoring-time wall→UTC conversion, the job lock, the verdict, and the ledger row.
 *
 *   daemon  src/extensions/tabichat-dispatch/dispatch.mjs      truth table  src/tools/test_dispatch.ts
 *   rulings B1–B6 of the dispatch answer set (ids O1342–O1349)
 *
 * Everything here that decides anything is a function of its arguments, in the `adminVerdict`
 * tradition (extensions/tabichat/laneadmin.ts): the clock arrives as a number, so no cell needs a
 * broker, a terminal, or a wait. The two places this file touches disk are the lock and the ledger,
 * both by path the caller derives, and both guarded — a lock it cannot read is judged by its
 * timestamp, never trusted as free.
 *
 * WHY THE LOCK EXISTS AT ALL (ruling B1, and the boundary R-3020 keeps): no cron-related job may be
 * double-run. Overlap is PREVENTED by the lock and is never decided per tick: a second fire cannot
 * start while the first holds the lock. The per-job `overlap` field (O1406) decides the fate of a fire
 * that LOST the lock, and nothing else — `hold-and-log` keeps the slot and retries it once the holder
 * finishes, `drop-and-log` gives that slot up. Both write the record, and no value runs a second copy,
 * so the field cannot switch the lock off. The cost of a lock is a holder that dies and leaves it
 * behind, which stops a job silently — so the lock is judged on age and on the life of its holder, and
 * a takeover is a visible named event.
 *
 * WHY THE MISSED-FIRE FIELD IS PER-JOB AND OPTIONAL (B1's second property, defaulting as O1407 gives
 * it): every entry chooses `asap` (at-least-once) or `skip` (at-most-once) for a slot this box slept
 * through. A line that names neither is valid and takes `skip`: the missed window is logged and waits
 * for its next fire, so an undeclared job never delivers late on its own. The column is still read in
 * the place it has always sat, so a schedule written before this default parses exactly as it did.
 *
 * WHY EVERY STORED TIME IS UTC (B5, and root §13): stored values and every comparison are UTC and
 * ISO-8601 with an offset. A wall-authored entry keeps the author's zone as its RULE because the
 * conversion is re-derived from that zone per fire; the UTC value is what authoring echoes back, and
 * what the ledger records. Box-local time is read nowhere in this file.
 *
 * WHY NOTHING HERE NAMES A SITE (B4): no host name, no fleet path, no guest name. Locations come from
 * the caller (`dispatch.mjs`), which derives them from environment and the site config, and refuses when
 * neither answers. The gate greps this file for the banned tokens and asserts the hit list is empty.
 */
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { ALL_LANES, addressTokens, recipientField } from "../tabichat/mention.ts";
import { msgTopic, topicLeaf } from "../tabichat/roommsg.ts";

/** The two missed-fire settings an author may choose. A line that names neither takes MISSED_DEFAULT. */
export const MISSED_VALUES = ["asap", "skip"];
/** What a job that declares no catch-up setting gets: the missed slot is logged, not fired late. */
export const MISSED_DEFAULT = "skip";
/** The two job kinds. `intake` parses and holds: its watcher is a later leg. */
export const JOB_TYPES = ["cron", "intake"];

/** How long a fire may hold its lock before another tick may judge it stale. Per entry via `stale=`. */
export const LOCK_STALE_DEFAULT_S = 3600;
/** A slot this far past due is not "due now", it was MISSED, and the entry's `missed` field decides. */
export const DUE_GRACE_MS_DEFAULT = 90_000;
/** The two fates of a fire that could not take the lock. Both hold it; neither runs a second copy. */
export const OVERLAP_HOLD = "hold-and-log";
export const OVERLAP_DROP = "drop-and-log";
export const OVERLAP_VALUES = [OVERLAP_HOLD, OVERLAP_DROP];
/** A job that says nothing about overlap waits for the lock and logs the wait (O1409, closed). */
export const OVERLAP_DEFAULT = OVERLAP_HOLD;

/** The nick this module speaks as (B3: a seat on the room, present and acked like any other; O1408 names it). */
export const DISPATCH_NICK = "dispatch";
/** The option keys a schedule line may carry. An unknown key is a refusal, never prompt text. */
export const ENTRY_OPTIONS = ["id", "tz", "stale", "overlap"];

export const DISPATCH_EVENT = {
  fired: "DISPATCH_FIRED",
  late: "DISPATCH_LATE",
  skipped: "DISPATCH_SKIP",
  heldLock: "DISPATCH_HELD",
  takeover: "DISPATCH_LOCK_TAKEOVER",
  offline: "DISPATCH_OFFLINE",
  refused: "DISPATCH_REFUSED",
  watcher: "DISPATCH_WATCHER_ABSENT",
  /** #55: the slot is already answered in the shared fire history — refused visibly, never silent */
  duplicate: "DISPATCH_DUPLICATE_SLOT",
};

/** The fire-history table's columns, in order. One JSON object per line carries exactly these keys. */
export const LEDGER_COLUMNS = ["utc", "job", "slot", "outcome", "reason", "msgId", "to", "present"];

export interface SchedEntry {
  line: number;
  id: string;
  type: string;
  missed: string;
  overlap: string;
  to: string;
  tz: string;
  staleS: number;
  /** the five cron fields exactly as the author wrote them — what a confirmation names */
  cron: string;
  minute: number[];
  hour: number[];
  dom: number[];
  mon: number[];
  dow: number[];
  text: string;
}

export interface LockInfo {
  id: string;
  holder: string;
  boot: string;
  pid: number;
  tick: string;
  acquiredMs: number;
  deadlineMs: number;
}

export type Refusal = { ok: false; line: number; error: string };
export type Parsed = { ok: true; entry: SchedEntry } | Refusal;

// ─── cron fields ───────────────────────────────────────────────────────────────────────────────
/**
 * One crontab(5) field into the sorted list of values it names: star, a value, a range, a step, and
 * comma lists of those. Out of range, empty, reversed or zero-step is null — a refusal, not a guess.
 * `dow` may be given 7 for Sunday; the caller normalises it.
 */
export const parseCronField = (spec: string, min: number, max: number): number[] | null => {
  const out = new Set<number>();
  for (const part of String(spec ?? "").split(",")) {
    const m = /^(\*|[0-9]+(?:-[0-9]+)?)(?:\/([0-9]+))?$/.exec(part);
    if (!m) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== "*") {
      const bounds = m[1].split("-").map((x) => Number.parseInt(x, 10));
      lo = bounds[0];
      hi = bounds.length > 1 ? bounds[1] : bounds[0];
    }
    const step = m[2] === undefined ? 1 : Number.parseInt(m[2], 10);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || step <= 0 || lo < min || hi > max || lo > hi)
      return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
    if (out.size === 0) return null;
  }
  return [...out].sort((a, b) => a - b);
};

const CRON_FIELDS: [string, number, number][] = [
  ["minute", 0, 59],
  ["hour", 0, 23],
  ["dom", 1, 31],
  ["mon", 1, 12],
  ["dow", 0, 7],
];

// ─── zones, wall time, and the UTC conversion ─────────────────────────────────────────────────
export interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const fmtCache = new Map<string, Intl.DateTimeFormat>();
const wallFormatter = (tz: string): Intl.DateTimeFormat => {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
};

/** The wall parts of a UTC instant in `tz`. This is the ONLY place a zone is consulted. */
export const wallParts = (utcMs: number, tz: string): WallParts => {
  const got: Record<string, string> = {};
  for (const x of wallFormatter(tz).formatToParts(new Date(utcMs))) if (x.type !== "literal") got[x.type] = x.value;
  return {
    year: Number(got.year),
    month: Number(got.month),
    day: Number(got.day),
    hour: Number(got.hour),
    minute: Number(got.minute),
    weekday: WEEKDAYS[got.weekday] ?? 0,
  };
};

/** `tz` is real or this throws — the load path catches it into a refusal. */
export const zoneIsKnown = (tz: string): boolean => {
  try {
    wallParts(Date.now(), tz);
    return true;
  } catch {
    return false;
  }
};

/** Zone offset in milliseconds at a UTC instant: local wall minus UTC. */
const offsetAtMs = (tz: string, utcMs: number): number => {
  const p = wallParts(utcMs, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(utcMs / 1000) * 1000;
};

/**
 * The UTC instant of a wall time in `tz`. Two reads of the offset, because the first guess can sit on
 * the wrong side of a transition. A wall time the zone does not have (the spring-forward hour) answers
 * with an instant whose `wallParts` are not the requested ones — and `nextFireUtc` verifies, so a
 * non-existent time is skipped rather than invented.
 */
export const utcOfWall = (tz: string, y: number, mo: number, d: number, h: number, mi: number): number => {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  return wall - offsetAtMs(tz, wall - offsetAtMs(tz, wall));
};

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The next fire at or after `afterMs`, scanning candidate days in the entry's own zone.
 * Returns null when nothing in `horizonDays` matches (a `Feb 30`-style entry, refused at load too).
 */
export const nextFireUtc = (e: SchedEntry, afterMs: number, horizonDays = 400): number | null => {
  const first = wallParts(afterMs, e.tz);
  const startUtc = Date.UTC(first.year, first.month - 1, first.day);
  for (let i = 0; i <= horizonDays; i++) {
    const dayUtc = startUtc + i * 86_400_000;
    const p = wallParts(dayUtc, e.tz);
    if (!e.dom.includes(p.day) || !e.mon.includes(p.month) || !e.dow.includes(p.weekday)) continue;
    let best: number | null = null;
    for (const h of e.hour) {
      for (const m of e.minute) {
        const cand = utcOfWall(e.tz, p.year, p.month, p.day, h, m);
        if (cand <= afterMs) continue;
        const back = wallParts(cand, e.tz);
        if (back.hour !== h || back.minute !== m) continue; // the zone has no such time
        if (back.day !== p.day || back.month !== p.month) continue; // and it is not this day either
        if (best === null || cand < best) best = cand;
      }
    }
    if (best !== null) return best;
  }
  return null;
};

/**
 * What authoring prints (B5: the CONVERTED value is what is echoed back for confirmation).
 * The UTC instant comes first, always; the zone is named as the rule the author wrote.
 */
export const authorConfirm = (e: SchedEntry, fromMs: number, displayTz = "UTC"): string => {
  const next = nextFireUtc(e, fromMs);
  if (next === null) return `job ${e.id}: nothing in the next 400 days matches — check the date fields`;
  const shown = displayTz === "UTC" || displayTz === e.tz ? "" : ` | shown in ${displayTz}: ${iso(next)}`;
  return (
    `job ${e.id}: rule "${e.cron}" in ${e.tz}, missed-fire ${e.missed}, overlap ${e.overlap}, to ${e.to} — ` +
    `next fire ${iso(next)} (UTC)` +
    (shown ? `${shown} | stored UTC` : " | stored UTC")
  );
};

// ─── the schedule file ────────────────────────────────────────────────────────────────────────
/**
 * One line: `min hour dom mon dow type [missed] to [id=.. tz=.. stale=.. overlap=..] prompt text`.
 *
 * Five crontab(5) fields (the syntax is reused on purpose — no invented time language to document),
 * then the catch-up column, which an author may leave out, then the recipient, then options, then the
 * text.
 * `to` is the recipient FIELD, not prose: it is normalised by `recipientField` and the room-wide value
 * is refused, because a cron line is not a person authorising a fleet send.
 */
export const parseScheduleLine = (raw: string, line: number): Parsed => {
  const t = raw.trim();
  const refuse = (error: string): Refusal => ({ ok: false, line, error });
  // Seven mandatory columns, then options and free text. The tail is captured rather than split, so
  // the prompt keeps its own spacing and a `to` that reads like a column name cannot be found twice.
  const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+([\s\S]*))?$/.exec(t);
  const shape = "expected 'min hour dom mon dow type [missed] to <option…> text' — got ";
  if (!m) return refuse(shape + t.split(/\s+/).length + " fields");
  const fields = m.slice(1, 7);
  /** The next whitespace-terminated token and the text after it, or null once the line has run out. */
  const peel = (s: string): [string, string] | null => {
    const g = /^(\S+)(?:\s+([\s\S]*))?$/.exec(s);
    return g ? [g[1], (g[2] ?? "").replace(/^\s+/, "")] : null;
  };
  let tail = (m[7] ?? "").replace(/^\s+/, "");

  const nums: number[][] = [];
  for (let i = 0; i < 5; i++) {
    const [name, min, max] = CRON_FIELDS[i];
    const vals = parseCronField(fields[i], min, max);
    if (!vals) return refuse(`bad ${name} field '${fields[i]}' — use crontab(5) syntax`);
    nums.push(i === 4 ? [...new Set(vals.map((v) => (v === 7 ? 0 : v)))].sort((a, b) => a - b) : vals);
  }

  const type = fields[5];
  if (!JOB_TYPES.includes(type)) return refuse(`unknown job type '${type}' — expected ${JOB_TYPES.join("|")}`);
  // The catch-up column is optional (O1407), so it is read BY VALUE: a token that is one of
  // MISSED_VALUES fills the column, and anything else is the recipient. That keeps `to` in the column
  // every shipped schedule has it in. The one case this costs is a misspelt catch-up value, which is
  // then read as the recipient: the fire records that named lane as not present instead of delivering
  // to anybody else, and `--check` prints the resolved recipient, which is where it is caught.
  let missedPos = "";
  let p = peel(tail);
  if (p !== null && MISSED_VALUES.includes(p[0])) {
    missedPos = p[0];
    tail = p[1];
    p = peel(tail);
  }
  if (p === null) return refuse(shape + t.split(/\s+/).length + " fields");
  const toRaw = p[0];
  let rest = p[1];

  const to = recipientField(toRaw);
  if (to === "") return refuse(`recipient '${toRaw}' names nobody`);
  if (addressTokens(to).includes(ALL_LANES))
    return refuse(`recipient '${toRaw}' is the room-wide value — a schedule line cannot author a broadcast`);

  // Options, then the text. An unrecognised `k=v` in this position is a typo of a known key, so it is
  // refused here rather than silently becoming part of the prompt the room will read.
  const opts: Record<string, string> = {};
  for (;;) {
    const m = /^([A-Za-z][A-Za-z0-9_-]*)=(\S*)(\s|$)/.exec(rest);
    if (!m) break;
    if (!ENTRY_OPTIONS.includes(m[1])) return refuse(`unknown option '${m[1]}=' — expected ${ENTRY_OPTIONS.join("|")}`);
    if (opts[m[1]] !== undefined) return refuse(`option '${m[1]}=' appears twice`);
    opts[m[1]] = m[2];
    rest = rest.slice(m[0].length);
  }
  const text = rest.trim();
  if (!text) return refuse("no prompt text — a fired job has to say something");

  const id = opts.id ?? "";
  if (!id) return refuse("no id= — the lock and the ledger are keyed on a job identity the author names");
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return refuse(`id '${id}' is not a lock-name-safe token`);

  // `overlap` is the field the owner made per-job (O1406), and leaving it out is a valid answer: the
  // default is the shipped behaviour, hold the slot and log it (O1409). It is an OPTION rather than a
  // column because a new mandatory column would move `to` out of the position every existing line has
  // it in, which is how a correct-looking change silently re-reads a customer's schedule.
  const overlap = opts.overlap === undefined ? OVERLAP_DEFAULT : opts.overlap;
  if (!OVERLAP_VALUES.includes(overlap))
    return refuse(
      `overlap '${opts.overlap}' is not one of ${OVERLAP_VALUES.join("|")} — a fire that lost the lock ` +
        `either waits for it and logs, or gives the slot up and logs; nothing here runs a second copy`,
    );

  const tz = opts.tz ?? "UTC";
  if (!zoneIsKnown(tz)) return refuse(`zone '${tz}' is not an IANA name — times must not fall through to box-local`);
  const staleRaw = opts.stale ?? "";
  const staleS = staleRaw === "" ? LOCK_STALE_DEFAULT_S : Number.parseInt(staleRaw, 10);
  if (!Number.isFinite(staleS) || staleS <= 0) return refuse(`stale '${staleRaw}' is not a positive number of seconds`);

  const entry: SchedEntry = {
    line,
    id,
    type,
    missed: missedPos === "" ? MISSED_DEFAULT : missedPos,
    overlap,
    to,
    tz,
    staleS,
    cron: fields.slice(0, 5).join(" "),
    minute: nums[0],
    hour: nums[1],
    dom: nums[2],
    mon: nums[3],
    dow: nums[4],
    text,
  };
  return { ok: true, entry };
};

/** The whole file: entries, or the refusals. Comments and blanks are skipped; `# tz=` is not special. */
export const parseSchedule = (
  text: string,
): { ok: true; entries: SchedEntry[] } | { ok: false; errors: string[] } => {
  const entries: SchedEntry[] = [];
  const errors: string[] = [];
  text.split("\n").forEach((raw, i) => {
    const t = raw.trim();
    if (t === "" || t.startsWith("#")) return;
    const got = parseScheduleLine(t, i + 1);
    if (!got.ok) {
      errors.push(`line ${got.line}: ${got.error}`);
      return;
    }
    entries.push(got.entry);
  });
  // Two entries sharing an id would share one lock, which is a double-run this file exists to prevent.
  const seen = new Map<string, number>();
  for (const e of entries) {
    const prev = seen.get(e.id);
    if (prev !== undefined) errors.push(`line ${e.line}: id '${e.id}' is already used on line ${prev} — ids key the lock`);
    else seen.set(e.id, e.line);
  }
  return errors.length ? { ok: false, errors } : { ok: true, entries };
};

// ─── the lock ─────────────────────────────────────────────────────────────────────────────────
export const lockPath = (dir: string, id: string): string => `${dir}/${id}.lock`;

/** The payload the holder writes, and the shape a reader gets back. */
export const newLock = (
  e: SchedEntry,
  holder: { boot: string; pid: number },
  tickMs: number,
  nowMs: number,
): LockInfo => ({
  id: e.id,
  holder: `${holder.boot}/${holder.pid}`,
  boot: holder.boot,
  pid: holder.pid,
  tick: iso(tickMs),
  acquiredMs: nowMs,
  deadlineMs: nowMs + e.staleS * 1000,
});

/** Reads a lock, or says what it found. `unread` carries the file's own clock as the fallback. */
export type LockRead = { state: "free" } | { state: "held"; lock: LockInfo } | { state: "unread"; mtimeMs: number };

export const readLock = (dir: string, id: string): LockRead => {
  let raw: string;
  try {
    raw = readFileSync(lockPath(dir, id), "utf8");
  } catch (err) {
    // ENOENT is free. Anything else is unreadable, which is NOT a pass: it is judged by mtime below.
    const code = (err as { code?: string }).code;
    if (code === "ENOENT") return { state: "free" };
    try {
      return { state: "unread", mtimeMs: statSync(lockPath(dir, id)).mtimeMs };
    } catch {
      return { state: "free" };
    }
  }
  try {
    const o = JSON.parse(raw) as LockInfo;
    if (!o || typeof o.acquiredMs !== "number" || typeof o.deadlineMs !== "number")
      throw new Error("missing timestamps");
    return { state: "held", lock: o };
  } catch {
    let m = 0;
    try {
      m = statSync(lockPath(dir, id)).mtimeMs;
    } catch {
      /* raced away between the read and the stat */
    }
    return { state: "unread", mtimeMs: m };
  }
};

/**
 * Is a held lock stale? Two halves, because one cannot see everything:
 *   - age: `now >= deadlineMs`. Works for any writer, on any box, across a reboot of this one.
 *   - holder: same `boot` tag AND a pid this box knows is not alive. Catches a dead holder on this
 *     box in one tick instead of one deadline. An unreadable payload is stale by its file mtime.
 * `pidAlive` is injected so the cell can prove both halves without waiting for a real process to die.
 */
export const lockIsStale = (
  got: LockRead,
  nowMs: number,
  self: { boot: string; pidAlive: (pid: number) => boolean },
): { stale: boolean; why: string } => {
  if (got.state === "free") return { stale: false, why: "no lock" };
  if (got.state === "unread")
    return {
      stale: true,
      why: `lock payload unreadable (file clock ${iso(got.mtimeMs)}), so it is judged, not trusted`,
    };
  const l = got.lock;
  if (nowMs >= l.deadlineMs)
    return { stale: true, why: `held ${Math.round((nowMs - l.acquiredMs) / 1000)}s past its deadline` };
  if (l.boot === self.boot && !self.pidAlive(l.pid))
    return { stale: true, why: `holder ${l.holder} is gone from this box` };
  return { stale: false, why: `held by ${l.holder} since ${iso(l.acquiredMs)}` };
};

export type Acquire =
  | { kind: "acquired"; lock: LockInfo }
  | { kind: "took-over"; lock: LockInfo; why: string }
  | { kind: "held"; why: string };

const writeNew = (dir: string, lock: LockInfo): boolean => {
  try {
    // O_CREAT|O_EXCL is the acquire: two askers cannot both be told they created the same name.
    const fd = openSync(lockPath(dir, lock.id), "wx");
    try {
      writeFileSync(fd, JSON.stringify(lock) + "\n");
    } finally {
      // writeSync already put the bytes; closing here keeps the descriptor from leaking. `fd` is
      // required by the lock's own contract, so it stays open until this line.
      closeSync(fd);
    }
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === "EEXIST") return false;
    throw err;
  }
};

export const acquireLock = (
  dir: string,
  e: SchedEntry,
  holder: { boot: string; pid: number },
  nowMs: number,
  tickMs: number,
  self: { boot: string; pidAlive: (pid: number) => boolean },
): Acquire => {
  const lock = newLock(e, holder, tickMs, nowMs);
  if (writeNew(dir, lock)) return { kind: "acquired", lock };
  const stale = lockIsStale(readLock(dir, e.id), nowMs, self);
  if (!stale.stale) return { kind: "held", why: stale.why };
  try {
    unlinkSync(lockPath(dir, e.id));
  } catch {
    return { kind: "held", why: `stale (${stale.why}) but the lock file could not be removed` };
  }
  if (writeNew(dir, lock))
    return { kind: "took-over", lock, why: stale.why };
  // Lost the race to another taker: hold this tick. A takeover never becomes a second writer.
  return { kind: "held", why: `stale (${stale.why}) but another taker won the lock` };
};

/** Release, but only ever the caller's OWN lock — a process that lost a lock must not delete the new one. */
export const releaseLock = (dir: string, id: string, holder: { boot: string; pid: number }): boolean => {
  const got = readLock(dir, id);
  if (got.state !== "held") return false;
  if (got.lock.holder !== `${holder.boot}/${holder.pid}`) return false;
  try {
    unlinkSync(lockPath(dir, id));
    return true;
  } catch {
    return false;
  }
};

// ─── the verdict ──────────────────────────────────────────────────────────────────────────────
export interface Verdict {
  fire: boolean;
  hold: boolean;
  reason: string;
  event: string;
  slot?: string;
  lateMs?: number;
  tookOver?: boolean;
  /** a held fire this entry gives up rather than retries — the `drop-and-log` half of `overlap` */
  drop?: boolean;
}

/**
 * THE ONE DECISION. A double-run is not one of its options — the lock in `acquireLock` is what
 * prevents it, and this function reports what the tick means given the lock's answer, presence, the
 * entry's own missed-fire setting, and the entry's own overlap setting. It touches nothing: the clock,
 * the lock read, and the presence snapshot all arrive as arguments.
 *
 * Order is the design: the lock first (a live run outranks everything, and a fire that lost it does not
 * run, whatever its entry says), then presence (a job that fired at a seat that is not there is NOT
 * delivered, and says so), then the slot itself, where a window the box slept through is settled by
 * `missed` — `asap` fires late and calls itself late, `skip` posts the skip and waits for its next
 * fire.
 */
export const dispatchVerdict = (o: {
  entry: SchedEntry;
  nowMs: number;
  dueMs: number | null;
  acquired: Acquire;
  targetPresent: boolean;
  graceMs?: number;
  /** #55: the newest slot this job FIRED in the shared history, read by the caller under lock ownership.
   * Omitted or null means unknown, and unknown falls through to the shipped behaviour — the refusal
   * belongs to a proven consumed slot, never to a read the tick could not make. */
  consumedMs?: number | null;
}): Verdict => {
  const e = o.entry;
  const grace = o.graceMs ?? DUE_GRACE_MS_DEFAULT;
  if (e.type === "intake")
    return {
      fire: false,
      hold: true,
      event: DISPATCH_EVENT.watcher,
      reason: "the intake watcher is not shipped — this entry is read and held, not dropped",
    };
  if (o.acquired.kind === "held") {
    // The lock has already answered the only question it asks: this fire does not run. What the entry
    // decides is whether the slot is retried when the holder finishes or is given up — and the record
    // is written either way, because a hold nobody can see is a job that stopped quietly.
    const drop = e.overlap === OVERLAP_DROP;
    return {
      fire: false,
      hold: true,
      drop,
      event: DISPATCH_EVENT.heldLock,
      reason:
        o.acquired.why +
        (drop
          ? " — entry says drop, so this slot is given up and the record is its trace"
          : " — entry says hold, so this slot waits for the lock and is retried"),
    };
  }
  const tookOver = o.acquired.kind === "took-over";
  if (!o.targetPresent)
    return {
      fire: false,
      hold: true,
      event: DISPATCH_EVENT.offline,
      tookOver,
      reason: `${e.to} is not present on the presence topic — recorded not-delivered, not pending`,
    };
  if (o.dueMs === null) return { fire: false, hold: false, event: "", reason: "nothing scheduled" };
  if (o.nowMs < o.dueMs) return { fire: false, hold: false, event: "", reason: "not due yet" };
  // tabichat#55: SLOT OWNERSHIP IS SHARED STATE THE LOCK CANNOT CARRY. The lock serialises concurrent
  // fires and is released per fire, so without this check any ticker whose clock still owes an answered
  // slot fires it again the moment the lock goes free — mutual exclusion mistaken for slot dedup. Equal
  // OR older than the newest fired slot means another writer already owns this boundary: refused as its
  // own visible row and given up, so the clock moves on and a genuinely different slot is never blocked.
  const consumed = o.consumedMs ?? null;
  if (consumed !== null && o.dueMs <= consumed)
    return {
      fire: false,
      hold: false,
      drop: true,
      event: DISPATCH_EVENT.duplicate,
      slot: iso(o.dueMs),
      tookOver,
      reason:
        `the shared fire history already answers slot ${iso(o.dueMs)} (last fired slot ${iso(consumed)}) — ` +
        `another writer owns this boundary; recorded as a refused duplicate, not fired twice`,
    };
  const lateMs = o.nowMs - o.dueMs;
  if (lateMs > grace) {
    if (e.missed === "skip")
      return {
        fire: false,
        hold: false,
        event: DISPATCH_EVENT.skipped,
        slot: iso(o.dueMs),
        lateMs,
        tookOver,
        reason: `missed ${Math.round(lateMs / 1000)}s — entry says skip until next fire`,
      };
    return {
      fire: true,
      hold: false,
      event: tookOver ? DISPATCH_EVENT.takeover : DISPATCH_EVENT.late,
      slot: iso(o.dueMs),
      lateMs,
      tookOver,
      reason: `missed ${Math.round(lateMs / 1000)}s — entry says schedule ASAP`,
    };
  }
  return {
    fire: true,
    hold: false,
    event: tookOver ? DISPATCH_EVENT.takeover : DISPATCH_EVENT.fired,
    slot: iso(o.dueMs),
    tookOver,
    reason: "due",
  };
};

/**
 * Is this the end of the slot, or is the slot still owed? Two answers give it up: an entry whose
 * catch-up setting is `skip`, and an entry whose overlap setting is `drop-and-log` losing the lock.
 * Everything else — a hold under `hold-and-log`, an addressee that is not present — keeps it owed.
 */
export const slotIsGivenUp = (v: Verdict): boolean => v.event === DISPATCH_EVENT.skipped || v.drop === true;

/**
 * Is this a sender identity a reader can attribute? The nick is customer-settable (O1408) and the same
 * string is the topic leaf, the certificate subject, and the leaf a per-sender grant names, so the bar
 * is the roster's own: [A-Za-z0-9_-] as written. A nick that sanitises to a DIFFERENT string is refused
 * here rather than rewritten at publish time, because the rewrite is the case where the grant silently
 * stops applying while every line still goes out.
 */
export const senderNickVerdict = (raw: string): { ok: boolean; nick: string; why: string } => {
  const nick = (raw ?? "").trim();
  if (nick === "") return { ok: false, nick, why: "it is empty — a sender that names nobody cannot be granted, checked or answered" };
  const leaf = topicLeaf(nick);
  if (leaf === "") return { ok: false, nick, why: `'${nick}' has no topic-leaf-safe form` };
  if (leaf !== nick)
    return { ok: false, nick, why: `'${nick}' sanitises to '${leaf}', so the topic it writes and the identity a reader sees would differ` };
  return { ok: true, nick, why: "" };
};

/**
 * What a fired job puts in the room: a reminder with its origin re-readable, never a dispatch.
 *
 * The sentence keeps the words "scheduled reminder" while the SENDER is `dispatch` (R-3030 names the
 * entity, and the entity's name rides the payload's nick and the room's rendering of it). The line itself
 * is the reason: this tree's own negative cell refuses a fired line that says it dispatches anybody, and a
 * rename that put the entity word in that position would read as the assignment the timer is barred from
 * making (root §11 — a timer posts a reminder and a lane still needs a spec path).
 */
export const firedMessage = (e: SchedEntry, v: Verdict): string => {
  const late = v.lateMs ? `late by ${Math.round(v.lateMs / 1000)}s (was due ${v.slot})` : `due ${v.slot}`;
  return `scheduled reminder — job ${e.id}, ${late}: ${e.text}`;
};

/** The line a takeover puts on the room, so a job stopped by a dead holder says so out loud. */
export const takeoverMessage = (e: SchedEntry, a: { kind: "took-over"; why: string }): string =>
  `${DISPATCH_EVENT.takeover} — job ${e.id}: ${a.why}; this fire takes the lock`;

// ─── the write, and what the broker said back ─────────────────────────────────────────────────
/**
 * The QoS every post this module makes a ledger or a human relies on is published at.
 *
 * QoS 0 is a handoff, not a delivery: `publishAsync` resolves when the bytes reach the socket, so a
 * broker-side refusal or drop is unobservable and the tool calls the fire done. A journal that claims a
 * verdict has to be answered by the broker, which for a 3.1.1 session is a PUBACK. (Leg 1679 measured the
 * consequence at the shipped face: four fires journalled `fired`, zero lines in the room, no error
 * anywhere — the ACL refused the topic and QoS 0 never asked.)
 */
export const PUBLISH_QOS = 1;
/**
 * How long a QoS-1 publish waits for its PUBACK before the fire is journalled `failed`. A denied write on
 * this protocol version answers with NOTHING, so the wait has to be bounded by a clock rather than by the
 * broker's courtesy; a hung await would stop the ticker and a tick that stopped quietly is the failure
 * this module exists to make visible.
 */
export const PUBACK_WAIT_MS_DEFAULT = 10_000;

/**
 * How long a fire waits for its OWN echo before the delivery row says `unconfirmed` (#54). The window
 * is bounded by a clock for the same reason the PUBACK wait is: a hung await would stop the ticker.
 * `MQTT_DISPATCH_ECHO_WAIT_MS` overrides it per installation.
 */
export const ECHO_WAIT_MS_DEFAULT = 10_000;
export const ECHO_WAIT_ENV = "MQTT_DISPATCH_ECHO_WAIT_MS";

/** Echo window from env; a non-number or a non-positive value keeps the default — a zero window would
 * call every carried fire unconfirmed, which is the false-alarm shape, not the honest one. */
export const echoWaitMs = (raw: string | undefined, fallback = ECHO_WAIT_MS_DEFAULT): number => {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * The three outcomes a publish can reach. Neither of the first two is a seat's ack — that row is the
 * `acked` one. #54: `sent` means PUBACK PLUS the echo of this module's own subscription; a write the
 * broker answers with a PUBACK and then routes nowhere is `unconfirmed`, because a routing-denied
 * publish is answered with the same ack as an accepted one (measured on the 0.1.5 live trial: the
 * ledger held 16 `sent` rows and the room held zero delivery lines).
 */
export const DELIVERY = { sent: "sent", failed: "failed", unconfirmed: "unconfirmed" };

/**
 * The carriage verdict for a fire whose PUBACK came back (#54). PUBACK alone cannot be called
 * carriage: the observables that separate "accepted and routed" from "accepted and dropped" are the
 * publisher's OWN subscription echo (mosquitto carries a delivered publish back to it — the trial's
 * paired positive: the granted leaf answered PUBACK=yes echo-back=YES; the denied leaf never echoed)
 * and a peer's receipt for the fire's id. The verdict over-claims in neither direction: a carriage
 * signal IS carriage; no signal is unconfirmed, never proven loss — a slow broker looks identical.
 */
export const carriageVerdict = (o: {
  carriage: "echo" | "ack" | "none";
  waitMs: number;
  topic: string;
  id: string;
}): { outcome: string; reason: string } =>
  o.carriage === "echo"
    ? {
        outcome: DELIVERY.sent,
        reason: `broker acknowledged the write (PUBACK) and echoed it back on ${o.topic} — carriage observed on this module's own subscription`,
      }
    : o.carriage === "ack"
      ? {
          outcome: DELIVERY.sent,
          reason: `broker acknowledged the write (PUBACK) and a peer's receipt for ${o.id} arrived — carriage observed at the far side`,
        }
      : {
          outcome: DELIVERY.unconfirmed,
          reason:
            `PUBACK, no echo or receipt for ${o.id} in ${o.waitMs}ms on ${o.topic}; a routing-denied write is acked then routed nowhere — treat as NOT delivered (slow broker looks identical)`,
        };

/**
 * Which topic a post leaves on, decided the way the shipped seat decides it (R-3034: the module obeys the
 * per-sender contract it used to ignore). `senderTopic` arrives as a boolean so the cell needs no env and
 * no broker; the caller reads it from `senderTopicEnabled(process.env)`, the same predicate index.ts uses.
 *
 * The `why` is not decoration: it is the sentence the module prints at start so an operator can see, BEFORE
 * the first fire, which topic it is writing and what a refusal on that topic would mean.
 */
export const writeTarget = (o: { room: string; nick: string; senderTopic: boolean }): { topic: string; why: string } => {
  const flat = `chat/${o.room}`;
  if (!o.senderTopic)
    return {
      topic: flat,
      why: `the flat room topic; a broker on the generated per-sender ACL grants no write here, so a silent room means THIS topic and this identity`,
    };
  const leaf = msgTopic(o.room, o.nick);
  if (!leaf)
    return {
      topic: flat,
      why: `the flat room topic INSTEAD of the per-sender leaf, because nick "${o.nick}" has no topic-leaf-safe form — the per-sender ACL does NOT apply to these posts`,
    };
  return { topic: leaf, why: `the per-sender leaf, which is the topic a generated ACL grants to the identity that wrote it` };
};

/**
 * The row that says what the BROKER did with a publish, appended after the attempt row it belongs to.
 * The attempt row keeps its write-first place (the failure worth recording is work nobody saw); what no
 * longer exists is a fire whose only state was ever `fired`. `sent` appears on PUBACK PLUS echo and
 * nowhere else (#54); `unconfirmed` is the PUBACK-without-echo row, and the caller passes the verdict's
 * `outcome` and `reason` so the row speaks with the verdict's own voice.
 */
export const deliveryRow = (
  base: LedgerRow,
  o: { ok: boolean; nowMs: number; reason?: string; outcome?: string },
): LedgerRow => ({
  ...base,
  utc: iso(o.nowMs),
  outcome: o.outcome ?? (o.ok ? DELIVERY.sent : DELIVERY.failed),
  reason: o.outcome
    ? String(o.reason ?? "").slice(0, 200)
    : (String(o.reason ?? "").trim() || (o.ok ? "broker acknowledged the write (PUBACK)" : "no reason recorded")).slice(0, 200),
});

// ─── the fire-history table ─────────────────────────────────────────────────────────────────
export interface LedgerRow {
  utc: string;
  job: string;
  slot: string;
  outcome: string;
  reason: string;
  msgId: string;
  to: string;
  present: string;
}

export const ledgerRow = (
  e: SchedEntry,
  v: Verdict,
  o: { nowMs: number; msgId?: string; present?: boolean },
): LedgerRow => ({
  utc: iso(o.nowMs),
  job: e.id,
  slot: v.slot ?? "",
  outcome:
    v.fire ? (v.lateMs ? "late" : "fired")
      : v.hold ? (v.drop ? "dropped" : "held")
      : v.event === DISPATCH_EVENT.duplicate ? "duplicate"
      : v.event === DISPATCH_EVENT.skipped ? "skipped" : "none",
  reason: v.reason,
  msgId: o.msgId ?? "",
  to: e.to,
  present: o.present === undefined ? "" : o.present ? "yes" : "no",
});

export const ledgerLine = (r: LedgerRow): string => JSON.stringify(r);

/** The last slot this job was told about, for the next-due anchor. A torn line is skipped, not fatal. */
export const lastSlotMs = (text: string, id: string): number | null => {
  let best: number | null = null;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    let r: Partial<LedgerRow>;
    try {
      r = JSON.parse(raw) as Partial<LedgerRow>;
    } catch {
      continue;
    }
    if (r.job !== id) continue;
    // An offset is REQUIRED (root §13): a stamp with none would be read against this box's clock, which
    // is the two-different-Fridays bug, arriving through a history file. So a naive value is skipped.
    const at = (v: string | undefined): number =>
      v && /Z$|[+-][0-9]{2}:[0-9]{2}$/.test(v) ? Date.parse(v) : NaN;
    const slot = at(r.slot);
    const utc = at(r.utc);
    const use = Number.isFinite(slot) ? slot : utc;
    if (Number.isFinite(use) && (best === null || use > best)) best = use;
  }
  return best;
};

/** Outcomes that mean the slot was ANSWERED by a fire attempt. Write-first law is what makes this set
 * sufficient: the attempt row is down before the publish, so any process that fired has journalled it
 * before it could release the lock for anyone else to see. */
const FIRED_OUTCOMES = ["fired", "late"];

/**
 * The newest slot this job FIRED in the ledger's history (#55) — the cross-process memory the lock
 * itself cannot be. Unlike `lastSlotMs` it reads ONLY fire-attempt outcomes: a held/skipped/none row
 * did not consume the slot, and counting one would refuse a first fire forever. Same offset-required
 * rule (root §13): a stamp with no offset is skipped, never read against this box's clock. Torn lines
 * skip, not fatal.
 */
export const slotFiredMs = (text: string, id: string): number | null => {
  let best: number | null = null;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    let r: Partial<LedgerRow>;
    try {
      r = JSON.parse(raw) as Partial<LedgerRow>;
    } catch {
      continue;
    }
    if (r.job !== id) continue;
    if (!FIRED_OUTCOMES.includes(r.outcome ?? "")) continue;
    const at = (v: string | undefined): number =>
      v && /Z$|[+-][0-9]{2}:[0-9]{2}$/.test(v) ? Date.parse(v) : NaN;
    const slot = at(r.slot);
    const utc = at(r.utc);
    const use = Number.isFinite(slot) ? slot : utc;
    if (Number.isFinite(use) && (best === null || use > best)) best = use;
  }
  return best;
};

/**
 * The earliest slot this entry is owed, from the ledger's own history (or from `bootMs` on a first
 * run, so a fresh install does not fire a week-old slot ASAP). Returns null only when the entry can
 * never fire, which load-time already refuses.
 */
export const dueSlotFor = (e: SchedEntry, bootMs: number, ledgerText: string, horizonDays = 400): number | null => {
  const anchor = lastSlotMs(ledgerText, e.id);
  return nextFireUtc(e, anchor === null ? bootMs : anchor, horizonDays);
};
