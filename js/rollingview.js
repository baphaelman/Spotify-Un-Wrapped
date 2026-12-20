// The page's side of the rolling chart (renderRolling in charts/rolling.js draws it): its artists and colors, the
// slider and smoothing sweeps, pins, and the graphs that follow its artists (the period bar's timeline,
// the mix bar, monthly hours, the clock, Every play and Every day).
import * as agg from "./aggregate.js";
import { renderRolling, renderMonthly, monthlyDrawn, slideMonthly, hoursTop, sliceKey, restView, renderClock, clockSmoothing, renderDiscovery, panDiscovery, currentZoom, focusArtist, holdFocus, toggleArtist, onZoomChange, linkStrip, hiddenIn, setRidges } from "./charts.js";
import { setBrushBands } from "./brush.js";
import { sweep, cancelSweep, travel, GROW_MS, MORPH_MS, FADE_MS, scaledMs, sweepSteps, EASE_OUT, EASE_IN_OUT, easeInOut, CHASE_MS, tweenNumber, dur, litLook } from "./motion.js";
import { updateMix } from "./mix.js";
import { renderRaster, renderCalendar, panRaster, panRasterTo, endPanRaster, panCalendar, panCalendarTo, endPanCalendar, dragCalendar, dragCalendarTo, endDragCalendar } from "./every.js";
import { updateSkips } from "./skips.js";
import { tune } from "./tune.js";
import { fmtH } from "./format.js";
import { genreCoversIn } from "./views.js";
import { $, state, noun, NOUN, extent, presetOf, presetLabel, rangePlays, shownPlays, splitKind, hooks, putOff, rangeTotals, MAX_PINS, WINDOWS, pan, onPan, drag, onDrag } from "./state.js";

const paintArtistKey = () => hooks.paintArtistKey(); // key.js, through main.js

// ---------- Rolling chart (the original rolling_window.py) ----------

// The period as the chart's zoom range, start of the first day to end of the last
export function periodZoom() {
  return [agg.dayToDate(state.range.lo).getTime(), agg.dayToDate(state.range.hi + 1).getTime() - 1];
}

// The rolling chart has no points before its first window is full or after its last, so a range reaching
// past them (all time, or a period at either end of the history) is trimmed to the points that exist
export function clampZoom(zoom, dates) {
  if (!dates?.length) return zoom;
  const first = dates[0], last = dates[dates.length - 1];
  const lo = Math.max(zoom[0], first), hi = Math.min(zoom[1], last);
  if (lo <= hi) return [lo, hi];
  // A period wholly past them (near an end of a short history, with long slices): the nearest stretch of its length
  const span = zoom[1] - zoom[0];
  return zoom[0] > last ? [Math.max(first, last - span), last] : [first, Math.min(last, first + span)];
}

export function rollingSub(n, target, includeOther) {
  return `Share of listening time, ${target}-day rolling window` +
    (includeOther ? "" : state.pinned.length ? `, among the ${noun().many} shown` : `, among your top ${Math.min(n, state.chartNames?.length ?? n)} ${noun().many}`) +
    (presetOf(state.range) === "all" ? "" : `, top ${noun().many} of ${presetLabel() === "Custom" ? "the selected period" : presetLabel()}`);
}

// Fills a slider's track up to the thumb, places its notches, and marks the notch it sits on
function paintSlider(input) {
  if (input._glide) return; // glideWindow is placing it
  const at = (v) => (v - input.min) / (input.max - input.min);
  input.style.setProperty("--p", at(input.value));
  for (const tick of input.closest(".slider").querySelectorAll(".ticks [data-v]")) {
    tick.style.setProperty("--p", at(tick.dataset.v));
    tick.classList.toggle("on", tick.dataset.v === input.value);
  }
}

// The rolling data last computed, so a sweep through blur radii doesn't redo it for every step
export let rawMemo = null;
const SMOOTH_CURVE = [0, 0.5, 0.6, 0.75, 0.85]; // curve rounding per smoothify strength
// "auto" scales both the blur and the curve rounding with how much time is on screen (see agg.autoAmount)
// Auto's curve rounding: scaled with the amount up to high, then on toward max
const autoCurve = (a) => (a <= 1 ? a * SMOOTH_CURVE[3] : SMOOTH_CURVE[3] + (a - 1) * (SMOOTH_CURVE[4] - SMOOTH_CURVE[3]));
// (both scaled by the tunables, ×1 by default; see tune.js)
const smoothCurve = (strength, span) => Math.min(1, (strength === "auto" ? autoCurve(agg.autoAmount(span)) : SMOOTH_CURVE[strength]) * tune.curveScale);
const smoothSigma = (window, strength, span) => agg.smoothifySigma(window, strength, span) * tune.blurScale;
// Days on screen: the zoom range, or the whole timeline when there isn't one (all time)
const spanDays = (zoom, dates) =>
  (Number.isFinite(zoom?.[0]) ? zoom[1] - zoom[0] : dates[dates.length - 1] - dates[0]) / 86400000 || 0;

// The Hours per week card: the chart's artists in hours per week, following its every render, zoom and hover
linkStrip($("chart-rolling"), $("chart-rolling-hours"));
// Days per slice has a slider in each card, kept in step. #window is the one the page reads; the other passes
// its moves on to it, and both glide together
const windowSliders = [$("window"), $("hours-window")];
// "Separate artists": the strip's lines as ridgelines (on to begin with), morphing between the two
setRidges($("chart-rolling-hours"), true);
$("ridges").addEventListener("click", (e) => {
  const on = e.currentTarget.getAttribute("aria-checked") !== "true";
  e.currentTarget.setAttribute("aria-checked", on);
  setRidges($("chart-rolling-hours"), on);
});

// look: optional overrides for the steps of a sweep. { window, grid } draws the chart of another window
// size on the points of window `grid`; { sigma, smooth } sets the blur radius and curve rounding; { stretch }
// draws only the points over that [start, end] (and one past each end), unfiltered by the range (see cutTo).
// followers: false leaves the lists, mix bar, monthly chart and the bar's backdrop for the caller to update.
let renders = 0; // how many times the chart has been drawn, so a window sweep can tell whether it's still its own
// A period button's new slice size morphing in with its new artists (period.js): renders draw the new window (`of`)
// on the old one's points (`days`), so the morph's two ends share them, as a sweep's steps do. They stay on them while
// that slice size stays (redrawn on its own points, the range would shrink to them and the bands shift); the next
// slice size draws on its own again.
let heldGrid = null;
export const holdGrid = (g) => (heldGrid = g);

