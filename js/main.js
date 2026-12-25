import { parseFiles, filesFromDataTransfer } from "./parse.js";
import { combine, accountOnly, OtherListener } from "./merge.js";
import * as agg from "./aggregate.js";
import { fmtH, fmtDay } from "./format.js";
import { focusEvery } from "./every.js";
import { focusArtist, focusMonthly, focusClock, focusDiscovery, onFocusChange, onSelectionChange, hiddenIn, setHidden, currentZoom } from "./charts.js";
import { setBrushData, brushRange, glideBrushRange } from "./brush.js";
import { FADE_MS, MORPH_MS, EASE_IN_OUT } from "./motion.js";
import { setupMix, highlightMix, placeMix } from "./mix.js";
import { setupSkips, highlightSkips } from "./skips.js";
import { buildTunes, useTunes, tunesChanged, setTune, tune } from "./tune.js";
import { buildSummary, legacyKey } from "./summary.js";
import { renderCommunity } from "./community.js";
import * as api from "./api.js";
import { savePlays, loadPlays, clearPlays, deviceKey } from "./store.js";
import { forgetCovers } from "./covers.js";
import { askGenres } from "./genres.js";
import { $, state, startPan, onPan, noun, NOUN, START_WINDOW, RESIZES, extent, presetOf, shownPlays, hooks, otherLabel, MAX_PINS, look } from "./state.js";
import { keyedPlays } from "./views.js";
import "./theme.js"; // its controls wire themselves up
import { openFromHash, resetGallery } from "./gallery.js"; // (first: it moves the graph cards into the gallery's tiles before anything draws)
import { syncShare } from "./share.js"; // (after the gallery: its menu is in the gallery's header)
import { openCardMaker } from "./card.js";
import { paintThumbs, focusThumbs } from "./thumbs.js";
import { periodZoom, renderRollingChart, brushMorph, paintBrush, paintClock, clockNote, paintEvery, paintMonthly, paintDiscovery, FLOORS, renderMix, setBrushMorph, setBrushFocus, syncSplit } from "./rollingview.js";
import { paintFocus, paintArtistKey, closeResults } from "./key.js";
import { syncPeriod, setPeriod, setRange, panMs } from "./period.js";
import { readLink, writeLink, clearLink, wantsSample } from "./link.js";
import { closeHelp } from "./guide.js";
import { paintRanking } from "./ranking.js";
import { paintRankRace, focusRankRace } from "./rankrace.js";
import { paintRace, paintRate } from "./race.js";
import { loadSample } from "./sample.js";
import { setupLanding } from "./landing.js";
import { paintSunburst, focusSunburst } from "./sunburst.js";

// The modules under this one call these back through hooks (state.js)
Object.assign(hooks, { writeLink: () => writeLink(), renderAll, renderDependents, paintArtistKey, openPart, paintThumbs, paintSunburst: () => paintSunburst(), paintRankRace: () => paintRankRace() });
// The views parts were opened from, latest last: the back button returns to the latest, a step at a time, and
// picking a view from the tabs (or opening other data) forgets them
let viewTrail = [];

// ---------- Loading ----------

// frac (0..1): how far reading the files has got, shown as a bar under the words while they're read
function setStatus(msg, isError = false, frac = null) {
  $("status").textContent = msg;
  $("status").classList.toggle("error", isError);
  $("load-bar").hidden = frac === null;
  if (frac !== null) $("load-bar").style.setProperty("--frac", frac);
  // With a history open, the same words show in the settings, under "Add another export"
  $("add-status").textContent = msg;
  $("add-status").hidden = !msg;
  $("add-status").classList.toggle("error", isError);
}

// The remembered history opening, if there's one: files read meanwhile wait for it, to be added to it
let reopened = null;

