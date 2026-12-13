// Share cards: a poster of one item (an artist, album, song or genre: whatever the view is about) or of the whole
// period, to post. Its picture fills the top; under it the name, one number (hours, or plays for a song), a line of
// how the listening rose and fell, and the dates. Drawn on a canvas 1080 px wide, as a story (9:16) or a square.
// With no picture (a genre, a lockout, an image that won't load) the line grows into the poster's art instead.
// Opened from the period bar's card button and the open graph's share menu (share.js). The sheet lists the key's
// items to pick from, and saves through the system's share sheet where there is one, a download, or the clipboard.
// The picture is the one the listening mix's key shows (covers.js): known already, or asked for once, like a hover.
import { $, state, rangePlays, rangeTotals, presetLabel, OTHER } from "./state.js";
import { keyedPlays } from "./views.js";
import { coverFor, knownCover } from "./covers.js";
import { tokens, alpha } from "./colors.js";
import { fmtDay } from "./format.js";
import { dayIndex } from "./aggregate.js";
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

// The period's listening in even slices (about a week each), lightly smoothed: one row per item, or one for all
function slices(plays, names, lo, hi) {
  const span = hi - lo + 1, n = Math.max(2, Math.min(60, span < 14 ? span : Math.round(span / 7)));
  const rows = names.map(() => new Float64Array(n)), at = new Map(names.map((nm, i) => [nm, i]));
  for (const p of plays) {
    const r = names.length === 1 && names[0] === null ? 0 : at.get(p.artist);
    if (r === undefined) continue;
    const i = Math.floor(((dayIndex(p.t) - lo) / span) * n);
    if (i >= 0 && i < n) rows[r][i] += p.ms;
  }
  return rows.map((row) => {
    let v = [...row];
    for (let pass = 0; pass < 4; pass++) v = v.map((_, i) => (v[Math.max(0, i - 1)] + v[i] * 2 + v[Math.min(v.length - 1, i + 1)]) / 4);
    return v;
  });
}