export function renderRollingChart(zoom, morph = false, look = null, followers = !look) {
  renders++;
  if (!look) cancelSweep(); // any other render ends a sweep in progress
  const n = Number($("n-artists").value);
  const target = $("window")._glideTo ?? WINDOWS[$("window").value]; // (the thumb is between steps mid-glide)
  const window = look?.window ?? target;
  state.shownWindow = window; // where a window sweep starts from, even if it interrupts another
  const includeOther = $("include-other").checked;
  for (const input of windowSliders) {
    if (!input._glide) input.value = $("window").value;
    input.setAttribute("aria-valuetext", `${target} days`);
  }
  for (const input of [$("n-artists"), ...windowSliders]) paintSlider(input);

  // Top artists come from the selected period; the timeline always spans all data, zoomed to the period.
  // A period with no plays falls back to the overall top artists, so the chart still has axes to show.
  let artists = chartArtists(null, n);
  if (!artists.length) artists = chartArtists(state.plays, n);
  const strength = state.smoothify;
  if (heldGrid && heldGrid.of !== window) heldGrid = null;
  const grid = look?.grid ?? heldGrid?.days ?? window;
  // Each artist's albums or songs, chosen from the period like the artists themselves
  const kind = splitKind();
  const split = kind && { kind, names: partsOf(artists, kind) };
  const key = [state.dim, state.plays.length, window, grid, includeOther, ...artists, kind, JSON.stringify(split?.names)].join("\u0000");
  // With both its cards off screen (the gallery's stage), the chart itself waits, its artists and colors set below
  // for everything that follows them; it's drawn afresh, at the period, as either card comes back. Its bands aren't
  // worked out meanwhile (a drag's artist changes in the grid did it for nothing): only their dates are read, the
  // same for any artists (dateKey)
  const later = () => renderRollingChart(periodZoom(), false, null, false);
  const away = putOff($("rolling-card"), later) && putOff($("hours-card"), later);
  const dateKey = [state.dim, state.plays.length, window, grid].join("\u0000");
  if (rawMemo?.key !== key && !(away && rawMemo?.dateKey === dateKey))
    rawMemo = { key, dateKey, raw: agg.rolling(state.plays, artists, window, includeOther, grid, split) };
  const raw = rawMemo.raw;
  if (Number.isFinite(zoom?.[0])) zoom = clampZoom(zoom, raw.dates);
  const span = spanDays(zoom, raw.dates);
  const sigma = look?.sigma ?? smoothSigma(window, strength, span);
  const curve = look?.smooth ?? smoothCurve(strength, span);
  state.shownSmooth = { sigma, curve }; // what the zoom hook compares against
  // Auto says which strength it has landed on
  const amount = agg.autoAmount(span);
  $("smoothify").options[0].textContent = `Auto · ${amount < 0.1 ? "Off" : amount < 0.4 ? "Low" : amount < 0.75 ? "Med" : amount < 1.5 ? "High" : "Max"}`;
  let data = !away && agg.blur(raw, sigma);
  if (data && look?.stretch) data = cutTo(data, look.stretch);
  const names = includeOther ? [...artists, "Everyone else"] : artists;
  state.chartNames = artists;

  $("rolling-sub").textContent = rollingSub(n, target, includeOther);
  $("hours-sub").textContent = `Each ${noun().one}'s hours per week, ${target}-day rolling average`;
  $("ridges-label").textContent = `Separate ${noun().many}`;
  const slots = assignSlots(artists);
  const pins = {
    has: (name) => state.pinned.includes(name),
    unpin,
    toggle: (name) => (state.pinned.includes(name) ? unpin(name) : pin(name)),
    hide: (name) => toggleArtist($("chart-rolling"), name),
    // Whether the chart's redraw waits, both its cards away (putOff): true, and it's drawn as either comes back
    waits: () => putOff($("rolling-card"), later) && putOff($("hours-card"), later),
    openPart: (artist, kind, name) => hooks.openPart(artist, kind, name),
    // Artists shown or hidden: if the rest now split into other albums or songs, the chart is drawn afresh with
    // them, the bands and parts morphing together (the chart's selection is already set)
    restack: () => {
      if (!split || JSON.stringify(partsOf(artists, kind)) === JSON.stringify(split.names)) return false;
      renderRollingChart(currentZoom($("chart-rolling")), true, null, false);
      return true;
    },
  };
  // The chart's "Everyone else" is its own: the mix bar and the graphs below leave the rest out
  state.mixArgs = [artists, slots, false, pins]; // fresh before renderRolling, which can report a new selection
  if (!away) renderRolling($("chart-rolling"), data, names, window, zoom, "share", includeOther, morph, pins, slots, curve);
  if (followers) {
    // the steps of a sweep change neither the artists nor their colors
    renderMix(artists, slots, false, pins);
    paintArtistKey();
    paintMonthly();
    paintClock();
    paintEvery();
    paintDiscovery();
    hooks.paintRankRace(); // rankrace.js, through main.js
    hooks.paintSunburst(); // sunburst.js, through main.js
    paintBrush();
  }
}

// The points of `data` over the dates [lo, hi], and one past each end so the lines run on past the edges,
// marked free: the chart draws them all rather than filtering them to its range, so a sweep that moves the
// range keeps the same points from step to step
function cutTo(data, [lo, hi]) {
  const { dates } = data;
  const a = Math.max(0, dates.findLastIndex((d) => d <= lo));
  const b = dates.findIndex((d) => d >= hi) + 1 || dates.length;
  const cut = (row) => row.slice(a, b);
  const parts = data.parts && { ...data.parts, hours: data.parts.hours.map((l) => l.map(cut)), share: data.parts.share.map((l) => l.map(cut)) };
  return { dates: cut(dates), hours: data.hours.map(cut), share: data.share.map(cut), parts, free: true };
}

// The albums or songs each of the chart's artists splits into: those big enough beside the artists shown, so
// deselecting artists (or showing fewer) splits the rest more finely (agg.topParts)
function partsOf(artists, kind) {
  const off = new Set(hiddenIn($("chart-rolling")));
  return agg.topParts(rangePlays(), artists, kind, artists.filter((a) => !off.has(a)));
}

// The brush's backdrop: the view's top 10 of all time over the whole history, in miniature (see
// brush.setBrushBands). It never changes with the period, the window or the chart's artists, so its bands and its
// ends hold still. Artists in the chart keep their colors from it; the rest take the colors it leaves free. Lit (pinned, or
// hovered anywhere) artists are strong while the rest dim, as in the chart.
const BRUSH_ARTISTS = 10;
const BRUSH_WINDOW = 30; // days, for the backdrop's own rolling average
let brushFocus = null; // the artist lit by hover, in the chart, a legend or a list
let brushMemo = null;
export let brushMorph = null; // set while a preset or step renders: the new bands wait for the window, then morph in
// morph: see setBrushBands (the first argument, the chart's data, is no longer read: the backdrop has its own)
export function paintBrush(_raw, morph = brushMorph) {
  if (!state.plays?.length || !state.chartNames) return;
  if (brushMemo?.plays !== state.plays) {
    const names = agg.topArtists(state.plays, BRUSH_ARTISTS).map((a) => a.name);
    const raw = agg.rolling(state.plays, names, BRUSH_WINDOW, false);
    brushMemo = { plays: state.plays, names, raw, data: agg.blur(raw, 12), bands: null };
  }
  const { names, raw, data } = brushMemo;
  const { dates, share } = data;
  // Too short a history for any point: no bands, but the timeline still takes its ends and shows the window
  if (!dates.length) return setBrushBands({ start: extent().lo, end: extent().hi, days: [], bands: [] }, morph);
  // The edges are the same every time, so they're worked out once
  if (!brushMemo.bands) {
    const total = dates.map((_, k) => names.reduce((t, _n, i) => t + (share[i][k] ?? 0), 0));
    let acc = new Float64Array(dates.length);
    const edges = names.map((_n, i) => {
      const lo = Array.from(acc);
      acc = acc.map((a, k) => a + (share[i][k] ?? 0));
      const frac = (v, k) => (share[i][k] == null || total[k] <= 0 ? null : v / total[k]);
      return { lo: lo.map(frac), hi: Array.from(acc, frac) };
    });
    const days = dates.map(agg.dayIndex);
    const lead = Math.max(0, agg.leadIn(dates.map((_, k) => names.reduce((t, _n, i) => t + (raw.hours[i][k] ?? 0), 0))));
    brushMemo.bands = { edges, days, start: Math.max(extent().lo, days[lead]), end: days[days.length - 1] };
  }
  const { edges, days, start, end } = brushMemo.bands;
  const inChart = new Set(state.chartNames.filter((a) => state.colorSlots.has(a)));
  const shown = new Set([...inChart].filter((a) => !state.hidden.includes(a)));
  const pinned = new Set(state.pinned.filter((a) => shown.has(a)));
  const hovered = shown.has(brushFocus) ? brushFocus : null;
  // The rest take, in rank order, the colors no band here has: first those the chart leaves free, then those of
  // chart artists outside the top 10, so no two bands share one. They aren't the chart's artists, so only their
  // own name lights them, never a color they happen to share
  const mine = new Set(names.filter((n) => inChart.has(n)).map((n) => state.colorSlots.get(n)));
  const used = new Set([...inChart].map((a) => state.colorSlots.get(a)));
  const spare = [...Array(10).keys()].filter((s) => !mine.has(s)).sort((a, b) => used.has(a) - used.has(b)); // (10 series colors)
  let next = 0;
  const slotOf = (n) => (inChart.has(n) ? state.colorSlots.get(n) : spare[next++]);
  const bands = names.map((n, i) => ({
    ...edges[i],
    color: `var(--series-${slotOf(n) + 1})`,
    look: litLook(pinned, hovered, n),
  }));
  setBrushBands({ start, end, days, bands }, morph);
}

