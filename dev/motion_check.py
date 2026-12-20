# Measures how an action moves, in numbers instead of screenshots: frame times (lag) and the largest single-frame
# jump in the charts' pixels (a cut in an animation). Loads test.html once, then runs each scenario in turn.
#   python3 dev/motion_check.py <port> [scenario ...]        (default: every scenario below)
#   python3 dev/motion_check.py <port> custom --setup "<js>" --action "<js>" [--seconds 3] [--charts chart-rolling,...]
# Scenarios: hand (drag, as a hand makes it: see HAND; prints frames while dragged and each graph's redraws), slice (15 → 180 days per slice over All time, the first time after load), slice-back (180 → 7),
#   smooth (smoothing Off → Max), drag (drags a 2-year window across the bar), preset (All time → the newest year)
# Per scenario it prints:
#   frames   median / p95 / max frame time and the frames over 50 ms; "blocked" is the long tasks' total; "slow" lists
#            each frame over 34 ms as <ms after the action>:<its time>
#   jump     the biggest one-frame change as a share of the whole change, and when it came (ms after the action).
#            Over ~30% with a frame time near the median is a cut; check that moment with shot.py CLICK_JS/CLICK_TIMES.
#   --open <card id>  opens that graph from the gallery first; --size w,h  the window (default 1280,1400)
#   --scroll <card id>  scrolls that card into view instead of the rolling chart's (cards well off screen aren't drawn)
#   --dom <selectors>  for graphs made of HTML or SVG (no canvas): comma-separated selectors whose boxes (x, y, w, h,
#              opacity) and numbers are tracked each frame like the canvases' pixels
#   drag also prints "settled": how long after the window is let go the last visible change still came, and what
#              share of all the movement came after it (a graph that keeps up has little left to do by then)
#   --throttle N  slows the CPU N times once the page has loaded (4: a slow or busy Mac)
#   --profile  also samples the CPU through each action and prints the functions with the most self time, and the
#              share spent in native code ("(program)": mostly drawing the charts' canvases)
# Headless Brave draws in software, so frame times run slower than a real browser: compare before against after.
# Runs offline (no Supabase), so it costs no Spotify calls. Needs the server from CLAUDE.md running on <port>.
import argparse, json, os, socket, statistics, subprocess, sys, time, urllib.request
from pathlib import Path
import websocket

import brave

# Records each frame's time and how much the charts' pixels changed since the frame before, on 64×24 thumbnails
RECORDER = """
window.__rec = (ids, dom) => {
  const charts = ids.map((id) => document.querySelector('#' + id + ' canvas')).filter(Boolean);
  // (HTML and SVG graphs: each tracked element's box, opacity and number, as a vector)
  const domSig = () => {
    const v = [];
    for (const el of document.querySelectorAll(dom || 'x-none')) {
      const r = el.getBoundingClientRect();
      v.push(r.x, r.y, r.width, r.height, +getComputedStyle(el).opacity * 100, el.children.length ? 0 : parseFloat(el.textContent.replace(/,/g, '')) || 0);
    }
    return v;
  };
  const W = 64, H = 24, small = document.createElement('canvas');
  small.width = W; small.height = H * charts.length;
  const g = small.getContext('2d', { willReadFrequently: true });
  const r = { t: [], diff: [], long: 0, stop: false };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) r.long += e.duration; }).observe({ type: 'longtask' });
  let prev = null, prevDom = [];
  const tick = (now) => {
    if (r.stop) return;
    charts.forEach((c, i) => { g.clearRect(0, i * H, W, H); g.drawImage(c, 0, i * H, W, H); });
    const px = charts.length ? g.getImageData(0, 0, W, small.height).data : [];
    const ds = domSig();
    if (prev) {
      let d = 0;
      for (let k = 0; k < px.length; k += 4) d += Math.abs(px[k] - prev[k]) + Math.abs(px[k + 1] - prev[k + 1]) + Math.abs(px[k + 2] - prev[k + 2]);
      for (let k = 0; k < Math.max(ds.length, prevDom.length); k++) d += Math.abs((ds[k] ?? 0) - (prevDom[k] ?? 0));
      r.t.push(now); r.diff.push(d);
    } else r.t.push(now), r.diff.push(0);
    prev = px; prevDom = ds;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__recNow = r;
};
"""