// Files read with the reader's own history open are added to it (merge.js), so a newer export never loses the older one;
// from the landing page they start a new one
async function load(files) {
  if (!files.length) return;
  await reopened;
  const mine = state.raw && !state.sample;
  try {
    if (mine) openControls();
    setStatus("Reading files…", false, 0);
    const sources = await parseFiles(files, (msg, frac) => setStatus(msg, false, frac));
    const had = mine ? { plays: state.raw, key: state.oldKey ? null : state.key, left: state.left } : null;
    const all = combine(had, sources), { plays, left } = all;
    // (a full history remembered from before keys were saved stays without one until its own files are read again)
    const key = all.key ?? (accountOnly(plays) ? await deviceKey() : null);
    // The full bar shows before the graphs' first draw takes the page's thread
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await open(plays, false, key, left, had && nextPeriod());
    savePlays(plays, key, left);
    if (had) {
      openControls(); // (opening the history closed them)
      const more = plays.length - had.plays.length;
      setStatus((more > 0 ? `Added ${more.toLocaleString()} plays.` : "No new plays in those files.") + ` Your history runs to ${fmtDay(agg.dayIndex(plays[plays.length - 1].t))}.`);
    }
    // (a summary shared under the key this history had before moves to its new one)
    refreshShareState(had?.key && had.key !== state.key ? had.key : await legacyKey(plays));
  } catch (err) {
    console.error(err);
    setStatus(!(err instanceof OtherListener) ? err.message
      : mine ? "Those files look like someone else's listening, so they weren't added. To open them on their own, choose “Forget my data” first."
      : "Those files look like two different people's listening. Load one person's at a time.", true);
  }
}

// The period once another export is added: one that ran to the history's end still does (All time, a stretch of the
// same length, or the latest year), so the new plays show; any other stays. Asked before the new plays are in, it
// returns a function that picks it after
function nextPeriod() {
  const { lo, hi } = state.range, was = presetOf(state.range), atEnd = hi === extent().hi;
  return () => {
    const e = extent();
    if (was === "all") return e;
    if (!atEnd) return { lo, hi };
    return was ? null : { lo: Math.max(e.lo, lo + e.hi - hi), hi: e.hi }; // (null: showDashboard's latest year)
  };
}

// The page opens as the address left it (link.js): its view, period, artist count and pins, where this data has them
// key: the community key (summary.js), or none for data remembered before keys were saved, which keeps the old one;
// left: the ms of podcasts and audiobooks in the files (parse.js), which the graphs leave out; period: what picks the
// period in place of the address (nextPeriod)
async function open(plays, sample = false, key = null, left = null, period = null) {
  state.raw = plays;
  state.left = left;
  sayLeftOut(left, !sample && accountOnly(plays));
  state.sample = sample;
  const link = readLink();
  state.pinned = [];
  state.hidden = [];
  state.colorSlots = new Map();
  state.dims = new Map();
  state.dim = link.dim ?? "artist";
  setBack([]);
  $("window").value = START_WINDOW;
  if (link.n) $("n-artists").value = link.n;
  setHidden($("chart-rolling"), []);
  applyDim();
  // (a genre's names come once the genres are in, so its pins are kept as they are)
  const names = new Set(state.artists.map((a) => a.name));
  state.pinned = state.dim === "genre" ? link.pins : link.pins.filter((p) => names.has(p));
  state.key = sample ? null : key ?? (await legacyKey(plays));
  // Data remembered from before keys were saved has only the old key. It isn't shared from here (that put a second
  // summary beside the one its files share), only once the files are read again
  state.oldKey = !sample && !key;
  state.shared = null;
  setStatus("");
  syncSample();
  showDashboard(period ? period() : link.range);
  if (state.dim === "genre") startGenres();
}

// Keep the note about omitted audio next to the charts, separate from the feedback link. An account export's year
// looks like the whole history gone missing, so it says why, and how to get the rest
function sayLeftOut(left, yearOnly) {
  const h = (k) => (left?.[k] || 0) / 3.6e6;
  const parts = [["podcasts", h("podcast")], ["audiobooks", h("audiobook")]].filter(([, hours]) => hours >= 1 / 60);
  const what = parts.map(([w]) => w).join(" and ");
  const year = yearOnly ? "These files are Spotify’s “Account data”, which only holds the last year. For the rest, add an older export (Settings → Add another export), or ask Spotify for “Extended streaming history”. " : "";
  $("left-out").textContent = year + (parts.length
    ? `${what[0].toUpperCase() + what.slice(1)} aren't in these graphs (${parts.map(([, hours]) => fmtH(hours)).join(" and ")} in your files). `
    : "");
}

