# docs/broker — the authenticated, encrypted tabichat broker

Four files, one script, and a hard boundary.

**The boundary: everything in this directory is an ARTIFACT. No lane applies it to a broker.**
The broker host is outside the delegated host-config surface, so what is released here is
*implementation on a branch*: this directory and the client half of that branch. `mosquitto` was
never reloaded, `/etc/mosquitto` was never written, no CA was minted on the operator's box, and no
port was opened — by this change or by any file here.

| file | what it is | applied by |
|---|---|---|
| `tabichat.conf` | the broker config: mTLS on 8883, `use_subject_as_username`, no 1883 at all | the owner |
| `acl-phase1.conf` | phase 1 ACL — authentication, flat room topic. Matches the client bytes shipped on this branch | the owner |
| `acl.conf` | the READING copy: both shapes, the ordering law, and what neither closes | nobody, it is prose |
| `mint-tabichat-pki.sh` | mints the CA, the broker leaf, one client leaf **per nick**, and `acl-generated.conf` (phase 2); `add-nick`/`add-leaf` sign one more leaf against a CA that already exists | the owner, on his own box |
| `acl-supplementary.conf` | the **non-seat grants**, appended verbatim to every generated ACL — the drain `operator` and any machine identity that follows it | read by `mint-tabichat-pki.sh` |
| `../src/tools/broker-fixture.sh` | starts `tabichat.conf` in a loopback container so the refusals are OBSERVED | any lane, on its own port |

## Nicks are site values here too

Everything in this directory keys on names, and the names are yours, not ours. The nick list is a
site value at both doors:

- **`mint-tabichat-pki.sh -o <dir> [all nicks]`** mints one client certificate per nick, and the
  phase-2 ACL lines are generated from the same list — so the roster you pass decides what the
  broker will accept later. With no nicks on the command line it reads the site's roster file —
  `roster.txt` beside the script by default, or wherever `TABICHAT_ROSTER` points. The roster is
  site data: you create and keep it, and this repo ships none, because a roster names a site's own
  seats. **Passing nicks overrides that file rather than merging with it**, and the run prints which
  list it used and how many names came from it. A site that renames a seat after minting needs a
  re-issue; pick your names, then mint.
- **`acl-generated.conf` is rewritten from scratch on every run**, so a nick or a grant that lives
  only in the installed file is **deleted by the next regeneration, silently** — and the leaf expiry
  means a regeneration is scheduled, not optional. That is why the lists are files and not hand
  edits: a seat belongs in the site's roster, a non-seat identity in `acl-supplementary.conf`, and
  neither belongs in a hand edit.
- **`mint-tabichat-pki.sh -o <dir> add-nick <nick>`** signs one new leaf against the CA already in
  that directory and appends its ACL block; **`add-leaf <nick>`** signs the leaf and writes no block,
  for an identity whose grant comes from the include file. Neither creates or re-issues a CA — the
  whole-mint refusal on an existing `ca.key` is unchanged, and is the reason these two paths exist.
- **`broker-fixture.sh`** mints its test identities from `TABICHAT_FIXTURE_NICKS`. Unset, it falls
  back to the neutral pair `seat-a seat-b` and says so loudly on stderr — never a real lane's name
  taken quietly from a default. A cell that needs specific identities declares them in its own
  environment; the shipped test cells already do.

- **Whatever the roster holds, it holds completely.** A live identity that is in neither your roster nor
  its `# NOT ON THIS ROSTER` block is a defect in that file — and the named rows are where an open
  question stays open, so an identity under "rule them or retire" is marked OPEN there rather than being
  retired by silence or minted by a helpful hand.

Whatever names you choose, set them explicitly — the defaults here document the shape, they do not
recommend a roster. (The full env table is in `README.md`, section **“Site names are settings —
they MUST BE CONFIGURED”**.)

## Why a dedicated CA and not the venya core CA

A chat harness must not share trust material with the product's CA-trust roots. That is the
`#536` (pinned-CA-only) / `#541` (refuse loudly, no rewrap) / `#538` (split) boundary, ruled hard
enough that the mint script offers no option pointing at the core CA. The venya fleet's CA is not a
dev convenience.

