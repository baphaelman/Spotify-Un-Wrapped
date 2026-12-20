// Top Artists Every Month (renderMonthly): stacked bars, their captions and the lines under them.

import { FADE_MS, ENTER_MS, MORPH_MS, EASE_IN_OUT, setOptionFaded, dur, litLook, isPinLook } from "../motion.js";
import { tune } from "../tune.js";
import { tokens, mix } from "../colors.js";
import { fmtHoursRound } from "../format.js";
import { baseAxis, chart, instances, row, tooltipBase, morphShapes, part } from "./core.js";

// Total hours per month (or per `span` months), stacked: the month's top artist on top of each bar, filled in strongly and captioned
// above it where there's room; below them the chart's other artists in a lighter tint; and at the base everyone
// else in gray. Artists with less than FOLD of a month are folded into the gray, so small slices don't clutter
// it, unless they're lit (pinned, or hovered anywhere on the page, through focusMonthly): then they show, filled
// in and outlined, while the rest dim. Hovering a month lists its top five. names/slots are the chart's artists
// and their palette slots; pins is {has, toggle}; hover(name|null) reports the pointer; off holds deselected
// artists (never lit). other: false leaves everyone else out, so each bar is only the chart's artists and its
// top artist is the biggest of them.
// The bars stand on a value axis at their slice keys (sliceKey), so the chart is a window on the whole history: a
// period's bars slide to another's (slideMonthly) rather than changing in place. opts: view, the keys the axis shows
// (at rest restView: the rows', half a slice either side); top, the hours axis' top (at rest ECharts' own); ms and
// ease, the morph (MORPH_MS in-out; 0 draws it at once); caption, whether captions show (at rest: when they fit).
const FOLD = 0.03;
const monthlyState = new WeakMap();
// A bar's key: its first month counted from year 0, in blocks of `span` months (as rank race counts its slices)
export const sliceKey = (d, span) => Math.floor((d.getFullYear() * 12 + d.getMonth()) / span);
export const restView = (rows) => (rows.length ? [rows[0].k - 0.5, rows.at(-1).k + 0.5] : [0, 1]);
const sameView = (a, b) => !!a && !!b && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
export function renderMonthly(el, rows, names = [], slots = [], pins = null, hover = () => {}, off = new Set(), span = 1, other = true, opts = {}) {
  const t = tokens();
  for (const r of rows) r.k ??= sliceKey(r.month, span);
  const view = opts.view ?? restView(rows);
  const ms = opts.ms ?? dur(MORPH_MS), ease = opts.ease ?? EASE_IN_OUT;
  const short = (d) => d.toLocaleDateString(undefined, { month: "short" });
  // A bar's period: "Mar 2024", "Jan–Jun 2024", "2024" or "2024–2025"
  const label = (d) =>
    span === 24
      ? `${d.getFullYear()}–${d.getFullYear() + 1}`
      : span === 12
        ? String(d.getFullYear())
        : span > 1
          ? `${short(d)}–${short(new Date(d.getFullYear(), d.getMonth() + span - 1, 1))} ${d.getFullYear()}`
          : d.toLocaleDateString(undefined, { year: "numeric", month: "short" });
  // Months: every month's name. Years: every bar. Quarters and halves: each January with its year.
  const tick = (r) => {
    const text = span === 1 ? short(r.month) : span >= 12 || r.month.getMonth() === 0 ? String(r.month.getFullYear()) : "";
    return text && r.part ? text + "*" : text; // (* a bar the period only partly covers, as the card's note says)
  };
  const day = (d, year) => d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
  const grid = { left: 48, right: 16, top: 28, bottom: 32 };
  // Room for a caption above each bar; too narrow and they're left off (the tooltip still names the top artist)
  const slotW = rows.length ? (el.clientWidth - grid.left - grid.right) / (view[1] - view[0]) : 0;
  const caption = opts.caption ?? slotW >= 56;
  const slotOf = new Map(names.map((n, k) => [n, slots[k]]));
  const colorOf = (n) => (slotOf.has(n) ? t.series[slotOf.get(n)] : t.other);
  const c = chart(el);
  const prev = monthlyState.get(el);
  // A new bar size changes every bar, so the chart draws afresh rather than morphing bars into unrelated ones
  const fresh = !prev || prev.span !== span || prev.names.join("\u0000") !== names.join("\u0000");
  // last: each series' values on screen (see settleMonthly)
  // Captions: the top artist's name, in one row along the top of the plot above every column, with room for every
  // line a caption can take
  if (caption) grid.top += (CAP_LINES - 1) * CAP_LINE_H;
  const st = { names, slots, rows, span, other, t, off, pins, colorOf, underline: caption, grid, view, top: opts.top ?? null, at: new Map(rows.map((r, i) => [r.k, i])), hovered: prev?.hovered ?? null, picked: prev?.picked ?? null, full: prev?.full ?? null, fullNext: prev?.full ?? null, last: fresh ? null : prev.last };
  monthlyState.set(el, st);
  // Bars morph until then; a hover's setOption before it would restart their easing (see focusMonthly)
  st.busyUntil = fresh ? 0 : performance.now() + ms;
  // (each value [hours, key]: ECharts stacks the first value it's given, so the hours come first; cut at the plot's
  // edges, as a slide carries bars past them)
  const bar = { type: "bar", stack: "month", barCategoryGap: `${tune.barGap}%`, encode: { x: 1, y: 0 }, clip: true };
  // The series as set, from their looks (monthlySeries)
  st.dress = (looks) => [
    { ...looks[0], name: "Everyone else", ...bar, silent: true },
    ...[...names, ...names].map((n, j) => ({ ...looks[j + 1], name: n, ...bar, cursor: pins ? "pointer" : "default" })),
    { ...looks[2 * names.length + 1], name: "Top artist", ...bar },
  ];
  const looks = monthlySeries(st);
  // New artists over the same bars (a pin, the artist count): the bars stand still and only who fills them
  // changes, so the old chart fades out over the new one instead of the bars growing in again
  const crossfade = fresh && prev && prev.span === span && sameView(prev.view, view) && dur(MORPH_MS) > 0;
  // Rebuilding under an open tooltip (a click pinning a new artist in) leaves it filling a removed element
  if (fresh && prev) c.dispatchAction({ type: "hideTip" });
  if (crossfade) fadeOutFrame(el, t.surface);
  setOptionFaded(
    c,
    {
      animation: !crossfade,
      animationDuration: ENTER_MS,
      animationDurationUpdate: ms,
      animationEasingUpdate: ease.echarts,
      grid,
      tooltip: {
        ...tooltipBase(t),
        trigger: "axis",
        // The tooltip follows the column, without shading it
        axisPointer: { type: "none" },
        formatter: (ps) => {
          const r = rows[ps[0].dataIndex];
          const { hours, top } = barView(st, r);
          const head = `<div style="margin-bottom:4px"><b>${label(r.month)}</b> <span style="opacity:.75">${fmtHoursRound(hours)}</span>` +
            (r.part ? `<div style="opacity:.75">Only ${day(r.part.from)} – ${day(r.part.to, true)}</div>` : "") + `</div>`;
          if (!hours) return head;
          const lit = litSet(st);
          const pct = (h) => `${Math.round((h / hours) * 100)}%`;
          // Lit artists outside the month's top five follow it
          const extra = names
            .map((n, k) => ({ name: n, hours: r.by[k] }))
            .filter((a) => lit.has(a.name) && a.hours > 0 && !top.some((x) => x.name === a.name));
          return head + [...top, ...extra].map((a) => row(colorOf(a.name), pct(a.hours), a.name, lit.has(a.name))).join("");
        },
      },
      // (each bar named under it, at its key)
      xAxis: {
        type: "value",
        min: view[0],
        max: view[1],
        ...baseAxis(t),
        axisLabel: { color: t.muted, customValues: rows.map((r) => r.k), formatter: (v) => (st.at.has(v) ? tick(rows[st.at.get(v)]) : "") },
        axisPointer: { triggerEmphasis: false },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        max: st.top,
        ...baseAxis(t),
        axisLine: { show: false },
        // (a slide's top is between round numbers: its label goes until it lands)
        axisLabel: { color: t.muted, formatter: (v) => `${v} h`, showMaxLabel: st.top == null },
      },
      series: st.dress(looks),
    },
    // Colors and outlines fade with the bars' morph rather than snapping before it
    { notMerge: fresh },
    fresh ? 0 : ms,
    ease.echarts
  );
  // The gray top series' artist is each bar's top one (looked up, not named in its data: ECharts matches data by
  // name, so a bar whose name changed would fade out where it stood instead of morphing with the others)
  const artistOf = (p) => (p.seriesId === "top" ? barView(st, rows[p.dataIndex]).top[0]?.name : p.seriesName);
  settleMonthly(el, st, looks);
  clipBars(el);
  paintUnderlines(el, st, !ms); // (drawn at once: a slide's start, its lines where they are)
  // The pointer picks the artist whose slice it's over; anywhere else in a column, it picks the column's top
  // artist, so hovering or clicking the column is hovering or clicking them. A top artist outside the chart can
  // be picked too: clicking pins them into it, but only the chart's artists light up on hover (shared with the
  // rest of the page). ECharts reports the slice (mouseover/out) before zrender's mousemove, which then works
  // out the pick. A pin re-renders the chart without moving the pointer, so the slice under it carries over, and
  // a click works out its own pick.
  // `lit` is the artist last reported to hover(): only the chart's artists, carried over a re-render so it's
  // cleared when the pointer leaves
  const pickable = (n) => n != null && !off.has(n);
  let slice = pickable(prev?.slice?.()) ? prev.slice() : null;
  let lit = prev?.lit?.() ?? null;
  st.slice = () => slice;
  st.lit = () => lit;
  // A column runs from the top of the card down to the axis, so the space above the bars (where the captions sit,
  // outside the plot) and the card's header beside the title answer too, tooltip and all: ECharts only shows it
  // inside the plot, so it's asked for there
  let tipAbove = null;
  const pick = (x, y) => {
    let n = slice;
    const inColumn = x >= grid.left && x <= el.clientWidth - grid.right && y <= el.clientHeight - grid.bottom;
    const i = inColumn ? st.at.get(Math.round(c.convertFromPixel({ gridIndex: 0 }, [x, Math.max(y, grid.top)])[0])) : null;
    if (n == null && rows[i]) {
      const top = barView(st, rows[i]).top[0]?.name;
      if (pickable(top)) n = top;
    }
    // Asked for on every move, since ECharts hides it again whenever the pointer moves outside the plot
    const above = rows[i] && y < grid.top ? i : null;
    if (above != null) c.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: above });
    else if (tipAbove != null && !c.containPixel("grid", [x, y])) c.dispatchAction({ type: "hideTip" });
    tipAbove = above;
    c.getZr().setCursorStyle(n != null && pins ? "pointer" : "default");
    const l = names.includes(n) ? n : null;
    if (l !== lit) hover((lit = l));
    if (n !== st.picked) {
      st.picked = n;
      paintCaptionMarks(el, st);
    }
    return n;
  };
  const leave = () => {
    slice = null;
    if (st.picked != null) {
      st.picked = null;
      paintCaptionMarks(el, st);
    }
    if (lit != null) hover((lit = null));
    if (tipAbove != null) c.dispatchAction({ type: "hideTip" });
    tipAbove = null;
  };
  const zr = c.getZr();
  if (prev?.zr) for (const [ev, fn] of Object.entries(prev.zr)) zr.off(ev, fn);
  st.zr = {
    mousemove: (e) => pick(e.offsetX, e.offsetY),
    globalout: leave,
    click: (e) => {
      const n = pick(e.offsetX, e.offsetY);
      if (n != null) pins?.toggle(n);
    },
  };
  for (const [ev, fn] of Object.entries(st.zr)) zr.on(ev, fn);
  // The card around the chart, outside it: its controls and text keep to themselves, the rest is the column below
  const card = el.closest(".card");
  if (prev?.card) for (const [ev, fn] of Object.entries(prev.card)) card?.removeEventListener(ev, fn);
  const fromCard = (e) => {
    if (el.contains(e.target)) return undefined; // the chart's own handlers have it
    const r = el.getBoundingClientRect();
    const own = e.target.closest("h2, p, label, button, input, a");
    const n = own ? (leave(), null) : pick(e.clientX - r.left, e.clientY - r.top);
    card.style.cursor = n != null && pins ? "pointer" : "";
    return n;
  };
  st.card = card && {
    pointermove: fromCard,
    pointerleave: () => {
      card.style.cursor = "";
      leave();
    },
    click: (e) => {
      const n = fromCard(e);
      if (n != null) pins?.toggle(n);
    },
  };
  if (card) for (const [ev, fn] of Object.entries(st.card)) card.addEventListener(ev, fn);
  c.off("mouseover");
  c.off("mouseout");
  c.off("click");
  c.on("mouseover", (p) => (slice = pickable(artistOf(p)) ? artistOf(p) : null));
  c.on("mouseout", () => (slice = null));
}

