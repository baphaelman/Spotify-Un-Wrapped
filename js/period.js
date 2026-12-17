// The period: presets, steps, the length buttons and the year menu in the sticky bar, and the graphs
// following the bar's window live as it's dragged.
import * as agg from "./aggregate.js";
import { currentZoom, setZoom } from "./charts.js";
import { setupBrush, setBrushRange } from "./brush.js";
import { dur, CHASE_MS, MORPH_MS, PAN_MS, scaledMs, EASE_IN_OUT, EASE_OUT } from "./motion.js";
import { $, state, RESIZE_LOOK, extent, presetRange, presetOf, presetLabel, rangePlays, hooks, WINDOWS, endPan, putOff, setPeriodDrag, drag, onDrag } from "./state.js";
import { periodZoom, clampZoom, rollingSub, rawMemo, renderRollingChart, paintBrush, renderMix, chartArtists, sweepSmoothing, sweepWindow, setBrushMorph, dragEvery, endDragEvery, holdGrid, glideWindow } from "./rollingview.js";
import { paintArtistKey } from "./key.js";
import { fmtDay } from "./format.js";

const renderAll = (...a) => hooks.renderAll(...a); // main.js
const renderDependents = () => hooks.renderDependents(); // main.js

const spanOf = (r) => r.hi - r.lo + 1;
const yearOf = (d) => agg.dayToDate(d).getFullYear();

// On a phone the bar's first rows (the views, the count, the lengths and presets) scroll away with the page and only
// the timeline and the key stay: the bar sticks this far above the top (css --bar-lift)
const periodBar = document.querySelector(".period-bar");
new ResizeObserver(() => {
  const lift = $("brush-track").offsetTop - parseFloat(getComputedStyle(periodBar).rowGap); // (the row above just out of sight)
  periodBar.style.setProperty("--bar-lift", `${Math.max(0, lift)}px`);
}).observe(periodBar);
const onScreen = (el) => {
  const r = el.getBoundingClientRect();
  return !!el.offsetParent && r.bottom > 0 && r.top < innerHeight;
};

// The bar's text and buttons, and the brush's window, for the current range
let labelMeasured = false; // the label has glided once in this drag
onDrag(() => (labelMeasured = false));
export function syncPeriod(frame = true) {
  hooks.writeLink(); // (main.js: the address follows the period)
  const label = $("year-label");
  // A length picked from the buttons (3m, 1y…) names the day it starts, rather than "Custom"
  const len = [...$("period-resize").children].some((b) => sameRange(state.range, resized(state.range, b.dataset.len)));
  // (a range picked any other way, with the brush's handles or keys, names both its ends: "Mar 4 – Aug 19, 2024")
  const { lo, hi } = state.range;
  const ends = lo === hi ? fmtDay(lo) : `${fmtDay(lo, yearOf(lo) === yearOf(hi) ? { month: "short", day: "numeric" } : undefined)} – ${fmtDay(hi)}`;
  const text = presetOf(state.range) === null ? (len ? fmtDay(lo) : ends) : presetLabel();
  // (while the window is dragged, after its first change, the label follows it as it is, the pointer's: measuring the
  // button for a glide each frame laid the page out three times a frame)
  if (drag.on && labelMeasured) label.textContent = text;
  else if (label.textContent !== text) {
    labelMeasured = drag.on;
    // A date is wider than a year, so the button grows or shrinks to fit, pushing the controls to its left along
    const button = $("year-button"), was = button.getBoundingClientRect().width;
    label.textContent = text;
    label.classList.remove("swap");
    void label.offsetWidth; // restart the swap animation
    label.classList.add("swap");
    const now = button.getBoundingClientRect().width;
    if (was && Math.abs(now - was) > 0.5 && dur(MORPH_MS)) {
      button.animate({ width: [`${was}px`, `${now}px`] }, { duration: dur(MORPH_MS), easing: EASE_IN_OUT.css });
    }
  }
  const p = presetOf(state.range);
  const sel = $("year-filter");
  sel.selectedIndex = p === null ? -1 : [...sel.options].findIndex((o) => o.value === p);
  const e = extent();
  $("year-prev").disabled = p === null ? state.range.lo <= e.lo : sel.selectedIndex <= 0;
  $("year-next").disabled = p === null ? state.range.hi >= e.hi : sel.selectedIndex >= sel.options.length - 1;
  // (only what changed: each write wakes the segmented control's thumb, which measures the buttons)
  for (const b of $("period-resize").children) {
    const on = String(sameRange(state.range, resized(state.range, b.dataset.len)));
    if (b.getAttribute("aria-pressed") !== on) b.setAttribute("aria-pressed", on);
  }
  if (frame) setBrushRange(state.range);
}

