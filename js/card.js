// Share cards: a poster of one item (an artist, album, song or genre: whatever the view is about) or of the whole
// period, to post: its picture, the name, one number (hours, or plays for a song) and the dates, over the site's own
// stream of the key's items, the picked one lit and the rest dimmed behind it. Drawn on a canvas 1080 px wide, as a
// story (9:16, the picture filling the top) or a square (the picture small, beside the name). With no picture (a
// genre, a lockout, an image that won't load, the whole period) the stream takes the room.
// Opened from the period bar's card button and the open graph's share menu (share.js). The sheet lists the key's
// items to pick from, and saves through the system's share sheet where there is one, a download, or the clipboard.
// The picture is the one the listening mix's key shows (covers.js): known already, or asked for once, like a hover.
import { $, state, rangePlays, rangeTotals, presetLabel, OTHER } from "./state.js";
import { keyedPlays } from "./views.js";
import { coverFor, knownCover } from "./covers.js";
import { tokens, alpha, mix } from "./colors.js";
import { fmtDay } from "./format.js";
import { dayToDate } from "./aggregate.js";
import { dur, GROW_MS } from "./motion.js";

const W = 1080, HEIGHT = { story: 1920, square: 1080 };
const M = 80; // the poster's side margin (px of the 1080)
const PICTURE_WAIT_MS = 4000; // a picture not found by then isn't waited for: the line takes its place
const SITE = "Spotify (Un)Wrapped";
const ONE = { artist: "artist", album: "album", track: "song", genre: "genre" };

const dialog = $("card-dialog"), canvas = $("card-canvas"), about = $("card-about"), sizes = $("card-size");
const status = $("card-status");
let pick = { name: null, size: "story" }; // name null: the whole period
let drawn = null; // { blob promise, file name } of the poster on screen
let ticket = 0;

// ---------- What the card says ----------

const plural = (n, one, many = one + "s") => (n === 1 ? one : many);
function hoursNumber(h) {
  if (h < 1) { const m = Math.max(1, Math.round(h * 60)); return [String(m), plural(m, "minute")]; }
  const v = h >= 10 ? Math.round(h) : Math.round(h * 10) / 10;
  return [v.toLocaleString(), plural(v, "hour")];
}

// The period's listening in even slices, a row per item, smoothed a lot: the poster wants calm swells, not every week
function slices(plays, names, lo, hi) {
  const span = hi - lo + 1, n = Math.max(2, Math.min(90, span < 14 ? span : Math.round(span / 3)));
  const t0 = dayToDate(lo).getTime(), t1 = dayToDate(hi + 1).getTime();
  const rows = names.map(() => new Float64Array(n)), at = new Map(names.map((nm, i) => [nm, i]));
  for (const p of plays) {
    const r = at.get(p.artist), i = Math.floor(((p.t - t0) / (t1 - t0)) * n);
    if (r !== undefined && i >= 0 && i < n) rows[r][i] += p.ms;
  }
  const passes = Math.max(4, Math.round(2 * (n / 13) ** 2)); // (a blur about a thirteenth of the period wide: long, calm swells)
  return rows.map((row) => {
    let v = [...row];
    for (let pass = 0; pass < passes; pass++) v = v.map((_, i) => (v[Math.max(0, i - 1)] + v[i] * 2 + v[Math.min(v.length - 1, i + 1)]) / 4);
    return v;
  });
}

