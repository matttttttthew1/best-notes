// db.js: on-device storage for folders, notes, pages, thumbnails and imported page images.
// Uses IndexedDB; falls back to memory (nothing saved) if the browser blocks it.
import { upgrade } from './ink.js';

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const NAME = 'best-notes', VERSION = 2;
// store name -> indexed field. images: pages imported from a PDF and photos, as JPEG blobs (noteId 'clipboard': photos
// that were copied, kept for pasting).
const STORES = { folders: null, notes: 'folderId', pages: 'noteId', thumbs: null, images: 'noteId' };

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (tx) => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = tx.onabort = () => rej(tx.error);
});
const list = (x) => (Array.isArray(x) ? x : [x]);

function openIDB(onWait) {
  return new Promise((res, rej) => {
    if (!self.indexedDB) return rej(new Error('IndexedDB missing'));
    // Some browsers never answer when storage is turned off: give up after 5 s and keep notes in memory.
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
    // An older copy of the app, open in another tab, holds the notes at the old layout. Storage works, so
    // don't fall back to memory (an empty library, nothing saved): wait for that tab to close.
    r.onblocked = () => { clearTimeout(timer); if (onWait) onWait(); };
    r.onsuccess = () => {
      clearTimeout(timer);
      const idb = r.result;
      // A newer copy of the app needs to change the layout: step aside, then reload to run the newer copy.
      idb.onversionchange = () => { idb.close(); location.reload(); };
      res(idb);
    };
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
  keys(store, index, key) { return req(this.db.transaction(store).objectStore(store).index(index).getAllKeys(key)); }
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
  async keys(store, index, key) { return [...this.m[store].values()].filter((o) => o[index] === key).map((o) => o.id); }
  async put(store, items) { for (const it of list(items)) this.m[store].set(it.id, copy(it)); }
  async del(store, ids) { for (const id of list(ids)) this.m[store].delete(id); }
}

let db = new Memory();
/** Open storage. onWait() is called if another tab must close first. */
export async function openStore(onWait) {
  try {
    db = new IDB(await openIDB(onWait));
  } catch (e) {
    if (e && e.name === 'VersionError') throw e; // a newer copy of the app has updated the notes: this copy can't read them
    console.warn('Best Notes: storage unavailable, using memory.', e);
  }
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
    const imgs = await db.getAll('images', 'noteId', n.id);
    if (imgs.length) await db.del('images', imgs.map((i) => i.id));
    await db.del('thumbs', n.id);
    await db.del('notes', n.id);
  },
  /** A note's pages, in order. Strokes saved by the first version are converted as they load. */
  async pages(note) {
    const out = await Promise.all(note.pageIds.map((id) => db.get('pages', id)));
    return out.map((p, i) => {
      p = p || { id: note.pageIds[i], noteId: note.id, strokes: [] };
      p.strokes = p.strokes.map(upgrade);
      return p;
    });
  },
  savePages: (pages) => db.put('pages', pages),
  deletePages: (ids) => db.del('pages', ids),
  thumb: (id) => db.get('thumbs', id).then((t) => (t ? t.data : null)),
  saveThumb: (id, data) => db.put('thumbs', { id, data }),
  image: (id) => db.get('images', id).then((i) => (i ? i.blob : null)),
  /** An imported page image, decoded for drawing (width: decode it smaller, e.g. for thumbnails). */
  bitmap: (id, width) => store.image(id).then((b) => (b ? decodeImage(b, width) : null)),
  saveImages: (items) => db.put('images', items), // [{ id, noteId, blob }]
  deleteImages: (ids) => db.del('images', ids),
  /** Ids of a note's images (imported pages and photos), without reading the images. */
  imageIds: (noteId) => db.keys('images', 'noteId', noteId),
};

/** Every store by name, record for record, for backups (backup.js). */
export const STORE_NAMES = Object.keys(STORES);
export const raw = {
  all: (s, index, key) => db.getAll(s, index, key),
  get: (s, id) => db.get(s, id),
  put: (s, items) => db.put(s, items),
  del: (s, ids) => db.del(s, ids),
};

/**
 * A photo or screenshot made ready to keep: at most `max` px on its longer side, as a JPEG (transparent parts white).
 * Decoded through an <img>, which turns camera photos the right way up. Returns { blob, w, h }.
 */
export async function shrinkImage(file, max = 2048) {
  const url = URL.createObjectURL(file), im = new Image();
  try {
    im.src = url;
    await im.decode();
  } finally { URL.revokeObjectURL(url); }
  const f = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
  const w = Math.max(1, Math.round(im.naturalWidth * f)), h = Math.max(1, Math.round(im.naturalHeight * f));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(im, 0, 0, w, h);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9));
  c.width = c.height = 0;
  if (!blob) throw new Error('Could not read that picture');
  return { blob, w, h };
}

/** Decode an image blob for drawing on a canvas. */
export async function decodeImage(blob, width) {
  if (self.createImageBitmap) {
    if (width) { try { return await createImageBitmap(blob, { resizeWidth: width, resizeQuality: 'high' }); } catch (_) { /* older Safari: decode full size */ } }
    try { return await createImageBitmap(blob); } catch (_) { /* fall back to an <img> */ }
  }
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob), im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); res(im); };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not decode image')); };
    im.src = url;
  });
}
