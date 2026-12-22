// editor.js: a note. Seamless pages, Apple Pencil input, eraser, lasso, gestures, zoom, undo/redo and saving.
// The Apple Pencil (or a mouse) writes and a finger moves the pages. Two fingers pinch to zoom; a two-finger tap
// undoes, a three-finger tap redoes. Pages sit edge to edge, so writing carries on across a page break. Each stroke
// is stored on the page where it starts, in that page's units, and drawn wherever it reaches. The pages are drawn
// in tiles at the size they are shown, and only the tiles near the screen are kept, so ink stays sharp when zoomed
// in and long notes stay fast and within the iPad's canvas memory limit. The page overview (overview.js) adds,
// copies, moves and deletes whole pages.
import { h, iconEl, menu, popover, paperPicker, saveJSON, toast } from './ui.js';
import { store, uid, shrinkImage } from './db.js';
import { PAGE_W, PAGE_H, TOOLS, StrokeBuilder, drawStroke, drawItem, drawLive, renderRect, renderRegion, offsets, bbox, hits, eraseFrom, lassoed, copyStroke, strokeAlong, scaleItem, photoItem, photosIn, isPhoto, paperOf } from './ink.js';
import { Toolbar } from './toolbar.js';
import { colorPanel } from './palette.js';
import { Fingers } from './fingers.js';
import { pageOverview } from './overview.js';
import { recognize, lineShape, arrowShape, label, shapeOf } from './shapes.js';
import { getClip, hasClip, setClip, toClip } from './clipboard.js';
import { Samples } from './samples.js';
import { Dots } from './dots.js';

const DPR = Math.min(2, window.devicePixelRatio || 1);
const TILE = 512;          // CSS px: the pages are drawn in square tiles this size
const TILE_BUDGET = 24e6;  // device px of tiles kept at most, unless the screen alone needs more (about 100 MB)
const MIN_ZOOM = 0.5, MAX_ZOOM = 4; // against the page filling the width of the screen
const SNAP = 0.06;         // a zoom this close to 1 becomes exactly 1
const HOLD_MS = 500, HOLD_PX = 5; // the pen held this still (CSS px) this long at the end of a stroke: make it a shape
const TAP = 12;            // CSS px: how close to a shape's line a tap with the lasso picks it up
const PIC_BUDGET = 24e6;   // px of decoded photos kept at most, unless those on screen alone need more (about 100 MB)
const STYLE_NAMES = { blank: 'Blank', lined: 'Lined', dotted: 'Dotted', grid: 'Grid', engineering: 'Engineering' };
const blankPage = (noteId) => ({ id: uid(), noteId, strokes: [] });
const union = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
const clamp = (v, a, b) => Math.min(Math.max(v, a), Math.max(a, b));

const inRange = (t, R) => t.c >= R[0] && t.c <= R[2] && t.r >= R[1] && t.r <= R[3];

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
  constructor(ed) { this.ed = ed; this.c = h('canvas', { class: 'live' }); this.ctx = this.c.getContext('2d'); this.box = null; this.left = this.top = 0; }
  begin(paper, under) {
    const ed = this.ed, s = ed.scroller, vw = s.clientWidth, vh = s.clientHeight, mx = Math.round(vw * 0.2), my = Math.round(vh * 0.2);
    const vx = s.scrollLeft - ed.pagesEl.offsetLeft, vy = s.scrollTop - ed.pagesEl.offsetTop;
    const left = clamp(Math.floor(vx - mx), 0, ed.cssW - 1), top = clamp(Math.floor(vy - my), 0, ed.cssH - 1);
    const wide = Math.max(1, Math.min(ed.cssW, Math.ceil(vx + vw + mx)) - left), tall = Math.max(1, Math.min(ed.cssH, Math.ceil(vy + vh + my)) - top);
    const w = Math.round(wide * DPR), hh = Math.round(tall * DPR);
    if (this.c.width !== w || this.c.height !== hh) { this.c.width = w; this.c.height = hh; this.box = null; } else this.clear();
    this.left = left;
    this.top = top;
    this.c.style.cssText = `left:${left}px;top:${top}px;width:${wide}px;height:${tall}px`;
    // The highlighter shows beneath the ink while you draw it, as it will once it is on the page.
    this.c.style.mixBlendMode = under ? (paper === 'black' ? 'screen' : 'multiply') : '';
    if (this.c.parentNode !== ed.pagesEl) ed.pagesEl.append(this.c);
  }
  /** Scale the context to note units; returns device px per unit. */
  units() { const kd = this.ed.k * DPR; this.ctx.setTransform(kd, 0, 0, kd, -this.left * DPR, -this.top * DPR); return kd; }
  mark(b, kd) {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.box = b && [Math.floor(b[0] * kd - this.left * DPR) - 4, Math.floor(b[1] * kd - this.top * DPR) - 4, Math.ceil((b[2] - b[0]) * kd) + 8, Math.ceil((b[3] - b[1]) * kd) + 8];
  }
  draw(b, paper, extra) {
    this.clear();
    const kd = this.units();
    this.mark(drawLive(this.ctx, b, paper, kd, extra), kd);
  }
  /** A finished stroke (a shape the pen is still holding). */
  stroke(s, paper) {
    this.clear();
    const kd = this.units();
    drawStroke(this.ctx, s, paper, kd);
    this.mark(bbox(s), kd);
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
  /** Let go of the canvas (the pages changed size; begin() makes it afresh). Left as it was, it could stick out past the pages. */
  reset() { this.c.width = this.c.height = 0; this.c.style.cssText = 'width:0;height:0'; this.box = null; }
  destroy() { this.c.width = this.c.height = 0; this.c.remove(); }
}

class Editor {
  constructor(note, folder, pages, nav) {
    this.note = note; this.folder = folder; this.nav = nav; this.pages = pages;
    this.views = []; this.undoStack = []; this.redoStack = [];
    this.toSave = new Set(); this.active = null; this.sel = null; this.dots = new Dots(this);
    this.saveTimer = 0; this.cssW = 0; this.cssH = 0; this.boardW = 0; this.k = 0; this.bands = new Map(); this.raf = 0;
    this.tiles = new Map(); this.tilePx = 0; this.tileRaf = 0; this.view = null; this.spot = null; this.layoutW = 0; this.pinch = null; this.snap = null;
    this.zoom = clamp(+note.zoom || 1, MIN_ZOOM, MAX_ZOOM);
    this.bgs = new Map(); this.bgWant = new Set(); this.thumbBgs = new Map(); this.thumbWait = 0;
    this.pics = new Map(); this.picWant = new Set(); this.thumbPics = new Map(); this.thumbPicWant = new Set(); // photos, decoded
    this.busy = 0; this.copies = 0; // busy: photos being stored (clean-up waits); copies: copy operations started
    if (note.scrollY == null) note.scrollY = note.scrollPage ? note.scrollPage * PAGE_H : -1e9;
    this.trimPages();
    note.pageIds = pages.map((p) => p.id);
    this.offs = offsets(pages);
    this.build();
    for (const p of pages) this.addView(p);
    this.loadThumbBgs();
    this.loadThumbPics();
  }

  /** Keep exactly one blank page after the last page with anything on it, so there is always room to write. */
  trimPages() {
    const P = this.pages, offs = offsets(P);
    let used = -1;
    P.forEach((p, i) => {
      if (p.bg || p.strokes.length) used = Math.max(used, i);
      for (const s of p.strokes) used = Math.max(used, pageAt(offs, offs[i] + bbox(s)[3] - 0.01));
    });
    if (P.length > used + 2) store.deletePages(P.splice(used + 2).map((p) => p.id)).catch(() => {});
    if (P.length === used + 1) P.push(blankPage(this.note.id));
  }