// When you listened, split into the chart's artists (same colors, pins and hover; keyed in the period bar)
// Each hour's bands share the hour: all your listening in it with Everyone else, or only the shown artists' without
export const clockNote = () =>
  `${noun().who} you listen to through the day, as a share of ` +
  ($("clock-other").checked ? "all your listening in each hour" : `just the ${noun().many} shown, hour by hour`) + ", in your local time zone";
export function paintClock(plays) {
  $("clock-note").textContent = clockNote();
  if (!state.mixArgs || putOff($("chart-clock").closest(".card"), () => paintClock())) return;
  plays ??= shownPlays();
  const [artists, , , pins] = state.mixArgs;
  const includeOther = $("clock-other").checked; // its own toggle
  const keyed = artists.filter((a) => state.colorSlots.has(a));
  const slots = keyed.map((n) => state.colorSlots.get(n));
  const hover = (name) => focusArtist($("chart-rolling"), name);
  const { sigma, curve } = clockSmoothing(); // (smoothed as the rolling chart is)
  renderClock($("chart-clock"), agg.clockBy(plays, keyed, 1), keyed, slots, pins, hover, new Set(state.hidden), includeOther, sigma, curve);
}
$("clock-other").addEventListener("change", () => paintClock());

// Every play and Every day, in the chart's artists' colors (pins and hover as everywhere), the rest gray
// During a pan (state.js) both slide: drawn once over both periods with the artists they had, then moved to the
// clock's range each frame. The pan's end draws them as usual, with the new artists, where they already are.
const SLIDES = {
  "chart-raster": [panRaster, panRasterTo, endPanRaster],
  "chart-calendar": [panCalendar, panCalendarTo, endPanCalendar],
};
const sliding = new Map(); // id -> the pan it slides with
onPan((p) => {
  let ended = false;
  for (const [id, q] of sliding) {
    if (q !== p) continue;
    const [, to, end] = SLIDES[id];
    if (!p.done) {
      to($(id), p.at, p.e);
      continue;
    }
    sliding.delete(id);
    end($(id), p.to);
    ended = true;
  }
  if (ended) paintEvery();
});
// While the period window is dragged (period.js), both follow it each frame (dragEvery) rather than waiting for it to
// stop: given the whole history once, with the artists they have, then shown the window's range. Letting go
// (endDragEvery) lands them on it, then draws them as usual, with the new artists.
const DRAGS = {
  "chart-raster": [panRaster, panRasterTo, (el, to, done) => (endPanRaster(el, to), done())],
  "chart-calendar": [dragCalendar, dragCalendarTo, endDragCalendar],
};
// (Every play is laid out over the window and a length either side, not the whole history: 31 ms rather than 111
// at the drag's start; a window that leaves it lays it out again around it)
const BANDED = new Set(["chart-raster"]);
const dragging = new Map(); // id -> "drag" while it follows the window, "land" while it lands
const dragBand = new Map(); // id -> the days laid out
export function dragEvery(range) {
  if (!state.mixArgs) return;
  hooks.followThumbs?.(range); // (Every day's tile: thumbs.js)
  dragDiscovery(range);
  dragMonthly(range);
  for (const [id, [start, to]] of Object.entries(DRAGS)) {
    const band = dragBand.get(id), off = band && (range.lo < band.lo || range.hi > band.hi);
    if (dragging.get(id) !== "drag" || off) {
      if (putOff($(id).closest(".card"), () => paintEvery())) continue;
      const e = extent(), len = range.hi - range.lo + 1, hidden = new Set(state.hidden);
      const { lo, hi } = BANDED.has(id) ? { lo: Math.max(e.lo, range.lo - len), hi: Math.min(e.hi, range.hi + len) } : e;
      const plays = BANDED.has(id) ? agg.filterRange(state.plays, lo, hi) : state.plays;
      if (!start($(id), state.hidden.length ? plays.filter((p) => !hidden.has(p.artist)) : plays, lo, hi)) continue;
      dragging.set(id, "drag");
      if (BANDED.has(id)) dragBand.set(id, { lo: lo > e.lo ? lo : -Infinity, hi: hi < e.hi ? hi : Infinity });
    }
    to($(id), range);
  }
}
export function endDragEvery() {
  hooks.followThumbs?.(null);
  endDragDiscovery();
  dragBand.clear();
  for (const [id, mode] of dragging) {
    if (mode !== "drag") continue;
    dragging.set(id, "land");
    DRAGS[id][2]($(id), state.range, () => {
      if (dragging.get(id) !== "land") return;
      dragging.delete(id);
      paintEvery();
    });
  }
}
export function paintEvery(plays) {
  if (!state.mixArgs) return;
  const [artists, , , pins] = state.mixArgs;
  const keyed = artists.filter((a) => state.colorSlots.has(a) && !state.hidden.includes(a));
  const slots = keyed.map((n) => state.colorSlots.get(n));
  const hover = (name) => focusArtist($("chart-rolling"), name);
  const { lo, hi } = state.range;
  // "Every day" or "Every week", named as the calendar draws it (after the period settles)
  const unit = (u, top) => {
    $("calendar-title").textContent = `Every ${u}`;
    $("calendar-key-rest").textContent = `unselected ${noun().many}`;
    if (top) $("calendar-key-ramp").textContent = `more hours (the deepest from ${fmtH(top)} in a ${u})`;
    $("calendar-note").textContent = `Each ${u} is tinted by its top ${noun().one}, darker the more you listened`;
  };
  for (const [id, render, otherId] of [["chart-raster", renderRaster, "raster-other"], ["chart-calendar", renderCalendar, "calendar-other"]]) {
    const drag = dragging.get(id);
    if (drag === "drag" || (drag === "land" && !pan)) continue; // (their own: letting go draws them)
    dragging.delete(id); // (a pan takes over a landing)
    if (putOff($(id).closest(".card"), () => paintEvery())) continue;
    if (pan && !pan.done) {
      if (sliding.get(id) === pan) continue; // (sliding: the pan's end draws it)
      const a = Math.floor(Math.min(pan.from.lo, lo)), b = Math.ceil(Math.max(pan.from.hi, hi));
      const hidden = new Set(state.hidden);
      const both = agg.filterRange(state.plays, a, b).filter((p) => !hidden.has(p.artist));
      const [start, to] = SLIDES[id];
      if (start($(id), both, a, b, pan)) {
        sliding.set(id, pan);
        to($(id), pan.at, pan.e);
        continue;
      }
    }
    // A slide whose pan another took over while the card was away (its paint put off) never heard that pan end: it
    // lands here, or it would keep the two periods' layout and no hover
    if (sliding.has(id)) {
      SLIDES[id][2]($(id), state.range);
      sliding.delete(id);
    }
    render($(id), plays ?? shownPlays(), lo, hi, keyed, slots, pins, hover, { other: $(otherId).checked, onUnit: unit });
  }
}
for (const id of ["raster-other", "calendar-other"]) $(id).addEventListener("change", () => paintEvery());

