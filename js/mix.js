// The listening mix: one bar showing each shown artist's share of the selected period (any stretch of days the brush picks).
// It reads the same per-day artist table as the rolling chart (aggregate.dailyTable), so the two always agree.
// Hovering an artist anywhere (chart, the period bar's key, lists, this bar) lights their segment; clicking pins them.
// Segments are kept per artist, so changing the period slides and resizes the ones that stay (colors and identity preserved), grows newcomers from nothing and collapses whoever leaves.

import { rangeHours } from "./aggregate.js";
import { ENTER_MS, dur, easeInOut, flip, tweenNumber } from "./motion.js";
import { coverFor, knownCover } from "./covers.js";
import { shownName, follow } from "./state.js";
import { tune } from "./tune.js";
import { esc, fmtDay, fmtHours } from "./format.js";
import { showTip, hideTip, tipHead, tipMuted } from "./tip.js";

const $ = (id) => document.getElementById(id);

const GAP = 2; // px between segments

let ctx = null; // { table, names, slots, pins, hasOther, periodLabel, lo, hi } from the last updateMix
let hover = () => {};
// name -> { name, seg, label, x, w, from, to, leaving, pinnable }; x and w are fractions of the bar
const entries = new Map();
let raf = 0;
let under = null; // the artist whose segment or tile the pointer is on

const span = (cls) => {
  const el = document.createElement("span");
  el.className = cls;
  return el;
};

// A segment shows its share and, beneath it, its hours; who it is reads in its tile of the key under the bar, in the same color
// and never cut short. A click on either pins them; a click on the color tab beside the tile hides or shows them
// (the tab sits outside the card, so hovering it doesn't light the artist).
function makeEntry(name) {
  const seg = document.createElement("div");
  seg.className = "mix-seg";
  const label = span("mix-pct");
  const hoursEl = span("mix-hours");
  seg.append(label, hoursEl);
  const row = document.createElement("li");
  const tab = document.createElement("button");
  tab.type = "button";
  tab.className = "tab";
  tab.append(span("bar"));
  const rowWho = span("who");
  const rowName = span("name");
  const rowBy = span("by");
  rowWho.append(rowName, rowBy);
  // Tracks and albums: the album's cover, on a square of the artist's color until it arrives
  const art = span("art");
  const card = span("mix-card");
  card.append(art, rowWho);
  row.append(tab, card);
  const e = { name, seg, label, hoursEl, row, card, tab, rowName, rowBy, art, img: null, coverId: undefined, coverTimer: 0, x: 0, w: 0, from: null, to: null, leaving: false, pinnable: false };
  for (const el of [seg, card]) {
    el.addEventListener("pointerenter", () => hover((under = name)));
    el.addEventListener("pointerleave", () => hover((under = null)));
  }
  // A segment's hover card says in full what a thin one has no room for (the tile below names it too)
  seg.addEventListener("pointermove", (ev) => (e.tip && !e.leaving ? showTip(e.tip, ev.clientX, ev.clientY) : hideTip()));
  seg.addEventListener("pointerleave", hideTip);
  seg.addEventListener("click", () => e.pinnable && !e.off && ctx.pins.toggle(name));
  // A hidden one's tile brings it back, like its chip in the period bar's key
  const act = () => e.pinnable && (e.off ? ctx.pins.hide(name) : ctx.pins.toggle(name));
  card.addEventListener("click", act);
  card.addEventListener("keydown", (ev) => {
    if (ev.target === card && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); act(); }
  });
  tab.addEventListener("click", () => {
    if (!e.pinnable) return;
    hover(null);
    ctx.pins.hide(name);
  });
  return e;
}

const EDGE = 1e-6; // how close to an end of the bar counts as touching it

