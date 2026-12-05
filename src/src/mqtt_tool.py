#!/usr/bin/env python3
# Copyright (c) 2026 Tabith LLC.
# Licensed under the Business Source License 1.1 (the "License"); you may not use this file
# except in compliance with the License. You may obtain a copy of the License at the LICENSE
# file in the repository root. SPDX-License-Identifier: BUSL-1.1
"""Manual send to the chat topic — a mosquitto_pub-equivalent. One-shot, no daemon.

Usage:
    mqtt_tool.py --nick=owner <message...>     # explicit nick (recommended)
    mqtt_tool.py <message...>                 # nick from env chat_nick/irc_nick, else "owner"
Env: MQTT_URL (or MQTT_HOST + MQTT_PORT) — REQUIRED, there is no shipped broker address; the
     site config key "mqttUrl" answers first. See broker.py beside this file for the order and the
     refusal. MQTT_TOPIC (default chat/tabith).

WHAT IT SAYS ABOUT DELIVERY, and why it is not a bare "Sent". A publish this broker throws away is
not an error: the call succeeds, `wait_for_publish` returns, the exit code is 0 and nothing appears
anywhere. So this tool subscribes the room the way the CLI does — the flat topic AND the
`chat/<room>/msg/+` leaves, on one client, BEFORE it publishes — and reports the line as SENT only
when the broker hands it back. THE WRITE IS ON THE SENDER'S OWN LEAF `chat/<room>/msg/<nick>` (the
leaf model every seat cold-boots with); the READ stays dual, flat and leaves, so the tool still
hears the room it writes into. When it does not come back inside WITNESS_S the tool says so in
words an operator can act on, because that silence is the only signal the protocol gives.

POINT A FIXTURE RUN AT ITS OWN CONFIG. The site file answers BEFORE MQTT_URL — that order is
broker.py's, not this file's — so a loopback run that leaves TABICHAT_CONFIG alone aims this tool
at whatever broker the site names, and the fixture's own CA then fails verification against it.
Set TABICHAT_CONFIG to a path that does not exist and the environment answers instead.
"""

import json
import os
import re
import sys
import time

import paho.mqtt.client as mqtt

from broker import BrokerError, resolve_broker_url
from tlsenv import TransportBlocked, TransportRefusal, apply_to_client, transport_kwargs

# Transport comes from the RESOLVED broker location (site file `mqttUrl` → MQTT_URL →
# MQTT_HOST/MQTT_PORT → REFUSE) — never from a second read of MQTT_URL and never from a shipped
# default. A refusal is fatal at start: this tool publishes into
# the room, so a plaintext fall back would be a secret leak that reports success (the print below
# says "Sent as"), and a default would be a guess about a venue this repo does not know.
PLAN = None
try:
    BROKER_URL, BROKER_SOURCE = resolve_broker_url()
    PLAN = transport_kwargs(BROKER_URL)
except (BrokerError, TransportRefusal, TransportBlocked) as e:
    print(f"mqtt_tool: refusing to send — {e}", file=sys.stderr)
    raise SystemExit(1)

for _w in PLAN["warnings"]:
    print(f"mqtt_tool: {_w}", file=sys.stderr)
TOPIC = os.environ.get("MQTT_TOPIC", "chat/tabith")


def clean(nick):
    return re.sub(r"[^a-zA-Z0-9_\-]", "", nick)[:20] or "owner"


# How long our own line is given to come back — the CLI's number for the same question
# (tabichat_cli.py: WITNESS_S). One value, one meaning, in both tools.
WITNESS_S = 5.0


def msg_wild(topic):
    """`chat/<room>/msg/+` — the leaf family this room's writers use, derived from the topic we write.

    The CLI derives it from a room NAME it was given; this tool has only the topic string, so the
    room is its second path segment. A topic that is not `chat/<room>` has no leaf family to read
    and yields "", which the caller then simply does not subscribe.
    """
    parts = [p for p in (topic or "").split("/") if p]
    return f"chat/{parts[1]}/msg/+" if len(parts) >= 2 and parts[0] == "chat" else ""


