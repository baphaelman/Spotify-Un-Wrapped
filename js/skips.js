// Skips and picks: one bar per shown artist (or track, album, genre), its plays over the period split into picked
// (you clicked the song in a list), played through (it came up next) and skipped (marked skipped, or ended with the next
// button), in shades of its color. A picked song you skipped counts as skipped. See aggregate.isPick, isSkip.
// Drawn from the same artists, colors and period as the listening mix (rollingview.renderMix); hovering a row lights
// the artist everywhere, clicking pins them. Rows are kept per artist: their parts glide to new sizes, the list keeps
// one height and rows share it, gliding to their new place and size. A newcomer takes over a leaver's row, in order,
// so the row morphs from one artist to the other (its parts glide, its color fades, its name crossfades); the rest
// open and close where they are.

import { flip, tweenNumber, dur } from "./motion.js";
import { tune } from "./tune.js";
import { fmtHours } from "./format.js";
import { putOff, fitH, refit, follow, periodDrag } from "./state.js";

const OTHER = "Everyone else";
const ROOM = 11; // rows the horizontal list has room for: the most artists and Everyone else
const ROOM_BAR = 14; // the bar thickness its height is measured at, whatever the set thickness
// Fitted to the gallery's open view (fitH), the list takes the room there, as if its bars were 10 to 28px thick
const FIT_BARS = [10, 28];

const $ = (id) => document.getElementById(id);

let ctx = null; // { names, slots, reasons, hidden, pins, ... } from the last updateSkips
let hover = () => {};
const rows = new Map(); // name -> { name, row, who, parts, pickEl, skipEl }
let under = null; // the artist whose row the pointer is on
let focusName = null;

// The plays an item's shares are of: those that say how they began and ended, or 0 (unknown: an empty bar and "—") when
// most of its plays don't, as those an account export added. A few old plays would pass for all of them
const toldOf = (e) => (e.said * 2 >= e.plays ? e.said : 0);
const share = (x, n) => (n ? x / n : 0);
const pct = (x) => (x < 0.1 ? (x * 100).toFixed(1) : Math.round(x * 100)) + "%";

const span = (cls, text = "") => {
  const el = document.createElement("span");
  el.className = cls;
  el.textContent = text;
  return el;
};

function makeRow(name) {
  const r = { name };
  const row = document.createElement("li");
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  const who = span("name");
  const bar = span("skips-bar");
  const parts = ["picked", "on", "skipped"].map((cls) => {
    const part = bar.appendChild(document.createElement("i"));
    part.className = cls;
    return part;
  });
  // Under the head's "picked" and "skipped" columns
  const pickEl = span("num pick");
  const skipEl = span("num skip");
  row.append(who, bar, pickEl, skipEl);
  // r.name, not name: the row passes to a newcomer when its artist leaves
  row.addEventListener("pointerenter", () => hover((under = r.name)));
  row.addEventListener("pointerleave", () => hover((under = null)));
  // Everyone else lights and pins nothing (as in the mix)
  const pin = () => r.name !== OTHER && ctx.pins.toggle(r.name);
  row.addEventListener("click", pin);
  row.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pin(); }
  });
  return Object.assign(r, { row, who, parts, pickEl, skipEl });
}

