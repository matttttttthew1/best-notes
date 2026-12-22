// ink.js: stroke shapes, paper and rendering for every writing tool.
// Coordinates are "page units": 1/100 inch. Pages are 850 units wide (US Letter is 850 x 1100),
// so a note looks the same on every screen size and orientation.
//
// A finished stroke is stored as its centre line: x, y and radius for each point, close enough
// together that curves stay round. Its shape is every point's circle joined to the next by the two
// lines that touch both, drawn as one outline and filled once, so there are no notches at sharp turns
// and see-through tools (pencil, highlighter) stay even where the stroke crosses itself.

export const PAGE_W = 850;
export const PAGE_H = 1100;
export const MM_PER_UNIT = 0.254;

// thinning: how much pressure changes width. streamline: input smoothing (more is smoother, with a little lag).
export const TOOLS = {
  pen:         { name: 'Ballpoint pen', min: 1,   max: 12, thinning: 0.32, streamline: 0.3,  alpha: 1 },
  fountain:    { name: 'Fountain pen',  min: 1.5, max: 14, thinning: 0.7,  streamline: 0.36, alpha: 1, nib: true },
  pencil:      { name: 'Pencil',        min: 1,   max: 12, thinning: 0.3,  streamline: 0.3,  alpha: 0.85, grain: true },
  marker:      { name: 'Marker',        min: 3,   max: 28, thinning: 0,    streamline: 0.42, alpha: 0.94 },
  highlighter: { name: 'Highlighter',   min: 1,   max: 48, thinning: 0,    streamline: 0.5,  alpha: 0.4, flat: true, under: true },
  eraser:      { name: 'Eraser',        min: 4,   max: 60 },
  lasso:       { name: 'Lasso select' },
};
/** The tools on the toolbar. The fountain pen and the marker are gone from it (v8), but what was written with them still shows. */
export const TOOL_ORDER = ['pen', 'pencil', 'highlighter', 'eraser', 'lasso'];
export const isInk = (t) => !!TOOLS[t] && TOOLS[t].thinning !== undefined;

export const PAPER = {
  white: { bg: '#FFFFFF', line: '#D2DAE5', dot: '#B5BFCC', grid: '#DCE2EA', eng: '#CBE3D1', engBold: '#86B994', ink: '#16181D' },
  black: { bg: '#141517', line: '#30343A', dot: '#4A4F57', grid: '#2B2F35', eng: '#21362A', engBold: '#3A6347', ink: '#F2F3F5' },
};
const LINE_GAP = 32, LINE_TOP = 100, DOT_GAP = 25, GRID_GAP = 25;
// Engineering paper, on every page (units): a header of three boxes (name, date, page), then a grid of
// 5 squares per inch inside a border, 8 inches wide, ending on a whole square above the page's foot.
const ENG = { gap: 20, left: 25, right: 825, headTop: 20, headBottom: 70, cols: [475, 675], top: 80, foot: 20 };

// 'ink' is the default pen colour: black on white paper, white on black paper.
export const inkColor = (c, paper) => (c === 'ink' ? PAPER[paper].ink : c);
// Imported PDF pages are always light, so default ink on them is dark.
export const paperOf = (note, page) => (page && page.bg ? 'white' : note.paper);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const NIB = -Math.PI / 4; // fountain pen: italic nib held at 45 degrees

// ---------------- building a stroke from pen input ----------------

/** Collects the raw input of one stroke (x, y, pressure per point) while it is written. */
export class StrokeBuilder {
  /** smooth: extra smoothing, in note units (0: none; see SMOOTH_MAX). */
  constructor(tool, color, size, pointerType, smooth = 0) {
    this.tool = tool; this.color = color; this.size = size; this.smooth = smooth;
    this.sim = pointerType !== 'pen'; // no real pressure: simulate it
    this.raw = [];
    this.pr = 0.35; // last real pressure, reused if the Pencil reports 0 for an event
  }
  add(x, y, pressure) {
    const p = this.raw, n = p.length;
    if (n) { const dx = x - p[n - 3], dy = y - p[n - 2]; if (dx * dx + dy * dy < 0.04) return; }
    if (pressure > 0) this.pr = clamp(pressure, 0.05, 1);
    p.push(x, y, this.sim ? (TOOLS[this.tool].nib ? 0.6 : 0.5) : this.pr);
  }
  get lastW() { const p = this.raw; return p.length ? p[p.length - 1] : 0.5; }
  get alpha() { return alphaFor(this.tool, this.raw, this.sim); }
  /** Centre line so far (flat x, y, radius). extra: predicted points [x, y, w, ...]. */
  line(extra) { return centreLine(extra ? this.raw.concat(extra) : this.raw, this.tool, this.size, this.sim, false, this.smooth); }
  finish() {
    const s = { v: 2, tool: this.tool, color: this.color, size: this.size, pts: Float32Array.from(this.line()) };
    if (TOOLS[this.tool].grain) s.a = this.alpha;
    return s;
  }
}

