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

// The period's listening in even slices, a row per item, smoothed well: the poster wants flowing shapes, not every week
function slices(plays, names, lo, hi) {
  const span = hi - lo + 1, n = Math.max(2, Math.min(120, span < 14 ? span : Math.round(span / 3)));
  const t0 = dayToDate(lo).getTime(), t1 = dayToDate(hi + 1).getTime();
  const rows = names.map(() => new Float64Array(n)), at = new Map(names.map((nm, i) => [nm, i]));
  for (const p of plays) {
    const r = at.get(p.artist), i = Math.floor(((p.t - t0) / (t1 - t0)) * n);
    if (r !== undefined && i >= 0 && i < n) rows[r][i] += p.ms;
  }
  const passes = Math.max(4, Math.round(n / 6));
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
  const dates = `${fmtDay(lo)} – ${fmtDay(hi)}`;
  // The art: the key's items (the ones shown), the picked one among them
  const hidden = new Set(state.hidden);
  const names = (state.mixArgs?.[0] ?? []).filter((n) => n !== OTHER && !hidden.has(n) && state.colorSlots.has(n));
  if (name !== null && !names.includes(name)) names.push(name);
  const stream = {
    rows: slices(rangePlays(), names, lo, hi),
    colors: names.map((n) => (state.colorSlots.has(n) ? t.series[state.colorSlots.get(n)] : t.accent)),
    labels: names.map((n) => keyed.title?.get(n) ?? n),
    lit: name === null ? -1 : names.indexOf(name),
  };
  if (name === null) {
    const short = { month: "short", day: "numeric" };
    return {
      eyebrow: "My listening", name: of ? label : `${fmtDay(lo, short)} – ${fmtDay(hi, short)}`, sub: null,
      number: hoursNumber(ranked.reduce((s, [, e]) => s + e.hours, 0)), dates, cover: null, stream, file: "my-listening",
    };
  }
  const i = ranked.findIndex(([n]) => n === name), e = ranked[i]?.[1] ?? { hours: 0, plays: 0 };
  const count = Math.round(e.plays);
  return {
    eyebrow: `My ${i === 0 ? "top" : `#${i + 1}`} ${ONE[state.dim]}${of}`,
    name: keyed.title?.get(name) ?? name, sub: keyed.owner?.get(name) ?? null,
    number: state.dim === "track" ? [count.toLocaleString(), plural(count, "play")] : hoursNumber(e.hours),
    dates, cover: keyed.cover?.get(name), stream, file: name,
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
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], mx = (ax + bx) / 2;
    g.bezierCurveTo(mx, ay, mx, by, bx, by);
  }
}

// The art: the key's items as one flowing stream around a middle line, like the logo's bands. The picked item sits at
// its heart in full colour with a light edge along its top (a pin's outline); the others are their own colours, faint,
// biggest nearest the middle, a hair of the poster between bands. A period card shows them all in colour. Only the
// thickest few dim bands carry their names (the picked one's is the title)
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

  // a few names, where their band is thickest and there's room
  const placed = [], edge = Math.round(n * 0.1), size = Math.round(27 * k);
  g.textBaseline = "middle";
  g.font = `500 ${size}px ${c.sans}`;
  let named = 0;
  for (const b of [...order].sort((a, b) => sum(s.rows[b]) - sum(s.rows[a]))) {
    if (b === s.lit || named >= (s.lit < 0 ? 6 : 4)) continue;
    const j = order.indexOf(b);
    let best = -1, thick = 0;
    for (let i = edge; i < n - edge; i++) {
      const th = edges[j][i] - edges[j + 1][i];
      if (th > thick) { thick = th; best = i; }
    }
    if (best < 0 || thick < size * 1.7) continue;
    let text = s.labels[b];
    while (text.length > 2 && g.measureText(text).width > 380 * k) text = text.slice(0, -2) + "…";
    const w = g.measureText(text).width;
    const x = Math.min(Math.max(xs[best] - w / 2, x0 + 48 * k), x1 - 48 * k - w);
    const y = (edges[j][best] + edges[j + 1][best]) / 2;
    const i0 = Math.floor(((x - x0) / (x1 - x0)) * (n - 1)), i1 = Math.ceil(((x + w - x0) / (x1 - x0)) * (n - 1));
    let fits = true;
    for (let i = Math.max(0, i0); i <= Math.min(n - 1, i1); i++) {
      if (edges[j][i] < y + size * 0.6 || edges[j + 1][i] > y - size * 0.6) { fits = false; break; }
    }
    if (!fits) continue;
    const box = [x - 16, y - size, x + w + 16, y + size];
    if (placed.some((p) => box[0] < p[2] && p[0] < box[2] && box[1] < p[3] && p[1] < box[3])) continue;
    placed.push(box);
    named++;
    g.fillStyle = s.lit < 0 ? alpha(c.bg, 0.8) : alpha(c.ink, 0.62);
    g.fillText(text, x, y);
  }
}
function cover(g, img, w, h) {
  const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
  g.drawImage(img, (w - dw) / 2, (h - dh) * 0.3, dw, dh); // (faces sit high: keep more of the top)
}