// Puts every segment where its x and w say, and shows what fits: a segment tune.sharePx wide (30px) has room for
// its share, and from tune.hoursPx (48px) for its hours beneath. The segments at either end round the bar's outer
// corners. (Exported as placeMix, to show what fits after the tunables change.)
function place(W = $("mix-bar").clientWidth + GAP) {
  for (const e of entries.values()) {
    const px = Math.max(0, e.w * W - GAP);
    e.seg.style.left = `${e.x * W}px`;
    e.seg.style.width = `${px}px`;
    e.label.textContent = Math.round(e.w * 100) + "%";
    // Under a pixel wide (no listening in the period) the segment isn't drawn at all: its padding and a pin's
    // outline would otherwise still show
    e.seg.classList.toggle("gone", px < 1);
    e.seg.classList.toggle("fits-share", px >= tune.sharePx && !e.leaving);
    e.seg.classList.toggle("fits-hours", px >= tune.hoursPx && !e.leaving && !e.off);
    e.seg.classList.toggle("outer-l", e.x <= EDGE);
    e.seg.classList.toggle("outer-r", e.x + e.w >= 1 - EDGE);
  }
}

export const placeMix = () => place();

function frame(p) {
  for (const e of entries.values()) {
    e.x = e.from.x + (e.to.x - e.from.x) * p;
    e.w = e.from.w + (e.to.w - e.from.w) * p;
  }
  place();
}

function glide() {
  cancelAnimationFrame(raf);
  const { ms: tier, ease } = follow(), ms = dur(tier);
  const moving = [...entries.values()].some((e) => e.from.x !== e.to.x || e.from.w !== e.to.w);
  const done = () => {
    raf = 0;
    frame(1);
    for (const [name, e] of entries) {
      if (!e.leaving) continue;
      e.seg.remove();
      e.row.remove();
      clearTimeout(e.coverTimer);
      entries.delete(name);
    }
  };
  if (!ms || !moving || !$("mix-bar").clientWidth) return done();
  const t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - t0) / ms);
    if (t === 1) return done();
    frame(ease.js(t));
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