function alphaFor(tool, raw, sim) {
  const T = TOOLS[tool];
  if (!T.grain || sim) return T.alpha;
  let sum = 0, n = 0; // pencil: a lighter hand leaves lighter graphite
  for (let i = 2; i < raw.length; i += 3) { sum += raw[i]; n++; }
  return clamp(0.45 + 0.8 * (n ? sum / n : 0.5), 0.5, 0.96);
}

/**
 * Turn raw input into the stroke's centre line: smooth it, thin out points that are very close together,
 * add points along a smooth curve through the samples wherever the line bends (so fast writing stays round),
 * then give every point a radius from pressure (and, for the fountain pen, from the direction of travel).
 * baked: points from the first version, whose fountain-pen weights already include the direction.
 */
function centreLine(raw, tool, size, sim, baked, smooth = 0) {
  if (smooth > 0) raw = smoothPath(raw, smooth);
  const T = TOOLS[tool], n = raw.length / 3, nib = T.nib && !baked;
  if (!n) return [];
  const rad = (w) => Math.max(0.2, T.thinning ? size * (0.5 - T.thinning * (0.5 - w)) : size / 2);
  // 1. streamline: each point moves part of the way toward the next input point
  const t = 0.15 + (1 - T.streamline) * 0.85, L = [];
  let x = raw[0], y = raw[1];
  L.push(x, y, raw[2]);
  for (let i = 1; i < n; i++) {
    x += (raw[i * 3] - x) * t;
    y += (raw[i * 3 + 1] - y) * t;
    L.push(x, y, raw[i * 3 + 2]);
  }
  const ex = raw[n * 3 - 3], ey = raw[n * 3 - 2];
  if (n > 1 && Math.hypot(ex - x, ey - y) > 0.3) L.push(ex, ey, raw[n * 3 - 1]); // end where the pen is
  const m = L.length / 3;
  // 2. a mouse or finger has no pressure: the line thins as it speeds up
  if (sim && T.thinning && !T.nib && !baked) {
    let p = 0.5;
    for (let i = 1; i < m; i++) {
      const sp = Math.min(1, Math.hypot(L[i * 3] - L[i * 3 - 3], L[i * 3 + 1] - L[i * 3 - 2]) / size);
      L[i * 3 + 2] = p = Math.min(1, p + (1 - sp - p) * sp * 0.275);
    }
    L[2] = 0.5;
  }
  // 3. drop points much closer together than the line is wide
  const K = [L[0], L[1], L[2]];
  for (let i = 1; i < m; i++) {
    const j = K.length - 3, q = [L[i * 3], L[i * 3 + 1], L[i * 3 + 2]];
    if (Math.hypot(q[0] - K[j], q[1] - K[j + 1]) >= Math.max(0.3, 0.35 * rad(nib ? 0.45 : q[2]))) K.push(...q);
    else if (i === m - 1) { if (j) K.splice(j, 3, ...q); else K.push(...q); }
  }
  // 4. where the line bends, add points on a centripetal Catmull-Rom spline through the samples (pressure follows
  //    a smooth curve too), so the direction changes by at most about 6 degrees from one point to the next
  const k = K.length / 3, out = [K[0], K[1], K[2]];
  const P = (i) => [K[i * 3], K[i * 3 + 1]], Wt = (i) => K[clamp(i, 0, k - 1) * 3 + 2];
  for (let i = 0; i < k - 1; i++) {
    const p1 = P(i), p2 = P(i + 1);
    const p0 = i ? P(i - 1) : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
    const p3 = i < k - 2 ? P(i + 2) : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
    const w0 = Wt(i - 1), w1 = Wt(i), w2 = Wt(i + 1), w3 = Wt(i + 2);
    const turn = bend(p0, p1, p2, p3);
    const segs = turn > 0.03 ? Math.max(1, Math.min(32, Math.ceil(turn / 0.1), Math.floor(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.3))) : 1;
    for (let s = 1; s < segs; s++) {
      const u = s / segs, q = catmull(p0, p1, p2, p3, u);
      const w = 0.5 * (2 * w1 + (w2 - w0) * u + (2 * w0 - 5 * w1 + 4 * w2 - w3) * u * u + (3 * w1 - w0 - 3 * w2 + w3) * u * u * u);
      out.push(q[0], q[1], clamp(w, Math.min(w1, w2), Math.max(w1, w2)));
    }
    out.push(p2[0], p2[1], w2);
  }
  // 5. radius of each point. A fountain pen's italic nib draws thick moving across its edge, thin along it.
  const o = out.length / 3;
  if (nib) {
    const f = new Float64Array(o);
    for (let i = 0; i < o; i++) {
      const a = Math.max(0, i - 1), b = Math.min(o - 1, i + 1);
      const across = a === b ? 1 : Math.abs(Math.sin(Math.atan2(out[b * 3 + 1] - out[a * 3 + 1], out[b * 3] - out[a * 3]) - NIB));
      f[i] = (0.28 + 0.72 * across) * (0.5 + 0.5 * out[i * 3 + 2]);
    }
    // ink spreads: the width eases from thin to thick over about half the nib's length, both ways along the line
    const lam = 0.5 * size, gap = (i) => Math.hypot(out[i * 3] - out[i * 3 - 3], out[i * 3 + 1] - out[i * 3 - 2]);
    for (let i = 1; i < o; i++) f[i] += (f[i - 1] - f[i]) * Math.exp(-gap(i) / lam);
    for (let i = o - 2; i >= 0; i--) f[i] += (f[i + 1] - f[i]) * Math.exp(-gap(i + 1) / lam);
    for (let i = 0; i < o; i++) out[i * 3 + 2] = rad(f[i]);
  } else for (let i = 0; i < o; i++) out[i * 3 + 2] = rad(out[i * 3 + 2]);
  return taper(out);
}
// 6. the width may change by at most half the distance moved, so a sudden pressure jump becomes a short taper
// and every point's circle stays outside its neighbour's (the edges between them always exist)
function taper(L) {
  const m = L.length / 3, gap = (i) => Math.hypot(L[i * 3 + 3] - L[i * 3], L[i * 3 + 4] - L[i * 3 + 1]);
  for (let i = 1; i < m; i++) L[i * 3 + 2] = Math.min(L[i * 3 + 2], L[i * 3 - 1] + 0.5 * gap(i - 1));
  for (let i = m - 2; i >= 0; i--) L[i * 3 + 2] = Math.min(L[i * 3 + 2], L[i * 3 + 5] + 0.5 * gap(i));
  return L;
}
/** Strongest smoothing the slider gives, in note units (1/100 inch): about how far wobble is evened out. */
export const SMOOTH_MAX = 7;

