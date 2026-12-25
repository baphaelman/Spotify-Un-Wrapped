// Reads the dropped files off the page's thread (parse.js starts it), so unzipping and parsing a big history never
// freezes the page: whatever the user dropped (zip, folder's files, JSON files) -> each export's flat list of plays:
// { t: epoch ms, ms: ms played, artist, track, album, skipped, id, rs, re }
// A classic worker, not a module, so it can load JSZip with importScripts (see loadJSZip).
// Messages out: { progress: text, frac: 0..1 } along the way, then { sources: [{ full, packed, key, left }] } (see parse, pack, contentKey)
// or { error }.

// JSZip from cdnjs, fetched the first time a zip is dropped and run only if it matches the hash cdnjs publishes for it
// (importScripts can't check one itself, so it runs the checked copy)
const JSZIP = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
const JSZIP_SRI = "sha512-XMVd28F1oH/O71fzwBnV7HucLxVwtxf26XV8P4wPk26EDxuGZ91N8bsOttmnomcCD3CS5ZMRL50H0GgOHvegtg==";
async function loadJSZip() {
  if (!self.JSZip) {
    let code;
    try {
      code = await (await fetch(JSZIP, { integrity: JSZIP_SRI, referrerPolicy: "no-referrer" })).blob();
    } catch {
      throw new Error("Couldn't load what unzips the file. Check your connection, or drop the unzipped folder instead.");
    }
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    try { importScripts(url); } finally { URL.revokeObjectURL(url); }
  }
  return self.JSZip;
}

const EXTENDED = /Streaming_History_Audio.*\.json$/i;        // "Extended streaming history"
const ACCOUNT = /StreamingHistory(_music)?_?\d*\.json$/i;     // older "Account data" export
// Read only to count what the graphs leave out (parse's left): the extended export's video plays (video podcasts),
// and the account export's podcasts
const VIDEO = /Streaming_History_Video.*\.json$/i;
const ACCOUNT_PODCAST = /StreamingHistory_podcast_?\d*\.json$/i;
const base = (name) => name.split("/").pop();

function isHistoryFile(name) {
  return [EXTENDED, ACCOUNT, VIDEO, ACCOUNT_PODCAST].some((re) => re.test(base(name)));
}

// Unzipping and reading the files is the first half of the bar, parsing them the second
const progress = (text, frac) => postMessage({ progress: text, frac });

// Returns [{ name, text, from }] for every streaming-history JSON, unzipping as needed; from: the zip or folder it's in
async function collectJson(files, folders) {
  const out = [];
  for (const [i, file] of files.entries()) {
    const at = i / files.length, step = 1 / files.length;
    if (/\.zip$/i.test(file.name)) {
      progress(`Unzipping ${file.name}…`, at / 2);
      const zip = await (await loadJSZip()).loadAsync(file);
      const entries = Object.values(zip.files).filter((e) => !e.dir && isHistoryFile(e.name));
      for (const [k, entry] of entries.entries()) {
        out.push({ name: entry.name, text: await entry.async("string"), from: i });
        progress(`Unzipping ${file.name}…`, (at + (step * (k + 1)) / entries.length) / 2);
      }
    } else if (isHistoryFile(file.name)) {
      out.push({ name: file.name, text: await file.text(), from: folders[i] });
      progress("Reading files…", (at + step) / 2);
    }
  }
  return out;
}

function normalizeExtended(r) {
  const artist = r.master_metadata_album_artist_name;
  if (!artist) return null; // podcasts, audiobooks
  return {
    t: Date.parse(r.ts),
    ms: r.ms_played || 0,
    artist,
    track: r.master_metadata_track_name || "Unknown track",
    album: r.master_metadata_album_album_name || "",
    skipped: !!r.skipped,
    // Why the play began and ended (reason_start, reason_end): "clickrow" is a song picked from a list, "fwdbtn" the
    // next button. The mix bar's skips and picks read them (isSkip, isPick in aggregate.js)
    rs: r.reason_start || "",
    re: r.reason_end || "",
    // Spotify's ID for the track (spotify:track:<id>), which finds its album cover (covers.js)
    id: r.spotify_track_uri?.split(":")[2] || undefined,
    // For contentKey only, never packed: the IP address it was played from and whether shuffle was on
    ip: r.ip_addr ?? r.ip_addr_decrypted ?? "",
    sh: r.shuffle ? 1 : 0,
  };
}

