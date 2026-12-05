// backup.js: every note on this iPad in one file, and back again.
// A backup is an ordinary .zip (stored, not compressed: imported pages are JPEGs already):
//   README.txt   what the file is and how to restore it
//   notes.json   folders, notes, pages and their strokes, thumbnails, imported-page records, settings
//   data.bin     the strokes' points, one list after another (notes.json says where each list is)
//   files/...    imported PDF pages and photos, as JPEG
// Restoring adds what this iPad doesn't have and never replaces a note that is newer here.
import { raw, STORE_NAMES, uid } from './db.js';

const FORMAT = 1;
const SIG = { local: 0x04034b50, central: 0x02014b50, end: 0x06054b50 };
// Typed arrays a record may hold (strokes keep their points in a Float32Array).
const VIEWS = { Float32Array, Float64Array, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array };
const kind = (v) => Object.prototype.toString.call(v).slice(8, -1);

export class BackupError extends Error {
  constructor(why) { super(why); this.name = 'BackupError'; this.why = why; }
}
/** A sentence for the person restoring. */
export function backupError(err) {
  const why = err && err.why;
  if (why === 'not') return 'That file isn’t a Best Notes backup.';
  if (why === 'newer') return 'This backup is from a newer Best Notes. Close the app, open it again to update it, then try again.';
  if (why === 'damaged') return 'This backup is damaged, so it can’t be restored.';
  if (err && err.name === 'QuotaExceededError') return 'There isn’t enough storage space on this iPad.';
  return 'Couldn’t read this backup.';
}

const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// ---------------- CRC-32, which every zip entry carries ----------------
const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[n] = c >>> 0;
}
/** CRC of bytes, carrying on from crc (the CRC of everything before them). */
function crc32(bytes, crc = 0) {
  let c = ~crc;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}
const bytesOf = (v) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

// ---------------- writing a zip ----------------
class ZipWriter {
  constructor() {
    const d = new Date();
    this.time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    this.date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    this.parts = []; this.dir = []; this.size = 0;
  }
  /** One entry: its contents as Blobs and byte arrays, with their CRC and total length worked out beforehand. */
  add(name, parts, crc, length) {
    const nm = new TextEncoder().encode(name), hd = new DataView(new ArrayBuffer(30));
    hd.setUint32(0, SIG.local, true);
    hd.setUint16(4, 20, true);
    hd.setUint16(6, 0x0800, true); // names are UTF-8
    hd.setUint16(10, this.time, true);
    hd.setUint16(12, this.date, true);
    hd.setUint32(14, crc, true);
    hd.setUint32(18, length, true);
    hd.setUint32(22, length, true);
    hd.setUint16(26, nm.length, true);
    this.dir.push({ nm, crc, length, at: this.size });
    this.parts.push(hd.buffer, nm, ...parts);
    this.size += 30 + nm.length + length;
    if (this.size > 0xffffffff) throw new Error('Backup over 4 GB');
  }
  addBytes(name, bytes) { this.add(name, [bytes], crc32(bytes), bytes.length); }
  finish() {
    const start = this.size;
    let len = 0;
    for (const e of this.dir) {
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, SIG.central, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(8, 0x0800, true);
      c.setUint16(12, this.time, true);
      c.setUint16(14, this.date, true);
      c.setUint32(16, e.crc, true);
      c.setUint32(20, e.length, true);
      c.setUint32(24, e.length, true);
      c.setUint16(28, e.nm.length, true);
      c.setUint32(42, e.at, true);
      this.parts.push(c.buffer, e.nm);
      len += 46 + e.nm.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, SIG.end, true);
    end.setUint16(8, this.dir.length, true);
    end.setUint16(10, this.dir.length, true);
    end.setUint32(12, len, true);
    end.setUint32(16, start, true);
    this.parts.push(end.buffer);
    return new Blob(this.parts, { type: 'application/zip' });
  }
}

// ---------------- reading a zip ----------------
// Reads only what it needs from the file. Also takes a zip made by other apps (for example the Files app's
// Compress, after a backup was opened and unpacked), whose entries sit in a folder and may be compressed.
async function openZip(file) {
  const n = Math.min(file.size, 22 + 65535);
  if (n < 22) throw new BackupError('not');
  const tail = new DataView(await file.slice(file.size - n).arrayBuffer());
  let e = -1;
  for (let i = n - 22; i >= 0; i--) if (tail.getUint32(i, true) === SIG.end) { e = i; break; }
  if (e < 0) throw new BackupError('not');
  const count = tail.getUint16(e + 10, true), len = tail.getUint32(e + 12, true), at = tail.getUint32(e + 16, true);
  if (at + len > file.size) throw new BackupError('damaged');
  const cd = new DataView(await file.slice(at, at + len).arrayBuffer()), names = new TextDecoder();
  const entries = new Map();
  for (let i = 0, p = 0; i < count; i++) {
    if (p + 46 > len || cd.getUint32(p, true) !== SIG.central) throw new BackupError('damaged');
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    entries.set(names.decode(new Uint8Array(cd.buffer, p + 46, nl)), {
      method: cd.getUint16(p + 10, true), crc: cd.getUint32(p + 16, true), size: cd.getUint32(p + 20, true), at: cd.getUint32(p + 42, true),
    });
    p += 46 + nl + xl + cl;
  }
  /** An entry's contents, as a Blob. */
  async function read(entry) {
    const hd = new DataView(await file.slice(entry.at, entry.at + 30).arrayBuffer());
    if (hd.byteLength < 30 || hd.getUint32(0, true) !== SIG.local) throw new BackupError('damaged');
    const start = entry.at + 30 + hd.getUint16(26, true) + hd.getUint16(28, true), data = file.slice(start, start + entry.size);
    if (entry.method === 0) return data;
    if (entry.method === 8 && self.DecompressionStream) return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    throw new BackupError('damaged');
  }
  return { entries, read };
}