/**
 * Smooth the path of raw input (x, y, pressure, ...) by about sigma note units: each point moves to a weighted
 * average of its neighbours along the line. The ends stay exactly where the Pencil was, with the smoothing
 * fading in away from them, and so do sharp corners and the turns where a letter doubles back on itself
 * (n, m, h, the point of a v), so letters keep their shape while the wobble between those points is ironed out.
 * The end of a stroke still being written is pinned to the Pencil, so the line never lags behind it.
 */
function smoothPath(raw, sigma) {
  const n = raw.length / 3;
  if (n < 3) return raw;
  const X = (i) => raw[i * 3], Y = (i) => raw[i * 3 + 1], s = new Float64Array(n);
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(X(i) - X(i - 1), Y(i) - Y(i - 1));
  // corners: the direction from d behind a point to the point, against the point to d ahead, turns more than ~80°
  const d = Math.max(2, 1.2 * sigma), turn = new Float64Array(n);
  for (let i = 1, p = -1, q = 1; i < n - 1; i++) {
    while (p + 1 < i && s[p + 1] <= s[i] - d) p++;
    if (q <= i) q = i + 1;
    while (q < n && s[q] < s[i] + d) q++;
    if (p < 0 || q >= n) continue;
    const ux = X(i) - X(p), uy = Y(i) - Y(p), vx = X(q) - X(i), vy = Y(q) - Y(i);
    turn[i] = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
  }
  const fixed = [0];
  for (let i = 1; i < n - 1; i++) {
    if (turn[i] <= 1.4) continue;
    let best = i;
    while (i + 1 < n - 1 && turn[i + 1] > 1.4) { i++; if (turn[i] > turn[best]) best = i; }
    fixed.push(best);
  }
  fixed.push(n - 1);
  // Smooth twice and keep 2G - G(G) ("twicing"): wobble goes just the same, but curves keep their size,
  // where one Gaussian alone would shrink a small o or e noticeably.
  const once = gauss(raw, raw, s, fixed, sigma), twice = gauss(once, raw, s, fixed, sigma), out = raw.slice();
  for (let i = 0; i < n; i++) { out[i * 3] = 2 * once[i * 3] - twice[i * 3]; out[i * 3 + 1] = 2 * once[i * 3 + 1] - twice[i * 3 + 1]; }
  return out;
}

/** One Gaussian pass over P (x, y, w triples) between the fixed points, with arc lengths s of the raw line. */
function gauss(P, raw, s, fixed, sigma) {
  const out = P.slice(), X = (j) => P[j * 3], Y = (j) => P[j * 3 + 1];
  for (let f = 0; f + 1 < fixed.length; f++) {
    const a = fixed[f], b = fixed[f + 1];
    const len = (j) => (s[Math.min(j + 1, b)] - s[Math.max(j - 1, a)]) / 2; // the stretch of line point j stands for
    for (let i = a + 1; i < b; i++) {
      const sg = Math.min(sigma, (s[i] - s[a]) / 2, (s[b] - s[i]) / 2);
      if (sg < 0.05) continue;
      const lim = 3 * sg, inv = 1 / (2 * sg * sg);
      let sw = 0, sx = 0, sy = 0;
      for (let j = i; j >= a && s[i] - s[j] <= lim; j--) { const w = Math.exp(-((s[i] - s[j]) ** 2) * inv) * len(j); sw += w; sx += w * X(j); sy += w * Y(j); }
      for (let j = i + 1; j <= b && s[j] - s[i] <= lim; j++) { const w = Math.exp(-((s[j] - s[i]) ** 2) * inv) * len(j); sw += w; sx += w * X(j); sy += w * Y(j); }
      if (sw > 1e-9) { out[i * 3] = sx / sw; out[i * 3 + 1] = sy / sw; }
    }
  }
  return out;
}

