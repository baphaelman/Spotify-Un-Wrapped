// The period brush: the sticky bar's timeline. A backdrop of listening hours over the whole history with a
// window on it; dragging the window (or either edge) chooses the period, down to the day. The page draws
// everything from that range, so nothing is rounded to a year.

import { dayToDate } from "./aggregate.js";
import { dur, easeInOut, easeOut, travel, FADE_MS, SHADE_TOKENS, isPinLook } from "./motion.js";
import { fmtDay } from "./format.js";
import { DAY } from "./aggregate.js";
import { pan, endPan } from "./state.js";

const $ = (id) => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";
const MIN_DAYS = 7; // the smallest window

let model = null; // { first, last, min }: the timeline's first and last day (day indices), and the earliest day the window may reach (before `first` when the sparse start of the history is cut off)
let bands = null; // see setBrushBands
let range = null; // { lo, hi }: the window, day indices, inclusive
let onChange = () => {};
let drag = null;
let keyTimer = 0;
let morphTimer = 0;
let morphRaf = 0;
let morphAt = { start: 0, end: 0, turn: 0 }; // when the morph in flight starts (after its delay), turns from its bands to the timeline's ends (0 if it doesn't) and ends (performance.now())

const days = () => model.last - model.first + 1;
// The track's size, kept by its ResizeObserver: reading it after a DOM write (every frame of a morph) forces a layout
let trackSize = null;
const trackW = () => trackSize?.w ?? $("brush-track").clientWidth;
const trackH = () => trackSize?.h ?? $("brush-track").clientHeight;
// (pass the width when placing many points: each read of it after a DOM write forces a layout)
const xOf = (day, W = trackW()) => ((day - model.first) / days()) * W;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// cb(range) runs on every change the reader makes, as they make it; done() once they let go
export function setupBrush(cb, done = () => {}) {
  onChange = cb;
  const track = $("brush-track");
  new ResizeObserver(() => {
    trackSize = { w: track.clientWidth, h: track.clientHeight };
    draw();
    track.classList.add("gliding"); // a resize places the window at once, with no slide to lag behind it
    position();
  }).observe(track);

  track.addEventListener("pointerdown", (e) => {
    if (!model || !range || e.button) return;
    // A preset's, a length's or a step's pan still gliding the window lands where it was going, and the press acts on
    // that window (rather than the two fighting over it, or the page taking the in-between length as a Custom range).
    // The window has jumped, so what was pressed is read from where it is now
    const x = e.clientX - track.getBoundingClientRect().left;
    let mode;
    if (pan) {
      const { to } = pan;
      endPan();
      emit(to.lo, to.hi);
      const W = trackW();
      mode = x >= xOf(range.lo, W) && x <= xOf(range.hi + 1, W) ? "m" : null;
    } else {
      const t = e.target;
      mode = t.closest(".bh.l") ? "l" : t.closest(".bh.r") ? "r" : t.closest("#brush-win") ? "m" : null;
    }
    if (!mode) {
      // A click on the track puts the window there, centered, and carries on as a drag of the window
      const span = range.hi - range.lo;
      const lo = clamp(Math.round(model.first + (x / trackW()) * days()) - Math.floor(span / 2), model.min, model.end - span);
      emit(lo, lo + span);
      mode = "m";
    }
    drag = { mode, x: e.clientX, lo: range.lo, hi: range.hi };
    track.setPointerCapture(e.pointerId);
    track.classList.add("dragging");
    track.classList.remove("gliding");
    e.preventDefault();
  });

  track.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const d = Math.round(((e.clientX - drag.x) / trackW()) * days());
    if (drag.mode === "m") {
      const shift = clamp(d, model.min - drag.lo, model.end - drag.hi);
      emit(drag.lo + shift, drag.hi + shift);
    } else if (drag.mode === "l") {
      // Dragged to the timeline's left end, the edge goes on to the very first day, which the cut-off start hides
      const lo = clamp(Math.max(drag.lo, model.first) + d, model.first, drag.hi - (MIN_DAYS - 1));
      emit(lo <= model.first ? model.min : lo, drag.hi);
    } else {
      // and the same at the right: the timeline's end is where its bands stop (a centered average ends early), so
      // dragged there the edge goes on to the very last day
      const hi = clamp(Math.min(drag.hi, model.last) + d, drag.lo + MIN_DAYS - 1, model.last);
      emit(drag.lo, hi >= model.last ? model.end : hi);
    }
  });

  const end = () => {
    if (!drag) return;
    drag = null;
    track.classList.remove("dragging");
    done();
  };
  track.addEventListener("pointerup", end);
  track.addEventListener("pointercancel", end);

  // Arrow keys: an edge moves a day (a month with Shift), the whole window a week (a month with Shift)
  track.addEventListener("keydown", (e) => {
    const dir = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (!dir || !model || !range) return;
    e.preventDefault();
    clearTimeout(keyTimer);
    keyTimer = setTimeout(done, 250);
    const t = e.target;
    if (t.classList.contains("l")) emit(clamp(range.lo + dir * (e.shiftKey ? 30 : 1), model.min, range.hi - (MIN_DAYS - 1)), range.hi);
    else if (t.classList.contains("r")) emit(range.lo, clamp(range.hi + dir * (e.shiftKey ? 30 : 1), range.lo + MIN_DAYS - 1, model.end));
    else {
      const shift = clamp(dir * (e.shiftKey ? 30 : 7), model.min - range.lo, model.end - range.hi);
      emit(range.lo + shift, range.hi + shift);
    }
  });
}