// A full export's community key (summary.js): a hash of its first 200 plays with what the page never keeps or
// publishes, the IP address each came from and whether shuffle was on, so nobody can make it from the plays alone (the
// sample data has the author's). The same export gives the same key on any device. Made here, so the IPs never reach
// the page; "v2" keeps it apart from the old key (summary.js legacyKey)
async function contentKey(plays) {
  const text = "v2\n" + plays.slice(0, 200).map((p) => `${p.t}|${p.ms}|${p.track}|${p.artist}|${p.ip}|${p.sh}`).join("\n");
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const accountTime = (r) => Date.parse(r.endTime.replace(" ", "T") + "Z");
function normalizeAccount(r) {
  if (!r.artistName || r.artistName === "Unknown Artist") return null;
  return {
    t: accountTime(r),
    ms: r.msPlayed || 0,
    artist: r.artistName,
    track: r.trackName || "Unknown track",
    album: "",
    skipped: false,
  };
}

// The exports in the files: each zip or folder is one (two when it holds both kinds), kept apart as they may overlap
async function parse(files, folders) {
  const jsons = await collectJson(files, folders);
  if (!jsons.length) {
    throw new Error("No streaming history found. Look for files named Streaming_History_Audio_*.json.");
  }
  const sources = [];
  let done = 0;
  for (const from of new Set(jsons.map((j) => j.from))) {
    const of = (re) => jsons.filter((j) => j.from === from && re.test(base(j.name)));
    for (const [full, music, others] of [[true, of(EXTENDED), of(VIDEO)], [false, of(ACCOUNT), of(ACCOUNT_PODCAST)]]) {
      // left: the podcasts and audiobooks in the files, which the graphs leave out (main.js says how much)
      const plays = [], left = full ? { podcast: 0, audiobook: 0 } : [];
      const count = (r) => {
        if (!full) (r.podcastName || r.episodeName) && left.push([accountTime(r), r.msPlayed || 0]);
        else if (r.episode_name || r.episode_show_name || r.spotify_episode_uri) left.podcast += r.ms_played || 0;
        else if (r.audiobook_title || r.audiobook_chapter_title || r.audiobook_uri) left.audiobook += r.ms_played || 0;
      };
      for (const j of [...music, ...others]) {
        progress(`Reading ${base(j.name)} (${++done}/${jsons.length})…`, 0.5 + (done - 1) / jsons.length / 2);
        for (const r of JSON.parse(j.text)) {
          const p = !music.includes(j) ? null : full ? normalizeExtended(r) : normalizeAccount(r);
          if (p && !Number.isNaN(p.t)) plays.push(p);
          else if (!p) count(r);
        }
      }
      if (!plays.length) continue;
      plays.sort((a, b) => a.t - b.t);
      sources.push({ full, packed: pack(plays, full), key: full ? await contentKey(plays) : null, left });
    }
  }
  if (!sources.length) throw new Error("Those files didn't contain any music plays.");
  progress("Drawing your graphs…", 1);
  return sources;
}

// The plays as columns: typed arrays, handed over without a copy, and each string once. Posted as objects, the page
// spent ~150 ms of its thread copying 170k of them; parse.js unpacks them in a fraction of that
function pack(plays, extended) {
  const n = plays.length, strs = [], at = new Map();
  const ref = (s) => {
    if (s === undefined) return -1;
    let i = at.get(s);
    if (i === undefined) at.set(s, (i = strs.push(s) - 1));
    return i;
  };
  const cols = { t: new Float64Array(n), ms: new Float64Array(n), skipped: new Uint8Array(n) };
  const refs = extended ? ["artist", "track", "album", "id", "rs", "re"] : ["artist", "track", "album"];
  for (const k of refs) cols[k] = new Int32Array(n);
  plays.forEach((p, i) => {
    cols.t[i] = p.t;
    cols.ms[i] = p.ms;
    cols.skipped[i] = p.skipped ? 1 : 0;
    for (const k of refs) cols[k][i] = ref(p[k]);
  });
  return { n, extended, strs, cols };
}

onmessage = async (e) => {
  try {
    const sources = await parse(e.data.files, e.data.folders);
    postMessage({ sources }, sources.flatMap((s) => Object.values(s.packed.cols).map((c) => c.buffer)));
  } catch (err) {
    postMessage({ error: err.message || String(err) });
  }
};