// how much the curve's direction changes along the segment p1-p2 (tangents as in Catmull-Rom)
function bend(p0, p1, p2, p3) {
  const ux = p2[0] - p0[0], uy = p2[1] - p0[1], vx = p3[0] - p1[0], vy = p3[1] - p1[1];
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
}
function catmull(p0, p1, p2, p3, u) {
  const kn = (a, b) => Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  const t0 = 0, t1 = t0 + kn(p0, p1), t2 = t1 + kn(p1, p2), t3 = t2 + kn(p2, p3), t = t1 + (t2 - t1) * u;
  const lerp = (a, b, ta, tb) => { const f = (t - ta) / (tb - ta); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; };
  const a1 = lerp(p0, p1, t0, t1), a2 = lerp(p1, p2, t1, t2), a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, t0, t2), b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
}

/** Upgrade a stroke saved by the first version (raw input points) to the centre-line format. */
export function upgrade(s) {
  if (s.v === 2 || !TOOLS[s.tool]) return s;
  const raw = Array.from(s.pts);
  const out = { v: 2, tool: s.tool, color: s.color, size: s.size, pts: Float32Array.from(centreLine(raw, s.tool, s.size, !!s.sim, true)) };
  if (TOOLS[s.tool].grain) out.a = alphaFor(s.tool, raw, !!s.sim);
  return out;
}

// ---------------- drawing ----------------

/**
 * The stroke's outline: both edges of the line, rounded on the outside of every turn, with round ends
 * (flat for the highlighter). Where the line bends tighter than its own width, the inside edge would fold
 * back over itself and could leave a gap, so the outline is split there into separate pieces with a
 * full circle at the joint. Every piece is wound clockwise on screen, so with the nonzero rule
 * overlapping pieces add up and the whole stroke is filled once (see-through tools stay even).
 */
function pathOf(p, flat) {
  const n = p.length / 3, path = new Path2D(), TAU = Math.PI * 2;
  const X = (i) => p[i * 3], Y = (i) => p[i * 3 + 1], R = (i) => p[i * 3 + 2];
  const dot = (i) => { path.moveTo(X(i) + R(i), Y(i)); path.arc(X(i), Y(i), R(i), 0, TAU); };
  if (n < 2) { if (n) dot(0); return path; }
  const wrap = (a) => (a > Math.PI ? a - TAU : a <= -Math.PI ? a + TAU : a);
  // Each segment's two edges are the lines that touch both end circles. A and B hold the angle from the
  // centre line to each edge (A is above a line drawn left to right, B below); E is the edge length.
  const A = new Float64Array(n - 1), B = new Float64Array(n - 1), E = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) {
    const dx = X(i) - X(i - 1), dy = Y(i) - Y(i - 1), l = Math.hypot(dx, dy) || 1e-6, ux = dx / l, uy = dy / l;
    const c = clamp((R(i - 1) - R(i)) / l, -0.95, 0.95), s = Math.sqrt(1 - c * c);
    A[i - 1] = Math.atan2(uy * c - ux * s, ux * c + uy * s);
    B[i - 1] = Math.atan2(uy * c + ux * s, ux * c - uy * s);
    E[i - 1] = l * s;
  }
  // How far each edge turns outward at point i (negative: it folds inward). B is drawn backwards.
  const bendA = (i) => wrap(A[i] - A[i - 1]), bendB = (i) => wrap(B[i - 1] - B[i]);
  // An inward fold reaches r * tan(angle / 2) along both edges; past half an edge, folds can overlap.
  const deep = (i, b) => b < 0 && R(i) * Math.tan(Math.min(-b, 3) / 2) > 0.5 * Math.min(E[i - 1], E[i]);
  const at = (i, a) => path.lineTo(X(i) + Math.cos(a) * R(i), Y(i) + Math.sin(a) * R(i));
  const join = (i, a0, b) => { if (b > 0 && R(i) * b * b > 0.64) path.arc(X(i), Y(i), R(i), a0, a0 + b); else { at(i, a0); at(i, a0 + b); } };
  const end = (i, a0, a1, round) => {
    if (!round) { at(i, a0); at(i, a1); return; }
    let da = a1 - a0;
    while (da <= 0) da += TAU;
    path.arc(X(i), Y(i), R(i), a0, a0 + da);
  };
  const piece = (a, b) => {
    path.moveTo(X(a) + Math.cos(A[a]) * R(a), Y(a) + Math.sin(A[a]) * R(a));
    for (let i = a + 1; i < b; i++) join(i, A[i - 1], bendA(i));
    end(b, A[b - 1], B[b - 1], b === n - 1 && !flat);
    for (let i = b - 1; i > a; i--) join(i, B[i], bendB(i));
    end(a, B[a], A[a], a === 0 && !flat);
    path.closePath();
  };
  let a = 0;
  for (let i = 1; i < n; i++) {
    if (i < n - 1 && !deep(i, bendA(i)) && !deep(i, bendB(i))) continue;
    piece(a, i);
    if (i < n - 1) dot(i);
    a = i;
  }
  return path;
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