## Why client certificates and not a shared password

With mTLS the launch sheet and `tabichat-aliases.sh` carry **paths**. A password scheme puts a
secret into the file that gets pasted around — and this project has already recorded what a launch
line that silently lies about its effective values costs. Rotation becomes a re-issue.

## What phase 1 closes, and what it does not

Closes: anonymous `CONNECT` on every listener; a stranger injecting a room line or a **steer**
(which is an interrupt delivered at a lane's tool-result boundary); forged presence; free `$SYS`
reconnaissance.

Does **not** close: an *authenticated* lane naming another nick in its payload. The clients still
send `nick` in JSON and `index.ts` still reads it, so `LANE_ADMIN_SHUTDOWN` stays off. Broker-enforced
authorship is phase 2 (`acl-generated.conf`), and phase 2 needs the client protocol change
(single-write to `chat/<room>/msg/<nick>`, `MQTT_SENDER_TOPIC=1`) to follow it or every lane goes
silent at once. The dual-**read** half is already in the extension.

## Four things the loopback broker proved that reading the config could not

The design block in `features/tabichat-mqtt-broker-auth.md` says in its own words that it is "a
shape to verify on the box, not to paste blind". Verifying it found four errors, three of which stop
the broker from starting at all:

1. **`acl_file` in the global block under `per_listener_settings true` is a load error** — `"The
   'acl_file' option requires a listener to be defined first."` Paste the block as written and
   `systemctl reload mosquitto` drops the room, including the seat that ran it. Fixed: `acl_file` and
   the per-listener anonymous flag live inside the listener — on 2.1.x that flag is
   `listener_allow_anonymous`, and `allow_anonymous` there prints a deprecation. The flag is
   posture, not the door: a credential-free connect is refused by `use_subject_as_username` (no
   client certificate, no username) whatever the flag says — arms D/E/F of the leg-1788 grade
   (`wave67-specs-20261121/flash2-report-1788-nonauthor-grade-c-pile-20261121.md`) held the refusal
   with the flag at `true` and admitted the connect only when the username line went.
2. **`tls_version tls1.3` is not a value mosquitto accepts** — `"Unsupported tls_version
   \"tls1.3\"."` The spelling is `tlsv1.3`.
3. **`tls_use_subject CN=%s` IS NOT A MOSQUITTO OPTION** — `"Unknown configuration variable
   'tls_use_subject'."` The real one is the boolean `use_subject_as_username true`, and it behaves
   differently: the username becomes the **entire subject DN**, in mosquitto's own RDN order
   (measured: `/CN=<nick>` → `CN=<nick>`, while `/CN=<nick>/O=<org>` → `O=<org>,CN=<nick>`). So a
   (the specimen names are placeholders; the ORDER they show is the measurement).
   subject must be a single `CN=<nick>` RDN for an ACL `user` line to be predictable, which is what
   the mint script produces. The design note's pre-flight answer is YES-WITH-CORRECTION, and the
   `password_file` contingency still does not apply.
4. **An indented comment inside a listener block is a load error** — `"Unknown configuration variable
   '#'."` Comments there must start at column 0.

`src/tools/test_broker_auth.ts` runs all of it and asserts both halves of every rule — including the
pair that keeps a green honest: the own-topic write must be DELIVERED for the other-nick write to
mean anything when it is dropped. The first version of that file proved the point the hard way: it
ended every client it handed back, so every publish went nowhere and **both** negative cells passed
vacuously. The paired positives are what caught it.

## Version pre-flight: three objects, three commands

Three different things get called "the mosquitto version". Naming one without saying which is how a page
misinforms somebody, so each has its own line and its own command.

**The package installed on the broker host.** Run there, as an account that has a shell there — a lane shell
on this fleet's broker host exists today, which is what an older note in this file ("no lane has a shell on
the broker host") got wrong; that sentence described the access of the 2.0.21 era:

    dpkg -s mosquitto | grep ^Version        # re-read 2026-11-20: 2.1.2-0mosquitto1~trixie1

**The binary inside the image the fixture starts.** The host's package tells you nothing about this, and on
a box whose broker only ever runs in a container there is no host `mosquitto` to ask at all:

    docker exec <container> mosquitto -h | head -1     # 2026-11-20, this image: mosquitto version 2.1.4

**The daemon that is actually running, as any client sees it.** This is the only one of the three that
answers about the process carrying your room, and it is a different object from `-h`: `mosquitto -h` prints
a version and starts nothing, while `$SYS/broker/version` is published by a live daemon:

    mosquitto_sub -h <broker> -p <port> <the tls options your posture needs> -t '$SYS/broker/version' -C 1

Two limits, stated rather than left to be discovered. The fleet's *running* daemon was not re-read at this
pen — the 2.1.2 above is the package, and a host that was upgraded without restarting its broker is exactly
the case where those two numbers differ, so read the third command before you rely on it. And inside the
fixture the `$SYS` route returns nothing to an authenticated client within 20 seconds, measured on the
artifact's own bytes with the phase-1 ACL, while the same read answers at once against the image's default
config — which is what closing "free `$SYS` reconnaissance" looks like from the inside. Use the `docker exec`
form there.

`use_subject_as_username` needs no special version, and the design note's 2.0.12 floor for
subject-to-username mapping is satisfied on every face above.

The image tag is a variable whose default floats. `src/tools/broker-fixture.sh` resolves
`IMAGE="${TABICHAT_FIXTURE_IMAGE:-eclipse-mosquitto:2}"`, and `:2` is whatever upstream's current 2.x is on
the day the image was pulled — so the earlier sentence in this file, "the fixture runs mosquitto 2.1.2", was
a dated claim about registry state and is now wrong: the resolved build is 2.1.4. Pin the digest, or
re-derive it the day you run:

    docker image inspect --format '{{json .RepoDigests}}' eclipse-mosquitto:2
    # 2026-11-20: ["eclipse-mosquitto@sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4"]

What the faces agree on, in words the daemon prints itself. Booting this artifact's own rendered config on
the 2.1.4 image logs two notices before it binds:

    The 'per_listener_settings' option is now deprecated and will be removed in version 3.0. …
    You are using the 'allow_anonymous' option with 'per_listener_settings true'. Please replace this
    with 'listener_allow_anonymous'.

The first is the deprecation this directory has carried since the 2.1.2 days, and it reads the same on both
faces now — the 2.0.21-era broker did not print it. The second is newer than anything written here: on this
image the `allow_anonymous false` that sits inside the listener draws its own replacement notice, and
`listener_allow_anonymous` is the spelling that answers it. Renaming an option in a shipped artifact is not
this documentation leg's act, so the artifact is unchanged and the notice is recorded instead — read your own
build's `mosquitto.conf(5)` before 3.0, and read section "Running the broker in a container" below for the
third boot message, the one about ACL file permissions.

## Running the broker in a container

Everything above assumes mosquitto arrived from a package manager. This section is for the other shape, which
is what most of this repository's own proof runs on: the broker in a container, on loopback, with the
artifact's bytes. Twelve points, each carrying the command that proves it; every measurement below was taken
on 2026-11-20 from a run of `src/tools/broker-fixture.sh` against the image named above.

The two commands, if all you want is the fixture:

    TABICHAT_FIXTURE_OWNER=<a name for this run> sh src/tools/broker-fixture.sh up    # prints FIXTURE_* lines
    … run your cells …
    TABICHAT_FIXTURE_OWNER=<the same name>        sh src/tools/broker-fixture.sh down  # stops AND removes

**1 — Pin the image, or the version you write down is somebody else's pull date.** A tag that floats a major
makes every number in your notes rot on its own.

    TABICHAT_FIXTURE_IMAGE=eclipse-mosquitto:2@sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4 \
      sh src/tools/broker-fixture.sh up

**2 — Having docker installed is not having permission to use it.** Membership of the `docker` group is the
privilege, and it is root-equivalent on the host: anyone who can talk to the daemon can mount any path into a
container and read whatever the daemon's user can reach. Grant it as a decision you mean to make, in the same
breath as the command, and never as a side effect of a test script.

The half a customer hits first is that a group change does not reach a process that started before it:

    id                    # uid…groups… — no docker, even though the grant has landed
    sg docker -c 'id'     # gid=111(docker) … — the same account, the membership applied for this one run

`sg docker -c '<the whole invocation>'` is the route that needs no logout, and it is what every command in
this section is wrapped in. Without it, `docker version` prints a complete Client block and then a socket
permission error at rc 1, which reads like a broken install when the install is fine.

**3 — Pre-pull, or nothing starts and the reason is easy to misread.** The fixture gates twice, in this order:
`command -v docker`, then `docker image inspect "$IMAGE"`, exiting 127 at either. Check the second yourself:

    docker image inspect eclipse-mosquitto:2 >/dev/null || docker pull eclipse-mosquitto:2

On an air-gapped host the pull is not available and must not be assumed: carry the image in and load it —
`docker save` on a connected machine, `docker load` on the one that is not, the same shape as any other
offline package route. Note the cheap wrong answer: with docker installed but the image absent **and** the
group missing from your login, the run stops at the image gate and says `image eclipse-mosquitto:2 absent`.
That is true of a daemon you cannot actually reach, so rc 127 names the second problem while the first is the
one to fix. Point 2 answers it.

**4 — Teardown is stop AND remove, not one or the other.** A container that is stopped and not removed keeps
its name, and a name that is kept is what makes the next run fail before it starts:

    docker ps -a --filter name=^/tabichat-fixture- --format '{{.Names}} {{.Status}}'

Measured on this daemon: a run left an `Exited (1)` record in `docker ps -a`, and reusing the name returned
"Conflict. The container name "/…" is already in use by container "…". You have to remove (or rename) that
container to be able to reuse that name." — an error that names a container the operator can no longer see,
because `docker ps` does not list it. `--rm` is not the answer on its own either: measured in the same
session, a `--rm` container that was stopped cleanly was removed by the daemon, so `--rm` covers the case it
is written for and nothing else — a container started without it, or one whose daemon was restarted under it,
still holds the name. The fixture therefore calls `docker stop` and then `docker rm -f`, because it cannot
know how its predecessor was started.

**5 — Before any destructive docker act, check what the container IS, not what it is called.** A name match is
not identity. The shipped script refuses twice: it will not clear a predecessor container whose name does not
start with its own prefix, and it will not stop one whose name fits but whose image is not the fixture image,
printing `REFUSING to stop '<name>' — image '<other>' is not the fixture image '<image>'; record left in
place` and leaving the other run alone. Copy that discipline into any script you write:

    docker inspect -f '{{.Config.Image}}' <name>        # ask the daemon, then decide

Never `docker rm -f` a container because its name looks like yours, and never kill a fixture you found rather
than started. The shipped script keeps one state file for each value of `TABICHAT_FIXTURE_OWNER`, and that is
what stops two runs from tearing down each other's brokers.

**6 — The loopback binding is a safety property, not a convenience.** The shipped `docker run` line publishes
`-p 127.0.0.1:$PORT:8883` and nothing else, and the artifact config carries mTLS on 8883 with **no 1883
listener at all**. Keep the address part of the mapping when you port this. The instrument is one command, and
it shows both halves of the difference:

    docker port <container>
    # the shipped shape:            8883/tcp -> 127.0.0.1:46141     (and `ss -ltn` agrees: 127.0.0.1:46141)
    # the same command, the mapping written without 127.0.0.1:
    #                               1883/tcp -> 0.0.0.0:18884
    #                               1883/tcp -> [::]:18884

That second form is an MQTT listener on every address of the host, on both protocol families. It is the one
mistake in this list that a customer can make while believing they have done nothing different, because the
container starts either way.

**7 — A config error inside a container is an exited container, not an error on your terminal.** Start it
detached and the shell says nothing; the answer is in the daemon's log for that container:

    docker run -d --name <name> -v <dir>:/fixture:ro <image> mosquitto -c /fixture/config/bad.conf
    docker ps -a --filter name=^/<name> --format '{{.Status}}'      # Exited (1) …
    docker logs <name>                                              # 1795205759: Error: Unsupported tls_version "tls1.3".

Two of the load errors in `tabichat.conf`'s header are of this class and both still fire on the 2.1.4 image:
`tls_version tls1.3` (the spelling is `tlsv1.3`) and an indented comment inside a `listener` block (`Unknown
configuration variable '#'` — every comment in that file sits at column 0 for this reason).

**8 — Identity comes from the certificate subject, in mosquitto's own RDN order.** With
`use_subject_as_username true` the username becomes the **entire** subject DN, not the CN. Measured: a
`/CN=<nick>` subject arrives as `CN=<nick>`, while `/CN=<nick>/O=<org>` arrives as `O=<org>,CN=<nick>` — the
second RDN moves to the front. So an ACL `user` line is only predictable when the subject is a single
`CN=<nick>` RDN, which is what `mint-tabichat-pki.sh` produces; a leaf minted by anything else — including a
container-side minter that adds an `O=` — silently matches no ACL rule, and "matches no rule" here means
refused writes, not a broken connection.

**9 — Mounting your own config changes paths, and only paths.** The fixture substitutes three things into the
artifact and touches nothing else: the server cert, key and CA paths to their `/fixture/...` container views,
`acl_file` to the container's copy, and the room name. That is the whole list, and it is why a green fixture is
evidence about the artifact rather than about a hand-copied config. The failure mode of getting this wrong is
quoted in the script's own header: a HOST path left in the container's config gives `Unable to open acl_file`
for a file that exists on the host and is world-readable, because inside the container it is neither. If you
mount a config of your own, re-run the enumerate-and-diff step above before you reload, and remember that what
this repository proves is the shipped artifact.

**10 — The PKI in a container run is throwaway: two days, minted per run, never the fleet CA.** See
`docs/tls-operations.md`, section 8, for the mint and re-mint commands and the clock-skew case (a laptop that
sleeps across a boundary reports a certificate that is not yet valid or has expired, and the answer is to
re-mint, not to widen the life).

**11 — The ACL phase and the client's write shape move in the same step, or seats go quiet without an error.**
`MQTT_SENDER_TOPIC=1` pairs with the phase-2 ACL (`acl-generated.conf`); the flat write pairs with phase 1
(`acl-phase1.conf`). Set one without the other and a QoS 0 publish that the ACL does not grant is dropped with
no denial in the log, so seats look connected, publish into a void, and report `unconfirmed`. The order and the
mixed-fleet table are in "The order that does not strand a lane" and the cutover table below it.

**12 — Read the boot log of the image you actually run; it says things the older build did not.** Beyond the
two deprecation notices above, this boot line is new and it is about a file mode:

    Warning: File /fixture/config/acl.conf has world readable permissions. Future versions will refuse to
    load this file. To fix this, use `chmod 0700 /fixture/config/acl.conf`.

The fixture used to draw this line: its tree had to be open enough for the daemon's dropped user to traverse
it, and the bit that let one read the other was the world bit, which is precisely what a later build says it
will refuse to load. Since leg 1761 the fixture's ACL file is `0600` with a per-uid ACL entry for the account
the daemon drops to (`setfacl -m u:<uid>:r`, the uid read from the image), so the line above no longer appears
in a fixture boot log. Two notices on the same file do remain — `owner is not mosquitto` and `group is not
mosquitto` — and they are about ownership, so a lane account cannot retire them and a host does not need to.
Nothing here is broken today; the forward-compatible move on your own host is the shape that carries no notice
at all: own the ACL file as root, give the broker's account the group, `chmod 0640`, and re-check this line
when you change images. A customer running a broker of their own, where nothing has to be opened for a
throwaway container, should simply not land an ACL file world-readable in the first place.

## Before an ACL file moves — enumerate, print, diff (a requirement, not advice)

A regenerated ACL carries the identities its inputs name and nothing else. The in-service file on a
running host can carry identities no tracked input names — a hand edit, or a nick that joined between
mints — and a copy-over **mutes those identities with no error and no log line**, because a client that
is no longer in the file has no way to tell you it is missing. So this is the precondition for every
install of a generated ACL, in order, and a non-empty diff is a STOP rather than a warning:

1. **Find the in-service file, by name, from the broker's own config** — never from a remembered path:
   `grep -rn acl_file <conf-dir>/ <conf-dir>/conf.d/`. On this fleet's broker host that reads
   `/etc/mosquitto/acl-generated.conf`, and `/etc/mosquitto/acl.conf` **does not exist** — an install
   aimed at a name the daemon never reads is a no-op that reports success.
2. **Enumerate the identities in service:** `grep '^user CN=' <the in-service file>`.
3. **Enumerate what the tracked inputs produce**, by running the generator into a scratch directory
   (a throwaway CA, its own dir, destroyed after): `grep '^user CN=' <scratch>/acl-generated.conf`.
4. **Print BOTH lists, diff them, and read the diff before any file moves.** Same set on both sides is
   the only result that lets the install proceed. A name present in service and absent from the
   generated list goes into the site's roster (a seat) or `acl-supplementary.conf` (a non-seat grant) and the
   generation is re-run — it does not go in by hand in the installed copy, which is the habit this
   section exists to end. A name present in the generated list and absent in service is a new identity,
   which is expected and is read as such.

Counting is the quick form of the same check and it is not a substitute for the diff: identities
per file (`grep -c '^user CN='`) and rule lines per file (`grep -cE '^(topic|pattern) '`). Two different
counts is the whole signal — what a name is, and whether it should be there, is what the diff reads.

Why step 1 comes first: the minter's own next-steps block prints `/etc/mosquitto/acl.conf` (and
`docs/broker/acl.conf` is the tracked specimen for that name, titled for it at its line 1). That is a
**site default, not a fact about a running host** — a host may point `acl_file` at another name, and on
this fleet's broker host it does. Nothing here changes the shipped default; the rule is that the
config answers the question, in the words of the file it loads.

