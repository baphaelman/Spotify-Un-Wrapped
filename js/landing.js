// The landing page's Time Machine: the author's sample history (months.js, made by dev/make_months.py) as the period
// bar's timeline in small, eight chosen top artists' shares of their hours together stacked in their colors, dragged or keyed
// through a month, season or year at a time (the presets above it) to see that stretch's hours and top artist. A window
// glides to the stretch picked (CSS, on the chase tier: each move cut short by the next; a new length grows or shrinks
// it on the morph tier), the top artist's band is shaded if they have one, the hours count to the new stretch's and the
// artist's name crossfades. "Explore this …" opens the sample on that stretch, on "Inside your top…".
// The sample starts downloading as soon as the visitor touches the strip, so it opens without a wait. Behind it all,
// strings.js's strings, plucked by the pointer.
import { PERIODS, WAVES, PICTURE_IDS } from "./months.js";
import { coverFor, knownCover } from "./covers.js";
import { startStrings } from "./strings.js";
import { CHASE_MS, MORPH_MS, EASE_OUT, dur, easeInOut, tweenNumber } from "./motion.js";
import { prefetchSample } from "./sample.js";

const $ = (id) => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";
const DAY = 864e5;
const T0 = Date.parse(WAVES.start + "T00:00:00Z");
const D = WAVES.days;
const dayOf = (iso) => (Date.parse(iso + "T00:00:00Z") - T0) / DAY;
// An artist's color: their rank among the graph's artists
const slotOf = (name) => WAVES.artists.indexOf(name);
const hours = (h) => Math.round(h).toLocaleString();
const utc = (iso, opts) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
const SEASON = { 12: "winter", 3: "spring", 6: "summer", 9: "fall" };
// A stretch's name, from its first day: "September 2021", "fall 2021", "winter 2021–22", "2021"
const NAME = {
  month: (from) => utc(from, { month: "long", year: "numeric" }),
  season: (from) => {
    const y = +from.slice(0, 4), m = +from.slice(5, 7);
    return `${SEASON[m]} ${m === 12 ? `${y}–${String(y + 1).slice(2)}` : y}`;
  },
  year: (from) => from.slice(0, 4),
};
const BY = { month: "month by month", season: "season by season", year: "year by year" };
const STEPS = { month: 12, season: 4, year: 1 }; // Page Up / Page Down: a year

let kind = "month";
let rows = PERIODS.month;
let at = -1;
let shownName = null;
// The middle of the last stretch picked by hand: a new length picks the stretch of it there, so going from a month to
// its year and back comes back to that month
let anchor = 0;
// Where each stretch starts and ends on the graph (days from WAVES.start, the day after the last), kept inside it
const span = (row) => [Math.max(0, dayOf(row[0])), Math.min(D, dayOf(row[1]) + 1)];
const rowAt = (day) => {
  const i = rows.findIndex((r) => span(r)[1] > day);
  return i < 0 ? rows.length - 1 : i;
};

// The artist: their picture and name, each new one fading in over the old, which fades out from wherever it had got
// to. The picture is the one the sample's page shows (covers.js, by the same key), at once if this device knows it,
// otherwise asked for only once the window has held still on the artist for COVER_WAIT_MS (a drag passes dozens, and
// each lookup can cost Spotify calls: docs/pictures.md). It's shown larger here than anywhere on the page, so it's
// taken in the next size up from Spotify's image server (the same image, no lookup). Until it comes, the circle holds
// their initial. An artist in the graph has a ring in their color.
const COVER_WAIT_MS = 250; // (as the mix card's key)
// Spotify's picture sizes, by the code in the URL: an artist's 160 px photo to its 320, an album's 64 px cover to its 300
const LARGER = [["ab6761610000f178", "ab67616100005174"], ["ab67616d00004851", "ab67616d00001e02"]];
let coverTimer = 0;
function picture(name) {
  const pic = document.createElement("span");
  pic.className = "tm-pic";
  const slot = slotOf(name);
  if (slot >= 0) pic.style.setProperty("--c", `var(--series-${slot + 1})`);
  pic.textContent = [...name][0] ?? "";
  const ids = PICTURE_IDS[name];
  if (!ids?.length) return pic;
  const item = { kind: "artist", name, ids };
  const put = (url) => {
    if (!url) return;
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.addEventListener("load", () => img.classList.add("shown"));
    // (the larger size missing: the one the page knows)
    img.addEventListener("error", () => img.src !== url && (img.src = url), { once: true });
    img.src = LARGER.reduce((u, [small, big]) => u.replace(`/image/${small}`, `/image/${big}`), url);
    pic.append(img);
  };
  const known = knownCover(item);
  clearTimeout(coverTimer);
  if (known !== undefined) put(known);
  else coverTimer = setTimeout(() => shownName === name && coverFor(item, { soon: true }).then(put), COVER_WAIT_MS);
  return pic;
}

