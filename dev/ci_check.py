#!/usr/bin/env python3
"""The deploy gate (.github/workflows/pages.yml): opens the stamped site at ?sample in headless Chrome or Brave
over the DevTools protocol, and fails if the page is broken.

  python3 dev/ci_check.py <browser binary> <site url, e.g. http://localhost:8770/> [sample/history.json.gz]

It fails on: an uncaught exception, a console.error, a same-origin or cdnjs request that failed or came back 4xx/5xx,
a dashboard that doesn't show, or a rolling chart that drew nothing. Then the known-answer check: this script reads
the sample history directly and works out total plays, total hours, the top artist and top track of all time, and
the top artist of one full calendar year; the page's own js/aggregate.js, run in the browser on the plays the page
loaded, must give the same.

IF A DEFINITION CHANGES ON PURPOSE (what counts as a play, how hours are summed, how a track is told apart, a filter
on short plays, the year's boundaries), UPDATE THE PYTHON BELOW TO MATCH. Today's aggregate.js does no filtering: every
sample play counts, hours are ms / 3600000, a track is (name, artist), ties keep first-played order.

The Supabase host is blocked in the browser (picture lookups spend a tiny Spotify allowance, and bursts lock every
visitor out for a day), so the page's own "Failed to fetch" logs about it are expected and ignored; nothing else is.
The browser runs in UTC so "a calendar year" means the same here as in the page (which uses the viewer's local time).
Needs: pip install websocket-client
"""
import gzip, json, shutil, socket, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime, timezone
from urllib.parse import urlparse

import websocket

SUPABASE = "qvsoxqeuvpnryitechsf.supabase.co"
HOUR = 3600000
TIMEOUT = 60  # seconds to wait for the dashboard

browser, base = sys.argv[1], sys.argv[2].rstrip("/") + "/"
sample_path = sys.argv[3] if len(sys.argv) > 3 else "sample/history.json.gz"
origin = "{0.scheme}://{0.netloc}".format(urlparse(base))
problems = []


# --- What the answers should be, from the file alone -------------------------------------------------------------
def expected(path):
    d = json.load(gzip.open(path))  # format: dev/make_sample.py, js/sample.js
    tracks = [(name, d["artists"][a]) for name, a, _al, _id in d["tracks"]]
    times, t = [], d["t0"]
    for dt in d["dt"]:
        t += dt
        times.append(t)
    hours = 0.0
    by_artist, by_track, by_artist_year = {}, {}, {}
    last_year = datetime.fromtimestamp(times[-1], timezone.utc)
    first_year = datetime.fromtimestamp(times[0], timezone.utc)
    # the latest calendar year the sample covers from 1 Jan to 31 Dec
    year = last_year.year if (last_year.month, last_year.day) == (12, 31) else last_year.year - 1
    if year <= first_year.year and (first_year.month, first_year.day) != (1, 1):
        sys.exit("sample covers no full calendar year; pick another check")
    for t, ms, k in zip(times, d["ms"], d["k"]):
        track, artist = tracks[k]
        h = ms / HOUR
        hours += h
        by_artist[artist] = by_artist.get(artist, 0.0) + h
        by_track[(track, artist)] = by_track.get((track, artist), 0.0) + h
        if datetime.fromtimestamp(t, timezone.utc).year == year:
            by_artist_year[artist] = by_artist_year.get(artist, 0.0) + h
    top = lambda m: max(m.items(), key=lambda kv: kv[1])  # first of equals, like a stable sort
    (tt, ta), _ = top(by_track)
    return {"plays": len(times), "hours": hours, "artist": top(by_artist)[0], "track": tt, "trackArtist": ta,
            "year": year, "yearArtist": top(by_artist_year)[0]}


# --- The page's answers, from its own aggregate.js on the plays it loaded ----------------------------------------
def page_js(year):
    return """(async () => {
  // the modules the page itself loaded (same URLs, so the same instances, whatever their ?v= stamp)
  const url = (n) => performance.getEntriesByType("resource").map((e) => e.name).find((u) => new URL(u).pathname.endsWith("/js/" + n));
  const agg = await import(url("aggregate.js")), { state } = await import(url("state.js"));
  const plays = state.raw, y = %d;
  const s = agg.summary(plays), a = agg.topArtists(plays, 1)[0], t = agg.topTracks(plays, 1)[0];
  const inYear = agg.filterRange(plays, agg.dayIndex(new Date(y, 0, 1).getTime()), agg.dayIndex(new Date(y, 11, 31).getTime()));
  return JSON.stringify({ plays: s.plays, hours: s.hours, artist: a.name, track: t.name, trackArtist: t.artist,
    year: y, yearArtist: agg.topArtists(inYear, 1)[0].name });
})()""" % year


# --- Browser ---------------------------------------------------------------------------------------------------
with socket.socket() as s:
    s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
profile = tempfile.mkdtemp(prefix="ci-check-")
proc = subprocess.Popen([browser, "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--no-first-run",
                         f"--remote-debugging-port={port}", "--remote-allow-origins=*", f"--user-data-dir={profile}",
                         f"--host-resolver-rules=MAP {SUPABASE} ~NOTFOUND", "--window-size=1280,2000", "about:blank"],
                        stderr=subprocess.DEVNULL)
