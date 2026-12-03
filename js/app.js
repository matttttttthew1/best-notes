// app.js: start-up and navigation between the three screens (home, folder, note).
import { openStore, store } from './db.js';
import { libraryScreen, folderScreen } from './library.js';
import { editorScreen } from './editor.js';
import { h } from './ui.js';

const root = document.getElementById('app');
let current = null, depth = 0, seq = 0;

function parse() {
  const s = location.hash.slice(1);
  if (s.startsWith('f-')) return { kind: 'folder', id: s.slice(2), depth: 1 };
  if (s.startsWith('n-')) return { kind: 'note', id: s.slice(2), depth: 2 };
  return { kind: 'library', depth: 0 };
}

const go = (hash) => { if (location.hash !== hash) location.hash = hash; else route(); };
const nav = {
  library: () => go(''),
  folder: (id) => go('#f-' + id),
  note: (id) => go('#n-' + id),
};

async function route() {
  const r = parse(), mine = ++seq;
  if (current && current.leave) current.leave();
  let next = null;
  try {
    next = r.kind === 'folder' ? await folderScreen(r.id, nav) : r.kind === 'note' ? await editorScreen(r.id, nav) : await libraryScreen(nav);
  } catch (err) {
    console.error(err);
  }
  if (mine !== seq) { if (next && next.destroy) next.destroy(); return; }
  if (!next) { if (r.kind !== 'library') nav.library(); return; }
  show(next, r.depth >= depth ? 1 : -1);
  depth = r.depth;
}

function show(next, dir) {
  const prev = current;
  current = next;
  root.append(next.el);
  if (next.mounted) next.mounted();
  if (!prev) return;
  prev.el.style.pointerEvents = 'none';
  const done = () => { prev.el.remove(); if (prev.destroy) prev.destroy(); };
  if (!next.el.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
  const ease = 'cubic-bezier(.2,.8,.2,1)';
  next.el.animate([{ transform: `translate3d(${dir * 24}%,0,0)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: ease });
  prev.el.animate([{ transform: 'none', opacity: 1 }, { transform: `translate3d(${dir * -10}%,0,0)`, opacity: 0 }], { duration: 260, easing: ease, fill: 'forwards' }).onfinish = done;
}

// Keep Safari from zooming the whole app with a pinch or double-tap.
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

(async () => {
  await openStore();
  window.addEventListener('hashchange', route);
  await route();
  const framed = window.top !== window.self;
  if (!store.persistent || framed) {
    const pill = h('button', { class: 'preview-pill', onclick: () => pill.remove() }, 'Preview: notes may not be kept here. Install the app to save them.');
    document.body.append(pill);
    setTimeout(() => { pill.classList.add('gone'); setTimeout(() => pill.remove(), 400); }, 7000);
  }
  if ('serviceWorker' in navigator && !framed) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
