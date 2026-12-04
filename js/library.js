// library.js: the home screen (class folders) and the inside of a folder (notes).
import { h, iconEl, sheet, menu, confirmDialog, shake, paperPicker, folderVars, loadJSON, saveJSON, progressSheet, toast } from './ui.js';
import { store, uid } from './db.js';
import { notePDF, todayPDF, pdfName } from './pdf-export.js';
import { importPDF, importError } from './pdf-import.js';
import { makeBackup, readBackup, restoreBackup, backupError, isoDate } from './backup.js';

export const FOLDER_COLORS = ['#E5484D', '#F76B15', '#F2B705', '#46A758', '#12A594', '#0B9FD6', '#2F6BEA', '#5B5BD6', '#8E4EC6', '#D6409F', '#A07653', '#5E6470'];
const plural = (n) => (n === 1 ? '1 note' : n + ' notes');
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const DAY = 864e5;

function fmtDate(t) {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today, ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
}

function folderArt(name, sub) {
  return h('div', { class: 'folder-art' },
    h('span', { class: 'f-tab' }), h('span', { class: 'f-back' }), h('span', { class: 'f-paper' }),
    h('span', { class: 'f-front' }, h('span', { class: 'f-name' }, name), h('span', { class: 'f-count' }, sub)));
}

/** New / edit folder sheet with a live preview. */
function folderSheet(f, count, onSave) {
  const st = { name: f ? f.name : '', color: f ? f.color : FOLDER_COLORS[count % FOLDER_COLORS.length] };
  const preview = h('div', { class: 'folder preview', 'aria-hidden': 'true' });
  const input = h('input', { class: 'field', value: st.name, placeholder: 'Class name, e.g. MATH 1004', maxlength: '40', autocomplete: 'off', 'aria-label': 'Folder name', enterkeyhint: 'done' });
  const custom = h('input', { type: 'color', value: st.color, 'aria-label': 'Custom colour' });
  const customSw = h('label', { class: 'swatch custom', title: 'Custom colour' }, custom);
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Folder colour' });
  const sync = () => {
    preview.style.cssText = folderVars(st.color);
    preview.replaceChildren(folderArt(st.name.trim() || 'Class name', f ? plural(count) : '0 notes'));
    let inPalette = false;
    for (const b of swatches.querySelectorAll('.swatch:not(.custom)')) {
      const on = b.dataset.c === st.color;
      inPalette = inPalette || on;
      b.setAttribute('aria-checked', String(on));
    }
    customSw.classList.toggle('on', !inPalette);
    customSw.style.setProperty('--c', st.color);
  };
  for (const c of FOLDER_COLORS) {
    swatches.append(h('button', { class: 'swatch', role: 'radio', dataset: { c }, style: `--c:${c}`, 'aria-label': 'Colour ' + c, onclick: () => { st.color = c; sync(); } }));
  }
  swatches.append(customSw);
  custom.addEventListener('input', () => { st.color = custom.value; sync(); });
  input.addEventListener('input', () => { st.name = input.value; sync(); });
  const s = sheet({
    title: f ? 'Edit folder' : 'New folder',
    body: h('div', { class: 'form' }, preview, input, h('div', { class: 'pp-label' }, 'Colour'), swatches),
    actions: [{ label: 'Cancel' }, {
      label: f ? 'Save' : 'Create', role: 'primary',
      onClick: () => {
        const name = input.value.trim();
        if (!name) { shake(input); input.focus(); return false; }
        onSave({ name, color: st.color });
      },
    }],
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.primary.click(); });
  sync();
  if (!f) input.focus();
}

const fmtBytes = (n) => (n < 1e6 ? Math.max(1, Math.round(n / 1e3)) + ' KB' : (n / 1e6).toFixed(1) + ' MB');

/**
 * A finished file: offer the iPad share sheet (Save to Files, AirDrop, the Claude app...) or a plain download.
 * onSaved() runs once the file was shared or saved.
 */
