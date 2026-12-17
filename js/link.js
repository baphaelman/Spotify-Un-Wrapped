// The address holds what the page shows: the view, the period, the artist count and the pins (the open graph is
// gallery.js's #hash), so a reload or a saved link comes back to it. Only on the same data: someone else opening it
// sees their own listening that way. ?sample opens the sample data, so a link to it shows anyone the same page.
//   ?view=artist&from=2026-01-01&to=2026-10-25&n=8&pin=Prof&pin=michael#rank-race
import * as agg from "./aggregate.js";
import { $, state, extent, MAX_PINS } from "./state.js";

const DIMS = ["genre", "artist", "album", "track"];
const pad = (n) => String(n).padStart(2, "0");
const toDate = (i) => {
  const d = agg.dayToDate(i);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const fromDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  return m ? agg.dayIndex(new Date(+m[1], m[2] - 1, +m[3]).getTime()) : null;
};

export const wantsSample = () => new URLSearchParams(location.search).has("sample");

// What the address asks for, fitted to the data in state.raw: { dim, range, n, pins }, each null (pins empty) where
// it asks for nothing this data has
export function readLink() {
  const q = new URLSearchParams(location.search);
  const dim = DIMS.includes(q.get("view")) && (q.get("view") !== "album" || state.raw.some((p) => p.album)) ? q.get("view") : null;
  const e = extent(), lo = fromDate(q.get("from")), hi = fromDate(q.get("to"));
  let range = null;
  if (lo !== null && hi !== null && lo <= hi) {
    range = { lo: Math.max(e.lo, lo), hi: Math.min(e.hi, hi) };
    if (range.lo > range.hi) range = null; // (all of it outside this history)
  }
  const input = $("n-artists"), n = Number(q.get("n"));
  return {
    dim,
    range,
    n: Number.isInteger(n) && n >= +input.min && n <= +input.max ? n : null,
    pins: [...new Set(q.getAll("pin"))].slice(-MAX_PINS),
  };
}

function href() {
  const q = new URLSearchParams();
  q.set("view", state.dim);
  q.set("from", toDate(state.range.lo));
  q.set("to", toDate(state.range.hi));
  q.set("n", $("n-artists").value);
  for (const p of state.pinned) q.append("pin", p);
  return location.pathname + (state.sample ? "?sample&" : "?") + q + location.hash;
}

// Kept up to date a moment after each change: a drag changes the period every frame, and browsers refuse to change
// the address that often
let timer = 0;
export function writeLink(now = false) {
  clearTimeout(timer);
  const write = () => {
    if (!state.raw || !state.range) return;
    const url = href();
    if (url !== location.pathname + location.search + location.hash) history.replaceState(history.state, "", url);
  };
  if (now) write();
  else timer = setTimeout(write, 250);
}

// Restoring the timeline clears the data selection and any open chart.
export function clearLink() {
  clearTimeout(timer);
  history.replaceState(null, "", location.pathname);
}

// Back and Forward step through the gallery's open graphs (gallery.js), each entry with the address it had when
// left. The view, period and pins aren't steps of that history (a change replaces the address), so the address
// takes on what the page shows, rather than naming a period the page isn't showing
addEventListener("popstate", () => writeLink(true));