HAND = """
(() => {
  const track = document.getElementById('brush-track'), win = document.getElementById('brush-win');
  track.setPointerCapture = track.releasePointerCapture = () => {};
  const b = win.getBoundingClientRect(), tr = track.getBoundingClientRect();
  const x0 = b.x + b.width / 2, y = b.y + b.height / 2, dx = tr.right - b.right - 4;
  const ev = (el, type, x) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y,
    pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, isPrimary: true, pointerType: 'mouse' }));
  const h = window.__hand = { moves: 0, t0: performance.now(), released: 0 };
  ev(win, 'pointerdown', x0);
  const step = () => {
    const a = Math.min(1, (performance.now() - h.t0) / 1500);
    ev(track, 'pointermove', x0 + dx * a);
    h.moves++;
    if (a < 1) return requestAnimationFrame(step);
    ev(track, 'pointerup', x0 + dx);
    h.released = performance.now();
  };
  requestAnimationFrame(step);
})()
"""
# Counts each graph's redraws (its ECharts setOption calls), by the tile or card it's in: how often each kept up
# while the period moved
PAINTS = """
(() => {
  const P = window.__paints = {};
  const where = (el) => el.closest('.thumb')?.id || el.closest('.card')?.id || el.id;
  for (const el of document.querySelectorAll('[_echarts_instance_]')) {
    const c = echarts.getInstanceByDom(el), k = where(el);
    if (!c || c.__counted) continue;
    c.__counted = true;
    const set = c.setOption;
    c.setOption = function (...a) { (P[k] ??= []).push(performance.now()); return set.apply(this, a); };
  }
})()
"""
SET_SLICE = "(v) => { const s = document.getElementById('window'); s.value = v; s.dispatchEvent(new Event('input')); }"
SET_SELECT = "(id, v) => { const s = document.getElementById(id); s.value = v; s.dispatchEvent(new Event('change')); }"
NEWEST = "[...document.getElementById('year-filter').options].at(-1).value"
SCENARIOS = {
    "slice": dict(setup=f"({SET_SELECT})('year-filter', 'all'); ({SET_SLICE})(1)", action=f"({SET_SLICE})(6)", seconds=4),
    "slice-back": dict(setup=f"({SET_SELECT})('year-filter', 'all'); ({SET_SLICE})(6)", action=f"({SET_SLICE})(0)", seconds=4),
    "smooth": dict(setup=f"({SET_SELECT})('year-filter', 'all'); ({SET_SELECT})('smoothify', '0')", action=f"({SET_SELECT})('smoothify', '4')", seconds=4),
    "drag": dict(setup=f"({SET_SELECT})('year-filter', [...document.getElementById('year-filter').options][1].value);"
                       "document.querySelector('#period-resize [data-len=\"2y\"]').click()", action=None, seconds=3),
    # (hand: the same drag as a hand makes it: pointer events in the page, one a frame, placed by the clock over 1.5 s,
    # so a busy page skips moves rather than stretching the drag, as a real mouse's are coalesced)
    "hand": dict(setup=f"({SET_SELECT})('year-filter', [...document.getElementById('year-filter').options][1].value);"
                       "document.querySelector('#period-resize [data-len=\"2y\"]').click()", action=None, seconds=3),
    "preset": dict(setup=f"({SET_SELECT})('year-filter', 'all')", action=f"({SET_SELECT})('year-filter', {NEWEST})", seconds=4),
}

ap = argparse.ArgumentParser()
ap.add_argument("port")
ap.add_argument("scenarios", nargs="*")
ap.add_argument("--setup", default="")
ap.add_argument("--action", default="")
ap.add_argument("--seconds", type=float, default=3)
ap.add_argument("--charts", default="chart-rolling,chart-rolling-hours")
ap.add_argument("--profile", action="store_true")
ap.add_argument("--scroll", default="rolling-card", help="the card scrolled to near the top (200 px down) before each scenario")
ap.add_argument("--open", default="", help="a card id to open from the gallery before each scenario (after --scroll)")
ap.add_argument("--dom", default="", help="selectors of HTML/SVG graph parts to track instead of canvases")
ap.add_argument("--trace", action="store_true", help="also records a DevTools trace and prints the main thread's time by kind")
ap.add_argument("--pre", default="", help="js run once after the page loads, before any scenario (an experiment)")
ap.add_argument("--throttle", type=float, default=1, help="slows the CPU this many times (DevTools), to mimic a slower or loaded machine")
ap.add_argument("--size", default="1280,1400", help="the window's width,height")
args = ap.parse_args()
names = args.scenarios or list(SCENARIOS)
if "custom" in names:
    SCENARIOS["custom"] = dict(setup=args.setup, action=args.action, seconds=args.seconds)

with socket.socket() as s:
    s.bind(("127.0.0.1", 0)); PORT = s.getsockname()[1]
