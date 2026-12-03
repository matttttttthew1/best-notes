// db.js: on-device storage for folders, notes, pages and thumbnails.
// Uses IndexedDB; falls back to memory (nothing saved) if the browser blocks it.
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const NAME = 'best-notes', VERSION = 1;
const STORES = { folders: null, notes: 'folderId', pages: 'noteId', thumbs: null };

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (tx) => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = tx.onabort = () => rej(tx.error);
});
const list = (x) => (Array.isArray(x) ? x : [x]);

function openIDB() {
  return new Promise((res, rej) => {
    if (!self.indexedDB) return rej(new Error('IndexedDB missing'));
    const timer = setTimeout(() => rej(new Error('IndexedDB timed out')), 5000);
    let r;
    try { r = indexedDB.open(NAME, VERSION); } catch (e) { clearTimeout(timer); return rej(e); }
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const [name, index] of Object.entries(STORES)) {
        if (db.objectStoreNames.contains(name)) continue;
        const os = db.createObjectStore(name, { keyPath: 'id' });
        if (index) os.createIndex(index, index);
      }
    };
    r.onsuccess = () => { clearTimeout(timer); res(r.result); };
    r.onerror = () => { clearTimeout(timer); rej(r.error); };
  });
}

class IDB {
  constructor(db) { this.db = db; this.persistent = true; }
  getAll(store, index, key) {
    const os = this.db.transaction(store).objectStore(store);
    return req(index ? os.index(index).getAll(key) : os.getAll());
  }
  get(store, id) { return req(this.db.transaction(store).objectStore(store).get(id)); }
  put(store, items) {
    const tx = this.db.transaction(store, 'readwrite'), os = tx.objectStore(store);
    for (const it of list(items)) os.put(it);
    return done(tx);
  }
  del(store, ids) {
    const tx = this.db.transaction(store, 'readwrite'), os = tx.objectStore(store);
    for (const id of list(ids)) os.delete(id);
    return done(tx);
  }
}

const copy = (o) => (o && typeof structuredClone === 'function' ? structuredClone(o) : o);
class Memory {
  constructor() { this.persistent = false; this.m = {}; for (const k in STORES) this.m[k] = new Map(); }
  async getAll(store, index, key) {
    const all = [...this.m[store].values()];
    return (index ? all.filter((o) => o[index] === key) : all).map(copy);
  }
  async get(store, id) { return copy(this.m[store].get(id)); }
  async put(store, items) { for (const it of list(items)) this.m[store].set(it.id, copy(it)); }
  async del(store, ids) { for (const id of list(ids)) this.m[store].delete(id); }
}

let db = new Memory();
export async function openStore() {
  try { db = new IDB(await openIDB()); } catch (e) { console.warn('Best Notes: storage unavailable, using memory.', e); }
  return db;
}

export const store = {
  get persistent() { return db.persistent; },
  folders: () => db.getAll('folders'),
  folder: (id) => db.get('folders', id),
  saveFolder: (f) => db.put('folders', f),
  async deleteFolder(id) {
    for (const n of await db.getAll('notes', 'folderId', id)) await store.deleteNote(n);
    await db.del('folders', id);
  },
  notes: (folderId) => db.getAll('notes', 'folderId', folderId),
  allNotes: () => db.getAll('notes'),
  note: (id) => db.get('notes', id),
  saveNote: (n) => db.put('notes', n),
  async deleteNote(n) {
    if (n.pageIds.length) await db.del('pages', n.pageIds);
    await db.del('thumbs', n.id);
    await db.del('notes', n.id);
  },
  async pages(note) {
    const out = await Promise.all(note.pageIds.map((id) => db.get('pages', id)));
    return out.map((p, i) => p || { id: note.pageIds[i], noteId: note.id, strokes: [] });
  },
  savePages: (pages) => db.put('pages', pages),
  thumb: (id) => db.get('thumbs', id).then((t) => (t ? t.data : null)),
  saveThumb: (id, data) => db.put('thumbs', { id, data }),
};