// The sample data: opened from the landing page, never saved on this device (so a visitor's own remembered plays
// stay as they were) and never shared
async function openSample() {
  try {
    setStatus("Loading the sample data…");
    await open(await loadSample(), true);
    renderShareState();
    delete document.documentElement.dataset.openingSample;
  } catch (err) {
    console.error(err);
    if (document.documentElement.hasAttribute("data-opening-sample")) {
      $("sample-start").querySelector("p").textContent = "Couldn’t open the sample dashboard.";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Try again";
      retry.onclick = () => location.reload();
      $("sample-start").prepend(retry);
      return;
    }
    setStatus(err.message, true);
  }
}
$("sample-open").addEventListener("click", openSample);
// The Time Machine's "Explore this month": the sample on that month, on "Inside your top…", as the address
// ?sample&from=…&to=…&pin=…#inside would open it, without a reload,
// with that stretch's top artist pinned. It lands inside a graph, so "‹ All graphs" rings twice to show the way out
async function explore(from, to, artist) {
  const q = new URLSearchParams({ from, to, pin: artist });
  history.replaceState(history.state, "", `${location.pathname}?sample&${q}#inside`);
  openFromHash();
  await openSample();
  const back = document.querySelector(".gal-back");
  back?.classList.add("nudge");
  back?.addEventListener("animationend", () => back.classList.remove("nudge"), { once: true });
}
let landingReady = false;
function ensureLanding() {
  if (landingReady) return;
  setupLanding({ explore });
  landingReady = true;
}

// Settings say whose data this is: the sample can't be shared, and leaving it forgets nothing
function syncSample() {
  syncShare();
  $("tab-you").textContent = state.sample ? "Sample stats" : "Your stats";
  $("share-preview").hidden = $("add-export").hidden = state.sample;
  $("reset").textContent = state.sample ? "Use my own data" : "Forget my data";
  $("reset").title = state.sample ? "Leave the sample data and load your own files" : "Forget the data remembered on this device and load new files";
}

// Returning visitor: reopen the data remembered on this device, or the sample data if the address asks for it
async function reopen() {
  const saved = await loadPlays();
  if (!saved || state.plays) return;
  await open(saved.plays, false, saved.key, saved.left);
  refreshShareState();
}
if (wantsSample()) openSample();
else {
  ensureLanding();
  reopened = reopen().catch(console.error);
}

const dz = $("dropzone");
dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
dz.addEventListener("dragleave", () => dz.classList.remove("over"));
dz.addEventListener("drop", async (e) => {
  e.preventDefault();
  dz.classList.remove("over");
  load(await filesFromDataTransfer(e.dataTransfer));
});
// Dropping anywhere on the landing page shouldn't navigate the browser to the file
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());
$("file-input").addEventListener("change", (e) => {
  const files = [...e.target.files];
  e.target.value = ""; // (so picking the same file again is heard)
  load(files);
});
$("add-export").addEventListener("click", () => $("file-input").click());
// Remembered plays from before the reasons were kept: reading the files again brings the skips and picks
$("skips-reread").addEventListener("click", () => $("file-input").click());
$("skips-other").addEventListener("change", () => state.mixArgs && renderMix(...state.mixArgs));
$("mix-other").addEventListener("change", () => state.mixArgs && renderMix(...state.mixArgs));

$("reset").addEventListener("click", async () => {
  if (!state.sample) {
    // Once the data's forgotten only reading the files again could remove a shared summary, so it can go now too
    if (state.shared && confirm("Also remove your listening summary from the community pool?")) {
      try {
        await api.deleteSummary(state.key);
      } catch (err) {
        console.error(err);
      }
    }
    clearPlays();
    forgetCovers();
  }
  const leaving = state.sample;
  state.sample = false;
  state.raw = state.plays = state.key = state.shared = null;
  state.pinned = [];
  state.artists = [];
  state.colorSlots = new Map();
  state.dims = new Map();
  setStatus("");
  clearLink();
  syncSample();
  showView("you");
  resetGallery();
  // Leaving the sample goes back to the reader's own history, if this device remembers one
  if (leaving) reopened = reopen().catch(console.error);
});

// ---------- Views ----------