// What the chart draws now, for a slide to start from: its rows, artists (names, slots), bar size, everyone else,
// captions, the keys its axis shows (view) and its hours axis' top
export function monthlyDrawn(el) {
  const st = monthlyState.get(el), c = instances.get(el);
  const top = c && !c.isDisposed() && c.getModel()?.getComponent("yAxis")?.axis?.scale.getExtent()[1];
  if (!st || !(top > 0)) return null;
  return { rows: st.rows, names: st.names, slots: st.slots, span: st.span, other: st.other, caption: st.underline, view: [...st.view], top };
}
// One frame of a slide: the axis shows `view` (keys, fractional) and the hours axis tops at `top`, the bars, their
// lines, washes and captions placed for it at once (a slide's frames keep their own clock, as rank race's do). The rows
// drawn must reach past the view (renderMonthly with ms 0 draws them where they are).
export function slideMonthly(el, view, top) {
  const st = monthlyState.get(el), c = instances.get(el);
  if (!st || !c || c.isDisposed() || (sameView(st.view, view) && st.top === top)) return;
  st.view = view;
  st.top = top;
  c.setOption({ animationDurationUpdate: 0, xAxis: { min: view[0], max: view[1] }, yAxis: { max: top } }, { lazyUpdate: false });
  clipBars(el);
  paintUnderlines(el, st, true);
}
// The bars are cut at the plot's sides, as they slide past them. ECharts' own clip (clip: true) lets bars on a value
// axis stand a bar's width past the plot, and takes off any clip given to a series between draws, so each series'
// group keeps one of the plot's width (and any height) for good.
function clipBars(el) {
  const c = instances.get(el), r = c?.getModel()?.getComponent("grid")?.coordinateSystem?.getRect();
  if (!r) return;
  let changed = false;
  for (const m of c.getModel().getSeries()) {
    const g = c.getViewOfSeriesModel(m)?.group;
    if (!g) continue;
    if (!g._keepClip) {
      g._keepClip = new echarts.graphic.Rect({ shape: { x: 0, y: -1e4, width: 0, height: 3e4 } });
      g.setClipPath(g._keepClip);
      g.removeClipPath = () => {};
    }
    if (g._keepClip.shape.x !== r.x || g._keepClip.shape.width !== r.width) {
      g._keepClip.setShape({ x: r.x, width: r.width });
      changed = true;
    }
  }
  // (drawn again now, cut, rather than a frame later)
  if (changed) c.getZr().refreshImmediately();
}
// The hours axis' top for the bars the view shows any of, as ECharts would pick it at rest (five steps of a round
// number): what a slide eases toward. other: false, a bar is only the chart's artists.
export function hoursTop(rows, other, view) {
  let max = 0;
  for (const r of rows)
    if (r.k + 0.5 > view[0] && r.k - 0.5 < view[1]) max = Math.max(max, other ? r.hours : r.by.reduce((s, h) => s + h, 0));
  if (!(max > 0)) return 1;
  const step = echarts.number.nice(max / 5, true);
  return Math.ceil(max / step) * step;
}