function emit(lo, hi) {
  [lo, hi] = [Math.round(lo), Math.round(hi)]; // (the page's ranges are whole days)
  if (range && lo === range.lo && hi === range.hi) return;
  range = { lo, hi };
  position();
  // The page may answer with the range it settled on (a preset-length window snaps to whole months)
  const r = onChange({ lo, hi });
  if (r && (r.lo !== lo || r.hi !== hi)) { range = { ...r }; position(); }
}

// Called when the data loads: the day the timeline starts and ends on (day indices), and the history's
// real first day if the timeline starts later (the sparse start is cut off, as in the rolling chart)
export function setBrushData(first, last, min = first) {
  model = { first, last, min, end: last };
  // The window is placed for the whole history until the first bands say where the timeline really starts, so
  // it stays out of sight till then (a new load starts afresh) rather than showing one size and jumping to another
  bands = null;
  $("brush-track").classList.add("waiting");
  draw();
  position();
}

// The stack graph in miniature, behind the window: the rolling chart's own artists and colors over the
// whole history. { start, days: day index of each point, bands: [{ lo, hi, color, look }] } with lo/hi the band's
// edges as 0..1 of the height (null where nothing was played), color a CSS color, and look one of the hover/pin
// rule's (motion.js litLook: "rest", "hover", "pin", "pinHover", "dim", "dimHover") or "hidden" (deselected: give it
// no thickness, so it can grow back in a morph rather than pop).
//
// morph: { delay, ms, ease } to keep the old bands for `delay` ms (while the window slides over), then tween
// their edges and colors into the new ones over `ms` (easing in and out by default), as the rolling chart
// does after it pans. A morph cut short by the next one carries on from the bands on screen. Bands of
// another window size sit on other days, so the old ones are first read off on the new days. Nor does a
// quick one (a hover's) rush a slower one in flight (hiding an artist hands focus on, which repaints): it
// waits as long and ends as late, so the change keeps its pace.
export function setBrushBands(next, morph) {
  clearTimeout(morphTimer);
  cancelAnimationFrame(morphRaf);
  $("brush-track").classList.remove("morphing");
  const now = performance.now();
  const flying = now < morphAt.end;
  const prev = bands && bands.bands.length === next.bands.length ? resample(bands, next.days) : null;
  // Only the looks change (a pin, an unpin, a band shown again) and no edge moves: a highlight, so it eases
  // out at the fade's pace, not the data's
  const looksOnly = !!prev && !movesAcross(prev, next) && !movesUpDown(prev, next);
  // When the bands change shape and the timeline's ends move too, it's two steps: the bands morph in place,
  // then the ends travel, each over `ms`, so the two movements don't blur into one
  const twoStep = !!prev && movesAcross(prev, next) && movesUpDown(prev, next);
  const delay = Math.max(morph?.delay ?? 0, flying ? morphAt.start - now : 0);
  const ms = Math.max(dur(morph && looksOnly ? FADE_MS : morph?.ms ?? 0) * (twoStep ? 2 : 1), flying ? morphAt.end - now - delay : 0);
  if (!ms || !prev) {
    morphAt = { start: 0, end: 0, turn: 0 };
    return applyBands(next);
  }
  const start = now + delay;
  // A morph taking over one still in its first step turns when that one would have
  const turn = !twoStep ? 0 : flying && morphAt.turn > start ? morphAt.turn : start + ms / 2;
  const split = twoStep ? (turn - start) / ms : 1;
  // Taking over a movement already under way, it carries on without first slowing to a stop
  const base = morph && looksOnly ? easeOut : morph?.ease ?? easeInOut;
  const easeV = flying && now >= morphAt.start ? easeOut : base;
  const easeH = !twoStep ? easeV : flying && morphAt.turn && now >= morphAt.turn ? easeOut : base;
  morphAt = { start, end: start + ms, turn };
  morphTimer = setTimeout(() => {
    const t0 = performance.now();
    // The window is repositioned every frame as the timeline's left end moves, so it mustn't also ease
    $("brush-track").classList.add("morphing");
    const tick = (now) => {
      const t = Math.max(0, Math.min(1, (now - t0) / ms)); // a frame's timestamp can precede t0
      const ev = easeV(Math.min(1, t / split));
      const eh = twoStep ? easeH(Math.max(0, (t - split) / (1 - split))) : ev;
      applyBands(t === 1 ? next : blend(prev, next, ev, eh, looksOnly));
      if (t < 1) morphRaf = requestAnimationFrame(tick);
      else $("brush-track").classList.remove("morphing");
    };
    morphRaf = requestAnimationFrame(tick);
  }, delay);
}

