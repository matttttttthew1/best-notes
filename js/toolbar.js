// toolbar.js: the floating tool palette. Drag it anywhere; push it against a wall and it docks there
// (vertical on the left/right walls, horizontal on the top/bottom walls).
import { h, iconEl, popover, loadJSON, saveJSON } from './ui.js';
import { TOOLS, TOOL_ORDER, PAPER, MM_PER_UNIT, inkColor, drawStroke, sampleStroke } from './ink.js';

const TOOLS_KEY = 'bn.tools.v1', POS_KEY = 'bn.toolbar.v1';
const MAX_PRESETS = 5, SNAP = 28;
const DPR = Math.min(2, window.devicePixelRatio || 1);

export const INK_COLORS = ['ink', '#1D5BD6', '#D83A34', '#1F9D55', '#7A3FD1', '#E8762B', '#0E9AA7', '#D9468F', '#8A5A3B', '#6B7280', '#0B2E6B', '#C99A06'];
export const HI_COLORS = ['#FFE14D', '#8EF0A3', '#8CD3FF', '#FF9BD2', '#FFB866', '#C8A8FF'];
const NAMES = {
  ink: 'Black (white on black paper)', '#1D5BD6': 'Blue', '#D83A34': 'Red', '#1F9D55': 'Green', '#7A3FD1': 'Purple', '#E8762B': 'Orange',
  '#0E9AA7': 'Teal', '#D9468F': 'Pink', '#8A5A3B': 'Brown', '#6B7280': 'Grey', '#0B2E6B': 'Navy', '#C99A06': 'Gold',
  '#FFE14D': 'Yellow', '#8EF0A3': 'Green', '#8CD3FF': 'Blue', '#FF9BD2': 'Pink', '#FFB866': 'Orange', '#C8A8FF': 'Purple',
};

function defaults() {
  return {
    current: 'pen',
    tools: {
      pen:         { sizes: [2, 3.2, 5],   size: 1, colors: ['ink', '#1D5BD6', '#D83A34'], color: 0 },
      fountain:    { sizes: [2.5, 4, 6.5], size: 1, colors: ['ink', '#0B2E6B', '#7A3FD1'], color: 0 },
      pencil:      { sizes: [2, 3, 5],     size: 1, colors: ['ink', '#6B7280', '#1D5BD6'], color: 0 },
      marker:      { sizes: [5, 8, 13],    size: 1, colors: ['ink', '#1D5BD6', '#D83A34'], color: 0 },
      highlighter: { sizes: [14, 20, 28],  size: 1, colors: ['#FFE14D', '#8EF0A3', '#FF9BD2'], color: 0 },
      eraser:      { sizes: [8, 18, 36],   size: 1 },
    },
  };
}
function loadTools() {
  const d = defaults(), saved = loadJSON(TOOLS_KEY, null);
  if (saved && saved.tools) {
    for (const t of TOOL_ORDER) {
      const s = saved.tools[t];
      if (s && Array.isArray(s.sizes) && s.sizes.length) d.tools[t] = Object.assign(d.tools[t], s);
    }
    if (TOOLS[saved.current]) d.current = saved.current;
  }
  for (const t of TOOL_ORDER) {
    const s = d.tools[t];
    s.size = Math.min(Math.max(0, s.size | 0), s.sizes.length - 1);
    if (s.colors) s.color = Math.min(Math.max(0, s.color | 0), s.colors.length - 1);
  }
  return d;
}

const fmtSize = (u) => { const mm = u * MM_PER_UNIT; return (mm < 10 ? mm.toFixed(1) : Math.round(mm)) + ' mm'; };
function dotPx(tool, size) {
  const t = TOOLS[tool], f = Math.max(0, Math.min(1, (size - t.min) / (t.max - t.min)));
  return Math.round(5 + Math.sqrt(f) * 17);
}
const clamp = (v, a, b) => Math.min(Math.max(v, a), Math.max(a, b));

