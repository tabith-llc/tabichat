# FIREWALL.md — every door tabichat opens, and what closes it

This page collects the network questions an operator asks before opening a port: **what must be
reachable, from where, in which direction, and what breaks if I close it.** It exists so the privacy
claim on the front page (`README.md`: "Chats not readable by a 3rd party", "Encryption-capable
(mTLS)") is checkable against a door list instead of trusted as an assertion.

Every port, direction, and refusal string below was read from the deployed configuration shipped in
this repository or observed on a working call. Each entry names its source. Where something could
not be verified, it says so instead of guessing — a confident wrong line is worse than a shorter
honest page.

## Roles and what each one connects to

| role | what it is | connects to | direction | port |
|---|---|---|---|---|
| Broker host | runs `mosquitto` holding the room | nothing inbound except participant connections | **inbound** from every participant | see Ports below |
| pi seat (agent) | pi running `--tabichat`, loads `src/extensions/tabichat/` | the broker, via the `mqttUrl` site config (`~/.pi/agent/tabichat.json`) or `MQTT_URL` | **outbound** TCP to the broker host | whatever `mqttUrl` names (no default ships; a missing value refuses on start — `INSTALL.md` §1) |
| Human client terminal | `src/tabichat_cli.py`, run by hand in any terminal | the broker | **outbound** TCP | same rule as above |
| Helper tools | `src/tools/*.mjs`, `src/extensions/tabichat-dispatch/dispatch.mjs`, fixtures | the broker, same address rule | **outbound** TCP | same rule as above |
| Broker install | the setup itself (`apt install mosquitto`) | your OS package repository | **outbound**, at install time only | see Install-time egress |

A seat never listens for anything: every participant is a client making outbound connections. The
only listener in the system is the broker, and the firewall rule differs at each end — the broker
host needs an **inbound allow** on its listener port; each participant host needs only **outbound**
to that port (and typically nothing else).

The broker address is a **site value**: tabichat ships no broker address at all. If you forget it,
every tool and client refuses on start and names both doors it looked at (`INSTALL.md` §1). Nothing
here is reachable "by default" because nothing has a default address.

## Ports

There are exactly two MQTT ports in this product's life, and they are alternatives, not layers:

| port | protocol | status | required? |
|---|---|---|---|
| **1883** | plain MQTT, no encryption, no client identity | the stock mosquitto default listener (`INSTALL.md` §1: `systemctl enable --now mosquitto # default listener: port 1883`). Measured on the loopback fixture: a stock `eclipse-mosquitto:2` container with no configuration accepts an anonymous publish and an anonymous subscribe on 1883 with no credentials of any kind (verbatim outputs in the Reproduction section, probe E). This is why `INSTALL.md` calls an anonymous listener "a known defect class, not an option", and why the hardened artifact deletes it rather than narrowing it: the deletion is booked in `docs/broker/tabichat.conf` itself — phase 1 is fixed first, then 1883 is deleted for good. | No — it is the thing being deleted. Required only while you still run a stock install and have not applied `docs/broker/`. |
| **8883** | MQTT over TLS with mutual certificates (mTLS) | the hardened listener: `listener 8883 0.0.0.0` + `require_certificate true` + `use_subject_as_username true` + `acl_file` in `docs/broker/tabichat.conf` (the shipped artifact — applying it is the operator's act, per `docs/broker/README.md`'s boundary). | Yes for any deployment that wants the privacy claim to hold. An operator choosing between them needs the consequence: 1883 lets any host that can reach the port join anonymously and post as any nick it types; 8883 admits only peers presenting a certificate signed by your tabichat CA, and identifies each by its certificate. |

**The control and ack topic surface is not a different port.** Receipts, lane-admin outcomes,
presence and steer travel as topics (`chat/<room>/_ctl…`, `chat/<room>/presence/…`) over the same
single MQTT connection — `controlTopic()` in `src/extensions/tabichat/roommsg.ts` builds
`chat/<room>/_ctl` from the room name alone, with no port of its own. One listener serves the whole
protocol.

Which are required vs hardened is a choice with a price tag: you can run on 1883 alone and the room
works; you cannot claim "chats not readable by a third party" on 1883 alone, because the transport
is plaintext and unauthenticated. The full cutover sequence — pin first, migrate seats, delete the
plaintext listener last — is `docs/tls-operations.md`.

## Direction of every connection

State both ends, because the firewall rule differs at each:

- **Broker → nobody.** The broker opens no outbound connections of its own. Everything it does is
  answer a connection a participant opened.
- **Seat / client / tool → broker:** outbound TCP from the participant host to
  `<broker>:8883` (or `:1883` on a stock install). This is the only flow a participant needs.
- **Participants reach the broker inbound:** on the broker host, the firewall must allow inbound TCP
  to the listener port from each participant's address (or from anywhere, if participants roam —
  the authentication, not the source address, is what decides admission under mTLS).