function offerFile({ blob, name, type, title, info, note, warn, saveLabel = 'Save', shareTitle, onSaved }) { // note(canShare): a tip, or null
  const file = new File([blob], name, { type }), url = URL.createObjectURL(blob);
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  const saved = () => { if (onSaved) onSaved(); };
  const save = h('a', { class: 'btn ' + (canShare ? 'btn-plain' : 'btn-primary'), href: url, download: name, onclick: saved }, saveLabel);
  const share = canShare ? h('button', { class: 'btn btn-primary', onclick: () => navigator.share({ files: [file], title: shareTitle || name }).then(saved, () => {}) }, iconEl('share', 20), 'Share…') : null;
  sheet({
    title,
    body: h('div', { class: 'form' },
      h('p', { class: 'sheet-msg' }, info),
      note && note(canShare) ? h('p', { class: 'sheet-note' }, note(canShare)) : null,
      warn ? h('p', { class: 'sheet-warn' }, warn) : null,
      h('div', { class: 'sheet-actions export-actions' }, share, save)),
    actions: [{ label: 'Done' }],
    onClose: () => setTimeout(() => URL.revokeObjectURL(url), 60000),
  });
}

/** Export a note as a PDF. */
async function exportNote(n) {
  const prog = progressSheet('Making PDF');
  let blob;
  try {
    blob = await notePDF(n, (i, total) => prog.set(i / total, `Page ${Math.min(i + 1, total)} of ${total}`));
  } catch (err) {
    console.error(err);
    prog.close();
    toast('Couldn’t make a PDF of this note.');
    return;
  }
  prog.close();
  const name = pdfName(n.title);
  offerFile({ blob, name, type: 'application/pdf', title: 'PDF ready', info: `${name} · ${fmtBytes(blob.size)}`, saveLabel: 'Save PDF', shareTitle: n.title });
}

/** One PDF of everything written on or added in a folder today, for sending on (to a Claude project, say). */
async function exportToday(folder, notes) {
  const since = new Date().setHours(0, 0, 0, 0), title = `${folder.name} ${isoDate()}`;
  const nothing = () => toast('Nothing was written in this folder today.');
  if (!notes.some((n) => (n.updated || 0) >= since)) return nothing();
  const prog = progressSheet('Making today’s PDF');
  let out;
  try {
    out = await todayPDF(notes, since, title, (i, total) => prog.set(i / total, `Page ${Math.min(i + 1, total)} of ${total}`));
  } catch (err) {
    console.error(err);
    prog.close();
    toast('Couldn’t make the PDF.');
    return;
  }
  prog.close();
  if (!out) return nothing();
  const name = pdfName(title);
  const warn = out.pages > 100 ? 'Over 100 pages: Claude reads handwriting only in PDFs of up to 100 pages.'
    : out.blob.size > 30e6 ? 'Over 30 MB: a Claude project takes files of up to 30 MB.' : null;
  offerFile({
    blob: out.blob, name, type: 'application/pdf', title: 'Today’s pages', saveLabel: 'Save PDF', shareTitle: title, warn,
    info: `${count(out.pages, 'page', 'pages')} from ${plural(out.notes)} · ${fmtBytes(out.blob.size)}`,
  });
}

// ---------------- Backup ----------------
const lastBackup = () => loadJSON('bn.lastBackup', 0);
/** A backup is due when notes changed since the last one, and that was over a week ago (or never). */
const backupDue = (notes) => notes.some((n) => (n.updated || 0) > lastBackup()) && Date.now() - lastBackup() > 7 * DAY;

/** onChange() after a backup was saved or restored, to bring the home screen up to date. */
function backupSheet(onChange) {
  const last = lastBackup();
  const picker = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
  let s = null;
  picker.addEventListener('change', () => {
    const f = picker.files && picker.files[0];
    picker.value = '';
    if (!f) return;
    s.close();
    runRestore(f, onChange);
  });
  s = sheet({
    title: 'Backup',
    body: h('div', { class: 'form' },
      h('p', { class: 'sheet-msg' }, 'Your notes are kept only on this iPad. Save a backup to Files, in iCloud Drive, every week or so.'),
      h('p', { class: 'sheet-status' + (Date.now() - last > 7 * DAY ? ' due' : '') }, last ? `Last backup: ${fmtDate(last)}` : 'No backup yet'),
      h('div', { class: 'stack' },
        h('button', { class: 'btn btn-primary', onclick: () => { s.close(); runBackup(onChange); } }, 'Back up now'),
        h('button', { class: 'btn btn-plain', onclick: () => picker.click() }, 'Restore from a backup…')),
      picker),
    actions: [{ label: 'Done' }],
  });
}