// "Top [Artists] Every [Month]": total hours per month (or longer blocks over a long period, see agg.monthSpan) with the chart's artists picked
// out (same colors, pins and hover), each bar's top artist on top. Its own "Everyone else" toggle
// (#monthly-other) shows or hides the gray, apart from the rolling chart's.
const SPAN_WORDS = {
  1: ["Month", "month's"],
  3: ["3 Months", "quarter's"],
  6: ["6 Months", "half-year's"],
  12: ["Year", "year's"],
  24: ["2 Years", "two years'"],
};
// The months of `plays` in bars of `span` months, with `names`' hours picked out, each at its key (sliceKey). A period
// that starts or ends inside a bar's block holds only part of it: the bar keeps the days it covers (`part`)
function monthRows(plays, names, span, range = state.range) {
  const rows = agg.monthly(plays, names, 5, span);
  for (const r of rows) r.k = sliceKey(r.month, span);
  if (rows.length && range) {
    const lo = agg.dayToDate(range.lo), hi = agg.dayToDate(range.hi);
    rows.forEach((r, i) => {
      const end = new Date(r.month.getFullYear(), r.month.getMonth() + span, 0);
      const from = i === 0 && lo > r.month ? lo : r.month, to = i === rows.length - 1 && hi < end ? hi : end;
      if (from > r.month || to < end) r.part = { from, to };
    });
  }
  return rows;
}
// The shown plays (hidden artists left out) on days lo..hi
const shownIn = (lo, hi) => {
  const plays = agg.filterRange(state.plays, lo, hi);
  if (!state.hidden.length) return plays;
  const hidden = new Set(state.hidden);
  return plays.filter((p) => !hidden.has(p.artist));
};
// A day's place on the monthly axis (keys, fractional): its bar's key, less half a bar, plus how far into its block it
// is. viewOf: the window a range shows, from its first day's start to its last day's end.
const keyAt = (day, span) => {
  const d = agg.dayToDate(day), days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return (d.getFullYear() * 12 + d.getMonth() + (d.getDate() - 1) / days) / span - 0.5;
};
const viewOf = (range, span) => [keyAt(range.lo, span), keyAt(range.hi + 1, span)];
const firstDayOf = (k, span) => agg.dayIndex(new Date(Math.floor((k * span) / 12), (k * span) % 12, 1).getTime());
let monthlyPan = null; // { pan, from, to: the views it slides between, top: [from, to] }
let monthlyLand = 0; // a landing's second beat: the new artists, once the bars have landed with the ones they had
export function paintMonthly(plays, tier = null) {
  if (!state.mixArgs || putOff($("chart-monthly").closest(".card"), () => paintMonthly())) return;
  if (monthlyDrag) return; // (dragged: it slides, dragMonthly, and the let-go draws it)
  plays ??= shownPlays();
  const [artists, , , pins] = state.mixArgs;
  // state.mixArgs can lag a render behind the colors, so leave out any artist without a slot yet
  const keyed = artists.filter((a) => state.colorSlots.has(a));
  // Deselected artists keep their (empty) series, so unticking one shrinks its bars in place instead of redrawing the chart
  const slots = keyed.map((n) => state.colorSlots.get(n));
  const hover = (name) => focusArtist($("chart-rolling"), name);
  const span = agg.monthSpan(plays, tune.maxBars);
  $("monthly-title").textContent = `Top ${noun().Many} Every ${SPAN_WORDS[span][0]}`;
  const other = $("monthly-other").checked;
  const rows = monthRows(plays, keyed, span);
  $("monthly-note").textContent =
    `Each ${SPAN_WORDS[span][1]} top ${noun().one} on top` + (other ? "" : `, among the ${noun().many} shown`) +
    (rows.some((r) => r.part) ? ` · * the period covers only part of this bar` : "");
  const el = $("chart-monthly"), drawn = monthlyDrawn(el), off = new Set(state.hidden);
  clearTimeout(monthlyLand);
  // A pan starting at the same bar size: the bars slide there (a window on the whole history), with the artists they
  // have, the ones on screen as they are and the rest of the way's from its plays; the pan's end draws it as usual
  if (pan && !pan.done && !pan.e && drawn && drawn.span === span && rows.length && monthlyPan?.pan !== pan) {
    const a = Math.floor(Math.min(pan.from.lo, pan.to.lo)), b = Math.ceil(Math.max(pan.from.hi, pan.to.hi));
    const had = new Map(drawn.rows.map((r) => [r.k, r]));
    const all = monthRows(shownIn(a, b), drawn.names, span, null).map((r) => had.get(r.k) ?? r);
    const to = restView(rows);
    monthlyPan = { pan, from: drawn.view, to, top: [drawn.top, hoursTop(rows, other, to)] };
    renderMonthly(el, all, drawn.names, drawn.slots, pins, hover, off, span, drawn.other, { view: drawn.view, top: drawn.top, ms: 0, caption: drawn.caption });
    return;
  }
  if (pan && monthlyPan?.pan === pan) return; // (sliding: the pan's end draws it)
  const ms = tier ? tier.ms : dur(MORPH_MS), ease = tier?.ease ?? EASE_IN_OUT;
  // Landing on bars other than those on screen (a let-go) with other artists: the bars land first, with the artists
  // they have, then the new artists come (a crossfade, as a pin's)
  if (ms && drawn && drawn.span === span && rows.length && drawn.names.join("\u0000") !== keyed.join("\u0000") && !sameView(drawn.view, restView(rows))) {
    renderMonthly(el, monthRows(plays, drawn.names, span), drawn.names, drawn.slots, pins, hover, off, span, other, { ms, ease });
    monthlyLand = setTimeout(() => paintMonthly(), ms);
    return;
  }
  renderMonthly(el, rows, keyed, slots, pins, hover, off, span, other, { ms, ease });
}
const sameView = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
onPan((p) => {
  if (monthlyPan?.pan !== p) return;
  if (p.done) {
    monthlyPan = null;
    // (a pan cut short by a press on the period bar: the drag that follows slides on from here, dragMonthly)
    return void queueMicrotask(() => drag.on || paintMonthly());
  }
  // (each end of the axis travels as that end of the pan's range does)
  const u = (a, b, x) => (b !== a ? (x - a) / (b - a) : p.e);
  const { from, to, top: [a, b] } = monthlyPan;
  const view = [from[0] + (to[0] - from[0]) * u(p.from.lo, p.to.lo, p.at.lo), from[1] + (to[1] - from[1]) * u(p.from.hi, p.to.hi, p.at.hi)];
  slideMonthly($("chart-monthly"), view, a + (b - a) * p.e);
});
// While the period window is dragged it slides too: drawn with the artists it had over the window and half its length
// either side (whole bars; each frame lays out every bar drawn, so no more), then each frame its axis is the window's,
// a bar showing as much as the window covers of its block; what was drawn as the drag started eases into it
// (MONTH_CHASE), and the hours' top chases the window's bars' (on a log scale). The bars keep their heights under the
// window (one strip; those it had are kept as they were); a window that leaves what's drawn draws more around it.
// Letting go lands it on the period as usual, on the drag's tier: its edge bars' partial hours, then the new artists.
const MONTH_CHASE = 120; // ms to cover most of the way
let monthlyDrag = null; // { names, slots, span, other, caption, known: key -> row, rows, band, view, off, top, target, targetTop, raf, last }
function dragMonthly(range) {
  const el = $("chart-monthly");
  if (!monthlyDrag) {
    const drawn = monthlyDrawn(el);
    if (!drawn || !drawn.rows.length || putOff(el.closest(".card"), () => paintMonthly())) return;
    clearTimeout(monthlyLand);
    monthlyPan = null;
    monthlyDrag = { ...drawn, known: new Map(drawn.rows.map((r) => [r.k, r])), band: null, off: null, raf: 0, last: performance.now() };
  }
  const d = monthlyDrag, view = viewOf(range, d.span);
  d.off ??= [d.view[0] - view[0], d.view[1] - view[1]];
  if (!d.band || view[0] < d.band[0] || view[1] > d.band[1]) {
    const half = (view[1] - view[0]) / 2, e = extent();
    const k0 = Math.floor(view[0] - half + 0.5), k1 = Math.ceil(view[1] + half - 0.5);
    d.band = [k0 - 0.5, k1 + 0.5];
    const lo = Math.max(e.lo, firstDayOf(k0, d.span)), hi = Math.min(e.hi, firstDayOf(k1 + 1, d.span) - 1);
    for (const r of monthRows(shownIn(lo, hi), d.names, d.span, null)) if (!d.known.has(r.k)) d.known.set(r.k, r);
    d.rows = [...d.known.values()].sort((p, q) => p.k - q.k);
    const [pins, hover] = [state.mixArgs[3], (name) => focusArtist($("chart-rolling"), name)];
    renderMonthly(el, d.rows, d.names, d.slots, pins, hover, new Set(state.hidden), d.span, d.other, { view: d.view, top: d.top, ms: 0, caption: d.caption });
  }
  d.target = view;
  d.targetTop = hoursTop(d.rows, d.other, view);
  d.raf ||= requestAnimationFrame(monthlyTick);
}
function monthlyTick(now) {
  const d = monthlyDrag;
  if (!d) return;
  d.raf = 0;
  const k = dur(1) ? 1 - Math.exp(-Math.max(0, now - d.last) / MONTH_CHASE) : 1;
  d.last = now;
  d.off = d.off.map((o) => (Math.abs(o * (1 - k)) < 1e-3 ? 0 : o * (1 - k)));
  d.view = [d.target[0] + d.off[0], d.target[1] + d.off[1]];
  const far = Math.abs(Math.log(d.top / d.targetTop)) > 1e-3;
  d.top = far ? Math.exp(Math.log(d.top) + (Math.log(d.targetTop) - Math.log(d.top)) * k) : d.targetTop;
  slideMonthly($("chart-monthly"), d.view, d.top);
  if (far || d.off[0] || d.off[1]) d.raf = requestAnimationFrame(monthlyTick);
}
// (once the drag is over, after the let-go's last range and artists are in: state.js onDrag)
function endDragMonthly() {
  if (!monthlyDrag) return;
  cancelAnimationFrame(monthlyDrag.raf);
  monthlyDrag = null;
  paintMonthly(undefined, { ms: dur(CHASE_MS), ease: EASE_OUT });
}
onDrag((on) => on || endDragMonthly());
$("monthly-other").addEventListener("change", () => paintMonthly());