def main():
    nick = None
    msg = []
    a = sys.argv[1:]
    while a:
        x = a.pop(0)
        if x.startswith("--nick="):
            nick = x.split("=", 1)[1]
        elif x == "send":
            continue
        elif x in ("-h", "--help"):
            print(__doc__.strip())
            return 0
        else:
            msg.append(x)

    if nick is None:
        nick = os.environ.get("chat_nick") or os.environ.get("irc_nick") or os.environ.get("USER") or "owner"
    nick = clean(nick)
    message = " ".join(msg).strip()
    if not message:
        print("Usage: mqtt_tool.py [--nick=<nick>] <message...>", file=sys.stderr)
        return 1

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"{nick}-tool")
    seen = []      # topics our own line came back on — the only proof this protocol gives
    subs = []      # (filter, SUBACK code) pairs, so the subscribe set is a fact and not a claim
    filters = [TOPIC] + ([msg_wild(TOPIC)] if msg_wild(TOPIC) else [])
    # WRITE FLIP: the write leaves on the sender's OWN leaf, derived from the same msg_wild() the
    # read uses, so writer and reader can never disagree about the room. A topic with no leaf family
    # (not `chat/<room>`) keeps its flat write: there is no leaf to write. The READ stays dual either
    # way — dual-read, single-write.
    WRITE_TOPIC = msg_wild(TOPIC).replace("/+", "/%s" % nick) or TOPIC

    def on_message(_client, _userdata, msg):
        try:
            payload = json.loads(msg.payload.decode("utf-8"))
        except Exception:
            return
        # Our own line, matched on the two fields this tool writes.
        # shortcut: witness keys nick+text, no id on the wire, upgrade when the payload carries an id
        if payload.get("nick") == nick and payload.get("message") == message:
            seen.append(msg.topic)

    def on_subscribe(_client, _userdata, _mid, reason_codes, _properties=None):
        codes = list(reason_codes) if reason_codes is not None else []
        for f, rc in zip(filters, codes):
            subs.append((f, getattr(rc, "value", rc)))

    client.on_message = on_message
    client.on_subscribe = on_subscribe
    try:
        # ONE-SHOT PUBLISHER, so "must be set" is a hard stop: no address configured -> the reason
        # goes to stderr and the exit code is 1. It never guesses a host and never says "Sent".
        # The TLS plan is applied BEFORE connect, and a plan that cannot be applied raises rather
        # than connecting bare — the socket is never given a chance to downgrade.
        apply_to_client(client, PLAN)
        client.connect(PLAN["host"], PLAN["port"], keepalive=15)
        # DUAL READ, the CLI's established shape: the flat room topic AND the per-sender leaves,
        # subscribed on the SAME client BEFORE the publish. A reader that hears only the flat topic
        # goes deaf the moment a writer moves to the leaves, and this tool's entire answer to "did
        # that reach the room" is the line coming back to it.
        # ONE subscribe call for the whole set, so the broker answers with ONE SUBACK whose codes
        # line up with `filters` one for one. Separate calls answer separately and the pairing below
        # would then attribute every code to the first filter — measured on the fixture: two lines,
        # both naming chat/<room>, and the leaf filter never named at all.
        client.subscribe([(f, 0) for f in filters])
        client.loop_start()
        info = client.publish(WRITE_TOPIC, json.dumps({"nick": nick, "message": message}))
        info.wait_for_publish(timeout=5)
        deadline = time.time() + WITNESS_S
        while not seen and time.time() < deadline:
            time.sleep(0.05)
        client.loop_stop()
        base = (
            f"Sent as {nick} to {WRITE_TOPIC} (broker {PLAN['host']}:{PLAN['port']}, from {BROKER_SOURCE}, "
            f"transport={'TLS' if PLAN['tls'] else 'plaintext'})."
        )
        # The subscribe set is printed, not asserted: a reader that cannot see what was subscribed
        # cannot tell a dual read from a deaf one.
        for f, code in subs:
            print(f"mqtt_tool: subscribed {f} (SUBACK {code})", file=sys.stderr)
        if seen:
            print(base + f" Write confirmed: your own line came back on {seen[0]}.", flush=True)
            return 0
        print(base, flush=True)
        print(
            f"mqtt_tool: READ-ONLY — your line went out on {WRITE_TOPIC} and never came back on {TOPIC}"
            + (f" or {msg_wild(TOPIC)}" if msg_wild(TOPIC) else "")
            + f" within {WITNESS_S:g}s, and a refused write is silent by protocol (rc 0, no error). "
            + f"What to check: an ACL entry for this nick on this broker — `user CN={nick}` granting "
            + f"`topic readwrite {WRITE_TOPIC}`.",
            file=sys.stderr,
        )
        return 0
    except BrokerError as e:
        print(f"{e}", file=sys.stderr)
        return 1
    except Exception as e:
        print(f"Send failed: {e}", file=sys.stderr)
        return 1
    finally:
        try:
            client.disconnect()
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())