const sameRange = (a, b) => a.lo === b.lo && a.hi === b.hi;

// The window `len` long ("30d", "3m" or "1y"), ending where it ends now: the right edge stays put and the
// left edge moves, so the buttons rescale the window back from the most recent day. Months and years are
// calendar ones. A history shorter than that gives what there is.
function resized(range, len) {
  const e = extent();
  const [, n, unit] = len.match(/(\d+)([dmy])/);
  if (unit === "d") return { lo: Math.max(e.lo, range.hi - n + 1), hi: range.hi };
  const months = unit === "y" ? n * 12 : +n;
  const after = agg.dayToDate(range.hi + 1); // the day after the window; the new window starts `months` before it
  const lo = agg.dayIndex(new Date(after.getFullYear(), after.getMonth() - months, after.getDate()).getTime());
  return { lo: Math.max(e.lo, lo), hi: range.hi };
}

let resizeRun = 0; // a newer click drops the period change a sweep was about to start
$("period-resize").addEventListener("click", (e) => {
  ++resizeRun;
  const b = e.target.closest("button");
  if (!b) return;
  const look = RESIZE_LOOK[state.dim][b.dataset.len];
  const range = resized(state.range, b.dataset.len);
  const windowWas = $("window").value;
  const sliceChanges = look && String(WINDOWS.indexOf(look.window)) !== windowWas;
  if (!sameRange(range, state.range)) {
    // The window frame and the chart travel to the new period together first, drawn at the old slice size,
    // and the new artists morph in. With Top … View (or Hours per week) open, the new slice size and the
    // smoothing it calls for morph in with them, on the old size's points (holdGrid), the slider's thumb gliding
    // over the trip. Otherwise the slice size and smoothing change after (see retune), when every artist has data
    // across the period (swept earlier, the old artists would leave the new period's left edge empty).
    const was = state.range;
    const fold = sliceChanges && ["rolling-card", "hours-card"].some((id) => onScreen($(id)));
    if (fold) {
      holdGrid({ days: WINDOWS[+windowWas], of: look.window });
      glideWindow(WINDOWS[+windowWas], look.window, scaledMs(spanOf(was), spanOf(range), PAN_MS) + dur(MORPH_MS));
    }
    setRange(range);
    if (fold ? !retunes(look) : !sliceChanges && !retunes(look)) return;
    const trip = panMs(was) + dur(MORPH_MS); // (panMs reads the new range as the destination)
    const mine = resizeRun;
    return void setTimeout(() => mine === resizeRun && retune(look, fold ? $("window").value : windowWas), trip + 60);
  }
  // Already that long: there's no trip, so the slice size sweeps as if the slider moved (or the smoothing alone morphs)
  retune(look, windowWas);
});

// Auto smoothing follows the period by itself, so a button's own smoothing only replaces a fixed one
const retunes = (look) => look?.smooth !== undefined && state.smoothify !== "auto" && look.smooth !== state.smoothify;

// A period button's slice size and smoothing, as two sweeps one after the other, so each is a plain change
// of one thing: the slice size (slider and chart), then the smoothing (the select and the chart's blur)
function retune(look, windowWas) {
  if (!look) return;
  const setSlice = () => ($("window").value = WINDOWS.indexOf(look.window));
  const smoothly = retunes(look);
  const setSmooth = () => {
    const from = state.smoothify;
    state.smoothify = look.smooth;
    $("smoothify").value = String(look.smooth);
    return from;
  };
  const slice = String(WINDOWS.indexOf(look.window)) !== windowWas;
  const then = (p, next) => p.then((done) => done !== false && next());
  const sliceSweep = () => {
    setSlice();
    return slice ? sweepWindow(true) : Promise.resolve(true);
  };
  const smoothSweep = () => sweepSmoothing(setSmooth());
  if (!smoothly) {
    sliceSweep();
    if (!slice) renderRollingChart(currentZoom($("chart-rolling")), true);
  } else then(sliceSweep(), smoothSweep);
}

// A preset or a step: the chart and the window frame travel to the new period together (one clock: the frame
// is placed from the chart's own pan, frame by frame), then the artists change
export function setRange(range, animate = true) {
  ++resizeRun; // drops a period change a button's sequence was about to make
  const was = state.range;
  state.range = range;
  const from = animate && was ? was : false;
  const travels = from && panMs(from) > 0;
  // (the frame is the pan's, unless there's no pan to follow)
  syncPeriod(!travels);
  settleRange(from);
}