// The page shown (the landing page, the stats or the community): a click that changes it starts at its top
// (the page opens on the landing page)
let shownPage = "landing";
function showView(view) {
  state.view = view;
  const page = view === "you" ? (state.plays ? "stats" : "landing") : view;
  if (page !== shownPage) scrollTo({ top: 0, behavior: "instant" });
  shownPage = page;
  $("tab-you").classList.toggle("active", view === "you");
  $("tab-community").classList.toggle("active", view === "community");
  $("landing").hidden = !(view === "you" && !state.plays);
  if (!$("landing").hidden) ensureLanding();
  $("dashboard").hidden = !(view === "you" && state.plays);
  $("community").hidden = view !== "community";
  // The controls are about the loaded data, so there's nothing to show before an upload
  $("controls-button").hidden = !state.plays;
  $("controls-export").hidden = $("dashboard").hidden; // (a card is of the stats page's period)
  // The guide points at the stats page's controls
  $("help-button").hidden = $("dashboard").hidden;
  // The cog rides in the sticky period bar on the stats page, and in the top bar elsewhere
  const bar = document.querySelector(".period-bar");
  const slot = $("dashboard").hidden ? $("github-link").parentElement : bar;
  if ($("controls-button").closest(".controls").parentElement !== slot) {
    const c = $("controls-button").closest(".controls");
    if (slot === bar) bar.insertBefore(c, bar.querySelector(".brush"));
    else slot.insertBefore(c, $("github-link"));
  }
  closeControls();
  closeHelp();
  if (view === "community") {
    syncJoin();
    renderCommunity(state.sample ? null : state.raw);
  }
}

// The settings behind the gear in the top bar: sharing and forgetting the loaded data
function openControls() {
  $("controls-panel").hidden = false;
  $("controls-button").setAttribute("aria-expanded", "true");
  $("controls-panel").querySelector(".controls-item:not([hidden])")?.focus({ preventScroll: true });
}

function closeControls(refocus = false) {
  if ($("controls-panel").hidden) return;
  $("controls-panel").hidden = true;
  $("controls-button").setAttribute("aria-expanded", "false");
  if (refocus) $("controls-button").focus();
}

$("controls-button").addEventListener("click", () => {
  if (!$("controls-panel").hidden) return closeControls();
  if ($("load-bar").hidden) $("add-status").hidden = true; // (what the last added export said)
  openControls();
});
$("card-open").addEventListener("click", () => {
  closeControls();
  openCardMaker();
});
// Any choice closes the panel (its own handler runs as well)
$("controls-panel").addEventListener("click", (e) => {
  if (e.target.closest(".controls-item:not([role=switch])")) closeControls(); // a switch stays to show what it did
});
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".controls")) closeControls();
});
$("controls-panel").addEventListener("keydown", (e) => {
  const items = [...$("controls-panel").querySelectorAll(".controls-item:not([hidden])")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape") {
    e.preventDefault(); // (only the menu: the gallery leaves the open graph be)
    closeControls(true);
  } else if (e.key === "Tab") closeControls();
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  }
});

$("tab-you").addEventListener("click", () => showView("you"));
$("tab-community").addEventListener("click", () => showView("community"));

// ---------- Sharing ----------

function renderShareState(text) {
  syncJoin(text);
  if (state.sample) {
    $("share-state").textContent = "Sample data: the author's listening history. Nothing here is shared.";
    $("share-toggle").hidden = $("community-leave").hidden = $("share-cta").hidden = true;
    return;
  }
  if (state.oldKey && state.shared === false && !text) {
    $("share-state").textContent = "To share with the community, load your files again: this device remembers them from an older version of the page.";
    $("share-toggle").hidden = $("community-leave").hidden = $("share-cta").hidden = true;
    return;
  }
  $("share-cta").hidden = state.sample || state.shared !== false || !state.plays;
  $("share-cta").disabled = text === "Sharing…";
  $("share-cta").textContent = text?.startsWith("Couldn't") ? `${text}. Try again` : "Share with the community";
  $("share-state").textContent = text ?? (state.shared ? "Shared with the community ✓" : "Not shared with the community");
  // Sharing starts from the stats page; removing lives on the Community page
  $("share-toggle").hidden = state.shared !== false;
  $("community-leave").hidden = !state.shared;
  $("community-leave-state").textContent = text ?? "Your listening summary is in the community pool.";
}