## The order that does not strand a lane

1. the owner mints the PKI (`mint-tabichat-pki.sh -o <dir>`, or with his own nick list on the command
   line, which overrides `roster.txt`) and applies
   `tabichat.conf` + `acl-phase1.conf` **on a second port**, lanes still on 1883;
2. this branch's client bytes are deployed and every lane is restarted in one window with
   `MQTT_URL=mqtts://…:8883` and the three TLS paths exported — paths only, so nothing secret
   transits the room;
3. the owner deletes 1883. There is no localhost-only interim: that was asked and refused
   ("no. do not make 1883 localhost-only. permanently. we will fix phase 1 and then delete 1883
   permantly");
4. later, as its own change: apply `acl-generated.conf` (phase 2) *and then* turn on
   `MQTT_SENDER_TOPIC=1` lane by lane — **after the enumerate-and-diff above has been run on the
   in-service file and read.** Never the other way round, and never both in one step.

## Cutover table — which leg moves in which pass, and what a mixed fleet does meanwhile

Every row is a WRITE-GRANT change, so every row has the same failure mode if its two halves are
reordered: a QoS 0 publish the broker refuses without saying so (§"ACL order can go silently wrong" in
`docs/tls-operations.md`). Read side stays compatible in every row, because clients subscribe `#`.

| change | pass 1 (client, then restart every seat) | pass 2 (generated ACL, then broker reload) | mixed-fleet behaviour during the window | if you invert it |
|---|---|---|---|---|
| room single-write (phase 2, step 4 above) | `MQTT_SENDER_TOPIC=1` per lane | `topic readwrite chat/<room>/msg/<nick>` only | old lane writes flat, new lane writes `msg/<nick>`; both READ via `msg/+` | flat writers go silently quiet |
| **receipts + lane-admin answers under the sender** (tabichat#10 shape (ii)) | `roommsg.ts` + `laneadmin.ts` + `index.ts` + `lane_admin.mjs` → `_ctl/<nick>/<id>` and `_ctl/<nick>/admin/<id>`, each lane clears its own aged leaves | `mint-tabichat-pki.sh` emits `topic write chat/<room>/_ctl/<nick>/#`, no `_ctl/#` write for anyone | **harmless both ways on READ** (`_ctl/#` crosses levels); a not-yet-restarted lane still writes flat and is refused under pass 2 — its receipts stop arriving, its watchdog says so loudly | a non-migrated lane's receipts vanish silently; a migrated lane under the OLD wide ACL is fine, which makes pass 1 the safe half to sit on |
| **tail board `hist/<nick>`** (client half) | client ships DARK: publish and `hist/+` subscribe exist behind `MQTT_HIST_BOARD=1`, default OFF; no lane turns it on yet | `mint-tabichat-pki.sh` ALREADY emits `topic readwrite chat/<room>/hist/<nick>` + `pattern read chat/<room>/hist/+` — apply the generated ACL and reload the broker, THEN flip the flag lane by lane | the flag-off default makes the window EMPTY by construction: zero writes to any `hist/` topic, and readers that merge boards treat them as history, never news | flag on before the ACL: a QoS 0 publish the broker refuses with no error and no log line — the board simply never appears, and only the operator's own `chat_read` shows the silence |

The proof cells for both rows are `src/tools/test_ack_watch_broker.ts` (a real broker, both grants, own
leaf delivered and foreign leaf refused). The cost of row 2 is stated where it belongs: N lanes acking
one message now hold N retained topics instead of overwriting one, so the clear path is part of the shape
and not an extra — bounded per lane by `MQTT_ACK_RETAIN_MS` (default 3,600,000 ms = one hour; `0` empties
the board at the next sweep) with a 256-entry backstop that reports when it trims. Both knobs are
operator-visible and both are the client's, not the broker's: nothing in `docs/broker/` reads them.

That window now reaches the half NO seat could reach. A sweep clears only what its own process pinned —
the per-nick grant is exactly what stops a lane clearing a peer's leaf — so a lane that crashed or was
retired left its `_ctl/<nick>/<id>` boards standing indefinitely, and no knob could shorten what nobody
could write to. Receipts and lane-admin answers are therefore published on a v5 session carrying the
Message-Expiry-Interval derived from the SAME `MQTT_ACK_RETAIN_MS` window (`roommsg.ts:expiryIntervalSeconds`),
one knob driving both ends, and the broker retires the leaf with nobody online.

**The property rides on a publish, so this is a forward bound and not a cleanup.** Records your broker is
holding right now carry no expiry interval at all, and they will not retire themselves: they stay until the
lane that pinned them comes back and sweeps its own leaves, or somebody drains them once by hand. That drain
is an operator act on the operator's own host — enumerating stale `_ctl/<reader>/<id>` topics and clearing
them with empty retained publishes — and this change ships no command for it, because a command that clears
another lane's leaf needs a write grant wider than any seat holds, and a per-nick grant quietly widened into
a global write is not the trade. Expect the standing set to stay put until it is drained: the broker will
not shorten it on its own, however long you leave it.

Measured on the loopback fixture (`src/tools/test_retention.ts`, the artifact's own bytes): a retained leaf
that carries the property is gone after the interval and one that carries nothing survives the same wait,
with **no broker option set at all**, and an expired leaf does not come back out of `mosquitto.db` across a
restart. So the client half is complete on its own, and the broker line below is the operator's choice to
add, not a requirement of this change — proposed here, applied by you, never by a lane:

    retain_expiry_interval <value>   # read the unit in your own mosquitto.conf(5); this leg could not

The unit is deliberately not stated: the documentation host was unreachable from this box and no local
`mosquitto.conf(5)` exists to read it from, and a guessed unit in a line that runs on a broker is worse
than a blank. The option PARSES at the fixture's build (a misspelling of it is refused at startup) and
setting it changed nothing observable in these cells, which is the honest limit of what was measured.
Re-derive the version gap yourself before relying on any of it: the fixture runs the image this script
defaults to, the fleet's broker was re-read `mosquitto 2.1.2` (command above), and
`TABICHAT_FIXTURE_IMAGE=<that build> sh src/tools/broker-fixture.sh up` is the command that closes it.

Step 3 and step 2 are the same act as far as the fleet is concerned, which is why they are numbered
apart: every lane today connects `mqtt://…:1883`, so an anonymous port is what is holding the room
together while it is the defect.