// next: names, slots (the chart's artists and palette slots), hidden, pins ({has, toggle}), title (name -> shown
// name), periodLabel, reasons (name -> aggregate.itemTotals entry over the period, or null when the plays don't say
// why they began and ended), reasonsLost (they would, once the files are read again), other (add a row for every
// artist not shown, this card's own toggle)
// A new fit (the window's height changed): the rows re-fit
refit["skips-card"] = () => ctx && updateSkips(ctx);
export function updateSkips(next) {
  ctx = next;
  const card = $("skips-card");
  // The account export never says; the card only shows for histories that do or could
  card.hidden = !ctx.reasons && !ctx.reasonsLost;
  $("skips-note").hidden = !ctx.reasonsLost;
  $("skips-head").hidden = !ctx.reasons;
  // (plays added from an account export don't say, and aren't in the shares)
  let mute = 0;
  for (const e of ctx.reasons?.values() ?? []) mute += e.plays - e.said;
  $("skips-sub").textContent = ctx.periodLabel + (mute >= 1 ? ` · ${Math.round(mute).toLocaleString()} plays are from an export that doesn’t record skips or picks (“—”)` : "");
  // The look is a visual tweak: horizontal or vertical bars, their shades, and how thick
  card.dataset.look = tune.skipsLook;
  card.dataset.shades = tune.skipsShades;
  card.style.setProperty("--skips-bar", `${tune.skipsBar}px`);
  // (the list itself waits while the card is away, as every graph does; its data above is the thumbnail's now)
  if (putOff(card, () => updateSkips(ctx))) return;
  const list = $("skips-list");
  // A drag of the period chases: the card's CSS morphs (bars, rows) take the chase tier meanwhile (style.css .chase)
  const tier = follow();
  card.classList.toggle("chase", periodDrag());
  const totals = new Map(ctx.reasons ?? []);
  if (ctx.reasons && ctx.other) totals.set(OTHER, othersOf(ctx.reasons, new Set(ctx.names)));
  const names = ctx.reasons ? [...ctx.names, ...(ctx.other ? [OTHER] : [])].filter((n) => !ctx.hidden.has(n) && totals.get(n)?.plays) : [];
  const horizontal = tune.skipsLook !== 1;
  // Horizontal, the list keeps one height (room for 10 artists and Everyone else at 14px bars, or what the gallery's
  // open view has): rows share it, gliding to their new place and size, so the card never moves the page
  const fit = fitH(list);
  const H = !ctx.reasons ? 0 : fit ? Math.max(ROOM * (FIT_BARS[0] + 6), Math.min(fit, ROOM * (FIT_BARS[1] + 6))) : ROOM * (ROOM_BAR + 6);
  list.style.height = horizontal ? `${H}px` : "";
  const h = names.length ? H / names.length : 0;
  const oldNames = [...rows.keys()];
  const before = new Map([...rows].map(([n, r]) => [n, r.row.getBoundingClientRect()]));
  // Each newcomer, in order, takes the next leaver's row (Everyone else is always itself)
  const gone = oldNames.filter((n) => n !== OTHER && !names.includes(n));
  const handed = new Map(); // newcomer -> the row it takes over
  for (const n of names) if (n !== OTHER && !rows.has(n) && gone.length) {
    const from = gone.shift();
    const r = rows.get(from);
    rows.delete(from);
    if (before.has(from)) before.set(n, before.get(from));
    if (under === from) under = n;
    r.name = n;
    handed.set(n, r);
  }
  const leaving = [];
  for (const [n, r] of rows) if (!names.includes(n)) { rows.delete(n); horizontal || n === OTHER ? leaving.push([n, r.row]) : r.row.remove(); }
  for (const [n, r] of handed) rows.set(n, r);
  const entering = [];
  names.forEach((name) => {
    let r = rows.get(name);
    if (!r) { rows.set(name, (r = makeRow(name))); entering.push(name); }
    const i = ctx.names.indexOf(name);
    recolor(r.row, name === OTHER ? "var(--other)" : `var(--series-${(ctx.slots?.[i] ?? i) + 1})`, handed.has(name), tier);
    const e = totals.get(name), n = toldOf(e), { plays, skip, pick, both, hours } = e;
    // picked (and not skipped) / played through / skipped
    [pick - both, n - skip - pick + both, skip].forEach((v, k) => (r.parts[k].style.flexGrow = share(v, n)));
    tweenNumber(r.pickEl, share(pick, n) * 100, { format: (v) => (n ? pct(v / 100) : "—"), ms: tier.ms, ease: tier.ease.js });
    tweenNumber(r.skipEl, share(skip, n) * 100, { format: (v) => (n ? pct(v / 100) : "—"), ms: tier.ms, ease: tier.ease.js });
    retitle(r, name === OTHER ? OTHER : ctx.title?.(name) ?? name, handed.has(name), tier); // from the user's files
    const pinned = ctx.pins.has(name);
    r.row.classList.toggle("pinned", pinned);
    r.row.classList.toggle("other", name === OTHER);
    r.row.title = `${name === OTHER ? "" : pinned ? "Click to unpin · " : "Click to pin · "}${r.shown} · ${fmtHours(hours)} · ${Math.round(plays).toLocaleString()} plays · ${n ? `skipped ${pct(skip / n)} · picked ${pct(pick / n)}` : "most of them don’t say if they were picked or skipped"}`;
  });
  // Rows stay where they are in the page and take their place from \`order\` (the vertical grid) or --y (horizontal):
  // taking a row out and back in would cut short its parts' and place's transitions
  names.forEach((n, i) => {
    const el = rows.get(n).row;
    el.style.order = i;
    if (el.parentNode !== list) list.append(el);
  });
  if (horizontal) {
    // A newcomer opens from nothing, and a leaver closes to nothing, where the row after it is in the other layout,
    // so every edge glides straight from one layout to the next
    const oldH = oldNames.length ? H / oldNames.length : 0;
    const edge = (order, next, size) => (next == null ? H : order.indexOf(next) * size);
    for (const name of entering) {
      const next = names.slice(names.indexOf(name) + 1).find((n) => oldNames.includes(n));
      place(rows.get(name).row, edge(oldNames, next, oldH), 0);
    }
    for (const [name, el] of leaving) {
      const next = oldNames.slice(oldNames.indexOf(name) + 1).find((n) => names.includes(n));
      el.style.pointerEvents = "none";
      place(el, edge(names, next, h), 0);
      fade(el, true, tier).then(() => el.remove());
    }
    void list.offsetHeight; // the newcomers start closed
    names.forEach((n, i) => place(rows.get(n).row, i * h, h));
    for (const name of entering) fade(rows.get(name).row, false, tier);
  } else {
    // Everyone else is last, so it can grow and shrink in place without moving the other rows
    for (const [, el] of leaving) { el.style.order = names.length; resize(el, true, tier).then(() => el.remove()); }
    if (rows.has(OTHER) && !before.has(OTHER)) resize(rows.get(OTHER).row, false, tier);
  }
  // The key's words sit over the middle of the top bar's parts (the first that has some), and glide with them
  const top = names.map((n) => totals.get(n)).find(toldOf);
  const keyParts = [...$("skips-head").querySelectorAll(".skips-key > span")];
  if (top) [top.pick - top.both, top.said - top.skip - top.pick + top.both, top.skip].forEach((v, k) => (keyParts[k].style.flexGrow = v / top.said));
  if (!horizontal) flip(before, new Map(names.map((n) => [n, rows.get(n).row])), { ms: tier.ms, easing: tier.ease.css });
  dim();
  // Clicking to pin re-renders the chart, which drops its hover; while the pointer is still here, light them again
  if (under && rows.has(under) && focusName !== under) hover(under);
}