// Lay a copy of the chart's current frame over it and fade it out (MORPH_MS), so whatever is drawn next crossfades
// in. A copy still fading from an earlier call is folded into the new one, at the opacity it has reached.
function fadeOutFrame(el, background) {
  const src = el.querySelector("canvas");
  if (!src) return;
  const copy = document.createElement("canvas");
  copy.width = src.width;
  copy.height = src.height;
  const ctx = copy.getContext("2d");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, copy.width, copy.height);
  ctx.drawImage(src, 0, 0);
  for (const old of el.querySelectorAll(".chart-fade")) {
    ctx.globalAlpha = +getComputedStyle(old).opacity;
    ctx.drawImage(old, 0, 0);
    old.remove();
  }
  copy.className = "chart-fade";
  Object.assign(copy.style, { position: "absolute", left: 0, top: 0, width: src.style.width, height: src.style.height, pointerEvents: "none", zIndex: 1 });
  if (getComputedStyle(el).position === "static") el.style.position = "relative";
  el.append(copy);
  copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MORPH_MS, easing: EASE_IN_OUT.css, fill: "forwards" }).finished.then(
    () => copy.remove(),
    () => {}
  );
}

// The artists in the spotlight: the pinned ones, and the one hovered
const pinnedSet = (st) => new Set(st.names.filter((n) => st.pins?.has(n) && !st.off.has(n)));
function litSet(st) {
  const lit = pinnedSet(st);
  if (st.hovered != null) lit.add(st.hovered);
  return lit;
}
// How much of an artist's color fills their slices in each look of the hover/pin rule (litLook): deeper than the
// rolling chart's tints, since a slice is small
export const MONTH_SHADE = { rest: 0.25, hover: 0.38, pin: 0.5, pinHover: 0.62, dim: 0.1, dimHover: 0.16 };