// Puts el in box over what's there, which fades out from wherever it had got to
function crossfade(box, el, ms) {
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
  box.append(el);
  if (ms) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: EASE_OUT.css });
}

function setArtist(name, ms) {
  if (name === shownName) return;
  shownName = name;
  ms = dur(ms);
  const nm = document.createElement("span");
  nm.className = "tm-name";
  nm.textContent = name;
  crossfade($("tm-artist"), nm, ms);
  crossfade($("tm-face"), picture(name), ms);
}

// Picks stretch i of the current length; ms: how long its numbers and name take to change
function pick(i, ms = CHASE_MS, byHand = true) {
  i = Math.max(0, Math.min(rows.length - 1, i));
  if (i === at) return;
  const first = at === -1;
  at = i;
  if (byHand) anchor = span(rows[i]).reduce((a, b) => a + b) / 2;
  const [from, , h, artist, ah] = rows[i];
  const name = NAME[kind](from);
  $("tm-when").textContent = name;
  $("landing").classList.add("ready"); // (shows what css/style.css hid until the date was in)
  const strip = $("tm-strip");
  strip.setAttribute("aria-valuemax", rows.length - 1);
  strip.setAttribute("aria-valuenow", i);
  strip.setAttribute("aria-valuetext", `${name}: ${hours(h)} hours, most played ${artist}`);
  const [lo, hi] = span(rows[i]).map((d) => (100 * d) / D);
  strip.querySelector(".tm-win").style.left = `${lo}%`;
  strip.querySelector(".tm-win").style.width = `${hi - lo}%`;
  strip.querySelector(".tm-dim.a").style.width = `${lo}%`;
  strip.querySelector(".tm-dim.b").style.width = `${100 - hi}%`;
  const slot = slotOf(artist);
  strip.querySelectorAll(".tm-waves g").forEach((g, k) => g.classList.toggle("lit", k === slot));
  $("time-machine").querySelectorAll(".tm-key .legend-item:not(.legend-all)").forEach((c, k) => c.classList.toggle("lit", k === slot));
  if (first) ms = 0;
  tweenNumber($("tm-hours"), h, { ms, format: hours });
  tweenNumber($("tm-artist-hours"), ah, { ms, format: hours });
  setArtist(artist, ms);
}

// A new length: the stretch of it around the anchor, the window growing or shrinking to it
let resizeTimer = 0;
function setKind(next) {
  if (next === kind) return;
  kind = next;
  rows = PERIODS[kind];
  for (const b of $("tm-kinds").children) b.setAttribute("aria-pressed", b.dataset.kind === kind);
  for (const el of $("time-machine").querySelectorAll(".tm-kind")) el.textContent = kind;
  $("time-machine").querySelector(".tm-by").textContent = BY[kind];
  const strip = $("tm-strip");
  strip.classList.add("resizing");
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => strip.classList.remove("resizing"), dur(MORPH_MS));
  at = -2; // (so the same index still counts as a new pick)
  pick(rowAt(anchor), MORPH_MS, false);
}

