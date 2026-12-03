// ink.js: stroke geometry, paper and rendering for every writing tool.
// All coordinates are "page units": 1/100 inch on a US Letter sheet (850 x 1100),
// so a note looks identical on every screen size and orientation.
import { getStroke } from './vendor/perfect-freehand.js';

export const PAGE_W = 850;
export const PAGE_H = 1100;
export const MM_PER_UNIT = 0.254;

// thinning: how much pressure changes width. streamline: input smoothing (adds a little lag).
export const TOOLS = {
  pen:         { name: 'Ballpoint pen', min: 1,   max: 12, thinning: 0.32, streamline: 0.3,  smoothing: 0.5,  alpha: 1 },
  fountain:    { name: 'Fountain pen',  min: 1.5, max: 14, thinning: 0.7,  streamline: 0.36, smoothing: 0.55, alpha: 1, nib: true },
  pencil:      { name: 'Pencil',        min: 1,   max: 12, thinning: 0.3,  streamline: 0.3,  smoothing: 0.5,  alpha: 0.85, grain: true },
  marker:      { name: 'Marker',        min: 3,   max: 28, thinning: 0,    streamline: 0.42, smoothing: 0.6,  alpha: 0.94 },
  highlighter: { name: 'Highlighter',   min: 8,   max: 48, thinning: 0,    streamline: 0.5,  smoothing: 0.6,  alpha: 0.4, flat: true, under: true },
  eraser:      { name: 'Eraser',        min: 4,   max: 60 },
};
export const TOOL_ORDER = Object.keys(TOOLS);

export const PAPER = {
  white: { bg: '#FFFFFF', line: '#D2DAE5', dot: '#B5BFCC', ink: '#16181D' },
  black: { bg: '#141517', line: '#30343A', dot: '#4A4F57', ink: '#F2F3F5' },
};
const LINE_GAP = 32, LINE_TOP = 100, DOT_GAP = 25;

// 'ink' is the default pen colour: black on white paper, white on black paper.
export const inkColor = (c, paper) => (c === 'ink' ? PAPER[paper].ink : c);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const NIB = -Math.PI / 4; // fountain pen: italic nib held at 45 degrees

/** Collects the input points of one stroke as a flat list of x, y, weight. */
export class StrokeBuilder {
  constructor(tool, color, size, pointerType) {
    this.s = { tool, color, size, sim: pointerType !== 'pen', pts: [] };
    this.c2 = 0; this.s2 = 0; // smoothed stroke direction, as a doubled angle
  }
  add(x, y, pressure) {
    const p = this.s.pts, n = p.length, nib = TOOLS[this.s.tool].nib;
    if (n) {
      const dx = x - p[n - 3], dy = y - p[n - 2];
      if (dx * dx + dy * dy < 0.04) return;
      if (nib) {
        const a = 2 * Math.atan2(dy, dx), k = n === 3 ? 1 : 0.35;
        this.c2 += (Math.cos(a) - this.c2) * k;
        this.s2 += (Math.sin(a) - this.s2) * k;
      }
    }
    const pr = this.s.sim ? 0.5 : clamp(pressure || 0.35, 0.05, 1);
    let w = pr;
    if (nib) {
      // Thin when moving along the nib edge, thick when moving across it.
      const ang = n ? Math.atan2(this.s2, this.c2) / 2 : NIB + Math.PI / 2;
      const across = Math.abs(Math.sin(ang - NIB));
      w = (0.28 + 0.72 * across) * (0.5 + 0.5 * (this.s.sim ? 0.6 : pr));
      if (n === 3) p[2] = w; // the first point takes the direction of the first segment
    }
    p.push(x, y, w);
  }
  get lastW() { const p = this.s.pts; return p.length ? p[p.length - 1] : 0.5; }
  finish() { this.s.pts = Float32Array.from(this.s.pts); return this.s; }
}

function options(s, last) {
  const t = TOOLS[s.tool];
  return {
    size: s.size, thinning: t.thinning, smoothing: t.smoothing, streamline: t.streamline,
    simulatePressure: s.sim && !t.nib && t.thinning > 0, last,
    start: { cap: !t.flat, taper: 0 }, end: { cap: !t.flat, taper: 0 },
  };
}

function outline(s, last, extra) {
  const p = s.pts, pts = [];
  for (let i = 0; i < p.length; i += 3) pts.push([p[i], p[i + 1], p[i + 2]]);
  if (extra) pts.push(...extra);
  return getStroke(pts, options(s, last));
}

function toPath(o) {
  const path = new Path2D(), n = o.length;
  if (n < 2) return path;
  path.moveTo(o[0][0], o[0][1]);
  for (let i = 0; i < n; i++) {
    const a = o[i], b = o[(i + 1) % n];
    path.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  path.closePath();
  return path;
}

function alphaOf(s) {
  const t = TOOLS[s.tool];
  if (!t.grain || s.sim) return t.alpha;
  let sum = 0, n = 0; // pencil: a lighter hand leaves lighter graphite
  for (let i = 2; i < s.pts.length; i += 3) { sum += s.pts[i]; n++; }
  return clamp(0.45 + 0.8 * (n ? sum / n : 0.5), 0.5, 0.96);
}

// Deterministic paper-tooth texture for the pencil.
let grainTex = null;
function grain() {
  if (grainTex) return grainTex;
  const N = 128, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N), d = img.data;
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < N * N; i++) {
    const r = rnd();
    d[i * 4 + 3] = r < 0.22 ? 25 + rnd() * 90 : 165 + rnd() * 90;
  }
  g.putImageData(img, 0, 0);
  return (grainTex = c);
}
const tints = new Map();
function grainFill(ctx, color, k) {
  let c = tints.get(color);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    g.drawImage(grain(), 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, 128, 128);
    tints.set(color, c);
  }
  const pat = ctx.createPattern(c, 'repeat');
  if (pat.setTransform) pat.setTransform(new DOMMatrix([1.3 / k, 0, 0, 1.3 / k, 0, 0]));
  return pat;
}

