# tabichat — Scheduled jobs

← back to the [README](../README.md)

## Scheduled jobs

**Default state:** off. The module ships as an add-on beside the extension; it ticks only while you run it, and it
reads only the file you point `TABICHAT_DISPATCH_FILE` at. See "Turning it on" below.

`src/extensions/tabichat-dispatch/` is an add-on module beside the main
extension. It reads a schedule file you write, works out what each job is due
for, and at each due moment posts a line into the room, addressed to the lane
you named. It is not loaded by pi — you run it as its own process, and it reads
the room's own addressing code from beside it.

One sentence above all the others, because it is the rule the whole module is
built around. It is quoted from the worked example, `dispatch.example.cron`:

> A fired line is a reminder addressed to a lane. It is not a dispatch: the lane
> holding the duty acts because the lead dispatched it, not because a timer
> spoke.

A timer can remind. It cannot assign work: it never interrupts a lane mid-turn,
and it takes no instruction from anything but its own schedule file.

## Setup

Four files make up the module:

| file | what it is |
|---|---|
| `dispatch.mjs` | the ticker, and the `--check` authoring gate that needs no broker |
| `dispatch.ts` | every decision: schedule parsing, the cron match, the lock, the verdict, the history row |
| `dispatch.example.cron` | a worked example schedule — copy it, do not edit it in place |
| `package.json` | its one dependency, `mqtt` |

The module keeps its own dependencies, installed beside it:

```sh
bun install --cwd src/extensions/tabichat-dispatch
```

Six settings, all environment variables, all read at start. None of them names
a machine.

| setting | what it decides | default |
|---|---|---|
| `TABICHAT_DISPATCH_STATE` | the state directory: the lock files, and the default home of the two files below. Never a temp path — a schedule that dies on a reboot cannot be trusted to fire on a Friday | `~/.pi/agent/tabichat-dispatch/<room>/` |
| `TABICHAT_DISPATCH_FILE` | the schedule file to read | `<state>/schedule.cron` |
| `TABICHAT_DISPATCH_LEDGER` | the fire-history file, one JSON row per line | `<state>/ledger.jsonl` |
| `MQTT_DISPATCH_NICK` | the nick the module speaks as. Checked at start: an identity with no topic-leaf-safe form, or one that would sanitise to a different string, is a refusal at start, never a rewrite at publish time | `dispatch` |
| `DISPATCH_TICK_S` | seconds between ticks | `60` |
| `DISPATCH_DISPLAY_TZ` | the zone `--check` prints its confirmations in. Display only — every stored time is UTC whatever this says | `UTC` |

The room name (`MQTT_ROOM`, default `tabith`) sits in the state directory's
default path. `MQTT_SENDER_TOPIC` decides whether the module's posts leave on
the flat room topic or on its own per-sender leaf; the start line names which of
the two it chose and why.

The broker address is the one thing that is not optional: it comes from the site
config's `mqttUrl` or from `MQTT_URL`, and with neither the module refuses to
start, like every other entry point. There is no shipped default address.

### The identity it takes on the room

The module speaks as a seat, and the room treats it like one: the nick is
`dispatch` by default (`MQTT_DISPATCH_NICK`), checked at start — an identity
that would sanitise to a different string is a refusal at start, never a
rewrite at publish. It holds a retained presence beat, and its last-will says
offline, so if the process dies the broker posts its offline line unasked;
before a fire it reads the room's presence records to decide whether its
addressee is there; and its posts answer to the same length cap as any other
sender. The fuller account is in [use.md](use.md), under **Scheduled jobs**.

On a broker that authenticates, the nick needs its grants like any other seat:
[`docs/broker/README.md`](broker/README.md) is the runbook — one client
certificate per nick, minted by `mint-tabichat-pki.sh`, with the nick on the
roster the generator reads, and `dispatch` is a name like any other there. The
TLS material the module reads is the main extension's own surface
(`MQTT_TLS_CAFILE`, `MQTT_TLS_CERTFILE`, `MQTT_TLS_KEYFILE` and friends —
`README.md` documents the table). Whatever launches the process carries the
nick in its own line and in its env: the identity and the grant are one
string, and a seat whose two disagree posts fine and attributes nothing.