// The rows as the card shows them (horizontal, the default look), for its thumbnail (thumbs.js): each name, its
// palette slot (null: Everyone else), its plays' shares picked / played through / skipped, and the card's two numbers.
// From the last updateSkips, whose data is kept whether or not the card is on screen.
export function skipsNow() {
  if (!ctx?.reasons) return [];
  const totals = new Map(ctx.reasons);
  if (ctx.other) totals.set(OTHER, othersOf(ctx.reasons, new Set(ctx.names)));
  return [...ctx.names, ...(ctx.other ? [OTHER] : [])].filter((n) => !ctx.hidden.has(n) && totals.get(n)?.plays).map((name) => {
    const e = totals.get(name), n = toldOf(e), { skip, pick, both } = e;
    const i = ctx.names.indexOf(name);
    return {
      name, shown: name === OTHER ? OTHER : ctx.title?.(name) ?? name, slot: name === OTHER ? null : ctx.slots?.[i] ?? i,
      parts: [pick - both, n - skip - pick + both, skip].map((v) => share(v, n)), pick: n ? pct(pick / n) : "—", skip: n ? pct(skip / n) : "—",
    };
  });
}
// The card's rows on show, top to bottom, with their parts (the arrival's); null in the vertical look
export function skipsRows() {
  if (tune.skipsLook === 1) return null;
  return [...rows].sort((a, b) => a[1].row.style.order - b[1].row.style.order)
    .map(([key, r]) => ({ key, li: r.row, name: r.who, bar: r.row.querySelector(".skips-bar"), pick: r.pickEl, skip: r.skipEl }));
}