  build() {
    const n = this.note;
    this.title = h('input', { class: 'title-input', value: n.title, readonly: true, 'aria-label': 'Note title', maxlength: '80', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'done' });
    // Read-only until tapped: iPad's Scribble turns Pencil writing near a text field into typing, and the title sits
    // just above the page, so it could take a stroke meant for the top of the page.
    const editable = () => { this.title.readOnly = false; };
    this.title.addEventListener('pointerdown', editable);
    this.title.addEventListener('focus', editable);
    this.title.addEventListener('blur', () => { this.title.readOnly = true; });
    this.title.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.title.blur(); });
    this.title.addEventListener('change', () => {
      n.title = this.title.value.trim() || 'Untitled';
      this.title.value = n.title;
      this.saveNote();
    });
    this.undoBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Undo', title: 'Undo (or tap with two fingers)', onclick: () => this.undo() }, iconEl('undo'));
    this.redoBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Redo', title: 'Redo (or tap with three fingers)', onclick: () => this.redo() }, iconEl('redo'));
    this.addBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Insert', 'aria-haspopup': 'menu', title: 'Add a photo or screenshot, or paste', onclick: (e) => this.openInsert(e.currentTarget) }, iconEl('plus'));
    this.picker = h('input', { type: 'file', accept: 'image/*', hidden: true });
    this.picker.addEventListener('change', () => { const f = this.picker.files && this.picker.files[0]; this.picker.value = ''; if (f) this.insertPhoto(f); });
    this.pagesBtn = h('button', { class: 'bar-btn icon', 'aria-label': 'Pages', title: 'All pages: go to one, or add, copy, move or delete pages', onclick: () => this.openPages() }, iconEl('pages'));
    this.fmtLabel = h('span', { class: 'fmt-label' });
    this.fmtBtn = h('button', { class: 'fmt', 'aria-haspopup': 'dialog', title: 'Change the page format', onclick: () => this.openPaper() }, h('span', { class: 'fmt-dot' }), this.fmtLabel, iconEl('down', 16));
    this.bar = h('header', { class: 'bar glass' },
      h('div', { class: 'bar-side' }, h('button', { class: 'bar-btn back', onclick: () => this.nav.folder(n.folderId) }, iconEl('back'), h('span', { class: 'back-label' }, this.folder ? this.folder.name : 'Back')), this.pagesBtn),
      h('div', { class: 'bar-mid' }, this.title),
      h('div', { class: 'bar-side end' }, this.addBtn, this.undoBtn, this.redoBtn, this.fmtBtn));
    this.pagesEl = h('div', { class: 'pages' });
    this.board = h('div', { class: 'board' }, this.pagesEl); // as wide as the screen, or the zoomed-in pages and a margin
    this.scroller = h('div', { class: 'scroller' }, this.board);
    this.boundsEl = h('div', { class: 'tb-bounds', 'aria-hidden': 'true' });
    this.ring = h('div', { class: 'eraser-ring', 'aria-hidden': 'true' });
    this.hud = h('div', { class: 'hud', role: 'status' });
    this.el = h('section', { class: 'screen editor' }, this.scroller, this.bar, this.boundsEl, this.ring, this.hud, this.picker);
    this.syncFormat();
    this.toolbar = new Toolbar(this.el, {
      boundsEl: this.boundsEl, paper: () => this.note.paper, scale: () => this.k,
      onChange: (cur) => { if (cur.tool !== 'lasso') this.clearSel(); else if (!this.sel) this.dots.clear(); },
    });
    this.live = new LiveLayer(this);

    const s = this.scroller;
    s.addEventListener('pointerdown', this.onDown);
    s.addEventListener('pointermove', this.onMove);
    s.addEventListener('pointerup', this.onUp);
    s.addEventListener('pointercancel', this.onUp);
    s.addEventListener('scroll', this.onScroll, { passive: true });
    // fingers move the pages, pinch to zoom and tap (two: undo, three: redo); a hand resting on the screen does nothing
    this.fingers = new Fingers(this.el, s, {
      onTap: (n) => (n === 2 ? this.undo(true) : this.redo(true)),
      onPen: () => this.toolbar.cancelDrag(),
      onZoom: this.onZoom,
    });
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    this.io = new IntersectionObserver(this.onIntersect, { root: s, rootMargin: '120% 0px' }); // loads imported pages' images
    this.ro = new ResizeObserver(() => this.relayout());
    window.addEventListener('keydown', this.onKey);
    document.addEventListener('visibilitychange', this.onHide);
    window.addEventListener('pagehide', this.onHide);
    this.updateUndo();
  }

  /** Called once the screen is in the document. */
  mounted() {
    const s = this.scroller, n = this.note;
    this.layout(false);
    s.scrollLeft = (n.scrollX || 0) * this.k + this.pagesEl.offsetLeft;
    s.scrollTop = Math.max(0, n.scrollY * this.k + this.pagesEl.offsetTop);
    this.updateTiles();
    this.ro.observe(s);
    this.toolbar.place(false);
  }

  // ---- pages & layout ----
  addView(page) {
    const el = h('div', { class: page.bg ? 'page pdf' : 'page' });
    const v = { page, el, visible: false, i: this.views.length };
    el.view = v;
    this.views.push(v);
    this.pagesEl.insertBefore(el, this.views[v.i - 1] ? this.views[v.i - 1].el.nextSibling : this.pagesEl.firstChild);
    if (page.bg) this.io.observe(el);
    return v;
  }
  appendPage() {
    const p = blankPage(this.note.id);
    this.pages.push(p);
    this.note.pageIds.push(p.id);
    this.offs = offsets(this.pages);
    const v = this.addView(p), oldH = this.cssH;
    this.sizeViews(v.i);
    for (const t of [...this.tiles.values()]) if (t.y + t.h >= oldH && t.h < TILE) this.dropTile(t); // the bottom row grows
    this.toSave.add(p);
    this.saveSoon();
  }
  /** Keep a blank page below everything written (bottom: lowest point of the latest change, note units). */
  grow(bottom) {
    if (this.offs[this.offs.length - 2] >= bottom) return;
    while (this.offs[this.offs.length - 2] < bottom) this.appendPage();
    this.updateTiles();
  }

  /** Size the pages for the width of the screen and the zoom. keep: keep the same spot in view. */
  layout(keep = true) {
    const s = this.scroller, vw = s.clientWidth;
    if (!vw) return;
    const gap = vw < 640 ? 20 : 48, fit = Math.floor(Math.min(vw - gap, 1000)), w = Math.round(fit * this.zoom);
    const boardW = Math.max(vw, w + gap), spot = keep && this.k ? this.spot : null;
    this.layoutW = vw;
    if (w === this.cssW && boardW === this.boardW) return;
    this.cssW = w;
    this.boardW = boardW;
    this.k = w / PAGE_W;
    this.board.style.width = boardW + 'px';
    this.pagesEl.style.width = w + 'px';
    this.sizeViews(0);
    this.dropTiles();
    this.live.reset();
    if (spot) {
      s.scrollLeft = spot[0] * this.k + this.pagesEl.offsetLeft - vw / 2;
      s.scrollTop = spot[1] * this.k + this.pagesEl.offsetTop;
    }
    if (this.sel) this.renderSel(); else this.dots.place();
  }
  sizeViews(from) {
    const k = this.k, o = this.offs;
    if (!k) return;
    for (let i = from; i < this.views.length; i++) this.views[i].el.style.height = Math.round(o[i + 1] * k) - Math.round(o[i] * k) + 'px';
    this.cssH = Math.round(o[o.length - 1] * k);
  }
  relayout = () => {
    cancelAnimationFrame(this.rl);
    this.rl = requestAnimationFrame(() => {
      if (this.pinch) return;
      this.layout();
      this.updateTiles();
      this.toolbar.place(false);
    });
  };
  onScroll = () => this.updateTiles();
  onIntersect = (entries) => {
    for (const en of entries) {
      const v = en.target.view;
      if (!v) continue;
      v.visible = en.isIntersecting;
      if (v.visible) this.wantBg(v);
      else this.dropBg(v.page);
    }
  };

  // ---- tiles ----
  // A tile covers TILE x TILE CSS px of the pages (less at the right and bottom edges) at the current zoom.
  // Tiles on screen are drawn at once, those near it a few at a time, and those far away let go.
  /** Columns and rows of the tiles within mx, my CSS px of the view v, as [c0, r0, c1, r1]. */
  tileRange(v, mx, my) {
    return [Math.max(0, Math.floor((v.x - mx) / TILE)), Math.max(0, Math.floor((v.y - my) / TILE)),
      Math.min(Math.ceil(this.cssW / TILE), Math.ceil((v.x + v.w + mx) / TILE)) - 1, Math.min(Math.ceil(this.cssH / TILE), Math.ceil((v.y + v.h + my) / TILE)) - 1];
  }
  updateTiles() {
    if (!this.cssW || this.pinch || this.dead) return;
    const s = this.scroller, v = this.view = { x: s.scrollLeft - this.pagesEl.offsetLeft, y: s.scrollTop - this.pagesEl.offsetTop, w: s.clientWidth, h: s.clientHeight };
    // The note point at the top centre of the view, kept in view when the screen turns. (Not while the screen is
    // changing size: the browser may already have moved the pages to fit the new size.)
    if (v.w === this.layoutW) this.spot = [(v.x + v.w / 2) / this.k, v.y / this.k];
    const keep = this.tileRange(v, 384, v.h), see = this.tileRange(v, 0, 0);
    for (const t of [...this.tiles.values()]) if (!inRange(t, keep)) this.dropTile(t);
    for (let r = see[1]; r <= see[3]; r++) {
      for (let c = see[0]; c <= see[2]; c++) if (!this.tiles.has(r * 64 + c)) { this.makeRoom(see); this.addTile(c, r); }
    }
    if (!this.tileRaf) this.tileRaf = requestAnimationFrame(this.fillNear);
  }
  /** Draw the tiles near the screen, nearest first, a few milliseconds' worth each frame. */
  fillNear = () => {
    this.tileRaf = 0;
    const v = this.view;
    if (!v || !this.cssW || this.pinch || this.dead) return;
    const near = this.tileRange(v, 128, v.h * 0.6), want = [];
    for (let r = near[1]; r <= near[3]; r++) {
      for (let c = near[0]; c <= near[2]; c++) if (!this.tiles.has(r * 64 + c)) want.push([c, r, this.distance(c * TILE, r * TILE, TILE, TILE)]);
    }
    want.sort((a, b) => a[2] - b[2]);
    const t0 = performance.now();
    for (const [c, r] of want) {
      if (!this.makeRoom(near)) return;
      this.addTile(c, r);
      if (performance.now() - t0 > 6) { this.tileRaf = requestAnimationFrame(this.fillNear); return; }
    }
  };
  /** CSS px from the view to the box x, y, w, h (0: on screen). */
  distance(x, y, w, h) {
    const v = this.view;
    return Math.max(0, v.x - x - w, x - v.x - v.w) + Math.max(0, v.y - y - h, y - v.y - v.h);
  }
  /** Let go of the farthest tiles outside `range` until another tile fits in the budget. False if none can go. */
  makeRoom(range) {
    while (this.tilePx + TILE * TILE * DPR * DPR > TILE_BUDGET) {
      let far = null, fd = 0;
      for (const t of this.tiles.values()) {
        const d = inRange(t, range) ? 0 : this.distance(t.x, t.y, t.w, t.h);
        if (d > fd) { far = t; fd = d; }
      }
      if (!far) return false;
      this.dropTile(far);
    }
    return true;
  }
  addTile(c, r) {
    const x = c * TILE, y = r * TILE, w = Math.min(TILE, this.cssW - x), hh = Math.min(TILE, this.cssH - y);
    const canvas = h('canvas', { class: 'tile' }), t = { id: r * 64 + c, c, r, x, y, w, h: hh, canvas, ctx: null };
    canvas.width = Math.round(w * DPR);
    canvas.height = Math.round(hh * DPR);
    canvas.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${hh}px`;
    t.ctx = canvas.getContext('2d');
    this.tiles.set(t.id, t);
    this.tilePx += canvas.width * canvas.height;
    this.paintTile(t);
    this.pagesEl.append(canvas);
    return t;
  }
  /** Draw a tile: all of it, or the part b (note units) that changed. */
  paintTile(t, b) {
    const k = this.k, x0 = t.x / k, y0 = t.y / k, missing = new Set();
    renderRect(t.ctx, this.note, this.pages, x0, y0, k * DPR, b ? b[0] : x0, b ? b[1] : y0, b ? b[2] : x0 + t.w / k, b ? b[3] : y0 + t.h / k,
      { offs: this.offs, bgs: this.bgs, pics: this.pics, missing, skip: this.dots.skip || (this.sel && this.sel.set), breaks: true });
    for (const id of missing) this.loadPic(id);
  }
  dropTile(t) {
    this.tilePx -= t.canvas.width * t.canvas.height;
    t.canvas.width = t.canvas.height = 0; // frees the memory right away on iPad
    t.canvas.remove();
    this.tiles.delete(t.id);
    this.bands.delete(t);
  }
  dropTiles() { for (const t of [...this.tiles.values()]) this.dropTile(t); }
  /** Repaint wherever a change (box in note units) shows, on the next frame. */
  repaint(box) {
    if (!box) return;
    const b = [box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2], k = this.k;
    for (const t of this.tiles.values()) {
      if (b[2] * k <= t.x || b[0] * k >= t.x + t.w || b[3] * k <= t.y || b[1] * k >= t.y + t.h) continue;
      this.bands.set(t, union(this.bands.get(t), b));
    }
    if (!this.raf) this.raf = requestAnimationFrame(this.flushPaint);
  }
  flushPaint = () => {
    this.raf = 0;
    const bands = this.bands;
    this.bands = new Map();
    for (const [t, b] of bands) if (this.tiles.get(t.id) === t) this.paintTile(t, b);
  };
  repaintAll() { this.dropTiles(); this.updateTiles(); }

  // imported PDF pages
  wantBg(v) {
    const p = v.page;
    if (!p.bg || this.bgs.has(p.id) || this.bgWant.has(p.id)) return;
    this.bgWant.add(p.id);
    store.bitmap(p.bg).then((img) => {
      this.bgWant.delete(p.id);
      if (!img) return;
      const w = this.views.find((x) => x.page === p); // the pages may have been rearranged meanwhile
      if (this.dead || !w || !w.visible) { if (img.close) img.close(); return; }
      this.bgs.set(p.id, img);
      this.repaint([0, this.offs[w.i], PAGE_W, this.offs[w.i + 1]]);
    }).catch((err) => { this.bgWant.delete(p.id); console.error(err); });
  }
  dropBg(p) {
    const img = this.bgs.get(p.id);
    if (img) { if (img.close) img.close(); this.bgs.delete(p.id); }
  }
  /** Decode a photo for drawing, then draw it where it shows. */
  loadPic(id) {
    if (this.pics.has(id) || this.picWant.has(id)) return;
    this.picWant.add(id);
    store.bitmap(id).then((img) => {
      this.picWant.delete(id);
      if (!img) return;
      if (this.dead) { if (img.close) img.close(); return; }
      this.pics.set(id, img);
      this.prunePics(id);
      this.pages.forEach((p, pi) => { for (const s of p.strokes) if (s.img === id) this.repaint(this.box(s, pi)); });
      if (this.sel && this.sel.items.some((t) => t.s.img === id)) this.renderSel();
    }).catch((err) => { this.picWant.delete(id); console.error(err); });
  }
  /** Let go of decoded photos far from the screen once they take up too much memory. */
  prunePics(keep) {
    const size = (img) => (img.width || 0) * (img.height || 0);
    let total = 0;
    for (const img of this.pics.values()) total += size(img);
    if (total <= PIC_BUDGET) return;
    let y0 = Infinity, y1 = -Infinity; // the part of the note that has tiles: on screen or near it
    for (const t of this.tiles.values()) { y0 = Math.min(y0, t.y / this.k); y1 = Math.max(y1, (t.y + t.h) / this.k); }
    const near = photosIn(this.pages, this.offs, y0, y1);
    for (const [id, img] of this.pics) {
      if (total <= PIC_BUDGET) break;
      if (id === keep || near.has(id) || (this.sel && this.sel.items.some((t) => t.s.img === id))) continue;
      if (img.close) img.close();
      this.pics.delete(id);
      total -= size(img);
    }
  }
  /** Small copies of the photos at the top of the note, for its picture in the folder view. */
  loadThumbPics() {
    const want = photosIn(this.pages, this.offs, 0, PAGE_H);
    for (const [id, img] of this.thumbPics) if (!want.has(id)) { if (img.close) img.close(); this.thumbPics.delete(id); }
    const load = [...want].filter((id) => !this.thumbPics.has(id) && !this.thumbPicWant.has(id));
    if (!load.length) return;
    this.thumbWait++;
    Promise.all(load.map((id) => {
      this.thumbPicWant.add(id);
      return store.bitmap(id, 720).then((img) => {
        this.thumbPicWant.delete(id);
        if (!img) return;
        if (this.dead || this.thumbPics.has(id)) { if (img.close) img.close(); } else this.thumbPics.set(id, img);
      });
    })).catch((err) => console.error(err)).then(() => { this.thumbWait--; });
  }
  /** Small images of the imported pages at the top of the note, for its picture in the folder view. */
  loadThumbBgs() {
    const want = new Set(this.pages.filter((p, i) => p.bg && this.offs[i] < PAGE_H));
    for (const [id, img] of this.thumbBgs) { // let go of those no longer at the top
      if ([...want].some((p) => p.id === id)) continue;
      if (img.close) img.close();
      this.thumbBgs.delete(id);
    }
    const load = [...want].filter((p) => !this.thumbBgs.has(p.id));
    if (!load.length) return;
    this.thumbWait++;
    Promise.all(load.map((p) => store.bitmap(p.bg, 720).then((img) => {
      if (!img) return;
      if (this.dead || this.thumbBgs.has(p.id)) { if (img.close) img.close(); } else this.thumbBgs.set(p.id, img);
    }))).catch((err) => console.error(err)).then(() => { this.thumbWait--; });
  }

  /** Note units of a stroke stored on page pi, as [x0, y0, x1, y1]. */
  box(s, pi) { const b = bbox(s), o = this.offs[pi]; return [b[0], b[1] + o, b[2], b[3] + o]; }
  pt(e, r) { return [(e.clientX - r.left) / this.k, (e.clientY - r.top) / this.k]; }

  // ---- pen input ----
  onDown = (e) => {
    if (e.button > 0) return;
    if (document.activeElement === this.title) this.title.blur(); // touching the page ends editing the title
    this.settle();
    if (this.active) {
      // One thing at a time, but the Pencil coming down again means the last stroke's end never arrived:
      // keep what was drawn and start the new stroke, instead of ignoring the Pencil (and undo) from now on.
      if (e.pointerType !== 'pen' || e.pointerId === this.active.id) return;
      this.onUp({ pointerId: this.active.id, type: 'pointercancel' });
    }
    const onSel = !!(this.sel && this.sel.el.contains(e.target));
    if (e.pointerType === 'touch' && !onSel) return; // fingers scroll
    const r = this.pagesEl.getBoundingClientRect(), [x, y] = this.pt(e, r), dot = this.dots.near(x, y, e.pointerType);
    if (!onSel && dot < 0 && (x < 0 || x > PAGE_W || y < 0 || y > this.offs[this.offs.length - 1])) return;
    e.preventDefault();
    const cur = this.toolbar.current(), a = { id: e.pointerId, type: e.pointerType, ops: [], in: e.pointerType === 'pen' ? new Samples(e) : null };
    // Something pasted is selected while a pen is picked: a tap away from it only puts it down, it doesn't write.
    if (this.sel && !onSel && dot < 0 && cur.tool !== 'lasso') { this.clearSel(); return; }
    this.active = a;
    try { this.scroller.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
    if (dot >= 0) { a.dot = this.dots.grab(dot, x, y); return; }
    if (onSel && e.target.classList.contains('sel-grip')) {
      const B = this.sel.box;
      a.resize = { at: [x, y], f: 1, ax: B[0], ay: B[1], w: B[2] - B[0], h: B[3] - B[1] };
      this.sel.el.classList.add('moving');
      this.sel.bar.classList.add('hide');
      return;
    }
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
      // Smoothing irons out the hand's wobble, which is the same size on screen at any zoom.
      a.b = new StrokeBuilder(cur.tool, cur.color, cur.size, e.pointerType, cur.smooth / this.zoom);
      a.paper = paperOf(this.note, this.pages[pageAt(this.offs, y)]);
      this.live.begin(a.paper, TOOLS[cur.tool].under);
      a.b.add(x, y, e.pointerType === 'pen' ? e.pressure : 0.5);
      this.live.draw(a.b, a.paper);
      if (cur.shapes) this.holdAt(a, x, y);
    }
  };
  onMove = (e) => {
    const a = this.active;
    if (!a || e.pointerId !== a.id) return;
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    let evs = list && list.length ? list : [e];
    if (a.in) evs = a.in.take(evs); // without repeats and impossible leaps
    if (!evs.length) return;
    const r = this.pagesEl.getBoundingClientRect(); // the page may still be gliding from a fling
    const end = evs[evs.length - 1];
    if (a.b) {
      if (a.shape) { this.bendShape(a, this.pt(end, r)); return; }
      for (const ev of evs) { const [x, y] = this.pt(ev, r); a.b.add(x, y, a.type === 'pen' ? ev.pressure : 0.5); }
      // Draw slightly ahead of the pen where the browser can predict it (feels lower-latency).
      const pred = e.getPredictedEvents ? e.getPredictedEvents() : null, q = pred && pred.length ? pred[pred.length - 1] : null;
      const near = q && (!a.in || Math.hypot(q.clientX - end.clientX, q.clientY - end.clientY) < a.in.leap);
      this.live.draw(a.b, a.paper, near ? [...this.pt(q, r), a.b.lastW] : null);
      if (a.hold) {
        const p = (a.last = this.pt(end, r));
        if (Math.hypot(p[0] - a.hold[0], p[1] - a.hold[1]) * this.k > HOLD_PX) this.holdAt(a, p[0], p[1]);
      }
    } else if (a.eraser) {
      for (const ev of evs) this.eraseTo(...this.pt(ev, r));
      this.moveRing(end);
    } else if (a.lasso) {
      for (const ev of evs) {
        const [x, y] = this.pt(ev, r), n = a.lasso.length;
        if (Math.hypot(x - a.lasso[n - 2], y - a.lasso[n - 1]) * this.k >= 2) a.lasso.push(x, y);
      }
      this.live.lasso(a.lasso);
    } else this.dragTo(a, this.pt(end, r));
  };
  /** A drag of a shape's dot, of the selection or of its corner has got to (x, y), note units. */
  dragTo(a, [x, y]) {
    if (a.dot) { this.dots.move(a.dot, x, y); return; }
    if (!this.sel) return;
    if (a.resize) {
      // grow or shrink evenly about the top left corner, following the pen along the box's diagonal
      const R = a.resize, big = Math.max(R.w, R.h);
      const f = ((R.w + x - R.at[0]) * R.w + (R.h + y - R.at[1]) * R.h) / (R.w * R.w + R.h * R.h);
      const lo = 24 / (this.k * big), hi = Math.max(lo, (2 * PAGE_W) / big); // at least 24 px on screen, at most 2 pages wide
      R.f = clamp(f, lo, hi);
      this.sel.el.style.transform = `scale(${R.f})`;
    } else if (a.move) {
      this.sel.dx = x - a.move[0];
      this.sel.dy = y - a.move[1];
      this.sel.el.style.transform = `translate3d(${this.sel.dx * this.k}px, ${this.sel.dy * this.k}px, 0)`;
    }
  }
  onUp = (e) => {
    const a = this.active;
    if (!a || e.pointerId !== a.id) return;
    this.active = null;
    clearTimeout(this.holdTimer);
    try { this.scroller.releasePointerCapture(e.pointerId); } catch (_) { /* already released */ }
    const r = this.pagesEl.getBoundingClientRect(), rest = a.in ? a.in.finish(e) : e.type === 'pointerup' ? [e] : []; // positions still to come
    if (a.shape) {
      const t = this.commitStroke(this.shapeStroke(a));
      if (t) this.dots.show(t.page, t.s, true);
    }
    else if (a.b) {
      if (e.type === 'pointerup') for (const ev of rest) { const [x, y] = this.pt(ev, r); a.b.add(x, y, ev === e ? 0 : ev.pressure); }
      else if (a.b.raw.length < 5 * 3) { this.live.clear(); return; } // cut off by the system at once: not a dot you meant
      this.commitStroke(a.b.finish());
    } else if (a.eraser) {
      this.ring.classList.remove('on');
      this.record(a.ops);
    } else if (a.lasso) {
      this.live.clear();
      this.finishLasso(a.lasso);
    } else {
      if (a.in && rest.length) this.dragTo(a, this.pt(rest[rest.length - 1], r));
      if (a.dot) this.dots.drop(a.dot);
      else if (a.resize) this.dropResize(a.resize);
      else if (a.move) this.dropSel();
    }
  };

  // ---- shapes: hold the pen still at the end of a stroke ----
  holdAt(a, x, y) {
    a.hold = [x, y];
    clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => this.makeShape(a), HOLD_MS);
  }
  makeShape(a) {
    if (this.active !== a || a.shape) return;
    const s = recognize(a.b.raw, 1 / this.k);
    if (!s) return;
    const L = a.b.line(), r = []; // drawn as wide as the stroke was, all the way along
    for (let i = 2; i < L.length; i += 3) r.push(L[i]);
    r.sort((p, q) => p - q);
    a.r = r[r.length >> 1] || a.b.size / 2;
    a.shape = s;
    a.from = { at: a.last || a.hold, b: s.b, head: s.head }; // a line's end then follows the pen from here
    this.showShape(a);
  }
  /** Moving the pen after a line or a straight arrow has formed moves its end (still set to 15-degree steps). */
  bendShape(a, [x, y]) {
    const s = a.shape, f = a.from;
    if (s.kind !== 'line' && !(s.kind === 'arrow' && !s.curved)) return;
    const end = [f.b[0] + x - f.at[0], f.b[1] + y - f.at[1]];
    if (Math.hypot(end[0] - s.a[0], end[1] - s.a[1]) * this.k < 8) return; // a line, not a dot
    a.shape = s.kind === 'line' ? lineShape(s.a, end) : arrowShape(s.a, end, f.head);
    this.showShape(a);
  }
  showShape(a) {
    const s = a.shape;
    this.live.stroke(this.shapeStroke(a), a.paper);
    this.flash(label(s), 1000, true);
  }
  /** The shape as a stroke of the pen that drew it. */
  shapeStroke(a) { const b = a.b; return strokeAlong(a.shape.pts, a.r, { tool: b.tool, color: b.color, size: b.size, a: TOOLS[b.tool].grain ? b.alpha : 0 }); }

  /** A finished stroke (note units) goes on the page where it starts. Returns { page, s }. */
  commitStroke(s) {
    this.live.clear();
    if (!s.pts.length) return null;
    const pi = pageAt(this.offs, s.pts[1]), page = this.pages[pi], o = this.offs[pi];
    for (let j = 1; j < s.pts.length; j += 3) s.pts[j] -= o;
    page.strokes.push(s);
    this.record([{ page, i: page.strokes.length - 1, del: [], ins: [s] }]);
    const box = this.box(s, pi);
    if (TOOLS[s.tool].under) this.repaint(box); // the highlighter is repainted beneath the ink
    else {
      const paper = paperOf(this.note, page), k = this.k, kd = k * DPR; // drawn straight onto the tiles it crosses
      for (const t of this.tiles.values()) {
        if (box[2] * k <= t.x || box[0] * k >= t.x + t.w || box[3] * k <= t.y || box[1] * k >= t.y + t.h) continue;
        t.ctx.setTransform(kd, 0, 0, kd, -t.x * DPR, (o * k - t.y) * DPR);
        drawStroke(t.ctx, s, paper, kd);
        t.ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
    }
    this.grow(box[3]);
    return { page, s };
  }
  /** Put stroke s (note units) in place of the stroke `old` of page, as one undoable change. Returns { page, s }: it goes on the page where it starts. */
  swap(page, old, s) {
    const pi = pageAt(this.offs, s.pts[1]), to = this.pages[pi], i = page.strokes.indexOf(old), was = this.box(old, this.pages.indexOf(page));
    for (let j = 1; j < s.pts.length; j += 3) s.pts[j] -= this.offs[pi];
    page.strokes.splice(i, 1, ...(to === page ? [s] : []));
    if (to === page) this.record([{ page, i, del: [old], ins: [s] }]);
    else { to.strokes.push(s); this.record([{ page, i, del: [old], ins: [] }, { page: to, i: to.strokes.length - 1, del: [], ins: [s] }]); }
    const box = this.box(s, pi);
    this.repaint(union(was, box));
    this.grow(box[3]);
    return { page: to, s };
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
  flash(msg, ms = 700, top = false) {
    this.hud.textContent = msg;
    this.hud.classList.toggle('top', top); // out of the way of the pen
    this.hud.classList.add('show');
    clearTimeout(this.hudTimer);
    this.hudTimer = setTimeout(() => this.hud.classList.remove('show'), ms);
  }

  onKey = (e) => {
    if (e.target === this.title) return;
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
    else if (mod && key === 'y') { e.preventDefault(); this.redo(); }
    else if (mod && key === 'c' && this.sel) { e.preventDefault(); this.selCopy(); }
    else if (mod && key === 'x' && this.sel) { e.preventDefault(); this.selCut(); }
    else if (mod && key === 'v' && hasClip() && !this.active) { e.preventDefault(); this.paste(); }
    else if (this.sel && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); this.selDelete(); }
    else if (this.sel && e.key === 'Escape') this.clearSel();
  };

  // ---- lasso selection ----
  finishLasso(poly) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < poly.length; i += 2) { x0 = Math.min(x0, poly[i]); x1 = Math.max(x1, poly[i]); y0 = Math.min(y0, poly[i + 1]); y1 = Math.max(y1, poly[i + 1]); }
    if (poly.length < 8 || ((x1 - x0) * this.k < 6 && (y1 - y0) * this.k < 6)) { // a tap, not a loop: picks up a photo or a shape
      const t = this.itemAt(poly[0], poly[1]);
      if (t) this.select([t]);
      return;
    }
    const items = [];
    this.pages.forEach((page, pi) => {
      const o = this.offs[pi];
      if (!page.strokes.length) return;
      const local = poly.map((v, j) => (j % 2 ? v - o : v)), lb = [x0, y0 - o, x1, y1 - o];
      for (const s of page.strokes) if (lassoed(s, local, lb)) items.push({ page, s });
    });
    if (items.length) this.select(items);
  }
  /** The photo or neat shape (by its line) on top at (x, y), note units, as { page, s }. */
  itemAt(x, y) {
    for (let pi = this.pages.length - 1; pi >= 0; pi--) {
      const page = this.pages[pi], Y = y - this.offs[pi];
      for (let j = page.strokes.length - 1; j >= 0; j--) {
        const s = page.strokes[j], p = s.pts;
        if (isPhoto(s) ? x >= p[0] && x <= p[3] && Y >= p[1] && Y <= p[4] : hits(s, x, Y, TAP / this.k) && shapeOf(p)) return { page, s };
      }
    }
    return null;
  }
  select(items) {
    const grip = h('div', { class: 'sel-grip', role: 'button', 'aria-label': 'Resize' });
    const el = h('div', { class: 'sel' }, h('canvas'), grip), bar = this.selBar(items);
    this.sel = { items, set: new Set(items.map((t) => t.s)), box: null, el, bar, dx: 0, dy: 0 };
    this.pagesEl.append(el, bar);
    this.renderSel();
    this.repaint(this.sel.box); // the selected strokes now show only on the selection layer
  }
  /** Draw the selected strokes on the selection layer and place its action bar. */
  renderSel() {
    const S = this.sel, k = this.k, c = S.el.firstChild, one = S.items.length === 1 && S.items[0];
    if (!one || !this.dots.show(one.page, one.s, false)) this.dots.clear();
    const pad = (S.pad = this.dots.on ? 24 : 8); // a shape's dots need room next to the corner that resizes it
    S.box = null;
    for (const t of S.items) S.box = union(S.box, this.box(t.s, this.pages.indexOf(t.page)));
    const [x0, y0, x1, y1] = S.box, left = x0 * k - pad, top = y0 * k - pad, w = (x1 - x0) * k + 2 * pad, hh = (y1 - y0) * k + 2 * pad;
    Object.assign(S.el.style, { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', transform: '', transformOrigin: `${pad}px ${pad}px` });
    const q = Math.min(DPR, Math.sqrt(12e6 / (w * hh)), 8000 / hh, 8000 / w); // stay inside Safari's canvas limits
    c.width = Math.ceil(w * q);
    c.height = Math.ceil(hh * q);
    const ctx = c.getContext('2d'), kd = k * q;
    for (const t of S.items) {
      const o = this.offs[this.pages.indexOf(t.page)];
      ctx.setTransform(kd, 0, 0, kd, -left * q, (o * k - top) * q);
      drawItem(ctx, t.s, paperOf(this.note, t.page), kd, this.pics);
      if (isPhoto(t.s) && !this.pics.has(t.s.img)) this.loadPic(t.s.img);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.placeBar();
  }
  placeBar() {
    const S = this.sel, k = this.k, bar = S.bar, bw = bar.offsetWidth, bh = bar.offsetHeight;
    const visTop = this.bar.getBoundingClientRect().bottom - this.pagesEl.getBoundingClientRect().top + 8;
    let top = S.box[1] * k - S.pad - 12 - bh;
    if (top < visTop) top = S.box[3] * k + S.pad + 12;
    const vx = this.scroller.scrollLeft - this.pagesEl.offsetLeft; // the part of the pages on screen, when zoomed in
    const left = clamp(((S.box[0] + S.box[2]) / 2) * k - bw / 2, Math.max(4, vx + 4), Math.min(this.cssW, vx + this.scroller.clientWidth) - bw - 4);
    bar.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }
  selBar(items) {
    const ink = items.some((t) => !isPhoto(t.s)); // colour and thickness are for writing, not photos
    const bar = h('div', { class: 'sel-bar', role: 'toolbar', 'aria-label': 'Selection' },
      ink && h('button', { 'aria-label': 'Colour', onclick: (e) => this.selColor(e.currentTarget) }, h('span', { class: 'sel-sw' }), h('span', { class: 'lbl' }, 'Colour')),
      ink && h('button', { 'aria-label': 'Thickness', onclick: (e) => this.selSize(e.currentTarget) }, iconEl('weight', 20), h('span', { class: 'lbl' }, 'Thickness')),
      h('button', { 'aria-label': 'Copy', onclick: () => this.selCopy() }, iconEl('copy', 20), h('span', { class: 'lbl' }, 'Copy')),
      h('button', { 'aria-label': 'Cut', onclick: () => this.selCut() }, iconEl('cut', 20), h('span', { class: 'lbl' }, 'Cut')),
      h('button', { 'aria-label': 'Delete', class: 'danger', onclick: () => this.selDelete() }, iconEl('trash', 20), h('span', { class: 'lbl' }, 'Delete')));
    bar.addEventListener('pointerdown', (e) => e.stopPropagation()); // a tap here is not a new lasso
    return bar;
  }
  clearSel() {
    this.dots.clear();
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
  /** Copy the selection, for pasting here or in another note. */
  async selCopy(said = 'Copied') {
    const S = this.sel;
    if (!S || !S.items.length) return;
    const [x0, y0, x1, y1] = S.box, n = ++this.copies;
    const items = S.items.map((t) => copyStroke(t.s, { dy: this.offs[this.pages.indexOf(t.page)] }));
    const made = []; // a copied photo keeps its own copy of the image, so pasting works even after this one is gone
    this.busy++;
    try {
      for (const s of items) {
        if (!isPhoto(s)) continue;
        const blob = await store.image(s.img), id = uid();
        if (!blob) continue;
        await store.saveImages([{ id, noteId: 'clipboard', blob }]);
        made.push(id);
        s.img = id;
      }
    } catch (err) { console.error(err); } finally { this.busy--; }
    if (n !== this.copies) { if (made.length) store.deleteImages(made).catch(() => {}); return; } // copied again meanwhile
    const old = getClip(), oldIds = old ? old.items.filter(isPhoto).map((c) => c.img) : [];
    setClip(toClip(items, x0, y0, x1 - x0, y1 - y0));
    if (oldIds.length) store.deleteImages(oldIds).catch(() => {});
    if (!this.dead) this.flash(said, 900, true);
  }
  selCut() {
    if (!this.sel || !this.sel.items.length) return;
    this.selCopy('Cut');
    this.selDelete();
  }
  openInsert(btn) {
    menu(btn, [
      { icon: 'photo', label: 'Photo or screenshot', onClick: () => this.picker.click() },
      { icon: 'paste', label: hasClip() ? 'Paste' : 'Paste (copy something with the lasso first)', disabled: !hasClip(), onClick: () => this.paste() },
    ]);
  }
  /** The middle of the part of the pages on screen (below the top bar), and its size, in note units. */
  onScreen() {
    const k = this.k, sr = this.scroller.getBoundingClientRect(), pr = this.pagesEl.getBoundingClientRect();
    const top = Math.max(sr.top, this.bar.getBoundingClientRect().bottom), left = Math.max(sr.left, pr.left), right = Math.min(sr.right, pr.right);
    return { cx: ((left + right) / 2 - pr.left) / k, cy: ((top + sr.bottom) / 2 - pr.top) / k, w: (right - left) / k, h: (sr.bottom - top) / k };
  }
  /** Put items (strokes and photos, note units) on the pages where they start, as one undoable change, selected. */
  place(list) {
    const ops = [], items = [];
    for (const s of list) {
      const pi = pageAt(this.offs, s.pts[1]), page = this.pages[pi], o = this.offs[pi];
      for (let i = 1; i < s.pts.length; i += 3) s.pts[i] -= o;
      page.strokes.push(s);
      ops.push({ page, i: page.strokes.length - 1, del: [], ins: [s] });
      items.push({ page, s });
    }
    if (!items.length) return;
    this.record(ops);
    this.select(items);
  }
  /** Put what was copied in the middle of the screen, selected, so it can be dragged into place. */
  async paste() {
    const C = getClip();
    if (!C || this.active || this.pasting) return;
    this.pasting = true;
    this.busy++;
    const imgs = new Map(); // a pasted photo gets its own copy of the image, in this note
    try {
      for (const c of C.items) {
        if (!isPhoto(c) || imgs.has(c.img)) continue;
        const blob = await store.image(c.img), id = uid();
        if (!blob) continue; // gone (storage was cleared): pasted without it
        await store.saveImages([{ id, noteId: this.note.id, blob }]);
        imgs.set(c.img, id);
      }
    } catch (err) { console.error(err); } finally { this.pasting = false; this.busy--; }
    if (this.dead || this.active) return;
    this.clearSel();
    const V = this.onScreen(), X = clamp(V.cx - C.w / 2, 0, PAGE_W - C.w), Y = Math.max(0, V.cy - C.h / 2);
    this.grow(Y + C.h);
    const list = [];
    for (const c of C.items) {
      if (isPhoto(c) && !imgs.has(c.img)) continue;
      const pts = Float32Array.from(c.pts);
      for (let i = 0; i < pts.length; i += 3) { pts[i] += X; pts[i + 1] += Y; }
      const s = isPhoto(c) ? { v: 2, tool: 'photo', img: imgs.get(c.img), pts } : { v: 2, tool: c.tool, color: c.color, size: c.size, pts };
      if (c.a) s.a = c.a;
      list.push(s);
    }
    this.place(list);
  }
  /** A photo or screenshot from the photo library, the camera or Files: in the middle of the screen, selected. */
  async insertPhoto(file) {
    this.busy++;
    this.flash('Adding picture…', 8000, true);
    try {
      const { blob, w, h } = await shrinkImage(file), id = uid();
      await store.saveImages([{ id, noteId: this.note.id, blob }]);
      if (this.dead) return;
      // As big as it is (a pixel to a unit) but at most most of the screen, and not past the page's edges.
      const V = this.onScreen(), f = Math.min(1, (0.8 * Math.min(PAGE_W, V.w)) / w, (0.7 * V.h) / h);
      const W = w * f, H = h * f, X = clamp(V.cx - W / 2, 0, PAGE_W - W), Y = Math.max(0, V.cy - H / 2);
      this.grow(Y + H);
      this.clearSel();
      this.hud.classList.remove('show');
      this.place([photoItem(id, X, Y, W, H)]);
    } catch (err) {
      console.error(err);
      if (!this.dead) { this.hud.classList.remove('show'); toast('That picture could not be opened.'); }
    } finally { this.busy--; }
  }
  /** Images of this note that nothing uses any more (photos deleted, pages removed), and copied photos that can no
   *  longer be pasted, are deleted on the way out. */
  tidyImages() {
    if (this.busy) return; // still storing one: next time
    const used = new Set();
    for (const p of this.pages) { if (p.bg) used.add(p.bg); for (const s of p.strokes) if (isPhoto(s)) used.add(s.img); }
    const C = getClip();
    if (C) for (const c of C.items) if (isPhoto(c)) used.add(c.img); // copied photos, kept for pasting
    Promise.all([store.imageIds(this.note.id), store.imageIds('clipboard')]).then(([mine, copied]) => {
      const gone = [...mine, ...copied].filter((id) => !used.has(id));
      if (gone.length) return store.deleteImages(gone);
    }).catch(this.fail);
  }
  /** Make the selection the size it was dragged to (one undoable change). */
  dropResize(R) {
    const S = this.sel;
    if (!S) return;
    S.el.classList.remove('moving');
    S.bar.classList.remove('hide');
    if (Math.abs(R.f - 1) < 0.004) { S.el.style.transform = ''; this.placeBar(); return; }
    const ops = [];
    S.items = S.items.map((t) => {
      const pi = this.pages.indexOf(t.page), o = this.offs[pi], i = t.page.strokes.indexOf(t.s);
      t.page.strokes.splice(i, 1);
      ops.push({ page: t.page, i, del: [t.s], ins: [] });
      const s = scaleItem(t.s, R.ax, R.ay - o, R.f);
      const pj = pageAt(this.offs, s.pts[1] + o), page = this.pages[pj]; // it now belongs where it starts
      if (pj !== pi) for (let j = 1; j < s.pts.length; j += 3) s.pts[j] += o - this.offs[pj];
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
      if (isPhoto(S.items[j].s)) return S.items[j]; // colour and thickness are for writing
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
    const S = this.sel, ink = S.items.map((t) => t.s).filter((q) => !isPhoto(q)), all = new Set(ink.map((q) => q.color));
    const panel = colorPanel({
      title: 'Colour', kind: ink.every((q) => q.tool === 'highlighter') ? 'hi' : 'ink', paper: this.note.paper, value: all.size === 1 ? ink[0].color : null,
      onPick: (c) => { this.selPop.close(); if (this.sel === S) this.restyle((s) => copyStroke(s, { color: c })); },
    });
    this.selPop = popover(btn, panel.el, { side: 'bottom', onClose: panel.finish });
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

  // ---- zoom ----
  // While two fingers pinch, the pages are only scaled and moved with a transform, so they follow the fingers
  // smoothly (the note point first under the fingers stays under them); when the pinch ends they are laid out and
  // drawn afresh at the new size, and eased from where the fingers left them into place.
  onZoom = (phase, s, cx, cy) => {
    if (phase === 'start') { this.zoomStart(cx, cy); return; }
    if (!this.pinch) return;
    if (phase === 'move') this.zoomMove(s, cx, cy);
    else if (phase === 'end') this.zoomEnd();
    else this.zoomCancel();
  };
  zoomStart(cx, cy) {
    if (this.active || !this.k) return;
    this.settle();
    const r = this.pagesEl.getBoundingClientRect();
    this.pinch = { z0: this.zoom, z: this.zoom, sc: 1, k0: this.k, L: r.left, T: r.top, P: [(cx - r.left) / this.k, (cy - r.top) / this.k], cx, cy };
    cancelAnimationFrame(this.tileRaf);
    this.tileRaf = 0;
    this.pagesEl.style.willChange = 'transform';
  }
  zoomMove(s, cx, cy) {
    const Z = this.pinch;
    Z.z = clamp(Z.z0 * s, MIN_ZOOM, MAX_ZOOM);
    Z.sc = Z.z / Z.z0;
    Z.cx = cx;
    Z.cy = cy;
    const tx = cx - Z.L - Z.sc * Z.P[0] * Z.k0, ty = cy - Z.T - Z.sc * Z.P[1] * Z.k0;
    this.pagesEl.style.transform = `translate(${tx}px, ${ty}px) scale(${Z.sc})`;
    this.flash(Math.round(Z.z * 100) + '%', 900);
  }
  zoomEnd() {
    const Z = this.pinch, s = this.scroller, el = this.pagesEl;
    this.pinch = null;
    const z = Math.abs(Z.z - 1) < SNAP ? 1 : Z.z;
    const q0 = Z.sc * Z.k0, fx = Z.cx - Z.P[0] * q0, fy = Z.cy - Z.P[1] * q0; // the pages on screen now: px per unit, left, top
    el.style.transform = el.style.willChange = '';
    this.zoom = z;
    this.layout(false);
    const sr = s.getBoundingClientRect();
    s.scrollLeft = sr.left + el.offsetLeft + Z.P[0] * this.k - Z.cx;
    s.scrollTop = sr.top + el.offsetTop + Z.P[1] * this.k - Z.cy;
    this.updateTiles();
    if (this.sel) this.placeBar();
    this.flash(Math.round(z * 100) + '%');
    const r = el.getBoundingClientRect(), dx = fx - r.left, dy = fy - r.top, q = q0 / this.k;
    if (Math.abs(dx) + Math.abs(dy) > 1 || Math.abs(q - 1) > 0.003) {
      this.snap = el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${q})` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
  }
  zoomCancel() {
    this.pinch = null;
    this.pagesEl.style.transform = this.pagesEl.style.willChange = '';
    this.layout(); // in case the screen turned meanwhile
    this.updateTiles();
  }
  /** Put the pages straight into place if they are still easing there (the Pencil needs to know where they are). */
  settle() { if (this.snap) { this.snap.cancel(); this.snap = null; } }

  // ---- page overview ----
  openPages() {
    if (this.active || this.pinch) return;
    this.clearSel();
    pageOverview(this);
  }
  /** Index of the page you are on: the one a third of the way down the screen. */
  currentPage() {
    if (!this.k) return 0;
    return pageAt(this.offs, (this.scroller.scrollTop - this.pagesEl.offsetTop + this.scroller.clientHeight / 3) / this.k);
  }
  /** Show page i from its top, where the first page shows when you open a note. */
  jumpTo(i) {
    this.fingers.stopGlide();
    this.settle();
    this.scroller.scrollTop = Math.round(this.offs[i] * this.k);
    this.updateTiles();
  }
  insertPage(at) {
    const p = blankPage(this.note.id), next = this.pages.slice();
    next.splice(at, 0, p);
    this.toSave.add(p);
    this.setPages(next);
  }
  /** A copy of page i, after it. The copy of an imported page shares its image. */
  duplicatePage(i) {
    const src = this.pages[i], p = blankPage(this.note.id), next = this.pages.slice();
    p.strokes = src.strokes.map((s) => copyStroke(s));
    if (src.bg) p.bg = src.bg;
    if (src.h) p.h = src.h;
    next.splice(i + 1, 0, p);
    this.toSave.add(p);
    this.setPages(next);
  }
  movePage(i, j) {
    const next = this.pages.slice(), [p] = next.splice(i, 1);
    next.splice(j, 0, p);
    this.setPages(next);
  }
  /** Delete page i, its record and (unless another page uses it) its image. Not undoable: the overview asks first. */
  deletePage(i) {
    const p = this.pages[i], next = this.pages.filter((q) => q !== p);
    if (!p || !next.length) return;
    this.setPages(next, [p]);
    store.deletePages([p.id]).catch(this.fail);
    if (p.bg && !next.some((q) => q.bg === p.bg)) store.deleteImages([p.bg]).catch(this.fail);
  }
  /** Lay out a new list of pages, keeping the page you are on where it is on screen. removed: pages taken out. */
  setPages(next, removed = []) {
    this.clearSel();
    const s = this.scroller, cur = this.pages[this.currentPage()], dy = s.scrollTop - this.offs[this.pages.indexOf(cur)] * this.k;
    for (const v of this.views) { this.io.unobserve(v.el); v.el.remove(); }
    for (const p of removed) { this.dropBg(p); this.toSave.delete(p); }
    if (removed.length) { // a change on a page that is gone can't be undone or redone
      const gone = new Set(removed), keep = (act) => act.ops.every((op) => !gone.has(op.page));
      this.undoStack = this.undoStack.filter(keep);
      this.redoStack = this.redoStack.filter(keep);
      this.updateUndo();
    }
    this.views = [];
    this.pages = next;
    this.note.pageIds = next.map((p) => p.id);
    this.offs = offsets(next);
    for (const p of next) this.addView(p);
    this.sizeViews(0);
    this.dropTiles();
    this.live.reset();
    const j = next.indexOf(cur);
    if (j >= 0) s.scrollTop = this.offs[j] * this.k + dy;
    this.updateTiles();
    this.loadThumbBgs(); // the folder view shows the top of the note, which may now be another page
    this.loadThumbPics();
    this.saveSoon();
    this.saveNote();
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
    const pages = [...this.toSave], now = Date.now();
    this.toSave.clear();
    for (const p of pages) p.updated = now; // "Today" in the folder view finds pages by this
    this.loadThumbPics(); // photos may have come or gone at the top of the note
    this.note.updated = now;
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
    const pics = { get: (id) => this.thumbPics.get(id) || this.pics.get(id) };
    renderRegion(c.getContext('2d'), this.note, this.pages, 0, 0, PAGE_H, c.width, { offs: this.offs, bgs: this.thumbBgs, pics });
    return c.toDataURL('image/jpeg', 0.82);
  }
  flush() {
    if (this.k) {
      this.note.scrollY = (this.scroller.scrollTop - this.pagesEl.offsetTop) / this.k;
      this.note.scrollX = (this.scroller.scrollLeft - this.pagesEl.offsetLeft) / this.k;
      this.note.zoom = this.zoom;
    }
    delete this.note.scrollPage;
    this.save();
    store.saveNote(this.note).catch(this.fail);
    if (!this.thumbWait) store.saveThumb(this.note.id, this.thumbnail()).catch(this.fail);
  }
  onHide = (e) => { if (e.type === 'pagehide' || document.visibilityState === 'hidden') this.flush(); };

  /** Called before the next screen is built, so its reads see these writes. */
  leave() {
    if (this.active) this.onUp({ pointerId: this.active.id, type: 'pointercancel' });
    if (this.pinch) this.zoomCancel();
    this.flush();
    this.tidyImages();
  }
  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.rl);
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.tileRaf);
    clearTimeout(this.hudTimer);
    clearTimeout(this.holdTimer);
    this.settle();
    this.io.disconnect();
    this.ro.disconnect();
    window.removeEventListener('keydown', this.onKey);
    document.removeEventListener('visibilitychange', this.onHide);
    window.removeEventListener('pagehide', this.onHide);
    if (this.selPop) this.selPop.close();
    this.dropTiles();
    for (const v of this.views) this.dropBg(v.page);
    for (const img of this.thumbBgs.values()) if (img.close) img.close();
    for (const img of [...this.pics.values(), ...this.thumbPics.values()]) if (img.close) img.close();
    this.live.destroy();
    this.toolbar.destroy();
    this.fingers.destroy();
  }
}