// ---------- The gallery's arrival (arrivals.js) ----------
// The bar as its thumbnail draws it (to "thumb"), or as itself ("card"), morphed from what's on screen over ms.
// look, in the bar's own px: { blocks: name -> { l, t, w, h, r, color, show, pct: { dy, k }, hrs: { dy, k } } (each
// segment, a label's offset from the middle and its scale), faces: name -> { l, t, size, r, src } (the thumbnail's
// pictures, flown down into their tiles in the list, or faded where a tile has none) }. False when the thumbnail
// isn't this bar's artists.
let fly = null; // { raf, segs: name -> state on screen, faces: name -> { el, imgs, state, art } }
const lerp = (a, b, p) => a + (b - a) * p;
let probe = null;
// "rgb(…)", "#…" or "color(srgb …)" as [r, g, b] (0–255): read straight off the string when it's one of those (a
// computed color is), through the page's styles only otherwise (each a style recalc, the whole page's, ~10 ms)
function rgbOf(c) {
  const hex = /^#([\da-f]{6})$/i.exec(c);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16));
  const fn = /^(rgba?|color)\((srgb\s+)?([^)]*)\)$/.exec(c);
  if (fn) {
    const v = fn[3].match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    return fn[1] === "color" ? v.slice(0, 3).map((x) => x * 255) : v.slice(0, 3);
  }
  if (!probe) {
    probe = document.createElement("i");
    probe.hidden = true;
    document.body.append(probe);
  }
  probe.style.color = "";
  probe.style.color = c;
  const s = getComputedStyle(probe).color;
  const v = s.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  return s.startsWith("color(") ? v.slice(0, 3).map((x) => x * 255) : v.slice(0, 3);
}
const SEG_KEYS = ["left", "top", "width", "height", "bottom", "borderRadius", "background", "transition", "overflow"];
// The segment as itself, with transitions held off (so the colors read next are the card's own rather than the start
// of a transition to them). Every segment is reset before any is read (segCard), or each read lays the page out again.
function resetSeg(e) {
  for (const k of SEG_KEYS) e.seg.style[k] = "";
  e.seg.style.transition = "none";
  for (const el of [e.label, e.hoursEl]) {
    el.style.transform = el.style.opacity = "";
    el.style.transition = "none";
  }
}
function segCard(e, W, R, H) {
  const r = (on) => (on ? R : 3);
  const L = e.x <= EDGE, Rt = e.x + e.w >= 1 - EDGE;
  // (each label's middle, from its segment's middle: flex centers them whatever the segment's height, so it's read
  // once here and putSeg never lays the page out mid-flight)
  e.mid = { pct: mid(e.label), hrs: mid(e.hoursEl) };
  return {
    l: e.x * W, t: 0, w: Math.max(0, e.w * W - GAP), h: H, r: [r(L), r(Rt), r(Rt), r(L)],
    color: rgbOf(getComputedStyle(e.seg).backgroundColor), pct: { o: +e.seg.classList.contains("fits-share"), dy: e.mid.pct, k: 1 },
    hrs: { o: +e.seg.classList.contains("fits-hours"), dy: e.mid.hrs, k: 1 },
  };
}
const mid = (el) => el.offsetTop + el.offsetHeight / 2 - el.parentElement.clientHeight / 2;
function putSeg(e, g) {
  const st = e.seg.style;
  Object.assign(st, {
    transition: "none", overflow: "visible", left: `${g.l}px`, top: `${g.t}px`, width: `${g.w}px`, height: `${g.h}px`,
    bottom: "auto", borderRadius: g.r.map((v) => `${v}px`).join(" "), background: `rgb(${g.color.map(Math.round).join(",")})`,
  });
  for (const [el, s, m] of [[e.label, g.pct, e.mid.pct], [e.hoursEl, g.hrs, e.mid.hrs]]) {
    el.style.transition = "none";
    el.style.opacity = s.o;
    el.style.transform = `translateY(${(s.dy - m).toFixed(2)}px) scale(${s.k.toFixed(4)})`;
  }
}
const mixState = (a, b, p) => ({
  l: lerp(a.l, b.l, p), t: lerp(a.t, b.t, p), w: lerp(a.w, b.w, p), h: lerp(a.h, b.h, p),
  r: a.r.map((v, i) => lerp(v, b.r[i], p)), color: a.color.map((v, i) => lerp(v, b.color[i], p)),
  pct: { o: lerp(a.pct.o, b.pct.o, p), dy: lerp(a.pct.dy, b.pct.dy, p), k: lerp(a.pct.k, b.pct.k, p) },
  hrs: { o: lerp(a.hrs.o, b.hrs.o, p), dy: lerp(a.hrs.dy, b.hrs.dy, p), k: lerp(a.hrs.k, b.hrs.k, p) },
});
const faceState = (a, b, p) => ({ l: lerp(a.l, b.l, p), t: lerp(a.t, b.t, p), size: lerp(a.size, b.size, p), r: lerp(a.r, b.r, p), o: lerp(a.o, b.o, p), x: lerp(a.x, b.x, p) });
// A face keeps one size (f.base, the larger of its two ends) and moves and scales by its transform, on the compositor:
// sized through its box, it laid the page out and redrew its picture at a new size every frame. Its corners, in its
// own px, stay put for a round face.
function putFace(f, g) {
  const k = g.size / f.base, r = `${(g.r / k).toFixed(1)}px`;
  f.el.style.transform = `translate(${g.l.toFixed(2)}px, ${g.t.toFixed(2)}px) scale(${k.toFixed(4)})`;
  f.el.style.opacity = g.o;
  if (r !== f.r) f.el.style.borderRadius = f.r = r;
  if (f.imgs[1]) f.imgs[1].style.opacity = g.x;
}
function endFly() {
  if (!fly) return;
  cancelAnimationFrame(fly.raf);
  // (the bar's width read before anything is written, so the page is laid out once here, not twice)
  const W = $("mix-bar").clientWidth + GAP;
  for (const e of entries.values()) resetSeg(e);
  for (const f of fly.faces.values()) {
    f.el.remove();
    if (f.art) f.art.style.visibility = "";
  }
  fly.layer.remove();
  fly = null;
  place(W);
  void $("mix-bar").offsetWidth; // (the card's own look in place before its transitions come back)
  for (const e of entries.values()) for (const el of [e.seg, e.label, e.hoursEl]) el.style.transition = "";
}
export function morphMix(look, toThumb, ms) {
  const shown = [...entries.values()].filter((e) => !e.leaving).sort((a, b) => a.x - b.x);
  const names = [...look.blocks.keys()];
  if (shown.length !== names.length || shown.some((e, i) => e.name !== names[i])) return false;
  cancelAnimationFrame(raf);
  raf = 0;
  if (!toThumb && !fly) return true; // (already itself)
  if (!toThumb && !ms) return endFly(), true; // (itself at once, as a close lands: nothing to read)
  const bar = $("mix-bar");
  // The card's own form (read with the bar as itself), and where each picture's tile is, in the bar's px
  for (const e of shown) resetSeg(e);
  const W = bar.clientWidth + GAP, H = bar.offsetHeight;
  const R = parseFloat(getComputedStyle(bar).getPropertyValue("--mix-radius")) || 10;
  const card = new Map(shown.map((e) => [e.name, segCard(e, W, R, H)]));
  // (everything is read before anything is written: a write between two reads lays the page out again for the second)
  const B = bar.getBoundingClientRect(), k = B.width / bar.offsetWidth || 1;
  const list = $("mix-list"), listed = list.classList.contains("with-covers"), round = list.classList.contains("portraits");
  const thumbOf = (e) => {
    const b = look.blocks.get(e.name);
    return {
      l: b.l, t: b.t, w: b.w, h: b.h, r: [b.r, b.r, b.r, b.r], color: rgbOf(b.color),
      pct: { o: +b.show, dy: b.pct.dy, k: b.pct.k / (parseFloat(getComputedStyle(e.label).fontSize) || 15) },
      hrs: { o: +b.show, dy: b.hrs.dy, k: b.hrs.k / (parseFloat(getComputedStyle(e.hoursEl).fontSize) || 11) },
    };
  };
  const ends = new Map(shown.map((e) => [e.name, { thumb: thumbOf(e), card: card.get(e.name) }]));
  // where each picture's tile in the list is (none when the list shows no pictures)
  const tiles = new Map();
  if (listed) for (const name of look.faces.keys()) {
    const art = entries.get(name)?.art;
    const a = art?.offsetWidth && art.getBoundingClientRect();
    if (a) tiles.set(name, { art, l: (a.left - B.left) / k, t: (a.top - B.top) / k, size: a.width / k });
  }
  if (!fly) {
    const layer = document.createElement("div");
    layer.className = "mix-fly";
    bar.append(layer);
    fly = { raf: 0, layer, segs: new Map(), faces: new Map(), form: "card" };
    for (const [name, s] of card) fly.segs.set(name, s);
  }
  // Pictures: each face of the thumbnail, made once (the thumbnail's own picture, already loaded: no new asks)
  for (const [name, fc] of look.faces) {
    const e = entries.get(name);
    if (!e || fly.faces.has(name)) continue;
    const el = document.createElement("div");
    el.className = "mix-fly-face";
    const imgs = [fc.src, e.img?.classList.contains("shown") && e.img.src !== fc.src ? e.img.src : null].filter(Boolean).map((src, i) => {
      const img = new Image();
      img.alt = "";
      img.src = src;
      if (i) img.style.opacity = 0;
      el.append(img);
      return img;
    });
    el.style.background = fc.bg;
    fly.layer.append(el);
    const from = { l: fc.l, t: fc.t, size: fc.size, r: fc.r, o: 1, x: 0 };
    fly.faces.set(name, { el, imgs, art: tiles.get(name)?.art ?? null, state: toThumb ? null : from, thumb: from });
  }
  for (const [name, f] of fly.faces) {
    const a = f.art && tiles.get(name);
    f.card = a ? { l: a.l, t: a.t, size: a.size, r: round ? a.size / 2 : 4, o: 1, x: 1 } : { ...f.thumb, o: 0, x: 0 };
    f.state ??= f.card;
    if (!f.base) {
      f.base = Math.max(f.thumb.size, f.card.size) || 1;
      f.el.style.width = f.el.style.height = `${f.base}px`;
    }
    if (f.art) f.art.style.visibility = "hidden";
  }
  const from = new Map(fly.segs);
  const fromFaces = new Map([...fly.faces].map(([n, f]) => [n, f.state]));
  const step = (p) => {
    for (const e of shown) {
      const { thumb, card: c } = ends.get(e.name);
      const [a, b] = [from.get(e.name) ?? (toThumb ? c : thumb), toThumb ? thumb : c];
      const g = mixState(a, b, p);
      fly.segs.set(e.name, g);
      putSeg(e, g);
    }
    for (const [n, f] of fly.faces) {
      const to = toThumb ? f.thumb : f.card;
      // (a face with no tile to go to fades out with the card's chrome, by 40% of the way)
      const q = !f.art && !toThumb ? Math.min(1, p / 0.4) : !f.art ? Math.max(0, (p - 0.6) / 0.4) : p;
      f.state = faceState(fromFaces.get(n), to, q);
      putFace(f, f.state);
    }
  };
  cancelAnimationFrame(fly.raf);
  const finish = () => (toThumb ? step(1) : endFly());
  if (!ms) return finish(), true;
  const t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - t0) / ms);
    if (t === 1) return finish();
    step(easeInOut(t));
    fly.raf = requestAnimationFrame(tick);
  };
  step(0);
  fly.raf = requestAnimationFrame(tick);
  return true;
}