// The graph, in days across and shares up (stretched to fit, the lines kept thin), as the period bar's timeline: each
// shown artist's band from the one under it to its own top, filled with a tint and edged in its color, the top artist
// at the bottom; a tick at each new year. Where the shown artists played little, a share leans toward that artist's
// share over the months around (PRIOR_POINTS), so a few minutes' listening doesn't swing the whole stack. A hidden
// artist's band closes to nothing and the others widen to fill the stack, on the morph tier, from wherever they are.
const PRIOR_POINTS = 15; // graph points either side (WAVES.step days each)
const PRIOR_WEIGHT = 40; // tenths of an hour a week: how much listening it takes to outweigh the months around
const H = 100;
const series = WAVES.hours;
const xs = series[0].map((_, j) => Math.min(j * WAVES.step, D - 1) + 0.5);
// Each artist's listening over the months around each point
const wide = series.map((vals) => xs.map((_, j) => {
  let s = 0;
  for (let i = Math.max(0, j - PRIOR_POINTS); i <= Math.min(xs.length - 1, j + PRIOR_POINTS); i++) s += vals[i];
  return s;
}));
const hidden = new Set(); // artist indices
let tops = null; // the band tops on screen: [artist][point], 0..1
let morphRaf = 0;
// The band tops with the hidden artists left out
function stack() {
  let acc = new Float64Array(xs.length);
  const out = [];
  series.forEach((vals, k) => {
    const next = Float64Array.from(acc);
    if (!hidden.has(k)) {
      for (let j = 0; j < xs.length; j++) {
        let total = 0, wideTotal = 0;
        for (let m = 0; m < series.length; m++) if (!hidden.has(m)) total += series[m][j], wideTotal += wide[m][j];
        next[j] += wideTotal ? (vals[j] + (PRIOR_WEIGHT * wide[k][j]) / wideTotal) / (total + PRIOR_WEIGHT) : 0;
      }
    }
    out.push(next);
    acc = next;
  });
  return out;
}
const y = (v) => (H - H * v).toFixed(2);
// (flat out to both ends)
const line = (vals) => `0,${y(vals[0])}L${xs.map((x, j) => `${x.toFixed(1)},${y(vals[j])}`).join("L")}L${D},${y(vals[vals.length - 1])}`;
function paint(svg) {
  const floor = new Float64Array(xs.length);
  svg.querySelectorAll("g").forEach((g, k) => {
    const top = line(tops[k]), back = line(k ? tops[k - 1] : floor).split("L").reverse().join("L");
    g.firstChild.setAttribute("d", `M${top}L${back}Z`);
    g.lastChild.setAttribute("d", `M${top}`);
  });
}
function drawWaves(svg) {
  svg.setAttribute("viewBox", `0 0 ${D} ${H}`);
  const el = (tag, attrs, parent = svg) => {
    const e = document.createElementNS(SVG, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    parent.append(e);
    return e;
  };
  series.forEach((_, k) => {
    const g = el("g", { style: `--c:var(--series-${k + 1})` });
    el("path", { class: "tm-band" }, g);
    el("path", { class: "tm-edge" }, g);
  });
  for (const [from] of PERIODS.year) if (dayOf(from) > 0) el("line", { class: "tm-tick", x1: dayOf(from), x2: dayOf(from), y1: 0, y2: H });
  tops = stack();
  paint(svg);
}
// Hides the artists in `next` (indices) and shows the rest: the bands morph to the new stack, and the key follows
function setHidden(svg, next) {
  hidden.clear();
  for (const k of next) hidden.add(k);
  svg.querySelectorAll("g").forEach((g, k) => g.classList.toggle("off", hidden.has(k)));
  syncKey();
  const from = tops.map((t) => Float64Array.from(t)), to = stack(), ms = dur(MORPH_MS);
  cancelAnimationFrame(morphRaf);
  if (!ms) {
    tops = to;
    return paint(svg);
  }
  const t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - t0) / ms), e = easeInOut(t);
    tops = to.map((row, k) => row.map((v, j) => from[k][j] + (v - from[k][j]) * e));
    paint(svg);
    if (t < 1) morphRaf = requestAnimationFrame(tick);
  };
  morphRaf = requestAnimationFrame(tick);
}