// A bar's total and its top five, [{ name, hours }]: of everyone, or only of the chart's artists when everyone
// else is left out
function barView(st, r) {
  if (st.other) return { hours: r.hours, top: r.top };
  const own = st.names.map((name, k) => ({ name, hours: r.by[k] })).filter((a) => a.hours > 0);
  return { hours: own.reduce((s, a) => s + a.hours, 0), top: own.sort((a, b) => b.hours - a.hours).slice(0, 5) };
}

// The series' ids, data and styles, bottom to top: the gray remainder (rest), each chart artist's slices (m{k}),
// each chart artist's top-of-the-month block (t{k}), then the top block of a month whose top artist isn't in the
// chart (top, gray). Giving every artist their own top series keeps a region theirs when they stop being on
// top (deselected, say), so it shrinks away instead of turning into someone else's. A small artist's slice is
// folded into the gray unless they're lit, so lighting one grows their slices out of it. Without everyone else
// there's no gray to fold into, so every slice shows and the gray shrinks away.
function monthlySeries(st) {
  const { t, names, rows, colorOf } = st;
  const lit = litSet(st);
  const pinned = pinnedSet(st);
  const fill = (col, look) => mix(t.surface, col, MONTH_SHADE[look]);
  // A hairline in the surface color between slices, or the artist's color around a pinned one (only a pin outlines)
  const edge = (col, on) => (on ? { borderColor: col, borderWidth: 1.5 } : { borderColor: t.surface, borderWidth: 1 });
  const radius = { borderRadius: [1.5, 1.5, 0, 0] };
  // A zero-height bar still strokes its outline, so an emptied bar keeps it only while it shrinks (settleMonthly
  // takes it off after). Each bar at its key, and named by it, so ECharts carries a bar to its key's new place
  const items = (id, values) =>
    values.map((v, i) => ({ name: String(rows[i].k), value: [v, rows[i].k], ...(v > 0 || st.last?.get(id)?.get(rows[i].k) > 0 ? {} : { itemStyle: { borderWidth: 0 } }) }));
  const tops = rows.map((r) => barView(st, r).top[0]);
  const shown = names.map((n, k) =>
    rows.map((r, i) => n !== tops[i]?.name && r.by[k] > 0 && (!st.other || lit.has(n) || r.by[k] >= FOLD * r.hours))
  );
  const rest = rows.map((r, i) => {
    if (!st.other) return 0;
    const slices = names.reduce((s, _n, k) => s + (shown[k][i] ? r.by[k] : 0), 0);
    return Math.max(0, r.hours - slices - (tops[i]?.hours ?? 0));
  });
  const slices = names.map((n, k) => {
    const look = litLook(pinned, st.hovered, n);
    const col = colorOf(n);
    return {
      id: `m${k}`,
      itemStyle: { color: fill(col, look), ...edge(col, isPinLook(look)) },
      data: items(`m${k}`, rows.map((r, i) => (shown[k][i] ? r.by[k] : 0))),
    };
  });
  // Always drawn like a pinned artist, so lighting another doesn't dim them
  const topBlocks = names.map((n, k) => ({
    id: `t${k}`,
    itemStyle: { color: fill(colorOf(n), "pin"), ...edge(colorOf(n), true), ...radius },
    data: items(`t${k}`, rows.map((r, i) => (tops[i]?.name === n ? r.by[k] : 0))),
  }));
  // A top artist outside the chart has no color of their own: a lighter gray than the rest, without an outline
  const uncharted = rows.map((r, i) => (tops[i] && !names.includes(tops[i].name) ? tops[i].hours : 0));
  const top = { id: "top", itemStyle: { color: mix(t.surface, t.other, 0.6), ...edge(t.other, false), ...radius }, data: items("top", uncharted) };
  // The gray never dims either: it's the rest of the month, whoever is lit
  const gray = { id: "rest", itemStyle: { color: mix(t.surface, t.other, 0.35), ...edge(t.other, false) }, data: rest.map((v, i) => ({ name: String(rows[i].k), value: [v, rows[i].k] })) };
  return [gray, ...slices, ...topBlocks, top];
}

