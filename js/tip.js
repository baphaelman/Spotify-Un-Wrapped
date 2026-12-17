// The page's own hover card (.canvas-tip in style.css), for graphs drawn outside ECharts (every.js) and the mix bar's
// segments (mix.js): one for the page, beside the pointer and kept under the sticky bar. Callers escape what they put
// in it (esc, format.js).

let tipEl = null;
export function showTip(html, x, y) {
  if (!tipEl) {
    tipEl = Object.assign(document.createElement("div"), { className: "canvas-tip" });
    document.body.append(tipEl);
  }
  tipEl.innerHTML = html;
  tipEl.classList.add("on");
  const GAP = 16, EDGE = 8;
  const { width: w, height: h } = tipEl.getBoundingClientRect();
  const bar = document.querySelector(".filters.sticky")?.getBoundingClientRect().bottom ?? 0;
  let left = x + GAP;
  if (left + w > innerWidth - EDGE) left = x - GAP - w;
  let top = y + GAP;
  if (top + h > innerHeight - EDGE) top = y - GAP - h;
  top = Math.max(Math.max(0, bar) + EDGE, top);
  tipEl.style.transform = `translate(${Math.max(EDGE, left)}px, ${top}px)`;
}
export const hideTip = () => tipEl?.classList.remove("on");

// Its first line: a swatch of the item's color, then its name (already escaped)
export const tipHead = (color, html) =>
  `<div style="display:flex;align-items:center;gap:8px"><span style="width:12px;height:4px;background:${color};border-radius:1px;flex:none"></span><b>${html}</b></div>`;
export const tipMuted = (s) => `<div class="muted">${s}</div>`;