function subject(name) {
  const { lo, hi } = state.range, t = tokens();
  const keyed = keyedPlays(state.dim);
  const ranked = [...rangeTotals().items].sort((a, b) => b[1].hours - a[1].hours);
  const label = presetLabel();
  const of = /^\d{4}$/.test(label) ? ` of ${label}` : label === "All time" ? " of all time" : "";
  // The window the number is about, beside it: a period inside one year names the year once
  const short = { month: "short", day: "numeric" }, y0 = dayToDate(lo).getFullYear(), y1 = dayToDate(hi).getFullYear();
  const dates = { range: y0 === y1 ? `${fmtDay(lo, short)} – ${fmtDay(hi, short)}, ${y0}` : `${fmtDay(lo)} – ${fmtDay(hi)}` };
  // The art: the key's items (the ones shown), the picked one among them
  const hidden = new Set(state.hidden);
  const names = (state.mixArgs?.[0] ?? []).filter((n) => n !== OTHER && !hidden.has(n) && state.colorSlots.has(n));
  if (name !== null && !names.includes(name)) names.push(name);
  const stream = {
    rows: slices(rangePlays(), names, lo, hi),
    colors: names.map((n) => (state.colorSlots.has(n) ? t.series[state.colorSlots.get(n)] : t.accent)),
    labels: names.map((n) => keyed.title?.get(n) ?? n),
    ranks: names.map((n) => ranked.findIndex(([r]) => r === n) + 1),
    hours: names.map((n) => rangeTotals().items.get(n)?.hours ?? 0),
    lit: name === null ? -1 : names.indexOf(name),
  };
  if (name === null) {
    return {
      eyebrow: "My listening", name: of ? label : `${fmtDay(lo, short)} – ${fmtDay(hi, short)}`, sub: null,
      number: hoursNumber(ranked.reduce((s, [, e]) => s + e.hours, 0)), ...dates, cover: null, stream, file: "my-listening",
    };
  }
  const i = ranked.findIndex(([n]) => n === name), e = ranked[i]?.[1] ?? { hours: 0, plays: 0 };
  const count = Math.round(e.plays);
  return {
    eyebrow: `My ${i === 0 ? "top" : `#${i + 1}`} ${ONE[state.dim]}${of}`,
    name: keyed.title?.get(name) ?? name, sub: keyed.owner?.get(name) ?? null,
    number: state.dim === "track" ? [count.toLocaleString(), plural(count, "play")] : hoursNumber(e.hours),
    ...dates, cover: keyed.cover?.get(name), stream, file: name,
  };
}

// ---------- The picture ----------

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function pictureOf(desc) {
  if (!desc?.ids?.length) return null;
  let url = knownCover(desc);
  if (url === undefined) url = await Promise.race([coverFor(desc, { soon: true }), wait(PICTURE_WAIT_MS).then(() => "")]);
  if (!url) return null;
  const img = new Image();
  img.crossOrigin = "anonymous"; // (Spotify's image server allows it, so the canvas can still be saved)
  img.src = url;
  return img.decode().then(() => img, () => null);
}

let logo = null;
const logoImage = () => (logo ??= new Promise((resolve) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = "img/logo-dark.svg"; // (the poster is always dark)
}));

// ---------- Drawing ----------

function wrap(g, text, maxW) {
  const words = text.split(/\s+/), lines = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (g.measureText(next).width <= maxW) line = next;
    else { if (line) lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines.some((l) => g.measureText(l).width > maxW) ? null : lines;
}
// The largest size that fits: one line if it can stay big, else two, else two cut short
function fit(g, text, maxW, size, min, font) {
  for (const [n, floor] of [[1, size * 0.72], [2, min]]) {
    for (let s = size; s >= floor; s -= 4) {
      g.font = font(s);
      const lines = wrap(g, text, maxW);
      if (lines && lines.length <= n) return { size: s, lines };
    }
  }
  g.font = font(min);
  let lines = [], rest = text;
  for (let k = 0; k < 2 && rest; k++) {
    let cut = rest.length;
    while (cut > 1 && g.measureText(rest.slice(0, cut) + (cut < rest.length ? "…" : "")).width > maxW) cut--;
    const sp = rest.lastIndexOf(" ", cut);
    if (k === 0 && cut < rest.length && sp > cut * 0.5) cut = sp;
    lines.push(rest.slice(0, cut).trim() + (k === 1 && cut < rest.length ? "…" : ""));
    rest = rest.slice(cut).trim();
  }
  return { size: min, lines };
}

// A smooth line through the points, from a new start or carrying on the path
function trace(g, pts, move) {
  if (move) g.moveTo(...pts[0]);
  else g.lineTo(...pts[0]);
  // (Catmull-Rom: each point keeps the slope its neighbours give it, so a slope runs smooth instead of in steps)
  const p = (i) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = p(i - 2), [x1, y1] = p(i - 1), [x2, y2] = p(i), [x3, y3] = p(i + 1);
    g.bezierCurveTo(x1 + (x2 - x0) / 6, y1 + (y2 - y0) / 6, x2 - (x3 - x1) / 6, y2 - (y3 - y1) / 6, x2, y2);
  }
}

