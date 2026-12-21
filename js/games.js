// Saved games live in this browser (IndexedDB), files included, so a game can be reopened
// later on the same computer. Nothing is sent anywhere.
// "games": one small record per game. "blobs": file data, written once per file, keyed
// "<gameId>/<fileKey>/orig|fixed", so autosave doesn't rewrite big videos.
const DB = "sponsordesk";
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((ok, bad) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("games", { keyPath: "id" });
        r.result.createObjectStore("blobs");
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => bad(r.error);
    });
    navigator.storage?.persist?.().catch(() => {});
  }
  return dbp;
}

async function run(stores, mode, fn) {
  const d = await db();
  return new Promise((ok, bad) => {
    const t = d.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t, (v) => { result = v; })).catch(bad);
    t.oncomplete = () => ok(result);
    t.onerror = () => bad(t.error);
    t.onabort = () => bad(t.error || new Error("This computer's browser storage is full"));
  });
}

const get = (store, key) => new Promise((ok, bad) => { const r = store.get(key); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });

// game: metadata record. blobs: [{ key, blob }] to write. drop: keys to delete.
export const saveGame = (game, blobs = [], drop = []) =>
  run(["games", "blobs"], "readwrite", (t) => {
    t.objectStore("games").put(game);
    const b = t.objectStore("blobs");
    for (const x of blobs) b.put(x.blob, x.key);
    for (const k of drop) b.delete(k);
  });

export const loadGame = (id) =>
  run(["games", "blobs"], "readonly", async (t, done) => {
    const game = await get(t.objectStore("games"), id);
    if (!game) return done(null);
    const b = t.objectStore("blobs");
    for (const f of game.files) {
      f.blob = await get(b, f.origKey);
      f.fixedBlob = f.fixedKey ? await get(b, f.fixedKey) : null;
    }
    done(game);
  });

export const deleteGame = (id) =>
  run(["games", "blobs"], "readwrite", (t) => {
    t.objectStore("games").delete(id);
    t.objectStore("blobs").delete(IDBKeyRange.bound(`${id}/`, `${id}/\uffff`));
  });

export const listGames = (venueId) =>
  run(["games"], "readonly", async (t, done) => {
    const all = await new Promise((ok, bad) => { const r = t.objectStore("games").getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
    done(all.filter((g) => g.venueId === venueId).sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.savedAt - a.savedAt));
  });