function applyBands(next) {
  const firstPaint = !bands;
  bands = next;
  // The timeline starts where the bands do (`start`, a day index), but not under the reader's hand: the
  // pointer is mapped to days by it, so it waits for the drag to end
  // The end is the same: a large window leaves no points near it, and the timeline shrinks to match
  if (model && !drag) {
    if (next.end != null) model.last = Math.max(model.first, Math.min(Math.round(next.end), model.end));
    if (next.start != null) model.first = Math.min(Math.round(next.start), model.last);
  }
  draw();
  // The first bands only fix where the timeline starts, which the window was placed without: it takes its place
  // at once, not by gliding from where the whole history would have put it
  const track = $("brush-track");
  const snap = firstPaint && !track.classList.contains("morphing");
  if (snap) track.classList.add("morphing");
  position();
  if (snap) {
    void track.offsetWidth; // commit the new place before the transition returns
    track.classList.remove("morphing");
  }
  track.classList.remove("waiting");
}

// Whether the timeline's ends move, and whether any band's edges do
const movesAcross = (a, b) => Math.abs(a.start - b.start) >= 0.5 || Math.abs(a.end - b.end) >= 0.5;
function movesUpDown(a, b) {
  const differ = (x, y) => y.some((v, i) => v != null && x[i] != null && Math.abs(v - x[i]) > 1e-4);
  return b.bands.some((band, k) => differ(a.bands[k].lo, band.lo) || differ(a.bands[k].hi, band.hi));
}