// What the period found: the items first heard in it (or, with "Reached threshold", whose hours all time reached
// tune.discoveryFloor in it), across it, each as high as its hours all time.
// The chart's artists among them take their colors (same pins and hover); deselected ones are left out. In the genres
// view the finds are tracks, each in its genre's color when that's one of the chart's. Those under
// tune.discoveryFloor minutes all time aren't drawn, but count.
export const FLOORS = [1, 3, 5, 10, 30, 60]; // minutes all time, the slider's stops
// The Listening Threshold slider, as the window slider behaves: the thumb (step 1, so a click snaps straight to its
// stop) glides from where it was to where it's going on the morph tier, its number travelling with it; a drag
// follows the pointer. The Visual tweaks slider can land between stops, where the thumb rests between them.
let floorAt = 0; // where the thumb is, in stops (fractional mid-glide)
let floorGlide = 0;
const floorText = (v) => (v >= 60 ? "1h" : `${Math.round(v)}m`);
const floorValue = (x) => {
  const i = Math.min(FLOORS.length - 2, Math.floor(x));
  return FLOORS[i] + (x - i) * (FLOORS[i + 1] - FLOORS[i]);
};
function placeFloor(x, label) {
  const input = $("discovery-floor"), p = x / (FLOORS.length - 1);
  floorAt = x;
  input.value = x;
  input.style.setProperty("--p", p);
  if (label) {
    label.style.setProperty("--p", p);
    label.textContent = floorText(floorValue(x));
  }
}
// Notches at their places; the one the thumb rests on shows its number (none, between stops)
let floorRested = null; // where restFloor last put it
function restFloor(to) {
  floorRested = to;
  const input = $("discovery-floor"), ticks = input.closest(".slider").querySelector(".ticks");
  ticks.classList.add("settle");
  ticks.querySelector(".glide")?.remove();
  ticks.querySelector(".target")?.classList.remove("target");
  for (const tick of ticks.querySelectorAll("[data-v]")) {
    tick.style.setProperty("--p", tick.dataset.v / (FLOORS.length - 1));
    tick.classList.toggle("on", +tick.dataset.v === to);
  }
  input.step = Number.isInteger(to) ? "1" : "any";
  placeFloor(to);
  getComputedStyle(ticks).color; // apply the change with transitions off
  ticks.classList.remove("settle");
}
function glideFloor(to, tier) {
  const input = $("discovery-floor"), ticks = input.closest(".slider").querySelector(".ticks");
  cancelAnimationFrame(floorGlide);
  floorGlide = 0;
  const from = floorAt, ms = dur(tier);
  if (!ms || from === to) return restFloor(to);
  floorRested = null;
  input.step = "any";
  let label = ticks.querySelector(".glide");
  if (!label) {
    label = document.createElement("span");
    label.className = "on glide";
    ticks.classList.add("settle");
    ticks.querySelector("[data-v].on")?.classList.remove("on");
    ticks.append(label);
    getComputedStyle(label).color;
    ticks.classList.remove("settle");
  }
  ticks.querySelector(".target")?.classList.remove("target");
  ticks.querySelector(`[data-v="${to}"]`)?.classList.add("target");
  const t0 = performance.now();
  const step = (now) => {
    const e = Math.min(1, (now - t0) / ms);
    placeFloor(from + (to - from) * easeInOut(e), label);
    if (e < 1) floorGlide = requestAnimationFrame(step);
    else {
      floorGlide = 0;
      restFloor(to);
    }
  };
  step(t0);
}
function paintFloor() {
  const v = tune.discoveryFloor;
  const i = Math.max(0, FLOORS.findLastIndex((f) => f <= v));
  const at = i >= FLOORS.length - 1 ? i : i + (v - FLOORS[i]) / (FLOORS[i + 1] - FLOORS[i]);
  const input = $("discovery-floor");
  input.setAttribute("aria-valuetext", v >= 60 ? "1 hour" : `${v} min`);
  // (resting where it is already: nothing to place, and every paint of a period drag asks)
  if (at === floorRested && !floorGlide) return;
  glideFloor(at, input.matches(":active") ? CHASE_MS : MORPH_MS); // a drag's thumb chases the pointer rather than lagging it
}
let heardMemo = null;
let foundBy = "first"; // "first" or "reach", the toggle under the slider
$("discovery-by").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || b.getAttribute("aria-pressed") === "true") return;
  for (const o of $("discovery-by").children) o.setAttribute("aria-pressed", o === b);
  foundBy = b.dataset.by;
  paintDiscovery();
});
// During a pan (state.js) Discovery slides: it's drawn once with the finds of both periods, still with the
// artists it had, and each frame moves its axes (the times on the clock's range, the hours' top along with them).
// The pan's end draws it as usual, with the new artists.
let discoveryPan = null; // { pan, top: [from, to] } while one slides
onPan((p) => {
  if (discoveryPan?.pan !== p) return;
  if (p.done) {
    discoveryPan = null;
    // (a pan cut short by a press on the period bar: the drag that follows slides on from here, dragDiscovery)
    return void queueMicrotask(() => drag.on || paintDiscovery());
  }
  const [a, b] = discoveryPan.top;
  panDiscovery($("chart-discovery"), [agg.dayToDate(0).getTime() + p.at.lo * DAY, agg.dayToDate(0).getTime() + (p.at.hi + 1) * DAY], a + (b - a) * p.e);
});
const DAY = 864e5;
// While the period window is dragged it slides too: drawn with the finds of the window and half its length either
// side, with the artists it had, then each frame its time axis is the window's, and its hours' top chases the
// window's finds' (DISC_CHASE, on a log scale). A window that leaves what's drawn draws again around it (at once: the
// dots it shows stay where they are). Each frame re-lays every dot drawn, so it draws no more than that (the whole
// history's was 45 ms a frame). Letting go draws it as usual, with the new artists: only colors and names change.
const DISC_CHASE = 120; // ms to cover most of the way
let discoveryDrag = null; // { ctx, band: the days drawn, top, target, range, raf, last }
function dragDiscovery(range) {
  const el = $("chart-discovery");
  if (!discoveryDrag) {
    if (!discoveryLast || putOff(el.closest(".card"), () => paintDiscovery())) return;
    discoveryPan = null;
    discoveryDrag = { ctx: discoveryCtx(), band: null, top: discoveryLast.top, raf: 0, last: performance.now() };
  }
  const d = discoveryDrag, { ctx } = d;
  if (!d.band || range.lo < d.band.lo || range.hi > d.band.hi) {
    const half = Math.ceil((range.hi - range.lo + 1) / 2);
    d.band = { lo: range.lo - half, hi: range.hi + half };
    const [k, slots, p] = discoveryLast.args;
    renderDiscovery(el, ctx.finds(d.band), ctx.span(range), ctx.floor, d.top, k, slots, p, ctx.hover, tune.discoveryDot, true, ctx.reach);
  }
  d.range = range;
  d.target = d.ctx.topOf(d.ctx.finds(range));
  d.raf ||= requestAnimationFrame(discoveryTick);
}
function discoveryTick(now) {
  const d = discoveryDrag;
  if (!d) return;
  d.raf = 0;
  const k = dur(1) ? 1 - Math.exp(-Math.max(0, now - d.last) / DISC_CHASE) : 1;
  d.last = now;
  d.top = Math.exp(Math.log(d.top) + (Math.log(d.target) - Math.log(d.top)) * k);
  panDiscovery($("chart-discovery"), d.ctx.span(d.range), d.top);
  if (drag.on || Math.abs(Math.log(d.top / d.target)) > 1e-3) d.raf = requestAnimationFrame(discoveryTick);
}
function endDragDiscovery() {
  if (!discoveryDrag) return;
  cancelAnimationFrame(discoveryDrag.raf);
  discoveryDrag = null;
  paintDiscovery();
}
// What a paint of Discovery works from: the finds of a range, the hours' top for them, the period as times
function discoveryCtx() {
  const genre = state.dim === "genre";
  const floor = tune.discoveryFloor / 60, reach = foundBy === "reach" ? floor : 0;
  if (heardMemo?.plays !== state.plays || heardMemo.reach !== reach)
    heardMemo = { plays: state.plays, reach, items: genre ? agg.firstHeardTracks(state.plays, reach) : agg.firstHeard(state.plays, state.dim !== "track", state.dim !== "album", reach) };
  const all = heardMemo.items, hidden = new Set(state.hidden);
  return {
    genre, floor, reach: !!reach,
    finds: ({ lo, hi }) => {
      const start = agg.dayToDate(lo).getTime(), end = agg.dayToDate(hi + 1).getTime();
      return all.filter((e) => e.t >= start && e.t < end && e.hours >= floor && !hidden.has(e.group ?? e.name));
    },
    // The hours axis fits the period's finds, with room above the highest for its name (at least up to an hour)
    topOf: (shown) => Math.max(1, shown.reduce((m, x) => Math.max(m, x.hours), floor) * 1.6),
    span: ({ lo, hi }) => [agg.dayToDate(lo).getTime(), agg.dayToDate(hi + 1).getTime()],
    hover: (name) => focusArtist($("chart-rolling"), name),
  };
}
export function paintDiscovery() {
  if (!state.mixArgs || putOff($("chart-discovery").closest(".card"), () => paintDiscovery())) return;
  // (the genres view finds tracks, each in its genre's color)
  const ctx = discoveryCtx(), { genre, floor, finds, topOf, span, hover } = ctx, reach = ctx.reach && floor;
  $("discovery-title").textContent = `${NOUN[state.dim].Many.slice(0, -1)} Discovery`;
  const [artists, , , pins] = state.mixArgs;
  const hidden = new Set(state.hidden);
  const keyed = artists.filter((a) => state.colorSlots.has(a) && !hidden.has(a)); // (a hidden pin lights nothing, as elsewhere)
  paintFloor();
  const { one, many } = genre ? NOUN.track : noun();
  const shown = finds(state.range);
  const mins = tune.discoveryFloor >= 60 ? "1 hour" : `${+tune.discoveryFloor.toFixed(2)} min`;
  tweenNumber($("discovery-note"), shown.length, {
    format: (n) => {
      const k = `${Math.round(n).toLocaleString()} ${Math.round(n) === 1 ? one : many}`;
      return reach ? `${k} reached ${mins} over this period` : `You discovered ${k} over this period`;
    },
  });
  const el = $("chart-discovery");
  if (discoveryDrag) return; // (dragged: it slides, dragDiscovery, and the let-go draws it)
  if (pan && !pan.done && discoveryLast && discoveryPan?.pan !== pan) {
    // A pan starting: both periods' finds, with the artists already drawn
    const { from, to } = pan;
    const both = finds({ lo: Math.floor(Math.min(from.lo, to.lo)), hi: Math.ceil(Math.max(from.hi, to.hi)) });
    discoveryPan = { pan, top: [discoveryLast.top, topOf(shown)] };
    const [k, slots, p] = discoveryLast.args;
    renderDiscovery(el, both, span(from), floor, discoveryLast.top, k, slots, p, hover, tune.discoveryDot, { to: span(to), top: topOf(shown) }, !!reach);
    return;
  }
  if (discoveryPan?.pan === pan) return; // (sliding: the pan's end draws it)
  discoveryPan = null; // (a slide whose pan another took over while the card was away: drawn at rest below)
  const top = topOf(shown);
  const slots = keyed.map((n) => state.colorSlots.get(n));
  discoveryLast = { top, args: [keyed, slots, pins] };
  renderDiscovery(el, shown, span(state.range), floor, top, keyed, slots, pins, hover, tune.discoveryDot, false, !!reach);
}
let discoveryLast = null; // the last draw's hours top and artists, which a pan slides with

