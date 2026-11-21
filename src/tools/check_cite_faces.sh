#!/bin/sh
# Copyright (c) 2026 Tabith LLC.
# Licensed under the Business Source License 1.1 (the "License"); you may not use this file
# except in compliance with the License. You may obtain a copy of the License at the LICENSE
# file in the repository root. SPDX-License-Identifier: BUSL-1.1
# check_cite_faces.sh — does a face-cite say what it is a cite OF?  (tabichat iid 27)
#
#   sh src/tools/check_cite_faces.sh                       # every tracked Markdown page in this clone
#   sh src/tools/check_cite_faces.sh FILE [FILE ...]       # named files (repo-relative or absolute)
#   git show HEAD | sh src/tools/check_cite_faces.sh -     # a diff, or any text on stdin
#
# Prints one line per cite:  cite | resolves? | which refs contain it | if a tag, the peeled commit.
# Exit: 0 every cite opens here (or the tree cannot be judged at all) · 1 a cite resolves NOWHERE ·
# 2 usage, or not a repository.
#
# WHY IT INFORMS AND ONLY REFUSES ON ONE THING. A pointer that opens but names the wrong line is a
# writing problem, not a build failure: the tag `0.1.0` peels to a commit whose subject is "init" on the
# published faces while a local clone can carry that same name peeling to a cut-face merge, and a commit
# can sit on many `feature/*` refs and on no release line at all. Those print and the run still passes —
# reddening a build on them would let a gate rewrite the meaning of text already history. One case is not
# a judgment: a cite a reader cannot open at all. That exits 1.
#
# WHAT IT JUDGES. A hex TOKEN of 7-40 characters that sits whole between non-alphanumeric text — a bare
# sha in prose, in a table cell, or inside a code span — plus dotted versions with or without a prefix
# (`0.1.1`, `pub-0.1.0`) and, since O1427, a TWO-part dotted name that equals a tag in this clone whole
# (`2.0`). TOKEN, not hex-run: the inside of a word is not a pointer, so `succeeded` is
# prose while `91ee4b33` is a cite. Two prefixes are recognised because writers use them for pointers and
# the boundary rule alone would hide them: `0x…` (the run is not hex, `x` sits in front of it) is read
# after the prefix, and `sha-…` / `sha256-…` need no special case because `-` is already a boundary. A
# run of pure digits is left alone (a count, a date, a timestamp), and so is a sha whose first characters
# hold no letter at all. THE NAMED LIMIT: a whole English word that happens to be all-hex is a token and
# IS judged — `defaced`, `effaced`, `acceded` are three in the system word list — so prose that wants to
# survive needs to say `defaced (a91ee4b3)`, not a check that skips candidates; see src/tools/test_cite_faces.sh.
#
# THE SECOND NAMED LIMIT, written here so an operator reads it BEFORE trusting a zero (leg 1180): a hex run with
# letters GLUED to it — `xxdeadbeefcafe1234`, `sha1deadbeefcafe` — is not a candidate, so nothing is read and the run
# exits 0. It is a maximal alphanumeric token that is not wholly hex, and the maximal-token rule IS the fix: judging
# it would mean judging a SUBSTRING of an alphanumeric word, which is precisely the shape that reddened a customer
# deploy on the sentence "the run succeeded" — `cceeded` is wholly hex and seven long. No shape test separates the
# two without a coin toss: "require a digit" silently misses letter-only shas, and that is a second narrowing wearing
# the costume of a fix. So this file keeps one blind spot it can describe instead of trading it for one it cannot.
# What still catches a fabricated pointer is the writing convention: a cite is written as a pointer — bare, backticked,
# `0x`- or `sha-`prefixed, `= <sha>` — and each of those shapes is read and refused when it opens nowhere, pinned by
# cells that RUN the refusal in a scratch clone. Symmetry, also pinned: a glued token whose run DOES resolve
# (`xx<real sha>`) is unread too, and that is a pass, not a miss. Residual risk, plainly: a seat that buries a dead sha
# inside an identifier gets silence from this gate — and a glued identifier is not a pointer a reader could open.
#
# WHAT IT CANNOT SEE FROM A CLONE, said so a zero is earned and not assumed. It reads the objects THIS
# repository holds, so a cite pushed after your last fetch reads as NOWHERE: re-fetch the published
# branches (the same `git fetch <remote> refs/heads/<branch>:refs/remotes/<remote>/<branch>` form the
# clone's own `git remote -v` names) and run this again before calling a cite fabricated. This file
# deliberately names no host: the venue-address scan in `test_broker.ts` reads tracked text, and a
# comment here would be the one thing that check exists to refuse. And it answers about names, never
# about the sentence — the rule is "name the ref you measured at"; whether the sentence is honest stays
# the reader's job.
set -eu