// The Community tab's invitation to join the pool: before any files, a word on where to start; with files read and
// not shared, the button. Not for the sample, a shared summary, or while the pool can't say (checking, or out of reach)
function syncJoin(text) {
  const mine = !!state.raw && !state.sample;
  $("community-join").hidden = state.sample || (mine && (state.oldKey || state.shared !== false));
  $("community-join-later").hidden = mine;
  $("community-join-row").hidden = !mine;
  $("community-share").disabled = text === "Sharing…";
  $("community-share").textContent = text === "Sharing…" ? "Adding…" : text?.startsWith("Couldn't share") ? `${text}. Try again` : "Add my anonymous summary";
}

// legacy: the old key of plays just read from files (summary.js legacyKey); given, the summary is brought up to date
// with them (reshare)
async function refreshShareState(legacy = null) {
  if (state.sample) return renderShareState();
  try {
    state.shared = await api.isShared(state.key);
    if (legacy && (await reshare(legacy))) state.shared = true;
    renderShareState();
  } catch (err) {
    console.error(err);
    renderShareState("Community unavailable right now");
  }
}

// Once files are read, a shared summary follows them: one under their key is shared again from them (a newer export
// replaces the older one's), and one under the old key (summary.js legacyKey) moves to theirs, removed from the old
// one so nobody holding the plays alone (the sample data) can replace or remove it. A history remembered from before
// has only the old key, so this waits for the files. True if there's a summary
async function reshare(legacy) {
  const old = legacy !== state.key && (await api.isShared(legacy));
  if (!state.shared && !old) return false;
  await api.submitSummary(state.key, buildSummary(state.raw));
  if (old) await api.deleteSummary(legacy);
  return true;
}

async function share(legacy = null) {
  if (state.sample || state.oldKey) return;
  renderShareState("Sharing…");
  try {
    await api.submitSummary(state.key, buildSummary(state.raw));
    if (legacy && legacy !== state.key) await api.deleteSummary(legacy);
    state.shared = true;
    renderShareState();
    if (state.view === "community") renderCommunity(state.raw);
  } catch (err) {
    console.error(err);
    renderShareState(`Couldn't share: ${err.message}`);
  }
}

async function unshare() {
  if (!confirm("Remove your listening summary from the community pool?")) return;
  renderShareState("Removing…");
  try {
    await api.deleteSummary(state.key);
    state.shared = false;
    renderShareState();
    if (state.view === "community") renderCommunity(state.raw);
  } catch (err) {
    console.error(err);
    renderShareState(`Couldn't remove: ${err.message}`);
  }
}

$("share-toggle").addEventListener("click", () => share());
$("share-cta").addEventListener("click", () => share());
$("community-share").addEventListener("click", () => share());
$("community-preview").addEventListener("click", () => $("share-preview").click());
$("share-remove").addEventListener("click", unshare);
$("share-preview").addEventListener("click", () => {
  // One line per artist/track entry so it's easy to scan
  const entries = Object.entries(buildSummary(state.raw)).map(([k, v]) =>
    `  "${k}": ` +
    (Array.isArray(v) && Array.isArray(v[0]) ? `[\n${v.map((x) => "    " + JSON.stringify(x)).join(",\n")}\n  ]` : JSON.stringify(v))
  );
  $("preview-json").textContent = `{\n${entries.join(",\n")}\n}`;
  $("preview-dialog").showModal();
});
$("preview-close").addEventListener("click", () => $("preview-dialog").close());

// ---------- Visual tweaks ----------