proc, page = brave.start([f"--window-size={args.size}", "about:blank", "--host-resolver-rules=MAP qvsoxqeuvpnryitechsf.supabase.co ~NOTFOUND"], PORT)
try:
    ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=120)
    n = [0]
    errors = []
    trace, trace_done = [], [False]
    def call(method, **params):
        n[0] += 1
        ws.send(json.dumps({"id": n[0], "method": method, "params": params}))
        while True:
            m = json.loads(ws.recv())
            if m.get("method") == "Tracing.dataCollected":
                trace.extend(m["params"]["value"])
            if m.get("method") == "Tracing.tracingComplete":
                trace_done[0] = True
            if m.get("method") == "Runtime.exceptionThrown":
                errors.append(json.dumps(m["params"]["exceptionDetails"])[:300])
            if m.get("id") == n[0]:
                return m.get("result")
    js = lambda expr: call("Runtime.evaluate", expression=expr, awaitPromise=True, returnByValue=True)["result"].get("value")
    call("Runtime.enable")
    call("Network.enable")
    call("Network.setCacheDisabled", cacheDisabled=True)
    call("Emulation.setDeviceMetricsOverride", width=int(args.size.split(",")[0]), height=int(args.size.split(",")[1]), deviceScaleFactor=1, mobile=False)
    call("Page.navigate", url=f"http://localhost:{args.port}/test.html?v={time.time_ns()}")
    t0 = time.time()
    while not (js("document.title") or "").startswith("DONE"):
        if time.time() - t0 > 90:
            sys.exit("test.html never set its title to DONE")
        time.sleep(0.5)
    time.sleep(2)
    if args.pre:
        js(args.pre)
    if args.throttle > 1:
        call("Emulation.setCPUThrottlingRate", rate=args.throttle)
    js(RECORDER)
    charts = json.dumps(args.charts.split(","))

    for name in names:
        sc = SCENARIOS[name]
        js(f"window.scrollTo(0, document.getElementById('{args.scroll}').offsetTop - 200)")
        if args.open:
            js(f"document.getElementById('thumb-{args.open}').closest('.gal-tile').click()")
            time.sleep(1.5)
        if sc["setup"]:
            js(sc["setup"])
        time.sleep(3)  # long enough for any setup morph (scaledMs tops out at 2.2 s) to settle
        js(f"window.__rec({charts}, {json.dumps(args.dom)})")
        time.sleep(0.3)
        if args.profile:
            call("Profiler.enable")
            call("Profiler.setSamplingInterval", interval=200)
            call("Profiler.start")
        if args.trace:
            trace.clear(); trace_done[0] = False
            call("Tracing.start", categories="devtools.timeline,disabled-by-default-devtools.timeline" + (",disabled-by-default-devtools.timeline.invalidationTracking,disabled-by-default-devtools.timeline.stack" if os.environ.get("STYLE") else ""), transferMode="ReportEvents")
        start = js("performance.now()")
        if name == "hand":
            js(PAINTS)
            js(HAND)
            while not js("window.__hand.released"):
                time.sleep(0.1)
            released = js("window.__hand.released")
        elif name == "drag":
            b = js("JSON.stringify(document.getElementById('brush-win').getBoundingClientRect())")
            b = json.loads(b)
            x, y = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
            track = json.loads(js("JSON.stringify(document.getElementById('brush-track').getBoundingClientRect())"))
            call("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="left", clickCount=1)
            for k in range(1, 41):
                call("Input.dispatchMouseEvent", type="mouseMoved", x=x + (track["right"] - b["right"] - 4) * k / 40, y=y, button="left")
                time.sleep(1.5 / 40)
            call("Input.dispatchMouseEvent", type="mouseReleased", x=x + track["right"] - b["right"] - 4, y=y, button="left", clickCount=1)
            released = js("performance.now()")
        else:
            js(sc["action"])
        time.sleep(sc["seconds"])
        r = js("(() => { const r = window.__recNow; r.stop = true; return { t: r.t, diff: r.diff, long: r.long }; })()")
        prof = call("Profiler.stop")["profile"] if args.profile else None
        if args.trace:
            call("Tracing.end")
            while not trace_done[0]:
                m = json.loads(ws.recv())
                if m.get("method") == "Tracing.dataCollected":
                    trace.extend(m["params"]["value"])
                elif m.get("method") == "Tracing.tracingComplete":
                    trace_done[0] = True
            if os.environ.get("TRACE_OUT"):  # (the trace itself, to open in DevTools' Performance panel)
                Path(os.environ["TRACE_OUT"]).write_text(json.dumps({"traceEvents": trace, "start": start, "released": released if name in ("drag", "hand") else None}))
            # the renderer's main thread: each kind of work's time (its own, nested work taken out)
            main = [e for e in trace if e.get("name") == "thread_name" and e["args"].get("name") == "CrRendererMain"]
            tid = main[0]["tid"] if main else None
            evs = sorted([e for e in trace if e.get("tid") == tid and e.get("ph") == "X" and "dur" in e], key=lambda e: (e["ts"], -e["dur"]))
            selft, stack = {}, []
            for e in evs:
                while stack and stack[-1]["ts"] + stack[-1]["dur"] <= e["ts"]:
                    stack.pop()
                if stack:
                    selft[stack[-1]["name"]] = selft.get(stack[-1]["name"], 0) - e["dur"] / 1000
                selft[e["name"]] = selft.get(e["name"], 0) + e["dur"] / 1000
                stack.append(e)
            if os.environ.get("STYLE"):
                # each style recalc: how many elements, and the script that forced it (none: the frame's own)
                st = {}
                for e in evs:
                    if e["name"] not in ("UpdateLayoutTree", "Layout"):
                        continue
                    bd = e["args"].get("beginData", {})
                    fr = (bd.get("stackTrace") or [{}])[0]
                    k = (e["name"], f'{fr.get("functionName", "(frame)")} {fr.get("url", "").rsplit("/", 1)[-1]}:{fr.get("lineNumber", "")}')
                    a = st.setdefault(k, [0, 0, 0]); a[0] += 1; a[1] += e["dur"] / 1000; a[2] += (e["args"].get("elementCount") or bd.get("dirtyObjects") or 0)
                inv = {}
                for e in trace:
                    if "InvalidationTracking" not in e.get("name", "") or e.get("ph") == "M":
                        continue
                    d = e["args"].get("data", {})
                    fr = (d.get("stackTrace") or [{}])[0]
                    k = f'{e["name"].replace("InvalidationTracking", "")} {d.get("reason") or d.get("invalidationSet", {}) and "set"} {d.get("nodeName", "")[:40]} <- {fr.get("functionName", "?")} {fr.get("url", "").rsplit("/", 1)[-1]}:{fr.get("lineNumber", "")}'
                    inv[k] = inv.get(k, 0) + 1
                for k, c in sorted(inv.items(), key=lambda x: -x[1])[:25]:
                    print(f"      x{c:<5} {k}")
                for (n, k), (c, ms, el) in sorted(st.items(), key=lambda x: -x[1][1])[:14]:
                    print(f"      {n:16} {ms:6.0f} ms  x{c:<4} ~{el / c:5.0f} els  {k}")
            print("    main thread by kind (ms, own): " + "  ".join(f"{k} {v:.0f}" for k, v in sorted(selft.items(), key=lambda x: -x[1])[:14]))

        t, diff = r["t"], r["diff"]
        keep = [i for i in range(1, len(t)) if t[i] >= start]
        dts = [t[i] - t[i - 1] for i in keep]
        moves = [diff[i] for i in keep]
        total = sum(moves)
        if not dts:
            print(f"{name:11} no frames recorded"); continue
        q = sorted(dts)
        frames = (f"frames {len(dts):3}  median {statistics.median(dts):5.1f}  p95 {q[int(len(q) * .95) - 1]:6.1f}  max {q[-1]:6.1f} ms"
                  f"  >50ms {sum(d > 50 for d in dts):2}  blocked {r['long']:6.0f} ms")
        slow = [f"{t[keep[i]] - start:.0f}:{d:.0f}" for i, d in enumerate(dts) if d > 34]
        if slow:
            frames += "  slow (at:ms) " + " ".join(slow)
        if total == 0:
            print(f"{name:11} {frames}  |  no visible change")
        else:
            big = max(range(len(moves)), key=lambda i: moves[i])
            at = t[keep[big]] - start
            print(f"{name:11} {frames}  |  jump {moves[big] / total:4.0%} at {at:5.0f} ms (that frame took {dts[big]:.0f} ms)")
            if os.environ.get("TRACE"):
                print("   trace (ms, change):", " ".join(f"{t[keep[i]] - start:.0f}:{moves[i]:.0f}" for i in range(len(moves)) if moves[i]))
            if name in ("drag", "hand"):
                after = [i for i in range(len(moves)) if t[keep[i]] > released and moves[i] > max(moves) * 0.02]
                if name == "drag": print(f"{'':11} the drag's 40 moves took {released - start:.0f} ms (1500 if nothing waits on the page)")
                print(f"{'':11} settled {(t[keep[after[-1]]] - released) if after else 0:5.0f} ms after let-go  ({len(after)} visible frames after it); {sum(m for i, m in enumerate(moves) if t[keep[i]] > released) / total:.0%} of all the movement came after it")
        if os.environ.get("AFTER"):  # js to run once the scenario's over, its value printed
            print(f"{'':11} AFTER: {js(os.environ['AFTER'])}")
        if name == "hand":
            h = js("({ ...window.__hand, paints: window.__paints, now: performance.now() })")
            t0, t1 = h["t0"], h["released"]
            during = [i for i in range(1, len(t)) if t0 <= t[i] <= t1]
            dd = sorted(t[i] - t[i - 1] for i in during)
            if dd:
                print(f"{'':11} while dragged: {len(dd)} frames in {t1 - t0:.0f} ms ({len(dd) / (t1 - t0) * 1000:.0f}/s), median {statistics.median(dd):.1f}  p95 {dd[int(len(dd) * .95) - 1]:.1f}  max {dd[-1]:.0f} ms; {h['moves']} moves")
            rows = []
            for k, ts in sorted(h["paints"].items()):
                inn = sorted(x for x in ts if t0 <= x <= t1)
                after = [x for x in ts if x > t1]
                gaps = [b - a for a, b in zip([t0] + inn, inn + [t1])]
                rows.append((k, len(inn), max(gaps), (max(after) - t1) if after else 0))
            print(f"{'':11} redraws while dragged / longest wait / last one after let-go (ms):")
            print(f"{'':13}" + "  ".join(f"{k.replace('thumb-', '').replace('-card', '').replace('chart-', '')} {n}/{g:.0f}/{a:.0f}" for k, n, g, a in rows if n or a))
        if prof:
            nodes = {n["id"]: n["callFrame"] for n in prof["nodes"]}
            self_ms = {}
            for sid, dt in zip(prof["samples"], prof["timeDeltas"]):
                f = nodes[sid]
                k = f'{f["functionName"] or "(anon)"} {f["url"].rsplit("/", 1)[-1]}:{f["lineNumber"] + 1}'
                self_ms[k] = self_ms.get(k, 0) + dt / 1000
            for k, ms in sorted(self_ms.items(), key=lambda x: -x[1])[:12]:
                if k.split()[0] != "(idle)":
                    print(f"    {ms:7.0f} ms  {k}")
            # CALLERS="getBoundingClientRect,(program)": who those functions' time came from (the nearest of the page's
            # own functions up the stack), and every function's total time (itself and what it called) from the page
            if os.environ.get("CALLERS") is not None:
                parent = {c: n["id"] for n in prof["nodes"] for c in n.get("children", [])}
                name = lambda f: f'{f["functionName"] or "(anon)"} {f["url"].rsplit("/", 1)[-1]}:{f["lineNumber"] + 1}'
                own = lambda f: "/js/" in f["url"]
                want = [w for w in os.environ["CALLERS"].split(",") if w]
                by, incl = {}, {}
                for sid, dt in zip(prof["samples"], prof["timeDeltas"]):
                    f = nodes[sid]
                    seen, i, first = set(), sid, None
                    while i is not None:
                        k = name(nodes[i])
                        if own(nodes[i]):
                            first = first or k
                            if k not in seen:
                                seen.add(k); incl[k] = incl.get(k, 0) + dt / 1000
                        i = parent.get(i)
                    if f["functionName"] in want:
                        kk = (f["functionName"], first or "?")
                        by[kk] = by.get(kk, 0) + dt / 1000
                # FOCUS="<function> <file>:<line>": where the time under that function goes, by function (its own time)
                if os.environ.get("FOCUS"):
                    under, total = {}, 0
                    for sid, dt in zip(prof["samples"], prof["timeDeltas"]):
                        i, hit = sid, False
                        while i is not None and not hit:
                            hit = name(nodes[i]).startswith(os.environ["FOCUS"]); i = parent.get(i)
                        if hit:
                            k = name(nodes[sid]); under[k] = under.get(k, 0) + dt / 1000; total += dt / 1000
                    print(f"    under {os.environ['FOCUS']}: {total:.0f} ms")
                    for k, ms in sorted(under.items(), key=lambda x: -x[1])[:15]:
                        print(f"      {ms:7.0f} ms  {k}")
                for (fn, c), ms in sorted(by.items(), key=lambda x: -x[1])[:15]:
                    print(f"      {ms:7.0f} ms  {fn} <- {c}")
                print("    total (own code):")
                for k, ms in sorted(incl.items(), key=lambda x: -x[1])[:25]:
                    print(f"      {ms:7.0f} ms  {k}")
    for e in errors:
        print("EXC", e)
finally:
    proc.kill()