try:
    page = None
    end = time.time() + 30
    while time.time() < end and not page:
        if proc.poll() is not None:
            sys.exit("the browser quit at startup")
        try:
            page = next(t for t in json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json")) if t["type"] == "page")
        except Exception:
            time.sleep(0.2)
    if not page:
        sys.exit("the browser showed no tab within 30 s")
    ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=30)
    n = [0]
    urls, blocked_failed = {}, [False]

    def note(m):  # one DevTools event
        p, meth = m.get("params", {}), m.get("method")
        if meth == "Network.requestWillBeSent":
            urls[p["requestId"]] = p["request"]["url"]
        elif meth == "Network.loadingFailed":
            u = urls.get(p["requestId"], "?")
            host = urlparse(u).netloc
            if host == SUPABASE:
                blocked_failed[0] = True
            elif host in (urlparse(origin).netloc, "cdnjs.cloudflare.com") and not p.get("canceled"):
                problems.append(f"request failed: {u} ({p.get('errorText')})")
        elif meth == "Network.responseReceived":
            r = p["response"]
            if r["status"] >= 400 and urlparse(r["url"]).netloc != SUPABASE and p.get("type") != "Other":
                problems.append(f"HTTP {r['status']}: {r['url']}")
        elif meth == "Runtime.exceptionThrown":
            ex = p["exceptionDetails"]
            problems.append("uncaught: " + ((ex.get("exception") or {}).get("description") or ex.get("text", "?"))[:400])
        elif meth == "Runtime.consoleAPICalled" and p["type"] == "error":
            problems.append("console.error: " + " ".join(str(a.get("value", a.get("description"))) for a in p["args"])[:400])

    def call(method, **params):
        n[0] += 1
        ws.send(json.dumps({"id": n[0], "method": method, "params": params}))
        while True:
            m = json.loads(ws.recv())
            if m.get("id") == n[0]:
                if "error" in m:
                    raise RuntimeError(f"{method}: {m['error']}")
                return m.get("result")
            note(m)

    def ev(js):
        r = call("Runtime.evaluate", expression=js, awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in r:
            raise RuntimeError(r["exceptionDetails"].get("exception", {}).get("description", "evaluate failed"))
        return r["result"].get("value")

    for dom in ("Runtime", "Network", "Page"):
        call(dom + ".enable")
    call("Network.setCacheDisabled", cacheDisabled=True)
    call("Emulation.setTimezoneOverride", timezoneId="UTC")
    call("Emulation.setDeviceMetricsOverride", width=1280, height=2000, deviceScaleFactor=1, mobile=False)
    # Watch from the first frame, including frames before any of the app modules run.
    call("Page.addScriptToEvaluateOnNewDocument", source="""{
      window.sawLanding = false;
      requestAnimationFrame(function check() {
        if (document.getElementById('landing')?.getClientRects().length) window.sawLanding = true;
        if (!document.getElementById('dashboard')?.getClientRects().length) requestAnimationFrame(check);
      });
    }""")
    call("Page.navigate", url=base + "?sample")

    # The dashboard is shown, and the rolling chart has drawn series with data on a canvas that has a size
    READY = """(() => {
      const d = document.getElementById("dashboard"), el = document.getElementById("chart-rolling");
      if (!d || d.hidden || !el || typeof echarts === "undefined") return false;
      const c = el.querySelector("canvas, svg"), inst = echarts.getInstanceByDom(el);
      const series = inst ? inst.getOption().series || [] : [];
      return !!c && c.getBoundingClientRect().width > 0 && series.some((s) => (s.data || []).length > 0);
    })()"""
    t0 = time.time()
    ready = False
    while time.time() - t0 < TIMEOUT:
        if ev(READY):
            ready = True
            break
        if problems:  # no point waiting on a page that already threw
            break
        time.sleep(0.25)
    if not ready:
        status = ev("document.getElementById('status')?.textContent")
        problems.append(f"the dashboard did not appear with a drawn chart (status: {status!r})")
    else:
        # two frames so anything the first paint kicked off has thrown by now, then check the drawing isn't blank
        ev("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")
        if not ev("""(() => { const c = document.querySelector("#chart-rolling canvas"); if (!c) return true;
          const x = c.getContext("2d"), d = x.getImageData(0, 0, c.width, c.height).data;
          for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; })()"""):
            problems.append("the rolling chart's canvas is blank")
        if ev("window.sawLanding"):
            problems.append("the landing page flashed before the sample dashboard")
        # known answers
        try:
            want = expected(sample_path)
            got = json.loads(ev(page_js(want["year"])))
            for k, v in want.items():
                ok = abs(got[k] - v) < 1e-6 * max(1, abs(v)) if isinstance(v, float) else got[k] == v
                if not ok:
                    problems.append(f"known answer differs: {k}: file says {v!r}, aggregate.js says {got[k]!r}")
            print("known answers:", json.dumps(want))
        except Exception as e:
            problems.append(f"known-answer check could not run: {e}")
    # a few more events that arrived while we weren't looking
    ev("1")
    print(f"dashboard ready in {time.time() - t0:.1f} s; blocked-host requests failed: {blocked_failed[0]}")

    # Only the page's own "Failed to fetch" about the blocked host is expected, and only if that host's request did fail
    def expected_noise(msg):
        return blocked_failed[0] and "Failed to fetch" in msg and msg.startswith(("console.error", "uncaught"))
    real = [p for p in problems if not expected_noise(p)]
    for p in problems:
        print(("FAIL  " if p in real else "ignored ") + p)
    if real:
        sys.exit(f"ci_check: {len(real)} problem(s)")
    print("ci_check: ok")
finally:
    proc.kill()
    shutil.rmtree(profile, ignore_errors=True)
