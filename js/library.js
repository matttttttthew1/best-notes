// library.js: the home screen (class folders) and the inside of a folder (notes).
import { h, iconEl, sheet, menu, confirmDialog, shake, paperPicker, folderVars, loadJSON, saveJSON, progressSheet, toast } from './ui.js';
import { store, uid } from './db.js';
import { notePDF, pdfName } from './pdf-export.js';
import { importPDF, importError } from './pdf-import.js';

export const FOLDER_COLORS = ['#E5484D', '#F76B15', '#F2B705', '#46A758', '#12A594', '#0B9FD6', '#2F6BEA', '#5B5BD6', '#8E4EC6', '#D6409F', '#A07653', '#5E6470'];
const plural = (n) => (n === 1 ? '1 note' : n + ' notes');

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

/** Export a note as a PDF, then offer the iPad share sheet (Save to Files, AirDrop, Mail...) or a download. */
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
  const name = pdfName(n.title), file = new File([blob], name, { type: 'application/pdf' }), url = URL.createObjectURL(blob);
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  const save = h('a', { class: 'btn ' + (canShare ? 'btn-plain' : 'btn-primary'), href: url, download: name }, 'Save PDF');
  const share = canShare ? h('button', { class: 'btn btn-primary', onclick: () => navigator.share({ files: [file], title: n.title }).catch(() => {}) }, iconEl('share', 20), 'Share…') : null;
  sheet({
    title: 'PDF ready',
    body: h('div', { class: 'form' }, h('p', { class: 'sheet-msg' }, `${name} · ${fmtBytes(blob.size)}`), h('div', { class: 'sheet-actions export-actions' }, share, save)),
    actions: [{ label: 'Done' }],
    onClose: () => setTimeout(() => URL.revokeObjectURL(url), 60000),
  });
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
  const [folders, notes] = await Promise.all([store.folders(), store.allNotes()]);
  const counts = {};
  for (const n of notes) counts[n.folderId] = (counts[n.folderId] || 0) + 1;
  folders.sort((a, b) => a.created - b.created);

  const grid = h('div', { class: 'grid folder-grid' });
  const hint = h('p', { class: 'empty-hint' }, 'Make a folder for each of your classes.');
  const el = h('section', { class: 'screen library' },
    h('div', { class: 'scroll' }, grid, hint),
    h('header', { class: 'lib-head' }, h('h1', { class: 'lib-title' }, 'Best Notes')));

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
      h('div', { class: 'bar-side end' }, h('button', { class: 'bar-btn', title: 'Make a note from a PDF, such as lecture slides', onclick: () => picker.click() }, iconEl('import'), h('span', { class: 'bar-label' }, 'Import PDF')), picker)));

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