// A row's color; a row handed to a newcomer fades from the leaver's color to its own on the morph tier
function recolor(el, color, glide, tier) {
  const was = getComputedStyle(el).getPropertyValue("--skips-c");
  el.style.setProperty("--skips-c", color);
  if (!glide || !was) return;
  const now = getComputedStyle(el).getPropertyValue("--skips-c");
  if (now !== was) el.animate({ "--skips-c": [was, now] }, { duration: dur(tier.ms), easing: tier.ease.css });
}

// A row's name; a row handed to a newcomer crossfades it, the new name coming in halfway
function retitle(r, text, glide, tier) {
  clearTimeout(r.swap);
  r.shown = text;
  if (!glide || r.who.textContent === text || !dur(tier.ms)) { r.who.textContent = text; return; }
  // From the opacity on screen, so a crossfade cut short carries on
  r.who.animate({ opacity: [getComputedStyle(r.who).opacity, 0, 1] }, { duration: dur(tier.ms), easing: tier.ease.css });
  r.swap = setTimeout(() => (r.who.textContent = text), dur(tier.ms) / 2);
}

// A horizontal row's place in the list; its top and height glide there (CSS)
function place(el, y, size) {
  el.style.setProperty("--y", `${y}px`);
  el.style.setProperty("--h", `${size}px`);
}

// A newcomer fading in as it opens, or a leaver out as it closes (on the morph tier, not the dimming's fade)
function fade(el, away, tier) {
  const a = el.animate({ opacity: away ? [1, 0] : [0, 1] }, { duration: dur(tier.ms), easing: tier.ease.css, fill: away ? "forwards" : "none" });
  return a.finished.catch(() => {});
}

// A row growing from nothing to its height (or shrinking to nothing), fading with it
function resize(el, away, tier) {
  const h = `${el.offsetHeight}px`;
  const shut = { height: "0px", paddingTop: "0px", paddingBottom: "0px", opacity: 0 };
  const open = { height: h, opacity: 1 };
  el.style.overflow = "hidden";
  const a = el.animate(away ? [open, shut] : [shut, open], { duration: dur(tier.ms), easing: tier.ease.css });
  const done = () => (el.style.overflow = "");
  return a.finished.then(done, done);
}

// Every artist not shown, summed (reasons holds every item in the period)
function othersOf(reasons, shown) {
  const sum = { plays: 0, said: 0, skip: 0, pick: 0, both: 0, hours: 0 };
  for (const [n, e] of reasons) if (!shown.has(n)) for (const k in sum) sum[k] += e[k];
  return sum;
}

// Pinned artists and the hovered one stay lit and the rest dim; only a hover dims them less (the hover/pin rule)
function dim() {
  const anyPin = [...rows.keys()].some((n) => ctx.pins.has(n));
  const any = anyPin || (focusName != null && rows.has(focusName));
  for (const [n, r] of rows) {
    const lit = !any || n === focusName || ctx.pins.has(n);
    r.row.classList.toggle("focus", n === focusName);
    r.row.classList.toggle("dim", !lit);
    r.row.classList.toggle("glance", !lit && !anyPin);
  }
}

// Light one artist's row, from a hover anywhere on the page; null clears
export function highlightSkips(name) {
  if (name == null && under && rows.has(under)) name = under;
  focusName = ctx ? name : null;
  if (ctx) dim();
}

export function setupSkips(onHover) {
  hover = onHover;
}
