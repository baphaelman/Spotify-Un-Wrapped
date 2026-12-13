// The landing page's Time Machine: one bar per month of the author's sample history (months.js, made by
// dev/make_months.py), dragged or keyed through to see that month's hours and top artist. The picked month is one bar
// that glides from month to month (CSS, on the chase tier: each move cut short by the next), the hours count to the new
// month's and the artist's name crossfades. "Explore this month" opens the sample on that month, on "Inside your top…".
// The sample starts downloading as soon as the visitor touches the strip, so it opens without a wait. Behind it all,
// strings.js's strings, plucked by the pointer.
import { MONTHS } from "./months.js";
import { startStrings } from "./strings.js";
import { CHASE_MS, EASE_OUT, dur, tweenNumber } from "./motion.js";
import { prefetchSample } from "./sample.js";

const $ = (id) => document.getElementById(id);
const N = MONTHS.length;
const MAX = Math.max(...MONTHS.map((r) => r[1]));
const START = Math.max(0, MONTHS.findIndex((r) => r[0] === "2021-09"));
const label = (m, month = "long") => new Date(m + "-15T12:00:00Z").toLocaleDateString("en-US", { month, year: "numeric", timeZone: "UTC" });
const hours = (h) => Math.round(h).toLocaleString();

let at = -1;
let shownName = null;


// The artist's name: the new one fades in over the old, which fades out from wherever it had got to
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
  el.textContent = name;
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
  const pickEl = strip.querySelector(".tm-pick");
  pickEl.style.transform = `translateX(${i * 100}%)`;
  pickEl.querySelector(".tm-pick-all").style.transform = `scaleY(${h / MAX})`;
  pickEl.querySelector(".tm-pick-top").style.transform = `scaleY(${ah / MAX})`;
  const ms = first ? 0 : CHASE_MS;
  tweenNumber($("tm-hours"), h, { ms, format: hours });
  tweenNumber($("tm-artist-hours"), ah, { ms, format: hours });
  setArtist(artist);
}

export function setupLanding({ explore }) {
  const strip = $("tm-strip"), bars = strip.querySelector(".tm-bars");
  bars.replaceChildren(...MONTHS.map(([, h]) => {
    const i = document.createElement("i");
    i.style.height = `${Math.max(1, (100 * h) / MAX)}%`;
    return i;
  }));
  strip.querySelector(".tm-pick").style.width = `${100 / N}%`;
  strip.setAttribute("aria-valuemin", 0);
  strip.setAttribute("aria-valuemax", N - 1);
  $("tm-span").textContent = `${label(MONTHS[0][0], "short")} — ${label(MONTHS[N - 1][0], "short")}`;
  // A year's label at its January
  $("time-machine").querySelector(".tm-years").replaceChildren(...MONTHS.flatMap(([m], i) => {
    if (!m.endsWith("-01")) return [];
    const s = document.createElement("span");
    s.style.left = `${(100 * i) / N}%`;
    s.textContent = m.slice(0, 4);
    return [s];
  }));
  pick(START);
  startStrings($("landing"));

  // The page's own pointer: a press picks the month under it, and a sideways drag carries on picking
  const at_ = (e) => {
    const r = strip.getBoundingClientRect();
    return Math.floor(((e.clientX - r.left) / r.width) * N);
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