// Under a caption whose artist is in the chart, a line in their color across their bar's column, all one length and
// thickness, never dimmed (a top artist stays as strong whoever is lit). Neighbouring lines join into one strip,
// rounded only at its two ends. They're elements over the chart rather than shapes in it, so CSS tweens them: a
// strip that comes or goes (an artist selected, deselected or pinned in) grows from or shrinks to a point in its
// middle; lines joining or leaving a strip that stays grow from or shrink to their seam with it; the strips'
// lengths morph with the bars. still: place them without tweening (a resize).
const LINE_H = 2;
// Where the plot puts the bars, from the view (so a slide's frames place everything as its bars are): mid(k), the
// middle of key k's column, and unit, a column's width
function cols(el, st) {
  const { grid, view } = st, [w, h] = sizeOf(el);
  const unit = (w - grid.left - grid.right) / (view[1] - view[0]), x0 = grid.left - view[0] * unit;
  return { unit, mid: (k) => x0 + k * unit, left: grid.left, right: w - grid.right, w, h };
}
// The chart's size as ECharts has it (the element's would lay the page out again after each frame's writes)
const sizeOf = (el) => {
  const c = instances.get(el);
  return c && !c.isDisposed() ? [c.getWidth(), c.getHeight()] : [el.clientWidth, el.clientHeight];
};
// The overlays keep to the plot's width, as the bars do, so a column sliding past its edge is cut there too
const clipTo = (box, { left, right }, w) => (box.style.clipPath = `inset(-20px ${Math.max(0, w - right)}px 0 ${left}px)`);
function paintUnderlines(el, st, still = false) {
  let layer = el.querySelector(".month-lines");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "month-lines";
    // (placed here as well as in the stylesheet, so a cached stylesheet can't drop them in a heap)
    Object.assign(layer.style, { position: "absolute", inset: "0", pointerEvents: "none", zIndex: 2 });
    if (getComputedStyle(el).position === "static") el.style.position = "relative";
    el.appendChild(layer);
    new ResizeObserver(() => monthlyState.has(el) && paintUnderlines(el, monthlyState.get(el), true)).observe(el);
  }
  const { rows, names, off } = st, at = cols(el, st), { unit, mid } = at;
  const keys = rows.map((r) => r.k);
  const who = rows.map((r) => {
    const n = barView(st, r).top[0]?.name;
    return st.underline && names.includes(n) && !off.has(n) ? n : null;
  });
  // What was drawn last, by key ({ span, who, rects }), if it was of the same bar size
  const before = layer._drawn?.span === st.span ? layer._drawn : null;
  const was = keys.map((k) => before?.who.get(k) ?? null);
  const bottom = `${at.h - st.grid.top + 4}px`;
  layer.classList.toggle("still", still);
  clipTo(layer, at, at.w);
  // One line per bar, by its key, so it travels with its bar
  const divs = (layer._divs ??= new Map());
  for (const [k, d] of divs) if (!st.at.has(k)) (d.remove(), divs.delete(k));
  const lines = keys.map((k) => {
    let d = divs.get(k);
    if (!d) {
      d = layer.appendChild(document.createElement("div"));
      Object.assign(d.style, { position: "absolute", width: "0px", height: `${LINE_H}px`, bottom });
      divs.set(k, d);
    }
    return d;
  });
  // Each line's [left, right]: its bar's whole column, halfway into the gaps either side, so lines keep one length
  // whatever their neighbours do (a joined one reaches half a pixel further left, so the seam doesn't show)
  const rects = who.map((n, i) => (n == null ? null : [mid(keys[i]) - unit / 2 - (who[i - 1] != null ? 0.5 : 0), mid(keys[i]) + unit / 2]));
  const beforeRects = keys.map((k) => before?.rects.get(k));
  // Where a run of lines that come (or go) grows from (or shrinks to): its seam with the part of its strip that
  // stays, else the run's middle. inRun picks the run; at holds where each of its lines is (or was)
  const stays = (j) => who[j] != null && was[j] != null;
  const anchor = (i, inRun, at) => {
    let p = i, q = i;
    while (inRun(p - 1)) p--;
    while (inRun(q + 1)) q++;
    if (stays(p - 1)) return at[p][0];
    if (stays(q + 1)) return at[q][1];
    return (at[p][0] + at[q][1]) / 2;
  };
  const place = (d, l, r) => Object.assign(d.style, { left: `${l}px`, width: `${Math.max(0, r - l)}px` });
  // Lines that come jump to their anchor first, untweened
  const coming = [];
  who.forEach((n, i) => {
    if (n == null || was[i] != null || still) return;
    const x = anchor(i, (j) => who[j] != null && was[j] == null, rects);
    const d = lines[i];
    d.style.transition = "none";
    place(d, x, x);
    coming.push(d);
  });
  if (coming.length) void layer.offsetWidth;
  for (const d of coming) d.style.transition = "";
  who.forEach((n, i) => {
    const d = lines[i];
    if (n == null) {
      // Gone: shrinks to its anchor, keeping its color and ends
      if (was[i] != null && !still && beforeRects[i]) {
        const x = anchor(i, (j) => was[j] != null && who[j] == null && beforeRects[j], beforeRects);
        place(d, x, x);
      } else d.style.width = "0px";
      return;
    }
    const rl = who[i - 1] != null ? 0 : LINE_H / 2, rr = who[i + 1] != null ? 0 : LINE_H / 2;
    place(d, ...rects[i]);
    Object.assign(d.style, {
      bottom,
      height: `${LINE_H}px`,
      borderRadius: `${rl}px ${rr}px ${rr}px ${rl}px`,
      background: st.colorOf(n),
    });
  });
  layer._drawn = { span: st.span, who: new Map(keys.map((k, i) => [k, who[i]])), rects: new Map(keys.map((k, i) => [k, rects[i]])) };
  paintCaptionMarks(el, st, still);
}

