// Joins several exports into one history: the one this device remembers and the ones just read, of either kind.
// Pure functions over parse.js's plays; main.js load() calls combine().
//
// A "full" export (Extended streaming history) goes back to the first play and knows albums, track IDs and skips. An
// "account" one (Account data) has only the last year, times to the minute and names. So exports are laid over one
// another by the days they cover rather than matched play by play: Spotify renames artists and songs between exports
// (JAY-Z came back as JAŸ-Z), and matching by name would count those plays twice.

const DAY = 86400000, MINUTE = 60000;
const SEP = "\u0000";
const songOf = (p) => p.artist + SEP + p.track;
const momentOf = (p) => Math.floor(p.t / MINUTE) + "|" + p.ms;
const lastT = (plays) => plays[plays.length - 1].t;

export class OtherListener extends Error {}
// Where both have plays, two exports of one account agree on ~98%; two people's, on next to none
const PROBES = 50, AGREE = 0.3;

// `extra`'s plays from when `base` has none (before it, after it, or on a day it skips), put into it
function overlay(base, extra) {
  if (!base.length || !extra.length) return base.length ? base : extra;
  const first = base[0].t, last = lastT(base);
  const days = new Set(base.map((p) => Math.floor(p.t / DAY)));
  // (an account export's times are cut to the minute, so base's first play may read as just before it)
  const covered = (p) => p.t > first - MINUTE && p.t <= last && days.has(Math.floor(p.t / DAY));

  // The same play in both (the minute it ended and its exact length) says what base calls a song or an artist
  const at = new Map();
  for (const p of base) if (p.ms >= 1000) at.set(momentOf(p), at.has(momentOf(p)) ? null : p);
  const songs = new Map(), artists = new Map();
  let probes = 0, agree = 0;
  for (const p of extra) {
    if (p.ms < 1000 || !covered(p)) continue;
    probes++;
    const same = at.get(momentOf(p));
    if (same === undefined) continue;
    agree++;
    if (!same) continue; // two plays share that moment: they agree, but don't say which is which
    songs.set(songOf(p), same);
    artists.set(p.artist, artists.has(p.artist) && artists.get(p.artist) !== same.artist ? null : same.artist);
  }
  if (probes >= PROBES && agree < probes * AGREE) throw new OtherListener();

  const known = new Map(), names = new Set();
  for (const p of base) {
    known.set(songOf(p), p);
    names.add(p.artist);
  }
  const added = extra.filter((p) => !covered(p)).map((p) => {
    const artist = names.has(p.artist) ? p.artist : artists.get(p.artist) ?? p.artist;
    const song = songs.get(songOf(p)) ?? known.get(artist + SEP + p.track);
    // An account export's plays also get the album and track ID the song has in base
    return song
      ? { ...p, artist: song.artist, track: song.track, album: p.album || song.album, id: p.id ?? song.id }
      : { ...p, artist };
  });
  return added.length ? [...base, ...added].sort((a, b) => a.t - b.t) : base;
}

// Whether plays come from account exports alone (those remembered from before `acct` was kept have no track IDs)
export const accountOnly = (plays) => !plays.some((p) => p.id && !p.acct);

// had: the history open now, { plays, key, left }, or null. sources: the exports just read (parse.js), each
// { full, plays, key, left }, left being the ms of podcasts and audiobooks in it (an account export's: its podcasts,
// as [t, ms]). Returns { plays, key, left }, key null when only account exports gave one (main.js deviceKey).
// Throws OtherListener when they can't be one person's
export function combine(had, sources) {
  const fulls = sources.filter((s) => s.full && s.plays.length);
  const accounts = sources.filter((s) => !s.full && s.plays.length);
  let left = null, end = -Infinity;
  const most = (l) => l && (left = { podcast: Math.max(left?.podcast ?? 0, l.podcast), audiobook: Math.max(left?.audiobook ?? 0, l.audiobook) });
  for (const s of fulls) {
    most(s.left);
    end = Math.max(end, lastT(s.plays));
  }
  if (had) {
    most(had.left);
    end = Math.max(end, lastT(had.plays));
    const all = accountOnly(had.plays);
    const full = all ? [] : had.plays.filter((p) => !p.acct), account = all ? had.plays : had.plays.filter((p) => p.acct);
    if (full.length) fulls.push({ plays: full, key: had.key });
    if (account.length) accounts.push({ plays: account });
  }
  // The latest full export wins (on a tie the files just read, which may know more than what was remembered)
  fulls.sort((a, b) => lastT(b.plays) - lastT(a.plays));
  accounts.sort((a, b) => a.plays[0].t - b.plays[0].t);
  const plays = [...fulls, ...accounts].reduce((base, s) => overlay(base, s.plays), []);
  for (const s of accounts) {
    if (!s.left) continue;
    left ??= { podcast: 0, audiobook: 0 };
    for (const [t, ms] of s.left) if (t > end) left.podcast += ms;
    end = Math.max(end, lastT(s.plays));
  }
  // A full export's key comes from the history's first plays (summary.js), so it's the one that starts first
  const starts = [...fulls].sort((a, b) => a.plays[0].t - b.plays[0].t || !a.key - !b.key);
  return { plays, key: fulls.length ? starts[0].key : had?.key, left };
}
