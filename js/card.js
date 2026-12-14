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
const PICTURE_WAIT_MS = 4000; // a picture not found by then isn't waited for: the line takes its place
const ONE = { artist: "artist", album: "album", track: "song", genre: "genre" };

const dialog = $("card-dialog"), canvas = $("card-canvas"), about = $("card-about"), sizes = $("card-size"), styles = $("card-style");
const whole = $("card-whole"), mark = $("card-mark");
const status = $("card-status");
let pick = { name: null, whole: false, size: "story", style: "lines", mark: true }; // whole: the card is of the period
try { pick.mark = localStorage.getItem("card-mark") !== "0"; } catch {} // name null: the whole period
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
    // (the number is the hero: no name, the eyebrow says whose and when)
    const eyebrow = /^\d{4}$/.test(label) ? `My ${label} in music` : label === "All time" ? "My listening, all time" : "My listening";
    return {
      eyebrow, name: null, sub: null,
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
  const load = (src) => {
    const img = new Image();
    img.crossOrigin = "anonymous"; // (Spotify's image server allows it, so the canvas can still be saved)
    img.src = src;
    return img.decode().then(() => img, () => null);
  };
  // The site keeps the small size (160 or 300 px), fine for a key's dot but blurry across a poster. Spotify's image
  // server keeps each picture at 640 px under the same ID with another size code: that one, else the small one.
  // (Its image server, not the Web API: this costs no Spotify calls)
  const big = url.replace(/(ab676161)0000(?:f178|5174)/, "$10000e5eb").replace(/(ab67616d)0000(?:1e02|4851)/, "$10000b273");
  return (big !== url && (await load(big))) || load(url);
}