// ---------------- records to JSON and back ----------------
// Typed arrays go into data.bin and Blobs into files/; the JSON keeps where each one went.
function encoder() {
  const views = [], files = [];
  let size = 0;
  const enc = (v) => {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(enc);
    if (v instanceof Blob) {
      const ext = v.type === 'image/jpeg' ? '.jpg' : v.type === 'image/png' ? '.png' : '.bin';
      const path = `files/${files.length + 1}${ext}`;
      files.push({ path, blob: v });
      return { $blob: [path, v.type] };
    }
    if (ArrayBuffer.isView(v)) {
      const type = kind(v);
      if (!VIEWS[type]) throw new Error('Can’t back up a ' + type);
      const at = size;
      views.push(bytesOf(v));
      size += v.byteLength;
      return { $a: [type, at, v.length] };
    }
    if (v instanceof ArrayBuffer) {
      const at = size;
      views.push(new Uint8Array(v));
      size += v.byteLength;
      return { $a: ['ArrayBuffer', at, v.byteLength] };
    }
    const o = {};
    for (const k of Object.keys(v)) o[k] = enc(v[k]);
    return o;
  };
  return { enc, views, files, size: () => size };
}

/** A file in the backup, read when it is needed. */
class Pending {
  constructor(load) { this.load = load; }
}

function decoder(bin, load) {
  const one = (o, key) => o[key] !== undefined && Object.keys(o).length === 1;
  const dec = (v) => {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(dec);
    if (one(v, '$a')) {
      const [type, at, n] = v.$a;
      if (type === 'ArrayBuffer') return bin.slice(at, at + n);
      const T = VIEWS[type];
      if (!T || at + n * T.BYTES_PER_ELEMENT > bin.byteLength) throw new BackupError('damaged');
      return new T(bin.slice(at, at + n * T.BYTES_PER_ELEMENT)); // a copy: a view into data.bin would store all of it
    }
    if (one(v, '$blob')) return new Pending(() => load(v.$blob[0], v.$blob[1]));
    const o = {};
    for (const k of Object.keys(v)) o[k] = dec(v[k]);
    return o;
  };
  return dec;
}

const README = (when) => `Best Notes backup, made ${when}.

To restore it: open Best Notes, tap Backup at the top of the home screen, then "Restore from a backup", and pick this .zip file.
Restoring adds the notes in it to the iPad. Notes that are newer on the iPad are kept as they are, and nothing on the iPad is deleted.

notes.json holds the folders, notes and pages; data.bin holds the points of every stroke; files/ holds imported PDF pages and photos.
`;

/** Every folder, note, page and imported page image, as one .zip. onProgress(done, total) while files are added. */
export async function makeBackup(onProgress) {
  const data = {};
  for (const s of STORE_NAMES) data[s] = await raw.all(s);
  data.images = data.images.filter((i) => i.noteId !== 'clipboard'); // photos that were copied, not part of any note
  const E = encoder(), stores = {};
  for (const s of STORE_NAMES) stores[s] = data[s].map(E.enc);
  const settings = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('bn.') && k !== 'bn.lastBackup' && k !== 'bn.clipboard') settings[k] = localStorage.getItem(k); // not what was last copied
  }
  const created = Date.now();
  const counts = { folders: data.folders.length, notes: data.notes.length, pages: data.pages.length, images: data.images.length };
  const head = { app: 'Best Notes', format: FORMAT, created, counts, stores, settings };
  const zip = new ZipWriter(), text = new TextEncoder();
  zip.addBytes('README.txt', text.encode(README(new Date(created).toLocaleString())));
  zip.addBytes('notes.json', text.encode(JSON.stringify(head)));
  let crc = 0;
  for (const v of E.views) crc = crc32(v, crc);
  zip.add('data.bin', E.views, crc, E.size());
  for (let i = 0; i < E.files.length; i++) {
    if (onProgress) onProgress(i, E.files.length);
    const f = E.files[i], bytes = new Uint8Array(await f.blob.arrayBuffer());
    zip.add(f.path, [f.blob], crc32(bytes), bytes.length);
  }
  if (onProgress) onProgress(E.files.length, E.files.length);
  return { blob: zip.finish(), name: `Best Notes backup ${isoDate(new Date(created))}.zip`, counts };
}