// The art: the key's items as one flowing stream around a middle line, like the logo's bands. The picked item sits at
// its heart in full colour with a light edge along its top (a pin's outline); the others are their own colours, faint,
// biggest nearest the middle. A period card shows them all in colour, a hair of the poster between bands. The names
// are in the ranked key under it (key()), not on the bands
function stream(g, s, x0, x1, top, bottom, k, c) {
  const n = s.rows[0]?.length ?? 0, m = s.rows.length;
  if (!m) return;
  const sum = (r) => r.reduce((a, v) => a + v, 0);
  // inside-out: the picked one (or the biggest) in the middle, the rest alternating above and below by size
  const bySize = s.rows.map((_, b) => b).filter((b) => b !== s.lit).sort((a, b) => sum(s.rows[b]) - sum(s.rows[a]));
  const order = [s.lit >= 0 ? s.lit : bySize.shift()];
  bySize.forEach((b, i) => (i % 2 ? order.push(b) : order.unshift(b)));
  const tot = Array.from({ length: n }, (_, i) => s.rows.reduce((a, r) => a + r[i], 0));
  const room = Math.min(bottom - top, (x1 - x0) * 0.7); // (taller than that, the waves turn to spikes)
  const max = Math.max(...tot) || 1, mid = (top + bottom) / 2, h = room / max;
  const edges = [tot.map((v) => mid + (v * h) / 2)]; // (from the bottom up)
  for (const b of order) edges.push(edges.at(-1).map((y, i) => y - s.rows[b][i] * h));
  const xs = Array.from({ length: n }, (_, i) => x0 + (i / (n - 1)) * (x1 - x0));
  const pts = (ys) => ys.map((y, i) => [xs[i], y]);
  const shape = (j) => {
    g.beginPath();
    trace(g, pts(edges[j + 1]), true);
    trace(g, pts(edges[j]).reverse(), false);
    g.closePath();
  };
  const mid0 = order.indexOf(s.lit >= 0 ? s.lit : order[Math.floor(order.length / 2)]);
  order.forEach((b, j) => {
    shape(j);
    g.fillStyle = s.lit < 0 ? alpha(s.colors[b], 0.8) : b === s.lit ? s.colors[b] : alpha(s.colors[b], 0.13);
    g.fill();
  });
  const line = (j, color, width) => {
    g.beginPath();
    trace(g, pts(edges[j]), true);
    g.strokeStyle = color;
    g.lineWidth = width * k;
    g.lineCap = g.lineJoin = "round";
    g.stroke();
  };
  if (s.lit < 0) for (let j = 1; j < order.length; j++) line(j, c.bg, 3); // (a hair of the poster between bands)
  else {
    // each faint band's line along its outer edge, as the chart draws a band at rest; the picked one outlined
    order.forEach((b, j) => { if (b !== s.lit) line(j < mid0 ? j : j + 1, alpha(s.colors[b], 0.6), 2.5); });
    const light = mix(s.colors[s.lit], "#ffffff", 0.45);
    line(mid0, light, 3);
    line(mid0 + 1, light, 3);
  }
}
// The ranked key under the stream, every item in it: rank, a dot of the item's colour, its name and hours. The picked
// item bright and bold, the rest quieter
function key(g, s, x, top, width, rowH, k, c) {
  const items = s.rows.map((_, b) => b).sort((a, b) => s.hours[b] - s.hours[a]);
  const size = Math.round(30 * k), small = `400 ${Math.round(24 * k)}px ${c.mono}`;
  g.textBaseline = "middle";
  items.forEach((b, i) => {
    const cy = top + i * rowH + rowH / 2;
    const picked = b === s.lit, quiet = s.lit >= 0 && !picked;
    g.font = small;
    g.fillStyle = alpha(c.ink2, quiet ? 0.7 : 1);
    g.textAlign = "right";
    g.fillText(String(s.ranks[b] || ""), x + 34 * k, cy + 1);
    g.textAlign = "left";
    g.fillStyle = s.colors[b];
    g.beginPath();
    g.arc(x + 58 * k, cy, 9 * k, 0, Math.PI * 2);
    g.fill();
    const hrs = hoursNumber(s.hours[b]).join(" ").replace(/ hours?$/, " h").replace(/ minutes?$/, " min");
    const hw = g.measureText(hrs).width;
    g.font = `${picked ? 700 : 500} ${size}px ${c.sans}`;
    let name = s.labels[b];
    while (name.length > 2 && g.measureText(name).width > width - 96 * k - hw) name = name.slice(0, -2) + "…";
    g.fillStyle = quiet ? alpha(c.ink, 0.72) : c.ink;
    g.fillText(name, x + 80 * k, cy);
    const nw = g.measureText(name).width;
    g.font = small;
    g.fillStyle = alpha(c.ink2, quiet ? 0.7 : 1);
    g.fillText(hrs, x + 80 * k + nw + 16 * k, cy + 1);
  });
}