// The listening mix bar: the same artists, colors and per-day hours as the chart above, over the period; and the
// skips and picks of the same artists (skips.js)
let mixMemo = null;
let reasonsMemo = null; // whether the loaded plays carry their reasons (aggregate.hasReasons), per loaded plays
export function renderMix(artists, slots, chartOther, pins) {
  state.mixArgs = [artists, slots, chartOther, pins];
  hooks.paintThumbs?.(); // the gallery's thumbnails follow the same artists (coalesced to one paint a frame)
  paintMixBar();
  paintSkips();
}
// (the bar waits while its card is away, as every graph does: putOff; Skips and picks does the same in updateSkips)
function paintMixBar() {
  if (putOff($("mix-card"), paintMixBar)) return;
  const [artists, slots, , pins] = state.mixArgs;
  const includeOther = $("mix-other").checked; // the bar's own toggle
  const key = [state.dim, state.plays.length, includeOther, ...artists].join("\u0000");
  if (mixMemo?.key !== key) mixMemo = { key, table: agg.dailyTable(state.plays, artists, includeOther) };
  // Deselected artists stay in the key but drop out of the bar (see updateMix)
  const all = includeOther ? [...artists, "Everyone else"] : artists;
  // Each segment also shows its plays over the period; everyone else's are the plays of every artist not shown
  const { items, count } = rangeTotals();
  const plays = new Map(artists.map((n) => [n, items.get(n)?.n ?? 0]));
  if (includeOther) plays.set("Everyone else", count - [...new Set(artists)].reduce((t, n) => t + (items.get(n)?.n ?? 0), 0));
  // A genre's picture is its biggest artist in the period, so it follows the period
  const covers = state.dim === "genre" ? genreCoversIn(rangePlays()) : state.covers;
  updateMix({
    table: mixMemo.table,
    names: all,
    plays,
    slots,
    hidden: new Set(state.hidden),
    pins,
    hasOther: includeOther,
    periodLabel: presetLabel(),
    noun: noun(),
    // Tracks and albums: the name alone, then who made it (and a track's album) beneath
    title: (n) => state.titles?.get(n) ?? n,
    cover: covers ? (n) => covers.get(n) : null,
    by: (n) => {
      const artist = state.owner?.get(n);
      if (!artist) return "";
      const album = state.dim === "track" ? state.albums?.get(n) : null;
      return `by ${artist}` + (album ? ` · ${album}` : "");
    },
    lo: state.range.lo,
    hi: state.range.hi,
  });
}
function paintSkips() {
  const [artists, slots, , pins] = state.mixArgs;
  const { items } = rangeTotals();
  // Skips and picks, when the plays say why they began and ended; plays remembered from before parse.js kept that
  // have it back once the files are read again
  if (reasonsMemo?.raw !== state.raw) {
    const has = agg.hasReasons(state.raw);
    reasonsMemo = { raw: state.raw, has, lost: !has && !state.sample && state.raw.some((p) => p.id) }; // lost: an extended history
  }
  updateSkips({
    names: artists,
    other: $("skips-other").checked,
    slots,
    hidden: new Set(state.hidden),
    pins,
    periodLabel: presetLabel(),
    title: (n) => state.titles?.get(n) ?? n,
    reasons: reasonsMemo.has ? items : null,
    reasonsLost: reasonsMemo.lost,
  });
}

