// When you listened (renderClock): shares of each hour of the day, stacked as in the rolling chart's Share mode.

import { FADE_MS, ENTER_MS, setOptionFaded, dur, litLook, isPinLook } from "../motion.js";
import { shownName, state, follow } from "../state.js";
import { tune } from "../tune.js";
import { tokens, mix } from "../colors.js";
import { baseAxis, chart, instances, row, tooltipBase, morphShapes, part } from "./core.js";

// When you listened: one share stack graph across the hours of the day (every weekday together), drawn like the
// rolling chart's Share mode (bands bottom up in rank order, a pale tint of each artist's color under an outline). With
// includeOther, the rest of the time is a gray "Everyone else" band on top; without, the shares are among the artists
// shown. grid is clockBy's, by weekday and hour; the hours are summed over the week and smoothed around the day's clock
// (late night runs into the early morning) so a band doesn't jump between neighbouring hours. Pins and hover work as
// in renderMonthly (focusClock lights an artist from elsewhere): names/slots are the artists and their palette slots,
// off the deselected ones (already left out of grid's plays, so shares are of what's shown). sigma is the smoothing,
// in hours, and curve the line's rounding (ECharts' smooth).
const clockState = new WeakMap();
const hourLabel = (h) => (h % 24 === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);

// Gaussian blur of a ring (the day's 24 hours)
function blurRing(v, sigma) {
  if (!(sigma > 0)) return v;
  const n = v.length, r = Math.ceil(sigma * 3);
  const w = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  return v.map((_, i) => w.reduce((s, wj, j) => s + wj * v[(((i + j - r) % n) + n) % n], 0));
}

// The bands' shares through the day, as When you listened draws them: grid is clockBy's for n artists; returns, for
// each artist and then everyone else (nothing without includeOther), its share at each hour 0..24 (on the hour,
// halfway between two hours' smoothed values) and the bottom of its band in the stack. The gallery's thumbnail
// draws these too.
export function clockShares(grid, n, includeOther, sigma) {
  const cell = (e, k) => (k < n ? e.by[k] : includeOther ? Math.max(0, e.hours - e.by.reduce((x, y) => x + y, 0)) : 0);
  const K = n + 1;
  // Hours on the day's ring (24 hours from midnight, every weekday summed) for each series, then smoothed
  const ring = Array.from({ length: K }, (_, k) => Array.from({ length: 24 }, (_, h) => grid.reduce((s, row) => s + cell(row[h], k), 0)));
  const smooth = ring.map((v) => blurRing(v, sigma));
  // Each hour's value sits at the middle of the hour; points go on the hour (0..24), halfway between two
  const hours = smooth.map((v) => Array.from({ length: 25 }, (_, h) => (v[(h + 23) % 24] + v[h % 24]) / 2));
  const total = Array.from({ length: 25 }, (_, h) => hours.reduce((s, v) => s + v[h], 0));
  // Each band's share, and its bottom and top in the stack (for hover)
  const share = hours.map((v) => total.map((tot, h) => (tot > 1e-9 ? v[h] / tot : 0)));
  const bottom = share.map(() => new Array(25).fill(0));
  for (let h = 0; h < 25; h++) {
    let acc = 0;
    for (let k = 0; k < K; k++) {
      bottom[k][h] = acc;
      acc += share[k][h];
    }
  }
  return { share, bottom };
}
// The card's smoothing, as the rolling chart's (paintClock): its curve rounding, and its blur as a share of its
// window, taken as a share of tune.clockReach hours (4, so High blurs about an hour), but never less than a light
// smoothing (tune.clockMinBlur and tune.clockCurve)
export function clockSmoothing() {
  const { sigma = 0, curve = 0 } = state.shownSmooth ?? {};
  return { sigma: Math.max(tune.clockMinBlur, sigma >= 0.5 ? (sigma / state.shownWindow) * tune.clockReach : 0), curve: Math.max(tune.clockCurve, curve) };
}

