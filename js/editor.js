// editor.js: a note. Seamless pages, Apple Pencil input, eraser, lasso, gestures, undo/redo and saving.
// The Apple Pencil (or a mouse) writes and one finger scrolls. A two-finger tap undoes, a three-finger tap redoes.
// Pages sit edge to edge, so writing carries on across a page break. Each stroke is stored on the page where it
// starts, in that page's units, and drawn wherever it reaches. Only pages near the screen keep a canvas, so long
// notes stay fast and within the iPad's canvas memory limit.
import { h, iconEl, popover, paperPicker, saveJSON, toast } from './ui.js';
import { store, uid } from './db.js';
import { PAGE_W, PAGE_H, TOOLS, StrokeBuilder, drawStroke, drawLive, renderRegion, offsets, bbox, hits, eraseFrom, lassoed, copyStroke, paperOf, inkColor } from './ink.js';
import { Toolbar, INK_COLORS, HI_COLORS, NAMES } from './toolbar.js';

const DPR = Math.min(2, window.devicePixelRatio || 1);
const STYLE_NAMES = { blank: 'Blank', lined: 'Lined', dotted: 'Dotted' };
const blankPage = (noteId) => ({ id: uid(), noteId, strokes: [] });
const union = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
const clamp = (v, a, b) => Math.min(Math.max(v, a), Math.max(a, b));

/** Index of the page at note height y (pages above the first or past the last count as the first or last). */
function pageAt(offs, y) {
  let lo = 0, hi = offs.length - 2;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offs[mid] <= y) lo = mid; else hi = mid - 1; }
  return lo;
}

export async function editorScreen(id, nav) {
  const note = await store.note(id);
  if (!note) return null;
  const [folder, pages] = await Promise.all([store.folder(note.folderId), store.pages(note)]);
  return new Editor(note, folder, pages, nav);
}

/**
 * The stroke being written (or the lasso being drawn) is drawn on its own canvas over the part of the note
 * on screen, then baked into the pages when the pen lifts. It scrolls with the pages.
 */
