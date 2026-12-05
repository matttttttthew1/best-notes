// pdf-export.js: notes as PDF files. Each page is drawn exactly as it looks in the app (paper, imported slides,
// photos, every writing tool) and stored in the PDF as a JPEG, so the file opens and prints anywhere. Each page also carries
// its note's title as invisible text, so search, and AI tools such as Claude, know which note a page came from.
import { store } from './db.js';
import { PAGE_W, offsets, bbox, renderRegion, photosIn } from './ink.js';

const PT = 612; // page width in PDF points: 8.5 inches
const NOTE = { px: 1700, q: 0.9 }; // a whole note: 200 dpi, for printing
const TODAY = { px: 1400, q: 0.85 }; // a day's pages, for reading on screen: 165 dpi, smaller files

/** The last page of a note worth exporting: blank pages at the end are left out (a stroke that runs onto a page keeps it). */
function lastUsed(pages, offs) {
  let last = 0;
  pages.forEach((p, i) => {
    if (p.bg || p.strokes.length) last = Math.max(last, i);
    for (const s of p.strokes) {
      const bottom = offs[i] + bbox(s)[3];
      while (last < pages.length - 1 && offs[last + 1] < bottom - 0.01) last++;
    }
  });
  return last;
}

const label = (note, i, count) => `${note.title} (page ${i + 1} of ${count})`;

/** Draw each job { note, pages, offs, i, label } (page i of a note) into a JPEG. onProgress(done, total) after each. */
async function draw(jobs, { px, q }, onProgress) {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d'), out = [];
  try {
    for (let j = 0; j < jobs.length; j++) {
      if (onProgress) onProgress(j, jobs.length);
      const { note, pages, offs, i } = jobs[j], p = pages[i], units = offs[i + 1] - offs[i];
      canvas.width = px;
      canvas.height = Math.round((units * px) / PAGE_W);
      const bgs = new Map(), pics = new Map();
      if (p.bg) { const img = await store.bitmap(p.bg); if (img) bgs.set(p.id, img); }
      for (const id of photosIn(pages, offs, offs[i], offs[i + 1])) { const img = await store.bitmap(id); if (img) pics.set(id, img); }
      renderRegion(ctx, note, pages, offs[i], offs[i], offs[i + 1], px, { offs, bgs, pics });
      for (const img of [...bgs.values(), ...pics.values()]) if (img.close) img.close();
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
      if (!blob) throw new Error('Could not draw page ' + (i + 1));
      out.push({ w: canvas.width, h: canvas.height, size: [PT, Math.round(((PT * units) / PAGE_W) * 100) / 100], jpeg: new Uint8Array(await blob.arrayBuffer()), label: jobs[j].label });
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
  if (onProgress) onProgress(jobs.length, jobs.length);
  return out;
}

/** Render a note to a PDF Blob. onProgress(done, total) after each page. */
export async function notePDF(note, onProgress) {
  const pages = await store.pages(note), offs = offsets(pages), last = lastUsed(pages, offs), jobs = [];
  for (let i = 0; i <= last; i++) jobs.push({ note, pages, offs, i, label: label(note, i, last + 1) });
  return new Blob(buildPDF(await draw(jobs, NOTE, onProgress), note.title), { type: 'application/pdf' });
}

/**
 * One PDF of every page written on since `since` (ms) in these notes: oldest note first, pages in order, plus any
 * page that ink from those pages runs onto. Returns { blob, pages, notes } or null if there are none.
 */
export async function todayPDF(notes, since, title, onProgress) {
  const jobs = [], from = new Set();
  for (const note of [...notes].sort((a, b) => a.created - b.created)) {
    if ((note.updated || 0) < since) continue;
    const pages = await store.pages(note), offs = offsets(pages), last = lastUsed(pages, offs), take = new Set();
    for (let i = 0; i <= last; i++) {
      const p = pages[i];
      // Pages you wrote on today, and those your writing runs onto. Imported slides only if you wrote on them: the
      // slides themselves are better shared as the original file. Pages saved before pages kept their own time count
      // from when the note was made.
      if (!p.strokes.length || (p.updated || note.created || 0) < since) continue;
      take.add(i);
      for (const s of p.strokes) {
        const bottom = offs[i] + bbox(s)[3];
        for (let j = i + 1; j <= last && offs[j] < bottom - 0.01; j++) take.add(j);
      }
    }
    for (const i of [...take].sort((a, b) => a - b)) { jobs.push({ note, pages, offs, i, label: label(note, i, last + 1) }); from.add(note.id); }
  }
  if (!jobs.length) return null;
  const blob = new Blob(buildPDF(await draw(jobs, TODAY, onProgress), title), { type: 'application/pdf' });
  return { blob, pages: jobs.length, notes: from.size };
}

/** A file name from a title: without characters that file systems refuse. */
export const pdfName = (title) => (String(title).replace(/\s*[\\/:*?"<>|\u0000-\u001f]+\s*/g, ' - ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Note') + '.pdf';

// PDF text string that can hold any characters: UTF-16 with a byte-order mark, written in hex.
function pdfText(s) {
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return '<' + hex + '>';
}
function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
// Page text uses Helvetica's WinAnsi characters: Latin letters, accents, curly quotes and dashes. Others become '?'.
const ANSI = { '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e,
  '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f };
function ansiHex(s) {
  let hex = '';
  for (const ch of s) {
    const c = ch.codePointAt(0), b = (c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff) ? c : ANSI[ch] || 0x3f;
    hex += b.toString(16).toUpperCase().padStart(2, '0');
  }
  return '<' + hex + '>';
}

/**
 * A minimal PDF: catalog, page tree, document info, one font, and for each page a page object, a content stream that
 * paints one full-page image (and the page's label as invisible text), and the JPEG itself (DCTDecode).
 * Returns the file as a list of byte chunks.
 */
function buildPDF(pages, title) {
  const enc = new TextEncoder(), parts = [], at = [];
  let size = 0;
  const add = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); size += b.length; };
  const obj = (n, ...body) => { at[n] = size; add(`${n} 0 obj\n`); for (const b of body) add(b); add('\nendobj\n'); };
  add('%PDF-1.4\n');
  add(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  const kids = pages.map((_, j) => `${5 + 3 * j} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  obj(3, `<< /Title ${pdfText(title || 'Note')} /Producer (Best Notes) /CreationDate (${pdfDate()}) >>`);
  obj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  pages.forEach((p, j) => {
    const n = 5 + 3 * j, [W, H] = p.size;
    let paint = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    if (p.label) paint += `\nBT 3 Tr /F1 9 Tf 1 0 0 1 18 ${Math.max(0, H - 22).toFixed(2)} Tm ${ansiHex(p.label)} Tj ET`; // 3 Tr: invisible
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> /Font << /F1 4 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${paint.length} >>\nstream\n${paint}\nendstream`);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`, p.jpeg, '\nendstream');
  });
  const xref = size, count = 5 + 3 * pages.length;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) table += String(at[n]).padStart(10, '0') + ' 00000 n \n';
  add(table);
  add(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return parts;
}