// A band as numbers all the way along: its edges carry on flat through stretches with no value (null), which
// instead have a presence of 0 (1 elsewhere). Presence is what tweens when a gap opens or closes.
// (Memoized: a morph blends the same two ends every frame, and its blends come out prepared.)
const prepared = new WeakMap();
function prep(band) {
  if (prepared.has(band)) return prepared.get(band);
  const fill = (arr) => {
    const out = Array.from(arr);
    let last = out.find((v) => v != null) ?? 0;
    for (let i = 0; i < out.length; i++) out[i] = out[i] ?? last, last = out[i];
    return out;
  };
  const out = { ...band, lo: fill(band.lo), hi: fill(band.hi), pres: band.pres ?? Array.from(band.hi, (v) => (v == null ? 0 : 1)) };
  prepared.set(band, out).set(out, out);
  return out;
}

// The bands a fraction `e` of the way from `a` to `b`: edges move, colors cross-fade; the timeline's ends a
// fraction `eh` of the way
function blend(a, b, e, eh = e, looksOnly = false) {
  // (a change of look only: the edges are the new ones, as they are, so draw() reuses their shapes)
  const mixed = (x, y) => looksOnly ? { lo: y.lo, hi: y.hi, pres: y.pres } : ({
    lo: y.lo.map((v, i) => x.lo[i] + (v - x.lo[i]) * e),
    hi: y.hi.map((v, i) => x.hi[i] + (v - x.hi[i]) * e),
    pres: y.pres.map((v, i) => x.pres[i] + (v - x.pres[i]) * e),
  });
  return {
    ...b,
    start: a.start + (b.start - a.start) * eh, // the timeline's ends glide too
    end: a.end + (b.end - a.end) * eh,
    bands: b.bands.map((band, k) => {
      const out = {
        ...band,
        ...mixed(prep(a.bands[k]), prep(band)),
        color: a.bands[k].color === band.color || e >= 1 ? band.color : e <= 0 ? a.bands[k].color : `color-mix(in srgb, ${band.color} ${e * 100}%, ${a.bands[k].color})`,
        mix: lookMix(a.bands[k], band, e),
      };
      prepared.set(out, out);
      return out;
    }),
  };
}

// A look as numbers, so a change of look (pinned, hovered, shown again) can tween: the weight of each look's
// shade (its --shade-* variable, so it follows the theme), the edge's width (thicker only for a pin) and the
// band's opacity
const SHADES = Object.keys(SHADE_TOKENS);
const lookAs = (look, width = 1.25, alpha = 1) => ({ ...Object.fromEntries(SHADES.map((k) => [k, +(k === look)])), width, alpha });
const LOOKS = {
  ...Object.fromEntries(SHADES.map((k) => [k, lookAs(k, isPinLook(k) ? 2 : 1.25)])),
  hidden: lookAs("rest", 1.25, 0),
};
const lookOf = (band) => band.mix ?? LOOKS[band.look];
function lookMix(a, b, e) {
  const x = lookOf(a), y = lookOf(b);
  return Object.fromEntries(Object.keys(y).map((k) => [k, x[k] + (y[k] - x[k]) * e]));
}

// The old bands' edges on the new points' days; days the old bands don't reach take the new value
function resample(old, days) {
  if (old.days.length === days.length && old.days[0] === days[0]) return old;
  // A day between two old points reads off the line joining them (another slice size has its points on other days)
  const od = old.days, last = od.length - 1;
  const at = days.map((d) => {
    if (!od.length || d < od[0] || d > od[last]) return null;
    let lo = 0, hi = last;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (od[mid] <= d) lo = mid; else hi = mid; }
    return od[hi] <= d ? [hi, hi, 0] : [lo, hi, (d - od[lo]) / (od[hi] - od[lo] || 1)];
  });
  const pick = (arr) => at.map((p) => {
    if (!p) return null;
    const [i, j, f] = p, a = arr[i], b = arr[j];
    return a == null || b == null ? (f < 0.5 ? a ?? b : b ?? a) : a + (b - a) * f;
  });
  return {
    ...old,
    days,
    bands: old.bands.map((b) => ({ ...b, lo: pick(b.lo), hi: pick(b.hi), ...(b.pres && { pres: pick(b.pres).map((v) => v ?? 0) }) })),
  };
}

// Moves the window to a range chosen elsewhere (a preset, the step buttons)
export function setBrushRange(r) {
  $("brush-track").classList.remove("gliding");
  range = { ...r };
  position();
}