async function runBackup(onChange) {
  const prog = progressSheet('Backing up');
  prog.set(0, 'Collecting your notes');
  let out;
  try {
    out = await makeBackup((i, n) => prog.set(i / n, `Imported page ${Math.min(i + 1, n)} of ${n}`));
  } catch (err) {
    console.error(err);
    prog.close();
    toast(err && err.name === 'QuotaExceededError' ? 'There isn’t enough storage space on this iPad.' : 'Couldn’t make a backup.');
    return;
  }
  prog.close();
  const c = out.counts;
  offerFile({
    blob: out.blob, name: out.name, type: 'application/zip', title: 'Backup ready', saveLabel: 'Download',
    info: `${plural(c.notes)} in ${count(c.folders, 'folder', 'folders')} · ${fmtBytes(out.blob.size)}`,
    note: (canShare) => (canShare ? 'Tap Share…, then “Save to Files”, and pick iCloud Drive: then the backup is safe even if this iPad isn’t.'
      : 'It goes to Downloads in the Files app. Move it to iCloud Drive, so it’s safe even if this iPad isn’t.'),
    onSaved: () => { saveJSON('bn.lastBackup', Date.now()); onChange(); },
  });
}

async function runRestore(file, onChange) {
  const prog = progressSheet('Reading backup');
  prog.set(0, file.name);
  let bk;
  try {
    bk = await readBackup(file);
  } catch (err) {
    if (!err || err.name !== 'BackupError') console.error(err);
    prog.close();
    toast(backupError(err));
    return;
  }
  prog.close();
  const c = bk.head.counts || {}, made = new Date(bk.head.created);
  const ok = await confirmDialog({
    title: 'Restore this backup?', confirm: 'Restore', role: 'primary',
    message: `Made ${made.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })}: ${plural(c.notes || 0)} in ${count(c.folders || 0, 'folder', 'folders')}. Notes that are newer on this iPad are kept, and nothing here is deleted.`,
  });
  if (!ok) return;
  const run = progressSheet('Restoring');
  try {
    const r = await restoreBackup(bk, (i, n) => run.set(i / n, `Note ${Math.min(i + 1, n)} of ${n}`));
    run.close();
    const back = r.added + r.updated;
    toast(back ? `Restored ${plural(back)}.` + (r.kept ? ` Kept ${count(r.kept, 'note that is', 'notes that are')} newer here.` : '') : 'Everything in this backup is already on this iPad.');
  } catch (err) {
    console.error(err);
    run.close();
    toast(err && err.name === 'QuotaExceededError' ? 'There isn’t enough storage space on this iPad.' : 'Couldn’t finish restoring. Notes restored so far are kept: try again to finish.');
  }
  onChange();
}

function textSheet({ title, value, placeholder, confirm, onSave }) {
  const input = h('input', { class: 'field', value, placeholder, maxlength: '80', autocomplete: 'off', 'aria-label': title, enterkeyhint: 'done' });
  const s = sheet({ title, body: h('div', { class: 'form' }, input), actions: [{ label: 'Cancel' }, { label: confirm, role: 'primary', onClick: () => onSave(input.value.trim()) }] });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.primary.click(); });
  input.focus();
  input.select();
}

