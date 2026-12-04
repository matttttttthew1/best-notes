// pdf-import.js: a new note from a PDF (lecture slides, handouts), to write on.
// Each PDF page is drawn once into a JPEG kept on the device, and the note's pages take each PDF page's shape.
// pdf.js (Mozilla, Apache License 2.0) does the drawing; it is loaded only when you import.
import { store, uid } from './db.js';
import { PAGE_W, PAGE_H } from './ink.js';

const PX = 2000; // width of each stored page image (about 235 dpi on a Letter page)
const base = new URL('./vendor/pdfjs/', import.meta.url).href;
const titleOf = (name) => String(name).replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim().slice(0, 80) || 'Imported PDF';

/** Import a PDF File into folder. pattern: page style for blank pages added after it. onProgress(done, total). */
export async function importPDF(file, folder, pattern, onProgress) {
  const pdfjs = await import('./vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({
    data, wasmUrl: base + 'wasm/', standardFontDataUrl: base + 'standard_fonts/', iccUrl: base + 'iccs/',
    isEvalSupported: false, enableXfa: false,
  });
  const doc = await task.promise;
  const now = Date.now(), total = doc.numPages;
  const note = { id: uid(), folderId: folder.id, title: titleOf(file.name), paper: 'white', pattern, created: now, updated: now, pageIds: [] };
  const pages = [], saved = [];
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  // the folder view shows the top of the note, one Letter page tall
  const thumb = document.createElement('canvas'), tctx = thumb.getContext('2d');
  thumb.width = 360;
  thumb.height = Math.round((360 * PAGE_H) / PAGE_W);
  tctx.fillStyle = '#FFFFFF';
  tctx.fillRect(0, 0, thumb.width, thumb.height);
  let ty = 0;
  try {
    for (let n = 1; n <= total; n++) {
      if (onProgress) onProgress(n - 1, total);
      const page = await doc.getPage(n), one = page.getViewport({ scale: 1 });
      const scale = Math.min(PX / one.width, Math.sqrt(9e6 / (one.width * one.height))); // tall pages: stay under 9 MP
      const vp = page.getViewport({ scale });
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, background: '#FFFFFF' }).promise;
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.88));
      if (!blob) throw new Error('Could not draw page ' + n);
      const img = { id: uid(), noteId: note.id, blob };
      await store.saveImages([img]);
      saved.push(img.id);
      const h = Math.round(((PAGE_W * one.height) / one.width) * 100) / 100;
      pages.push({ id: uid(), noteId: note.id, strokes: [], bg: img.id, h, updated: now });
      if (ty < thumb.height) { const th = (360 * h) / PAGE_W; tctx.drawImage(canvas, 0, ty, 360, th); ty += th; }
      page.cleanup();
    }
    if (!pages.length) throw new Error('This PDF has no pages.');
    note.pageIds = pages.map((p) => p.id);
    await store.savePages(pages);
    await store.saveThumb(note.id, thumb.toDataURL('image/jpeg', 0.82));
    await store.saveNote(note);
  } catch (err) {
    if (saved.length) store.deleteImages(saved).catch(() => {});
    throw err;
  } finally {
    task.destroy();
    canvas.width = canvas.height = 0;
  }
  if (onProgress) onProgress(total, total);
  return note;
}

/** A sentence for the person importing, from a pdf.js error. */
export function importError(err) {
  const name = err && err.name;
  if (name === 'PasswordException') return 'This PDF is protected by a password. Remove the password and try again.';
  if (name === 'InvalidPDFException') return 'This file isn’t a PDF, or it is damaged.';
  if (err && err.name === 'QuotaExceededError') return 'There isn’t enough storage space on this iPad.';
  return 'Couldn’t import this PDF.';
}