// The settings panel's switch: each card unfolds a row of sliders for the graph's hidden variables (tune.js), with
// a warning under the switch while it's on. Off, the graphs use the defaults, exactly as designed. Remembered on
// this device.
let everything = false;
try { everything = localStorage.getItem("see-everything") === "1"; } catch {}
// Redraws what a card shows, through the usual paths (so it morphs as for any other change)
function retune(card) {
  if (!state.plays) return;
  if (card === "rolling-card" || card === "hours-card") renderRollingChart(currentZoom($("chart-rolling")), true);
  else if (card === "monthly-card") paintMonthly();
  else if (card === "clock-card") paintClock();
  else if (card === "raster-card") paintEvery();
  else if (card === "discovery-card") paintDiscovery();
  else if (card === "rank-card") paintRankRace();
  else if (card === "mix-card") placeMix();
  else if (card === "skips-card" && state.mixArgs) renderMix(...state.mixArgs);
  else if (card === "race-card") paintRate();
  else if (card === "sunburst-card") paintSunburst();
}
function syncEverything() {
  $("see-everything").setAttribute("aria-checked", everything);
  $("see-everything-warn").classList.toggle("on", everything);
  useTunes(everything);
}
buildTunes(retune);
$("discovery-floor").addEventListener("input", (e) => setTune("discoveryFloor", FLOORS[Math.round(+e.target.value)]));
$("discovery-floor").addEventListener("change", () => setTune("discoveryFloor", tune.discoveryFloor)); // (a drag ends: the thumb settles on its stop)
for (const tick of $("discovery-floor").closest(".slider").querySelectorAll(".ticks [data-v]")) {
  tick.addEventListener("click", () => setTune("discoveryFloor", FLOORS[tick.dataset.v]));
}
syncEverything();
$("see-everything").addEventListener("click", () => {
  everything = !everything;
  try { localStorage.setItem("see-everything", everything ? "1" : "0"); } catch {}
  syncEverything();
  // The reader's own values come in (or go) everywhere at once
  if (tunesChanged() && state.plays) {
    renderRollingChart(currentZoom($("chart-rolling")), true);
    placeMix();
    paintRate();
  }
});

// ---------- Views: genres, artists, albums or tracks ----------

// Asks for the genres this device doesn't know yet, once the genres view is first opened, and redraws it as they
// arrive: at most every REGENRE_MS, so the bands morph in steps rather than twitching with each answer
const REGENRE_MS = 3000;
let regenreTimer = 0;
let genresAsked = null; // the plays asked about
let genresIn = null; // the plays whose genres have all come in
function startGenres() {
  if (genresAsked === state.raw) return;
  genresAsked = state.raw;
  const onChange = () => {
    if (regenreTimer) return;
    regenreTimer = setTimeout(regenre, REGENRE_MS);
  };
  askGenres(state.raw, onChange, agg.filterRange(state.raw, state.range.lo, state.range.hi)).finally(() => {
    genresIn = state.raw;
    if (!regenreTimer) regenre();
  });
}
function regenre() {
  regenreTimer = 0;
  if (state.dim !== "genre" || !state.raw) return;
  applyDim();
  // Every genre in, a pin that names none of them (one an address brought) goes
  if (genresIn === state.raw) {
    const names = new Set(state.artists.map((a) => a.name));
    state.pinned = state.pinned.filter((p) => names.has(p));
  }
  renderDependents();
  renderRollingChart(periodZoom(), true);
}

// Puts the view's plays and words in place (the graphs are drawn by the caller)
function applyDim() {
  writeLink();
  ({ plays: state.plays, owner: state.owner, title: state.titles, album: state.albums, cover: state.covers } = keyedPlays(state.dim));
  state.artists = agg.topArtists(state.plays, Infinity);
  const w = noun();
  $("n-label").textContent = w.Many;
  $("artist-search").placeholder = `Pin ${w.a}…`;
  $("artist-search").setAttribute("aria-label", `Search ${w.many} to pin to the chart`);
  $("rolling-title").textContent = `Top ${w.Many} View`;
  $("other-label").textContent = $("monthly-other-label").textContent = $("race-other-label").textContent = $("clock-other-label").textContent = $("skips-other-label").textContent = $("mix-other-label").textContent = $("rank-other-label").textContent = $("sunburst-other-label").textContent = $("raster-other-label").textContent = $("calendar-other-label").textContent = otherLabel();
  $("clock-note").textContent = clockNote();
  // The older account-data export has no albums
  $("view-tabs").querySelector('[data-dim="album"]').hidden = !state.raw.some((p) => p.album);
  for (const b of $("view-tabs").children) b.setAttribute("aria-pressed", b.dataset.dim === state.dim);
  syncSplit();
  // The same lengths in every view, so they're made once and the bar stays put when the tab changes
  if (!$("period-resize").children.length) $("period-resize").replaceChildren(
    ...RESIZES.map((len) => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.len = len;
      b.textContent = len.toUpperCase();
      b.setAttribute("aria-pressed", "false");
      return b;
    })
  );
}