function fill(ctx, path, tool, color, paper, alpha, k) {
  const T = TOOLS[tool], c = inkColor(color, paper);
  if (T.under && paper === 'black') alpha = Math.min(1, alpha * 1.45); // highlighter on dark paper
  ctx.globalAlpha = alpha;
  ctx.fillStyle = T.grain ? grainFill(ctx, c, k) : c;
  ctx.fill(path, 'nonzero');
  ctx.globalAlpha = 1;
}

const paths = new WeakMap(), boxes = new WeakMap();
/** Forget cached shapes after a stroke's points or size change. */
export function changed(s) { paths.delete(s); boxes.delete(s); }

/** Draw a finished stroke. ctx must already be scaled to page units (k device px per unit). */
export function drawStroke(ctx, s, paper, k) {
  if (!isInk(s.tool) || !s.pts.length) return;
  let path = paths.get(s);
  if (!path) paths.set(s, (path = pathOf(s.pts, TOOLS[s.tool].flat)));
  fill(ctx, path, s.tool, s.color, paper, s.a || TOOLS[s.tool].alpha, k);
}

// ---------------- photos ----------------
// A photo sits among the strokes of the page where its top left corner is: { v: 2, tool: 'photo', img, pts }, img
// being its image's id (db.js images) and pts its top left and bottom right corners as [x, y, 0, x, y, 0].
// Photos are drawn under all writing, and the eraser leaves them alone.
export const isPhoto = (s) => s.tool === 'photo';
export function photoItem(img, x, y, w, h) { return { v: 2, tool: 'photo', img, pts: Float32Array.of(x, y, 0, x + w, y + h, 0) }; }
/** Image ids of the photos that show anywhere in note heights y0..y1. */
export function photosIn(pages, offs, y0, y1) {
  const ids = new Set();
  for (let i = 0; i < pages.length && offs[i] < y1; i++) { // a photo only reaches down from where it is stored
    for (const s of pages[i].strokes) {
      if (s.tool !== 'photo') continue;
      const b = bbox(s);
      if (b[3] + offs[i] > y0 && b[1] + offs[i] < y1) ids.add(s.img);
    }
  }
  return ids;
}
function drawPhoto(ctx, s, img) {
  const p = s.pts, x = p[0], y = p[1], w = p[3] - p[0], h = p[4] - p[1];
  if (img) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, w, h);
  } else { // not decoded yet
    ctx.fillStyle = 'rgba(128, 136, 150, 0.18)';
    ctx.fillRect(x, y, w, h);
  }
}
/** A copy of a stroke or photo grown or shrunk by f about (ax, ay); writing gets thicker or thinner with it. */
export function scaleItem(s, ax, ay, f) {
  const c = copyStroke(s), p = c.pts, ink = s.tool !== 'photo';
  for (let i = 0; i < p.length; i += 3) {
    p[i] = ax + (p[i] - ax) * f;
    p[i + 1] = ay + (p[i + 1] - ay) * f;
    if (ink) p[i + 2] = Math.max(0.2, p[i + 2] * f);
  }
  if (ink) c.size = Math.round(s.size * f * 10) / 10;
  return c;
}
/** Draw a stroke or a photo (pics: image id -> decoded image). ctx must already be scaled to page units. */
export function drawItem(ctx, s, paper, k, pics) {
  if (s.tool === 'photo') drawPhoto(ctx, s, pics && pics.get(s.img));
  else drawStroke(ctx, s, paper, k);
}

/** Draw a stroke that is still being written; returns its bounds in page units. */
export function drawLive(ctx, b, paper, k, extra) {
  const line = b.line(extra);
  if (!line.length) return null;
  fill(ctx, pathOf(line, TOOLS[b.tool].flat), b.tool, b.color, paper, b.alpha, k);
  return boundsOf(line);
}

function boundsOf(p) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const r = p[i + 2];
    if (p[i] - r < x0) x0 = p[i] - r;
    if (p[i] + r > x1) x1 = p[i] + r;
    if (p[i + 1] - r < y0) y0 = p[i + 1] - r;
    if (p[i + 1] + r > y1) y1 = p[i + 1] + r;
  }
  return [x0, y0, x1, y1];
}
/** [x0, y0, x1, y1] of a stroke, in its page's units. */
export function bbox(s) {
  let b = boxes.get(s);
  if (!b) boxes.set(s, (b = boundsOf(s.pts)));
  return b;
}

/** Top of each page in note units: pages sit one after another with no gap. */
export function offsets(pages) {
  const o = [];
  let y = 0;
  for (const p of pages) { o.push(y); y += p.h || PAGE_H; }
  o.push(y); // total height
  return o;
}

/**
 * Paper for canvas rows a..b (px). Canvas row 0 is note height y0, and the page spans canvas columns ox..ox + w and
 * note heights pTop..pBot. Lines, dots and grid squares run on across pages; engineering paper starts again on each.
 */