// The captions (each column's top artist), and behind them a wash over the columns of the pinned artists and of the
// one a click would pin or unpin (the one the pointer picks, or one hovered elsewhere on the page), the same for
// both, so pinning keeps what hovering showed. It runs from above the caption down to the axis and rises from it
// (sinks back into it); neighbouring washes join into one, rounded only at its outer corners. A lit artist's name
// brightens. They're elements over the chart, so CSS tweens them.
// A caption takes up to CAP_LINES lines of the name shortened by cleanName; where that still leaves some of it out,
// hovering shows it whole (paintFullNames).
const CAP_LINES = 3, CAP_LINE_H = 13;
// A track or album name without what's usually tacked on: "(feat. …)", "[with …]", "(Radio Edit)", "- Remastered 2011"
const ADDED = [
  /\s*[([](?:feat\.?|ft\.?|with|prod\.?|from)\s[^)\]]*[)\]]/gi,
  /\s*[([][^)\]]*\b(?:remaster(?:ed)?|version|edit|mix|live|mono|stereo|deluxe|bonus)\b[^)\]]*[)\]]/gi,
  /\s+[-–—]\s+.*\b(?:remaster(?:ed)?|version|edit|mix|live|mono|stereo|deluxe|bonus|from)\b.*$/gi,
];
const cleanName = (s) => ADDED.reduce((a, re) => a.replace(re, ""), s).trim() || s;
// A name too wide for its column, in up to n lines, broken at a space (or between any two characters in a name
// without one: Chinese, Japanese), never inside a word. When it fits, it takes as few lines as it can, split as
// evenly as can be ("HOE (Heaven / on Earth)", not "HOE (Heaven on / Earth)"); when it can't, each line takes all
// the words it can and the last is cut off (the stylesheet's ellipsis, as is a word too long for a line).
// { lines, cut }: cut when some of it doesn't show.
let measure = null;
function fitLines(text, w, font, n) {
  measure ??= document.createElement("canvas").getContext("2d");
  measure.font = font;
  const widths = new Map();
  const width = (s) => widths.get(s) ?? widths.set(s, measure.measureText(s).width).get(s);
  if (width(text) <= w) return { lines: [text], cut: false };
  const parts = text.includes(" ") ? text.split(" ") : Array.from(text);
  const sep = text.includes(" ") ? " " : "";
  const join = (i, j) => parts.slice(i, j).join(sep);
  // The evenest split of parts from i on into m lines that each fit: [lines, the widest], or [null, Infinity]
  const even = (i, m) => {
    if (m === 1) return width(join(i, parts.length)) <= w ? [[join(i, parts.length)], width(join(i, parts.length))] : [null, Infinity];
    let best = [null, Infinity];
    for (let k = i + 1; k <= parts.length - m + 1 && width(join(i, k)) <= w; k++) {
      const [rest, wr] = even(k, m - 1);
      if (rest && Math.max(width(join(i, k)), wr) < best[1]) best = [[join(i, k), ...rest], Math.max(width(join(i, k)), wr)];
    }
    return best;
  };
  for (let m = 2; m <= n; m++) {
    const [lines] = even(0, m);
    if (lines) return { lines, cut: false };
  }
  const lines = [];
  let i = 0;
  while (lines.length < n - 1 && i < parts.length) {
    let k = i + 1;
    while (k < parts.length && width(join(i, k + 1)) <= w) k++;
    lines.push(join(i, k));
    i = k;
  }
  if (i < parts.length) lines.push(join(i, parts.length));
  return { lines, cut: true };
}

