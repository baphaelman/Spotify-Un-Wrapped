// The landing page's Time Machine: the author's sample history (months.js, made by dev/make_months.py) as the period
// bar's timeline in small, my top 10 artists' shares of what the ten played stacked in their colors, dragged or keyed
// through a month at a time to see that month's hours and top artist. A month-wide window glides to the month
// picked (CSS, on the chase tier: each move cut short by the next), that month's top artist's band lights if they
// have one, the hours count to the new month's and the artist's name crossfades. "Explore this month" opens the sample on that month, on "Inside your top…".
// The sample starts downloading as soon as the visitor touches the strip, so it opens without a wait. Behind it all,
// strings.js's strings, plucked by the pointer.
import { MONTHS, WAVES } from "./months.js";
import { startStrings } from "./strings.js";
import { CHASE_MS, EASE_OUT, dur, tweenNumber } from "./motion.js";
import { prefetchSample } from "./sample.js";

const $ = (id) => document.getElementById(id);
const N = MONTHS.length;
const SVG = "http://www.w3.org/2000/svg";
const DAY = 864e5;
const T0 = Date.parse(WAVES.start + "T00:00:00Z");
const D = WAVES.days;
// Each month's first day, and the day after the last (days from WAVES.start)
const EDGES = [...MONTHS.map(([m]) => (Date.parse(m + "-01T00:00:00Z") - T0) / DAY), D];
const monthAt = (day) => {
  let i = 0;
  while (i < N - 1 && EDGES[i + 1] <= day) i++;
  return i;
};
// An artist's color: their rank among the graph's artists
const slotOf = (name) => WAVES.artists.indexOf(name);
const START = Math.max(0, MONTHS.findIndex((r) => r[0] === "2021-09"));
const label = (m, month = "long") => new Date(m + "-15T12:00:00Z").toLocaleDateString("en-US", { month, year: "numeric", timeZone: "UTC" });
const hours = (h) => Math.round(h).toLocaleString();

let at = -1;
let shownName = null;


// The artist's name (with their swatch, if the graph has them): the new one fades in over the old, which fades out
// from wherever it had got to
function setArtist(name) {
  if (name === shownName) return;
  shownName = name;
  const box = $("tm-artist"), ms = dur(CHASE_MS);
  for (const old of [...box.children]) {
    if (old._leaving) continue;
    old._leaving = true;
    const from = +getComputedStyle(old).opacity;
    old.getAnimations().forEach((a) => a.cancel());
    if (!ms) { old.remove(); continue; }
    old.style.opacity = 0;
    old.animate([{ opacity: from }, { opacity: 0 }], { duration: ms, easing: EASE_OUT.css }).finished.then(() => old.remove(), () => {});
  }
  // (a fast drag leaves a few fading at once: the faintest go)
  while (box.children.length > 3) box.firstElementChild.remove();
  const el = document.createElement("span");
  const slot = slotOf(name);
  if (slot >= 0) {
    const sw = document.createElement("i");
    sw.className = "tm-swatch";
    sw.style.background = `var(--series-${slot + 1})`;
    el.append(sw);
  }
  el.append(name);
  box.append(el);
  if (ms) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: EASE_OUT.css });
}

function pick(i) {
  i = Math.max(0, Math.min(N - 1, i));
  if (i === at) return;
  const first = at < 0;
  at = i;
  const [m, h, artist, ah] = MONTHS[i];
  $("tm-when").textContent = label(m);
  const strip = $("tm-strip");
  strip.setAttribute("aria-valuenow", i);
  strip.setAttribute("aria-valuetext", `${label(m)}: ${hours(h)} hours, most played ${artist}`);
  const lo = (100 * EDGES[i]) / D, hi = (100 * EDGES[i + 1]) / D;
  strip.querySelector(".tm-win").style.left = `${lo}%`;
  strip.querySelector(".tm-win").style.width = `${hi - lo}%`;
  strip.querySelector(".tm-dim.a").style.width = `${lo}%`;
  strip.querySelector(".tm-dim.b").style.width = `${100 - hi}%`;
  const svg = strip.querySelector(".tm-waves"), slot = slotOf(artist);
  svg.classList.toggle("has-lit", slot >= 0);
  svg.querySelectorAll("g").forEach((g, k) => g.classList.toggle("lit", k === slot));
  const ms = first ? 0 : CHASE_MS;
  tweenNumber($("tm-hours"), h, { ms, format: hours });
  tweenNumber($("tm-artist-hours"), ah, { ms, format: hours });
  setArtist(artist);
}