// Another view: its pins, hidden names and colors come back as the reader left them, and every graph morphs
// from the old view's names to the new one's. find: optional, returns the name in the new view to pin (and show)
// as well, once its names are in place
function setDim(dim, find = null, slot) {
  if (dim === state.dim || !state.raw) return;
  // hidden: the names hidden in the chart now; kept: every name the chart keeps hidden, shown or not
  state.dims.set(state.dim, {
    pinned: state.pinned, hidden: state.hidden, kept: hiddenIn($("chart-rolling")), colorSlots: state.colorSlots,
  });
  const saved = state.dims.get(dim);
  state.dim = dim;
  state.pinned = saved?.pinned ?? [];
  state.colorSlots = saved?.colorSlots ?? new Map();
  state.hidden = saved?.hidden ?? [];
  setHidden($("chart-rolling"), saved?.kept ?? []);
  closeResults();
  applyDim();
  const key = find?.();
  if (key != null) {
    // (the oldest pin gives way if they're all taken)
    state.pinned = state.pinned.filter((n) => n !== key).slice(-(MAX_PINS - 1)).concat(key);
    state.hidden = state.hidden.filter((n) => n !== key);
    setHidden($("chart-rolling"), (saved?.kept ?? []).filter((n) => n !== key));
    // It keeps the color it was clicked in, taking the slot from whoever had it there (they get a free one)
    if (slot !== undefined) {
      state.colorSlots = new Map([...state.colorSlots].filter(([n, s]) => s !== slot && n !== key));
      state.colorSlots.set(key, slot);
    }
  }
  // The other charts wait for the rolling chart's new names (its followers draw them), rather than drawing the
  // old view's names over the new plays first
  state.mixArgs = null;
  syncPeriod(); // the period buttons are the view's own
  if (dim === "genre") startGenres();
  renderDependents();
  setBrushMorph({ ms: MORPH_MS });
  renderRollingChart(periodZoom(), true);
  setBrushMorph(null);
}

// The white behind a solid segmented control's chosen button (its ::before, style.css) slides to whichever
// button is pressed now, also when the buttons themselves change (a view's own period lengths) and the chosen
// one sits somewhere else. With none pressed it fades where it is; coming back, it fades in at its button
// rather than sliding from where it faded.
function segThumbs() {
  for (const group of document.querySelectorAll(".segmented.solid")) {
    let shown = false;
    const place = () => {
      const b = [...group.children].find((c) => c.getAttribute("aria-pressed") === "true" && !c.hidden);
      if (!b || !b.offsetWidth) {
        group.style.setProperty("--thumb-o", 0);
        shown = false;
        return;
      }
      if (!shown) {
        group.classList.add("thumb-still");
        void group.offsetWidth; // the jump lands before the slide comes back
      }
      group.style.setProperty("--thumb-x", `${b.offsetLeft}px`);
      group.style.setProperty("--thumb-w", `${b.offsetWidth}px`);
      group.style.setProperty("--thumb-o", 1);
      if (!shown) requestAnimationFrame(() => group.classList.remove("thumb-still"));
      shown = true;
    };
    new MutationObserver(place).observe(group, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-pressed", "hidden"] });
    new ResizeObserver(place).observe(group);
    place();
  }
}
segThumbs();

// A part clicked in the rolling chart (an artist's album or song, an album's song, or a genre's artist, album or song): its own view, with it pinned.
// Names there are told apart by their artist; an album's songs belong to the album's artist. It takes its
// band's color, so the eye can follow it through the morph.
function openPart(artist, kind, name) {
  const by = state.dim === "artist" ? artist : state.owner?.get(artist);
  const slot = state.colorSlots.get(artist);
  const from = state.dim;
  // (a genre's parts are called what their own view calls them, see views.js)
  setDim(kind, kind === "artist" || from === "genre" ? () => name : () => [...state.titles].find(([key, title]) => title === name && state.owner.get(key) === by)?.[0], slot);
  if (state.dim !== from) setBack([...viewTrail, from]);
}

function setBack(trail) {
  viewTrail = trail;
  const to = trail.at(-1);
  $("view-back").disabled = !to;
  $("view-back").setAttribute("aria-label", to ? `Back to ${NOUN[to].Many}` : "Back");
  $("view-back").title = to ? `Back to ${NOUN[to].Many}` : "";
}
$("view-back").addEventListener("click", () => {
  const to = viewTrail.at(-1);
  if (!to) return;
  setBack(viewTrail.slice(0, -1));
  setDim(to);
});

$("view-tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  setBack([]);
  setDim(b.dataset.dim);
});

