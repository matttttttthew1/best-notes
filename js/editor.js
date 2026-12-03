// editor.js: a note. Pages, Apple Pencil input, eraser, undo/redo and saving.
// Apple Pencil (and a mouse) writes; fingers scroll. Only pages near the screen keep a canvas,
// so long notes stay fast and within the iPad's canvas memory limit.
import { h, iconEl, popover, paperPicker, saveJSON, toast } from './ui.js';
import { store, uid } from './db.js';
import { PAGE_W, PAGE_H, TOOLS, StrokeBuilder, drawStroke, drawLiveStroke, renderPage, hitsStroke } from './ink.js';
import { Toolbar } from './toolbar.js';

const DPR = Math.min(2, window.devicePixelRatio || 1);
const GAP = 22; // CSS px between pages (matches .pages gap)
const blankPage = (noteId) => ({ id: uid(), noteId, strokes: [] });

export async function editorScreen(id, nav) {
  const note = await store.note(id);
  if (!note) return null;
  const [folder, pages] = await Promise.all([store.folder(note.folderId), store.pages(note)]);
  return new Editor(note, folder, pages, nav);
}

/** The stroke being written is drawn on its own canvas, then baked into the page when the pen lifts. */
class LiveLayer {
  constructor() { this.c = h('canvas', { class: 'live' }); this.ctx = this.c.getContext('2d'); this.box = null; }
  begin(v, paper, tool, w, hh) {
    if (this.c.width !== w || this.c.height !== hh) { this.c.width = w; this.c.height = hh; this.box = null; }
    else this.clear();
    // Highlighter shows beneath the ink while you draw it, like it will once it's committed.
    this.c.style.mixBlendMode = TOOLS[tool].under ? (paper === 'black' ? 'screen' : 'multiply') : '';
    this.k = w / PAGE_W;
    this.paper = paper;
    if (this.c.parentNode !== v.el) v.el.append(this.c);
  }
  draw(s, extra) {
    const ctx = this.ctx, k = this.k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.box) ctx.clearRect(this.box[0], this.box[1], this.box[2], this.box[3]);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const b = drawLiveStroke(ctx, s, this.paper, k, extra);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.box = b && [Math.floor(b[0] * k) - 3, Math.floor(b[1] * k) - 3, Math.ceil((b[2] - b[0]) * k) + 6, Math.ceil((b[3] - b[1]) * k) + 6];
  }
  clear() {
    if (!this.box) return;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(this.box[0], this.box[1], this.box[2], this.box[3]);
    this.box = null;
  }
  destroy() { this.c.width = this.c.height = 0; this.c.remove(); }
}

class Editor {
  constructor(note, folder, pages, nav) {
    this.note = note; this.folder = folder; this.nav = nav;
    this.views = []; this.byEl = new Map();
    this.undoStack = []; this.redoStack = [];
    this.dirty = new Set(); this.active = null; this.saveTimer = 0; this.cssW = 0; this.cssH = 0; this.k = 0;
    // Keep exactly one blank page at the end, so there is always room to keep writing.
    while (pages.length > 1 && !pages[pages.length - 1].strokes.length && !pages[pages.length - 2].strokes.length) pages.pop();
    if (!pages.length || pages[pages.length - 1].strokes.length) pages.push(blankPage(note.id));
    note.pageIds = pages.map((p) => p.id);
    this.build();
    for (const p of pages) this.addView(p);
  }

