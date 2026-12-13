// The landing page's backdrop: a grid of faint ASCII dots, like a speaker's grille, that sound waves ripple across.
// The pointer sends a ring out on every beat while it moves (BEAT_MS, 120 bpm), with a soft glow under it that swells
// on the beat; a press sends a stronger one, and the Time Machine sends one from each month it picks, louder for a
// month with more listening (pulse). Where a ring passes, the dots step up a ramp of characters and brighten.
// It draws only while something moves, from glyphs drawn once per color into a small atlas. Its ink follows the
// theme, easing over --motion-theme like the page's own colors. Under reduced motion it's a still grid.
import { mix } from "./colors.js";
import { dur } from "./motion.js";

const CELL = 15; // px between dots
const RAMP = ["·", "·", ":", "-", "=", "+", "*", "#"];
const REST = 0.2, PEAK = 0.75; // the dots' opacity at rest and lit
const BEAT_MS = 500;
const SPEED = 0.32; // px a ring travels per ms
const LIFE_MS = 2000; // a ring's life
const WIDTH = 26; // a ring's half-thickness, px
const GLOW = 70; // the glow's radius under the pointer, px
const IDLE_MS = 1400; // the glow fades this long after the pointer stops
const THEME_MS = 350; // --motion-theme
const reduced = () => !dur(1);

let canvas, ctx, atlas, home;
let cols = 0, rows = 0, dpr = 1, glyphW = 0, glyphH = 0;
const rings = [];
let ptr = null; // { x, y, moved: last move time }
let lastBeat = 0;
let raf = 0;
let ink = null, inkFrom = null, inkTo = null, inkT0 = 0;

const readInk = () => getComputedStyle(document.body).getPropertyValue("--text-secondary").trim();

function buildAtlas(color) {
  const fs = Math.round(12 * dpr);
  glyphW = Math.ceil(CELL * dpr);
  glyphH = Math.ceil(CELL * dpr);
  atlas = Object.assign(atlas ?? document.createElement("canvas"), { width: glyphW * RAMP.length, height: glyphH });
  const g = atlas.getContext("2d");
  g.clearRect(0, 0, atlas.width, atlas.height);
  g.fillStyle = color;
  g.font = `${fs}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  RAMP.forEach((ch, i) => g.fillText(ch, i * glyphW + glyphW / 2, glyphH / 2));
}

function resize() {
  dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  cols = Math.ceil(innerWidth / CELL) + 1;
  rows = Math.ceil(innerHeight / CELL) + 1;
  buildAtlas(ink);
  draw(performance.now());
}

const live = () => !home.hidden && home.offsetParent !== null;

// How lit each spot is: every ring at its radius, and the glow under the pointer
function draw(now) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (let i = rings.length - 1; i >= 0; i--) if (now - rings[i].t0 > LIFE_MS) rings.splice(i, 1);
  const rs = rings.map((r) => {
    const age = (now - r.t0) / LIFE_MS;
    return { x: r.x, y: r.y, rad: (now - r.t0) * SPEED, amp: r.amp * (1 - age) * (1 - age) };
  });
  let glow = 0;
  if (ptr) {
    const still = now - ptr.moved;
    const beat = Math.exp(-((now - lastBeat) / 160));
    glow = Math.max(0, 1 - still / IDLE_MS) * (0.35 + 0.35 * beat);
  }
  const g2 = 2 * GLOW * GLOW;
  for (let r = 0; r < rows; r++) {
    const y = r * CELL + CELL / 2;
    for (let c = 0; c < cols; c++) {
      const x = c * CELL + CELL / 2;
      let v = 0;
      for (const ring of rs) {
        const d = Math.hypot(x - ring.x, y - ring.y) - ring.rad;
        if (d > -2 * WIDTH && d < 2 * WIDTH) v += ring.amp * Math.exp(-(d * d) / (WIDTH * WIDTH));
      }
      if (glow) {
        const dx = x - ptr.x, dy = y - ptr.y;
        v += glow * Math.exp(-(dx * dx + dy * dy) / g2);
      }
      v = Math.min(1, v);
      const lvl = Math.min(RAMP.length - 1, Math.floor(v * RAMP.length));
      ctx.globalAlpha = REST + (PEAK - REST) * v;
      ctx.drawImage(atlas, lvl * glyphW, 0, glyphW, glyphH, Math.round((x - CELL / 2) * dpr), Math.round((y - CELL / 2) * dpr), glyphW, glyphH);
    }
  }
  ctx.globalAlpha = 1;
}

function frame(now) {
  raf = 0;
  if (!live()) return;
  if (inkTo) {
    const t = Math.min(1, (now - inkT0) / dur(THEME_MS) || 1);
    ink = mix(inkFrom, inkTo, t);
    buildAtlas(ink);
    if (t === 1) inkTo = null;
  }
  // A beat: a ring from the pointer, if it moved since the last
  if (ptr && now - lastBeat >= BEAT_MS) {
    if (ptr.moved > lastBeat) rings.push({ x: ptr.x, y: ptr.y, t0: now, amp: 0.45 });
    lastBeat = now;
  }
  draw(now);
  const moving = rings.length || inkTo || (ptr && now - ptr.moved < IDLE_MS);
  if (moving) raf = requestAnimationFrame(frame);
}
const wake = () => { if (!raf && !reduced() && live()) raf = requestAnimationFrame(frame); };

// A ring from a point on the page (client coordinates), amp 0..1
export function pulse(x, y, amp) {
  if (!canvas || reduced()) return;
  rings.push({ x, y, t0: performance.now(), amp });
  if (rings.length > 14) rings.shift();
  wake();
}

export function startField(landing) {
  home = landing;
  canvas = document.createElement("canvas");
  canvas.className = "tm-field";
  canvas.setAttribute("aria-hidden", "true");
  landing.prepend(canvas);
  ctx = canvas.getContext("2d");
  ink = readInk();
  resize();
  addEventListener("resize", resize);
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !live()) return;
    ptr = { x: e.clientX, y: e.clientY, moved: performance.now() };
    wake();
  }, { passive: true });
  // (a press on the strip pulses from the month it picks instead, landing.js)
  addEventListener("pointerdown", (e) => { if (live() && !e.target.closest?.(".tm-strip")) pulse(e.clientX, e.clientY, 0.8); }, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => { if (ptr) ptr.moved = Math.min(ptr.moved, performance.now() - IDLE_MS / 2); });
  // The theme or palette flipped: ease the ink to the new color
  const recolor = () => {
    const to = readInk();
    if (!to || to === (inkTo ?? ink)) return;
    if (!dur(THEME_MS) || !live()) {
      ink = to;
      inkTo = null;
      buildAtlas(ink);
      draw(performance.now());
      return;
    }
    inkFrom = ink;
    inkTo = to;
    inkT0 = performance.now();
    wake();
  };
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  // (back on the landing page after "Use my own data": the window may have changed size)
  new MutationObserver(() => live() && resize()).observe(landing, { attributes: true, attributeFilter: ["hidden"] });
}