export function renderClock(el, grid, names = [], slots = [], pins = null, hover = () => {}, off = new Set(), includeOther = true, sigma = 0.5, curve = 0.3) {
  const t = tokens();
  const all = [...names, "Everyone else"];
  const colors = [...names.map((n, k) => t.series[slots[k]]), t.other];
  const otherIdx = names.length;
  const c = chart(el);
  const prev = clockState.get(el);
  const fresh = !prev || prev.names.join("\u0000") !== names.join("\u0000");

  const { share, bottom } = clockShares(grid, names.length, includeOther, sigma);

  const st = { names, all, colors, t, off, pinned: new Set(names.filter((n) => pins?.has(n) && !off.has(n))), hovered: prev?.hovered ?? null };
  st.data = all.map((_, k) => share[k].map((s, h) => [h, bottom[k][h] + s]));
  st.curve = curve;
  st.zrMove = prev?.zrMove;
  st.zrOut = prev?.zrOut;
  st.zrClick = prev?.zrClick;
  clockState.set(el, st);

  const tip = (params) => {
    if (!params.length) return "";
    const h = Math.round(params[0].axisValue);
    const rows = all
      .map((n, k) => ({ k, s: share[k][h] }))
      .filter((r) => r.s >= 0.005 && !off.has(all[r.k]))
      .sort((a, b) => b.k - a.k)
      .map((r) => row(colors[r.k], (r.s * 100).toFixed(0) + "%", shownName(all[r.k]), all[r.k] === st.hovered));
    return `<div style="color:${t.muted};margin-bottom:4px">Around ${hourLabel(h)}</div>${rows.join("")}`;
  };

  const tier = follow(); // (a drag of the period chases; anything else morphs)
  setOptionFaded(
    c,
    {
      animation: true,
      animationDuration: ENTER_MS,
      animationDurationUpdate: dur(tier.ms),
      animationEasingUpdate: tier.ease.echarts,
      grid: { left: 16, right: 16, top: 8, bottom: 28 },
      tooltip: {
        ...tooltipBase(t),
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: t.muted, width: 1 }, triggerEmphasis: false },
        formatter: tip,
      },
      axisPointer: { triggerEmphasis: false },
      xAxis: {
        type: "value",
        min: 0,
        max: 24,
        interval: 3,
        ...baseAxis(t),
        axisLine: { show: false },
        splitLine: { show: false },
        axisLabel: { color: t.muted, formatter: (v) => hourLabel(v) },
        axisPointer: { triggerEmphasis: false },
      },
      yAxis: { type: "value", min: 0, max: 1, ...baseAxis(t), axisLine: { show: false }, splitLine: { show: false }, axisLabel: { show: false } },
      series: all.map((n, k) => ({
        id: `c${k}`,
        name: n,
        type: "line",
        silent: true,
        symbol: "none",
        smooth: curve,
        // Stacked by hand, as in the rolling chart: each band is its top edge filled down to the axis, and the
        // bands below paint over it
        z: 2 + all.length - k,
        ...clockLook(st, k),
        data: st.data[k],
      })),
    },
    // Outlines and fills fade with the morph (deselecting an artist), rather than snapping before it
    { notMerge: fresh },
    fresh ? 0 : dur(tier.ms),
    tier.ease.echarts
  );

  // Hover from the data, as in the rolling chart: the band under the pointer
  const zr = c.getZr();
  if (st.zrMove) {
    zr.off("mousemove", st.zrMove);
    zr.off("globalout", st.zrOut);
    zr.off("click", st.zrClick);
  }
  const pick = (px) => {
    if (!c.containPixel({ gridIndex: 0 }, px)) return undefined;
    const [x, y] = c.convertFromPixel({ gridIndex: 0 }, px);
    const h = Math.max(0, Math.min(24, Math.round(x)));
    for (let k = 0; k < all.length; k++) {
      if (off.has(all[k])) continue;
      if (y >= bottom[k][h] && y <= bottom[k][h] + share[k][h] && share[k][h] > 0) return all[k];
    }
    return null;
  };
  let fromPlot = false;
  st.zrMove = (e) => {
    const name = pick([e.offsetX, e.offsetY]);
    if (name === undefined) {
      if (fromPlot) hover(null);
      fromPlot = false;
      zr.setCursorStyle("default");
      return;
    }
    fromPlot = true;
    const artist = names.includes(name) ? name : null; // "Everyone else" isn't an artist to light or pin
    zr.setCursorStyle(pins && artist ? "pointer" : "default");
    if (artist !== st.hovered) {
      hover(artist);
      c.dispatchAction({ type: "showTip", x: e.offsetX, y: e.offsetY });
    }
  };
  st.zrOut = () => {
    if (fromPlot) hover(null);
    fromPlot = false;
    zr.setCursorStyle("default");
  };
  st.zrClick = (e) => {
    const name = pick([e.offsetX, e.offsetY]);
    if (name && names.includes(name)) pins?.toggle(name);
  };
  zr.on("mousemove", st.zrMove);
  zr.on("globalout", st.zrOut);
  zr.on("click", st.zrClick);
}

