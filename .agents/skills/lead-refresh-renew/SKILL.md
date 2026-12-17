---
name: lead-refresh-renew
description: The five-step lead-refresh protocol, what a coordinating seat's own handoff must contain, and the renewal mechanism facts (which doors publish the hold, the boot tag that moves, the hold's own journalling). Load before renewing or refreshing the seat that dispatches work.
---

# lead refresh, renew, and the handoff bar

The **law** — hold first, a hold is not a stop, the ledger is the handoff, the restore order — is in
`../../../AGENTS.md`, section "Lead reseating". This page is the run a seat executes, and the mechanism facts that
tell you which half the product does for you and which half is yours.

## What the product does, and what it cannot

A renewal publishes **nothing** room-wide, from any seat and any door. Fleet law `R-3007` retired the room-wide
comms-state line — no hold at refresh, no restore at wake — because the line costs every lane context and no seat
that loads the law obeys it. `laneadmin.ts:shouldHoldBeforeRenew` is still `self === leadNick`, and its one
remaining reader is the wake act's role selector: it decides which sentence a renewed seat is told, and it starts
no publish. Inbound, wordings already in the wild are still recognised as control orders
(`laneadmin.ts:controlChannelOf`), so removing the emit did not relax the parser.

What a verdict delivered during somebody else's renewal does instead: it is addressed to the lead nick, the broker
holds it, and the refreshed seat's inbox carries it. Two consequences a seat should still hold:

- **A verdict filed by nobody is a closed leg.** Address the lead nick and land the report path; the delivery gap
  is the broker's to hold, not yours to announce.
- **The handoff is the durable part.** Everything a cold seat cannot derive belongs in the file, because no
  broadcast is coming to carry a summary of it.

## The run, in order

1. **Write the handoff first** — before the ledger is re-read, before anything that spends the remaining
   context. There is no broadcast step: fleet law `R-3007` retired it, and a seat that publishes one is spending
   every lane's context on a line nobody obeys.
2. **Write the handoff.** The broadcast is not the handoff — the ledger is. Commit what a cold seat cannot derive:
   every dispatch shipped this session with its ack state (or the words "no ack"), every merge landed and every
   merge held with the reason, the in-flight table (lane → what it holds, branch → awaiting, gate → running), the
   live pins re-read in the same turn, your own tree clean. A lane that acked a dispatch and then died is invisible
   to the harness: only a written line tells the next seat it was ever dispatched.
3. **Ask the human to refresh**, in plain terminal text, and supply the prompt: the seat to write, the outstanding
   asks by name, and the instruction to read the ledger block and the report directory before dispatching anything.
4. **They refresh.** You do not restart your own seat on that path, and you never assume a lane self-starts.
5. **Three acts in order on waking:** read the ledger, then list the report directory by mtime and read the
   verdict lines; then re-ship every dispatch that has an ack and no report. No restore line goes out — the
   refreshed inbox is how a lane's held verdict reaches you. Then re-read live git, the fleet, and the remotes
   before quoting any pin or naming any branch — never a remembered sha.

The re-ship must carry recovery facts regenerated from the machine at send time: the venue's git state, whether a
report already exists at its path, the current tip, and what the lane holds. A dead lane's artifacts ADVANCE, so
stale recovery facts are not merely wrong — they can send a lane to repeat a step its own report says it finished,
or to ask the human for something he already did.

## The boot tag, and why "I already handed off" can be stale

A RESUME file is named `RESUME-<nick>-<boot>.md` and the tag changes across a renew. The handoff bar is per boot —
freshness is judged against the process's start — so after a self-renew this seat cannot clear the bar again on the
strength of the sheet it wrote under its previous name. Write a new one. The tag moving, plus a fresh handoff under
the new name, is the only observable that a renew actually happened; an `ARMED` answer or a room line is not proof.

## Every other seat, when the hold lands

A worker lane, a service seat, a human-facing relay seat: **pause comms to that lead only, and keep working.**
The full list of duties is in the `lane-renew-handoff` skill, and it is the same four: keep executing, keep landing
reports at durable paths, keep committing and pushing, queue verdicts in the report file and send one line with the
path after the restore. A hold that stops work is a self-inflicted outage. A hold that never expires is a lost
broadcast silencing the fleet, so if no restore lands in a reasonable window, resume posting and say that you did.
Traffic to and from the human is never held.