function subject(name) {
  const { lo, hi } = state.range, t = tokens();
  const keyed = keyedPlays(state.dim), plays = rangePlays();
  const ranked = [...rangeTotals().items].sort((a, b) => b[1].hours - a[1].hours);
  const colorOf = (n) => { const s = state.colorSlots.get(n); return s === undefined ? t.other : t.series[s]; };
  const label = presetLabel();
  const of = /^\d{4}$/.test(label) ? ` of ${label}` : label === "All time" ? " of all time" : "";
  const dates = `${fmtDay(lo)} – ${fmtDay(hi)}`;
  if (name === null) {
    const top = ranked.slice(0, 5).map(([n]) => n);
    const total = ranked.reduce((s, [, e]) => s + e.hours, 0);
    const short = { month: "short", day: "numeric" };
    return {
      eyebrow: "My listening", name: of ? label : `${fmtDay(lo, short)} – ${fmtDay(hi, short)}`, sub: null,
      number: hoursNumber(total), dates, cover: keyed.cover?.get(top[0]),
      list: ranked.slice(0, 5).map(([n, e]) => ({ name: keyed.title?.get(n) ?? n, hours: hoursNumber(e.hours).join(" ").replace(/ hours?$/, " h"), color: colorOf(n) })),
      colors: top.map(colorOf), rows: slices(plays, top, lo, hi), file: "my-listening",
    };
  }
  const i = ranked.findIndex(([n]) => n === name), e = ranked[i]?.[1] ?? { hours: 0, plays: 0 };
  const plays1 = Math.round(e.plays);
  return {
    eyebrow: `My ${i === 0 ? "top" : `#${i + 1}`} ${ONE[state.dim]}${of}`,
    name: keyed.title?.get(name) ?? name, sub: keyed.owner?.get(name) ?? null,
    number: state.dim === "track" ? [plays1.toLocaleString(), plural(plays1, "play")] : hoursNumber(e.hours),
    dates, cover: keyed.cover?.get(name), list: null,
    colors: [state.colorSlots.has(name) ? colorOf(name) : t.accent], rows: slices(plays, [name], lo, hi),
    file: name,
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

const pointsOf = (vals, x0, x1, top, bottom, max) =>
  vals.map((v, i) => [x0 + (i / (vals.length - 1)) * (x1 - x0), bottom - (v / max) * (bottom - top)]);
// A smooth line through the points, from a new start or carrying on the path
function trace(g, pts, move) {
  if (move) g.moveTo(...pts[0]);
  else g.lineTo(...pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], mx = (ax + bx) / 2;
    g.bezierCurveTo(mx, ay, mx, by, bx, by);
  }
}
// One item's line, filled under (a ribbon, or the art when there's no picture)
function area(g, vals, color, x0, x1, top, bottom, fill) {
  const pts = pointsOf(vals, x0, x1, top, bottom, Math.max(...vals) || 1);
  g.beginPath();
  trace(g, pts, true);
  g.lineTo(x1, bottom);
  g.lineTo(x0, bottom);
  g.closePath();
  g.fillStyle = alpha(color, fill);
  g.fill();
  g.beginPath();
  trace(g, pts, true);
  g.strokeStyle = color;
  g.lineWidth = 6;
  g.lineCap = g.lineJoin = "round";
  g.stroke();
}
// The period's top items as stacked bands (its art when there's no picture)
function bands(g, rows, colors, x0, x1, top, bottom) {
  const n = rows[0].length, sums = Array.from({ length: n }, (_, i) => rows.reduce((s, r) => s + r[i], 0));
  const max = Math.max(...sums) || 1;
  let base = new Array(n).fill(0);
  rows.forEach((row, k) => {
    const upper = base.map((b, i) => b + row[i]);
    g.beginPath();
    trace(g, pointsOf(upper, x0, x1, top, bottom, max), true);
    trace(g, pointsOf(base, x0, x1, top, bottom, max).reverse(), false);
    g.closePath();
    g.fillStyle = alpha(colors[k], 0.88);
    g.fill();
    base = upper;
  });
}
function cover(g, img, w, h) {
  const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
  g.drawImage(img, (w - dw) / 2, (h - dh) * 0.3, dw, dh); // (faces sit high: keep more of the top)
}

async function draw(d, size, img) {
  const H = HEIGHT[size], sq = size === "square";
  if (d.list && sq) d = { ...d, list: d.list.slice(0, 3) }; // (a square has room for three)
  const out = document.createElement("canvas");
  out.width = W;
  out.height = H;
  const g = out.getContext("2d");
  const root = getComputedStyle(document.documentElement);
  const bg = root.getPropertyValue("--poster-bg").trim(), ink = root.getPropertyValue("--poster-ink").trim();
  const ink2 = root.getPropertyValue("--poster-ink-2").trim();
  const sans = tokens().font, mono = root.getPropertyValue("--mono").trim();
  const tight = (px) => { if ("letterSpacing" in g) g.letterSpacing = `${px}px`; };
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);

  // The text, laid out from the foot up so it always ends at the same place
  const k = sq ? 0.82 : 1, inner = W - 2 * M;
  const nameFit = fit(g, d.name, inner, Math.round(136 * k), Math.round(64 * k), (s) => `700 ${s}px ${sans}`);
  const ribbon = img && !d.list && !sq;
  const parts = [
    ["eyebrow", 30 * k, 22 * k],
    ["name", nameFit.lines.length * nameFit.size * 1.02, d.sub ? 22 * k : 40 * k],
    ...(d.sub ? [["sub", 44 * k, 40 * k]] : []),
    ...(d.list ? [["list", d.list.length * 60 * k, 36 * k]] : []),
    ["number", (d.list ? 150 : 230) * k * 0.74, 48 * k],
    ...(ribbon ? [["ribbon", 130, 40]] : []),
    ["dates", 32 * k, 60 * k],
    ["foot", 44, 0],
  ];
  const total = parts.reduce((s, [, h, gap]) => s + h + gap, 0);
  let y = H - 64 - total;
  const at = {};
  for (const [part, h, gap] of parts) { at[part] = [y, h]; y += h + gap; }

  // The picture, fading into the poster above the text; or the line, big, as the art
  if (img) {
    const ph = Math.round(H * (sq ? 0.72 : 0.62));
    g.save();
    g.beginPath();
    g.rect(0, 0, W, ph);
    g.clip();
    cover(g, img, W, ph);
    g.restore();
    const fade = g.createLinearGradient(0, Math.min(ph * 0.4, at.eyebrow[0] - 200), 0, ph);
    fade.addColorStop(0, alpha(bg, 0));
    fade.addColorStop(0.65, alpha(bg, 0.82));
    fade.addColorStop(1, bg);
    g.fillStyle = fade;
    g.fillRect(0, 0, W, ph + 1);
  } else {
    const top = M + 40, bottom = at.eyebrow[0] - 56 * k;
    const glow = g.createRadialGradient(W / 2, bottom, 0, W / 2, bottom, W * 0.8);
    glow.addColorStop(0, alpha(d.colors[0], 0.22));
    glow.addColorStop(1, alpha(d.colors[0], 0));
    g.fillStyle = glow;
    g.fillRect(0, 0, W, bottom);
    if (d.list) bands(g, d.rows, d.colors, 0, W, top, bottom);
    else area(g, d.rows[0], d.colors[0], 0, W, top, bottom, 0.5);
  }

  g.textBaseline = "top";
  g.shadowColor = alpha(bg, 0.55);
  g.shadowBlur = img ? 28 : 0;
  g.fillStyle = ink2;
  g.font = `600 ${Math.round(30 * k)}px ${sans}`;
  tight(4);
  g.fillText(d.eyebrow.toUpperCase(), M, at.eyebrow[0]);

  g.fillStyle = ink;
  g.font = `700 ${nameFit.size}px ${sans}`;
  tight(-nameFit.size * 0.04);
  nameFit.lines.forEach((l, i) => g.fillText(l, M, at.name[0] + i * nameFit.size * 1.02));

  if (d.sub) {
    g.fillStyle = ink2;
    g.font = `500 ${Math.round(44 * k)}px ${sans}`;
    tight(0);
    g.fillText(fit(g, d.sub, inner, Math.round(44 * k), Math.round(30 * k), (s) => `500 ${s}px ${sans}`).lines[0], M, at.sub[0]);
  }

  if (d.list) {
    tight(0);
    d.list.forEach((it, i) => {
      const ly = at.list[0] + i * 60 * k, fs = Math.round(38 * k);
      g.fillStyle = ink2;
      g.font = `400 ${Math.round(30 * k)}px ${mono}`;
      g.fillText(String(i + 1), M, ly + 4 * k);
      g.fillStyle = it.color;
      g.beginPath();
      g.roundRect(M + 44 * k, ly + 8 * k, 24 * k, 24 * k, 6 * k);
      g.fill();
      g.font = `500 ${fs}px ${sans}`;
      const tail = ` · ${it.hours}`, room = inner - 88 * k - (g.measureText(tail).width);
      let nm = it.name;
      while (nm.length > 1 && g.measureText(nm).width > room) nm = nm.slice(0, -2) + "…";
      g.fillStyle = ink;
      g.fillText(nm, M + 88 * k, ly);
      g.fillStyle = ink2;
      g.fillText(tail, M + 88 * k + g.measureText(nm).width, ly);
    });
  }

  // The number, its unit beside it on the same baseline
  const numSize = Math.round((d.list ? 150 : 230) * k);
  g.textBaseline = "alphabetic";
  const base = at.number[0] + at.number[1];
  g.fillStyle = ink;
  g.font = `700 ${numSize}px ${sans}`;
  tight(-numSize * 0.045);
  g.fillText(d.number[0], M - numSize * 0.03, base);
  const nw = g.measureText(d.number[0]).width;
  g.fillStyle = ink2;
  g.font = `500 ${Math.round(numSize * 0.26)}px ${sans}`;
  tight(0);
  g.fillText(d.number[1], M + nw + numSize * 0.08, base);
  g.shadowBlur = 0;

  if (ribbon) area(g, d.rows[0], d.colors[0], M, W - M, at.ribbon[0], at.ribbon[0] + at.ribbon[1], 0.32);

  g.textBaseline = "top";
  g.fillStyle = ink2;
  g.font = `400 ${Math.round(32 * k)}px ${mono}`;
  g.fillText(d.dates, M, at.dates[0]);

  const lg = await logoImage(), fy = at.foot[0];
  if (lg) g.drawImage(lg, M, fy, 44, 44);
  g.font = `600 30px ${sans}`;
  g.textBaseline = "middle";
  g.fillText(SITE, M + (lg ? 60 : 0), fy + 23);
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