function cover(g, img, w, h) {
  const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
  g.drawImage(img, (w - dw) / 2, (h - dh) * 0.3, dw, dh); // (faces sit high: keep more of the top)
}

async function draw(d, size, img) {
  const H = HEIGHT[size], sq = size === "square", k = sq ? 0.8 : 1;
  const out = document.createElement("canvas");
  out.width = W;
  out.height = H;
  const g = out.getContext("2d");
  const root = getComputedStyle(document.documentElement), css = (v) => root.getPropertyValue(v).trim();
  const t = tokens();
  const c = { t, bg: css("--poster-bg"), ink: css("--poster-ink"), ink2: css("--poster-ink-2"), sans: t.font, mono: css("--mono") };
  const tight = (px) => { if ("letterSpacing" in g) g.letterSpacing = `${px}px`; };
  g.fillStyle = c.bg;
  g.fillRect(0, 0, W, H);

  // The top: eyebrow, name (and its artist), then the number with its unit and the window it counts, side by side,
  // or the window under them when there's no room. A square shows the picture small beside all of it; a story fills
  // its top with the picture
  const avatar = sq && img ? 176 : 0, textX = M + (avatar ? avatar + 36 : 0), textW = W - M - textX;
  const nameFit = fit(g, d.name, textW, Math.round(136 * k), Math.round(60 * k), (s) => `700 ${s}px ${c.sans}`);
  const nameH = nameFit.lines.length * nameFit.size * 1.02;
  const numSize = sq ? 112 : 230, capH = numSize * 0.74, gap = numSize * 0.09;
  const numFont = `700 ${numSize}px ${c.sans}`, unitFont = `500 ${Math.round(numSize * (sq ? 0.3 : 0.26))}px ${c.sans}`;
  const rangeSize = Math.round(sq ? 26 : 32), rangeFont = `400 ${rangeSize}px ${c.mono}`;
  tight(-numSize * 0.045);
  g.font = numFont;
  const nw = g.measureText(d.number[0]).width;
  tight(0);
  g.font = unitFont;
  const uw = g.measureText(d.number[1]).width;
  g.font = rangeFont;
  const rw = g.measureText(d.range).width;
  const beside = nw + gap + Math.max(uw, rw) <= textW; // (else the window goes under the number)
  const numH = capH + (beside ? 0 : rangeSize * 1.9);
  const words = 30 * k + 22 * k + nameH + (d.sub ? 22 * k + 44 * k : 0) + 36 * k + numH;

  // The foot: the ranked key on the left, the logo and the site's name at the right, level with its last row
  const rowH = 46 * k, listH = d.stream.rows.length * rowH, rightW = 360 * k;
  const blockTop = H - (sq ? 56 : 64) - listH;
  let textTop, streamTop, streamBottom = blockTop - (sq ? 40 : 56);
  if (sq) {
    textTop = M;
    const head = Math.max(avatar, words);
    streamTop = textTop + head + 40;
    if (avatar) {
      const ay = textTop + (head - avatar) / 2;
      g.save();
      g.beginPath();
      if (state.dim === "artist") g.arc(M + avatar / 2, ay + avatar / 2, avatar / 2, 0, Math.PI * 2);
      else g.roundRect(M, ay, avatar, avatar, 14);
      g.clip();
      g.drawImage(img, M, ay, avatar, avatar);
      g.restore();
    }
    textTop += (head - words) / 2;
  } else if (img) {
    streamTop = streamBottom - 400;
    textTop = streamTop - 64 - words;
    const ph = Math.round(textTop + 240);
    g.save();
    g.beginPath();
    g.rect(0, 0, W, ph);
    g.clip();
    cover(g, img, W, ph);
    g.restore();
    const fade = g.createLinearGradient(0, ph * 0.45, 0, ph);
    fade.addColorStop(0, alpha(c.bg, 0));
    fade.addColorStop(0.6, alpha(c.bg, 0.8));
    fade.addColorStop(1, c.bg);
    g.fillStyle = fade;
    g.fillRect(0, 0, W, ph + 1);
  } else {
    textTop = M + 40;
    streamTop = textTop + words + 72;
  }

  stream(g, d.stream, 0, W, streamTop, streamBottom, k, c);
  key(g, d.stream, M, blockTop, W - 2 * M - rightW, rowH, k, c);

  g.textBaseline = "top";
  g.shadowColor = alpha(c.bg, 0.55);
  g.shadowBlur = img && !sq ? 28 : 0;
  let y = textTop;
  g.fillStyle = d.stream.lit >= 0 ? mix(d.stream.colors[d.stream.lit], "#ffffff", 0.3) : c.ink2; // (ties the name to its band)
  g.font = `600 ${Math.round(30 * k)}px ${c.sans}`;
  tight(4 * k);
  g.fillText(d.eyebrow.toUpperCase(), textX, y);
  y += 52 * k;
  g.fillStyle = c.ink;
  g.font = `700 ${nameFit.size}px ${c.sans}`;
  tight(-nameFit.size * 0.04);
  nameFit.lines.forEach((l, i) => g.fillText(l, textX, y + i * nameFit.size * 1.02));
  y += nameH + 22 * k;
  if (d.sub) {
    g.fillStyle = c.ink2;
    tight(0);
    const sub = fit(g, d.sub, textW, Math.round(44 * k), Math.round(30 * k), (s) => `500 ${s}px ${c.sans}`);
    g.font = `500 ${sub.size}px ${c.sans}`;
    g.fillText(sub.lines[0], textX, y);
    y += 44 * k;
  }
  y += 36 * k - 22 * k;

  // The number; beside it its unit over the window it counts (both ending on the number's baseline)
  g.textBaseline = "alphabetic";
  const base = y + capH, nx = textX - numSize * 0.03;
  g.fillStyle = c.ink;
  g.font = numFont;
  tight(-numSize * 0.045);
  g.fillText(d.number[0], nx, base);
  tight(0);
  g.fillStyle = c.ink2;
  g.font = unitFont;
  g.fillText(d.number[1], nx + nw + gap, beside ? base - rangeSize * 1.5 : base);
  g.font = rangeFont;
  g.fillText(d.range, beside ? nx + nw + gap : textX, beside ? base : base + rangeSize * 1.7);
  g.shadowBlur = 0;

  // the logo and the site's name, level with the key's last row
  const lg = await logoImage(), fy = blockTop + listH - rowH / 2;
  g.textAlign = "right";
  g.textBaseline = "middle";
  g.font = `600 ${Math.round(30 * k)}px ${c.sans}`;
  g.fillText(SITE, W - M, fy);
  const sw = g.measureText(SITE).width, ls = Math.round(44 * k);
  if (lg) g.drawImage(lg, W - M - sw - ls - 14 * k, fy - ls / 2, ls, ls);
  g.textAlign = "left";
  return out;
}