// Utensils drawn upright, then turned 45 degrees so the tip points down-left. --tip is the ink colour.
const utensil = (inner) => `<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><g transform="rotate(45 12 12)" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round">${inner}</g></svg>`;
const TIP = 'style="fill:var(--tip)"';
const TOOL_ICONS = {
  pen: utensil(`<rect x="9.6" y="1.6" width="4.8" height="12.2" rx="1.6"/><path d="M13.4 3.4v5"/><path d="M9.6 13.8h4.8l-1.5 4.6h-1.8z" ${TIP}/><path d="M11.1 18.4h1.8L12 21.4z" ${TIP}/>`),
  fountain: utensil(`<rect x="9.4" y="1.6" width="5.2" height="9.4" rx="2"/><path d="M9.9 11h4.2v2.6H9.9z"/><path d="M9.5 13.6h5L12 21.9z" ${TIP}/><path d="M12 16.2v3" style="stroke:var(--slit)" stroke-width="0.9"/>`),
  pencil: utensil(`<path d="M9.5 4.6h5v9.4h-5z"/><path d="M9.5 4.6V3a1.3 1.3 0 0 1 1.3-1.3h2.4A1.3 1.3 0 0 1 14.5 3v1.6"/><path d="M11.2 4.6V14M12.8 4.6V14" stroke-width="0.8" opacity=".55"/><path d="M9.5 14h5l-1.6 4.2h-1.8z"/><path d="M11.1 18.2h1.8L12 21z" ${TIP}/>`),
  marker: utensil(`<rect x="8.5" y="1.6" width="7" height="11.4" rx="2"/><path d="M9.4 13h5.2v2.8H9.4z"/><path d="M10.2 15.8h3.6v3.4a1.8 1.8 0 0 1-3.6 0z" ${TIP}/>`),
  highlighter: utensil(`<rect x="8" y="1.6" width="8" height="10.6" rx="2.2"/><path d="M8.8 12.2h6.4l-.9 3.6H9.7z"/><path d="M9.7 15.8h4.6v3.3l-4.6 2.3z" ${TIP}/>`),
  eraser: utensil(`<rect x="7.6" y="3" width="8.8" height="17.6" rx="2.4"/><path d="M7.6 11h8.8"/><path d="M7.6 14.6h8.8v3.6a2.4 2.4 0 0 1-2.4 2.4H10a2.4 2.4 0 0 1-2.4-2.4z" ${TIP}/>`),
};

