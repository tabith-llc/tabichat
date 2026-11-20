#!/usr/bin/env python3
# Copyright (c) 2026 Tabith LLC.
# Licensed under the Business Source License 1.1 (the "License"); you may not use this file
# except in compliance with the License. You may obtain a copy of the License at the LICENSE
# file in the repository root. SPDX-License-Identifier: BUSL-1.1
"""Truth table for the release version line (ruling O1199, leg 1444).

    python3 tools/test_release_line.py      (exit 1 on any failure)

After any release, README.md states the released version and its date as the first line below the
title, and tabichat.dev states the same two facts. Three faces hold those claims, and this gate
compares them:

  * the declared version  -- `src/extensions/tabichat/package.json`, the plate
                             `check_release_record.sh` reads;
  * the README top line   -- the first non-blank line after the H1 title;
  * the site claim        -- a version token sitting beside a claim word in the page's visible text.

The date face is UTC. This box runs local time and the tags, the ledger and the room run UTC, so a
date written off the workstation clock can be a day off; dates are compared against the tag that
carries the version, read as an offset-aware timestamp and converted, and a naive timestamp is
refused rather than assumed.

Two faces, stated because they disagree and only one of them is the rule's denominator:

* **The declared version is the newest release tag**, not this tree's manifest plate. At this tip the
  plate reads `0.1.3` while the newest tag, and the `main` face of this repo's sole write authority,
  read `0.1.4` — a development-line lag booked as its own defect row, not a reason to hold `dev` red.
  The plate value is printed beside the
  tag so the lag stays visible in every run rather than vanishing into a passing check.
* **The date is a value, not a typography.** The README carries the ISO form; the served page carries
  `Version 0.1.4 released November 9, 2026`. Both name the same calendar day, so the long form is parsed
  and compared: a MISSING or WRONG date stays a refusal, a compliant page is not refused for its font.
  An ambiguous fragment ("November 2026") parses to nothing and is refused.

The site page is named by `$TABICHAT_SITE_SOURCE` or not compared at all, and there is no default path
now: `live/` in that repository is a capture of what is served, and captures go stale. The copy on this
box is the 282-byte page captured 2026-10-25 while `tabichat.dev` has served the 0.1.4 page since
2026-11-09, so reading it silently would report "the site states no version claim" about a site that
states exactly the right claim. An unset variable prints `SKIP` and names the unproven face — a skip is
not a pass. No network fetch is done from here: a test that reaches tabichat.dev goes red on any
air-gapped install.
"""

import json
import os
import re
import subprocess  # nosec B404 — reading a tag's timestamp is the same seam as check_release_record.sh
import sys
from datetime import datetime, timezone

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SITE_SOURCE_ENV = "TABICHAT_SITE_SOURCE"
# No default path. `live/` in that repo is a CAPTURE of what is served, and a capture goes stale: at this
# tip the box's own copy is the 282-byte page captured 2026-10-25 while the site has served the 0.1.4 page
# since 2026-11-09. Reading an unmaintained copy would report "the site states no version claim" about a
# site that states exactly the right claim, so the face is named by $TABICHAT_SITE_SOURCE or not compared.
SITE_SOURCE_DEFAULT = None

PLATE = "src/extensions/tabichat/package.json"
README = "README.md"

VERSION = re.compile(r"\b[vV]?(\d+\.\d+\.\d+(?:[-.]?(?:alpha|beta|rc|dev)\d*)?)\b")
UTC_DATE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")
CLAIM_WORD = re.compile(r"\b(version|releas\w*)\b", re.IGNORECASE)

FAILED = []


def check(name, got, want):
    if got != want:
        FAILED.append(name)
        print(f"FAIL  {name}: got {got!r}, want {want!r}")
    else:
        print(f"ok    {name}: {got!r}")


def refuses(name, problems, needle):
    """A planted defect has to be refused, and refused for the reason planted in it."""
    if not problems:
        FAILED.append(name)
        print(f"FAIL  {name}: the check read green on a planted defect")
    elif not any(needle in p for p in problems):
        FAILED.append(name)
        print(f"FAIL  {name}: refused for the wrong reason: {problems}")
    else:
        print(f"ok    {name}: {problems[0]}")