function paintCaptionMarks(el, st, still = false) {
  let layer = el.querySelector(".month-caps");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "month-caps";
    // (placed here as well as in the stylesheet, so a cached stylesheet can't drop them in a heap)
    Object.assign(layer.style, { position: "absolute", inset: "0", pointerEvents: "none", zIndex: 2 });
    for (let j = 0; j < 3; j++) Object.assign(layer.appendChild(document.createElement("div")).style, { position: "absolute", inset: "0" });
    el.appendChild(layer);
  }
  const [marks, caps, fulls] = layer.children;
  const { rows, off } = st, at = cols(el, st), { unit: slot, mid } = at;
  layer.classList.toggle("still", still);
  // (the whole names, over the captions, may reach past the plot)
  clipTo(marks, at, at.w);
  clipTo(caps, at, at.w);
  // The top of the plot (the line sits 4-6px above it), and the axis
  layer.style.setProperty("--gt", `${st.grid.top}px`);
  layer.style.setProperty("--axis", `${at.h - st.grid.bottom}px`);
  const focus = st.picked ?? st.hovered;
  const pinned = (n) => n != null && !!st.pins?.has(n) && !off.has(n);
  const tops = rows.map((r) => barView(st, r).top[0]?.name ?? null);
  const mark = tops.map((n) => (st.underline && n != null && (pinned(n) || n === focus) ? n : null));
  // Each column's wash, caption and whole name, by its key, so they travel with its bar
  const els = (layer._cols ??= new Map());
  for (const [k, e] of els) if (!st.at.has(k)) (e.mark.remove(), e.cap.remove(), e.full.remove(), els.delete(k));
  const col = rows.map((r) => {
    let e = els.get(r.k);
    if (!e) {
      const make = (box, name) => Object.assign(box.appendChild(document.createElement("div")), { className: name });
      e = { mark: make(marks, "mark"), cap: make(caps, "cap"), full: make(fulls, "cap-full"), fit: "" };
      els.set(r.k, e);
    }
    return e;
  });
  caps.hidden = fulls.hidden = !st.underline;
  if (rows.length && !layer._font) layer._font = getComputedStyle(col[0].cap).font;
  const font = layer._font ?? "";
  const mids = rows.map((r) => mid(r.k));
  // Which columns' captions leave some of the name out (cut off, or shortened by cleanName)
  const cut = rows.map(() => false);
  rows.forEach((_r, i) => {
    const { cap, mark: d } = col[i];
    const text = tops[i] ? cleanName(tops[i]) : "";
    // (fitted again only when its name or its column's width changed: a slide moves it each frame)
    const fitKey = `${text}|${Math.round(slot)}`;
    if (col[i].fit !== fitKey) {
      const fit = fitLines(text, slot - 6, font, CAP_LINES);
      col[i].fit = fitKey;
      col[i].cut = fit.cut || text !== (tops[i] ?? "");
      cap.replaceChildren(...fit.lines.map((line) => Object.assign(document.createElement("span"), { textContent: line })));
    }
    cut[i] = col[i].cut;
    cap.classList.toggle("lit", mark[i] != null);
    Object.assign(cap.style, { left: `${mids[i] - slot / 2 + 3}px`, width: `${Math.max(0, slot - 6)}px` });
    const n = mark[i];
    d.classList.toggle("on", n != null);
    if (n == null) return; // sinks away as it was, in its color
    d.classList.toggle("pin", pinned(n)); // a pin deepens the hover's lighter wash, and hovering it deepens it again
    d.classList.toggle("hot", pinned(n) && n === focus);
    d.classList.toggle("jl", mark[i - 1] != null);
    d.classList.toggle("jr", mark[i + 1] != null);
    Object.assign(d.style, { left: `${mids[i] - slot / 2}px`, width: `${slot}px` });
    d.style.setProperty("--c", st.colorOf(n));
  });
  // The whole name waits for the pointer to rest (a fade's length) on its artist, so sweeping across the chart doesn't
  // flash every long name on the way; it goes as soon as the pointer moves on
  // (full: the name shown; fullNext: the one waited for)
  if (focus !== st.full && focus !== st.fullNext) {
    st.full = null;
    clearTimeout(st.fullWait);
    st.fullNext = focus;
    if (focus != null)
      st.fullWait = setTimeout(() => {
        if (monthlyState.get(el) !== st) return;
        st.full = focus;
        paintCaptionMarks(el, st);
      }, dur(FADE_MS));
  }
  paintFullNames(el, col.map((e) => e.cap), col.map((e) => e.full), st.full, tops, cut, mids, slot, font);
}

// Where the hovered (or pointed-at) artist's caption leaves some of their name out, the whole name in its place, in
// the lit ink and as few lines as the others: at the narrowest width that holds it (from the column's own, kept
// inside the chart), centred on each run of their columns. It opens out sideways from their columns as it fades in
// (and closes back into them), while the captions it reaches over fade out of its way, so the only text that changes
// in place is the caption's own. Each run's name is the element of its first column, so moving between columns
// crossfades rather than sliding text.
function paintFullNames(el, caps, fulls, focus, tops, cut, mids, slot, font) {
  // (caps, fulls: each column's caption and whole name, in the rows' order)
  const runs = [];
  if (focus != null)
    tops.forEach((n, i) => {
      if (n !== focus || !cut[i]) return;
      if (runs.at(-1)?.[1] === i - 1) runs.at(-1)[1] = i;
      else runs.push([i, i]);
    });
  const [cw] = sizeOf(el), maxW = cw - 8;
  const spans = runs.map(([a, b]) => {
    let w = slot - 6, fit = fitLines(focus, w, font, CAP_LINES);
    while (fit.cut && w < maxW) fit = fitLines(focus, (w = Math.min(w + 8, maxW)), font, CAP_LINES);
    const left = Math.min(Math.max((mids[a] + mids[b]) / 2 - w / 2, 4), cw - 4 - w);
    const f = fulls[a];
    if (f.classList.contains("on")) return [left, left + w];
    // Arriving: laid out and clipped to its columns at once, then it opens out (.on)
    f.replaceChildren(...fit.lines.map((line) => Object.assign(document.createElement("span"), { textContent: line })));
    f.style.transition = "none";
    Object.assign(f.style, { left: `${left}px`, width: `${w}px` });
    f.style.setProperty("--cl", `${Math.max(0, mids[a] - slot / 2 + 3 - left)}px`);
    f.style.setProperty("--cr", `${Math.max(0, left + w - (mids[b] + slot / 2 - 3))}px`);
    void f.offsetWidth;
    f.style.transition = "";
    return [left, left + w];
  });
  // (nothing shown or showing: nothing to do, as on each frame of a slide)
  if (!runs.length && !el._fullsOn) return;
  el._fullsOn = runs.length > 0;
  const starts = new Set(runs.map(([a]) => a));
  fulls.forEach((f, i) => f.classList.toggle("on", starts.has(i)));
  caps.forEach((cap, i) => {
    const l = mids[i] - slot / 2 + 3, r = mids[i] + slot / 2 - 3;
    cap.classList.toggle("under", spans.some(([a, b]) => l < b && r > a));
  });
}