class LiveLayer {
  constructor(ed) { this.ed = ed; this.c = h('canvas', { class: 'live' }); this.ctx = this.c.getContext('2d'); this.box = null; this.top = 0; }
  begin(paper, under) {
    const ed = this.ed, vh = ed.scroller.clientHeight, m = Math.round(vh * 0.2);
    const top = Math.max(0, Math.floor(ed.scroller.scrollTop - ed.pagesEl.offsetTop - m)), tall = vh + 2 * m;
    const w = Math.round(ed.cssW * DPR), hh = Math.round(tall * DPR);
    if (this.c.width !== w || this.c.height !== hh) { this.c.width = w; this.c.height = hh; this.box = null; } else this.clear();
    this.top = top;
    this.c.style.top = top + 'px';
    this.c.style.height = tall + 'px';
    // The highlighter shows beneath the ink while you draw it, as it will once it is on the page.
    this.c.style.mixBlendMode = under ? (paper === 'black' ? 'screen' : 'multiply') : '';
    if (this.c.parentNode !== ed.pagesEl) ed.pagesEl.append(this.c);
  }
  /** Scale the context to note units; returns device px per unit. */
  units() { const kd = this.ed.k * DPR; this.ctx.setTransform(kd, 0, 0, kd, 0, -this.top * DPR); return kd; }
  mark(b, kd) {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.box = b && [Math.floor(b[0] * kd) - 4, Math.floor(b[1] * kd - this.top * DPR) - 4, Math.ceil((b[2] - b[0]) * kd) + 8, Math.ceil((b[3] - b[1]) * kd) + 8];
  }
  draw(b, paper, extra) {
    this.clear();
    const kd = this.units();
    this.mark(drawLive(this.ctx, b, paper, kd, extra), kd);
  }
  lasso(pts) {
    this.clear();
    const ctx = this.ctx, kd = this.units(), u = 1 / this.ed.k; // u: one CSS pixel, in note units
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.fillStyle = 'rgba(47, 91, 234, 0.07)';
    ctx.fill();
    ctx.lineWidth = 1.6 * u;
    ctx.setLineDash([6 * u, 5 * u]);
    ctx.strokeStyle = '#2F5BEA';
    ctx.stroke();
    ctx.setLineDash([]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) { x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]); y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]); }
    this.mark([x0 - 2 * u, y0 - 2 * u, x1 + 2 * u, y1 + 2 * u], kd);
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
    this.note = note; this.folder = folder; this.nav = nav; this.pages = pages;
    this.views = []; this.undoStack = []; this.redoStack = [];
    this.toSave = new Set(); this.active = null; this.sel = null; this.tap = null; this.lastPen = 0;
    this.saveTimer = 0; this.cssW = 0; this.k = 0; this.bands = new Map(); this.raf = 0;
    this.bgs = new Map(); this.bgWant = new Set(); this.thumbBgs = new Map(); this.thumbReady = true;
    if (note.scrollY == null) note.scrollY = note.scrollPage ? note.scrollPage * PAGE_H : -1e9;
    this.trimPages();
    note.pageIds = pages.map((p) => p.id);
    this.offs = offsets(pages);
    this.build();
    for (const p of pages) this.addView(p);
    this.loadThumbBgs();
  }

  /** Keep exactly one blank page after the last page with anything on it, so there is always room to write. */
  trimPages() {
    const P = this.pages, offs = offsets(P);
    let used = -1;
    P.forEach((p, i) => {
      if (p.bg || p.strokes.length) used = Math.max(used, i);
      for (const s of p.strokes) used = Math.max(used, pageAt(offs, offs[i] + bbox(s)[3] - 0.01));
    });
    if (P.length > used + 2) P.length = used + 2;
    if (P.length === used + 1) P.push(blankPage(this.note.id));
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
    this.undoBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Undo', title: 'Undo (or tap with two fingers)', onclick: () => this.undo() }, iconEl('undo'));
    this.redoBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Redo', title: 'Redo (or tap with three fingers)', onclick: () => this.redo() }, iconEl('redo'));
    this.fmtLabel = h('span', { class: 'fmt-label' });
    this.fmtBtn = h('button', { class: 'fmt', 'aria-haspopup': 'dialog', title: 'Change the page format', onclick: () => this.openPaper() }, h('span', { class: 'fmt-dot' }), this.fmtLabel, iconEl('down', 16));
    this.bar = h('header', { class: 'bar glass' },
      h('div', { class: 'bar-side' }, h('button', { class: 'bar-btn back', onclick: () => this.nav.folder(n.folderId) }, iconEl('back'), h('span', { class: 'back-label' }, this.folder ? this.folder.name : 'Back'))),
      h('div', { class: 'bar-mid' }, this.title),
      h('div', { class: 'bar-side end' }, this.undoBtn, this.redoBtn, this.fmtBtn));
    this.pagesEl = h('div', { class: 'pages' });
    this.scroller = h('div', { class: 'scroller' }, this.pagesEl);
    this.boundsEl = h('div', { class: 'tb-bounds', 'aria-hidden': 'true' });
    this.ring = h('div', { class: 'eraser-ring', 'aria-hidden': 'true' });
    this.hud = h('div', { class: 'hud', role: 'status' });
    this.el = h('section', { class: 'screen editor' }, this.scroller, this.bar, this.boundsEl, this.ring, this.hud);
    this.syncFormat();
    this.toolbar = new Toolbar(this.el, {
      boundsEl: this.boundsEl, paper: () => this.note.paper, scale: () => this.k,
      onChange: (cur) => { if (cur.tool !== 'lasso') this.clearSel(); },
    });
    this.live = new LiveLayer(this);

    const s = this.scroller;
    s.addEventListener('pointerdown', this.onDown);
    s.addEventListener('pointermove', this.onMove);
    s.addEventListener('pointerup', this.onUp);
    s.addEventListener('pointercancel', this.onUp);
    s.addEventListener('touchstart', this.onTouchStart, { passive: false });
    s.addEventListener('touchmove', this.onTouchMove, { passive: false });
    s.addEventListener('touchend', this.onTouchEnd);
    s.addEventListener('touchcancel', this.onTouchEnd);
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
    this.scroller.scrollTop = Math.max(0, this.note.scrollY * this.k + this.pagesEl.offsetTop);
    this.ro.observe(this.scroller);
    this.toolbar.place(false);
  }

  // ---- pages & layout ----
  addView(page) {
    const el = h('div', { class: page.bg ? 'page pdf' : 'page' });
    const v = { page, el, canvas: null, ctx: null, visible: false, dirty: true, i: this.views.length };
    el.view = v;
    this.views.push(v);
    this.pagesEl.append(el);
    this.io.observe(el);
    return v;
  }
  appendPage() {
    const p = blankPage(this.note.id);
    this.pages.push(p);
    this.note.pageIds.push(p.id);
    this.offs = offsets(this.pages);
    const v = this.addView(p);
    this.sizeViews(v.i);
    this.toSave.add(p);
    this.saveSoon();
  }
  /** Keep a blank page below everything written (bottom: lowest point of the latest change, note units). */
  grow(bottom) { while (this.offs[this.offs.length - 2] < bottom) this.appendPage(); }

  layout() {
    const vw = this.scroller.clientWidth;
    if (!vw) return;
    const w = Math.floor(Math.min(vw - (vw < 640 ? 20 : 48), 1000));
    if (w === this.cssW) return;
    const y = this.k ? (this.scroller.scrollTop - this.pagesEl.offsetTop) / this.k : null; // keep the same spot in view
    this.cssW = w;
    this.k = w / PAGE_W;
    this.pagesEl.style.width = w + 'px';
    this.sizeViews(0);
    for (const v of this.views) { v.dirty = true; if (v.canvas) this.paint(v); }
    if (y != null) this.scroller.scrollTop = y * this.k + this.pagesEl.offsetTop;
    if (this.sel) this.renderSel();
  }
  sizeViews(from) {
    const k = this.k, o = this.offs;
    if (!k) return;
    for (let i = from; i < this.views.length; i++) this.views[i].el.style.height = Math.round(o[i + 1] * k) - Math.round(o[i] * k) + 'px';
  }
  relayout = () => {
    cancelAnimationFrame(this.rl);
    this.rl = requestAnimationFrame(() => { this.layout(); this.toolbar.place(false); });
  };
  onIntersect = (entries) => {
    for (const en of entries) {
      const v = en.target.view;
      if (!v) continue;
      v.visible = en.isIntersecting;
      if (v.visible) { if (v.dirty || !v.canvas) this.paint(v); } else this.release(v);
    }
  };
  /** Paint a page's canvas: all of it, or only the band of note heights that changed. */
  paint(v, band) {
    if (!this.cssW) return;
    const top = this.offs[v.i], bot = this.offs[v.i + 1];
    const w = Math.round(this.cssW * DPR), hh = Math.round((Math.round(bot * this.k) - Math.round(top * this.k)) * DPR);
    if (!v.canvas) {
      v.canvas = h('canvas', { class: 'ink' });
      v.el.prepend(v.canvas);
      v.ctx = v.canvas.getContext('2d');
      v.dirty = true;
    }
    if (v.canvas.width !== w || v.canvas.height !== hh) { v.canvas.width = w; v.canvas.height = hh; v.dirty = true; }
    if (v.page.bg) this.wantBg(v);
    const all = v.dirty || !band;
    renderRegion(v.ctx, this.note, this.pages, top, all ? top : Math.max(top, band[0]), all ? bot : Math.min(bot, band[1]), w,
      { offs: this.offs, bgs: this.bgs, skip: this.sel && this.sel.set, breaks: true });
    v.dirty = false;
  }
  release(v) {
    if (v.canvas) {
      v.canvas.width = v.canvas.height = 0; // frees the memory right away on iPad
      v.canvas.remove();
      v.canvas = v.ctx = null;
    }
    v.dirty = true;
    this.bands.delete(v);
    const img = this.bgs.get(v.page.id);
    if (img) { if (img.close) img.close(); this.bgs.delete(v.page.id); }
  }
  /** Repaint wherever a change (box in note units) shows, on the next frame. */
  repaint(box) {
    if (!box) return;
    const y0 = box[1] - 2, y1 = box[3] + 2;
    for (const v of this.views) {
      if (y1 <= this.offs[v.i] || y0 >= this.offs[v.i + 1]) continue;
      if (!v.canvas) { v.dirty = true; continue; }
      const b = this.bands.get(v);
      this.bands.set(v, b ? [Math.min(b[0], y0), Math.max(b[1], y1)] : [y0, y1]);
    }
    if (!this.raf) this.raf = requestAnimationFrame(this.flushPaint);
  }
  flushPaint = () => {
    this.raf = 0;
    const bands = this.bands;
    this.bands = new Map();
    for (const [v, band] of bands) if (v.canvas) this.paint(v, band);
  };
  repaintAll() { for (const v of this.views) { v.dirty = true; if (v.canvas) this.paint(v); } }

  // imported PDF pages
  wantBg(v) {
    const p = v.page;
    if (this.bgs.has(p.id) || this.bgWant.has(p.id)) return;
    this.bgWant.add(p.id);
    store.bitmap(p.bg).then((img) => {
      this.bgWant.delete(p.id);
      if (!img) return;
      if (this.dead || !v.canvas) { if (img.close) img.close(); return; }
      this.bgs.set(p.id, img);
      v.dirty = true;
      this.paint(v);
    }).catch((err) => { this.bgWant.delete(p.id); console.error(err); });
  }
  loadThumbBgs() {
    const want = this.pages.filter((p, i) => p.bg && this.offs[i] < PAGE_H);
    if (!want.length) return;
    this.thumbReady = false;
    Promise.all(want.map((p) => store.bitmap(p.bg, 720).then((img) => { if (img) this.thumbBgs.set(p.id, img); })))
      .then(() => { this.thumbReady = true; }, (err) => console.error(err));
  }

  /** Note units of a stroke stored on page pi, as [x0, y0, x1, y1]. */
  box(s, pi) { const b = bbox(s), o = this.offs[pi]; return [b[0], b[1] + o, b[2], b[3] + o]; }
  pt(e, r) { return [(e.clientX - r.left) / this.k, (e.clientY - r.top) / this.k]; }

  // ---- pen input ----
  onDown = (e) => {
    if (this.active || e.button > 0) return;
    const onSel = !!(this.sel && this.sel.el.contains(e.target));
    if (e.pointerType === 'touch' && !onSel) return; // fingers scroll
    const r = this.pagesEl.getBoundingClientRect(), [x, y] = this.pt(e, r);
    if (!onSel && (x < 0 || x > PAGE_W || y < 0 || y > this.offs[this.offs.length - 1])) return;
    e.preventDefault();
    if (document.activeElement === this.title) this.title.blur();
    const cur = this.toolbar.current(), a = { id: e.pointerId, type: e.pointerType, ops: [] };
    this.active = a;
    if (e.pointerType !== 'touch') this.lastPen = performance.now();
    try { this.scroller.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
    if (onSel) { a.move = [x, y]; this.sel.el.classList.add('moving'); this.sel.bar.classList.add('hide'); return; }
    this.clearSel();
    if (cur.tool === 'lasso') {
      a.lasso = [x, y];
      this.live.begin('white', false);
    } else if (cur.tool === 'eraser') {
      a.eraser = { R: cur.size / 2, precise: cur.mode === 'precise', last: null };
      this.ring.style.setProperty('--d', cur.size * this.k + 'px');
      this.ring.classList.toggle('precise', a.eraser.precise);
      this.ring.classList.add('on');
      this.moveRing(e);
      this.eraseTo(x, y);
    } else {
      a.b = new StrokeBuilder(cur.tool, cur.color, cur.size, e.pointerType);
      a.paper = paperOf(this.note, this.pages[pageAt(this.offs, y)]);
      this.live.begin(a.paper, TOOLS[cur.tool].under);
      a.b.add(x, y, e.pointerType === 'pen' ? e.pressure : 0.5);
      this.live.draw(a.b, a.paper);
    }
  };
  onMove = (e) => {
    const a = this.active;
    if (!a || e.pointerId !== a.id) return;
    if (a.type !== 'touch') this.lastPen = performance.now();
    const r = this.pagesEl.getBoundingClientRect(); // the page may still be gliding from a fling
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    const evs = list && list.length ? list : [e];
    if (a.b) {
      for (const ev of evs) { const [x, y] = this.pt(ev, r); a.b.add(x, y, a.type === 'pen' ? ev.pressure : 0.5); }
      // Draw slightly ahead of the pen where the browser can predict it (feels lower-latency).
      const pred = e.getPredictedEvents ? e.getPredictedEvents() : null, q = pred && pred.length ? pred[pred.length - 1] : null;
      this.live.draw(a.b, a.paper, q ? [...this.pt(q, r), a.b.lastW] : null);
    } else if (a.eraser) {
      for (const ev of evs) this.eraseTo(...this.pt(ev, r));
      this.moveRing(e);
    } else if (a.lasso) {
      for (const ev of evs) {
        const [x, y] = this.pt(ev, r), n = a.lasso.length;
        if (Math.hypot(x - a.lasso[n - 2], y - a.lasso[n - 1]) * this.k >= 2) a.lasso.push(x, y);
      }
      this.live.lasso(a.lasso);
    } else if (a.move && this.sel) {
      const [x, y] = this.pt(e, r);
      this.sel.dx = x - a.move[0];
      this.sel.dy = y - a.move[1];
      this.sel.el.style.transform = `translate3d(${this.sel.dx * this.k}px, ${this.sel.dy * this.k}px, 0)`;
    }
  };
  onUp = (e) => {
    const a = this.active;
    if (!a || e.pointerId !== a.id) return;
    this.active = null;
    if (a.type !== 'touch') this.lastPen = performance.now();
    try { this.scroller.releasePointerCapture(e.pointerId); } catch (_) { /* already released */ }
    if (a.b) {
      if (e.type === 'pointerup') { const [x, y] = this.pt(e, this.pagesEl.getBoundingClientRect()); a.b.add(x, y, 0); }
      this.commitStroke(a.b.finish());
    } else if (a.eraser) {
      this.ring.classList.remove('on');
      this.record(a.ops);
    } else if (a.lasso) {
      this.live.clear();
      this.finishLasso(a.lasso);
    } else if (a.move) this.dropSel();
  };

  /** A finished stroke (note units) goes on the page where it starts. */
  commitStroke(s) {
    this.live.clear();
    if (!s.pts.length) return;
    const pi = pageAt(this.offs, s.pts[1]), page = this.pages[pi], o = this.offs[pi];
    for (let j = 1; j < s.pts.length; j += 3) s.pts[j] -= o;
    page.strokes.push(s);
    this.record([{ page, i: page.strokes.length - 1, del: [], ins: [s] }]);
    const box = this.box(s, pi);
    if (TOOLS[s.tool].under) this.repaint(box); // the highlighter is repainted beneath the ink
    else {
      const paper = paperOf(this.note, page);
      for (const v of this.views) {
        const top = this.offs[v.i];
        if (box[3] <= top || box[1] >= this.offs[v.i + 1] || !v.canvas) continue;
        if (v.dirty) { this.paint(v); continue; }
        const kd = v.canvas.width / PAGE_W;
        v.ctx.setTransform(kd, 0, 0, kd, 0, (o - top) * kd);
        drawStroke(v.ctx, s, paper, kd);
        v.ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
    }
    this.grow(box[3]);
  }

  /** Erase along the path from the last eraser position to (x, y), note units. */
  eraseTo(x, y) {
    const a = this.active, E = a.eraser, pts = [];
    if (E.last) { // test along the path so fast swipes don't skip strokes
      const dx = x - E.last[0], dy = y - E.last[1], n = Math.min(64, Math.ceil(Math.hypot(dx, dy) / Math.max(1, E.R * 0.5)));
      for (let i = 1; i <= n; i++) pts.push(E.last[0] + (dx * i) / n, E.last[1] + (dy * i) / n);
    } else pts.push(x, y);
    E.last = [x, y];
    let box = null;
    for (let pi = 0; pi < this.pages.length; pi++) {
      const page = this.pages[pi], list = page.strokes, o = this.offs[pi];
      for (let j = 0; j < pts.length && list.length; j += 2) {
        const px = pts[j], py = pts[j + 1] - o;
        for (let k = list.length - 1; k >= 0; k--) {
          const s = list[k];
          let rest;
          if (E.precise) { rest = eraseFrom(s, px, py, E.R); if (!rest) continue; } else if (hits(s, px, py, E.R)) rest = [];
          else continue;
          list.splice(k, 1, ...rest);
          a.ops.push({ page, i: k, del: [s], ins: rest });
          box = union(box, this.box(s, pi));
        }
      }
    }
    this.repaint(box);
  }
  moveRing(e) {
    const o = this.el.getBoundingClientRect();
    this.ring.style.transform = `translate3d(${e.clientX - o.left}px, ${e.clientY - o.top}px, 0)`;
  }

  // ---- undo / redo ----
  // A history entry is a list of splices: at index i of page.strokes, the strokes `del` were replaced by `ins`.
  record(ops) {
    if (!ops.length) return;
    this.undoStack.push({ ops });
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
    for (const op of ops) this.toSave.add(op.page);
    this.saveSoon();
    this.updateUndo();
  }
  opBox(op) {
    const pi = this.pages.indexOf(op.page);
    let b = null;
    for (const s of op.del) b = union(b, this.box(s, pi));
    for (const s of op.ins) b = union(b, this.box(s, pi));
    return b;
  }
  undo(gesture) {
    if (this.active) return;
    this.clearSel();
    const act = this.undoStack.pop();
    if (!act) { if (gesture) this.flash('Nothing to undo'); return; }
    let box = null;
    for (let j = act.ops.length - 1; j >= 0; j--) {
      const op = act.ops[j];
      op.page.strokes.splice(op.i, op.ins.length, ...op.del);
      box = union(box, this.opBox(op));
      this.toSave.add(op.page);
    }
    this.redoStack.push(act);
    this.afterHistory(box);
    if (gesture) this.flash('Undo');
  }
  redo(gesture) {
    if (this.active) return;
    this.clearSel();
    const act = this.redoStack.pop();
    if (!act) { if (gesture) this.flash('Nothing to redo'); return; }
    let box = null;
    for (const op of act.ops) {
      op.page.strokes.splice(op.i, op.del.length, ...op.ins);
      box = union(box, this.opBox(op));
      this.toSave.add(op.page);
    }
    this.undoStack.push(act);
    this.afterHistory(box);
    if (box) this.grow(box[3]);
    if (gesture) this.flash('Redo');
  }
  afterHistory(box) {
    this.repaint(box);
    this.saveSoon();
    this.updateUndo();
  }
  updateUndo() {
    this.undoBtn.disabled = !this.undoStack.length;
    this.redoBtn.disabled = !this.redoStack.length;
  }
  flash(msg) {
    this.hud.textContent = msg;
    this.hud.classList.add('show');
    clearTimeout(this.hudTimer);
    this.hudTimer = setTimeout(() => this.hud.classList.remove('show'), 700);
  }

  // ---- finger gestures: two-finger tap undoes, three-finger tap redoes ----
  onTouchStart = (e) => {
    if (this.active) { e.preventDefault(); return; } // palm or finger while writing: don't scroll
    for (const t of e.touches) if (t.touchType === 'stylus') { e.preventDefault(); this.tap = null; return; } // the Pencil never scrolls
    const now = performance.now();
    if (!this.tap) this.tap = { t0: now, max: 0, start: new Map(), moved: false };
    for (const t of e.changedTouches) this.tap.start.set(t.identifier, [t.clientX, t.clientY]);
    this.tap.max = Math.max(this.tap.max, e.touches.length);
  };
  onTouchMove = (e) => {
    if (this.active) { e.preventDefault(); return; }
    for (const t of e.touches) if (t.touchType === 'stylus') { e.preventDefault(); return; }
    const tp = this.tap;
    if (!tp) return;
    for (const t of e.changedTouches) {
      const s = tp.start.get(t.identifier);
      if (s && Math.hypot(t.clientX - s[0], t.clientY - s[1]) > 14) tp.moved = true;
    }
  };
  onTouchEnd = (e) => {
    const tp = this.tap;
    if (!tp || e.touches.length) return;
    this.tap = null;
    const now = performance.now();
    if (e.type === 'touchcancel' || tp.moved || now - tp.t0 > 450 || now - this.lastPen < 400 || this.active) return;
    if (tp.max === 2) this.undo(true);
    else if (tp.max === 3) this.redo(true);
  };
  onKey = (e) => {
    if (e.target === this.title) return;
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
    else if (mod && key === 'y') { e.preventDefault(); this.redo(); }
    else if (this.sel && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); this.selDelete(); }
    else if (this.sel && e.key === 'Escape') this.clearSel();
  };

  // ---- lasso selection ----
  finishLasso(poly) {
    if (poly.length < 8) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < poly.length; i += 2) { x0 = Math.min(x0, poly[i]); x1 = Math.max(x1, poly[i]); y0 = Math.min(y0, poly[i + 1]); y1 = Math.max(y1, poly[i + 1]); }
    if ((x1 - x0) * this.k < 6 && (y1 - y0) * this.k < 6) return; // a tap, not a loop
    const items = [];
    this.pages.forEach((page, pi) => {
      const o = this.offs[pi];
      if (!page.strokes.length) return;
      const local = poly.map((v, j) => (j % 2 ? v - o : v)), lb = [x0, y0 - o, x1, y1 - o];
      for (const s of page.strokes) if (lassoed(s, local, lb)) items.push({ page, s });
    });
    if (items.length) this.select(items);
  }
  select(items) {
    const el = h('div', { class: 'sel' }, h('canvas')), bar = this.selBar();
    this.sel = { items, set: new Set(items.map((t) => t.s)), box: null, el, bar, dx: 0, dy: 0 };
    this.pagesEl.append(el, bar);
    this.renderSel();
    this.repaint(this.sel.box); // the selected strokes now show only on the selection layer
  }
  /** Draw the selected strokes on the selection layer and place its action bar. */
  renderSel() {
    const S = this.sel, k = this.k, pad = 8, c = S.el.firstChild;
    S.box = null;
    for (const t of S.items) S.box = union(S.box, this.box(t.s, this.pages.indexOf(t.page)));
    const [x0, y0, x1, y1] = S.box, left = x0 * k - pad, top = y0 * k - pad, w = (x1 - x0) * k + 2 * pad, hh = (y1 - y0) * k + 2 * pad;
    Object.assign(S.el.style, { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', transform: '' });
    const q = Math.min(DPR, Math.sqrt(12e6 / (w * hh)), 8000 / hh, 8000 / w); // stay inside Safari's canvas limits
    c.width = Math.ceil(w * q);
    c.height = Math.ceil(hh * q);
    const ctx = c.getContext('2d'), kd = k * q;
    for (const t of S.items) {
      const o = this.offs[this.pages.indexOf(t.page)];
      ctx.setTransform(kd, 0, 0, kd, -left * q, (o * k - top) * q);
      drawStroke(ctx, t.s, paperOf(this.note, t.page), kd);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.placeBar();
  }
  placeBar() {
    const S = this.sel, k = this.k, bar = S.bar, bw = bar.offsetWidth, bh = bar.offsetHeight;
    const visTop = this.bar.getBoundingClientRect().bottom - this.pagesEl.getBoundingClientRect().top + 8;
    let top = S.box[1] * k - 8 - 12 - bh;
    if (top < visTop) top = S.box[3] * k + 8 + 12;
    const left = clamp(((S.box[0] + S.box[2]) / 2) * k - bw / 2, 4, this.cssW - bw - 4);
    bar.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }
  selBar() {
    const bar = h('div', { class: 'sel-bar', role: 'toolbar', 'aria-label': 'Selection' },
      h('button', { onclick: (e) => this.selColor(e.currentTarget) }, h('span', { class: 'sel-sw' }), 'Colour'),
      h('button', { onclick: (e) => this.selSize(e.currentTarget) }, iconEl('weight', 20), 'Size'),
      h('button', { class: 'danger', onclick: () => this.selDelete() }, iconEl('trash', 20), 'Delete'));
    bar.addEventListener('pointerdown', (e) => e.stopPropagation()); // a tap here is not a new lasso
    return bar;
  }
  clearSel() {
    const S = this.sel;
    if (!S) return;
    this.sel = null;
    if (this.selPop) this.selPop.close();
    S.el.firstChild.width = S.el.firstChild.height = 0;
    S.el.remove();
    S.bar.remove();
    this.repaint(S.box); // the strokes go back onto the pages
  }
  dropSel() {
    const S = this.sel;
    if (!S) return;
    const dx = S.dx, dy = S.dy;
    S.dx = S.dy = 0;
    S.el.classList.remove('moving');
    S.bar.classList.remove('hide');
    if (Math.abs(dx) * this.k + Math.abs(dy) * this.k < 1) { S.el.style.transform = ''; this.placeBar(); return; }
    const ops = [];
    S.items = S.items.map((t) => {
      const o = this.offs[this.pages.indexOf(t.page)], i = t.page.strokes.indexOf(t.s);
      t.page.strokes.splice(i, 1);
      ops.push({ page: t.page, i, del: [t.s], ins: [] });
      const pj = pageAt(this.offs, t.s.pts[1] + o + dy), page = this.pages[pj]; // it now belongs where it starts
      const s = copyStroke(t.s, { dx, dy: dy + o - this.offs[pj] });
      page.strokes.push(s);
      ops.push({ page, i: page.strokes.length - 1, del: [], ins: [s] });
      return { page, s };
    });
    S.set = new Set(S.items.map((t) => t.s));
    this.record(ops);
    this.renderSel();
    this.grow(S.box[3]);
  }
  selDelete() {
    const S = this.sel;
    if (!S) return;
    const ops = [];
    for (const t of S.items) {
      const i = t.page.strokes.indexOf(t.s);
      if (i < 0) continue;
      t.page.strokes.splice(i, 1);
      ops.push({ page: t.page, i, del: [t.s], ins: [] });
    }
    S.items = [];
    S.set = new Set();
    this.clearSel();
    this.record(ops);
  }
  /** Replace every selected stroke with make(original) as one undoable change. from: the strokes to replace (default: the selection). */
  restyle(make, from) {
    const S = this.sel, ops = [];
    S.items = (from || S.items).map((t, j) => {
      const cur = S.items[j].s, i = t.page.strokes.indexOf(cur), s = make(t.s);
      t.page.strokes.splice(i, 1, s);
      ops.push({ page: t.page, i, del: [cur], ins: [s] });
      return { page: t.page, s };
    });
    S.set = new Set(S.items.map((t) => t.s));
    this.record(ops);
    this.renderSel();
  }
  selColor(btn) {
    const S = this.sel, hi = S.items.every((t) => t.s.tool === 'highlighter'), paper = this.note.paper;
    const pick = (c) => { this.restyle((s) => copyStroke(s, { color: c })); };
    const custom = h('input', { type: 'color', value: inkColor(hi ? HI_COLORS[0] : 'ink', paper), 'aria-label': 'Custom colour' });
    custom.addEventListener('change', () => pick(custom.value));
    const grid = h('div', { class: 'pal-grid' }, (hi ? HI_COLORS : INK_COLORS).map((c) =>
      h('button', { class: 'pal-sw', 'aria-label': NAMES[c] || c, title: NAMES[c] || c, style: `--c:${inkColor(c, paper)}`, onclick: () => { pick(c); this.selPop.close(); } })));
    this.selPop = popover(btn, h('div', { class: 'pal-pop' }, grid, h('label', { class: 'pal-custom' }, h('span', { class: 'pal-wheel' }, custom), 'Custom colour')), { side: 'bottom' });
  }
  selSize(btn) {
    const S = this.sel, orig = S.items.slice();
    const val = h('span', { class: 'sp-val' }, '100%');
    const range = h('input', { type: 'range', class: 'range', min: -1.32, max: 1.58, step: 0.01, value: 0, 'aria-label': 'Thickness' });
    const f = () => 2 ** +range.value;
    range.addEventListener('input', () => { // preview on the selection layer only
      val.textContent = Math.round(f() * 100) + '%';
      const keep = S.items;
      S.items = orig.map((t) => ({ page: t.page, s: copyStroke(t.s, { scale: f() }) }));
      this.renderSel();
      S.items = keep;
    });
    range.addEventListener('change', () => { if (this.sel === S) this.restyle((s) => copyStroke(s, { scale: f() }), orig); });
    this.selPop = popover(btn, h('div', { class: 'size-pop' }, h('div', { class: 'sp-head' }, h('strong', null, 'Thickness'), val), range), { side: 'bottom' });
  }

  // ---- page format ----
  syncFormat() {
    const n = this.note;
    this.fmtLabel.textContent = STYLE_NAMES[n.pattern] || 'Blank';
    this.fmtBtn.dataset.paper = n.paper;
    this.fmtBtn.setAttribute('aria-label', `Page format: ${n.paper === 'black' ? 'black' : 'white'}, ${STYLE_NAMES[n.pattern] || 'blank'}`);
    this.el.classList.toggle('black-paper', n.paper === 'black');
  }
  openPaper() {
    const st = { paper: this.note.paper, pattern: this.note.pattern };
    const note = this.pages.some((p) => p.bg) ? h('p', { class: 'pp-note' }, 'Imported PDF pages keep their own look.') : null;
    popover(this.fmtBtn, h('div', { class: 'paper-pop' }, paperPicker(st, () => {
      this.note.paper = st.paper;
      this.note.pattern = st.pattern;
      this.syncFormat();
      this.repaintAll();
      if (this.sel) this.renderSel();
      this.toolbar.render();
      saveJSON('bn.paper', st);
      this.saveNote();
    }), note), { side: 'bottom' });
  }

  // ---- saving ----
  saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 700);
  }
  save() {
    clearTimeout(this.saveTimer);
    if (!this.toSave.size) return;
    const pages = [...this.toSave];
    this.toSave.clear();
    this.note.updated = Date.now();
    this.note.pageIds = this.pages.map((p) => p.id);
    store.savePages(pages).catch(this.fail);
    store.saveNote(this.note).catch(this.fail);
  }
  saveNote() {
    this.note.updated = Date.now();
    store.saveNote(this.note).catch(this.fail);
  }
  fail = (err) => { console.error(err); toast('Could not save. Storage may be full.'); };
  /** The top of the note (one Letter page tall) as a small JPEG for the folder view. */
  thumbnail() {
    const c = document.createElement('canvas');
    c.width = 360;
    c.height = Math.round((360 * PAGE_H) / PAGE_W);
    renderRegion(c.getContext('2d'), this.note, this.pages, 0, 0, PAGE_H, c.width, { offs: this.offs, bgs: this.thumbBgs });
    return c.toDataURL('image/jpeg', 0.82);
  }
  flush() {
    if (this.k) this.note.scrollY = (this.scroller.scrollTop - this.pagesEl.offsetTop) / this.k;
    delete this.note.scrollPage;
    this.save();
    store.saveNote(this.note).catch(this.fail);
    if (this.thumbReady) store.saveThumb(this.note.id, this.thumbnail()).catch(this.fail);
  }
  onHide = (e) => { if (e.type === 'pagehide' || document.visibilityState === 'hidden') this.flush(); };

  /** Called before the next screen is built, so its reads see these writes. */
  leave() {
    if (this.active) this.onUp({ pointerId: this.active.id, type: 'pointercancel' });
    this.flush();
  }
  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.rl);
    cancelAnimationFrame(this.raf);
    clearTimeout(this.hudTimer);
    this.io.disconnect();
    this.ro.disconnect();
    window.removeEventListener('keydown', this.onKey);
    document.removeEventListener('visibilitychange', this.onHide);
    window.removeEventListener('pagehide', this.onHide);
    if (this.selPop) this.selPop.close();
    for (const v of this.views) this.release(v);
    for (const img of this.thumbBgs.values()) if (img.close) img.close();
    this.live.destroy();
    this.toolbar.destroy();
  }
}