// The graphs, lists and stats take on state.range: the chart pans from the range `from`, the frame with it, then
// the bands morph
function settleRange(from) {
  const pan = panMs(from);
  // Like the chart: the window slides across first, then the bands behind it morph to the new artists
  setBrushMorph(pan ? { delay: pan, ms: MORPH_MS } : null);
  renderAll(undefined, from);
  setBrushMorph(null);
}

export function setPeriod(value) {
  setRange(presetRange(value));
}

// A year is always the whole year (January 1 to December 31, or as much as the history has), whatever length the
// window had before
$("year-filter").addEventListener("change", (e) => setPeriod(e.target.value));
// Presets run All time, oldest year … newest year, so stepping walks through them in order. From a stretch
// the brush picked there's no next preset, so a step moves the window along by its own length instead.
function stepPeriod(dir) {
  const sel = $("year-filter");
  if (sel.selectedIndex >= 0) return setPeriod(sel.options[sel.selectedIndex + dir].value);
  const e = extent();
  // A length picked from the buttons stays that length: the window moves by its own months or days, and
  // resized() cuts it short against either end of the history exactly as the button would
  const b = [...$("period-resize").children].find((c) => sameRange(state.range, resized(state.range, c.dataset.len)));
  if (b) {
    const [, n, unit] = b.dataset.len.match(/(\d+)([dmy])/);
    let hi;
    if (unit === "d") hi = state.range.hi + dir * n;
    else {
      const after = agg.dayToDate(state.range.hi + 1), months = (unit === "y" ? 12 : 1) * n;
      hi = agg.dayIndex(new Date(after.getFullYear(), after.getMonth() + dir * months, after.getDate()).getTime()) - 1;
    }
    return setRange(resized({ lo: 0, hi: Math.min(e.hi, Math.max(hi, e.lo)) }, b.dataset.len));
  }
  const n = spanOf(state.range);
  const lo = Math.min(e.hi - n + 1, Math.max(e.lo, state.range.lo + dir * n));
  setRange({ lo, hi: lo + n - 1 });
}
$("year-prev").addEventListener("click", () => stepPeriod(-1));
$("year-next").addEventListener("click", () => stepPeriod(1));

// The brush: the graphs follow the window as it's dragged. The chart's range only slides when the artists
// stay the same (liveRender), so a drag is cheap and the rest settles as the artists change. Every play and Every
// day slide with the chart, and take the new artists as the window is let go.
let livePending = 0;
let frameOwed = false; // a frame is waiting to run liveRender
let liveWaiting = false; // the timer is waiting to run liveSettle
let depsOwed = false; // the dependents' frame is waiting
let dragEnds = false; // the window is let go; the drag is over once the dependents have drawn
let dragLen = undefined; // while the window is dragged: the length button it started on (null for none) if it moves whole
setupBrush((range) => {
  if (dragLen === undefined) {
    const old = state.range, b = [...$("period-resize").children].find((c) => sameRange(old, resized(old, c.dataset.len)));
    dragLen = b && spanOf(range) === spanOf(old) ? b.dataset.len : null;
  }
  // A window that started on 3m, 6m, 1y... stays that length (in calendar months) as it moves, as a step does
  if (dragLen) range = resized({ lo: 0, hi: range.hi }, dragLen);
  endPan(); // the window is the pointer's now
  state.range = range;
  syncPeriod();
  setPeriodDrag(true); // (state.js: every graph chases the window until the drag is settled)
  dragEnds = false;
  cancelAnimationFrame(livePending);
  frameOwed = true;
  livePending = requestAnimationFrame(liveRender);
  return range;
}, (...a) => {
  dragLen = undefined;
  endDragEvery();
  endPeriodDrag();
  return paintBrush(...a);
});

// The period menu: the hidden select's options, shown in a menu that lives in the sticky bar, so it
// moves with the bar on scroll (a native dropdown can end up off screen). It lists All time, then the years
// newest first; the select itself stays oldest first, which is the order the ‹ › steps walk
function openYearMenu() {
  const menu = $("year-menu");
  const [all, ...years] = $("year-filter").options;
  menu.replaceChildren(
    ...[all, ...years.reverse()].map((o) => {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.tabIndex = -1;
      li.dataset.value = o.value;
      li.setAttribute("aria-selected", o.selected);
      li.textContent = o.text;
      li.addEventListener("click", () => chooseYear(o.value));
      return li;
    })
  );
  menu.hidden = false;
  $("year-button").setAttribute("aria-expanded", "true");
  const current = menu.querySelector('[aria-selected="true"]');
  current?.scrollIntoView({ block: "nearest" });
  current?.focus();
}

function closeYearMenu(refocus = false) {
  if ($("year-menu").hidden) return;
  $("year-menu").hidden = true;
  $("year-button").setAttribute("aria-expanded", "false");
  if (refocus) $("year-button").focus();
}