async function draw(d, size, img) {
  const H = HEIGHT[size], sq = size === "square", k = sq ? 0.8 : 1, inner = W - 2 * M;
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

  // The words' sizes. A square shows the picture small, beside the name; a story fills its top with it
  const avatar = sq && img ? 176 : 0, textX = M + (avatar ? avatar + 36 : 0);
  const nameFit = fit(g, d.name, W - M - textX, Math.round(136 * k), Math.round(60 * k), (s) => `700 ${s}px ${c.sans}`);
  const nameH = nameFit.lines.length * nameFit.size * 1.02;
  const numSize = Math.round(sq ? 150 : 230), numH = numSize * 0.74;
  const words = 30 * k + 22 * k + nameH + (d.sub ? 22 * k + 44 * k : 0);
  const foot = H - 64 - 44, datesY = foot - 56 * k - 32 * k;

  let textTop, numTop, streamTop, streamBottom;
  if (sq) {
    textTop = M;
    const head = Math.max(avatar, words);
    numTop = datesY - 36 - numH;
    streamTop = textTop + head + 48;
    streamBottom = numTop - 44;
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
  } else {
    streamBottom = datesY - 48;
    if (img) {
      streamTop = streamBottom - 560;
      numTop = streamTop - 64 - numH;
      textTop = numTop - 44 - words;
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
      numTop = textTop + words + 44;
      streamTop = numTop + numH + 72;
    }
  }

  stream(g, d.stream, 0, W, streamTop, streamBottom, k, c);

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
    const sub = fit(g, d.sub, W - M - textX, Math.round(44 * k), Math.round(30 * k), (s) => `500 ${s}px ${c.sans}`);
    g.font = `500 ${sub.size}px ${c.sans}`;
    g.fillText(sub.lines[0], textX, y);
  }

  // The number, its unit beside it on the same baseline
  g.textBaseline = "alphabetic";
  const base = numTop + numH;
  g.fillStyle = c.ink;
  g.font = `700 ${numSize}px ${c.sans}`;
  tight(-numSize * 0.045);
  g.fillText(d.number[0], M - numSize * 0.03, base);
  const nw = g.measureText(d.number[0]).width;
  g.fillStyle = c.ink2;
  g.font = `500 ${Math.round(numSize * 0.26)}px ${c.sans}`;
  tight(0);
  g.fillText(d.number[1], M + nw + numSize * 0.08, base);
  g.shadowBlur = 0;

  g.textBaseline = "top";
  g.fillStyle = c.ink2;
  g.font = `400 ${Math.round(32 * k)}px ${c.mono}`;
  g.fillText(d.dates, M, datesY);

  const lg = await logoImage();
  if (lg) g.drawImage(lg, M, foot, 44, 44);
  g.font = `600 30px ${c.sans}`;
  g.textBaseline = "middle";
  g.fillText(SITE, M + (lg ? 60 : 0), foot + 23);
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