function fill(ctx, path, s, paper, alpha, k) {
  const color = inkColor(s.color, paper);
  if (TOOLS[s.tool].under && paper === 'black') alpha = Math.min(1, alpha * 1.45); // highlighter on dark paper
  ctx.globalAlpha = alpha;
  ctx.fillStyle = TOOLS[s.tool].grain ? grainFill(ctx, color, k) : color;
  ctx.fill(path);
  ctx.globalAlpha = 1;
}

const cache = new WeakMap(); // finished stroke -> { path, alpha, box }
function info(s) {
  let c = cache.get(s);
  if (!c) { c = { path: toPath(outline(s, true)), alpha: alphaOf(s) }; cache.set(s, c); }
  return c;
}

/** Draw a finished stroke. ctx must already be scaled to page units by k. */
export function drawStroke(ctx, s, paper, k) {
  if (!TOOLS[s.tool]) return;
  const c = info(s);
  fill(ctx, c.path, s, paper, c.alpha, k);
}

/** Draw a stroke that is still being written; returns its bounds in page units. */
export function drawLiveStroke(ctx, s, paper, k, extra) {
  const o = outline(s, false, extra);
  if (o.length < 2) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of o) {
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  fill(ctx, toPath(o), s, paper, alphaOf(s), k);
  return [x0, y0, x1, y1];
}

/** Paint the paper. ctx uses device pixels (identity transform). */
export function drawPaper(ctx, paper, pattern, w, h) {
  const P = PAPER[paper] || PAPER.white, k = w / PAGE_W;
  ctx.fillStyle = P.bg;
  ctx.fillRect(0, 0, w, h);
  if (pattern === 'lined') {
    ctx.fillStyle = P.line;
    const lw = Math.max(1, Math.round(k * 0.9));
    for (let y = LINE_TOP; y < PAGE_H - 30; y += LINE_GAP) ctx.fillRect(0, Math.round(y * k), w, lw);
  } else if (pattern === 'dotted') {
    ctx.fillStyle = P.dot;
    const r = Math.max(0.8, k * 1.15);
    ctx.beginPath();
    for (let y = DOT_GAP; y < PAGE_H; y += DOT_GAP) {
      for (let x = DOT_GAP; x < PAGE_W; x += DOT_GAP) {
        const px = Math.round(x * k), py = Math.round(y * k);
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }
}

/** Paint a whole page: paper, then highlighter (beneath), then everything else. */
export function renderPage(ctx, strokes, paper, pattern, w, h) {
  const k = w / PAGE_W;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  drawPaper(ctx, paper, pattern, w, h);
  ctx.setTransform(k, 0, 0, k, 0, 0);
  for (const s of strokes) if (TOOLS[s.tool] && TOOLS[s.tool].under) drawStroke(ctx, s, paper, k);
  for (const s of strokes) if (TOOLS[s.tool] && !TOOLS[s.tool].under) drawStroke(ctx, s, paper, k);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---- eraser hit testing ----
const boxes = new WeakMap();
function box(s) {
  let b = boxes.get(s);
  if (!b) {
    const p = s.pts;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i];
      if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1];
    }
    b = [x0 - s.size, y0 - s.size, x1 + s.size, y1 + s.size];
    boxes.set(s, b);
  }
  return b;
}
function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = clamp(t, 0, 1);
  const ex = ax + t * dx - px, ey = ay + t * dy - py;
  return ex * ex + ey * ey;
}
/** Does an eraser of radius r at (x, y) touch stroke s? */
export function hitsStroke(s, x, y, r) {
  const b = box(s);
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  const p = s.pts, rr = r + s.size * 0.5, r2 = rr * rr;
  if (p.length <= 3) return (x - p[0]) ** 2 + (y - p[1]) ** 2 <= r2;
  for (let i = 3; i < p.length; i += 3) {
    if (segDist2(x, y, p[i - 3], p[i - 2], p[i], p[i + 1]) <= r2) return true;
  }
  return false;
}

/** A sample squiggle used to preview a tool and size. k = CSS px per page unit. */
export function sampleStroke(tool, color, size, k, w, h) {
  const b = new StrokeBuilder(tool, color, size, 'pen');
  const flat = tool === 'highlighter';
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const x = 16 + t * (w - 32);
    const y = h / 2 + (flat ? Math.sin(t * Math.PI) * -3 : Math.sin(t * Math.PI * 2) * h * 0.22);
    b.add(x / k, y / k, 0.25 + 0.5 * Math.sin(t * Math.PI));
  }
  return b.finish();
}