// The key's squares and its all box, after the hidden artists
function syncKey() {
  const key = $("time-machine").querySelector(".tm-key");
  key.querySelectorAll(".legend-item:not(.legend-all)").forEach((chip, k) => {
    chip.querySelector(".swatch").setAttribute("aria-pressed", !hidden.has(k));
    chip.classList.toggle("hidden-artist", hidden.has(k));
  });
  const all = key.querySelector(".legend-all");
  if (!all) return;
  const n = WAVES.artists.length - hidden.size;
  all.setAttribute("aria-checked", !hidden.size ? "true" : n ? "mixed" : "false");
  all.setAttribute("aria-disabled", !hidden.size);
  all.title = hidden.size ? "Show all eight artists" : "Click an artist's color to leave out one you don't want to compare";
  all.setAttribute("aria-label", all.title);
  all.querySelector(".all-glyph").classList.toggle("plus", hidden.size > 0);
}

export function setupLanding({ explore }) {
  const strip = $("tm-strip");
  drawWaves(strip.querySelector(".tm-waves"));
  strip.setAttribute("aria-valuemin", 0);
  // The key: a chip per artist in the graph; hovering one shades their band, and its color square hides or shows them
  const svg = strip.querySelector(".tm-waves"), bands = svg.querySelectorAll("g");
  $("time-machine").querySelector(".tm-key").replaceChildren(...WAVES.artists.map((name, k) => {
    const chip = document.createElement("span");
    chip.className = "legend-item";
    chip.style.setProperty("--c", `var(--series-${k + 1})`);
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "swatch";
    sw.setAttribute("aria-pressed", "true");
    sw.setAttribute("aria-label", `Show ${name}`);
    sw.title = `Hide or show ${name}`;
    sw.addEventListener("click", () => setHidden(svg, hidden.has(k) ? [...hidden].filter((h) => h !== k) : [...hidden, k]));
    const nm = document.createElement("span");
    nm.className = "name";
    nm.textContent = name;
    chip.append(sw, nm);
    chip.addEventListener("pointerenter", () => bands[k].classList.add("hover"));
    chip.addEventListener("pointerleave", () => bands[k].classList.remove("hover"));
    return chip;
  }));
  // Ahead of the chips, as in the period bar: a box that brings everyone back once anyone's hidden. Hiding them all
  // means little without pins to keep, so until then it rests, and says how to leave an artist out
  const all = document.createElement("button");
  all.type = "button";
  all.className = "legend-item legend-all";
  all.setAttribute("role", "checkbox");
  all.innerHTML = '<span class="all-box"><span class="all-glyph"></span></span>';
  all.addEventListener("click", () => hidden.size && setHidden(svg, []));
  $("time-machine").querySelector(".tm-key").prepend(all);
  syncKey();
  const months = PERIODS.month;
  $("tm-span").textContent = `${utc(months[0][0], { month: "short", year: "numeric" })} — ${utc(months.at(-1)[0], { month: "short", year: "numeric" })}`;
  // A year's label at its January
  $("time-machine").querySelector(".tm-years").replaceChildren(...PERIODS.year.flatMap(([from]) => {
    if (dayOf(from) <= 0) return [];
    const s = document.createElement("span");
    s.style.left = `${(100 * dayOf(from)) / D}%`;
    s.textContent = from.slice(0, 4);
    return [s];
  }));
  pick(Math.max(0, rows.findIndex((r) => r[0] === "2021-09-01")));
  startStrings($("landing"));

  // The page's own pointer: a press picks the month under it, and a sideways drag carries on picking
  const at_ = (e) => {
    const r = strip.getBoundingClientRect();
    return rowAt(((e.clientX - r.left) / r.width) * D);
  };
  strip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    prefetchSample();
    strip.setPointerCapture(e.pointerId);
    pick(at_(e));
  });
  strip.addEventListener("pointermove", (e) => { if (strip.hasPointerCapture(e.pointerId)) pick(at_(e)); });
  strip.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -STEPS[kind], PageUp: STEPS[kind] }[e.key];
    const to = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : step != null ? at + step : null;
    if (to == null) return;
    e.preventDefault();
    prefetchSample();
    pick(to);
  });
  // (about to open it: start the download)
  for (const b of [$("tm-explore"), $("sample-open")]) b.addEventListener("pointerenter", prefetchSample);

  $("tm-kinds").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-kind]");
    if (!b) return;
    prefetchSample();
    setKind(b.dataset.kind);
  });
  // (with the stretch's top artist pinned)
  $("tm-explore").addEventListener("click", () => explore(rows[at][0], rows[at][1], rows[at][3]));
}