// Palette slot for each artist in the chart, so a color follows the artist instead of their position
// in the stack (which is their rank, and shifts with the period, the artist count and the pins).
// An artist keeps the slot they last had, if it's free. Pinned artists are placed first, so they always
// keep theirs: they're in the chart the whole time they're pinned, so nothing else can have taken it.
// Newcomers take the lowest free slot, but not one just vacated by an artist leaving the chart while another is
// free: the leaver shrinks away as they grow in, and the same color on both would read as one band changing. (With
// every color in use, they take the vacated one.) An artist coming back keeps their old slot on the same terms.
// A pin is the exception: one arriving with a slot was handed it (a part opened in its own view takes its band's
// color, see openPart), so it takes that slot even though its band has just left.
let shownSlots = new Map(); // artist → slot, as last drawn
function assignSlots(artists) {
  const slots = new Array(artists.length);
  const used = new Set();
  const here = new Set(artists);
  const vacated = new Set([...shownSlots].filter(([a]) => !here.has(a)).map(([, slot]) => slot));
  const take = (i, slot) => {
    slots[i] = slot;
    used.add(slot);
    state.colorSlots.set(artists[i], slot);
  };
  // Who keeps their slot first: those already on screen (so pinning someone never recolors an artist in view, even
  // a pinned one whose slot the newcomer once had), then pins, then the rest, each in rank order
  const keepFirst = (i) => (shownSlots.has(artists[i]) ? 2 : 0) + (state.pinned.includes(artists[i]) ? 1 : 0);
  const order = [...artists.keys()].sort((a, b) => keepFirst(b) - keepFirst(a));
  for (const i of order) {
    const had = state.colorSlots.get(artists[i]);
    if (had !== undefined && !used.has(had) && (shownSlots.has(artists[i]) || !vacated.has(had) || state.pinned.includes(artists[i]))) take(i, had);
  }
  const SLOTS = 10; // one per series color
  for (const i of order) {
    if (slots[i] !== undefined) continue;
    let slot = 0;
    while (slot < SLOTS && (used.has(slot) || vacated.has(slot))) slot++;
    if (slot >= SLOTS) {
      const had = state.colorSlots.get(artists[i]);
      slot = had !== undefined && !used.has(had) ? had : 0;
      while (used.has(slot)) slot++;
    }
    take(i, slot);
  }
  shownSlots = new Map(artists.map((a, i) => [a, slots[i]]));
  return slots;
}

// The period's top n artists plus the pinned ones. Pins outside the top n join at the end, on top of
// the stack in the next colors, so the artists already shown keep theirs. They push out the
// lowest-ranked unpinned artists, keeping n artists (or as many as are pinned, if that's more).
// plays: null for the period's (from rangeTotals, kept per period)
export function chartArtists(plays, n) {
  const top = plays
    ? agg.topArtists(plays, n).map((a) => a.name)
    : [...rangeTotals().items].sort((a, b) => b[1].hours - a[1].hours).slice(0, n).map(([name]) => name);
  const extra = state.pinned.filter((a) => !top.includes(a));
  const keep = Math.max(n, state.pinned.length) - extra.length;
  for (let i = top.length - 1; top.length > keep && i >= 0; i--) {
    if (!state.pinned.includes(top[i])) top.splice(i, 1);
  }
  return [...top, ...extra];
}

// Whole bands, or each split into its albums or songs (a genre's also into its artists). The buttons on offer follow
// the view (see splitKind).
export function syncSplit() {
  const group = $("rolling-split");
  const genre = state.dim === "genre";
  // The row is always there; a track can't be split, so its view offers only Whole
  group.querySelector('[data-split="album"]').hidden = (state.dim !== "artist" && !genre) || !state.raw?.some((p) => p.album);
  group.querySelector('[data-split="artist"]').hidden = !genre;
  group.querySelector('[data-split="track"]').hidden = state.dim === "track";
  const kind = splitKind() ?? "";
  for (const b of group.children) b.setAttribute("aria-pressed", b.dataset.split === kind);
}
for (const btn of document.querySelectorAll("#rolling-split button")) {
  btn.addEventListener("click", () => {
    const to = btn.dataset.split || null;
    if (to === splitKind()) return;
    state.split = { ...state.split, [state.dim]: to };
    syncSplit();
    renderRollingChart(currentZoom($("chart-rolling")), true, null, false);
  });
}

// Whether any of the chart or its Hours per week card is on screen (one render draws both). A sweep's in-between
// steps are each a full render, so with neither on screen they're skipped: the sweep keeps its clock (the sliders'
// thumbs and the bar's backdrop still glide) and draws only its end. Scrolled into view partway, the next step
// morphs on from what's drawn.
const onScreen = new Set();
const seen = new IntersectionObserver((entries) => {
  for (const e of entries) e.isIntersecting ? onScreen.add(e.target) : onScreen.delete(e.target);
});
for (const id of ["chart-rolling", "chart-rolling-hours"]) seen.observe($(id));
const chartSeen = () => onScreen.size > 0;

// Sweeps through every blur radius between the old strength and the current one (state.smoothify), rather than
// tweening each point straight from the old curve to the new, which would just crossfade them
export function sweepSmoothing(from) {
  const days = WINDOWS[$("window").value];
  const zoom = currentZoom($("chart-rolling"));
  const span = spanDays(zoom, rawMemo?.raw.dates ?? []);
  const [s0, s1] = [from, state.smoothify].map((k) => smoothSigma(days, k, span));
  const [c0, c1] = [from, state.smoothify].map((k) => smoothCurve(k, span));
  // (a blur radius under half a day counts as half a day: "off" to a little is a small change)
  const total = scaledMs(s0, s1, MORPH_MS, undefined, 0.5);
  return sweep((t, ms) => {
    if (t < 1 && !chartSeen()) return;
    const look = { sigma: s0 + (s1 - s0) * t, smooth: c0 + (c1 - c0) * t };
    renderRollingChart(currentZoom($("chart-rolling")), { ms, easing: "linear" }, look);
    if (t === 1) paintClock(); // the clock follows the new smoothing once, at the end
  }, total, sweepSteps(total));
}
$("smoothify").addEventListener("change", (e) => {
  const from = state.smoothify;
  state.smoothify = e.target.value === "auto" ? "auto" : Number(e.target.value);
  if (state.smoothify !== from) sweepSmoothing(from);
});

// In auto, the smoothing follows the zoom: once the range settles, ease to the blur it now calls for
let zoomTimer = 0;
onZoomChange($("chart-rolling"), () => {
  if (state.smoothify !== "auto") return;
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    const zoom = currentZoom($("chart-rolling"));
    if (!rawMemo || !state.shownSmooth || !Number.isFinite(zoom?.[0])) return;
    const span = spanDays(zoom, rawMemo.raw.dates);
    const sigma = smoothSigma(state.shownWindow, "auto", span);
    const curve = smoothCurve("auto", span);
    if (Math.abs(sigma - state.shownSmooth.sigma) < 0.2 && Math.abs(curve - state.shownSmooth.curve) < 0.02) return;
    cancelSweep();
    renderRollingChart(zoom, { ms: GROW_MS, easing: EASE_OUT.echarts }, { sigma, smooth: curve });
    paintClock();
  }, 150);
});

