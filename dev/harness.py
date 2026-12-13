# Builds dev/site/: the app plus test pages that load real streaming history without a drag-and-drop.
# Re-run after every change to index.html (the test pages are copies of it).
#   python3 dev/harness.py [data_dir]      (default: ../archive/spotify/datas/Spotify Extended Streaming History)
# Then serve it:  cd dev/site && python3 -m http.server 8765
#   test.html  loads the data, then runs the hash actions below, then sets document.title = "DONE"
#              #community  open Community · #preview  open the share preview
#              #tracks / #albums / #genres  the Tracks, Albums or Genres view
#              #split-album / #split-track / #split-artist  split the rolling chart's bands into albums or songs
#              #m18  18 monthly bars · #n10  10 artists · #n5  5 artists · #five  5 artists + "Everyone else" (actions combine, e.g. #n5-albums)
#   plain.html reopens data remembered from an earlier test.html visit; title "DONE <ms>" once shown
#   landing.html the first-visit page (the Time Machine) as someone with nothing remembered sees it; title "DONE"
import json, os, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "dev" / "site"
# Agents work in worktrees under .claude/worktrees/, so look for the data next to the main checkout
MAIN = (ROOT / subprocess.run(["git", "rev-parse", "--git-common-dir"], cwd=ROOT, capture_output=True, text=True).stdout.strip()).resolve().parent
data = Path(sys.argv[1] if len(sys.argv) > 1 else MAIN.parent / "archive/spotify/datas/Spotify Extended Streaming History").resolve()

SITE.mkdir(parents=True, exist_ok=True)
for name, target in [("css", ROOT / "css"), ("js", ROOT / "js"), ("sample", ROOT / "sample"), ("img", ROOT / "img"), ("data", data)]:
    link = SITE / name
    if link.is_symlink() or link.exists():
        link.unlink()
    link.symlink_to(target)

files = sorted(p.name for p in data.glob("Streaming_History_Audio*.json"))
html = (ROOT / "index.html").read_text()

test_hook = """<script type="module">
const names = %s;
const dt = new DataTransfer();
for (const n of names) dt.items.add(new File([await (await fetch("data/" + n)).blob()], n));
const q = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
q("file-input").files = dt.files;
q("file-input").dispatchEvent(new Event("change"));
while (q("dashboard").hidden) await sleep(100);
await sleep(1500);
const h = location.hash;
const setArtists = (n) => { q("n-artists").value = n; q("n-artists").dispatchEvent(new Event("input")); };
if (h.includes("five")) { q("include-other").checked = true; setArtists(5); await sleep(600); }
if (h.includes("n5")) { setArtists(5); await sleep(600); }
if (h.includes("tracks")) { document.querySelector('#view-tabs [data-dim="track"]').click(); await sleep(1500); }
if (h.includes("genres")) { document.querySelector('#view-tabs [data-dim="genre"]').click(); await sleep(1500); }
if (h.includes("albums")) { document.querySelector('#view-tabs [data-dim="album"]').click(); await sleep(1500); }
// 18 monthly bars, the most the chart draws (a 17-month window touches 18 calendar months), through a length button made for it
if (h.includes("m18")) { const b = document.createElement("button"); b.dataset.len = "17m"; b.hidden = true; q("period-resize").append(b); b.click(); b.remove(); await sleep(1500); }
if (h.includes("n10")) { setArtists(10); await sleep(600); }
if (h.includes("split-album")) { document.querySelector('#rolling-split [data-split="album"]').click(); await sleep(2000); }
if (h.includes("split-artist")) { document.querySelector('#rolling-split [data-split="artist"]').click(); await sleep(2000); }
if (h.includes("split-track")) { document.querySelector('#rolling-split [data-split="track"]').click(); await sleep(2000); }
if (h.includes("ridges")) { q("ridges").click(); await sleep(1500); }
if (h.includes("community")) { q("tab-community").click(); await sleep(2500); }
if (h.includes("preview")) q("share-preview").click();
document.title = "DONE";
</script>""" % json.dumps(files)

plain_hook = """<script>
const t0 = performance.now();
const iv = setInterval(() => {
  if (!document.getElementById("dashboard").hidden) { document.title = "DONE " + Math.round(performance.now() - t0) + "ms"; clearInterval(iv); }
}, 50);
setTimeout(() => { if (!document.title.startsWith("DONE")) document.title = "DONE never"; }, 20000);
</script>"""

# Genres found by dev/genre_coverage.py, put where js/genres.js keeps its answers, so the Genres view works before
# (or without) the genres function. Answers the page already has are kept.
cache = ROOT / "dev" / "genre_cache.json"
seed = ""
if cache.exists():
    known = {a: e["genres"] for a, e in json.loads(cache.read_text()).items() if e.get("genres")}
    seed = """<script>
try { const k = "unwrapped-genres"; localStorage.setItem(k, JSON.stringify({ ...%s, ...JSON.parse(localStorage.getItem(k) ?? "{}") })); } catch {}
</script>""" % json.dumps(known, ensure_ascii=False).replace("</", "<\\/")
    html = html.replace("<head>", "<head>" + seed, 1)

(SITE / "test.html").write_text(html.replace("</body>", test_hook + "</body>"))
(SITE / "plain.html").write_text(html.replace("</body>", plain_hook + "</body>"))
# (the remembered plays are hidden from it: indexedDB.open never answers, so the page stays on the landing page)
landing_hook = """<script>indexedDB.open = () => ({}); setTimeout(() => (document.title = "DONE"), 1000);</script>"""
(SITE / "landing.html").write_text(html.replace("<head>", "<head>" + landing_hook, 1))
print(f"dev/site ready: {len(files)} history files from {data}")