// Called on every (non-sweep) render of the rolling chart. table: aggregate.dailyTable for the shown
// artists; pins: {has, toggle, hide} for the chart's pinned artists; names/slots/hasOther: the chart's artists and
// their palette slots; plays: name -> plays over the period; lo/hi: the period's first and last day; noun: what the
// names are ({ one, many }, artists by default).
export function updateMix(next) {
  ctx = next;
  const { table, names, slots, hasOther, lo, hi, hidden } = ctx;
  const range = rangeHours(table, lo, hi);
  // Deselected artists have no share of the bar, and the rest fill it
  const hours = range.hours.map((h, i) => (hidden.has(names[i]) ? 0 : h));
  const total = hours.reduce((a, b) => a + b, 0);
  const bar = $("mix-bar");

  $("mix-sub").textContent = `${ctx.periodLabel} · ${fmtDay(lo)} – ${fmtDay(hi)}`;
  // Without "Everyone else" the bar only counts the artists shown
  $("mix-total-label").textContent = hasOther ? "Total listening" : `Shown ${ctx.noun?.many ?? "artists"}`;
  const totalEl = $("mix-total");
  if (total) tweenNumber(totalEl, total, { format: fmtHours, ms: follow().ms, ease: follow().ease.js });
  else {
    cancelAnimationFrame(totalEl._raf);
    totalEl._num = 0;
    totalEl.textContent = "none";
  }
  bar.classList.toggle("empty", !total);
  bar.setAttribute("aria-label", `Listening mix: ${names.map((n, i) => `${shownName(n)} ${total ? Math.round((hours[i] / total) * 100) : 0}%`).join(", ")}`);

  const first = entries.size === 0;
  const tier = follow(); // (a drag of the period chases; anything else morphs)

  // Targets in the new order
  const target = new Map();
  let acc = 0;
  names.forEach((name, i) => {
    const w = total ? hours[i] / total : 0;
    target.set(name, { x: acc, w });
    acc += w;
  });

  // Whoever isn't shown any more collapses into the place of the next artist that stays
  const oldOrder = [...entries.values()].sort((a, b) => a.x - b.x);
  oldOrder.forEach((e, i) => {
    if (target.has(e.name)) return;
    e.leaving = true;
    const next = oldOrder.slice(i + 1).find((o) => target.has(o.name));
    e.to = { x: next ? target.get(next.name).x : 1, w: 0 };
  });

  const list = $("mix-list");
  list.classList.toggle("with-covers", !!ctx.cover && names.some((n) => ctx.cover(n)?.ids.length));
  list.classList.toggle("portraits", ctx.noun?.one === "artist"); // artists' photos are round, albums' covers square
  const rowsBefore = new Map([...entries].map(([n, e]) => [n, e.row.getBoundingClientRect()]));
  names.forEach((name, i) => {
    let e = entries.get(name);
    if (!e) {
      e = makeEntry(name);
      entries.set(name, e);
      bar.append(e.seg);
      const t = target.get(name);
      // grows from nothing where it will sit; everyone else comes in from the bar's right end (and leaves back to it)
      Object.assign(e, { x: hasOther && i === names.length - 1 && !first ? 1 : t.x, w: 0 });
    }
    e.leaving = false;
    e.from = { x: e.x, w: e.w };
    e.to = target.get(name);
    e.pinnable = !(hasOther && i === names.length - 1);
    const pinned = e.pinnable && ctx.pins.has(name);
    const color = hasOther && i === names.length - 1 ? "var(--other)" : `var(--series-${(slots?.[i] ?? i) + 1})`;
    e.seg.style.setProperty("--c", color);
    e.seg.classList.toggle("pinnable", e.pinnable);
    e.seg.classList.toggle("pinned", pinned);
    const off = hidden.has(name);
    e.off = off;
    e.seg.classList.toggle("off", off);
    tweenNumber(e.hoursEl, hours[i], { format: fmtHours, ms: tier.ms, ease: tier.ease.js });
    const other = hasOther && i === names.length - 1;
    e.rowName.textContent = other ? shownName(name) : ctx.title?.(name) ?? name; // from the user's files
    e.rowBy.textContent = other ? "" : ctx.by?.(name) ?? "";
    const by = e.rowBy.textContent ? ` ${e.rowBy.textContent}` : "";
    showCover(e, other ? undefined : ctx.cover?.(name));
    e.row.style.setProperty("--c", color);
    e.row.classList.toggle("pinnable", e.pinnable);
    e.row.classList.toggle("pinned", pinned);
    e.row.classList.toggle("off", off);
    e.card.tabIndex = e.pinnable ? 0 : -1;
    e.card.setAttribute("role", "button");
    e.tab.disabled = !e.pinnable; // everyone else is shown or hidden from the period bar's key
    e.tab.title = off ? `Show ${e.rowName.textContent}` : `Hide ${e.rowName.textContent}`;
    e.tab.setAttribute("aria-label", e.tab.title);
    e.tab.setAttribute("aria-pressed", !off);
    const share = e.to.w;
    const pct = `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`, action = pinned ? "Click to unpin" : e.pinnable ? "Click to pin" : "";
    e.card.title = off ? "" : `${action ? action + " · " : ""}${e.rowName.textContent}${by} · ${pct} · ${fmtHours(hours[i])}`;
    const n = ctx.plays?.get(name);
    e.tip = off ? null : tipHead(color, esc(e.rowName.textContent)) + (by ? tipMuted(esc(by.trim())) : "") +
      `<div>${pct} · ${fmtHours(hours[i])}${n != null ? ` · ${n.toLocaleString()} ${n === 1 ? "play" : "plays"}` : ""}</div>` + (action ? tipMuted(action) : "");
  });
  for (const e of entries.values()) if (e.leaving) { e.from = { x: e.x, w: e.w }; e.row.remove(); }
  list.replaceChildren(...names.map((n) => entries.get(n).row));
  flip(rowsBefore, new Map(names.map((n) => [n, entries.get(n).row])), { ms: tier.ms, easing: tier.ease.css });

  if (first) {
    for (const e of entries.values()) { e.x = e.to.x; e.w = e.to.w; e.from = e.to; }
    place();
  } else glide();
  dim();
  // Clicking to pin re-renders the chart, which drops its hover; while the pointer is still here, light them again
  if (under && names.includes(under) && focusName !== under) hover(under);
}