// The window as it is now (mid-glide, between days)
export const brushRange = () => ({ ...range });

// Places the window a fraction `e` of the way from range `a` to `b`, with no easing of its own: the caller's
// clock sets the pace, so it moves with whatever else follows that clock (the chart's pan or zoom). At
// e = 1 it lands on `b` and hands back to the CSS transitions.
export function glideBrushRange(a, b, e) {
  const track = $("brush-track");
  if (e >= 1) return setBrushRange(b);
  track.classList.add("gliding");
  const [lo, edge] = travel([a.lo, a.hi + 1], [b.lo, b.hi + 1], e); // the window's edges, as the chart's zoom travels
  range = { lo, hi: edge - 1 };
  position();
}

function position() {
  if (!model || !range) return;
  // A window before the timeline's cut-off start still shows, as a sliver at its left end
  const W = trackW();
  const l = Math.min(Math.max(0, xOf(range.lo, W)), Math.max(0, W - 8));
  const r = Math.min(Math.max(xOf(range.hi + 1, W), l + 8), W); // a range past the trimmed end stops at the edge
  const win = $("brush-win");
  win.style.left = `${l}px`;
  win.style.width = `${Math.max(0, r - l)}px`;
  $("brush-dim-a").style.width = `${l}px`;
  $("brush-dim-b").style.left = `${r}px`;
  for (const [cls, value] of [["l", range.lo], ["r", range.hi]]) {
    const h = win.querySelector(`.bh.${cls}`);
    h.setAttribute("aria-valuemin", model.min);
    h.setAttribute("aria-valuemax", model.end);
    h.setAttribute("aria-valuenow", Math.round(value));
    h.setAttribute("aria-valuetext", fmtDay(Math.round(value)));
  }
}