// The mark for now: the logo study's "One big inset" (a green sticker peeled down over itself, one rounded cut in
// what's left), its cut the poster's own colour. (Not the site's logo yet, so it's drawn here rather than from img/)
const MARK = (bg) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><clipPath id="k"><rect x="0" y="37" width="100" height="100"/></clipPath></defs>
<g transform="translate(50 50) scale(1.105) translate(-50 -62.5)"><g clip-path="url(#k)"><circle cx="50" cy="50" r="38" fill="#1DB954"/>
<path d="M27 79.3 Q50 65.5 73 79.3" stroke="${bg}" stroke-width="7.5" fill="none" stroke-linecap="round"/><circle cx="50" cy="24" r="38" fill="#c4f2d3"/></g></g></svg>`;
const logos = new Map();
const logoImage = (bg) => {
  if (!logos.has(bg)) logos.set(bg, new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(MARK(bg));
  }));
  return logos.get(bg);
};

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

// The art: the key's items as one flowing stream around a middle line, like the logo's bands, edge to edge with no
// outlines. The picked item sits at its heart in full colour; the others are one quiet grey, so one colour
// speaks. A period card shows them all in colour. The names are in the key (key()), each dot the colour its band has
// The chart's look, from the dark theme's tokens (the poster is always dark): a band's tint at rest (--shade-band) and
// pinned (--shade-pin); the others dimmed further than the site does (--shade-dim 0.06, --fade-dim 0.3), so the
// picked one carries the poster; the outlines' widths (the chart's 1.5 and 2.5 px, at the poster's scale); and the
// key's dots dimmed only a little (the site's --dim-item is 0.45: the key still has to say who is who)
const CHART = { shade: { rest: 0.2, pin: 0.4, dim: 0.035 }, fadeDim: 0.18, dimItem: 0.75, edge: 2.5, pinEdge: 4.5 };
// A band's colour as the key's dot shows it: its own when it's picked or on a period card; behind a picked one, the
// others' grey, or (Chart) their own colours, a little dimmed
const sunk = (s, b, c) =>
  s.lit < 0 || b === s.lit ? s.colors[b] : s.style === "chart" ? mix(c.bg, s.colors[b], CHART.dimItem) : mix(c.ink, c.bg, 0.9);
function stream(g, s, x0, x1, top, bottom, k, c) {
  const n = s.rows[0]?.length ?? 0, m = s.rows.length;
  if (!m) return;
  const sum = (r) => r.reduce((a, v) => a + v, 0);
  // inside-out: the picked one (or the biggest) in the middle, the rest alternating above and below by size
  const bySize = s.rows.map((_, b) => b).filter((b) => b !== s.lit).sort((a, b) => sum(s.rows[b]) - sum(s.rows[a]));
  const order = [s.lit >= 0 ? s.lit : bySize.shift()], centre = order[0];
  bySize.forEach((b, i) => (i % 2 ? order.push(b) : order.unshift(b)));
  const tot = Array.from({ length: n }, (_, i) => s.rows.reduce((a, r) => a + r[i], 0));
  const room = Math.min(bottom - top, (x1 - x0) * 0.7); // (taller than that, the waves turn to spikes)
  const max = Math.max(...tot) || 1, mid = (top + bottom) / 2, h = room / max;
  const edges = [tot.map((v) => mid + (v * h) / 2)]; // (from the bottom up)
  for (const b of order) edges.push(edges.at(-1).map((y, i) => y - s.rows[b][i] * h));
  const xs = Array.from({ length: n }, (_, i) => x0 + (i / (n - 1)) * (x1 - x0));
  const pts = (ys) => ys.map((y, i) => [xs[i], y]);
  const style = s.style; // (a draft: lines, chart or glow, picked in the sheet)
  const area = (top, bot) => { g.beginPath(); trace(g, pts(top), true); trace(g, pts(bot).reverse(), false); g.closePath(); };
  const grey = () => mix(c.ink, c.bg, 0.9); // (the others, one quiet tone)
  const flat = (gg = g) => {
    for (let j = order.length - 1; j >= 0; j--) {
      const b = order[j];
      gg.beginPath(); trace(gg, pts(edges[j + 1]), true); trace(gg, pts(edges[0]).reverse(), false); gg.closePath();
      gg.fillStyle = s.lit >= 0 && b !== s.lit ? grey() : sunk(s, b, c);
      gg.fill();
    }
  };
  const line = (ys, color, w) => {
    g.beginPath(); trace(g, pts(ys), true);
    g.strokeStyle = color; g.lineWidth = w * k; g.lineCap = g.lineJoin = "round"; g.stroke();
  };
  const L = order.indexOf(s.lit);
  // Which band a boundary's line belongs to: each band's outer edge (away from the middle), the middle band both its
  // edges, so every boundary has exactly one line
  const mid0 = order.indexOf(centre);
  const owner = (j) => order[j <= mid0 ? j : j - 1];
  if (style === "lines") {
    // a ridgeline print: every boundary a fine line over the faintest shading of its band; the picked band filled.
    // (A period card: each band a breath of its colour, each line its band's colour)
    order.forEach((b, j) => {
      if (b === s.lit) return;
      area(edges[j + 1], edges[j]);
      g.fillStyle = s.lit >= 0 ? alpha(c.ink, j % 2 ? 0.045 : 0.03) : alpha(s.colors[b], 0.09);
      g.fill();
    });
    if (L >= 0) { area(edges[L + 1], edges[L]); g.fillStyle = s.colors[s.lit]; g.fill(); }
    edges.forEach((ys, j) => {
      if (L >= 0 && (j === L || j === L + 1)) return;
      line(ys, s.lit >= 0 ? mix(c.ink, c.bg, 0.7) : s.colors[owner(j)], 1.3); // (opaque: where lines meet they don't brighten)
    });
    // the picked band outlined too, a lighter line of its own colour, a touch heavier (a pin outlines)
    if (L >= 0) for (const ys of [edges[L], edges[L + 1]]) line(ys, mix(s.colors[s.lit], "#ffffff", 0.6), 2.4);
  } else if (style === "glow") {
    // soft: the stream fading out toward its outer edges, the picked band glowing in it
    const off = document.createElement("canvas");
    off.width = g.canvas.width; off.height = g.canvas.height;
    const o = off.getContext("2d");
    flat(o);
    const lo = Math.min(...edges.at(-1)), hi = Math.max(...edges[0]);
    if (L < 0) {
      // (a period card's colours fade toward the stream's outer edges; behind a picked band the others stay one grey)
      const fade = o.createLinearGradient(0, lo, 0, hi);
      fade.addColorStop(0, "rgba(0,0,0,0.15)"); fade.addColorStop(0.5, "rgba(0,0,0,1)"); fade.addColorStop(1, "rgba(0,0,0,0.15)");
      o.globalCompositeOperation = "destination-in";
      o.fillStyle = fade; o.fillRect(0, 0, off.width, off.height);
    }
    g.drawImage(off, 0, 0);
    if (L >= 0) {
      g.save();
      g.shadowColor = alpha(s.colors[s.lit], 0.7); g.shadowBlur = 60 * k;
      area(edges[L + 1], edges[L]);
      const gr = g.createLinearGradient(0, lo, 0, hi);
      gr.addColorStop(0, mix(s.colors[s.lit], "#ffffff", 0.35)); gr.addColorStop(1, s.colors[s.lit]);
      g.fillStyle = gr; g.fill();
      g.restore();
    }
  } else if (style === "chart") {
    // The site's chart with the picked item pinned (the hover/pin rule): every band a tint of its own colour, outlined
    // on both edges in it, inset so neighbours' outlines sit side by side. Pinned: a deeper tint and a thicker outline;
    // the others a faint tint and faded outlines. A period card is the chart at rest
    const look = (b) => (L < 0 ? "rest" : b === s.lit ? "pin" : "dim");
    order.forEach((b, j) => {
      const lk = look(b), w = (lk === "pin" ? CHART.pinEdge : CHART.edge) * k;
      g.save();
      area(edges[j + 1], edges[j]);
      g.fillStyle = mix(c.bg, s.colors[b], CHART.shade[lk]);
      g.fill();
      g.clip(); // (half of each outline is clipped away: the inset)
      g.globalAlpha = lk === "dim" ? CHART.fadeDim : 1;
      for (const ys of [edges[j], edges[j + 1]]) line(ys, s.colors[b], 2 * w / k);
      g.restore();
    });
  }
}
// The ranked key under the stream, every item, in columns read down: rank, a dot of the colour the stream gives it,
// the name, and its hours set flush right (the key ranks by hours, a song card's number is plays). The picked item bold and bright, the rest a step back
function key(g, s, x, top, width, cols, rowH, k, c) {
  const items = s.rows.map((_, b) => b).sort((a, b) => s.hours[b] - s.hours[a]);
  const per = Math.ceil(items.length / cols), gutter = 96 * k, colW = (width - gutter * (cols - 1)) / cols;
  const name = Math.round(30 * k), small = Math.round(25 * k);
  g.textBaseline = "alphabetic";
  items.forEach((b, i) => {
    const cx = x + Math.floor(i / per) * (colW + gutter), base = top + (i % per) * rowH + rowH * 0.62;
    const picked = b === s.lit, quiet = s.lit >= 0 && !picked;
    g.font = `500 ${small}px ${c.sans}`;
    g.fillStyle = alpha(c.ink2, 0.7);
    g.textAlign = "right";
    g.fillText(String(s.ranks[b] || ""), cx + 26 * k, base);
    const hrs = hoursNumber(s.hours[b]).join(" ").replace(/ hours?$/, " h").replace(/ minutes?$/, " min");
    g.fillStyle = picked ? c.ink : c.ink2;
    g.fillText(hrs, cx + colW, base);
    const hw = g.measureText(hrs).width;
    g.textAlign = "left";
    g.fillStyle = sunk(s, b, c);
    g.beginPath();
    g.arc(cx + 50 * k, base - name * 0.36, 7 * k, 0, Math.PI * 2);
    g.fill();
    g.font = `${picked ? 700 : 500} ${name}px ${c.sans}`;
    const room = colW - 72 * k - hw - 20 * k;
    let label = s.labels[b];
    while (label.length > 2 && g.measureText(label).width > room) label = label.slice(0, -2).trimEnd() + "…";
    g.fillStyle = quiet ? alpha(c.ink, 0.74) : c.ink;
    g.fillText(label, cx + 72 * k, base);
  });
}

function cover(g, img, w, h) {
  const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
  g.drawImage(img, (w - dw) / 2, (h - dh) * 0.3, dw, dh); // (faces sit high: keep more of the top)
}

// The poster, on one grid: a margin all round, everything flush to its left edge (the key's hours to its right), and
// gaps from one scale. Top to bottom: the picture (a story's top, fading into the poster; a square's, small beside
// the words), the words (eyebrow, name, the number with its unit over the window it counts), the stream, the ranked
// key, and the logo under a hairline. The stream takes whatever room is left. One family, Inter: the name bold, the
// number regular and large, everything else small
async function draw(d, size, img, withMark = true) {
  const H = HEIGHT[size], sq = size === "square", k = sq ? 0.78 : 1, M = sq ? 72 : 88;
  const out = document.createElement("canvas");
  out.width = W;
  out.height = H;
  const g = out.getContext("2d");
  const root = getComputedStyle(document.documentElement), css = (v) => root.getPropertyValue(v).trim();
  const t = tokens();
  const c = { t, bg: css("--poster-bg"), ink: css("--poster-ink"), ink2: css("--poster-ink-2"), sans: t.font };
  const track = (px) => { if ("letterSpacing" in g) g.letterSpacing = `${px}px`; };
  const lit = d.stream.lit >= 0 ? d.stream.colors[d.stream.lit] : null;
  g.fillStyle = c.bg;
  g.fillRect(0, 0, W, H);

  // ----- measure the words -----
  const avatar = sq && img ? 184 : 0, textX = M + (avatar ? avatar + 40 : 0), textW = W - M - textX;
  const eyeSize = Math.round(26 * k), eyeGap = 26 * k;
  const nameFit = d.name === null ? { size: 0, lines: [] } : fit(g, d.name, textW, Math.round(132 * k), Math.round(60 * k), (s) => `700 ${s}px ${c.sans}`);
  const lead = nameFit.size * 1.0, nameH = nameFit.lines.length ? (nameFit.lines.length - 1) * lead + nameFit.size * 0.74 : 0; // (cap to baseline)
  const subSize = Math.round(40 * k), subH = d.sub ? 30 * k + subSize * 0.74 : 0;
  const numSize = (d.name === null ? 1.3 : 1) * (sq ? 150 : 210), numCap = numSize * 0.73, numGap = numSize * 0.1;
  const unitSize = Math.round(numSize * 0.22), dateSize = Math.round(28 * k);
  const numFont = `400 ${numSize}px ${c.sans}`, unitFont = `500 ${unitSize}px ${c.sans}`, dateFont = `400 ${dateSize}px ${c.sans}`;
  track(-numSize * 0.05);
  g.font = numFont;
  const nw = g.measureText(d.number[0]).width;
  track(0);
  g.font = unitFont;
  const uw = g.measureText(d.number[1]).width;
  g.font = dateFont;
  const dw = g.measureText(d.range).width;
  const beside = nw + numGap + Math.max(uw, dw) <= textW; // (else the window goes under the number)
  const numH = numCap + (beside ? 0 : dateSize * 1.9);
  const toNum = (d.name === null ? 32 : sq ? 52 : 64) * k;
  const words = eyeSize * 0.74 + (nameH ? eyeGap : 0) + nameH + subH + toNum + numH; // (eyebrow cap to number baseline)

  // ----- the foot and the key, from the bottom up -----
  const n = d.stream.rows.length, cols = sq || n > 5 ? 2 : 1, rowH = 50 * k, keyH = Math.ceil(n / cols) * rowH;
  const footSize = Math.round(24 * k), footBase = H - M + footSize * 0.2;
  const ruleY = footBase - footSize * 0.74 - 32 * k;
  // (without the watermark the key sits on the bottom margin)
  const keyTop = withMark ? ruleY - 28 * k - keyH : H - M - keyH + rowH * 0.38;
  let streamBottom = keyTop - (sq ? 36 : 56) * k;

  // ----- the picture and the words, from the top down -----
  let textTop, streamTop;
  if (sq) {
    const head = Math.max(avatar, words);
    textTop = M + (head - words) / 2;
    streamTop = M + head + 40 * k;
    if (avatar) {
      const ay = M + (head - avatar) / 2;
      g.save();
      g.beginPath();
      if (state.dim === "artist") g.arc(M + avatar / 2, ay + avatar / 2, avatar / 2, 0, Math.PI * 2);
      else g.roundRect(M, ay, avatar, avatar, 12);
      g.clip();
      g.drawImage(img, M, ay, avatar, avatar);
      g.restore();
    }
  } else if (img) {
    streamTop = Math.max(streamBottom - 400, 0);
    textTop = streamTop - 64 - words;
    // the picture fills the top and melts into the poster under the words, on an eased curve (no seam where it ends)
    const ph = Math.round(textTop + words * 0.7);
    g.save();
    g.beginPath();
    g.rect(0, 0, W, ph);
    g.clip();
    cover(g, img, W, ph);
    g.restore();
    const from = ph * 0.38, fade = g.createLinearGradient(0, from, 0, ph);
    for (let i = 0; i <= 12; i++) {
      const u = i / 12;
      fade.addColorStop(u, alpha(c.bg, u * u * (3 - 2 * u)));
    }
    g.fillStyle = fade;
    g.fillRect(0, from, W, ph - from + 1);
  } else {
    // no picture: the stream no taller than a picture's would be, the words and it centred in the room above the key
    const streamH = Math.min(sq ? 9999 : 520, streamBottom - M - 56 - words - 80);
    textTop = sq ? M : M + 56 + Math.max(0, (streamBottom - (M + 56) - words - 80 - streamH) * 0.45);
    streamTop = textTop + words + 80;
    if (!sq) streamBottom = streamTop + streamH;
  }

  stream(g, d.stream, 0, W, streamTop, streamBottom, k, c);
  key(g, d.stream, M, keyTop, W - 2 * M, cols, rowH, k, c);

  // ----- the words -----
  g.textBaseline = "alphabetic";
  g.shadowColor = alpha(c.bg, 0.5);
  g.shadowBlur = img && !sq ? 24 : 0;
  let y = textTop + eyeSize * 0.74;
  g.fillStyle = lit ? mix(lit, "#ffffff", 0.35) : c.ink2; // (ties the name to its band)
  g.font = `600 ${eyeSize}px ${c.sans}`;
  track(eyeSize * 0.16);
  g.fillText(d.eyebrow.toUpperCase(), textX, y);
  if (nameH) y += eyeGap + nameFit.size * 0.74;
  g.fillStyle = c.ink;
  g.font = `700 ${nameFit.size}px ${c.sans}`;
  track(-nameFit.size * 0.035);
  nameFit.lines.forEach((l, i) => g.fillText(l, textX - nameFit.size * 0.04, y + i * lead));
  if (nameH) y += (nameFit.lines.length - 1) * lead;
  if (d.sub) {
    y += 30 * k + subSize * 0.74;
    g.fillStyle = c.ink2;
    track(-subSize * 0.01);
    const sub = fit(g, d.sub, textW, subSize, Math.round(30 * k), (s) => `500 ${s}px ${c.sans}`);
    g.font = `500 ${sub.size}px ${c.sans}`;
    g.fillText(sub.lines[0], textX, y);
  }
  // The number; beside it its unit over the window it counts, the window on the number's baseline
  const base = y + toNum + numCap, nx = textX - numSize * 0.05;
  g.fillStyle = c.ink;
  g.font = numFont;
  track(-numSize * 0.05);
  g.fillText(d.number[0], nx, base);
  track(0);
  const sx = nx + nw + numGap;
  g.font = unitFont;
  g.fillText(d.number[1], sx, beside ? base - dateSize * 1.55 : base);
  g.fillStyle = c.ink2;
  g.font = dateFont;
  g.fillText(d.range, beside ? sx : textX, beside ? base : base + dateSize * 1.9);
  g.shadowBlur = 0;

  // ----- the foot: a hairline, then the logo and the site's name -----
  if (!withMark) return out;
  g.fillStyle = alpha(c.ink, 0.14);
  g.fillRect(M, Math.round(ruleY), W - 2 * M, Math.max(1, Math.round(1.5 * k)));
  // (the name quiet, like a credit: regular weight, '(Un)' a step dimmer)
  const lg = await logoImage(c.bg), ls = Math.round(36 * k);
  if (lg) g.drawImage(lg, M, footBase - footSize * 0.36 - ls / 2, ls, ls);
  g.font = `500 ${footSize}px ${c.sans}`;
  track(footSize * 0.01);
  let fx = M + (lg ? ls + 14 * k : 0);
  for (const [part, tone] of [["Spotify ", c.ink2], ["(Un)", alpha(c.ink2, 0.6)], ["Wrapped", c.ink2]]) {
    g.fillStyle = tone;
    g.fillText(part, fx, footBase);
    fx += g.measureText(part).width;
  }
  return out;
}

// ---------- The sheet ----------

const fileName = (s) => `unwrapped-${String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "card"}.png`;

async function render(opening = false) {
  const mine = ++ticket;
  const d = subject(pick.whole ? null : pick.name);
  if (opening) {
    // (the last poster opened is still on the canvas: hide it at once, so the sheet opens empty and the new one fades in)
    canvas.style.transition = "none";
    canvas.classList.add("swapping");
    void canvas.offsetWidth;
    canvas.style.transition = "";
  } else canvas.classList.add("swapping");
  const font = tokens().font;
  const [img] = await Promise.all([
    pictureOf(d.cover),
    Promise.all([400, 500, 600, 700].map((w) => document.fonts.load(`${w} 100px ${font}`))).catch(() => {}),
    opening ? null : wait(dur(GROW_MS)), // (the old poster fades out meanwhile)
  ]);
  if (mine !== ticket) return;
  d.stream.style = pick.style;
  const out = await draw(d, pick.size, img, pick.mark);
  if (mine !== ticket) return;
  // The preview drawn at the size it shows (the browser's own shrinking of a big canvas makes fine lines shimmer and
  // look uneven); the saved picture is the full poster
  const stage = canvas.parentElement, dpr = window.devicePixelRatio || 1;
  const r = Math.min(1, (stage.clientHeight * dpr) / out.height, (stage.clientWidth * dpr) / out.width) || 1;
  canvas.width = Math.round(out.width * r);
  canvas.height = Math.round(out.height * r);
  const pg = canvas.getContext("2d");
  pg.imageSmoothingQuality = "high";
  pg.drawImage(out, 0, 0, canvas.width, canvas.height);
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
    b.dataset.name = name;
    const dot = document.createElement("i");
    dot.style.background = color;
    b.append(dot, document.createTextNode(text));
    b.addEventListener("click", () => {
      if (!pick.whole && pick.name === name) return;
      pick.name = name;
      pick.whole = false;
      paintPicks();
      render();
    });
    return b;
  };
  about.replaceChildren(...names.map((n) => chip(n, keyed.title?.get(n) ?? n, t.series[state.colorSlots.get(n)])));
  whole.querySelector('[data-whole="0"]').textContent = `One ${ONE[state.dim]}`;
  paintPicks();
}
// The sheet's pressed buttons, as the pick stands
function paintPicks() {
  for (const c of about.children) c.setAttribute("aria-pressed", String(!pick.whole && c.dataset.name === pick.name));
  about.classList.toggle("idle", pick.whole);
  for (const b of whole.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.dataset.whole === "1") === pick.whole));
  for (const b of sizes.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.size === pick.size));
  for (const b of styles.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.style === pick.style));
  mark.setAttribute("aria-checked", String(pick.mark));
}

// Opens the sheet on `name`, else the first pin, else the period's top item
export function openCardMaker(name) {
  const ranked = [...rangeTotals().items].sort((a, b) => b[1].hours - a[1].hours);
  const shown = new Set(state.mixArgs?.[0] ?? []);
  pick.name = name ?? state.pinned.find((n) => shown.has(n)) ?? ranked[0]?.[0] ?? null;
  pick.whole = pick.name === null;
  status.textContent = "";
  paintAbout();
  render(true);
  dialog.showModal();
}

for (const b of whole.querySelectorAll("button")) {
  b.addEventListener("click", () => {
    const w = b.dataset.whole === "1";
    if (pick.whole === w || (!w && pick.name === null)) return;
    pick.whole = w;
    paintPicks();
    render();
  });
}
// The watermark: the hairline, the logo and the site's name under the key (remembered on this device)
mark.addEventListener("click", () => {
  pick.mark = !pick.mark;
  try { localStorage.setItem("card-mark", pick.mark ? "1" : "0"); } catch {}
  paintPicks();
  render();
});

// (a draft: how the stream is drawn, to compare in the sheet before one is kept)
for (const b of styles.querySelectorAll("button")) {
  b.addEventListener("click", () => {
    if (pick.style === b.dataset.style) return;
    pick.style = b.dataset.style;
    for (const c of styles.querySelectorAll("button")) c.setAttribute("aria-pressed", String(c === b));
    render();
  });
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
dialog.addEventListener("close", () => { if (!dialog.open) ticket++; }); // (the event comes late: not if it was opened again since)