// The graph, drawn once in days across and shares up (stretched to fit, the lines kept thin), as the period bar's
// timeline: each band from the one under it to its own top, filled with a tint and edged in its color, my top artist
// at the bottom; a tick at each new year. Where the ten played little, a share leans toward that artist's share over
// the months around (PRIOR_POINTS), so a few minutes' listening doesn't swing the whole stack
const PRIOR_POINTS = 15; // graph points either side (WAVES.step days each)
const PRIOR_WEIGHT = 40; // tenths of an hour a week: how much listening it takes to outweigh the months around
function drawWaves(svg) {
  const H = 100;
  const series = WAVES.hours;
  const xs = series[0].map((_, j) => Math.min(j * WAVES.step, D - 1) + 0.5);
  const totals = xs.map((_, j) => series.reduce((t, vals) => t + vals[j], 0));
  const around = (vals, j) => {
    let s = 0;
    for (let i = Math.max(0, j - PRIOR_POINTS); i <= Math.min(xs.length - 1, j + PRIOR_POINTS); i++) s += vals[i];
    return s;
  };
  const shares = xs.map((_, j) => {
    const wide = series.map((vals) => around(vals, j));
    const wideTotal = wide.reduce((t, v) => t + v, 0) || 1;
    return series.map((vals, k) => (vals[j] + (PRIOR_WEIGHT * wide[k]) / wideTotal) / (totals[j] + PRIOR_WEIGHT));
  });
  const tops = [];
  let acc = new Array(xs.length).fill(0);
  series.forEach((_, k) => {
    acc = acc.map((a, j) => a + shares[j][k]);
    tops.push(acc);
  });
  const y = (v) => (H - H * v).toFixed(2);
  // (flat out to both ends)
  const line = (vals) => `0,${y(vals[0])}L${xs.map((x, j) => `${x.toFixed(1)},${y(vals[j])}`).join("L")}L${D},${y(vals[vals.length - 1])}`;
  svg.setAttribute("viewBox", `0 0 ${D} ${H}`);
  const el = (tag, attrs, parent = svg) => {
    const e = document.createElementNS(SVG, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    parent.append(e);
    return e;
  };
  const floor = new Array(xs.length).fill(0);
  tops.forEach((top, k) => {
    const under = k ? tops[k - 1] : floor;
    const g = el("g", { style: `--c:var(--series-${k + 1})` });
    const back = line(under).split("L").reverse().join("L");
    el("path", { class: "tm-band", d: `M${line(top)}L${back}Z` }, g);
    el("path", { class: "tm-edge", d: `M${line(top)}` }, g);
  });
  for (const [i, [m]] of MONTHS.entries()) if (m.endsWith("-01")) el("line", { class: "tm-tick", x1: EDGES[i], x2: EDGES[i], y1: 0, y2: H });
}

export function setupLanding({ explore }) {
  const strip = $("tm-strip");
  drawWaves(strip.querySelector(".tm-waves"));
  strip.setAttribute("aria-valuemin", 0);
  strip.setAttribute("aria-valuemax", N - 1);
  $("tm-span").textContent = `${label(MONTHS[0][0], "short")} — ${label(MONTHS[N - 1][0], "short")}`;
  // A year's label at its January
  $("time-machine").querySelector(".tm-years").replaceChildren(...MONTHS.flatMap(([m], i) => {
    if (!m.endsWith("-01")) return [];
    const s = document.createElement("span");
    s.style.left = `${(100 * EDGES[i]) / D}%`;
    s.textContent = m.slice(0, 4);
    return [s];
  }));
  pick(START);
  startStrings($("landing"));

  // The page's own pointer: a press picks the month under it, and a sideways drag carries on picking
  const at_ = (e) => {
    const r = strip.getBoundingClientRect();
    return monthAt(((e.clientX - r.left) / r.width) * D);
  };
  strip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    prefetchSample();
    strip.setPointerCapture(e.pointerId);
    pick(at_(e));
  });
  strip.addEventListener("pointermove", (e) => { if (strip.hasPointerCapture(e.pointerId)) pick(at_(e)); });
  strip.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -12, PageUp: 12 }[e.key];
    const to = e.key === "Home" ? 0 : e.key === "End" ? N - 1 : step != null ? at + step : null;
    if (to == null) return;
    e.preventDefault();
    prefetchSample();
    pick(to);
  });
  // (about to open it: start the download)
  for (const b of [$("tm-explore"), $("sample-open")]) b.addEventListener("pointerenter", prefetchSample);

  $("tm-explore").addEventListener("click", () => {
    const m = MONTHS[at][0], [y, mo] = m.split("-").map(Number);
    explore(`${m}-01`, `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, "0")}`);
  });
}