// A row's cover: at once when it's known, otherwise asked for once the bar holds still (a drag redraws the bar
// every ~90 ms, and the covers of whatever it passes over aren't worth fetching)
const COVER_WAIT_MS = 250;
function showCover(e, id) {
  if (id === e.coverId) return;
  e.coverId = id;
  clearTimeout(e.coverTimer);
  if (!id) return void fadeCover(e, null);
  const put = (url) => e.coverId === id && fadeCover(e, url);
  const known = knownCover(id);
  if (known !== undefined) return put(known);
  // Not known yet: the one showing isn't this item's, so it goes rather than stand in while this is looked up
  fadeCover(e, null);
  e.coverTimer = setTimeout(() => coverFor(id, { soon: true }).then(put), COVER_WAIT_MS);
}

// A new picture fades in over the one on screen (a genre's changes with the period), which leaves once it's
// covered; no picture fades the one on screen out to the color square. One still loading is dropped when another
// is asked for, so a quick back-and-forth never blanks what's showing.
function fadeCover(e, url) {
  const imgs = [...e.art.querySelectorAll("img")];
  const onScreen = imgs.findLast((i) => i.classList.contains("shown"));
  for (const i of imgs) if (i !== onScreen) i.remove();
  if (onScreen && onScreen.src === url) return void (e.img = onScreen);
  if (!url) {
    e.img = null;
    if (onScreen) {
      onScreen.classList.remove("shown");
      setTimeout(() => onScreen.remove(), dur(ENTER_MS));
    }
    return;
  }
  const img = new Image();
  img.alt = "";
  img.decoding = "async";
  img.addEventListener("load", () => {
    if (e.img !== img) return;
    img.classList.add("shown");
    // The one beneath stays until this one is fully in
    if (onScreen) setTimeout(() => onScreen.remove(), dur(ENTER_MS));
  });
  // A picture that won't load is no picture
  img.addEventListener("error", () => e.img === img && fadeCover(e, null));
  img.src = url;
  e.art.append(img);
  e.img = img;
}

