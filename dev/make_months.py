#!/usr/bin/env python3
"""Builds js/months.js, the landing page's Time Machine (js/landing.js), from the sample history
(sample/history.json.gz, see dev/make_sample.py), so the first screen draws without waiting for the full sample.
Re-run it whenever the sample changes. Days and months are UTC. It starts where the listening really begins: the
first month from which no month falls under START_HOURS.

PERIODS, the periods the Time Machine steps through, by length: { month: rows, season: rows, year: rows }, each row
[first day "YYYY-MM-DD", last day, hours, top artist, that artist's hours]. Seasons are the meteorological ones
(winter is December to February). The first and last season and year count only the listening inside the span.
WAVES, the graph: the top ARTISTS of the whole span (leaving out LEAVE_OUT, the owner's pick), as hours per week (in tenths), smoothed over days (a Gaussian,
SIGMA_DAYS) and taken every STEP_DAYS from `start`. The page stacks them as shares, as the period bar's timeline does:
  { start: "YYYY-MM-DD", days, step, artists: [names, top first], hours: [[per sample] per artist] }
PICTURE_IDS, for the readout's artist picture: { artist: [their PICTURE_TRACKS most-played track IDs] } for every
artist a period names, counted and ordered as js/views.js does for the page (by plays over the whole history, first
played first among ties), so the picture's key (covers.js: "artist:<first ID>") is the one the sample's page asks
for, and a picture looked up there is already known here.

  python3 dev/make_months.py
"""
import gzip, json, math
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
START_HOURS = 10
ARTISTS = 8  # (few enough for their names to sit on one line under the graph)
LEAVE_OUT = {"Ouska", "BROCKHAMPTON"}
SIGMA_DAYS = 18
STEP_DAYS = 6
PICTURE_TRACKS = 5  # (js/views.js)

d = json.loads(gzip.decompress((ROOT / "sample/history.json.gz").read_bytes()))
artist_of = [a for _, a, _, _ in d["tracks"]]
hours = defaultdict(float)
by_artist = defaultdict(lambda: defaultdict(float))
daily = defaultdict(lambda: defaultdict(float))  # date -> artist -> hours
track_plays = defaultdict(dict)  # artist -> track ID -> plays, in the order first played
t = d["t0"]
for dt, ms, k in zip(d["dt"], d["ms"], d["k"]):
    t += dt
    when = datetime.fromtimestamp(t, timezone.utc)
    m = when.strftime("%Y-%m")
    hours[m] += ms / 3.6e6
    by_artist[m][artist_of[k]] += ms / 3.6e6
    daily[when.date()][artist_of[k]] += ms / 3.6e6
    tid = d["tracks"][k][3]
    if tid:
        ids = track_plays[d["artists"][artist_of[k]]]
        ids[tid] = ids.get(tid, 0) + 1

# Every month from the first to the last, empty ones included
first, last = min(hours), max(hours)
months, (y, mo) = [], map(int, first.split("-"))
while f"{y}-{mo:02d}" <= last:
    months.append(f"{y}-{mo:02d}")
    y, mo = (y + 1, 1) if mo == 12 else (y, mo + 1)
start = next(i for i in range(len(months)) if all(hours[m] >= START_HOURS for m in months[i:]))

# The periods: every month, season and year that meets the span, with what was played in it inside the span
def add_months(dt, n):
    k = dt.year * 12 + dt.month - 1 + n
    return date(k // 12, k % 12 + 1, 1)
def periods_of(begin, months_each):
    out, at = [], begin
    while at < last:
        end = add_months(at, months_each)
        per = defaultdict(float)
        for day, hs in daily.items():
            if max(at, first) <= day < min(end, last):
                for a, h in hs.items():
                    per[a] += h
        a, h = max(per.items(), key=lambda x: x[1])
        out.append([at.isoformat(), (end - timedelta(days=1)).isoformat(), round(sum(per.values()), 1), d["artists"][a], round(h, 1)])
        at = end
    return out

# The graph: each day's hours for the span's top artists and everyone else, smoothed, every STEP_DAYS
y, mo = map(int, months[start].split("-"))
first = date(y, mo, 1)
y, mo = map(int, months[-1].split("-"))
last = date(y + (mo == 12), mo % 12 + 1, 1)
span = (last - first).days  # days, up to the end of the last month
totals = defaultdict(float)
for day, per in daily.items():
    if first <= day < last:
        for a, h in per.items():
            totals[a] += h
top = [a for a, _ in sorted(totals.items(), key=lambda x: -x[1]) if d["artists"][a] not in LEAVE_OUT][:ARTISTS]
series = [[0.0] * span for _ in top]
for day, per in daily.items():
    if first <= day < last:
        i = (day - first).days
        for a, h in per.items():
            if a in top:
                series[top.index(a)][i] += h
reach = 3 * SIGMA_DAYS
kernel = [math.exp(-(j * j) / (2 * SIGMA_DAYS ** 2)) for j in range(-reach, reach + 1)]
def smooth(vals, at):
    num = den = 0.0
    for j, w in enumerate(kernel):
        i = at + j - reach
        if 0 <= i < span:
            num += vals[i] * w
            den += w
    return num / den
at = list(range(0, span, STEP_DAYS))
if at[-1] != span - 1:
    at.append(span - 1)
periods = {
    "month": periods_of(first, 1),
    "season": periods_of(add_months(first, -((first.month % 12) % 3)), 3),  # (a season starts in March, June, September or December)
    "year": periods_of(date(first.year, 1, 1), 12),
}
named = {row[3] for rows in periods.values() for row in rows}
picture_ids = {a: [t for t, _ in sorted(track_plays[a].items(), key=lambda x: -x[1])[:PICTURE_TRACKS]] for a in sorted(named)}
waves = {"start": first.isoformat(), "days": span, "step": STEP_DAYS, "artists": [d["artists"][a] for a in top],
         "hours": [[round(smooth(vals, i) * 70) for i in at] for vals in series]}

out = ROOT / "js/months.js"
out.write_text(
    "// Made by dev/make_months.py from sample/history.json.gz: don't edit by hand (the format is in the script).\n"
    "// The landing page's Time Machine (landing.js): by length, [first day, last day, hours, top artist, their hours], UTC\n"
    "export const PERIODS = " + json.dumps(periods, ensure_ascii=False, separators=(",", ":")) + ";\n"
    "// Its graph: the top artists' hours per week (tenths), smoothed\n"
    "export const WAVES = " + json.dumps(waves, ensure_ascii=False, separators=(",", ":")) + ";\n"
    "// Each named artist's most-played track IDs, for their picture (covers.js)\n"
    "export const PICTURE_IDS = " + json.dumps(picture_ids, ensure_ascii=False, separators=(",", ":")) + ";\n")
print(f"{len(periods['month'])} months, {len(periods['season'])} seasons, {len(periods['year'])} years, {len(at)} graph points -> {out.relative_to(ROOT)} "
      f"({out.stat().st_size / 1e3:.1f} KB)")