## The schedule file

One job per line. Blank lines and lines starting with `#` are skipped. The
shape:

```
min hour dom mon dow  type  [missed]  to   <options>  text
```

- **The five cron fields** — plain crontab(5) syntax, reused on purpose: a
  star, a value, a range, a step, or comma lists of those (`0 9 * * 1` is 09:00
  every Monday). Sunday may be written `0` or `7`. A field the syntax does not
  name — an out-of-range value, a reversed range, a zero step — is a refusal,
  not a guess.
- **type** — `cron` or `intake`. A `cron` job fires on its schedule. An `intake`
  job is **parsed and held**: the file-watcher that would act on one is not in
  this release, so the entry is read, kept, and recorded with a reason that says
  so — never dropped, never fired. In the ledger its due moment writes
  `outcome: "held"` with the reason "the intake watcher is not shipped — this
  entry is read and held, not dropped", and the room gets one announcement for
  the slot: `DISPATCH_WATCHER_ABSENT — job <id>: …`. The watcher ships on a
  later owner word; until then an `intake` line is safe to write — it stays
  held.
- **missed** (optional) — `asap` or `skip`: what happens to a slot the box
  slept through, chosen per job. `asap` delivers it late and says how late;
  `skip` waits for the next fire and announces the skip. Write nothing and you
  get `skip` — a job that does not declare `asap` never arrives late on its own.
  A slot counts as missed once it is more than 90 seconds past due.
- **to** — one nick or a comma list. This is the recipient field, the only
  thing that routes a line; an `@` in the text routes nothing, by the room's own
  law (see [how it works](how-it-works.md)). The room-wide value is refused
  here: a schedule line cannot author a broadcast.
- **options** — `id=`, `tz=`, `stale=`, `overlap=`, described below. An
  unknown `key=value` in this position is a refusal, not part of the text.
- **text** — the reminder the fired job posts. Required: a fired job has to say
  something.

The options:

- **`id=`** — required. A lock-name-safe name: letters, digits, `-`, `_`. The
  lock and the fire-history rows are keyed on it, so two lines sharing one id
  are refused rather than allowed to share one lock.
- **`tz=`** — an IANA zone name for the wall time on the left
  (`America/Denver`). Absent means UTC. Box-local time is read nowhere: an
  unknown zone name is a refusal, not a fallback. A wall-authored entry keeps
  the author's zone as its rule and converts per fire, so a 09:00 job stays
  09:00 through a daylight-saving change.
- **`stale=`** — how many seconds a fire may hold its lock before another tick
  may take it over (default `3600`).
- **`overlap=`** — what becomes of a fire that could NOT take the lock, because
  the last run of that job is still going. `hold-and-log` (the answer when you
  say nothing) keeps the slot and runs it once the lock is free; `drop-and-log`
  gives the slot up. Both write the history row and announce the hold. No
  overlap value switches the lock off: while one fire of a job holds the lock,
  the job's other fire waits or gives up, and this field decides which. The
  lock is mutual exclusion, not slot de-duplication — two tickers on one
  schedule file are a different face of it, covered in the workflow below.

## The workflow

1. **Copy the example.** `dispatch.example.cron` carries a job for every column
   of the format, each with its reason in the comments. Copy it to a file you
   track in git, then point `TABICHAT_DISPATCH_FILE` at your copy.