// The slider's thumb (and its number) travelling from window `from` to `to` days over the sweep's time, on the
// same curve and log scale, for a change the page makes (a period button); a drag moves the thumb itself.
// The thumb needs a fractional value on the way, so its step is lifted while it glides.
let glideRaf = 0;
function endGlide(to = WINDOWS[$("window").value]) {
  cancelAnimationFrame(glideRaf);
  if (!$("window")._glide) return;
  for (const input of windowSliders) {
    input.step = "1";
    input._glide = false;
    input._glideTo = null;
    input.value = WINDOWS.indexOf(to);
    // The travelling number is a label of its own: the new tick takes it over without a cross-fade, or the
    // number would flash as one fades out and the other in
    const ticks = input.closest(".slider").querySelector(".ticks");
    ticks.classList.add("settle");
    ticks.querySelector(".glide")?.remove();
    ticks.querySelector(".target")?.classList.remove("target");
    paintSlider(input);
    getComputedStyle(ticks.querySelector(".on") ?? ticks).color; // apply the change with transitions off
    ticks.classList.remove("settle");
  }
}
export function glideWindow(from, to, ms) {
  if (!ms) return;
  // A window size's place on the slider: between two steps in proportion to the log of its size
  const place = (w) => {
    const i = Math.max(0, Math.min(WINDOWS.length - 2, WINDOWS.findLastIndex((x) => x <= w)));
    return i + Math.max(0, Math.min(1, Math.log(w / WINDOWS[i]) / Math.log(WINDOWS[i + 1] / WINDOWS[i])));
  };
  const labels = windowSliders.map((input) => {
    input._glide = true;
    input._glideTo = to;
    input.step = "any";
    // The number travels as a label of its own, so every tick keeps its notch in place; the current tick hands
    // its number over (not fading)
    const ticks = input.closest(".slider").querySelector(".ticks");
    const label = document.createElement("span");
    label.className = "on glide";
    ticks.classList.add("settle");
    ticks.querySelector("[data-v].on")?.classList.remove("on");
    ticks.querySelector(".target")?.classList.remove("target");
    ticks.querySelector(`[data-v="${WINDOWS.indexOf(to)}"]`)?.classList.add("target");
    ticks.append(label);
    getComputedStyle(label).color;
    ticks.classList.remove("settle");
    return label;
  });
  const t0 = performance.now();
  const tick = (now) => {
    const t = Math.max(0, Math.min(1, (now - t0) / ms));
    const e = t * t * (3 - 2 * t); // the sweep's own curve
    const w = from * (to / from) ** e;
    const at = place(w);
    windowSliders.forEach((input, i) => {
      input.value = at;
      input.style.setProperty("--p", at / (WINDOWS.length - 1));
      labels[i].style.setProperty("--p", at / (WINDOWS.length - 1));
      labels[i].textContent = Math.round(w);
    });
    if (t < 1) glideRaf = requestAnimationFrame(tick);
    else endGlide(to);
  };
  tick(t0);
}

// A new window size: sweep through the sizes in between, evenly spaced on a log scale like the slider's
// ticks. Every step uses the same points (the window fixed on `grid`), so ECharts can tween each point; the
// first step is drawn without animation to put the old window on those points. Edges the old window didn't
// reach appear at once there.
export function sweepWindow(glide = false, to = WINDOWS[$("window").value]) {
  const zoom = () => currentZoom($("chart-rolling"));
  const from = state.shownWindow;
  endGlide(to);
  if (!from || from === to) return Promise.resolve(renderRollingChart(zoom()));
  cancelSweep();
  // Taking longer the more doublings the slice size changes by, the slider's thumb, the chart and the bar's
  // backdrop all on that time
  const total = scaledMs(from, to);
  if (glide) glideWindow(from, to, total);
  const end = agg.rolling(state.plays, state.chartNames, to, $("include-other").checked);
  // A bigger window has fewer points (none until its first window fills, none after its last), so the range
  // shown shrinks to them and a smaller one's widens back to the period. The range travels there on the
  // sweep's clock, over the points of the smaller window (which reach both ranges): on the bigger one's, the
  // lines past its last point would vanish at the first step, and the range snap in. The bigger window's
  // points take over once the sweep lands, where what they leave out is off screen.
  const z0 = zoom();
  const z1 = clampZoom(periodZoom(), end.dates);
  const grid = Math.min(from, to);
  const moves = Number.isFinite(z0?.[0]) && (z0[0] !== z1[0] || z0[1] !== z1[1]);
  // While it moves, every step draws the same points, over both ranges, so none is filtered in or out
  const stretch = moves ? [Math.min(z0[0], z1[0]), Math.max(z0[1], z1[1])] : null;
  const at = (t) => (moves ? travel(z0, z1, t) : zoom());
  renderRollingChart(at(0), false, { window: from, grid, stretch });
  paintBrush(end, { delay: 0, ms: total });
  return sweep((t, ms) => {
    if (t < 1 && !chartSeen()) return;
    const window = t === 1 ? to : Math.round(from * (to / from) ** t);
    renderRollingChart(at(t), { ms, easing: "linear" }, { window, grid, stretch });
  }, total, sweepSteps(total)).then((done) => {
    if (!done || (grid === to && !stretch)) return done;
    // The last step's tween ends a frame or so after the sweep (ECharts draws on the next frame), so the
    // handover waits a step more. Anything drawn meanwhile has already left these points behind.
    const mark = renders;
    return new Promise((resolve) => setTimeout(() => {
      if (renders === mark) renderRollingChart(zoom(), false, { window: to, grid: to });
      resolve(true);
    }, total / sweepSteps(total)));
  });
}

let pending = 0;
for (const id of ["n-artists", "window", "include-other"]) {
  $(id).addEventListener("input", () => {
    // The slice size follows the pointer's step (a click or a drag) with the same eased glide and sweep as a
    // period button: the thumb trails the pointer on the sweep's curve. Read the step now, since a glide
    // in flight keeps moving the thumb to fractional values.
    let to;
    if (id === "window") {
      to = WINDOWS[Math.max(0, Math.min(WINDOWS.length - 1, Math.round(Number($(id).value))))];
      if ($(id)._glide && $(id)._glideTo === to) return; // already on its way there
    }
    cancelAnimationFrame(pending);
    // A new artist count morphs too: artists grow in or shrink away (each step of a drag carries on from the last)
    pending = requestAnimationFrame(() => {
      if (id === "window") return sweepWindow(true, to);
      brushMorph = { ms: MORPH_MS }; // the bar's backdrop morphs with the chart
      renderRollingChart(currentZoom($("chart-rolling")), dur(MORPH_MS));
      brushMorph = null;
    });
  });
}

// The hours card's slider moves the chart's, which carries both
$("hours-window").addEventListener("input", () => {
  $("window").value = $("hours-window").value;
  $("window").dispatchEvent(new Event("input"));
});

// A click on one of the window's notches (or where its number shows) goes to that size, the way a click on the track would
for (const tick of windowSliders.flatMap((input) => [...input.closest(".slider").querySelectorAll(".ticks [data-v]")])) {
  tick.addEventListener("click", () => {
    $("window").value = tick.dataset.v;
    $("window").dispatchEvent(new Event("input"));
  });
}

export function pin(name) {
  if (state.pinned.includes(name) || state.pinned.length >= MAX_PINS) return;
  state.pinned = [...state.pinned, name];
  const ms = pinMs();
  brushMorph = { ms };
  // The chart morphs with the bar's backdrop: a pin's outline and shade fade in, an artist new to it grows in
  renderRollingChart(currentZoom($("chart-rolling")), pinMorph(ms));
  brushMorph = null;
}

// A pin or unpin that leaves the chart's artists as they were only changes how they look: it fades on a highlight's
// quick ease-out (FADE_MS), not a data change's slow in-out; one that brings an artist in or lets one go morphs
function pinMs() {
  const artists = chartArtists(null, Number($("n-artists").value));
  return state.chartNames && artists.join("\u0000") === state.chartNames.join("\u0000") ? FADE_MS : MORPH_MS;
}
const pinMorph = (ms) => (ms === FADE_MS ? { ms: dur(ms), easing: EASE_OUT.echarts } : dur(ms));

// Unpinning is always a click on something of the artist's, so they go straight to being hovered
function unpin(name) {
  state.pinned = state.pinned.filter((a) => a !== name);
  const ms = pinMs();
  brushMorph = { ms };
  // Hovering a pinned artist doesn't tell the page (they're lit already), so say so before the key's chips are
  // rebuilt unpinned: otherwise they'd show unhovered for a beat before the hover reaches them
  focusArtist($("chart-rolling"), name);
  holdFocus($("chart-rolling"), name);
  renderRollingChart(currentZoom($("chart-rolling")), pinMorph(ms));
  holdFocus($("chart-rolling"), null);
  brushMorph = null;
}

// Other modules read these live through their imports, but only this one can assign them
export const setBrushMorph = (m) => (brushMorph = m);
export const setBrushFocus = (name) => (brushFocus = name);
