// Copyright (c) 2026 Tabith LLC.
// Licensed under the Business Source License 1.1 (the "License"); you may not use this file
// except in compliance with the License. You may obtain a copy of the License at the LICENSE
// file in the repository root. SPDX-License-Identifier: BUSL-1.1
/**
 * Who a receipt's TOPIC says wrote it. The read half of `ackTopic` (`roommsg.ts`), which pins one
 * receipt per `<sender>/<message-id>` under the control topic so a narrow per-nick WRITE grant
 * covers exactly what a lane owns. Authorship is that leaf — what the broker's ACL let the
 * authenticated certificate write — and never the JSON the sender typed, the same rule the room
 * board (`nickFromMsgTopic`) and the tail board (`nickFromHistTopic`) already ship.
 *
 * "" is the whole answer for every other shape, and it means THIS COPY ATTESTS NOTHING — it is
 * never read as "the payload may speak for itself":
 *  - the flat control topic `chat/<room>/_ctl`, where the in-flight copy of every receipt also
 *    goes out, is writable by any authenticated lane, so it names no writer;
 *  - the retired one-level board `chat/<room>/_ctl/<message-id>` names an id, not a sender;
 *  - a lane-admin outcome `chat/<room>/_ctl/<nick>/admin/<id>` is three levels, so its middle
 *    segment is not a sender leaf either (and `isAck` would not have taken it for an ack anyway).
 *
 * # shortcut: leg 1762's line lands the same predicate in `roommsg.ts` as `nickFromAckTopic`; when
 *   that merge lands, delete this file and point the one call site at that export. This module
 *   compares the leaf against `sanitizeAckId` (the form `ackTopic` actually writes) while that
 *   branch compares it against `topicLeaf`, so the two answer differently for a nick whose sanitised
 *   form contains an underscore — measured in `tools/test_ack_author_leaf.ts`, and filed for review.
 */
import { controlTopic, sanitizeAckId } from "./roommsg.ts";

/** The sender a receipt topic names, or "" when the topic names none. */
export const ackAuthorFromTopic = (topic: string, room: string): string => {
  const pre = `${controlTopic(room)}/`;
  if (!topic.startsWith(pre)) return "";
  const parts = topic.slice(pre.length).split("/");
  const who = parts.length === 2 ? parts[0] : "";
  return who && who === sanitizeAckId(who) ? who : "";
};

/**
 * The authorship decision for one inbound receipt, shaped like the room board's `authorVerdict` so the
 * three reader pairs are read the same way: the TOPIC speaks, a payload that agrees is recorded as
 * itself, a payload that disagrees is refused LOUD rather than re-labelled, and a payload that says
 * nothing still gets the author the topic attests — with the gap said out loud.
 */
// `why` on every arm, not only the refusing ones: reading a property that exists on one union arm
// inside a narrowed branch is TS2339 under this tsconfig — the standing class the typecheck gate
// already carries 33 of — and a new fix must not add a fingerprint to that list to get green.
export type AckAuthorVerdict = { ok: boolean; by: string; mismatch: boolean; why: string };

export const ackAuthorVerdict = (
  topic: string,
  room: string,
  payloadBy: string,
): AckAuthorVerdict => {
  const leaf = ackAuthorFromTopic(topic, room);
  const typed = (payloadBy ?? "").trim();
  // Not a sender topic: the flat control topic, the retired one-level board, an admin outcome. Phase 1
  // can say nothing about who wrote it, and a receipt nobody wrote is not evidence anybody read.
  if (!leaf)
    return {
      ok: false,
      by: "",
      mismatch: true,
      why: `topic "${topic}" names no sender leaf, so this copy attests no writer (payload named "${typed}")`,
    };
  if (!typed)
    return { ok: true, by: leaf, mismatch: true, why: `no by in the payload; author taken from the topic ${topic}` };
  if (typed === leaf) return { ok: true, by: leaf, mismatch: false, why: "" };
  return {
    ok: false,
    by: leaf,
    mismatch: true,
    why: `topic ${topic} asserts "${leaf}" but the payload names "${typed}"`,
  };
};