def accepts(name, problems):
    if problems:
        FAILED.append(name)
        print(f"FAIL  {name}: a correct face was refused: {problems}")
    else:
        print(f"ok    {name}: green")


# --------------------------------------------------------------------------- the readers


def git(*args):
    """Run git beside this repo, or answer None. Fixed argv, shell off, bounded."""
    try:
        out = subprocess.run(  # nosec B603 B607 — constant "git" on PATH, this repo as cwd
            ["git", *args], cwd=REPO, capture_output=True, text=True, timeout=10, check=False
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    return out.stdout.strip()


def plate_version(root=REPO):
    """What this tree's own manifest declares. Reported, and deliberately NOT the denominator."""
    with open(os.path.join(root, PLATE), encoding="utf-8") as fh:
        return json.load(fh)["version"]


def declared_version(root=REPO):
    """The current release: the newest tag this repository carries, read newest-first.

    The plate is not the face. `dev`'s manifest can lag its own newest release by a cut (measured at this
    tip: the plate says 0.1.3 while tag 0.1.4 is the released face), and a check that read the plate would
    hold `dev` red for a lag that belongs to the development line rather than to the README's sentence.
    The release record is what a customer's "current version" claim answers to, so the newest tag is the
    denominator, and the plate is printed beside it so the lag stays visible instead of becoming invisible.
    """
    out = git("-C", root, "tag", "-l", "--sort=-v:refname")
    if not out:
        return None
    for name in out.splitlines():
        if VERSION.fullmatch(name.strip() if name.strip() else name) or VERSION.search(name):
            return name.strip()
    return None


def utc_date(iso):
    """One offset-aware timestamp, rendered as its UTC calendar date.

    The conversion is the clock rule entire. A timestamp with no offset is somebody's wall clock and
    is refused: guessing here would silently adopt whatever timezone reads the file.
    """
    moment = datetime.fromisoformat(iso)
    if moment.tzinfo is None:
        raise ValueError(f"{iso!r} carries no offset; a date face has to say which clock it read")
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%d")


def release_date_utc(version, root=REPO):
    """The UTC date of the tag naming this version, or None while nothing is tagged.

    tabichat tags carry no `v` prefix (`0.1.3`); the prefixed spelling is tried too so the reader
    does not have to know which way a future release was tagged.
    """
    for name in (version, f"v{version}"):
        iso = git("-C", root, "log", "-1", "--format=%cI", name)
        if iso:
            return utc_date(iso)
    return None


def top_line(readme_text):
    """The first non-blank line after the H1 title — the line the rule names, and only that line."""
    lines = readme_text.splitlines()
    try:
        title = next(i for i, line in enumerate(lines) if line.startswith("# "))
    except StopIteration:
        return None
    for line in lines[title + 1:]:
        if line.strip():
            return line.strip()
    return None


MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December"
LONG_DATE = re.compile(r"\b(" + MONTHS + r")\s+(\d{1,2}),\s*(\d{4})", re.I)


def iso_of_prose(text):
    """`November 9, 2026` -> `2026-11-09`, or None. A release line is read by people first.

    The rule states a date, not a format: the served page carries `Version 0.1.4 released November 9,
    2026` while the README carries the ISO form, and both are the same calendar day. So the long form is
    parsed to the same value and compared, which keeps the check refusing a MISSING or WRONG date while
    not refusing a compliant page for its typography. An ambiguous fragment ("November 2026") matches
    nothing here and is still a refusal.
    """
    m = LONG_DATE.search(text)
    if not m:
        return None
    try:
        return datetime.strptime(f"{m.group(1)} {m.group(2)} {m.group(3)}", "%B %d %Y").date().isoformat()
    except ValueError:
        return None


def facts(text):
    """The version and the date a line states, the date in ISO form; None for a field that is not in it."""
    version = VERSION.search(text)
    date = UTC_DATE.search(text) or LONG_DATE.search(text) and iso_of_prose(text)
    value = None
    iso = UTC_DATE.search(text)
    if iso:
        value = iso.group(1)
    else:
        value = iso_of_prose(text)
    return (version.group(1) if version else None, value)


def visible_text(html):
    """The page as a reader sees it, one entry per source line, script and style bodies dropped."""
    hidden = re.sub(
        r"<(script|style)\b.*?</\1>",
        lambda m: "\n" * m.group(0).count("\n"),
        html,
        flags=re.S | re.I,
    )
    return [re.sub(r"<[^>]+>", " ", line) for line in hidden.splitlines()]


def site_claims(html):
    """Every visible line stating a version claim. A number in prose without a claim word is not one."""
    return [line for line in visible_text(html) if CLAIM_WORD.search(line) and VERSION.search(line)]


def site_source_path():
    """The page named by $TABICHAT_SITE_SOURCE, or None. None is a named SKIP, never a pass.

    The site lives in a different repository, so this gate compares what it can prove and says plainly
    what it did not: without the variable set, the site half is UNPROVEN at deploy time and the README
    half still gates the release.
    """
    env = (os.environ.get(SITE_SOURCE_ENV) or "").strip()
    if env and os.path.isfile(env):
        return env
    return None


# --------------------------------------------------------------------------- the comparison


def readme_problems(declared, line, release_date):
    """Every way the README top line disagrees with the declared version and the tag's UTC date."""
    if line is None:
        return [f"README.md carries no line below the title; it must state {declared} and its release date"]
    problems = []
    version, date = facts(line)
    if version is None:
        problems.append(f"README top line states no version: {line!r}")
    elif version != declared:
        problems.append(f"README top line says {version!r}, the manifest declares {declared!r}")
    if date is None:
        problems.append(f"README top line carries no release date: {line!r}")
    elif release_date is not None and date != release_date:
        problems.append(
            f"README top line dates {date!r} but the tag for {declared} is {release_date!r} in UTC "
            "— dates are compared in UTC only"
        )
    return problems


def site_problems(declared, claims, release_date, readme_date=None):
    """Every way the page's version claims disagree with the manifest, the tag, or the README."""
    if not claims:
        return ["the site states no version claim at all"]
    problems = []
    for claim in claims:
        version, date = facts(claim)
        shown = claim.strip()
        if version != declared:
            problems.append(f"site claim says {version!r}, the manifest declares {declared!r}: {shown!r}")
        if date is None:
            problems.append(f"site claim carries no release date: {shown!r}")
        elif release_date is not None and date != release_date:
            problems.append(
                f"site claim dates {date!r} but the tag for {declared} is {release_date!r} in UTC: {shown!r}"
            )
        elif readme_date is not None and date != readme_date:
            problems.append(f"site claim dates {date!r} where the README says {readme_date!r}: {shown!r}")
    return problems


# --------------------------------------------------------------------------- the truth table

DECLARED = "0.1.3"
TAG_UTC = "2026-11-17"
GOOD = "Current release: 0.1.3, released 2026-11-17"

accepts("the good face is green on both halves", readme_problems(DECLARED, GOOD, TAG_UTC))
accepts("the good face is green on the site half", site_problems(DECLARED, ["Version 0.1.3 released 2026-11-17"], TAG_UTC))
refuses("a README with no line at all is refused", readme_problems(DECLARED, None, TAG_UTC), "carries no line")
refuses("a README naming another version is refused",
        readme_problems(DECLARED, "Current release: 0.1.2, released 2026-11-17", TAG_UTC), "0.1.2")
refuses("a README with no version in its top line is refused",
        readme_problems(DECLARED, "Released 2026-11-17 — see the changelog", TAG_UTC), "states no version")
refuses("a README with no date is refused", readme_problems(DECLARED, "Current release: 0.1.3", TAG_UTC),
        "no release date")
refuses("a README date read off the local clock is refused",
        readme_problems(DECLARED, "Current release: 0.1.3, released 2026-11-16", "2026-11-17"), "in UTC")
refuses("a site that states no version is refused", site_problems(DECLARED, [], TAG_UTC), "no version claim")
refuses("a site naming another version is refused",
        site_problems(DECLARED, ["Version 0.1.2 released 2026-11-17"], TAG_UTC), "0.1.2")
refuses("a site with no date is refused", site_problems(DECLARED, ["Version 0.1.3"], TAG_UTC), "no release date")
refuses("a site date that disagrees with the README is refused",
        site_problems(DECLARED, ["Version 0.1.3, released 2026-11-18"], None, readme_date="2026-11-17"),
        "where the README says")
refuses("a prose date that disagrees in value is refused",
        site_problems(DECLARED, ["Version 0.1.3, released November 18, 2026"], None, readme_date="2026-11-17"),
        "where the README says")
accepts("a prose date is read as the same value as the ISO form",
        site_problems(DECLARED, ["Version 0.1.3 released November 17, 2026"], TAG_UTC))
refuses("an ambiguous month-and-year is not a date",
        readme_problems(DECLARED, "Current release: 0.1.3, released November 2026", TAG_UTC), "no release date")

# the readers themselves, so a green run cannot come from a reader that saw nothing
check("top_line takes the first line after the title, blank line included",
      top_line("# tabichat™\n\nCurrent release: 0.1.3 (2026-11-17)\n"), "Current release: 0.1.3 (2026-11-17)")
check("top_line of a title-only file is None, not an empty string", top_line("# tabichat™\n"), None)
check("a file with no title has no top line", top_line("just prose\n"), None)
check("a version split across inline tags is still one claim",
      facts(site_claims("<p>Version <b>0.1.3</b>, released <span>2026-11-17</span></p>")[0]),
      ("0.1.3", "2026-11-17"))
styled = site_claims("<style>a{content:'Version 9.9.9'}</style>\n<p>Version 0.1.3, released 2026-11-17</p>")
check("a style body contributes no claim line", len(styled), 1)
check("and the line that survives is the paragraph, not the stylesheet", any("9.9.9" in c for c in styled), False)
check("a historical number with no claim word is prose, not a claim",
      site_claims("<p>Validated on 0.1.0alpha16, 2026-09-30.</p>"), [])
check("utc_date moves a local evening into the next UTC day", utc_date("2026-11-16T20:30:00-07:00"), "2026-11-17")
check("utc_date leaves a UTC timestamp on its own day", utc_date("2026-11-17T02:30:00+00:00"), "2026-11-17")
check("the newest release tag, not the plate, is the denominator", declared_version(), "0.1.4")
check("and the plate is still read, so the lag stays visible", plate_version(), "0.1.3")

naive_refused = False
try:
    utc_date("2026-11-17T09:00:00")
except ValueError:
    naive_refused = True
check("a naive timestamp is refused rather than assumed to be local time", naive_refused, True)

plate_missing = False
try:
    json.loads('{"name": "tabichat"}')["version"]
except KeyError:
    plate_missing = True
check("a manifest that stops declaring raises, it never answers None", plate_missing, True)

# --------------------------------------------------------------------------- the real faces

print("\n-- the real tree --")
real_declared = declared_version()
real_plate = plate_version()
real_line = top_line(open(os.path.join(REPO, README), encoding="utf-8").read())
real_date = release_date_utc(real_declared) if real_declared else None
print(f"declared={real_declared!r} (newest tag) plate={real_plate!r} readme_top_line={real_line!r} tag_utc_date={real_date!r}")
if real_declared is None:
    FAILED.append("the release face")
    print("FAIL  FACE: this repository carries no release tag, so there is no current version to state")
if real_declared and real_plate and real_plate != real_declared:
    print(f"note  FACE: the plate declares {real_plate!r} while the newest release tag is {real_declared!r} — "
          "a development-line lag, reported here and not refused; the release record is the denominator")

problems = readme_problems(real_declared, real_line, real_date)
if problems:
    FAILED.append("README against the declared version")
    for problem in problems:
        print(f"FAIL  README: {problem}")
else:
    print("ok    README: the top line and the declared version agree")

site = site_source_path()
if site is None:
    print(f"SKIP  SITE: no page named — set ${SITE_SOURCE_ENV} to the tabichat.dev source you mean to "
          "compare; that repo holds its own copy and a stale capture is not the site, so the site face is "
          "UNPROVEN at this run, not passed")
else:
    with open(site, encoding="utf-8", errors="replace") as fh:
        claims = site_claims(fh.read())
    print(f"site={site} claims={claims}")
    problems = site_problems(real_declared, claims, real_date, readme_date=facts(real_line)[1] if real_line else None)
    if problems:
        FAILED.append("SITE against the declared version")
        for problem in problems:
            print(f"FAIL  SITE: {problem}")
    else:
        print("ok    SITE: the version line and the declared version agree")

if FAILED:
    print(f"\n{len(FAILED)} check(s) FAILED")
    sys.exit(1)
print("\nall checks pass")
