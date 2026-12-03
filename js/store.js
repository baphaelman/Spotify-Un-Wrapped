// Keeps the parsed plays on this device (IndexedDB) so returning visitors skip the upload.
// Storage can be unavailable (private windows, blocked site data), so every call fails soft.

const DB = "unwrapped";
const STORE = "data";
const KEY = "plays";
const SHARE_KEY = "key";        // the community key of the plays remembered (summary.js)
const DEVICE_KEY = "device-key"; // an account export's community key, kept through "Forget my data"
const LEFT = "left";            // the podcasts and audiobooks the graphs leave out of the plays remembered (parse.js)

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      // fn makes one request, or several (and gets their results in order)
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(Array.isArray(req) ? req.map((r) => r.result) : req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function savePlays(plays, key, left) {
  try {
    await run("readwrite", (s) => [s.put(plays, KEY), s.put(key, SHARE_KEY), s.put(left, LEFT)]);
  } catch (err) {
    console.warn("Couldn't remember data on this device", err);
  }
}

// { plays, key, left } (key and left undefined for data remembered before they were saved), or null
export async function loadPlays() {
  try {
    const [plays, key, left] = await run("readonly", (s) => [s.get(KEY), s.get(SHARE_KEY), s.get(LEFT)]);
    return Array.isArray(plays) && plays.length ? { plays, key, left } : null;
  } catch (err) {
    console.warn("Couldn't read remembered data", err);
    return null;
  }
}

export async function clearPlays() {
  try {
    await run("readwrite", (s) => [s.delete(KEY), s.delete(SHARE_KEY), s.delete(LEFT)]);
  } catch (err) {
    console.warn("Couldn't forget data", err);
  }
}

// An account export's community key (summary.js): random, made the first time one is read on this device and kept
// through "Forget my data", so reading it again (or a newer one) shares under the same key. Without storage, a new
// one each time
export async function deviceKey() {
  const make = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  try {
    const had = await run("readonly", (s) => s.get(DEVICE_KEY));
    if (had) return had;
    const key = make();
    await run("readwrite", (s) => s.put(key, DEVICE_KEY));
    return key;
  } catch (err) {
    console.warn("Couldn't keep a key on this device", err);
    return make();
  }
}