REPO=${CITE_REPO:-$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)}
if ! git -C "$REPO" rev-parse --git-dir >/dev/null 2>&1; then
    printf 'cite-faces: %s is not a git repository, so there is no face to read cites against.\n' "$REPO" >&2
    exit 2
fi

# ---- the refs this clone can rank a cite against -----------------------------------------------
cut=''; cutpeel=''
t=$(git -C "$REPO" tag -l '[0-9]*' | sort -V | tail -n 1)
if [ -n "$t" ]; then cut=$t; cutpeel=$(git -C "$REPO" rev-parse --verify -q "$t^{commit}" || true); fi
# A control guarantees its own inputs, and this one has a face to read: a pointer is judged by the
# objects and refs THIS repository carries, so three states of repository cannot issue a verdict at all —
# no commits (an `git archive` tree staged with `git init`, which is how src/tools/test_gate_words.sh
# builds the clone it runs the deploy loop against), no tags AND no fetched faces (the same shape: a
# tree that has never met a remote), and a shallow clone, where everything before the boundary is simply
# absent. In any of those, `NOWHERE` would be a true sentence about the instrument and a false one about
# the text, and a check that prints a confident false fact is the thing iid 27 is filed against. So the
# tool reports, names the reason, and passes; it refuses only where it can actually judge.
gitdir=$(git -C "$REPO" rev-parse --absolute-git-dir)
judge=1; reason=''
git -C "$REPO" rev-parse --verify -q HEAD >/dev/null 2>&1 || { judge=0; reason='this tree carries no commits'; }
[ "$judge" = 1 ] || true
if [ "$judge" = 1 ]; then
    ntag=$(git -C "$REPO" tag -l | wc -l)
    nrem=$(git -C "$REPO" for-each-ref --format='x' refs/remotes | wc -l)
    [ "$ntag" -gt 0 ] || [ "$nrem" -gt 0 ] || { judge=0; reason='this tree has no tags and no fetched faces'; }
fi
if [ "$judge" = 1 ] && [ -f "$gitdir/shallow" ]; then
    judge=0; reason='this is a shallow clone; history before the boundary is not here'
fi
devref=$(git -C "$REPO" for-each-ref --format='%(refname:short)' 'refs/remotes/*/dev' | head -n 1)
mainref=$(git -C "$REPO" for-each-ref --format='%(refname:short)' 'refs/remotes/*/main' | head -n 1)

short() { printf %.7s "$1"; }

classify() { # <commit> -> where the claim sits, in the row's own two words
    if [ -n "$cutpeel" ] && git -C "$REPO" merge-base --is-ancestor "$1" "$cutpeel" 2>/dev/null; then
        printf 'shipped (ancestor of tag %s)' "$cut"; return 0
    fi
    if [ -n "$devref" ] && git -C "$REPO" merge-base --is-ancestor "$1" "$devref" 2>/dev/null; then
        printf 'on dev, unreleased'; return 0
    fi
    if [ -n "$mainref" ] && git -C "$REPO" merge-base --is-ancestor "$1" "$mainref" 2>/dev/null; then
        printf 'on the main face only'; return 0
    fi
    n=$(git -C "$REPO" for-each-ref --contains "$1" --format='%(refname:short)' 2>/dev/null | wc -l)
    if [ "$n" -gt 0 ]; then printf 'on no release line (%s ref(s) carry it)' "$n"
    else printf 'on no ref at all (unreferenced object)'; fi
}