function drawPaper(ctx, paper, pattern, ox, w, a, b, y0, k, pTop, pBot) {
  const P = PAPER[paper] || PAPER.white, u0 = y0 + a / k, u1 = y0 + b / k;
  ctx.fillStyle = P.bg;
  ctx.fillRect(ox, a, w, b - a);
  if (pattern === 'lined') {
    ctx.fillStyle = P.line;
    const lw = Math.max(1, Math.round(k * 0.9));
    for (let y = LINE_TOP + Math.max(0, Math.ceil((u0 - LINE_TOP) / LINE_GAP)) * LINE_GAP; y < u1; y += LINE_GAP) {
      const py = Math.round((y - y0) * k);
      if (py >= a && py < b) ctx.fillRect(ox, py, w, Math.min(lw, b - py));
    }
  } else if (pattern === 'dotted') {
    ctx.fillStyle = P.dot;
    const r = Math.max(0.8, k * 1.15);
    ctx.beginPath();
    for (let y = Math.max(1, Math.ceil(u0 / DOT_GAP)) * DOT_GAP; y < u1; y += DOT_GAP) {
      const py = Math.round((y - y0) * k);
      for (let x = DOT_GAP; x < PAGE_W; x += DOT_GAP) {
        const px = Math.round(ox + x * k);
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  } else if (pattern === 'grid') {
    ctx.fillStyle = P.grid;
    const t = Math.max(1, Math.round(k * 0.7));
    for (let y = Math.max(1, Math.ceil(u0 / GRID_GAP)) * GRID_GAP; y < u1; y += GRID_GAP) {
      const py = Math.round((y - y0) * k);
      if (py >= a && py < b) ctx.fillRect(ox, py, w, Math.min(t, b - py));
    }
    for (let x = GRID_GAP; x < PAGE_W; x += GRID_GAP) ctx.fillRect(Math.round(ox + x * k), a, t, b - a);
  } else if (pattern === 'engineering') {
    const thin = Math.max(1, Math.round(k * 0.6)), bold = Math.max(1, Math.round(k * 1.4));
    const X = (x) => Math.round(ox + x * k), Y = (y) => Math.round((pTop + y - y0) * k);
    const across = (y, t) => { const py = Y(y); if (py + t > a && py < b) ctx.fillRect(X(ENG.left), py, X(ENG.right) - X(ENG.left) + t, t); };
    const down = (x, ya, yb, t) => { const top = Math.max(a, Y(ya)), bot = Math.min(b, Y(yb) + t); if (bot > top) ctx.fillRect(X(x), top, t, bot - top); };
    const bottom = ENG.top + Math.floor((pBot - pTop - ENG.foot - ENG.top) / ENG.gap) * ENG.gap;
    ctx.fillStyle = P.eng;
    for (let y = ENG.top + ENG.gap; y < bottom; y += ENG.gap) across(y, thin);
    for (let x = ENG.left + ENG.gap; x < ENG.right; x += ENG.gap) down(x, ENG.top, bottom, thin);
    ctx.fillStyle = P.engBold;
    across(ENG.top, bold);
    across(bottom, bold);
    down(ENG.left, ENG.top, bottom, bold);
    down(ENG.right, ENG.top, bottom, bold);
    across(ENG.headTop, thin);
    across(ENG.headBottom, bold);
    for (const x of [ENG.left, ...ENG.cols, ENG.right]) down(x, ENG.headTop, ENG.headBottom, thin);
  }
}

/**
 * Paint the part x0..x1, y0..y1 (units) of the note into a canvas whose pixel (0, 0) is note point (left, top), at
 * k device px per unit: each page's paper or imported page image, then the highlighter (beneath), then all other ink.
 * Strokes may run past their own page, so every page's strokes are checked.
 * opts: offs (offsets(pages)), bgs (Map page id -> image), skip (Set of strokes to leave out), breaks (mark page breaks).
 */
export function renderRect(ctx, note, pages, left, top, k, x0, y0, x1, y1, opts = {}) {
  const offs = opts.offs || offsets(pages), ox = -left * k, W = PAGE_W * k; // the page's left edge and width, canvas px
  const a = Math.max(0, Math.floor((y0 - top) * k)), b = Math.ceil((y1 - top) * k);
  const c = Math.max(0, Math.floor((x0 - left) * k)), d = Math.ceil((x1 - left) * k);
  if (b <= a || d <= c) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  ctx.rect(c, a, d - c, b - a);
  ctx.clip();
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (offs[i + 1] <= y0 || offs[i] >= y1) continue;
    const py0 = Math.round((offs[i] - top) * k), py1 = Math.round((offs[i + 1] - top) * k);
    const pa = Math.max(a, py0), pb = Math.min(b, py1);
    if (pb <= pa) continue;
    if (p.bg) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(ox, pa, W, pb - pa);
      const img = opts.bgs && opts.bgs.get(p.id);
      if (img) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(c, pa, d - c, pb - pa);
        ctx.clip();
        ctx.drawImage(img, ox, py0, W, py1 - py0);
        ctx.restore();
      }
    } else drawPaper(ctx, note.paper, note.pattern, ox, W, pa, pb, top, k, offs[i], offs[i + 1]);
    if (opts.breaks && i && py0 >= a && py0 < b) { // a dashed line where one page ends and the next begins
      ctx.fillStyle = paperOf(note, p) === 'black' && paperOf(note, pages[i - 1]) === 'black' ? 'rgba(255, 255, 255, 0.2)' : 'rgba(100, 112, 130, 0.42)';
      const dash = 8 * k, gap = 6 * k, t = Math.max(1, Math.round(k * 0.6));
      for (let x = gap / 2; x < W; x += dash + gap) if (ox + x + dash > c && ox + x < d) ctx.fillRect(Math.round(ox + x), py0, Math.round(dash), t);
    }
  }
  // Photos, under all writing. opts.pics: image id -> decoded image; ids of those missing go into opts.missing.
  for (let i = 0; i < pages.length && offs[i] < y1; i++) {
    const o = offs[i];
    for (const s of pages[i].strokes) {
      if (s.tool !== 'photo' || (opts.skip && opts.skip.has(s))) continue;
      const bb = bbox(s);
      if (bb[3] + o <= y0 || bb[1] + o >= y1 || bb[2] <= x0 || bb[0] >= x1) continue;
      const img = opts.pics && opts.pics.get(s.img);
      if (!img && opts.missing) opts.missing.add(s.img);
      ctx.setTransform(k, 0, 0, k, ox, (o - top) * k);
      drawPhoto(ctx, s, img);
    }
  }
  for (const under of [true, false]) {
    for (let i = 0; i < pages.length; i++) {
      const o = offs[i], paper = paperOf(note, pages[i]);
      for (const s of pages[i].strokes) {
        if (!isInk(s.tool) || !!TOOLS[s.tool].under !== under || (opts.skip && opts.skip.has(s))) continue;
        const bb = bbox(s);
        if (bb[3] + o <= y0 || bb[1] + o >= y1 || bb[2] <= x0 || bb[0] >= x1) continue;
        ctx.setTransform(k, 0, 0, k, ox, (o - top) * k);
        drawStroke(ctx, s, paper, k);
      }
    }
  }
  ctx.restore();
}