function chooseYear(value) {
  closeYearMenu(true);
  if (value !== presetOf(state.range)) setPeriod(value);
}

$("year-button").addEventListener("click", () => ($("year-menu").hidden ? openYearMenu() : closeYearMenu()));
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".year-picker")) closeYearMenu();
});
$("year-menu").addEventListener("keydown", (e) => {
  const items = [...$("year-menu").children];
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape") {
    e.preventDefault(); // (only the menu: the gallery leaves the open graph be)
    closeYearMenu(true);
  } else if (e.key === "Tab") closeYearMenu();
  else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    if (i >= 0) chooseYear(items[i].dataset.value);
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[Math.min(items.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))].focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    items[e.key === "Home" ? 0 : items.length - 1].focus();
  }
});

// A preset or step pans the chart sideways between periods of about the same length, and zooms when the length
// changes, taking longer the more doublings it is (3 months to 2 years is three; see scaledMs)

// `from` is the range being left, to animate from (false to just draw)
export function panMs(from) {
  return from ? scaledMs(spanOf(from), spanOf(state.range), PAN_MS) : dur(PAN_MS);
}

// The brush moved the window. Everything the range feeds is redrawn; the rolling chart only slides to the
// new range while its artists stay the same, and redraws (with the new artists) when they change.
// The chart's range slides every frame, which is cheap. The rest (new artists, lists, stats, the other
// charts) is a few frames of work, so it runs at most every LIVE_MS while the window moves, and once more
// when it stops. The chart and the rest go in separate frames, so neither waits on the other.
// How often depends on how slow this machine finds it: the work gets at most a third of the time.
const LIVE_MS = 90;
let liveAt = 0;
let liveCost = 0;
let liveTimer = 0;
let liveDeps = 0;
let liveTail = null; // the chart's own followers (the mix bar and the bar's backdrop), put off to the next frame
function liveRender() {
  frameOwed = false;
  if (!state.plays || !state.range) return;
  // (off screen, as in the gallery's stage, the chart takes the zoom as it comes back rather than redrawing each frame)
  const zoom = () => setZoom($("chart-rolling"), clampZoom(periodZoom(), rawMemo?.raw.dates));
  if (!putOff($("rolling-card"), zoom)) zoom();
  dragEvery(state.range); // (Every play and Every day follow it each frame too)
  clearTimeout(liveTimer);
  liveWaiting = false;
  const wait = liveAt + Math.max(LIVE_MS, liveCost * 3) - performance.now();
  if (wait <= 0) liveSettle();
  else {
    liveWaiting = true;
    liveTimer = setTimeout(liveSettle, wait);
  }
}

// The window is let go: what the last moves still owe is drawn now, still as part of the drag (so it chases like the
// rest rather than starting a slow morph), and the drag is over once the dependents have drawn
function endPeriodDrag() {
  if (frameOwed) {
    cancelAnimationFrame(livePending);
    liveRender();
  }
  if (liveWaiting) {
    clearTimeout(liveTimer);
    liveSettle();
  }
  if (depsOwed) dragEnds = true;
  else setPeriodDrag(false);
}

function liveSettle() {
  liveWaiting = false;
  liveAt = performance.now();
  liveSettleChart();
  const chartCost = performance.now() - liveAt;
  liveAt += chartCost;
  liveCost = chartCost;
  cancelAnimationFrame(liveDeps);
  depsOwed = true;
  liveDeps = requestAnimationFrame(() => {
    depsOwed = false;
    const t0 = performance.now();
    try {
      renderDependents();
      if (liveTail) liveTail();
      liveTail = null;
    } finally {
      if (dragEnds) {
        dragEnds = false;
        setPeriodDrag(false);
      }
    }
    const cost = performance.now() - t0;
    liveCost = chartCost + cost;
    liveAt = Math.max(liveAt, t0) + cost;
  });
}

function liveSettleChart() {
  const n = Number($("n-artists").value);
  const artists = chartArtists(null, n);
  if (state.chartNames && artists.join("\u0000") === state.chartNames.join("\u0000") && state.mixArgs) {
    $("rolling-sub").textContent = rollingSub(n, WINDOWS[$("window").value], $("include-other").checked);
    renderMix(...state.mixArgs);
  } else {
    // New artists morph in while the range keeps sliding, the backdrop in the bar with them
    const ms = dur(CHASE_MS);
    renderRollingChart(periodZoom(), ms && { ms, live: true }, null, false);
    liveTail = () => {
      if (state.mixArgs) renderMix(...state.mixArgs);
      paintArtistKey();
      paintBrush(undefined, ms ? { ms, ease: EASE_OUT.js } : null);
    };
  }
}