// ---------- The sheet ----------

const fileName = (s) => `unwrapped-${String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "card"}.png`;

async function render() {
  const mine = ++ticket;
  const d = subject(pick.name);
  canvas.classList.add("swapping");
  const [img] = await Promise.all([
    pictureOf(d.cover),
    document.fonts.load(`700 100px ${tokens().font}`).catch(() => {}),
    wait(dur(GROW_MS)), // (the old poster fades out meanwhile)
  ]);
  if (mine !== ticket) return;
  const out = await draw(d, pick.size, img);
  if (mine !== ticket) return;
  canvas.width = out.width;
  canvas.height = out.height;
  canvas.getContext("2d").drawImage(out, 0, 0);
  canvas.dataset.size = pick.size;
  canvas.classList.remove("swapping");
  drawn = { blob: new Promise((r) => out.toBlob(r, "image/png")), name: fileName(d.file) };
}

function paintAbout() {
  const t = tokens();
  const names = (state.mixArgs?.[0] ?? []).filter((n) => n !== OTHER && state.colorSlots.has(n));
  const keyed = keyedPlays(state.dim);
  const chip = (name, text, color) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "card-chip";
    b.setAttribute("aria-pressed", String(pick.name === name));
    const dot = document.createElement("i");
    dot.style.background = color;
    b.append(dot, document.createTextNode(text));
    b.addEventListener("click", () => {
      if (pick.name === name) return;
      pick.name = name;
      for (const c of about.children) c.setAttribute("aria-pressed", String(c === b));
      render();
    });
    return b;
  };
  about.replaceChildren(
    chip(null, "The whole period", t.secondary),
    ...names.map((n) => chip(n, keyed.title?.get(n) ?? n, t.series[state.colorSlots.get(n)])),
  );
}

