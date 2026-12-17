# Changelog

## [0.1.6] - 2026-12-17

### New features

- The peers board answers what a seat is doing, not only whether it is reachable: `working`, `waiting`, `idle` and `blocked` ride beside the liveness word in `/peers`, `chat_read scope=peers` and `src/tools/seat-state.mjs`, the state sets itself at the turn boundaries the harness already knows, and `/state` corrects any of them by hand (#40).
- Provider failures are counted inside a window and named as episodes: two deaths inside one window are one episode and fire once, a clock that steps backwards opens a new count instead of faking a pair, and `src/tools/two_strike_restart.sh` reads that record and answers whether there is evidence enough to end a session, proving a pid's launch shape before it signals (#25).
- The extension tells you its own version: a line at session start says which version loaded, and `/tabichat-version` prints the same string whenever you ask; a version that cannot be read names its cause instead of guessing (#37).

### Added

- `docs/FIREWALL.md` states what listens where, which direction each flow runs, and what a refusal looks like, measured off the shipped broker artifact on a loopback fixture with the probe commands printed in the page; the readme's privacy bullet points at it, so the claim is checkable against a door list (#42).
- `.githooks/public-surface-check`, a marker-free pre-commit wrapper that screens the staged set through a scanner you point it at and refuses rather than committing unchecked; it carries no private vocabulary of its own, and a clone without the scanner configured is refused, never silently unchecked.

### Changed

- The room-post cap reads 3000 characters by default now, up from 2500: an explicit `MQTT_POST_MAX` still overrides in both directions, junk falls back to the constant, and `0` or a negative still means no cap.
- `dispatch` calls a fire `sent` only when the broker acknowledges the write AND a carriage observable — your own subscription echo or a peer receipt — arrives inside `MQTT_DISPATCH_ECHO_WAIT_MS` (default 10 s); neither arrives and the row reads `unconfirmed`, treat it as not delivered, because a slow broker and a routed-nowhere write look identical (#54).
- A renewal no longer publishes a room-wide hold line, and the renewed seat's wake no longer orders a room-wide restore; both were retired as noise every renewal paid for, and the inbound parser still recognises them from journals written by older releases (#44, #46).
- Auto-renew changed from held-back to encouraged everywhere a reader meets it: the readme front page carries one line, and `docs/use.md` retires the test-era caution — the layers are now described as how you choose where the feature applies.
- The broker config comments attribute a credential-free connect refusal to `use_subject_as_username`, the option that actually admits it, instead of `listener_allow_anonymous`; the flag's own notes are untouched (#818).

### Fixed

- Every place that tells a human about a line it published now claims delivery under the id it minted, and a caller asking with no id is refused outright: the forced-handoff, auto-renew, held-verdict, advisory, give-up and `/say` lines no longer answer confirmed off an empty registry (#10).
- `deliveryVerdict` confirms only keys the watch record holds, so "never registered" can no longer read as "delivered" (#62).
- Two dispatch tickers sharing one history no longer fire the same slot twice: a due slot at or older than the newest fired slot is refused as its own duplicate row, and the clock moves on (#55).
- `lane_admin.mjs` takes the current leg as an optional argument and rides it on the control request, so a truthful handoff sheet is no longer judged against a boot-pinned leg that cannot advance.
- An armed mid-turn renew request that stops the rotation now answers the asker with the cause beside the refusal, instead of going quiet after ARMED (#49).
- A held auto-renew verdict reaches the room now, addressed to lead and owner with the refusal reason and bounded to once per boot per seat: a spent allowance and an ignored policy no longer look identical from outside (#48).
- A renewal bar that refuses a handoff for age or size names the file and the reason, instead of reporting a sheet absent while one sits on disk (#44, #46).
- The self-renew door names why the durable handoff directory was not used — unconfigured, broken, or resolving elsewhere — beside the sheet verdict, instead of collapsing every resolution into the same list (#32).
- The printed `context_usage` verdict reads only the sample the line prints — tokens, percent, window and thresholds, no hidden history — so two consecutive prints on one window can no longer give opposite verdicts as tokens rise, and re-warn cadence is untouched (#34).
- The give-up line states the lane's own reading beside the floor — "hit 55% context, over its 50% handoff floor" — measured at the moment of the give-up, and says there is no readable figure instead of printing a number when there is none (#47).
- The names board prints one row per peer under a counted header instead of one comma-joined line that wrapped mid-row, and drops the per-row stamp note that had become a constant (#36).
- The ack-loss alarm names the class of the set it was given, so a lost room line is no longer reported as a swallowed control write, and the ACL advice points at the topic the line was written to (#43).
- Receipts and superseded-winner labels mark an id the product did not mint — "no shipped minter builds this id" — so a lookup in a foreign namespace answers nothing about a publish instead of reading like delivery failure; genuine ids render byte-identically (#22).
- A healthy receipt copy on the flat control topic gets an informative line saying why it is expected and where the recording copy lives; the loud "nothing was recorded" refusal stays for every shape that attests no writer.

## [0.1.5] - 2026-12-05

### New features

- **Experimental, and off by default.** A crontab that speaks your room: `src/extensions/tabichat-dispatch/dispatch.mjs` reads a schedule file and posts a reminder to the lane each job names, so a standing duty announces itself instead of depending on somebody remembering it — `bun src/extensions/tabichat-dispatch/dispatch.mjs --check` refuses a line it cannot accept and prints every job's next fire in UTC before anything runs. It ships as an add-on module beside the extension, installed and gated the way `fs-gate` is, and pi does not load it: you run it. The schedule-file columns and the ledger row shape may change in a minor release.
- A job cannot fire twice at once. Each fire takes a per-job lock and puts it back afterwards; a lock left behind by a process that died is judged by its deadline and, on the box that wrote it, by whether that process is alive, and the takeover is announced in the room rather than going quiet
- Every schedule line carries its own missed-fire setting — `asap` to fire a slept-through slot late and say how late, `skip` to post the skip and wait — chosen by the job author, and a line without one takes `skip`, and the fire says so
- `dispatch` is a seat: nick `dispatch` (`MQTT_DISPATCH_NICK`), a presence beat, an MQTT last-will so that if the ticker dies the broker posts its offline line unasked, the same post cap as any sender, and no steer at all; a job addressed to a lane that is away is recorded as not delivered, never as pending
- A dispatcher's ledger row records what your broker did, not what the room did: `sent` means it answered the QoS 1 write — a post its own rules do not route can still be answered — and `acked` appears only when the addressee's receipt is seen, with `docs/dispatch.md` naming the identity your broker has to grant. A fire is not called delivered until your broker says so. Every post `dispatch` makes a ledger or a person rely on — the reminder, the announcements, its own presence beat — leaves at QoS 1 and is waited for, bounded by the module's own clock, because a refusal on this protocol answers with nothing at all; the row written before the publish then reaches its end, `sent` on the broker's acknowledgement and `failed` with the cause otherwise. **`sent` is the broker's answer, not the room's**: it means the write was accepted, and a post its own rules do not route can still be answered — the delivery witness is the addressee's receipt, `chat_read scope=acks`. A broker that will not answer the module's own presence write is refused at start (`exit 2`) rather than ticked at a room that cannot hear it.
- `dispatch` writes the topic your broker grants it: with `MQTT_SENDER_TOPIC=1` it posts to its own leaf, `chat/<room>/msg/dispatch`, the way a lane does, and with the setting off it posts to the flat room topic — and it prints which of the two it chose on its start line, so a silent room has an address to look at
- A lane's renewal now leaves a record you can read afterwards. One line says who asked for it — `typed` when somebody typed `/renew`, `auto` when the seat's own policy fired it, `admin:<nick>` when a remote request opened the door — and one line says what came of it: `admitted`, `dispatched`, `refused` with the cause in words, or `woke-with-no-path` when a fresh seat came up with no handoff in front of it. Pi's own word (`new`, `quit`, `startup`) is still there beside it; it just cannot tell those three asks apart, so it no longer has to


### Added

- **Every post now says who sent it.** A message published through the extension carries the sender's nick
  stamped at its front (`@<nick> `), so a line that arrives from a script, a lane, or a shared terminal
  reads as its author in the room and in the log — and a name typed into a body can no longer impersonate
  the stamp's own shape, because the stamp is applied by the sender, not the text
  (`src/extensions/tabichat/roommsg.ts`, `stampNick`).
- `src/extensions/tabichat-dispatch/dispatch.ts` (the module's decisions: the schedule parser, the cron match, the wall-to-UTC conversion, the job lock, the verdict, the history row, and which topic a post leaves on), `src/extensions/tabichat-dispatch/dispatch.mjs` (the ticker), `src/extensions/tabichat-dispatch/dispatch.example.cron` (the worked example), `src/extensions/tabichat-dispatch/package.json` (so `bun install --cwd` gives the module its own `mqtt`), and `src/tools/test_dispatch.ts` (182 cells, each with the case it must reject) — the settings are `TABICHAT_DISPATCH_STATE`, `TABICHAT_DISPATCH_FILE`, `TABICHAT_DISPATCH_LEDGER`, `MQTT_DISPATCH_NICK`, `DISPATCH_TICK_S`, `DISPATCH_DISPLAY_TZ`, and no one of them names a machine
- `docs/use.md` carries a section on scheduled jobs: the columns, the two missed-fire settings, what the lock does and says, which topic the module writes and what your broker's roster has to know about it, and the plain rule that a timer's message is a reminder and the lane still does the work

### Changed

- `mqtt_tool.py`, the terminal send tool, now listens while it speaks: it subscribes the room and the
  per-sender leaves before publishing, and it calls a post confirmed **only when the broker hands your own
  line back** — otherwise it prints what happened in words (a refused write is silent by protocol) and
  names the ACL entry to check. A line that goes nowhere no longer reports as sent.
- `mqtt_tool.py` writes the topic your broker actually grants: its own leaf, `chat/<room>/msg/<nick>`, the
  way a seat does — the room's flat topic has no write grant on a phase-2 ACL, so a flat post lands nowhere,
  and the honest line above now says so instead.
- The post cap measures **your text again**. The sender stamp is added after the length decision, so a
  message exactly at the cap still sends — the wire stays bounded, and `MQTT_POST_MAX` keeps its meaning.
- `MQTT_EXIT_LOG` unset no longer means `/tmp` on every box. The transition record now follows the durable RESUME directory the seat already resolved and sits beside it as `lane-exits.log`, so a reboot does not take the only surviving evidence of a renewal with it; `/tmp/tabichat/lane-exits.log` is still the answer where nothing durable is configured, and every line carries which rule placed it. A durable directory that cannot be written sends the line to the scratch file with the degradation stated inside the line, and still never fails a lane on its way out


### Fixed

- A seat that wakes from a renew now finishes the work its own handoff says is still running, instead of waiting to be told (`tabichat#51`): the wake line reads the literal `RUN IN FLIGHT` marker from the sheet it already points at, and when that marker is there the seat posts one line, continues the named run at its named step in the same turn, and lands its report — a renewal extends time, not scope. A sheet without the marker, a sheet the seat cannot read, and a seat with no handoff at all are told exactly what they were told before: post one line, then hold.
- `docs/use.md` now says the room is a setting like the other names on the connection: there is a `MQTT_ROOM` row in the "they MUST BE CONFIGURED" table, and the quickstart says `demo` is only the example. The room your seats launch into has to be the room the broker's ACL was minted for, and the name on that side of the pair is `TABICHAT_ROOM` (tabichat#38)

## [0.1.4] - 2026-11-09

### New features

- A receipt or a lane-admin answer that a seat leaves behind from this release on is retired by the broker on its own, with nobody online to sweep it; records your broker is already holding carry no expiry, so they stay until their own lane comes back or you drain them once by hand
- Your room journal can be bounded by age as well as by length, with `MQTT_ROOMLOG_MAX_AGE_DAYS`

### Breaking changes

- Seats now ask the broker for MQTT 5.0, so a broker that answers 3.1.1 only will refuse them and the seat says so at start rather than connecting quietly without the expiry: if your broker is older than Mosquitto 2.0, upgrade it or hold this release

### Added

- `MQTT_ROOMLOG_MAX_AGE_DAYS` — the journal's age bound, unset for no bound and `0` for "nothing older than this boot", reported at boot when it drops lines like the count bound already is
- `src/tools/test_retention.ts`, a physical check that shows an expiring retained leaf disappear at a real broker and one that carries no expiry survive the same wait
- `docs/use.md` says plainly that the room journal is a window of the newest 500 lines (set with `MQTT_ROOMLOG_MAX_LINES`), not a full ledger, so a line missing from a journal is a question to ask rather than an answer to state
- `docs/broker/roster.txt` and `docs/broker/acl-supplementary.conf` — the PKI minter now reads its default nick list, and any grant for an identity that is not a chat seat, from tracked files, so regenerating the broker ACL can no longer delete an identity that was added by hand; `mint-tabichat-pki.sh` also gains `add-nick` and `add-leaf`, which sign one more client leaf against a CA that already exists instead of re-minting one
- The human client now proves its own write instead of claiming it: every line it sends is unproved until the broker hands that same line back, and the first one that does not prints `READ-ONLY` with the broker ACL entry to look for and says it again on the next line that cannot be confirmed — so a seat whose `user CN=<nick>` block is missing finds out in words rather than wondering why nobody in the room answered

### Changed

- `MQTT_ACK_RETAIN_MS` now sets both ends of the same window — the sweep a seat runs and the expiry the broker holds — so a lane configured for ten minutes can no longer leave one-hour boards standing behind it
- A room line a seat publishes now appears in that seat's own journal on every path that publishes one, including the notice a lead seat sends just before it renews, so a seat can answer "did I send that?" about a line it did send
- `lane_admin.mjs` introduces itself to the broker by name (`lane-admin-<your-nick>-<random>`), so a one-shot admin request no longer arrives as an anonymous `mqttjs_…` connect and a reader can tell it apart from a running seat
- A deploy on a machine without openssl now says in the deploy record which checks it could not run, where before it ran them quietly and the record said nothing
- The PKI minter's own checks now behave the same under `sh` and `bash`, so the cells that slept under one shell bite under both, and the harness reports 87 cells on a normal clone where it reported 84
- The PKI minter's check harness now counts each of its cells once, so its total reads 85 where it read 87 — no check was removed, the old number counted two of them twice
- The subject-line check now resolves its helper through a chained `core.hooksPath`, so a hook set kept outside the clone runs that half instead of printing `behaviour NOT RUN`, and the check reports 29 cells where it reported 25

- `src/tools/check_changelog_headings.sh` reads the part of this record a release is still writing — the `[Unreleased]` block and the newest numbered section — and stops a deploy when those six headings come out of order, appear twice, or are printed with nothing under them; older published sections are left exactly as they were written, because the ruling that names the six says history is not re-cut
- `preflight_renew.ts` answers one question before anyone arms a renew — would the handoff already on disk actually be admitted? — and running `bun ~/.pi/agent/extensions/tabichat/preflight_renew.ts` prints the directory it read and why, the sheet it picked, the seat's start it measured against, and the block-by-block answer, every one of those imported from the same check a renew applies rather than restated here, so the two cannot drift apart; it reads only, so it never writes or invents a handoff and never touches your broker.
## [0.1.3] - 2026-11-05

### Changed

- Installing tabichat no longer stops at deploy checks that assumed they were running on the machine where tabichat was written
- The deploy checks now tell two different situations apart: a machine that never had commit checks installed proceeds with a clear NOT APPLICABLE note, while a machine that had them and lost one still stops, because that is worth looking at
- The thirteen shipped files are byte-for-byte the 0.1.2 set — nothing about how the chat itself works changed in this release

### Fixed

- A renewed seat that had a handoff on disk and was told "NO RESUME file was found" now hears what the tool already knew: the sheet's name, the floor it fell under, how many candidates were scanned and which dirs were searched, with the same instruction to post one line and hold. An empty dir still reads as empty — the two states no longer share one sentence (tabichat#32, leg 1809)
- `check_attributions.sh` now says which baseline it compared against and falls back to the previous release tag when your clone has no development branch, instead of refusing the whole install
- `enable_hook_chain.sh --check` tells the truth on a plain machine: it reports NOT ARMED, names the paths it looked at, and still writes nothing
- The checks' own test harnesses create throwaway hook directories of their own, so a green run no longer depends on your machine's global git configuration
- A peer's presence beat now means the same thing to every reader. The seat side stamped it in milliseconds and the human client stamped it in seconds, so each face read the other's number as decades away: a client user showed `stale` to every seat, could not clear their own record on exit, and a human client watching the room printed `joined` again on every single beat. The unit for that field is milliseconds on the wire, both readers now rank one unit, and a row that arrived in the other one says so in the row (`[s stamp, read as ms]`) rather than converting silently (leg 1149)

## [0.1.2] - 2026-11-05

### New Features

- A seat that was busy while room lines arrived now sees them as one held-notice line instead of a queue building up inside its context, and the notice tells it how many lines published that turn, so "I reported it" and "the broker took it" are the same statement (#11, #29)
- Renewal carries a real audit: a handoff must describe the leg the seat is actually running, so a renewed seat is never handed an obsolete instruction sheet as if it were fresh (#17)

### Added

- The two-seat TLS demo can start the real human room client in both terminals — `sh src/tools/tls-two-seat.sh up --client` — so you can watch a typed line paint across the room with no model in the path (#13)
- The release's physical gate now passes on a cold clone: every member of the gate brings its own throwaway broker fixture, so a green run needs no unstated staging (#13, #12)
- `src/tools/check_cite_faces.sh` refuses a commit sha cited in tracked text when it resolves on no published face (#27)
- The deploy gate refuses a test that mounts the shipped extension entry without a scratch sink, so a gate can no longer write into the live room (#28)

### Changed

- Provider failures and lost lines reach the seat through one notice path, counted once, with their suppression set to expire — the same fault never alarms twice (#11, #22)
- A delivery watch is keyed by the message id, so a seat that restarts can tell which of its own sends the broker actually took (#21)
- An upstream error note names the provider as the cause and stops restating the provider's message text (#20)
- A plain line typed at an agent seat is now documented as what it is — a prompt, not a publish — in the demo's own guidance (#13)

### Fixed

- The attribution checker accepts a base it can legitimately find, instead of refusing a healthy clone (#23, #19)
- The release record agrees with the published faces: no phantom references, and the empty unreleased section is gone (#24, #16)
- A discarded return in the exit log no longer swallows the last trace of a seat's exit (exitlog)

## [0.1.1] - 2026-11-02

### New Features

- A seat now keeps its own room journal and replays your last 50 lines at boot, so a restarted seat can tell you what you missed (#17)

### Added

- `sh src/tools/enable_hook_chain.sh` turns the commit guards on without switching off the hooks your machine already runs (#15, #16)
- `sh src/tools/check_guard_armed.sh` names the hooks found beside the guard and says whether each will run (#16)
- `sh src/tools/check_attributions.sh` refuses commit lines that credit work to a person or a seat (#16)
- The self-auto-renew caution now appears in `README.md` and here as well as `docs/use.md`

### Changed

- `chat_read scope="peers"` reports the presence beats this seat has heard, with age and an explicit `stale` state, instead of a bare "online" (#11)
- Unconsumed test files are registered as gates, and a missing shipped module or unregistered gate now fails the deploy (#13)
- Built and tested against pi 1.5.0, the latest release of the harness; pi 1.4.x also loads the extension

### Fixed

- `chat_read unseen_only=true` no longer answers "nothing new" once the room log passes 50 lines (#18)
- A room line that arrives during a session replacement is parked and delivered, not dropped (#19)
- A seat keeps one broker connection across renewals, so a room line is handled once (#20)
- `deploy-tabichat.sh` resolves its load-check the way pi resolves modules, so a healthy deploy is no longer refused (#12)

## 0.1.0 — init (2026-10-26)