// ---------- Dashboard ----------

// range: the period to open on, else the most recent year
function showDashboard(range = null) {
  showView("you");
  const sel = $("year-filter");
  // (a history within one year has only "All time": the year would be the same days, a › that goes nowhere)
  // (a year all inside the history's near-empty lead-in isn't offered: the charts and the timeline start after it)
  const start = agg.listeningStart(state.raw);
  const years = agg.years(state.raw).filter((y) => agg.dayIndex(new Date(y, 11, 31).getTime()) >= start);
  sel.replaceChildren(new Option("All time", "all"), ...(years.length > 1 ? years : []).map((y) => new Option(y, y)));
  const e = extent();
  setBrushData(e.lo, e.hi);
  // Open on the most recent year; "All time" is one click (or ‹ steps) away
  state.range = null;
  if (range) setRange(range);
  else setPeriod(sel.options[sel.options.length - 1].value);
}

function renderAll(keepZoom, from = false) {
  const ms = panMs(from);
  // Every graph that slides follows the pan's clock (state.js), the bar's window frame among them
  if (from && ms > 0) startPan(brushRange(), state.range, ms);
  renderDependents(false); // the rolling chart's render paints the monthly chart and the clock, with its artists
  renderRollingChart(keepZoom ?? periodZoom(), from && ms > 0 && { ms, easing: EASE_IN_OUT.echarts, pan: true });
}
onPan((p) => glideBrushRange(p.from, p.to, p.e));

// Everything that follows the legend's selection: monthly hours, the clock and the sunburst
// (the mix bar does too, in renderMix, since it's drawn from the chart's artists)
function renderDependents(charts = true) {
  const plays = shownPlays();
  if (charts) {
    paintMonthly(plays);
    paintClock(plays);
    paintEvery(plays);
    paintDiscovery();
    paintRankRace();
    paintSunburst(plays);
  }
  paintRanking();
  paintRace();
  paintFocus();
  paintThumbs();
}

// Deselecting artists in the legend removes them from the other graphs too
onSelectionChange($("chart-rolling"), (hidden) => {
  if (hidden.join("\u0000") === state.hidden.join("\u0000")) return;
  state.hidden = hidden;
  if (!state.plays) return;
  renderDependents();
  if (state.mixArgs) renderMix(...state.mixArgs);
  paintArtistKey();
  paintBrush(undefined, brushMorph ?? { ms: MORPH_MS });
});

setupMix((name) => focusArtist($("chart-rolling"), name));
setupSkips((name) => focusArtist($("chart-rolling"), name));
// (a graph off screen takes the hover as it comes back: look)
onFocusChange($("chart-rolling"), (name) => {
  const on = (id, fn) => look($(id), id, fn);
  on("mix-card", () => highlightMix(name));
  on("skips-card", () => highlightSkips(name));
  paintFocus(name);
  on("monthly-card", () => focusMonthly($("chart-monthly"), name));
  on("clock-card", () => focusClock($("chart-clock"), name));
  on("raster-card", () => focusEvery($("chart-raster"), name));
  on("calendar-card", () => focusEvery($("chart-calendar"), name));
  on("discovery-card", () => focusDiscovery($("chart-discovery"), name));
  on("rank-card", () => focusRankRace(name));
  on("sunburst-card", () => focusSunburst(name));
  focusThumbs(name);
  setBrushFocus(name);
  paintBrush(undefined, brushMorph ?? { ms: FADE_MS });
});
