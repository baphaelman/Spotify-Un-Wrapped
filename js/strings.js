// The landing page's backdrop: six faint strings stretched across the window. Moving the pointer across one plucks
// it where it crossed, harder for a faster stroke, and it rings out: a small wave simulation per string (fixed ends,
// damped, the lower strings slacker so they swing slower, like a guitar's), drawn as a smooth line. While it rings it
// brightens and takes on its own color, from the site's series colors by pitch (warm low strings, cool high ones),
// following the swing's envelope rather than the swing itself, so it fades steadily instead of flickering. It draws
// only while a string moves; under reduced motion the strings stay still.
import { mix } from "./colors.js";
import { dur } from "./motion.js";

const COUNT = 6;
const POINTS = 48; // per string, ends included
const STEPS = 6; // simulation steps per frame
const DAMP = 0.997, SMOOTH = 0.04; // per step: overall decay, and the extra decay of sharp kinks
const REST = 0.18, LIT = 0.32; // the strings' opacity at rest, and added at full swing
const TINT = 0.75; // how far a string at full swing takes on its color
const SWING = 5; // px of swing that counts as full, and the most a pluck pulls
const HOLD = 0.965; // per frame, how slowly the envelope falls after a peak
// Each string's color, lowest first: a series slot, so a picked palette recolors them
const SLOTS = [8, 2, 4, 3, 9, 1];
const THEME_MS = 350; // --motion-theme
const reduced = () => !dur(1);

let canvas, ctx, home, W = 0, H = 0, dpr = 1;
let strings = [];
let prev = null;
let raf = 0;
let ink = null, inkFrom = null, inkTo = null, inkT0 = 0;
let hues = [];

const readInk = () => getComputedStyle(document.body).getPropertyValue("--text-secondary").trim();
const readHues = () => {
  const css = getComputedStyle(document.body);
  hues = SLOTS.map((n) => css.getPropertyValue(`--series-${n}`).trim());
};
const live = () => !home.hidden && home.offsetParent !== null;
// Spread through the middle of the window, lowest string first; each one tauter than the one below
const layout = () => {
  strings = Array.from({ length: COUNT }, (_, i) => ({
    y: H * (0.2 + (0.62 * (COUNT - 1 - i)) / (COUNT - 1)),
    k: 0.16 + 0.06 * i,
    u: new Float32Array(POINTS),
    v: new Float32Array(POINTS),
    env: 0, // the swing's envelope, px
  }));
};

function resize() {
  dpr = Math.min(2, devicePixelRatio || 1);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  layout();
  draw();
}

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.lineWidth = 1.25;
  const dx = W / (POINTS - 1);
  strings.forEach((s, n) => {
    const lit = Math.min(1, s.env / SWING);
    ctx.strokeStyle = lit && hues[n] ? mix(ink, hues[n], TINT * Math.sqrt(lit)) : ink;
    ctx.globalAlpha = REST + LIT * lit;
    ctx.beginPath();
    ctx.moveTo(0, s.y);
    // A smooth curve through the points: quadratic segments between their midpoints
    for (let i = 1; i < POINTS - 1; i++) ctx.quadraticCurveTo(i * dx, s.y + s.u[i], (i + 0.5) * dx, s.y + (s.u[i] + s.u[i + 1]) / 2);
    ctx.lineTo(W, s.y);
    ctx.stroke();
  });
  ctx.globalAlpha = 1;
}

// One frame of every string: true while any still moves
function step() {
  let moving = false;
  for (const s of strings) {
    const { u, v, k } = s;
    for (let n = 0; n < STEPS; n++) {
      for (let i = 1; i < POINTS - 1; i++) v[i] = (v[i] + k * (u[i - 1] - 2 * u[i] + u[i + 1]) + SMOOTH * (v[i - 1] - 2 * v[i] + v[i + 1])) * DAMP;
      for (let i = 1; i < POINTS - 1; i++) u[i] += v[i];
    }
    let peak = 0;
    for (let i = 0; i < POINTS; i++) peak = Math.max(peak, Math.abs(u[i]));
    s.env = Math.max(peak, s.env * HOLD);
    if (s.env > 0.03) moving = true;
    else u.fill(0), v.fill(0), (s.env = 0);
  }
  return moving;
}

function frame(now) {
  raf = 0;
  if (!live()) return;
  if (inkTo) {
    const t = Math.min(1, (now - inkT0) / THEME_MS);
    ink = mix(inkFrom, inkTo, t);
    if (t === 1) inkTo = null;
  }
  const moving = step();
  draw();
  if (moving || inkTo) raf = requestAnimationFrame(frame);
}
const wake = () => { if (!raf && live()) raf = requestAnimationFrame(frame); };

// Pulled aside at x by amp px and let go: a triangle from both ends to the pluck point
function pluck(s, x, amp) {
  const at = Math.max(1, Math.min(POINTS - 2, Math.round((x / W) * (POINTS - 1))));
  for (let i = 1; i < POINTS - 1; i++) s.u[i] += amp * (i <= at ? i / at : (POINTS - 1 - i) / (POINTS - 1 - at));
}

export function startStrings(landing) {
  home = landing;
  canvas = document.createElement("canvas");
  canvas.className = "tm-strings";
  canvas.setAttribute("aria-hidden", "true");
  landing.prepend(canvas);
  ctx = canvas.getContext("2d");
  ink = readInk();
  readHues();
  resize();
  addEventListener("resize", resize);
  addEventListener("pointermove", (e) => {
    const p = { x: e.clientX, y: e.clientY };
    const was = prev;
    prev = p;
    if (!was || reduced() || !live()) return;
    for (const s of strings) {
      if ((was.y - s.y) * (p.y - s.y) >= 0) continue;
      const f = (s.y - was.y) / (p.y - was.y);
      const speed = Math.hypot(p.x - was.x, p.y - was.y);
      pluck(s, was.x + (p.x - was.x) * f, Math.sign(p.y - was.y) * Math.min(SWING, 1 + speed * 0.08));
      wake();
    }
  }, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => (prev = null));
  // The theme or palette flipped: ease the ink to the new color
  const recolor = new MutationObserver(() => {
    readHues();
    const to = readInk();
    if (!to || to === (inkTo ?? ink)) return;
    if (reduced() || !live()) {
      ink = to;
      inkTo = null;
      return draw();
    }
    inkFrom = ink;
    inkTo = to;
    inkT0 = performance.now();
    wake();
  });
  recolor.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  // (a picked palette sets the series colors on <body>)
  recolor.observe(document.body, { attributes: true, attributeFilter: ["style", "class"] });
  // (back on the landing page after "Use my own data": the window may have changed size)
  new MutationObserver(() => live() && resize()).observe(landing, { attributes: true, attributeFilter: ["hidden"] });
}
