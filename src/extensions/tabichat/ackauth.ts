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
 * The GRAMMAR of a sender leaf is not this file's to hold: it is `nickFromAckTopic` in `roommsg.ts`,
 * the read half of the `ackTopic` writer and the member of the pair-family that the phase-2 write
 * grant is drawn to match (`msgTopic`/`nickFromMsgTopic`, `histTopic`/`nickFromHistTopic`,
 * `ackTopic`/`nickFromAckTopic`). This module keeps the receipt-side DECISION and delegates the
 * leaf question, because two copies of a grammar drift — that divergence was measured at five of
 * fifteen inputs, in both directions, and closed here on the ruling that the reader joins the
 * writer's helper rather than the reverse (widening the shared reader would make it honour shapes
 * the per-nick grant cannot describe). */
import { nickFromAckTopic } from "./roommsg.ts";

/** The sender a receipt topic names, or "" when the topic names none — `roommsg`'s answer, held. */
export const ackAuthorFromTopic = (topic: string, room: string): string => nickFromAckTopic(topic, room);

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