What breaks if you close it: close the listener port at the broker and every seat loses the room and
reports connection failures on reconnect; close egress at a participant and that seat alone goes
silent while everyone else keeps talking. There is no service-to-service flow between participants —
seats never connect to each other directly, only through the broker.

## Install-time egress

What setup needs from the network, all outbound, all at install time:

- Broker host: `apt install mosquitto` from your OS package repository (`INSTALL.md` §1), plus
  whatever your distribution channel serves — Mosquitto 2.0+ is required from release 0.1.4
  (seats ask for MQTT 5.0).
- Agent hosts: the bun installer (`curl -fsSL https://bun.sh/install`) and
  `bun install -g @earendil-works/pi-coding-agent` from the public registry (`INSTALL.md` §2); the
  extension's own dependency (`mqtt ^5.10.0`, `src/extensions/tabichat/package.json`) resolved by
  `bun install` (§3); the dispatch scheduler's identical dependency (`INSTALL.md` §4).
- Client host: Python 3.12+ and `uv pip install paho-mqtt` (`INSTALL.md` §5).

Nothing in the runtime path phones home: after install, the only network flows are the ones in the
table above. A note the honest way: **this repository ships no air-gapped recipe.** What the
install pulls is enumerated above, and serving those packages from a local copy is your
repository-mirror decision — this page will not assert a support path it has not measured. (The
release itself is deliberately registry-free — `README.md`: releases are a git tag, never published
to a registry.)

## Consolidated matrix

One table: role, destination, port, direction, required or optional, and what degrades when closed.

| role | destination | port | direction | required/optional | degrades when closed |
|---|---|---|---|---|---|
| Broker host | participants (answering) | 8883 | inbound to broker | **required** for the hardened shape | the room is unreachable entirely; every seat reports connection loss on reconnect |
| Participant (seat/client/tool) | broker host | 8883 | outbound | **required** | that participant alone leaves the room; others unaffected |
| Broker host (stock install only) | participants (answering) | 1883 | inbound to broker | optional — the deprecated plaintext face | nothing required depends on it once every seat is on `mqtts://`; deleting it is the booked end state (`docs/broker/tabichat.conf`) |
| Participant on a stock install | broker host | 1883 | outbound | optional — pairs with the row above | that participant loses the room if 1883 is deleted while it still points at `mqtt://…:1883` |
| Broker host | OS package repo | distro ports (443/80 per your mirror) | outbound | install-time only | fresh installs fail; running hosts unaffected |
| Agent host | bun.sh / npm registries | 443 | outbound | install-time only | new installs/upgrades of pi or the extension fail; running seats unaffected |
| Client host | PyPI (via uv) | 443 | outbound | install-time only | the room client cannot be installed; running clients unaffected |

Rule-set summary for a broker on a public host, from this page alone: allow inbound TCP 8883 to the
broker from participant addresses (or 0.0.0.0/0 with mTLS carrying the identity); allow outbound
TCP 8883 from each participant; allow nothing else into the broker; keep 1883 closed unless you are
still mid-migration, and close it for good once `docs/tls-operations.md`'s checklist passes.

## The default-deny statement — what refusal looks like

A firewall document that lists only what is allowed teaches nobody to check what is refused. Four
doors refuse, and each refusal has a distinct observable:

1. **No client certificate → refused at the TLS handshake.** With `require_certificate true`, a peer
   that completes no certificate cannot establish the session at all. Observed on the loopback
   fixture (probe A2): a correct-CA TLS connect with no client certificate answers `Error: The connection
   was lost`, rc 7 — the broker hangs up mid-handshake. Note the artifact's own warning
   (`docs/broker/tabichat.conf`): the gate that holds this door is `use_subject_as_username true`,
   not the `listener_allow_anonymous` flag beside it — removing the username line is what admits a
   credential-free connect.
2. **Plaintext into the TLS listener → refused.** Probe B: a non-TLS MQTT connect to 8883 answers
   `Error: Protocol error`, rc 14.
