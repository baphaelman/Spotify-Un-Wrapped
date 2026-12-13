#!/usr/bin/env python3
"""Builds js/months.js, the landing page's Time Machine (js/landing.js): one row per month of the sample history
(sample/history.json.gz, see dev/make_sample.py), so the first screen draws without waiting for the full sample.
Re-run it whenever the sample changes.

Each row: [month "YYYY-MM", hours that month, top artist, that artist's hours]. Months are UTC. It starts where the
listening really begins: the first month from which no month falls under START_HOURS.

  python3 dev/make_months.py
"""
import gzip, json
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
START_HOURS = 10

d = json.loads(gzip.decompress((ROOT / "sample/history.json.gz").read_bytes()))
artist_of = [a for _, a, _, _ in d["tracks"]]
hours = defaultdict(float)
by_artist = defaultdict(lambda: defaultdict(float))
t = d["t0"]
for dt, ms, k in zip(d["dt"], d["ms"], d["k"]):
    t += dt
    m = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m")
    hours[m] += ms / 3.6e6
    by_artist[m][artist_of[k]] += ms / 3.6e6

# Every month from the first to the last, empty ones included
first, last = min(hours), max(hours)
months, (y, mo) = [], map(int, first.split("-"))
while f"{y}-{mo:02d}" <= last:
    months.append(f"{y}-{mo:02d}")
    y, mo = (y + 1, 1) if mo == 12 else (y, mo + 1)
start = next(i for i in range(len(months)) if all(hours[m] >= START_HOURS for m in months[i:]))

rows = []
for m in months[start:]:
    a, h = max(by_artist[m].items(), key=lambda x: x[1])
    rows.append([m, round(hours[m], 1), d["artists"][a], round(h, 1)])

out = ROOT / "js/months.js"
out.write_text(
    "// Made by dev/make_months.py from sample/history.json.gz: don't edit by hand.\n"
    "// The landing page's Time Machine (landing.js): [month, hours, top artist, their hours], UTC\n"
    "export const MONTHS = " + json.dumps(rows, ensure_ascii=False, separators=(",", ":")) + ";\n")
print(f"{len(rows)} months, {rows[0][0]} to {rows[-1][0]} -> {out.relative_to(ROOT)} ({out.stat().st_size / 1e3:.1f} KB)")