// Pinned artists and the hovered one stay lit and the rest dim (nobody dims while there's neither). A hover
// lights one more artist; it never dims a pinned one.
let focusName = null;
function dim() {
  const focus = focusName == null ? undefined : entries.get(focusName);
  // A pinned artist with no listening in the period isn't drawn, so it dims nobody. The pins are read live: a pin
  // re-renders the chart, which clears its hover before this bar is told about the new pin
  const pinned = (e) => e.pinnable && ctx.pins.has(e.name) && e.to?.w > 0;
  const anyPin = [...entries.values()].some(pinned);
  const any = !!focus || anyPin;
  for (const e of entries.values()) {
    const lit = !any || e === focus || pinned(e);
    // Only a hover lighting anyone dims the rest less (the hover/pin rule)
    for (const el of [e.seg, e.row]) {
      el.classList.toggle("dim", !lit);
      el.classList.toggle("glance", !lit && !anyPin);
    }
  }
}

// Light one artist's segment (and dim the rest), from a hover anywhere on the page; null clears
export function highlightMix(name) {
  // A re-render clearing the hover doesn't unlight the one the pointer is still on (updateMix lights them again)
  if (name == null && under && entries.has(under)) name = under;
  focusName = ctx ? name : null;
  for (const e of entries.values()) {
    e.seg.classList.toggle("focus", e.name === focusName);
    e.row.classList.toggle("focus", e.name === focusName);
  }
  dim();
}

export function setupMix(onHover) {
  hover = onHover;
  new ResizeObserver(() => !raf && place()).observe($("mix-bar"));
}
