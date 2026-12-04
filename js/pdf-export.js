// pdf-export.js: a note as a PDF file. Each page is drawn exactly as it looks in the app (paper, imported slides,
// every writing tool) at 200 dpi and stored in the PDF as a JPEG, so the file opens and prints anywhere.
import { store } from './db.js';
import { PAGE_W, offsets, bbox, renderRegion } from './ink.js';

const PX = 1700; // page width in pixels: 8.5 inches at 200 dpi
const PT = 612; // page width in PDF points: 8.5 inches

/** Render a note to a PDF Blob. onProgress(done, total) after each page. */
export async function notePDF(note, onProgress) {
  const pages = await store.pages(note), offs = offsets(pages);
  // Leave out the blank pages at the end (a stroke that runs onto a page keeps it).
  let last = 0;
  pages.forEach((p, i) => {
    if (p.bg || p.strokes.length) last = Math.max(last, i);
    for (const s of p.strokes) {
      const bottom = offs[i] + bbox(s)[3];
      while (last < pages.length - 1 && offs[last + 1] < bottom - 0.01) last++;
    }
  });
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d'), out = [];
  try {
    for (let i = 0; i <= last; i++) {
      if (onProgress) onProgress(i, last + 1);
      const p = pages[i], units = offs[i + 1] - offs[i];
      canvas.width = PX;
      canvas.height = Math.round((units * PX) / PAGE_W);
      const bgs = new Map();
      if (p.bg) { const img = await store.bitmap(p.bg); if (img) bgs.set(p.id, img); }
      renderRegion(ctx, note, pages, offs[i], offs[i], offs[i + 1], PX, { offs, bgs });
      for (const img of bgs.values()) if (img.close) img.close();
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
      if (!blob) throw new Error('Could not draw page ' + (i + 1));
      out.push({ w: canvas.width, h: canvas.height, size: [PT, Math.round(((PT * units) / PAGE_W) * 100) / 100], jpeg: new Uint8Array(await blob.arrayBuffer()) });
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
  if (onProgress) onProgress(last + 1, last + 1);
  return new Blob(buildPDF(out, note.title), { type: 'application/pdf' });
}

/** A file name for the note: its title without characters that file systems refuse. */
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

/**
 * A minimal PDF: catalog, page tree, document info, and for each page a page object, a content stream that
 * paints one full-page image, and the JPEG itself (DCTDecode). Returns the file as a list of byte chunks.
 */
function buildPDF(pages, title) {
  const enc = new TextEncoder(), parts = [], at = [];
  let size = 0;
  const add = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); size += b.length; };
  const obj = (n, ...body) => { at[n] = size; add(`${n} 0 obj\n`); for (const b of body) add(b); add('\nendobj\n'); };
  add('%PDF-1.4\n');
  add(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  const kids = pages.map((_, j) => `${4 + 3 * j} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  obj(3, `<< /Title ${pdfText(title || 'Note')} /Producer (Best Notes) /CreationDate (${pdfDate()}) >>`);
  pages.forEach((p, j) => {
    const n = 4 + 3 * j, [W, H] = p.size, draw = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`, p.jpeg, '\nendstream');
  });
  const xref = size, count = 4 + 3 * pages.length;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) table += String(at[n]).padStart(10, '0') + ' 00000 n \n';
  add(table);
  add(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return parts;
}