// The style of artist k's bands by the hover/pin rule (litLook), as in the rolling chart's Share mode: shaded by
// its look, outlined more strongly only while pinned, and the others' outlines fading into the surface (less for
// a hover than while one is pinned)
function clockLook(st, k) {
  const { t, names, colors } = st;
  const col = colors[k];
  // A deselected artist has no share, so no outline either (a flat line would still draw)
  if (k < names.length && st.off.has(names[k])) return { lineStyle: { width: 0, opacity: 0 }, areaStyle: { color: mix(t.surface, col, t.shade.rest), opacity: 1 } };
  // (the gray series, names[names.length], is never lit, only dimmed)
  const look = litLook(st.pinned, st.hovered, names[k]);
  return {
    lineStyle: { color: mix(t.surface, col, t.fade[look]), width: isPinLook(look) ? 2 : 1, opacity: 1 },
    areaStyle: { color: mix(t.surface, col, t.shade[look]), opacity: 1 },
  };
}

// Light one artist (and dim the rest) from a hover elsewhere on the page; null clears
export function focusClock(el, name) {
  const st = clockState.get(el);
  const c = instances.get(el);
  if (!st || !c) return;
  const next = name != null && st.names.includes(name) && !st.off.has(name) ? name : null;
  if (next === st.hovered) return;
  st.hovered = next;
  // Faded, as hover in the rolling chart is
  setOptionFaded(c, { series: st.all.map((n, k) => ({ id: `c${k}`, ...clockLook(st, k) })) }, undefined, dur(FADE_MS));
}

// The gallery's arrival (arrivals.js): the card's bands as its thumbnail draws them (toThumb), or as its own. look:
// { x, y: [at, k], where a point a fraction f across (or up) the thumbnail's plot is at at + k·f of the card's, s: the
// card's pixels per thumbnail pixel, n: the thumbnail's bands, edges: their top edges as the thumbnail has them, 0..1 }.
// The thumbnail draws the card's own shares (clockShares), so its form is the card's squashed to the thumbnail's
// height, its outlines as thin as the thumbnail's. The drawn bands move themselves (morphShapes): each line's and
// fill's points (the fill's foot on the axis), and the lines' widths. False when they aren't the same bands.
export function morphClock(el, look, toThumb, ms) {
  const st = clockState.get(el), c = instances.get(el);
  if (!st?.data || !c || !look || look.n !== st.all.length) return false;
  c.dispatchAction({ type: "hideTip" });
  return morphShapes(c, st, toThumb, ms, () => {
    const r = c.getModel().getComponent("grid").coordinateSystem.getRect(), floor = r.y + r.height;
    const at = (edge) => {
      const out = new Float32Array(edge.length * 2);
      edge.forEach(([h, y], i) => [out[2 * i], out[2 * i + 1]] = [r.x + r.width * (look.x[0] + look.x[1] * (h / 24)), floor - r.height * (look.y[0] + look.y[1] * y)]);
      return out;
    };
    const parts = [];
    for (const [k, m] of c.getModel().getSeries().entries()) {
      const v = c.getViewOfSeriesModel(m), edge = look.edges[k];
      const line = v?._polyline, fill = v?._polygon;
      if (!edge || line?.shape.points.length !== edge.length * 2) return null;
      const top = at(edge), foot = at(edge.map(([h]) => [h, 0]));
      parts.push(part(line, line.shape, "points", top), part(line, line.style, "lineWidth", line.style.lineWidth && look.s));
      if (fill) parts.push(part(fill, fill.shape, "points", top), part(fill, fill.shape, "stackedOnPoints", foot));
    }
    return parts;
  });
}

// Ends the line series' running morphs at once, each at its end
export function stopLines(c) {
  for (const m of c.getModel().getSeries()) {
    const v = c.getViewOfSeriesModel(m);
    v?._polyline?.stopAnimation(null, true);
    v?._polygon?.stopAnimation(null, true);
  }
}