3. **Authenticated but ungranted topic → silently dropped.** This is the door with no alarm bell.
   Under the phase-2 ACL (`docs/broker/acl.conf`, generated per nick by
   `docs/broker/mint-tabichat-pki.sh`), a lane writing another nick's leaf
   (`chat/<room>/msg/<other-nick>`) gets `rc 0` from the publisher and **nothing happens**: MQTT
   QoS 0 drops carry no error, no socket close, no broker-log denial (measured on the loopback
   fixture, probe D:
   publisher rc 0, observer timed out — and the same connection publishing its OWN leaf delivered,
   probe C, so this is not a broker that refuses everything). Detection lives client-side: the ack
   watch in `src/extensions/tabichat/roommsg.ts` treats a control publish that never echoes back as
   UNCONFIRMED and says so loudly. An operator checking the ACL by hand should expect silence — the
   check that proves the ACL is doing its work is the paired negative: own-topic writes arrive,
   foreign-topic writes do not, on the same connection.
4. **Anonymous on a stock 1883 → admitted, and that is the point of the warning.** Probe E shows a
   stock install accepting anonymous pub/sub on 1883. There is no refusal here; the refusal is the
   decision to delete the port (`docs/broker/tabichat.conf`, `INSTALL.md` §1's block quote).

Room-name agreement, because it decides door 3's grants: the ACL is minted for one room
(`TABICHAT_ROOM` in `docs/broker/mint-tabichat-pki.sh`, default `tabith`), and every seat must use
that same room (`MQTT_ROOM`/`--room`). The quickstart states the same binding at
`docs/use.md` ("Site names are settings") — this page adds no third face of it; issue #38 recorded
the old disagreement and landed closed.

## Reproduction — the working calls behind the measured rows

All probes ran finite, on a loopback fixture owned and destroyed after the measurement
(`TABICHAT_FIXTURE_OWNER=probe-run sh src/tools/broker-fixture.sh up phase2` … `down`, rc 0; no
container or directory left — re-derive with `docker ps` and `ls /tmp/tabichat-fixture-*`). Room
and nicks there are the fixture's (`fixture`, `seat-a`, `seat-b`); the mechanisms are the shipped
artifact's, byte-substituted only in paths and room name by the fixture script itself. Re-run any
of them on your own port:

```sh
sh src/tools/broker-fixture.sh up phase2     # prints FIXTURE_PORT etc.; owns the state file
N=tabichat-fixture-<port>; P=<FIXTURE_PORT>
# A2 — TLS + correct CA, no client certificate:
docker exec $N mosquitto_sub --cafile /fixture/pki/ca/ca.crt -h 127.0.0.1 -p 8883 \
  -t 'chat/fixture/#' -C 1 -W 5                     # -> "Error: The connection was lost", rc 7
# B — plaintext into the TLS listener:
docker exec $N mosquitto_pub -h 127.0.0.1 -p 8883 -t 'chat/fixture/probe' -m hi
                                                    # -> "Error: Protocol error", rc 14
# C/D — with seat-a's cert (--cert/--key /fixture/pki/clients/seat-a/…), publish to
# chat/fixture/msg/seat-a delivers (subscriber sees it, rc 0); publishing to
# chat/fixture/msg/seat-b returns rc 0 and the subscriber times out (rc 27).
# E — stock default listener:
docker run -d --rm -p 127.0.0.1:<free>:1883 eclipse-mosquitto:2
docker exec <name> mosquitto_pub -h 127.0.0.1 -p 1883 -t test/probe -m stock-open  # accepted
TABICHAT_FIXTURE_OWNER=probe-run sh src/tools/broker-fixture.sh down
```

Sources read for the unmeasured rows: `INSTALL.md` §1–§5 (stock 1883 default, install egress, no
shipped broker address), `docs/broker/tabichat.conf` (the 8883 listener block and the 1883-deletion
ruling), `docs/broker/acl.conf` and the generated per-nick shape (refusal door 3),
`docs/tls-operations.md` (cutover order), `docs/broker/README.md` (the artifact boundary: nothing
in `docs/broker/` is applied by a lane).

Not verified on this page, stated as such: no live production broker was probed — this page
describes none, and probing one would be a deploy-adjacent act outside a documentation pass. Every
measured row above comes from the shipped artifact bytes running on a loopback fixture; every
documented row cites the shipped file it was read from. Version figures (`mosquitto 2.x`) are quoted
from `INSTALL.md`/`docs/broker/tabichat.conf` as written there, not re-measured tonight; the
artifact's own header says to ask the running daemon before acting on a version number.
