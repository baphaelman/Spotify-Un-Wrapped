# The logo, "Peeled sticker": a round green sticker printed with three curved lines, its top folded down along a
# slanted fold, the pale back of the flap covering the lines that run under it.
# Writes every copy of it: the header's inline <svg> (index.html), img/favicon.svg, img/logo-light.svg and
# img/logo-dark.svg (README), img/apple-touch-icon.png, and the logo in img/og.png's header.
#   python3 dev/logo.py            (run from the repo root; the PNGs go through headless Brave, dev/shot.py)
import re, subprocess, sys, tempfile
from pathlib import Path
from PIL import Image

GREEN, BACK, INK = "#1DB954", "#c4f2d3", "#121212"
FOLD = 32        # where the top folds down (the sticker is a circle of radius 38 around 50,50)
TILT = -12       # the fold's slant, in degrees
LINES = ((21, 40, 50, 25, 79, 40, 8.5), (25, 54, 50, 42, 75, 54, 6.8), (29, 67, 50, 57, 71, 67, 5.2))  # x0 y0 cx cy x1 y1 width
LINE_TILT = 2    # the lines' own lean, before the whole sticker tilts


def mark(p):
    """The logo's shapes in a 100x100 box; p prefixes the ids, which must be unique in a page."""
    scale, mid = 84 / 76, (FOLD + 88) / 2   # fill the box with what's left below the fold
    lines = "".join(f'<path d="M{a} {b}Q{c} {d} {e} {f}" stroke-width="{w}"/>' for a, b, c, d, e, f, w in LINES)
    return (f'<defs><clipPath id="{p}k"><rect x="0" y="{FOLD}" width="100" height="100"/></clipPath></defs>'
            f'<g transform="rotate({TILT} 50 50) translate(50 50) scale({scale:.4f}) translate(-50 {-mid})">'
            f'<g clip-path="url(#{p}k)"><circle cx="50" cy="50" r="38" fill="{GREEN}"/>'
            f'<g transform="rotate({LINE_TILT} 50 50)" fill="none" stroke="{INK}" stroke-linecap="round">{lines}</g>'
            f'<circle cx="50" cy="{2 * FOLD - 50}" r="38" fill="{BACK}"/></g></g>')


def svg(p, attrs=""):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"{attrs}>{mark(p)}</svg>'


def shoot(html, w, h, out):
    with tempfile.TemporaryDirectory() as d:
        page = Path(d) / "p.html"
        page.write_text(f'<!DOCTYPE html><html><body style="margin:0">{html}<script>document.title="DONE"</script></body></html>')
        subprocess.run([sys.executable, "dev/shot.py", page.as_uri(), out, str(w), str(h)], check=True, capture_output=True)
    return Image.open(out).convert("RGB").crop((0, 0, w, h))


root = Path(__file__).resolve().parent.parent
img = root / "img"
for name in ("favicon.svg", "logo-light.svg", "logo-dark.svg"):
    (img / name).write_text(svg("i") + "\n")

index = root / "index.html"
inline = svg("lg", ' class="logo" aria-hidden="true" focusable="false"').replace(' xmlns="http://www.w3.org/2000/svg"', "")
html = index.read_text()
html, n = re.subn(r'<svg class="logo".*?</svg>', lambda _: inline, html, count=1, flags=re.S)
assert n == 1, "no header logo found in index.html"
index.write_text(html)

with tempfile.TemporaryDirectory() as d:
    # the home-screen icon: the sticker on the page's dark surface
    icon = svg("a", ' width="150" height="150"')
    shoot(f'<div style="width:180px;height:180px;background:#101316;display:grid;place-items:center">{icon}</div>',
          180, 180, f"{d}/a.png").save(img / "apple-touch-icon.png")
    # the link preview: the old logo painted over with the header's colour, the new one drawn in its place
    og = Image.open(img / "og.png").convert("RGB")
    bg = og.getpixel((8, 8))
    small = svg("o", ' width="32" height="32"')
    patch = shoot(f'<div style="width:40px;height:40px;background:rgb{bg};display:grid;place-items:center">{small}</div>',
                  40, 40, f"{d}/o.png")
    og.paste(patch, (12, 16))
    og.save(img / "og.png")
print("logo written: index.html, img/favicon.svg, img/logo-*.svg, img/apple-touch-icon.png, img/og.png")