// ---------------- Home: folders ----------------
export async function libraryScreen(nav) {
  let folders = [], notes = [], counts = {};
  const load = async () => {
    [folders, notes] = await Promise.all([store.folders(), store.allNotes()]);
    counts = {};
    for (const n of notes) counts[n.folderId] = (counts[n.folderId] || 0) + 1;
    folders.sort((a, b) => a.created - b.created);
  };
  await load();

  const grid = h('div', { class: 'grid folder-grid' });
  const hint = h('p', { class: 'empty-hint' }, 'Make a folder for each of your classes.');
  const backupBtn = h('button', { class: 'bar-btn lib-btn', title: 'Back up your notes, or restore them', onclick: () => backupSheet(async () => { await load(); render(); }) },
    iconEl('backup'), h('span', { class: 'bar-label' }, 'Backup'));
  const el = h('section', { class: 'screen library' },
    h('div', { class: 'scroll' }, grid, hint),
    h('header', { class: 'lib-head' }, h('h1', { class: 'lib-title' }, 'Best Notes'), backupBtn));

  const edit = (f) => folderSheet(f, f ? counts[f.id] || 0 : folders.length, (data) => {
    const now = Date.now();
    if (f) Object.assign(f, data, { updated: now });
    else { f = Object.assign({ id: uid(), created: now, updated: now }, data); folders.push(f); }
    store.saveFolder(f);
    render();
  });
  const remove = async (f) => {
    const n = counts[f.id] || 0;
    const ok = await confirmDialog({ title: `Delete “${f.name}”?`, message: n ? `This deletes the folder and its ${plural(n)}. This can’t be undone.` : 'This can’t be undone.', confirm: 'Delete folder' });
    if (!ok) return;
    await store.deleteFolder(f.id);
    folders.splice(folders.indexOf(f), 1);
    render();
  };
  const card = (f, i) => {
    const n = counts[f.id] || 0;
    const c = h('div', { class: 'folder', role: 'button', tabindex: '0', 'aria-label': `${f.name}, ${plural(n)}`, style: folderVars(f.color) + `;--i:${i + 1}` },
      folderArt(f.name, plural(n)),
      h('button', { class: 'more', 'aria-label': `Options for ${f.name}`, onclick: (e) => {
        e.stopPropagation();
        menu(e.currentTarget, [
          { label: 'Rename & colour', icon: 'edit', onClick: () => edit(f) },
          { label: 'Delete folder', icon: 'trash', danger: true, onClick: () => remove(f) },
        ]);
      } }, iconEl('more')));
    c.addEventListener('click', () => nav.folder(f.id));
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nav.folder(f.id); } });
    return c;
  };
  function render() {
    grid.replaceChildren(
      h('button', { class: 'folder new', style: '--i:0', onclick: () => edit(null) }, h('span', { class: 'new-art' }, iconEl('plus', 30), h('span', null, 'New folder'))),
      ...folders.map(card));
    hint.hidden = folders.length > 0;
    backupBtn.classList.toggle('due', backupDue(notes));
    backupBtn.setAttribute('aria-label', backupDue(notes) ? 'Backup (it has been a while)' : 'Backup');
  }
  render();
  return { el };
}

