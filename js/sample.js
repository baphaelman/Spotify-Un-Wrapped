// "Try it with sample data": the site author's own history, stripped to what the page uses (built by
// dev/make_sample.py, which documents the format), so a visitor can look around without an export of their own.
// It's gzipped columnar JSON, unzipped here with DecompressionStream, and turned back into parse.js's plays.
const URL_ = "sample/history.json.gz";

// The file, unzipped, fetched once: the landing page starts it while the visitor plays with the Time Machine
// (landing.js), so opening the sample doesn't wait. A failed fetch is forgotten, so the next try fetches again
let pending = null;
export function prefetchSample() {
  pending ??= (async () => {
    const res = await fetch(URL_);
    if (!res.ok) throw new Error(`Couldn't load the sample data (${res.status})`);
    return new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).json();
  })().catch((err) => {
    pending = null;
    throw err;
  });
  // (a prefetch nobody waits on shouldn't report its failure as unhandled)
  pending.catch(() => {});
  return pending;
}

// The plays, built afresh each time (the page keeps and changes what it's given)
export async function loadSample() {
  const d = await prefetchSample();
  const tracks = d.tracks.map(([track, a, al, id]) => ({ track, artist: d.artists[a], album: d.albums[al], id: id || undefined }));
  // Each list holds play indices as gaps after the last
  const indices = (gaps = []) => {
    const out = new Set();
    let at = -1;
    for (const gap of gaps) out.add((at += gap));
    return out;
  };
  const skipped = indices(d.skip), picked = indices(d.pick), fwd = indices(d.fwd);
  const plays = new Array(d.k.length);
  let t = d.t0;
  for (let i = 0; i < plays.length; i++) {
    t += d.dt[i];
    const tr = tracks[d.k[i]];
    plays[i] = { t: t * 1000, ms: d.ms[i], artist: tr.artist, track: tr.track, album: tr.album, skipped: skipped.has(i), id: tr.id,
      // Only the reasons the page reads are kept (dev/make_sample.py)
      rs: picked.has(i) ? "clickrow" : "", re: fwd.has(i) ? "fwdbtn" : "" };
  }
  return plays;
}