/** Paint note heights y0..y1, the full width of the page, into a canvas w device px wide whose row 0 is note height top. */
export function renderRegion(ctx, note, pages, top, y0, y1, w, opts = {}) {
  renderRect(ctx, note, pages, 0, top, w / PAGE_W, 0, y0, PAGE_W, y1, opts);
}

// ---------------- geometry for the eraser and the lasso ----------------

/** Does a circle of radius R at (x, y) touch stroke s? (s's own page units) */
export function hits(s, x, y, R) {
  if (s.tool === 'photo') return false; // the eraser leaves photos alone: select one with the lasso to delete it
  const b = bbox(s);
  if (x < b[0] - R || x > b[2] + R || y < b[1] - R || y > b[3] + R) return false;
  const p = s.pts, n = p.length / 3;
  if (n === 1) return Math.hypot(x - p[0], y - p[1]) <= R + p[2];
  for (let i = 1; i < n; i++) {
    const ax = p[i * 3 - 3], ay = p[i * 3 - 2], dx = p[i * 3] - ax, dy = p[i * 3 + 1] - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1) : 0;
    const r = p[i * 3 - 1] + (p[i * 3 + 2] - p[i * 3 - 1]) * t + R;
    const ex = ax + dx * t - x, ey = ay + dy * t - y;
    if (ex * ex + ey * ey <= r * r) return true;
  }
  return false;
}

/**
 * Precise eraser: cut away the part of stroke s that an eraser circle (x, y, R) covers.
 * Returns null if nothing is cut, otherwise the strokes that remain (possibly none).
 */