// ---------------- Inside a folder: notes ----------------
export async function folderScreen(id, nav) {
  const folder = await store.folder(id);
  if (!folder) return null;
  const notes = await store.notes(id);
  notes.sort((a, b) => b.updated - a.updated);
  const thumbs = new Map(await Promise.all(notes.map(async (n) => [n.id, await store.thumb(n.id)])));

  const grid = h('div', { class: 'grid note-grid' });
  const picker = h('input', { type: 'file', accept: 'application/pdf,.pdf', hidden: true });
  picker.addEventListener('change', () => { const f = picker.files && picker.files[0]; picker.value = ''; if (f) importFile(f); });
  const el = h('section', { class: 'screen folder-screen', style: folderVars(folder.color) },
    h('div', { class: 'scroll under-bar' }, grid),
    h('header', { class: 'bar glass' },
      h('div', { class: 'bar-side' }, h('button', { class: 'bar-btn back', onclick: () => nav.library() }, iconEl('back'), h('span', { class: 'back-label' }, 'Best Notes'))),
      h('div', { class: 'bar-mid bar-title' }, h('span', { class: 'title-dot' }), h('span', { class: 'title-text' }, folder.name)),
      h('div', { class: 'bar-side end' },
        h('button', { class: 'bar-btn', title: 'Share one PDF of everything written or added in this folder today', onclick: () => exportToday(folder, notes) }, iconEl('share'), h('span', { class: 'bar-label' }, 'Today')),
        h('button', { class: 'bar-btn', title: 'Make a note from a PDF, such as lecture slides', onclick: () => picker.click() }, iconEl('import'), h('span', { class: 'bar-label' }, 'Import PDF')), picker)));

  async function importFile(file) {
    const prog = progressSheet('Importing PDF');
    prog.set(0, 'Opening ' + file.name);
    try {
      const st = loadJSON('bn.paper', { paper: 'white', pattern: 'lined' });
      const note = await importPDF(file, folder, st.pattern, (i, total) => prog.set(i / total, `Page ${Math.min(i + 1, total)} of ${total}`));
      prog.close();
      nav.note(note.id);
    } catch (err) {
      console.error(err);
      prog.close();
      toast(importError(err));
    }
  }

  const create = () => {
    const st = loadJSON('bn.paper', { paper: 'white', pattern: 'lined' });
    const input = h('input', { class: 'field', placeholder: 'Title, e.g. Lecture 12: Shear stress', maxlength: '80', autocomplete: 'off', 'aria-label': 'Note title', enterkeyhint: 'done' });
    const s = sheet({
      title: 'New note',
      body: h('div', { class: 'form' }, input, paperPicker(st, () => {})),
      actions: [{ label: 'Cancel' }, {
        label: 'Create', role: 'primary',
        onClick: () => {
          const now = Date.now(), page = { id: uid(), noteId: '', strokes: [] };
          const note = { id: uid(), folderId: folder.id, title: input.value.trim() || 'Untitled', paper: st.paper, pattern: st.pattern, created: now, updated: now, pageIds: [page.id] };
          page.noteId = note.id;
          saveJSON('bn.paper', { paper: st.paper, pattern: st.pattern });
          Promise.all([store.savePages([page]), store.saveNote(note)]).then(() => nav.note(note.id));
        },
      }],
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.primary.click(); });
    input.focus();
  };
  const card = (n, i) => {
    const t = thumbs.get(n.id);
    const c = h('div', { class: 'note-card', role: 'button', tabindex: '0', 'aria-label': n.title, style: `--i:${i + 1}` },
      h('div', { class: `note-thumb paper-${n.paper} pat-${n.pattern}` }, t ? h('img', { src: t, alt: '', decoding: 'async' }) : null),
      h('div', { class: 'note-meta' },
        h('div', { class: 'note-info' }, h('div', { class: 'note-title' }, n.title), h('div', { class: 'note-date' }, fmtDate(n.updated))),
        h('button', { class: 'more', 'aria-label': `Options for ${n.title}`, onclick: (e) => {
          e.stopPropagation();
          menu(e.currentTarget, [
            { label: 'Rename', icon: 'edit', onClick: () => textSheet({ title: 'Rename note', value: n.title, placeholder: 'Untitled', confirm: 'Save', onSave: (v) => { n.title = v || 'Untitled'; store.saveNote(n); render(); } }) },
            { label: 'Export PDF', icon: 'share', onClick: () => exportNote(n) },
            { label: 'Delete note', icon: 'trash', danger: true, onClick: async () => {
              if (!(await confirmDialog({ title: `Delete “${n.title}”?`, message: 'This can’t be undone.', confirm: 'Delete note' }))) return;
              await store.deleteNote(n);
              notes.splice(notes.indexOf(n), 1);
              render();
            } },
          ]);
        } }, iconEl('more'))));
    c.addEventListener('click', () => nav.note(n.id));
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nav.note(n.id); } });
    return c;
  };
  function render() {
    grid.replaceChildren(
      h('button', { class: 'note-card new', style: '--i:0', onclick: create }, h('span', { class: 'note-thumb new-art' }, iconEl('plus', 30), h('span', null, 'New note'))),
      ...notes.map(card));
  }
  render();
  return { el };
}
