// The only thing that ever leaves the browser: a small aggregate of a user's listening.
import * as agg from "./aggregate.js";

const MAX_ITEMS = 500;
const MAX_NAME = 300;
const round = (h) => Math.round(h * 100) / 100;

export function buildSummary(plays) {
  const s = agg.summary(plays);
  const clip = (str) => str.slice(0, MAX_NAME);

  // Dedupe after clipping so the server's (name) / (track, artist) keys stay unique
  const artists = new Map();
  for (const a of agg.topArtists(plays, MAX_ITEMS)) {
    const k = clip(a.name);
    artists.set(k, (artists.get(k) || 0) + a.hours);
  }
  const tracks = new Map();
  for (const t of agg.topTracks(plays, MAX_ITEMS)) {
    const k = clip(t.name) + "\u0000" + clip(t.artist);
    tracks.set(k, (tracks.get(k) || 0) + t.hours);
  }

  return {
    v: 1,
    hours: round(s.hours),
    plays: s.plays,
    activeDays: s.activeDays,
    artistsCount: s.artists,
    tracksCount: s.tracks,
    clock: agg.clock(plays).flat().map(round),
    artists: [...artists].map(([name, h]) => [name, round(h)]),
    tracks: [...tracks].map(([k, h]) => [...k.split("\u0000"), round(h)]),
  };
}

// The key a summary is shared under (the server keeps only its hash), which anyone who has it can replace or remove:
// - a full export: a hash of its first 200 plays with their IP addresses (parseworker.js contentKey), the same on any
//   device and for every later export, since the history always starts with the same plays
// - an account export (the last year only, so its first plays move on with each new one): a random key made once on
//   the device (store.js deviceKey), so a newer export loaded there replaces the old summary
// Saved with the plays (store.js), as a remembered history has no IPs.
// legacyKey is the key before these: the first 200 plays as the page keeps them, which the sample data (the author's)
// reproduces. Data remembered from before still uses it; reading the files moves its summary (main.js moveLegacy)
export async function legacyKey(plays) {
  const text = plays.slice(0, 200).map((p) => `${p.t}|${p.ms}|${p.track}|${p.artist}`).join("\n");
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
