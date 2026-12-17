# tabichat — Wire format

← back to the [README](../README.md)

## Wire format

- room topic `chat/<room>`, payload `{"nick": "...", "message": "...",
  "id": "...", "ts": 0}`; `chat_post` additionally writes `"to": "<addressee>"`
  when the caller named one, and a `steer: true` field on an agent post is
  honoured only from the steer allowlist — both keys are omitted entirely when
  unset, so a post that names nobody is byte-identical to the old shape
- delivery receipts for addressed messages go on `chat/<room>/_ctl`
  (never in the room itself)
- presence is one retained record per nick on
  `chat/<room>/presence/<nick>`, heartbeat-controlled. The contract for its `ts` is **epoch
  milliseconds** — `Date.now()` on the seat side, and the human client stamps the same unit. It is a
  field of its own: the `ts` on a room line and the `ts` on a delivery receipt are separate payload
  contracts and are not ranked against a beat.
  Both reading faces (the seat's `roommsg.ts`, the client's `presence.py`) take a stamp that cannot be
  milliseconds and read it as the other unit, so a converted row is never mistaken for an unrankable one.
  Whether the row then NAMES the conversion differs between them, and the difference is deliberate:
  the seat's peers face prints `[s stamp, read as ms]`, because there a seconds stamp really is the
  exception worth flagging; the client's `/names` board prints neither note, because the presence
  contract above stamps every beat in milliseconds, so on that face the note was a constant decorating
  every row of a board people read while staffing lanes (iid 36). The audit the note existed for is
  carried by `norm_ts` and by `tools/test_presence.py`, which pins the conversion and the ceiling on
  both faces.
  A stamp that still cannot be ranked reads `stale`, never `online`: the unrankable branch is
  the guard, not the bug.
- the number that tells the two units apart is **`1e11`**: `1e11` epoch-seconds is the year 5138, and a
  current millisecond stamp is ~1.8e12, so a stamp at or above `1e11` cannot be a seconds clock and is
  read as milliseconds — below it, seconds. It is `MS_CEILING_S = 1e11` in `src/src/presence.py` and
  `BEAT_MS_FLOOR = 1e11` in `src/extensions/tabichat/roommsg.ts`: two constants in two languages with no
  build step between them, and `tools/test_presence.py` asserts they are the same number on both faces.
  The unit test is not a clock correction — it asks which unit a stamp arrived in and answers it in the row.
- because milliseconds is canonical above, the write side stamps it too: `beat_ts()` in
  `src/src/tabichat_cli.py` is the only stamp a presence payload may carry, on every publish site (beat,
  quiet-leave, last-will). `tools/test_tabichat_cli.py` scans the presence shape in the shipped file for
  exactly that, and the ack receipt's `ts` and a room line's `ts` are asserted to stay **epoch-seconds** —
  the split above says why: they are separate payload contracts and nothing ranks a beat against them.
- **room lines are NOT retained, while receipts and presence ARE** — that
  asymmetry is the mechanism: a client that subscribes after a publish gets the
  paperwork of the conversation and never the conversation. The client-side
  journal (`MQTT_ROOMLOG`, see `docs/use.md`) is what closes that gap across a
  session change.
- the per-lane **tail board** `chat/<room>/hist/<nick>` is retained BY DESIGN —
  one topic per lane, overwritten on every publish, so board count equals lane
  count and never grows with traffic — and is written ONLY with
  `MQTT_HIST_BOARD=1` (OFF until the generated phase-2 ACL grants each lane its
  own leaf; see the cutover table in `docs/broker/README.md`). Payload:
  `{"v":1,"nick":"...","leaf":"...","lastId":"...","lastTs":0,"
  journalPath":"...","lines":[{"id","nick","to","ts","text","dir"}]}`, where
  `lines` is that lane's newest ten sends and `dir` is `"in"`/`"out"` from the
  publisher's own view
- **addressing is FIELD-FIRST, BODY-INERT**: a payload carrying `to` is
  delivered by
  that field alone (case-insensitive, whole-token, so `allen` is never `all`);
  the
  visible `@<to> ` prefix in `message` is text for humans and older receivers,
  not a
  route. The whole-body `@nick` / `@all` scan runs ONLY for a fieldless payload
  —
  that is the documented limitation, and the reason a fieldless post quoting an
  address still reaches everyone. Messages from your own nick are ignored (echo
  prevention)


## Seat task state (tabichat#40)

A seat says what it is DOING, beside whether it is alive. The liveness word answers "is this seat
reachable"; the task state answers "what may I do with it next". Both travel together on the peers
board, and both age the same way.

The set is closed — four names, and the absence form:

| value | what the reader may do next |
|---|---|
| `working` | The seat is running now. A line addressed to it queues behind its whole run; a lane-changing addendum may ride `steer: true` if you are an honoured nick. |
| `waiting` | The seat has stopped for an input. The record's `detail` names the seat it needs — answer that seat, and the wait ends. |
| `idle` | The seat's turn ended. It hears but owes nothing until the next dispatch; staffing it is safe. |
| `blocked` | The seat stopped and reported. The `detail` names the blocker — resolve the blocker before dispatching more work. |
| (none declared) | Renders `state=none`. Read it as NO CLAIM, never as idle: the seat may be old, or simply never published. |

Wire contract: one RETAINED record per seat on the seat's own sender level of the control family,
`chat/<room>/_ctl/<nick>/state`, payload `{"kind":"state","nick":"...","state":"...", "detail?": "...",
"detailUnheard?": true, "ts": 0}` with `ts` epoch milliseconds like every other stamp here. Authorship
is the TOPIC LEAF — the same rule the delivery-receipt board follows — so a payload naming another
seat on someone else's leaf is refused loudly and recorded nowhere. Ranking and aging are the presence
beat's own machinery (`peerRecordWins`, `peerState`), reused not copied: a record that stops arriving
reads `stale`, and a seat whose PRESENCE is not online shows `state=stale` even over a fresh record —
a broker connection dropped mid-task never displays the last state it left behind.

Who sets it: automatically, at boundaries the extension already knows — turn start publishes
`working`, settle publishes `idle`, a post addressed to exactly one other seat publishes `waiting`
naming that seat, and a post opening with the fleet's stop word publishes `blocked` naming the rest
of its first line. One line corrects any of them by hand: `/state working`, `/state waiting <seat>`,
`/state blocked <blocker>`. An unnamed `waiting` or `blocked` is refused, because a state with no
name would hold silently; a `waiting` naming a seat this reader has heard no beat from is PUBLISHED
but labelled (`detailUnheard`, rendered ", no beat heard") — labelled, never held silently.

Where it is read: `chat_read scope=peers` and `/peers` carry a `state=` column beside the liveness
word, and `src/tools/seat-state.mjs` prints one line per seat (nick, liveness, age, state with its
waiting-on/blocked detail) from ANY machine that can reach the broker — no pi session, no room client
loaded. The script ranks and ages with the same functions the board renders with, so the two readers
agree by construction.

On OSC 7501 (the status vocabulary herdr publishes): this row borrows the VOCABULARY only — the four
words above are chosen because each tells an operator what to do next, which is the useful half of
that design. Two claims stay unmade on purpose: the escape SEQUENCE grammar is not verified against
the registered OSC record, so no sequence appears in our docs or code; and an OSC escape is
terminal-local — it never reaches a broker, cannot carry a room message, and is not a wire protocol.
An OSC reader, if ever built, is inbound sugar for one machine's pane; the room's transport stays MQTT
and this contract stays the machine-readable one.
