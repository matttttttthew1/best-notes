// overview.js: every page of a note at a glance. Tap a page to go to it. Press and hold a page (or tap its …) to add a
// page before or after it, copy it, move it or delete it. The editor makes the changes (editor.js, "page overview").
import { h, iconEl, sheet, menu, confirmDialog } from './ui.js';
import { PAGE_W, renderRect, photosIn } from './ink.js';
import { store } from './db.js';

const DPR = Math.min(2, window.devicePixelRatio || 1);
const HOLD = 450; // ms: press and hold a page for its menu

/** Open the page overview over the editor ed. */
export function pageOverview(ed) {
  const grid = h('div', { class: 'ov-grid' });
  const count = h('p', { class: 'sheet-msg ov-count' });
  const tiles = new Map();   // page -> its tile
  const images = new Map();  // imported page image or photo id -> small bitmap (or null if it couldn't be read)
  const queue = new Set();   // tiles waiting to be drawn
  let raf = 0, closed = false, held = false, hold = null;

  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const t = en.target.tile;
      t.visible = en.isIntersecting;
      if (t.visible && t.dirty) queue.add(t);
    }
    kick();
  }, { root: grid, rootMargin: '400px 0px' });

  const s = sheet({
    title: 'Pages',
    body: h('div', { class: 'ov-body' }, count, grid),
    actions: [{ label: 'Done', role: 'primary' }],
    onClose: () => {
      closed = true;
      stopHold();
      io.disconnect();
      cancelAnimationFrame(raf);
      for (const t of tiles.values()) t.canvas.width = t.canvas.height = 0; // frees the memory right away on iPad
      for (const img of images.values()) if (img && img.close) img.close();
      images.clear();
    },
  });
  s.el.classList.add('ov');
  s.el.parentNode.classList.add('ov-modal');
  grid.addEventListener('scroll', stopHold, { passive: true });

  refresh();
  const cur = tiles.get(ed.pages[ed.currentPage()]); // start with the page you are on in view
  if (cur) grid.scrollTop = cur.el.offsetTop - (grid.clientHeight - cur.el.offsetHeight) / 2;
  return s;

  /** Show the pages as they are now: new tiles for new pages, in order, numbered, all redrawn. */
  function refresh() {
    const pages = ed.pages, at = ed.currentPage(), seen = new Set();
    pages.forEach((p, i) => {
      let t = tiles.get(p);
      if (!t) { t = tile(p); tiles.set(p, t); io.observe(t.el); }
      seen.add(p);
      t.num.textContent = String(i + 1);
      t.el.setAttribute('aria-label', `Page ${i + 1}`);
      t.more.setAttribute('aria-label', `Page ${i + 1}: add, copy, move or delete`);
      t.el.classList.toggle('current', i === at);
      t.box.style.aspectRatio = `${PAGE_W} / ${ed.offs[i + 1] - ed.offs[i]}`;
      t.dirty = true; // ink can run from one page onto the next, so a page can look different after a change
      if (t.visible) queue.add(t);
      grid.append(t.el);
    });
    for (const [p, t] of tiles) {
      if (seen.has(p)) continue;
      io.unobserve(t.el);
      t.el.remove();
      t.canvas.width = t.canvas.height = 0;
      queue.delete(t);
      tiles.delete(p);
    }
    count.textContent = pages.length === 1 ? '1 page' : `${pages.length} pages`;
    kick();
  }

  function tile(p) {
    const canvas = h('canvas'), box = h('div', { class: 'ov-thumb' }, canvas), num = h('span', { class: 'ov-num' });
    const more = h('button', { class: 'more', 'aria-haspopup': 'menu' }, iconEl('more', 20));
    const el = h('div', { class: 'ov-page', role: 'button', tabindex: '0' }, box, h('div', { class: 'ov-foot' }, num, more));
    const t = { page: p, el, box, canvas, num, more, dirty: true, visible: false, loading: false };
    el.tile = t;
    more.addEventListener('click', (e) => { e.stopPropagation(); options(t, more); });
    el.addEventListener('click', () => { if (held) { held = false; return; } go(t); }); // the lift after a hold isn't a tap
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(t); } });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      held = false;
      if (e.button > 0 || more.contains(e.target)) return;
      stopHold();
      hold = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: setTimeout(() => { hold = null; held = true; options(t, box); }, HOLD) };
    });
    el.addEventListener('pointermove', (e) => {
      if (hold && e.pointerId === hold.id && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) stopHold(); // scrolling
    });
    el.addEventListener('pointerup', stopHold);
    el.addEventListener('pointercancel', stopHold);
    return t;
  }
  function stopHold() { if (hold) { clearTimeout(hold.timer); hold = null; } }

  function go(t) {
    const i = ed.pages.indexOf(t.page);
    if (i >= 0) ed.jumpTo(i);
    s.close();
  }

  function options(t, anchor) {
    const i = ed.pages.indexOf(t.page), n = ed.pages.length;
    if (closed || i < 0) return;
    const items = [
      { label: 'Add page before', icon: 'plus', onClick: () => change(() => ed.insertPage(i)) },
      { label: 'Add page after', icon: 'plus', onClick: () => change(() => ed.insertPage(i + 1)) },
      { label: 'Duplicate', icon: 'copy', onClick: () => change(() => ed.duplicatePage(i)) },
    ];
    if (i > 0) items.push({ label: 'Move earlier', icon: 'up', onClick: () => change(() => ed.movePage(i, i - 1)) });
    if (i < n - 1) items.push({ label: 'Move later', icon: 'down', onClick: () => change(() => ed.movePage(i, i + 1)) });
    if (n > 1) items.push({ label: 'Delete page', icon: 'trash', danger: true, onClick: () => remove(t) });
    menu(anchor, items);
  }
  function change(fn) {
    if (closed) return;
    fn();
    refresh();
  }
  async function remove(t) {
    const p = t.page;
    // an empty page goes at once; one with anything on it, after asking
    if (p.strokes.length || p.bg) {
      const ok = await confirmDialog({ title: `Delete page ${ed.pages.indexOf(p) + 1}?`, message: 'Everything on it is deleted too. This can’t be undone.' });
      if (!ok) return;
    }
    const i = ed.pages.indexOf(p);
    if (closed || i < 0 || ed.pages.length < 2) return;
    change(() => ed.deletePage(i));
  }

  // ---- drawing the pages, a few at a time, only those in or near view ----
  function kick() { if (!raf && !closed && queue.size) raf = requestAnimationFrame(work); }
  function work() {
    raf = 0;
    const t0 = performance.now();
    for (const t of [...queue]) {
      queue.delete(t);
      if (t.visible && t.dirty) draw(t);
      if (performance.now() - t0 > 8) break;
    }
    kick();
  }
  function draw(t) {
    const p = t.page, i = ed.pages.indexOf(p), w = Math.round(t.box.clientWidth * DPR);
    if (i < 0 || !w) return;
    const top = ed.offs[i], bottom = ed.offs[i + 1], hh = Math.max(1, Math.round((w * (bottom - top)) / PAGE_W));
    const missing = [...(p.bg ? [p.bg] : []), ...photosIn(ed.pages, ed.offs, top, bottom)].filter((id) => !images.has(id));
    if (missing.length) { // an imported page's image and the photos on it first, decoded small
      if (!t.loading) {
        t.loading = true;
        Promise.all(missing.map((id) => store.bitmap(id, w).catch(() => null).then((img) => {
          if (closed || images.has(id)) { if (img && img.close) img.close(); } else images.set(id, img);
        }))).then(() => {
          t.loading = false;
          if (closed) return;
          queue.add(t);
          kick();
        });
      }
      return;
    }
    if (t.canvas.width !== w || t.canvas.height !== hh) { t.canvas.width = w; t.canvas.height = hh; }
    const bgs = new Map(), img = p.bg && images.get(p.bg);
    if (img) bgs.set(p.id, img);
    renderRect(t.canvas.getContext('2d'), ed.note, ed.pages, 0, top, w / PAGE_W, 0, top, PAGE_W, bottom, { offs: ed.offs, bgs, pics: images });
    t.dirty = false;
  }
}