/** Open a backup file: checks it and reads what it holds, without changing anything. */
export async function readBackup(file) {
  const zip = await openZip(file);
  const key = [...zip.entries.keys()].find((k) => /(^|\/)notes\.json$/.test(k) && !k.startsWith('__MACOSX/'));
  if (!key) throw new BackupError('not');
  const dir = key.slice(0, -'notes.json'.length), entry = (name) => zip.entries.get(dir + name);
  const jsonEntry = zip.entries.get(key), jsonBytes = new Uint8Array(await (await zip.read(jsonEntry)).arrayBuffer());
  if (crc32(jsonBytes) !== jsonEntry.crc) throw new BackupError('damaged');
  let head;
  try { head = JSON.parse(new TextDecoder().decode(jsonBytes)); } catch (_) { throw new BackupError('damaged'); }
  if (!head || head.app !== 'Best Notes' || !head.stores) throw new BackupError('not');
  if (head.format > FORMAT) throw new BackupError('newer');
  const binEntry = entry('data.bin');
  const bin = binEntry ? await (await zip.read(binEntry)).arrayBuffer() : new ArrayBuffer(0);
  if (binEntry && crc32(new Uint8Array(bin)) !== binEntry.crc) throw new BackupError('damaged');
  const load = async (path, type) => {
    const e = entry(path);
    if (!e) throw new BackupError('damaged');
    return new Blob([await (await zip.read(e)).arrayBuffer()], { type }); // a copy in memory, not a slice of the picked file
  };
  const dec = decoder(bin, load), stores = {};
  for (const [s, list] of Object.entries(head.stores)) stores[s] = Array.isArray(list) ? list.map(dec) : [];
  return { head, stores };
}

/**
 * Add a backup's notes to this iPad. A note that is newer here (or the same) is kept; an older one is replaced by the
 * backup's version, pages and all. Nothing missing from the backup is deleted. onProgress(done, total) per note.
 */
export async function restoreBackup(bk, onProgress) {
  const S = bk.stores, result = { added: 0, updated: 0, same: 0, kept: 0, folders: 0 }; // kept: newer here
  const folders = new Map((await raw.all('folders')).map((f) => [f.id, f]));
  for (const f of S.folders || []) {
    if (folders.has(f.id)) continue;
    await raw.put('folders', f);
    folders.set(f.id, f);
    result.folders++;
  }
  const byNote = (list) => {
    const m = new Map();
    for (const x of list || []) { if (!m.has(x.noteId)) m.set(x.noteId, []); m.get(x.noteId).push(x); }
    return m;
  };
  const pages = byNote(S.pages), images = byNote(S.images), thumbs = new Map((S.thumbs || []).map((t) => [t.id, t]));
  const notes = S.notes || [];
  let spare = null; // for notes whose folder isn't in the backup
  for (let i = 0; i < notes.length; i++) {
    if (onProgress) onProgress(i, notes.length);
    const n = notes[i], here = await raw.get('notes', n.id);
    if (here && (here.updated || 0) >= (n.updated || 0)) { if (here.updated > n.updated) result.kept++; else result.same++; continue; }
    if (!folders.has(n.folderId)) {
      if (!spare) {
        const now = Date.now();
        spare = { id: uid(), name: 'Restored notes', color: '#5E6470', created: now, updated: now };
        await raw.put('folders', spare);
        folders.set(spare.id, spare);
        result.folders++;
      }
      n.folderId = spare.id;
    }
    const imgs = [];
    for (const im of images.get(n.id) || []) imgs.push(Object.assign({}, im, { blob: im.blob instanceof Pending ? await im.blob.load() : im.blob }));
    if (imgs.length) await raw.put('images', imgs);
    const ps = pages.get(n.id) || [];
    if (ps.length) await raw.put('pages', ps);
    if (thumbs.has(n.id)) await raw.put('thumbs', thumbs.get(n.id));
    if (here) { // the older copy here: drop its pages and images that the backup's version doesn't have
      const keep = new Set(n.pageIds || []), gone = (here.pageIds || []).filter((id) => !keep.has(id));
      if (gone.length) await raw.del('pages', gone);
      const keepImg = new Set(imgs.map((x) => x.id)), old = (await raw.all('images', 'noteId', n.id)).filter((x) => !keepImg.has(x.id));
      if (old.length) await raw.del('images', old.map((x) => x.id));
    }
    await raw.put('notes', n); // last, so an interrupted restore is simply finished by restoring again
    if (here) result.updated++; else result.added++;
  }
  if (onProgress) onProgress(notes.length, notes.length);
  // Settings (pens, paper, smoothing) only where this iPad has none yet, as on a new iPad.
  for (const [k, v] of Object.entries(bk.head.settings || {})) {
    try { if (localStorage.getItem(k) == null) localStorage.setItem(k, v); } catch (_) { /* private mode */ }
  }
  return result;
}