// Note what's on screen once `series` is set, and once any emptied bars have shrunk away, take their outlines off.
// It waits for the chart's animations to finish rather than a fixed MORPH_MS: the morph's first frame can come late
// (after the work of a render), and a setOption while bars still move restarts their easing, a visible stutter.
function settleMonthly(el, st, series) {
  const was = st.last;
  // (each series' values by key)
  st.last = new Map(series.filter((s) => s.id !== "rest").map((s) => [s.id, new Map(s.data.map(({ value: [v, k] }) => [k, v]))]));
  const c = instances.get(el);
  if (st.settle) c?.off("finished", st.settle);
  st.settle = null;
  const emptied = [...st.last].some(([id, vs]) => [...vs].some(([k, v]) => v === 0 && was?.get(id)?.get(k) > 0));
  if (!emptied || !c) return;
  const settle = () => {
    c.off("finished", settle);
    if (monthlyState.get(el) !== st || st.settle !== settle) return;
    st.settle = null;
    const next = monthlySeries(st);
    c.setOption({ series: next }, undefined, true);
    settleMonthly(el, st, next);
  };
  st.settle = settle;
  c.on("finished", settle);
}

// Light one artist (and dim the rest) from a hover elsewhere on the page; null clears
export function focusMonthly(el, name) {
  const st = monthlyState.get(el);
  const c = instances.get(el);
  if (!st || !c) return;
  const next = name != null && st.names.includes(name) && !st.off.has(name) ? name : null;
  if (next === st.hovered) return;
  st.hovered = next;
  paintUnderlines(el, st);
  // Mid-morph, the slices' look waits for the morph to end: a setOption now would restart the bars' easing
  const wait = st.busyUntil - performance.now();
  if (wait > 0) {
    clearTimeout(st.hoverWait);
    st.hoverWait = setTimeout(() => {
      if (monthlyState.get(el) === st) restyleMonthly(el, st, c);
    }, wait);
    return;
  }
  restyleMonthly(el, st, c);
}

function restyleMonthly(el, st, c) {
  const series = monthlySeries(st);
  setOptionFaded(c, { series }, undefined, dur(FADE_MS)); // faded, as hover in the other charts is
  settleMonthly(el, st, series);
}

// The gallery's flight (arrivals.js): the chart in its thumbnail's form, or its own. The thumbnail's form is each bar
// its top item over one gray, in the thumbnail's colors and bar gap, as tall as the thumbnail draws it: the values are
// scaled rather than the axis, so the axes, captions and lines are the same in both and only fade (gallery.js).
// look: { max (the thumbnail's y-axis top), stretch (how much taller its bars stand, for its plot's shape), gap (its
// barCategoryGap), rest (its gray), tops[i] (each bar's top color), slices (m{k} -> color: the lit artists' slices
// it draws out of the gray, thumbs.js) }. Bars may stand above the plot meanwhile.
// The drawn bars move themselves (morphShapes): each rect's place, size, corners, edge and fill, stacked as ECharts
// stacks the series. Morphs from what's on screen to the thumbnail's form (toThumb) or its own over ms, or draws it
// at once (ms 0). Returns false when the thumbnail's bars aren't the chart's (another bar size), and the flight
// crossfades instead.
export function morphMonthly(el, look, toThumb, ms) {
  const st = monthlyState.get(el);
  const c = instances.get(el);
  const y = c?.getModel()?.getComponent("yAxis")?.axis?.scale;
  if (!st || !y || !look || look.tops.length !== st.rows.length || !(look.max > 0)) return false;
  c.dispatchAction({ type: "hideTip" });
  st.busyUntil = performance.now() + ms; // (a hover's restyle waits for the morph, see focusMonthly)
  return morphShapes(c, st, toThumb, ms, () => {
    const [lo, max] = y.getExtent();
    const k = (max / look.max) * (look.stretch || 1);
    const r = c.getModel().getComponent("grid").coordinateSystem.getRect(), px = r.height / (max - lo);
    const at = (v) => r.y + r.height - (v - lo) * px;
    // (the thumbnail's bars, as wide as its gap leaves them in the card's columns)
    const w = (r.width / (st.view[1] - st.view[0])) * (1 - parseFloat(look.gap) / 100);
    const views = st.rows.map((row) => barView(st, row));
    // Each series' share of the thumbnail's bars: the gray under the lit artists' slices and the top item, each
    // slice and the top item in its own series
    const slice = (k, i) => (look.slices?.has(`m${k}`) && views[i].top[0]?.name !== st.names[k] ? st.rows[i].by[k] : 0);
    const sliced = st.rows.map((_, i) => st.names.reduce((s, _n, k) => s + slice(k, i), 0));
    const share = (id, i) => {
      const { hours, top: [first] } = views[i];
      if (id === "rest") return hours - (first?.hours ?? 0) - sliced[i];
      if (id === "top") return first && !st.names.includes(first.name) ? first.hours : 0;
      if (id[0] === "m") return slice(+id.slice(1), i);
      return id[0] === "t" && first?.name === st.names[+id.slice(1)] ? first.hours : 0;
    };
    const below = st.rows.map(() => lo); // (each column's stack so far, bottom to top as ECharts stacks the series)
    const parts = [];
    for (const m of c.getModel().getSeries()) {
      const data = m.getData();
      for (let i = 0; i < data.count(); i++) {
        const v = share(m.id, i) * k, bar = data.getItemGraphicEl(i), L = data.getItemLayout(i);
        if (bar && L) {
          const { shape, style } = bar, flat = Array.isArray(shape.r) ? shape.r.map(() => 0) : 0;
          parts.push(
            part(bar, shape, "x", L.x + L.width / 2 - w / 2), part(bar, shape, "width", w),
            part(bar, shape, "y", at(below[i])), part(bar, shape, "height", at(below[i] + v) - at(below[i])), part(bar, shape, "r", flat),
            part(bar, style, "lineWidth", 0), part(bar, style, "fill", m.id === "rest" ? look.rest : look.slices?.get(m.id) ?? look.tops[i])
          );
        }
        below[i] += v;
      }
    }
    return parts;
  });
}