reflist() { # <object> -> up to three named refs carrying it, always with the total count
    [ "$1" = 'unpeelable' ] && { printf '-'; return 0; }
    all=$(git -C "$REPO" for-each-ref --contains "$1" --format='%(if)%(symref)%(then)%(else)%(refname:short)%(end)' 2>/dev/null | sed '/^$/d' | sort)
    n=$(printf '%s\n' "$all" | sed '/^$/d' | wc -l)
    [ "$n" -gt 0 ] || { printf 'no ref'; return 0; }
    names=$(printf '%s\n' "$all" | sed '/^$/d' | head -n 3 | paste -sd, -)
    printf '%s (%s ref(s))' "$names" "$n"
}

# ---- the text to read ---------------------------------------------------------------------------
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
if [ $# -eq 0 ]; then
    set -- $(git -C "$REPO" ls-files '*.md')
    [ $# -gt 0 ] || { printf 'cite-faces: no tracked Markdown here; nothing to check.\n'; exit 0; }
fi
if [ "$1" = '-' ] && [ $# -eq 1 ]; then
    cat > "$tmp"
else
    for f in "$@"; do
        [ -f "$f" ] || f="$REPO/$f"
        [ -f "$f" ] && cat "$f" >> "$tmp" || printf 'cite-faces: %s is not a readable file.\n' "$f" >&2
    done
fi

# Pass 1: every TOKEN that is wholly hex, 7-40 characters, and carries at least one letter a-f — a bare
# sha in prose, in a table cell, or inside a code span all read the same way. Splitting is on the
# ALPHANUMERIC boundary, not the hex boundary: `tr -c '0-9a-f'` also cut at s, u, x, g, so the tail of an
# ordinary word (`succeeded` -> `cceeded`, `deadbeat` -> `deadbea`, `prefabbed` -> `efabbed`) came out as a
# seven-character hex run, was asked of git, resolved nowhere, and refused the run with rc 1 — a red
# customer deploy caused by prose, from a check that is an SHGATES member of the deploy loop. A token then
# has to be hex whole, which is what a cite looks like. The `sed` undoes one prefix that the new boundary
# would otherwise swallow: `0x91ee4b33` is one alphanumeric token, so its run is read after the `0x`. Bare
# shas, `sha-` and `sha256-` prefixed ones, path- and paren-delimited ones all still arrive here —
# src/tools/test_cite_faces.sh runs each shape and refuses if one stops being judged. A run of pure digits is
# never judged as a pointer: that is a count, a date, or a millisecond timestamp, and the cost is a sha
# whose first seven characters happen to hold no letter at all, which is named here as the limit.
# Pass 2: dotted version names of three parts, with or without a prefix (`0.1.1`, `pub-0.1.0`,
# `0.1.2-rc1`), anywhere in the text. TWO-part numbers join on one condition only: the WHOLE TOKEN equals a
# tag this clone carries. That is the owner's scheme (O1427 sets the next number at `2.0`) meeting a rule
# that is finite rather than clever — the live `git tag -l` list is the allow-list, so `BUSL-1.1`, `3.12`
# and `mosquitto 2.1` are not release names because no such tag exists, and a token is compared whole, so
# `BUSL-1.1` stays prose even on a day someone tags `1.1`. That collision is settled by the boundary and
# not by a guess about the sentence; src/tools/test_cite_faces.sh runs both halves, including the tagged-`1.1`
# case.
hex=$(tr 'A-F' 'a-f' < "$tmp" | tr -c 'a-z0-9' '\n' | sed -e 's/^0x//' | grep -Ex '[0-9a-f]{7,40}' | grep -E '[a-f]' || true)
ver=$(grep -Eo '(pub-)?[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.]+)?' "$tmp" || true)
live=$(git -C "$REPO" tag -l || true)
two=$(tr -c 'A-Za-z0-9.-' '\n' < "$tmp" | grep -Ex '[vV]?[0-9]+\.[0-9]+' | while read -r t; do
        [ -n "$t" ] && printf '%s\n' "$live" | grep -Fxq "$t" && printf '%s\n' "$t"
    done || true)
cites=$(printf '%s\n%s\n%s\n' "$hex" "$ver" "$two" | sed '/^$/d' | sort -u)
if [ -z "$cites" ]; then
    printf 'cite-faces: 0 cites in the text read — no pointer was asked to prove anything.\n'
    exit 0
fi

bad=0; n=0
printf '%-34s | %-8s | %-40s | %s\n' 'cite' 'resolves' 'which refs contain it' 'peel / verdict'
while read -r c; do
    [ -n "$c" ] || continue
    n=$((n + 1))
    if [ -n "$(git -C "$REPO" tag -l "$c")" ]; then
        obj=$(git -C "$REPO" rev-parse "$c")
        peel=$(git -C "$REPO" rev-parse --verify -q "$c^{commit}" || echo unpeelable)
        printf '%-34s | %-8s | %-40s | tag object %s peels to %s — %s\n' \
            "$c" 'TAG' "$(reflist "$peel")" "$(short "$obj")" "$(short "$peel")" "$(classify "$peel")"
        continue
    fi
    case $c in
        *[!0-9a-f]*) printf '%-34s | %-8s | %-40s | %s\n' "$c" 'no tag' '-' \
            'a version that names no tag in this clone — informs only'; continue ;;
    esac
    ty=$(git -C "$REPO" cat-file -t "$c" 2>/dev/null || true)
    if [ -z "$ty" ]; then
        if [ "$judge" = 1 ]; then
            printf '%-34s | %-8s | %-40s | %s\n' "$c" 'NOWHERE' '-' \
                'resolves in no object or ref tip here — refetch the faces, or the cite is fabricated'
            bad=$((bad + 1))
        else
            printf '%-34s | %-8s | %-40s | %s\n' "$c" 'unjudged' '-' \
                'no face to read against here — reporting, not a verdict'
        fi
        continue
    fi
    if [ "$ty" = 'tag' ]; then
        peel=$(git -C "$REPO" rev-parse --verify -q "$c^{commit}" || echo unpeelable)
        printf '%-34s | %-8s | %-40s | this is a TAG OBJECT, not a commit — the commit it names is %s (%s)\n' \
            "$c" 'TAGOBJ' "$(reflist "$peel")" "$(short "$peel")" "$(classify "$peel")"
        continue
    fi
    full=$(git -C "$REPO" rev-parse "$c")
    printf '%-34s | %-8s | %-40s | %s\n' "$c" "$ty" "$(reflist "$full")" "$(classify "$full")"
done <<EOF
$cites
EOF

if [ "$judge" = 0 ]; then
    printf 'cite-faces: %s cite(s) read, 0 refused: %s, so there is no face to judge a pointer against.\n' "$n" "$reason"
    printf '%s\n' 'cite-faces: that is the limit of the instrument, not a finding about the text: an'
    printf '%s\n' 'cite-faces: absent object is not a fabricated one in a tree like this. Run the check in'
    printf '%s\n' 'cite-faces: a clone that carries the release line — tags or fetched faces, full depth.'
    exit 0
fi
printf 'cite-faces: %s cite(s) read, %s resolve nowhere.\n' "$n" "$bad"
[ "$bad" -eq 0 ] || exit 1
exit 0
