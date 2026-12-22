// dots.js: the dots that change a neat shape once it is made: drag one and that corner, end or axis goes along.
// They appear when a shape has just been made, until something else is done, and when a single shape is picked up with
// the lasso. Beside a new shape they stand a little off its corners, so that the next line can start exactly at one.
// The geometry is in shapes.js; the stroke being changed is drawn on the editor's live layer.
import { dragShape, label, outward, pathOf, shapeOf } from './shapes.js';
import { TOOLS, paperOf, strokeAlong } from './ink.js';

const OFF = 22;                // CSS px from a new shape's corner to its dot
const NEW = 12, PEN = 15, FINGER = 24; // CSS px around a dot where it can be picked up: beside a new shape, and with the lasso
const STILL = 3;               // CSS px: moved less than this, it was a tap

export class Dots {
  constructor(ed) {
    this.ed = ed;
    this.el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.el.setAttribute('class', 'dots');
    this.on = null;  // what they are on: { page, s: its stroke, g: its shape, beside }
    this.at = [];    // where they are, CSS px on the pages
    this.out = null; // which way each is from its corner
    this.live = false; // is the shape being changed, and so shown on the live layer?
    this.skip = null; // its stroke meanwhile, not to be drawn on the page (a Set)
  }
  /** Put dots on stroke s of page, if it is a neat shape. beside: a little off its corners. Returns whether it is. */
  show(page, s, beside) {
    const g = s.tool === 'photo' ? null : shapeOf(s.pts);
    this.on = g && { page, s, g, beside };
    if (!g) { this.el.remove(); return false; }
    this.ed.pagesEl.append(this.el);
    this.place();
    return true;
  }
  clear() {
    if (this.live) this.ground(); // put away in the middle of a drag (a photo came in): it stays as it was
    this.on = null;
    this.el.remove();
  }
  /** Where they go, at the current zoom. g: the shape, while it is being changed. */
  place(g = this.on && this.on.g) {
    if (!g) return;
    const { page, s, beside } = this.on, ed = this.ed, k = ed.k, o = ed.offs[ed.pages.indexOf(page)], out = (this.out = outward(g, this.live && this.out)), off = beside ? OFF + s.pts[2] * k : 0;
    const px = g.V.map(([x, y]) => [x * k, (y + o) * k]), [x0, y0] = px[0], n = (v) => v.toFixed(1);
    this.at = px.map(([x, y], i) => [x + out[i][0] * off, y + out[i][1] * off]);
    this.el.style.left = x0 + 'px';
    this.el.style.top = y0 + 'px';
    this.el.innerHTML = (beside ? px.map(([x, y], i) => `<line x1="${n(x - x0)}" y1="${n(y - y0)}" x2="${n(this.at[i][0] - x0)}" y2="${n(this.at[i][1] - y0)}"/>`) : [])
      .concat(this.at.map(([x, y]) => `<circle cx="${n(x - x0)}" cy="${n(y - y0)}" r="6.5"/>`)).join('');
  }
  /** Which dot a pen or finger at (x, y), note units, picks up; -1 for none. */
  near(x, y, type) {
    const T = this.on, k = this.ed.k;
    if (!T || (type === 'touch' && T.beside)) return -1; // the hand may well rest on one beside a new shape
    if (!T.page.strokes.includes(T.s)) { this.clear(); return -1; }
    const D = this.at.map((q) => Math.hypot(x * k - q[0], y * k - q[1])), i = D.indexOf(Math.min(...D)), q = this.at[i];
    const gap = Math.min(...this.at.filter((p) => p !== q).map((p) => Math.hypot(p[0] - q[0], p[1] - q[1]))); // on a small shape, leave room to move it
    return D[i] <= Math.min(T.beside ? NEW : type === 'touch' ? FINGER : PEN, Math.max(8, 0.4 * gap)) ? i : -1;
  }

  /** A drag of dot i starts at (x, y). The returned state is for move() and drop(). */
  grab(i, x, y) { return { i, x, y, p: this.on.g.V[i], g: null, moved: false }; }
  move(d, x, y) {
    const T = this.on, ed = this.ed, dx = x - d.x, dy = y - d.y;
    if (!T) return;
    if (!d.moved) {
      if (Math.hypot(dx, dy) * ed.k < STILL) return;
      d.moved = this.live = true;
      d.paper = paperOf(ed.note, T.page);
      ed.live.begin(d.paper, !!TOOLS[T.s.tool].under);
      if (ed.sel) { ed.sel.el.style.visibility = 'hidden'; ed.sel.bar.classList.add('hide'); } else { this.skip = new Set([T.s]); ed.repaint(ed.box(T.s, ed.pages.indexOf(T.page))); }
    }
    const g = dragShape(T.g, d.i, [d.p[0] + dx, d.p[1] + dy], 1 / ed.k) || d.g || T.g; // too small: as it was
    d.g = g;
    this.place(g);
    ed.live.stroke(this.stroke(g), d.paper);
    if (g.kind === 'line' || g.kind === 'arrow' || ((g.name === 'Square' || g.name === 'Circle') && g.name !== T.g.name)) ed.flash(label(g), 1000, true);
  }
  /** The shape as a stroke, in note units, like the one it was. */
  stroke(g) { const { page, s } = this.on; return strokeAlong(pathOf(g), s.pts[2], s, this.ed.offs[this.ed.pages.indexOf(page)]); }
  /** The live layer lets go of the shape: its stroke shows on the page again. */
  ground() {
    const { page, s } = this.on, ed = this.ed;
    this.live = false;
    this.skip = null;
    ed.live.clear();
    ed.repaint(ed.box(s, ed.pages.indexOf(page)));
  }
  drop(d) {
    if (!this.on) return;
    const { page, s, beside } = this.on, ed = this.ed;
    if (!d.moved) { if (beside) this.clear(); return; } // a tap on one puts them away
    this.ground();
    if (!page.strokes.includes(s)) { this.clear(); return; }
    const t = ed.swap(page, s, this.stroke(d.g));
    if (ed.sel) {
      ed.sel.items = [t];
      ed.sel.set = new Set([t.s]);
      ed.sel.el.style.visibility = '';
      ed.sel.bar.classList.remove('hide');
      ed.renderSel(); // (and the dots)
    } else this.show(t.page, t.s, beside);
  }
}
