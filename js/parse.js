// Turns whatever the user dropped (zip, folder, JSON files) into a flat list of plays:
// { t: epoch ms, ms: ms played, artist, track, album, skipped, id, rs, re }
// The page gathers the files; parseworker.js reads them off the page's thread.

// Collect File objects from a drop, descending into folders. Each is noted with its folder (`folders`), so two exports'
// folders dropped together are told apart
const folders = new WeakMap();
export async function filesFromDataTransfer(dt) {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  async function walk(entry) {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      folders.set(file, entry.fullPath.slice(0, -entry.name.length));
      out.push(file);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      // readEntries returns results in batches until it returns an empty array
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  }
  for (const e of entries) await walk(e);
  return out;
}

// The worker's columns (parseworker.js pack) back into plays, as its normalize made them: an account export's have no
// track ID or reasons (aggregate.js hasReasons)
function unpack({ n, extended, strs, cols }) {
  const { t, ms, skipped, artist, track, album, id, rs, re } = cols;
  const plays = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = { t: t[i], ms: ms[i], artist: strs[artist[i]], track: strs[track[i]], album: strs[album[i]], skipped: skipped[i] === 1 };
    if (extended) {
      p.rs = strs[rs[i]];
      p.re = strs[re[i]];
      p.id = id[i] < 0 ? undefined : strs[id[i]];
    } else p.acct = true; // from an account export (merge.js)
    plays[i] = p;
  }
  return plays;
}

// The exports in the files, read by a worker, for merge.js to join: [{ full, plays, key, left }], full or account
// (a zip or folder holding both gives two). key: a full export's community key (null for an account one; see
// summary.js). left: the ms of podcasts and audiobooks the graphs leave out, { podcast, audiobook } in a full one and
// each podcast's [t, ms] in an account one. onProgress(text, frac) hears how far it's got (frac 0..1)
export function parseFiles(files, onProgress) {
  // The worker's URL carries the modules' own ?v= stamp (dev/stamp.py), so a deploy never pairs it with an old one
  const worker = new Worker(new URL("parseworker.js" + new URL(import.meta.url).search, import.meta.url));
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.progress) return onProgress?.(data.progress, data.frac);
      worker.terminate();
      data.error ? reject(new Error(data.error)) : resolve(data.sources.map(({ packed, ...s }) => ({ ...s, plays: unpack(packed) })));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      worker.terminate();
      reject(new Error(e.message || "Couldn't read those files."));
    };
    worker.postMessage({ files, folders: files.map((f) => folders.get(f) ?? "") });
  });
}
