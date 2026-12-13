// The open graph's share menu, in the gallery's header (gallery.js): the card as a picture with its period and the
// site's name under it, a share card (card.js), or the address, which opens this graph as it is now (link.js).
// The picture is the card as drawn on screen, by html-to-image (loaded on first use): most graphs aren't only an
// ECharts canvas, so there's no one chart to export.
import { state } from "./state.js";
import { fmtDay } from "./format.js";
import { tokens } from "./colors.js";
import { writeLink } from "./link.js";
import { openCardMaker } from "./card.js";

const LIB = "https://cdnjs.cloudflare.com/ajax/libs/html-to-image/1.11.11/html-to-image.min.js";
// Its hash, as cdnjs publishes it: a changed copy doesn't run (index.html's scripts carry theirs)
const LIB_SRI = "sha512-7tWCgq9tTYS/QkGVyKrtLpqAoMV9XIUxoou+sPUypsaZx56cYR/qio84fPK9EvJJtKvJEwt7vkn6je5UVzGevw==";
const SCALE = 2, PAD = 24, FOOT = 40; // (css px: the margin around the card, and the footer's height)
const SITE = "Spotify (Un)Wrapped", LOGO = 18; // (the logo beside it, css px)
// A picture that can't be fetched (an artist's, from a server that won't share it) draws as nothing
const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

const wrap = document.querySelector(".gal-share");
const button = wrap.querySelector(".gal-share-button"), menu = wrap.querySelector(".gal-share-menu");
const openCard = () => document.querySelector(".gal-open > .card");
const slug = () => location.hash.slice(1) || "graph";

let lib = null;
function loadLib() {
  return (lib ??= new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement("script"), { src: LIB, integrity: LIB_SRI, crossOrigin: "anonymous", referrerPolicy: "no-referrer" });
    s.onload = () => resolve(window.htmlToImage);
    s.onerror = () => {
      lib = null;
      reject(new Error("couldn't load html-to-image"));
    };
    document.head.append(s);
  }));
}

// The page's fonts, fetched and inlined once for every picture after the first
let fonts = null;
const fontCSS = async (card) => (fonts ??= (await loadLib()).getFontEmbedCSS(card).catch(() => ""));

// The card open and at rest: in a flight (the graph closing as the picture's made) a copy would carry its moves
const still = (card) => openCard() === card && !!card.closest(".gallery.open");

// The picture, or null if the graph stopped being open and at rest while it was made
async function picture(card) {
  const { toCanvas } = await loadLib();
  const fontEmbedCSS = await fontCSS(card);
  if (!still(card)) return null;
  const t = tokens(), page = getComputedStyle(document.body).getPropertyValue("--page").trim();
  // (a slider's look is its thumb's pseudo-element, which a copy doesn't keep: drawn, it's the browser's own blue knob.
  // Its label and value stay)
  const shot = await toCanvas(card, {
    pixelRatio: SCALE, backgroundColor: t.surface, imagePlaceholder: BLANK, fontEmbedCSS,
    filter: (n) => !(n instanceof HTMLInputElement && n.type === "range"),
  });
  if (!still(card)) return null;
  const out = document.createElement("canvas");
  out.width = shot.width + 2 * PAD * SCALE;
  out.height = shot.height + (PAD + FOOT) * SCALE;
  const g = out.getContext("2d");
  g.fillStyle = page || t.surface;
  g.fillRect(0, 0, out.width, out.height);
  g.drawImage(shot, PAD * SCALE, PAD * SCALE);
  // The footer: the period at the left, the site's name at the right
  const y = shot.height + (PAD + FOOT / 2) * SCALE;
  const font = getComputedStyle(document.body).fontFamily;
  g.textBaseline = "middle";
  g.font = `400 ${13 * SCALE}px ${font}`;
  g.fillStyle = t.secondary;
  g.fillText(`${fmtDay(state.range.lo)} – ${fmtDay(state.range.hi)}`, PAD * SCALE, y);
  g.font = `600 ${13 * SCALE}px ${font}`;
  g.fillStyle = t.primary;
  g.textAlign = "right";
  g.fillText(SITE, out.width - PAD * SCALE, y);
  const logo = await logoImage(LOGO * SCALE);
  if (logo) g.drawImage(logo, out.width - PAD * SCALE - g.measureText(SITE).width - (LOGO + 7) * SCALE, y - LOGO * SCALE / 2);
  return new Promise((resolve) => out.toBlob(resolve, "image/png"));
}

// The logo, beside the site's name: the header's, with its colours written in (as a picture it can't read the page's CSS)
function logoImage(px) {
  const live = document.querySelector(".topbar .logo");
  if (!live) return Promise.resolve(null);
  const copy = live.cloneNode(true), from = live.querySelectorAll("path");
  copy.querySelectorAll("path").forEach((p, i) => {
    const cs = getComputedStyle(from[i]);
    p.setAttribute("fill", cs.fill);
    p.setAttribute("stroke", cs.stroke);
  });
  copy.setAttribute("width", px);
  copy.setAttribute("height", px);
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(copy));
  return img.decode().then(() => img, () => null);
}

function save(blob, name) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- The menu ----------

function openMenu() {
  if (openCard()) fontCSS(openCard()); // (the first picture's slow part, started while the reader picks)
  menu.hidden = false;
  button.setAttribute("aria-expanded", "true");
  menu.querySelector(".controls-item")?.focus({ preventScroll: true });
}
function closeMenu(refocus = false) {
  if (menu.hidden) return;
  menu.hidden = true;
  button.setAttribute("aria-expanded", "false");
  if (refocus) button.focus();
}
button.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu()));
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".gal-share")) closeMenu();
});
menu.addEventListener("keydown", (e) => {
  const items = [...menu.querySelectorAll(".controls-item")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape") {
    e.preventDefault(); // (only the menu: the gallery leaves the open graph be)
    closeMenu(true);
  } else if (e.key === "Tab") closeMenu();
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
  }
});

// An item says how it went for a moment, then the menu closes
function report(item, text, ms = 1200) {
  item.textContent = text;
  setTimeout(() => {
    item.textContent = item.dataset.label;
    item.disabled = false;
    closeMenu();
  }, ms);
}

for (const item of menu.querySelectorAll(".controls-item")) item.dataset.label = item.textContent;

menu.querySelector('[data-act="image"]').addEventListener("click", async (e) => {
  const item = e.currentTarget, card = openCard(), name = `unwrapped-${slug()}.png`; // (named now: ‹ › may move on)
  if (!card || item.disabled) return;
  item.disabled = true;
  item.textContent = "Making the image…";
  try {
    const blob = await picture(card);
    if (!blob) return report(item, item.dataset.label, 0);
    save(blob, name);
    report(item, "Downloaded ✓");
  } catch (err) {
    console.error(err);
    report(item, "Couldn't make the image", 2000);
  }
});

menu.querySelector('[data-act="link"]').addEventListener("click", async (e) => {
  const item = e.currentTarget;
  writeLink(true);
  try {
    await navigator.clipboard.writeText(location.href);
    report(item, "Link copied ✓");
  } catch {
    closeMenu();
    prompt("Copy this link:", location.href);
  }
});

menu.querySelector('[data-act="card"]').addEventListener("click", () => {
  closeMenu();
  openCardMaker();
});

// A note for a link made from someone's own data: it opens in this view only on that data
export function syncShare() {
  menu.querySelector(".gal-share-note").textContent = state.sample
    ? "The link opens the sample data as you see it now."
    : "The link opens this graph in this view, on whoever's data opens it.";
}
