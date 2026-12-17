// Ranked list with inline bars: every value is readable without hovering.
// rows: [{ name, detail, value, frac, tag?, muted?, key? }]. Names come from user files, so textContent only.
// Rows are matched across renders by `key` (default: the name): one that stays glides to its new rank while
// its bar and number tween, and one that is new rises in with its bar growing from nothing.

import { MORPH_MS, STAGGER_MS, STAGGER_MAX_MS, EASE_IN_OUT, dur, flip, tweenNumber } from "./motion.js";
import { follow } from "./state.js";

// A value's leading number ("1,204 plays", "3.5 h"), so it can count to its next value. Whole numbers are grouped in
// the reader's locale ("1.204" in German, "1 204" in French) and decimals have one digit (format.js), so a separator
// followed by three digits is a group and one followed by fewer is the decimal point, whichever character each is
const countOf = (text) => {
  const m = /^(\d+(?:[^\d ]\d{3}(?!\d))*)(?:([.,])(\d{1,2})(?!\d))?(.*)$/.exec(text);
  if (!m) return null;
  return { n: +(m[1].replace(/\D/g, "") + (m[3] ? "." + m[3] : "")), dec: m[3]?.length ?? 0, point: m[2], suffix: m[4] };
};
// Written back as it was read: the whole part grouped as the locale does, the decimals after the same point
const formatCount = ({ dec, point, suffix }) => (n) => {
  const [whole, frac] = n.toFixed(dec).split(".");
  return (+whole).toLocaleString() + (dec ? point + frac : "") + suffix;
};

const MAX_FADING = 120;
// How wide a row's bar is on screen right now, as a share of its full width: partway through its animation that's
// between where it started and where it is going (the animation's own eased progress), once it's done, where it went
const shownFrac = (li) => {
  const p = li._barAnim?.effect?.getComputedTiming().progress;
  return p == null ? li._frac : li._from + (li._frac - li._from) * p;
};

// tier: { ms, ease } the rows move on (state.js follow: a drag of the period window chases, anything else morphs).
// Every move starts from what is on screen: a bar and a number interrupted by the next render carry on from where
// they got to, not from where they were heading. A row that drops out stays where it was and fades, so it never
// vanishes in one frame (the ol is positioned, style.css .toplist).
export function renderList(ol, rows, tier = follow()) {
  const old = new Map([...ol.children].filter((li) => li._key != null && !li._leaving).map((li) => [li._key, li]));
  const before = new Map([...old].map(([k, li]) => [k, li.getBoundingClientRect()]));
  const fading = [...ol.children].filter((li) => li._leaving);
  const total = dur(tier.ms);
  const els = new Map();
  const lis = rows.map((r, i) => {
    const li = makeRow(r, i);
    if (!els.has(li._key)) els.set(li._key, li);

    const was = old.get(li._key);
    if (total) {
      li._from = was ? shownFrac(was) : 0;
      li._barAnim = li._bar.animate([{ width: `${li._from * 100}%` }, { width: `${li._frac * 100}%` }], {
        duration: total, delay: was ? 0 : Math.min(i * STAGGER_MS, STAGGER_MAX_MS), easing: tier.ease.css, fill: "backwards",
      });
      if (was?._count && li._count && was._count.suffix === li._count.suffix) {
        const from = was._val._num ?? was._count.n;
        cancelAnimationFrame(was._val._raf);
        tweenNumber(li._val, li._count.n, { from, format: formatCount(li._count), ms: tier.ms, ease: tier.ease.js });
      }
    }
    return li;
  });
  const box = ol.getBoundingClientRect();
  const leavers = [...old].filter(([k]) => !els.has(k)).map(([k, li]) => {
    const r = before.get(k), o = getComputedStyle(li).opacity;
    li.getAnimations().forEach((a) => a.cancel()); // (a glide in flight: the row's place is its place on screen now)
    cancelAnimationFrame(li._val._raf);
    li._leaving = true;
    Object.assign(li.style, { position: "absolute", margin: "0", left: `${r.left - box.left}px`, top: `${r.top - box.top}px`, width: `${r.width}px`, pointerEvents: "none" });
    if (total) li.animate({ opacity: [o, 0] }, { duration: total, easing: tier.ease.css, fill: "forwards" }).finished.then(() => li.remove(), () => {});
    return li;
  });
  const keep = fading.slice(Math.max(0, fading.length + leavers.length - MAX_FADING)); // (a long drag never piles up more than this)
  ol.replaceChildren(...lis, ...keep, ...(total ? leavers : []));
  flip(before, els, { ms: tier.ms, easing: tier.ease.css });
}

// Adds rows to the end of a list (the next chunk of a long one): they rise in, staggered, their bars growing
export function appendList(ol, rows, start = ol.children.length) {
  const els = new Map();
  const lis = rows.map((r, i) => {
    const li = makeRow(r, start + i);
    els.set(li._key + "\u0000" + (start + i), li);
    const total = dur(MORPH_MS);
    if (total) {
      li._bar.animate([{ width: "0%" }, { width: `${li._frac * 100}%` }], {
        duration: total, delay: Math.min(i * STAGGER_MS, STAGGER_MAX_MS), easing: EASE_IN_OUT.css, fill: "backwards",
      });
    }
    return li;
  });
  ol.append(...lis);
  flip(new Map(), els);
}

function makeRow(r, i) {
  const li = document.createElement("li");
  const rank = document.createElement("span");
  rank.className = "rank";
  rank.textContent = i + 1;
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = r.name;
  name.title = r.detail ? `${r.name} — ${r.detail}` : r.name;
  if (r.tag) {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = r.tag;
    name.append(tag);
  }
  if (r.detail) {
    const small = document.createElement("small");
    small.textContent = r.detail;
    name.append(small);
  }
  const val = document.createElement("span");
  val.className = "val";
  val.textContent = r.value;
  const bar = document.createElement("span");
  bar.className = "bar" + (r.muted ? " muted-bar" : "");
  const frac = Math.max(0, Math.min(1, r.frac));
  bar.style.width = `${frac * 100}%`;
  if (r.color) li.style.setProperty("--c", r.color); // on the row, so a hover tint can use it too
  li.append(rank, name, val, bar);
  li._key = r.key ?? r.name;
  li._frac = frac;
  li._count = countOf(r.value);
  li._bar = bar;
  li._val = val;
  return li;
}

// Stat tiles: [{ label, value, sub, hero? }]. The same tiles are kept between renders, and numbers count to
// their new value.
export function renderTiles(el, tiles) {
  const reuse = el.children.length === tiles.length;
  if (!reuse) el.replaceChildren(...tiles.map(() => document.createElement("div")));
  tiles.forEach((t, i) => {
    const tile = el.children[i];
    tile.className = "stat" + (t.hero ? " hero" : "");
    if (!tile.children.length) {
      for (const cls of ["label", "value", "sub"]) {
        const d = document.createElement("div");
        d.className = cls;
        tile.append(d);
      }
    }
    const [label, value, sub] = tile.children;
    label.textContent = t.label ?? "";
    sub.textContent = t.sub ?? "";
    const text = t.value ?? "";
    const count = countOf(text);
    if (count && !count.suffix && !count.dec) {
      tweenNumber(value, count.n, { from: reuse ? undefined : 0 });
    } else {
      cancelAnimationFrame(value._raf);
      value._num = undefined;
      value.textContent = text;
    }
  });
}