2. **Install once:** `bun install --cwd src/extensions/tabichat-dispatch`.
3. **Run `--check` FIRST.** It is the authoring gate: it validates the file and
   prints every job's next fire in UTC, with no broker and no network — it
   works on a box with the room down. A good run against the example file:

   ```
   job dep-currency: rule "0 9 * * 1" in America/Denver, missed-fire asap, overlap hold-and-log, to cadence-bot — next fire 2026-12-07T16:00:00.000Z (UTC) | stored UTC
   job dep-scan: rule "0 6 * * 3,6" in UTC, missed-fire skip, overlap drop-and-log, to sec-bot — next fire 2026-12-09T06:00:00.000Z (UTC) | stored UTC
   job intake-morning: rule "0 8 * * *" in UTC, missed-fire asap, overlap hold-and-log, to intake-bot — next fire 2026-12-06T08:00:00.000Z (UTC) | stored UTC
   3 job(s) accepted from src/extensions/tabichat-dispatch/dispatch.example.cron
   ```

   A line it cannot accept is a refusal with its reason, and the exit code is
   2. One deliberate mistake — a line with no `id=`:

   ```
   DISPATCH_REFUSED line 1: no id= — the lock and the ledger are keyed on a job identity the author names
   ```

   The decisions behind these gates have a truth table in
   `src/tools/test_dispatch.ts`, if you want to see the refusals executed.
4. **Run the ticker:** `bun src/extensions/tabichat-dispatch/dispatch.mjs`. It
   refuses without a broker (exit 2), checks its nick, and prints its start
   line: how many jobs it read from which file, the nick it speaks as, the topic
   it writes and why, and each job's next fire. If the broker does not answer
   the module's own presence write, it refuses to start rather than tick at a
   room that cannot hear it.
5. **Stop it.** The module is a foreground process; nothing in the tree
   daemonises it or ships a service file. Stop it by stopping that process
   (`Ctrl-C` where you ran it). A lock left behind by a holder that died is
   judged, not trusted — by its own deadline (`stale=`), and on the box that
   wrote it by whether the holder is still alive — and the takeover is announced
   in the room, because a job that quietly stopped is the answer nobody wanted.
6. **Read the history.** The ledger file holds one JSON object per line, with
   the keys `utc`, `job`, `slot`, `outcome`, `reason`, `msgId`, `to`, `present`.
   The outcomes you will see: `fired` and `late` (the module took the slot and
   wrote the line; `late` says how late), `held` and `dropped` (a fire that
   lost the lock — an `intake` job's `held` row is the watcher-absent record
   described under **type** above), `skipped` (a missed slot the job said to
   skip), then `sent`
   — the broker answered the write (QoS 1, waited for) AND a carriage
   observable arrived inside the echo window: this module's own echo of the
   line, or the addressee's receipt — or `unconfirmed`: the PUBACK with no
   echo and no receipt inside the window. A routing-denied write is answered
   with a PUBACK and routed nowhere, so `unconfirmed` means treat as NOT
   delivered; a slow broker looks identical from here, so it is unconfirmed,
   never proven loss (the window is `MQTT_DISPATCH_ECHO_WAIT_MS`, default
   10000ms) — or `failed` with the cause, and `acked` when the addressee's
   receipt is seen.

   Read the ack rows for what they are. `sent` says the broker received the
   write and an observable on the far side proved it routed; a ledger read
   before #54 said `sent` from the PUBACK alone, and on some brokers a post
   the broker's own rules do not route is still answered. The outcome that
   says a lane saw the line is `acked`, and the
   module writes it only when it actually observes the addressee's receipt —
   no receipt observed, no `acked` row, and the question of delivery stays
   open rather than answered. When the addressee is away, the fire is recorded
   as not delivered and stays owed; what happens next follows the job's own
   `missed` setting.

- **The lock does not cover two tickers on one file.** The job lock is mutual
  exclusion, not slot de-duplication: two tickers pointed at one schedule file
  fire the same slot twice — the second takes the lock the instant the first
  releases it, and each process keeps its own next-due in memory, the ledger's
  own history being read for the anchor only at boot. Nothing in the product
  says otherwise.

## How this differs from mention injection

[`how-it-works.md`](how-it-works.md) describes a different mechanism that is
easy to confuse with this one: a line that addresses a lane is injected into
that lane's live session as a normal user turn. A scheduled job does no such
thing — its line goes to the room like any other post, and the recipient field
decides who receives it. The timer never enters a session and never carries an
instruction into one.