export function eraseFrom(s, x, y, R) {
  if (!hits(s, x, y, R)) return null;
  const p = s.pts, n = p.length / 3, flat = TOOLS[s.tool].flat;
  const reach = (r) => R + (flat ? 0 : r); // a round end grows back r into the gap
  const at = (i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  if (n === 1) return Math.hypot(p[0] - x, p[1] - y) < reach(p[2]) ? [] : null;
  const pieces = [];
  let cur = null, cut = false;
  for (let i = 1; i < n; i++) {
    const A = at(i - 1), B = at(i), L = reach((A[2] + B[2]) / 2);
    const dx = B[0] - A[0], dy = B[1] - A[1], fx = A[0] - x, fy = A[1] - y;
    const qa = dx * dx + dy * dy, qb = 2 * (fx * dx + fy * dy), qc = fx * fx + fy * fy - L * L;
    const aIn = qc < 0, bIn = (B[0] - x) ** 2 + (B[1] - y) ** 2 < L * L;
    let t0 = 2, t1 = -1;
    const disc = qb * qb - 4 * qa * qc;
    if (qa > 1e-12 && disc > 0) { const sq = Math.sqrt(disc); t0 = (-qb - sq) / (2 * qa); t1 = (-qb + sq) / (2 * qa); }
    const P = (t) => [A[0] + dx * t, A[1] + dy * t, A[2] + (B[2] - A[2]) * t];
    if (!aIn && !cur) cur = [...A];
    if (!aIn && !bIn) {
      if (t0 > 0 && t1 < 1 && t0 < t1) { cut = true; cur.push(...P(t0)); pieces.push(cur); cur = [...P(t1)]; }
      cur.push(...B);
    } else if (!aIn && bIn) { cut = true; cur.push(...P(Math.max(0, t0))); pieces.push(cur); cur = null; }
    else if (aIn && !bIn) { cut = true; if (cur) pieces.push(cur); cur = [...P(Math.min(1, t1)), ...B]; }
    else { cut = true; if (cur) { pieces.push(cur); cur = null; } }
  }
  if (cur) pieces.push(cur);
  if (!cut) return null;
  const out = [];
  for (const q of pieces) {
    let len = 0;
    for (let i = 3; i < q.length; i += 3) len += Math.hypot(q[i] - q[i - 3], q[i + 1] - q[i - 2]);
    if (len < 0.3 * q[2] && q.length > 3) continue; // a crumb, not worth keeping
    const piece = { v: 2, tool: s.tool, color: s.color, size: s.size, pts: Float32Array.from(q) };
    if (s.a) piece.a = s.a;
    out.push(piece);
  }
  return out;
}

/** A stroke along the path P [x, y, ...], moved down by dy: r wide to either side all the way, and otherwise like the stroke `like`. */
export function strokeAlong(P, r, like, dy = 0) {
  const pts = new Float32Array((P.length / 2) * 3);
  for (let i = 0, j = 0; i < P.length; i += 2, j += 3) { pts[j] = P[i]; pts[j + 1] = P[i + 1] + dy; pts[j + 2] = r; }
  const s = { v: 2, tool: like.tool, color: like.color, size: like.size, pts };
  if (like.a) s.a = like.a;
  return s;
}

/** A changed copy of stroke s: moved by (dx, dy), recoloured, and/or made thicker or thinner by `scale`. */
export function copyStroke(s, { dx = 0, dy = 0, color, scale } = {}) {
  if (s.tool === 'photo') { const c = photoItem(s.img, 0, 0, 0, 0); c.pts = Float32Array.from(s.pts); for (let i = 0; i < 6; i += 3) { c.pts[i] += dx; c.pts[i + 1] += dy; } return c; }
  const p = Float32Array.from(s.pts);
  for (let i = 0; i < p.length; i += 3) {
    p[i] += dx;
    p[i + 1] += dy;
    if (scale) p[i + 2] = Math.max(0.2, p[i + 2] * scale);
  }
  if (scale && scale > 1) taper(p);
  const c = { v: 2, tool: s.tool, color: color || s.color, size: scale ? Math.round(s.size * scale * 10) / 10 : s.size, pts: p };
  if (s.a) c.a = s.a;
  return c;
}

/** Is (x, y) inside the polygon poly (flat x, y list)? Even-odd rule. */
export function inPolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** Does the lasso poly (in the stroke's page units) take in most of stroke s? */
export function lassoed(s, poly, pb) {
  const b = bbox(s);
  if (b[2] < pb[0] || b[0] > pb[2] || b[3] < pb[1] || b[1] > pb[3]) return false;
  if (s.tool === 'photo') return inPolygon(poly, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2); // a loop round its middle
  const p = s.pts, n = p.length / 3, step = Math.max(1, Math.floor(n / 40));
  let inside = 0, total = 0;
  const test = (x, y) => { total++; if (inPolygon(poly, x, y)) inside++; };
  if (n > 40 || n < 2) for (let i = 0; i < n; i += step) test(p[i * 3], p[i * 3 + 1]);
  else { // few points, perhaps far apart (a line, a box): look along the lines between them
    const gap = (i) => Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2]);
    let L = 0;
    for (let i = 1; i < n; i++) L += gap(i);
    for (let i = 1; i < n; i++) {
      const m = Math.max(1, Math.round((40 * gap(i)) / (L || 1)));
      for (let q = 0; q < m; q++) { const t = (q + 0.5) / m; test(p[i * 3 - 3] + (p[i * 3] - p[i * 3 - 3]) * t, p[i * 3 - 2] + (p[i * 3 + 1] - p[i * 3 - 2]) * t); }
    }
  }
  return inside * 2 >= total;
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

/**
 * A short line of loops written with a slightly shaky hand (a fixed sample), smoothed by `smooth` note units,
 * for the smoothing preview. Fits w x h note units.
 */
export function sampleWobbly(tool, color, size, smooth, w, h) {
  const b = new StrokeBuilder(tool, color, size, 'pen', smooth), n = 300, flat = tool === 'highlighter';
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let i = 0; i <= n; i++) {
    const t = i / n, T = t * 1.25, a = t * 4 * 2 * Math.PI;
    const x = 8 + t * (w - 16) - (flat ? 0 : Math.sin(a) * h * 0.13);
    const y = h * (flat ? 0.5 : 0.72) - (flat ? 0 : (1 - Math.cos(a)) * h * 0.24);
    b.add(x + 1.1 * Math.sin(2 * Math.PI * 9.3 * T + 1) + 0.25 * rnd(), y + 1.1 * Math.sin(2 * Math.PI * 8.1 * T + 4) + 0.25 * rnd(), 0.45 + 0.2 * Math.sin(t * 6));
  }
  return b.finish();
}