export class Toolbar {
  /** host: element the toolbar lives in. boundsEl: invisible element marking where it may go. */
  constructor(host, { boundsEl, paper, scale }) {
    this.host = host; this.boundsEl = boundsEl; this.paper = paper; this.scale = scale;
    this.cfg = loadTools();
    this.pos = loadJSON(POS_KEY, { dock: 'bottom', t: 0.5 });
    this.x = 0; this.y = 0; this.drag = null;
    this.toolsEl = h('div', { class: 'tb-group' });
    this.sizesEl = h('div', { class: 'tb-group' });
    this.colorsEl = h('div', { class: 'tb-group' });
    this.colorSep = h('div', { class: 'tb-sep' });
    this.el = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Writing tools' },
      h('div', { class: 'tb-grip', title: 'Drag to move' }, h('i')),
      this.toolsEl, h('div', { class: 'tb-sep' }), this.sizesEl, this.colorSep, this.colorsEl);
    this.ghost = h('div', { class: 'tb-ghost' });
    host.append(this.ghost, this.el);
    for (const t of TOOL_ORDER) {
      this.toolsEl.append(h('button', { class: 'tb-tool', dataset: { tool: t }, 'aria-label': TOOLS[t].name, title: TOOLS[t].name, html: TOOL_ICONS[t], onclick: () => this.select(t) }));
    }
    this.el.addEventListener('pointerdown', this.onDown);
    this.el.addEventListener('pointermove', this.onMove);
    this.el.addEventListener('pointerup', this.onUp);
    this.el.addEventListener('pointercancel', this.onUp);
    this.render();
  }

  current() {
    const t = this.cfg.current, s = this.cfg.tools[t];
    return { tool: t, size: s.sizes[s.size], color: s.colors ? s.colors[s.color] : null };
  }
  select(t) {
    if (t === this.cfg.current) return;
    this.cfg.current = t;
    this.commit();
  }
  commit() { saveJSON(TOOLS_KEY, this.cfg); this.render(); this.place(true); }

  render() {
    const paper = this.paper(), cur = this.cfg.current, st = this.cfg.tools[cur];
    for (const b of this.toolsEl.children) {
      const s = this.cfg.tools[b.dataset.tool];
      b.setAttribute('aria-pressed', String(b.dataset.tool === cur));
      b.style.setProperty('--tip', s.colors ? inkColor(s.colors[s.color], paper) : '#F2A0B4');
    }
    const color = st.colors ? inkColor(st.colors[st.color], paper) : null;
    this.el.style.setProperty('--dot', color || 'currentColor');
    this.sizesEl.replaceChildren(...st.sizes.map((size, i) =>
      h('button', { class: 'tb-size', 'aria-label': `Size ${fmtSize(size)}`, title: fmtSize(size), 'aria-pressed': String(i === st.size), onclick: (e) => this.tapSize(i, e.currentTarget) },
        h('span', { class: cur === 'eraser' ? 'dot ring' : 'dot', style: `--d:${dotPx(cur, size)}px` }))),
    st.sizes.length < MAX_PRESETS ? h('button', { class: 'tb-add', 'aria-label': 'Add a size preset', title: 'Add a size preset', onclick: (e) => this.addPreset(e.currentTarget) }, iconEl('plus', 16)) : '');
    this.colorSep.hidden = this.colorsEl.hidden = !st.colors;
    this.colorsEl.replaceChildren(...(st.colors || []).map((c, i) =>
      h('button', { class: 'tb-color', 'aria-label': NAMES[c] || 'Custom colour', title: NAMES[c] || c, 'aria-pressed': String(i === st.color), onclick: (e) => this.tapColor(i, e.currentTarget) },
        h('span', { class: 'sw', style: `background:${inkColor(c, paper)}` }))));
  }

  tapSize(i, btn) {
    const st = this.cfg.tools[this.cfg.current];
    if (i !== st.size) { st.size = i; this.commit(); } else this.openSize(btn);
  }
  addPreset() {
    const st = this.cfg.tools[this.cfg.current];
    st.sizes.push(st.sizes[st.size]);
    st.size = st.sizes.length - 1;
    this.commit();
    this.openSize(this.sizesEl.children[st.size]);
  }
  tapColor(i, btn) {
    const st = this.cfg.tools[this.cfg.current];
    if (i !== st.color) { st.color = i; this.commit(); } else this.openColor(btn);
  }

  popSide() {
    const d = this.pos.dock;
    if (d) return { bottom: 'top', top: 'bottom', left: 'right', right: 'left' }[d];
    const b = this.bounds(), cx = this.x + this.el.offsetWidth / 2, cy = this.y + this.el.offsetHeight / 2;
    return this.orient() === 'h' ? (cy > b.top + b.height / 2 ? 'top' : 'bottom') : (cx < b.left + b.width / 2 ? 'right' : 'left');
  }

  openSize(btn) {
    const tool = this.cfg.current, st = this.cfg.tools[tool], T = TOOLS[tool], i = st.size;
    const val = h('span', { class: 'sp-val' });
    const cv = h('canvas', { class: 'sp-preview', width: 232 * DPR, height: 72 * DPR });
    const range = h('input', { type: 'range', class: 'range', min: T.min, max: T.max, step: 0.1, value: st.sizes[i], 'aria-label': T.name + ' size' });
    const del = h('button', { class: 'sp-del', disabled: st.sizes.length <= 1 }, iconEl('trash', 18), 'Delete preset');
    const draw = () => {
      val.textContent = fmtSize(st.sizes[i]);
      this.preview(cv, tool, st, st.sizes[i]);
      const dot = btn.querySelector('.dot');
      if (dot) dot.style.setProperty('--d', dotPx(tool, st.sizes[i]) + 'px');
      btn.setAttribute('aria-label', `Size ${fmtSize(st.sizes[i])}`);
    };
    range.addEventListener('input', () => { st.sizes[i] = Math.round(+range.value * 10) / 10; draw(); });
    range.addEventListener('change', () => saveJSON(TOOLS_KEY, this.cfg));
    const p = popover(btn, h('div', { class: 'size-pop' }, h('div', { class: 'sp-head' }, h('strong', null, T.name), val), cv, range, del), { side: this.popSide() });
    del.addEventListener('click', () => {
      st.sizes.splice(i, 1);
      st.size = Math.max(0, Math.min(i, st.sizes.length - 1));
      p.close();
      this.commit();
    });
    draw();
  }

  preview(cv, tool, st, size) {
    const ctx = cv.getContext('2d'), W = cv.width, H = cv.height, paper = this.paper();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = PAPER[paper].bg;
    ctx.fillRect(0, 0, W, H);
    const k = this.scale() || 0.9; // show the size exactly as it will look on the page
    if (tool === 'eraser') {
      ctx.strokeStyle = PAPER[paper].dot;
      ctx.lineWidth = 1.5 * DPR;
      ctx.setLineDash([4 * DPR, 3 * DPR]);
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, Math.min((size / 2) * k * DPR, H / 2 - 4), 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }
    const kd = k * DPR;
    const s = sampleStroke(tool, st.colors[st.color], size, k, W / DPR, H / DPR);
    ctx.setTransform(kd, 0, 0, kd, 0, 0);
    drawStroke(ctx, s, paper, kd);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  openColor(btn) {
    const tool = this.cfg.current, st = this.cfg.tools[tool], i = st.color, paper = this.paper();
    const colors = tool === 'highlighter' ? HI_COLORS : INK_COLORS;
    let p;
    const custom = h('input', { type: 'color', value: inkColor(st.colors[i], paper), 'aria-label': 'Custom colour' });
    custom.addEventListener('input', () => { st.colors[i] = custom.value; this.commit(); });
    const grid = h('div', { class: 'pal-grid' }, colors.map((c) =>
      h('button', { class: 'pal-sw', 'aria-label': NAMES[c] || c, title: NAMES[c] || c, 'aria-pressed': String(c.toLowerCase() === String(st.colors[i]).toLowerCase()), style: `--c:${inkColor(c, paper)}`,
        onclick: () => { st.colors[i] = c; p.close(); this.commit(); } })));
    p = popover(btn, h('div', { class: 'pal-pop' }, grid, h('label', { class: 'pal-custom' }, h('span', { class: 'pal-wheel' }, custom), 'Custom colour')), { side: this.popSide() });
  }

  // ---- position, docking and dragging ----
  orient() {
    const d = this.pos.dock;
    return d === 'left' || d === 'right' ? 'v' : d ? 'h' : this.pos.orient || 'h';
  }
  bounds() {
    const r = this.boundsEl.getBoundingClientRect(), o = this.host.getBoundingClientRect();
    return { left: r.left - o.left, top: r.top - o.top, right: r.right - o.left, bottom: r.bottom - o.top, width: r.width, height: r.height };
  }
  targetXY(pos, b, w, hh) {
    let x, y;
    if (pos.dock === 'top' || pos.dock === 'bottom') {
      x = b.left + pos.t * b.width - w / 2;
      y = pos.dock === 'top' ? b.top : b.bottom - hh;
    } else if (pos.dock === 'left' || pos.dock === 'right') {
      x = pos.dock === 'left' ? b.left : b.right - w;
      y = b.top + pos.t * b.height - hh / 2;
    } else {
      x = b.left + pos.cx * b.width - w / 2;
      y = b.top + pos.cy * b.height - hh / 2;
    }
    return { x: clamp(x, b.left, b.right - w), y: clamp(y, b.top, b.bottom - hh) };
  }
  setXY(x, y) {
    this.x = x; this.y = y;
    this.el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }
  place(animate) {
    const o = this.orient();
    this.el.classList.toggle('v', o === 'v');
    this.el.classList.toggle('no-anim', !animate);
    const p = this.targetXY(this.pos, this.bounds(), this.el.offsetWidth, this.el.offsetHeight);
    this.setXY(p.x, p.y);
  }

  onDown = (e) => {
    if (this.drag || e.button > 0 || e.target.closest('button')) return;
    e.preventDefault();
    const o = this.host.getBoundingClientRect();
    this.drag = { id: e.pointerId, o, b: this.bounds(), w: this.el.offsetWidth, h: this.el.offsetHeight, dx: e.clientX - o.left - this.x, dy: e.clientY - o.top - this.y, snap: null };
    try { this.el.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
    this.el.classList.add('dragging');
  };
  onMove = (e) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const px = e.clientX - d.o.left, py = e.clientY - d.o.top;
    const x = clamp(px - d.dx, d.b.left, d.b.right - d.w), y = clamp(py - d.dy, d.b.top, d.b.bottom - d.h);
    this.setXY(x, y);
    d.snap = this.snapFor(x, y, px, py, d);
    this.showGhost(d.snap, d);
  };
  onUp = (e) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.el.classList.remove('dragging');
    this.ghost.classList.remove('show');
    const before = this.orient(), b = d.b;
    this.pos = d.snap || { dock: null, cx: (this.x + d.w / 2 - b.left) / b.width, cy: (this.y + d.h / 2 - b.top) / b.height, orient: before };
    saveJSON(POS_KEY, this.pos);
    if (this.orient() !== before) this.morph(); else this.place(true);
  };

  /** Which wall (if any) the toolbar is pushed against; ties go to the wall nearest the finger. */
  snapFor(x, y, px, py, d) {
    const b = d.b;
    const gap = { left: x - b.left, right: b.right - (x + d.w), top: y - b.top, bottom: b.bottom - (y + d.h) };
    const near = Object.keys(gap).filter((k) => gap[k] <= SNAP);
    if (!near.length) return null;
    const finger = { left: px - b.left, right: b.right - px, top: py - b.top, bottom: b.bottom - py };
    near.sort((a, c) => finger[a] - finger[c]);
    const dock = near[0], horiz = dock === 'top' || dock === 'bottom';
    const t = horiz ? (x + d.w / 2 - b.left) / b.width : (y + d.h / 2 - b.top) / b.height;
    return { dock, t: Math.max(0, Math.min(1, t)) };
  }
  showGhost(snap, d) {
    if (!snap) { this.ghost.classList.remove('show'); return; }
    const same = (snap.dock === 'left' || snap.dock === 'right' ? 'v' : 'h') === this.orient();
    const w = same ? d.w : d.h, hh = same ? d.h : d.w;
    const p = this.targetXY(snap, d.b, w, hh);
    this.ghost.style.width = w + 'px';
    this.ghost.style.height = hh + 'px';
    this.ghost.style.transform = `translate3d(${Math.round(p.x)}px, ${Math.round(p.y)}px, 0)`;
    this.ghost.classList.add('show');
  }
  /** Changing orientation: fade out, re-dock, fade back in. */
  morph() {
    const el = this.el, from = el.style.transform;
    if (!el.animate) { this.place(false); return; }
    const out = el.animate([{ opacity: 1, transform: from }, { opacity: 0, transform: from + ' scale(0.9)' }], { duration: 110, easing: 'ease-in', fill: 'forwards' });
    out.onfinish = () => {
      this.place(false);
      const to = el.style.transform;
      el.animate([{ opacity: 0, transform: to + ' scale(0.9)' }, { opacity: 1, transform: to }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
      out.cancel();
    };
  }
  destroy() { this.el.remove(); this.ghost.remove(); }
}