// Opens the sheet on `name`, else the first pin, else the period's top item
export function openCardMaker(name) {
  const ranked = [...rangeTotals().items].sort((a, b) => b[1].hours - a[1].hours);
  const shown = new Set(state.mixArgs?.[0] ?? []);
  pick.name = name ?? state.pinned.find((n) => shown.has(n)) ?? ranked[0]?.[0] ?? null;
  status.textContent = "";
  paintAbout();
  for (const b of sizes.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.size === pick.size));
  dialog.showModal();
  render();
}

for (const b of sizes.querySelectorAll("button")) {
  b.addEventListener("click", () => {
    if (pick.size === b.dataset.size) return;
    pick.size = b.dataset.size;
    for (const c of sizes.querySelectorAll("button")) c.setAttribute("aria-pressed", String(c === b));
    render();
  });
}

const say = (text, ms = 1600) => {
  status.textContent = text;
  clearTimeout(say.t);
  say.t = setTimeout(() => (status.textContent = ""), ms);
};
async function fileNow() {
  const blob = await drawn?.blob;
  return blob ? new File([blob], drawn.name, { type: "image/png" }) : null;
}

// The system's share sheet (phones, and some computers), where it takes pictures
const probe = new File([new Blob()], "x.png", { type: "image/png" });
$("card-share").hidden = !navigator.canShare?.({ files: [probe] });
$("card-download").className = $("card-share").hidden ? "primary" : "ghost"; // (one main button)
$("card-copy").hidden = !(window.ClipboardItem && navigator.clipboard?.write);

$("card-share").addEventListener("click", async () => {
  const file = await fileNow();
  if (!file) return;
  try {
    await navigator.share({ files: [file] });
  } catch (err) {
    if (err.name !== "AbortError") say("Couldn't open the share sheet");
  }
});
$("card-download").addEventListener("click", async () => {
  const file = await fileNow();
  if (!file) return;
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  say("Downloaded ✓");
});
$("card-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": drawn.blob })]);
    say("Copied ✓");
  } catch {
    say("Couldn't copy the image");
  }
});
$("card-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); }); // (the backdrop)
dialog.addEventListener("close", () => ticket++);
$("card-button").addEventListener("click", () => openCardMaker());