// The backdrop: each band as a pale tint of its artist's color, edged in the color, like the stack graph
// above it (the shades are the same CSS variables), and a tick at each new year
// (Each band's shapes are worked out once for its edges (shapeOf); a frame that changes only the looks, as a drag's
// new artists or a hover do, sets the paths' styles and leaves the rest as it is: rebuilt every frame, the backdrop
// was a good share of a drag's frames)
const shapes = new WeakMap(); // a band's prepared hi edge -> { W, H, days, k, span, fill, stroke, defs, mask }
let drawn = null; // { key, paths } what's on screen, and its paths (fill, stroke) per band
function shapeOf(band, k, W, H) {
  const memo = shapes.get(band.hi);
  const span = `${model.first}|${model.last}`; // (where the timeline starts and ends places every point)
  if (memo && memo.W === W && memo.H === H && memo.days === bands.days && memo.k === k && memo.span === span) return memo;
  // About one point per two pixels is plenty, and always the last
  const stride = Math.max(1, Math.floor(bands.days.length / (W / 2)));
  const idx = [];
  for (let i = 0; i < bands.days.length; i += stride) idx.push(i);
  if (idx[idx.length - 1] !== bands.days.length - 1) idx.push(bands.days.length - 1);
  const xs = idx.map((i) => xOf(bands.days[i], W).toFixed(1)); // the same for every band
  const Y = (f) => ((1 - f) * H).toFixed(1);
  // Where a band has no value its edges carry on flat and its presence (0..1) is what hides it: a mask whose
  // opacity follows the presence along the timeline, so a gap can fade and grow, not just be there or not
  const keep = idx.filter((i, j) => j === 0 || j === idx.length - 1 || band.pres[i] !== band.pres[idx[j - 1]] || band.pres[i] !== band.pres[idx[j + 1]]);
  let defs = "", mask = "";
  if (band.pres.some((v) => v < 1)) {
    const id = `bm${k}`;
    const stops = keep.map((i) => `<stop offset="${Math.min(1, Math.max(0, xOf(bands.days[i], W) / W)).toFixed(4)}" stop-color="#fff" stop-opacity="${band.pres[i].toFixed(3)}"/>`).join("");
    defs = `<linearGradient id="${id}g" gradientUnits="userSpaceOnUse" x1="0" x2="${W}" y1="0" y2="0">${stops}</linearGradient>` +
      `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="url(#${id}g)"/></mask>`;
    mask = `url(#${id})`;
  }
  const edge = (key) => idx.map((i, j) => `${xs[j]},${Y(band[key][i])}`);
  const hi = edge("hi"), lo = edge("lo");
  const out = { W, H, days: bands.days, k, span, defs, mask, stroke: `M${hi.join("L")}M${lo.join("L")}`, fill: `M${hi.join("L")}L${lo.reverse().join("L")}Z` };
  shapes.set(band.hi, out);
  return out;
}
const shapeIds = new WeakMap();
let nextShape = 0;
const shapeId = (o) => shapeIds.get(o) ?? (shapeIds.set(o, ++nextShape), nextShape);
function draw() {
  if (!model) return;
  const W = trackW(), H = trackH();
  if (!W) return;
  const n = days();

  const svg = $("brush-svg");
  const looks = [];
  let key = `${W}|${H}|${model.first}|${model.last}|`;
  for (const [k, raw] of (bands?.days.length ? bands.bands : []).entries()) {
    const band = prep(raw);
    const m = lookOf(band);
    if (m.alpha < 0.01) continue;
    const g = shapeOf(band, k, W, H);
    key += `${shapeId(g)},`;
    const shade = `(${SHADES.filter((k) => m[k] > 0.0005).map((k) => `var(--shade-${SHADE_TOKENS[k]}) * ${m[k].toFixed(3)}`).join(" + ") || 0})`;
    const alpha = m.alpha < 1 ? `;opacity:${m.alpha.toFixed(3)}` : "";
    looks.push([g, `fill:color-mix(in srgb, ${band.color} calc(${shade} * 100%), var(--surface))${alpha}`,
      `fill:none;stroke:${band.color};stroke-width:${m.width.toFixed(2)};stroke-linejoin:round${alpha}`]);
  }
  // The same shapes as on screen: only the looks
  if (drawn?.key === key && svg.firstChild) {
    looks.forEach(([, fill, stroke], i) => {
      const [a, b] = drawn.paths[i];
      if (a.getAttribute("style") !== fill) a.setAttribute("style", fill);
      if (b.getAttribute("style") !== stroke) b.setAttribute("style", stroke);
    });
    return;
  }

  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.replaceChildren();
  const el = (tag, attrs) => {
    const e = document.createElementNS(SVG, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    svg.append(e);
    return e;
  };
  const paths = [];
  if (looks.length) {
    const defs = document.createElementNS(SVG, "defs");
    svg.append(defs);
    defs.innerHTML = looks.map(([g]) => g.defs).join("");
    for (const [g, fill, stroke] of looks) {
      paths.push([el("path", { d: g.fill, ...(g.mask && { mask: g.mask }), style: fill }), el("path", { d: g.stroke, ...(g.mask && { mask: g.mask }), style: stroke })]);
    }
  }
  drawn = { key, paths };

  // A tick and a label for each January 1, thinned so the labels never touch
  const startYear = dayToDate(model.first).getFullYear();
  const endYear = dayToDate(model.last).getFullYear();
  const perYear = (W / n) * 365;
  const every = Math.max(1, Math.ceil(36 / perYear));
  const labels = $("brush-years");
  labels.replaceChildren();
  for (let yr = startYear; yr <= endYear; yr++) {
    const x = Math.max(0, xOf(Math.round(Date.UTC(yr, 0, 1) / DAY), W));
    if (yr > startYear) el("line", { class: "brush-tick", x1: x, x2: x, y1: 0, y2: H });
    if ((yr - startYear) % every) continue;
    // The first year's label sits at the left end, so it's left out when the next year's is close behind it
    if (yr === startYear && xOf(Math.round(Date.UTC(yr + 1, 0, 1) / DAY), W) < 40) continue;
    const s = document.createElement("span");
    s.textContent = yr;
    s.style.left = `${x}px`;
    labels.append(s);
  }
}