  build() {
    const n = this.note;
    this.title = h('input', { class: 'title-input', value: n.title, 'aria-label': 'Note title', maxlength: '80', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'done' });
    this.title.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.title.blur(); });
    this.title.addEventListener('change', () => {
      n.title = this.title.value.trim() || 'Untitled';
      this.title.value = n.title;
      this.saveNote();
    });
    this.undoBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Undo', title: 'Undo', onclick: () => this.undo() }, iconEl('undo'));
    this.redoBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Redo', title: 'Redo', onclick: () => this.redo() }, iconEl('redo'));
    this.paperBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Page style', title: 'Page style', onclick: () => this.openPaper() }, iconEl('page'));
    const bar = h('header', { class: 'bar glass' },
      h('div', { class: 'bar-side' }, h('button', { class: 'bar-btn back', onclick: () => this.nav.folder(n.folderId) }, iconEl('back'), h('span', { class: 'back-label' }, this.folder ? this.folder.name : 'Back'))),
      h('div', { class: 'bar-mid' }, this.title),
      h('div', { class: 'bar-side end' }, this.undoBtn, this.redoBtn, this.paperBtn));
    this.pagesEl = h('div', { class: 'pages' });
    this.scroller = h('div', { class: 'scroller' }, this.pagesEl);
    this.boundsEl = h('div', { class: 'tb-bounds', 'aria-hidden': 'true' });
    this.ring = h('div', { class: 'eraser-ring', 'aria-hidden': 'true' });
    this.el = h('section', { class: 'screen editor' }, this.scroller, bar, this.boundsEl, this.ring);
    this.el.classList.toggle('black-paper', n.paper === 'black');
    this.toolbar = new Toolbar(this.el, { boundsEl: this.boundsEl, paper: () => this.note.paper, scale: () => this.k });
    this.live = new LiveLayer();

    const s = this.scroller;
    s.addEventListener('pointerdown', this.onDown);
    s.addEventListener('pointermove', this.onMove);
    s.addEventListener('pointerup', this.onUp);
    s.addEventListener('pointercancel', this.onUp);
    // Safari: stop the Pencil from scrolling the page while fingers still scroll normally.
    s.addEventListener('touchstart', this.onTouch, { passive: false });
    s.addEventListener('touchmove', this.onTouch, { passive: false });
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    this.io = new IntersectionObserver(this.onIntersect, { root: s, rootMargin: '120% 0px' });
    this.ro = new ResizeObserver(() => this.relayout());
    window.addEventListener('keydown', this.onKey);
    document.addEventListener('visibilitychange', this.onHide);
    window.addEventListener('pagehide', this.onHide);
    this.updateUndo();
  }

  /** Called once the screen is in the document. */
  mounted() {
    this.layout();
    this.scroller.scrollTop = (this.note.scrollPage || 0) * (this.cssH + GAP);
    this.ro.observe(this.scroller);
    this.toolbar.place(false);
  }

  // ---- pages & layout ----
  addView(page) {
    const el = h('div', { class: 'page' });
    const v = { page, el, canvas: null, ctx: null, visible: false, dirty: true };
    this.views.push(v);
    this.byEl.set(el, v);
    this.pagesEl.append(el);
    this.io.observe(el);
    return v;
  }
  layout() {
    const vw = this.scroller.clientWidth;
    if (!vw) return;
    const w = Math.floor(Math.min(vw - (vw < 640 ? 20 : 48), 1000));
    if (w === this.cssW) return;
    const at = this.cssH ? this.scroller.scrollTop / (this.cssH + GAP) : null;
    this.cssW = w;
    this.cssH = Math.round((w * PAGE_H) / PAGE_W);
    this.k = w / PAGE_W;
    this.pagesEl.style.setProperty('--pw', w + 'px');
    this.pagesEl.style.setProperty('--ph', this.cssH + 'px');
    for (const v of this.views) { v.dirty = true; if (v.canvas) this.paint(v); }
    if (at != null) this.scroller.scrollTop = at * (this.cssH + GAP);
  }
  relayout = () => {
    cancelAnimationFrame(this.rl);
    this.rl = requestAnimationFrame(() => { this.layout(); this.toolbar.place(false); });
  };
  onIntersect = (entries) => {
    for (const en of entries) {
      const v = this.byEl.get(en.target);
      if (!v) continue;
      v.visible = en.isIntersecting;
      if (v.visible) { if (v.dirty || !v.canvas) this.paint(v); }
      else if (!this.active || this.active.v !== v) this.release(v);
    }
  };
  paint(v) {
    if (!this.cssW) return;
    const w = Math.round(this.cssW * DPR), hh = Math.round(this.cssH * DPR);
    if (!v.canvas) {
      v.canvas = h('canvas', { class: 'ink' });
      v.el.prepend(v.canvas);
      v.ctx = v.canvas.getContext('2d');
    }
    if (v.canvas.width !== w || v.canvas.height !== hh) { v.canvas.width = w; v.canvas.height = hh; }
    renderPage(v.ctx, v.page.strokes, this.note.paper, this.note.pattern, w, hh);
    v.dirty = false;
  }
  release(v) {
    if (!v.canvas) return;
    v.canvas.width = v.canvas.height = 0; // frees the memory right away on iPad
    v.canvas.remove();
    v.canvas = v.ctx = null;
    v.dirty = true;
  }
  schedulePaint(v) {
    if (!this.toPaint) {
      this.toPaint = new Set();
      requestAnimationFrame(() => { const s = this.toPaint; this.toPaint = null; for (const x of s) this.paint(x); });
    }
    this.toPaint.add(v);
  }
  appendPage() {
    const p = blankPage(this.note.id);
    this.note.pageIds.push(p.id);
    this.dirty.add(this.addView(p));
  }

  // ---- input ----
  onTouch = (e) => {
    if (this.active) { e.preventDefault(); return; } // palm or finger while writing: don't scroll
    for (const t of e.changedTouches) if (t.touchType === 'stylus') { e.preventDefault(); return; }
  };
  onDown = (e) => {
    if (this.active || e.pointerType === 'touch' || e.button !== 0) return;
    const el = e.target.closest && e.target.closest('.page');
    const v = el && this.byEl.get(el);
    if (!v) return;
    e.preventDefault();
    if (document.activeElement === this.title) this.title.blur();
    if (!v.canvas || v.dirty) this.paint(v);
    const r = el.getBoundingClientRect(), cur = this.toolbar.current();
    const a = (this.active = { id: e.pointerId, v, left: r.left, top: r.top, k: r.width / PAGE_W, pen: e.pointerType === 'pen' });
    try { this.scroller.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
    if (cur.tool === 'eraser') {
      a.r = cur.size / 2;
      a.erased = [];
      a.last = null;
      this.ring.style.setProperty('--d', cur.size * a.k + 'px');
      this.ring.classList.add('on');
      this.moveRing(e);
      this.eraseAt(e);
    } else {
      a.b = new StrokeBuilder(cur.tool, cur.color, cur.size, e.pointerType);
      this.live.begin(v, this.note.paper, cur.tool, Math.round(this.cssW * DPR), Math.round(this.cssH * DPR));
      this.addPoint(a, e);
      this.live.draw(a.b.s);
    }
  };
  addPoint(a, ev) {
    a.b.add((ev.clientX - a.left) / a.k, (ev.clientY - a.top) / a.k, a.pen ? ev.pressure : 0.5);
  }
  onMove = (e) => {
    const a = this.active;
    if (!a || e.pointerId !== a.id) return;
    const r = a.v.el.getBoundingClientRect();
    a.left = r.left;
    a.top = r.top;
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    const evs = list && list.length ? list : [e];
    if (a.b) {
      for (const ev of evs) this.addPoint(a, ev);
      // Draw slightly ahead of the pen where the browser can predict it (feels lower-latency).
      const pred = e.getPredictedEvents ? e.getPredictedEvents() : null;
      const q = pred && pred.length ? pred[pred.length - 1] : null;
      this.live.draw(a.b.s, q ? [[(q.clientX - a.left) / a.k, (q.clientY - a.top) / a.k, a.b.lastW]] : null);
    } else {
      for (const ev of evs) this.eraseAt(ev);
      this.moveRing(e);
    }
  };
  onUp = (e) => {
    const a = this.active;
    if (!a || e.pointerId !== a.id) return;
    this.active = null;
    try { this.scroller.releasePointerCapture(e.pointerId); } catch (_) { /* already released */ }
    if (a.b) {
      if (e.type === 'pointerup') this.addPoint(a, e);
      this.commit(a.v, a.b.finish());
    } else {
      this.ring.classList.remove('on');
      if (a.erased.length) { this.push({ type: 'erase', v: a.v, items: a.erased }); this.touch(a.v); }
    }
  };
  commit(v, s) {
    v.page.strokes.push(s);
    if (TOOLS[s.tool].under || !v.ctx) this.paint(v); // highlighter is repainted beneath the ink
    else {
      const k = v.canvas.width / PAGE_W;
      v.ctx.setTransform(k, 0, 0, k, 0, 0);
      drawStroke(v.ctx, s, this.note.paper, k);
      v.ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    this.live.clear();
    this.push({ type: 'add', v, s });
    this.touch(v);
    if (v === this.views[this.views.length - 1]) this.appendPage();
  }
  eraseAt(ev) {
    const a = this.active;
    const x = (ev.clientX - a.left) / a.k, y = (ev.clientY - a.top) / a.k, pts = [];
    if (a.last) { // test along the path since the last event so fast swipes don't skip strokes
      const dx = x - a.last[0], dy = y - a.last[1], n = Math.ceil(Math.hypot(dx, dy) / Math.max(1, a.r * 0.5));
      for (let i = 1; i <= n; i++) pts.push(a.last[0] + (dx * i) / n, a.last[1] + (dy * i) / n);
    } else pts.push(x, y);
    a.last = [x, y];
    const list = a.v.page.strokes;
    let hit = false;
    for (let i = list.length - 1; i >= 0; i--) {
      for (let j = 0; j < pts.length; j += 2) {
        if (hitsStroke(list[i], pts[j], pts[j + 1], a.r)) { a.erased.push({ s: list[i], i }); list.splice(i, 1); hit = true; break; }
      }
    }
    if (hit) this.schedulePaint(a.v);
  }
  moveRing(e) {
    const o = this.el.getBoundingClientRect();
    this.ring.style.transform = `translate3d(${e.clientX - o.left}px, ${e.clientY - o.top}px, 0)`;
  }

  // ---- undo / redo ----
  push(act) {
    this.undoStack.push(act);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
    this.updateUndo();
  }
  undo() {
    const act = this.undoStack.pop();
    if (!act) return;
    const list = act.v.page.strokes;
    if (act.type === 'add') { const i = list.lastIndexOf(act.s); if (i >= 0) list.splice(i, 1); }
    else for (let j = act.items.length - 1; j >= 0; j--) list.splice(Math.min(act.items[j].i, list.length), 0, act.items[j].s);
    this.redoStack.push(act);
    this.afterHistory(act.v);
  }
  redo() {
    const act = this.redoStack.pop();
    if (!act) return;
    const list = act.v.page.strokes;
    if (act.type === 'add') list.push(act.s);
    else for (const it of act.items) { const i = list.indexOf(it.s); if (i >= 0) list.splice(i, 1); }
    this.undoStack.push(act);
    this.afterHistory(act.v);
  }
  afterHistory(v) {
    if (v.canvas) this.paint(v); else v.dirty = true;
    this.touch(v);
    this.updateUndo();
  }
  updateUndo() {
    this.undoBtn.disabled = !this.undoStack.length;
    this.redoBtn.disabled = !this.redoStack.length;
  }
  onKey = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.target === this.title) return;
    e.preventDefault();
    if (e.shiftKey) this.redo(); else this.undo();
  };

  // ---- page style ----
  openPaper() {
    const st = { paper: this.note.paper, pattern: this.note.pattern };
    popover(this.paperBtn, h('div', { class: 'paper-pop' }, paperPicker(st, () => {
      this.note.paper = st.paper;
      this.note.pattern = st.pattern;
      this.el.classList.toggle('black-paper', st.paper === 'black');
      for (const v of this.views) { v.dirty = true; if (v.canvas) this.paint(v); }
      this.toolbar.render();
      saveJSON('bn.paper', st);
      this.saveNote();
    })), { side: 'bottom' });
  }

  // ---- saving ----
  touch(v) {
    this.dirty.add(v);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 700);
  }
  save() {
    clearTimeout(this.saveTimer);
    if (!this.dirty.size) return;
    const pages = [...this.dirty].map((v) => v.page);
    this.dirty.clear();
    this.note.updated = Date.now();
    store.savePages(pages).catch(this.fail);
    store.saveNote(this.note).catch(this.fail);
  }
  saveNote() {
    this.note.updated = Date.now();
    store.saveNote(this.note).catch(this.fail);
  }
  fail = (err) => { console.error(err); toast('Could not save. Storage may be full.'); };
  thumbnail() {
    const v = this.views[0], c = document.createElement('canvas');
    c.width = 360;
    c.height = Math.round((360 * PAGE_H) / PAGE_W);
    renderPage(c.getContext('2d'), v.page.strokes, this.note.paper, this.note.pattern, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  }
  flush() {
    if (this.cssH) this.note.scrollPage = this.scroller.scrollTop / (this.cssH + GAP);
    this.save();
    store.saveNote(this.note).catch(this.fail);
    store.saveThumb(this.note.id, this.thumbnail()).catch(this.fail);
  }
  onHide = (e) => { if (e.type === 'pagehide' || document.visibilityState === 'hidden') this.flush(); };

  /** Called before the next screen is built, so its reads see these writes. */
  leave() {
    if (this.active) this.onUp({ pointerId: this.active.id, type: 'pointercancel' });
    this.flush();
  }
  destroy() {
    cancelAnimationFrame(this.rl);
    this.io.disconnect();
    this.ro.disconnect();
    window.removeEventListener('keydown', this.onKey);
    document.removeEventListener('visibilitychange', this.onHide);
    window.removeEventListener('pagehide', this.onHide);
    for (const v of this.views) this.release(v);
    this.live.destroy();
    this.toolbar.destroy();
  }
}
