// shapes.js: hand-drawn shapes made neat. Hold the Pencil still at the end of a stroke (editor.js) and the stroke is
// checked against a few shapes: a straight line; an arrow, straight or curved, drawn in one go (the line, then its
// head); an arc; a circle or ellipse; a rectangle or square; a triangle or another shape with up to six straight sides;
// or a few straight lines joined end to end. If one fits well, the stroke is redrawn as that shape.
// Straight edges within 4 degrees of a multiple of 15 degrees are set to it exactly, so lines come out exactly level,
// upright, or at 30, 45 or 60 degrees. Points are note units (1/100 inch); px is one CSS pixel in note units, for
// judging small things (a dot, the wobble of a hand) as they look on screen.

const DEG = Math.PI / 180;
const STEP = 15 * DEG, SNAP = 4 * DEG;
const BARB = 28 * DEG; // an arrowhead's barbs: this far either side of the line
const W = 3;           // corner finding looks this many points either way (ShortStraw)

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** An angle (radians) set to the nearest multiple of 15 degrees if it is within 4 degrees of it. */
export function snapAngle(a) {
  const m = Math.round(a / STEP) * STEP;
  return Math.abs(a - m) <= SNAP ? m : a;
}
/** How steep the line from a to b is, in whole degrees from level (0 to 179), as it looks on screen. */
export function slope(a, b) {
  const d = Math.round(-Math.atan2(b[1] - a[1], b[0] - a[0]) / DEG) % 180;
  return d < 0 ? d + 180 : d;
}

/** Which way the line from a to b points, in whole degrees counterclockwise from pointing right (0 to 359), on screen. */
export function heading(a, b) {
  const d = Math.round(-Math.atan2(b[1] - a[1], b[0] - a[0]) / DEG) % 360;
  return d < 0 ? d + 360 : d;
}
/** What to say about a shape (from recognize or shapeOf): a line's or an arrow's angle, or else its name. */
export function label(s) {
  const [a, b] = s.V || [s.a, s.b];
  return s.kind === 'line' ? `Line ${slope(a, b)}°` : s.kind === 'arrow' && !s.curved ? `Arrow ${heading(a, b)}°` : s.name;
}
/** A straight line from a toward b, its angle set to a multiple of 15 degrees if it is close to one. */
export function lineShape(a, b) {
  const L = dist(a, b), ang = snapAngle(Math.atan2(b[1] - a[1], b[0] - a[0]));
  const e = [a[0] + L * Math.cos(ang), a[1] + L * Math.sin(ang)];
  return { kind: 'line', name: 'Line', a, b: e, pts: [...a, ...e] };
}
/** A straight arrow from a to its tip near b, with barbs `head` long (at most half the line). */
export function arrowShape(a, b, head) {
  const { b: tip } = lineShape(a, b), ang = Math.atan2(tip[1] - a[1], tip[0] - a[0]);
  head = Math.min(head, 0.5 * dist(a, tip));
  return { kind: 'arrow', name: 'Arrow', a, b: tip, head, pts: [...a, ...tip, ...barbs(tip, ang, head)] };
}
// From the tip out along one barb, back to the tip and out along the other: the head drawn as one line.
function barbs(tip, ang, head) {
  const b1 = [tip[0] - head * Math.cos(ang - BARB), tip[1] - head * Math.sin(ang - BARB)];
  const b2 = [tip[0] - head * Math.cos(ang + BARB), tip[1] - head * Math.sin(ang + BARB)];
  return [...b1, ...tip, ...b2];
}

/**
 * The shape a stroke is meant to be, or null. raw: its input points [x, y, pressure, ...]; px: one CSS pixel in note
 * units. Returns { kind, name, pts: [x, y, ...] } (the shape's centre line; closed shapes end where they start). A
 * straight line or arrow also has a (its start) and b (its end or tip), and an arrow head (the length of its barbs).
 */
export function recognize(raw, px = 1) {
  let P = points(raw, 3 * px);
  if (P.length < 3) return null;
  const [x0, y0, x1, y1] = bounds(P), size = Math.max(x1 - x0, y1 - y0), diag = Math.hypot(x1 - x0, y1 - y0);
  if (diag < 10 * px) return null; // a dot or a tick
  let L = length(P);
  // Closed: the end comes back to the start. Going on past the start is fine: the extra is cut off.
  if (L > 1.9 * size) {
    let best = P.length - 1, bd = dist(P[0], P[best]), acc = 0;
    for (let i = 1; i < P.length - 1; i++) {
      acc += dist(P[i - 1], P[i]);
      if (acc < 0.6 * L) continue;
      const d = dist(P[i], P[0]);
      if (d < bd) { bd = d; best = i; }
    }
    const loop = length(P, 0, best), past = L - loop; // past: how far it went on beyond the start
    if (bd <= (past ? 0.12 : 0.2) * size && loop > 1.9 * size && past <= 0.2 * loop) {
      P = P.slice(0, best + 1);
      L = length(P);
      const R = cycle(resample(P, L / 150));
      return polygonOf(R, size, px) || ellipseOf(R, P[0]);
    }
  }
  // open: a line, an arrow, a few straight lines joined up, or an arc
  const A = P[0], B = P[P.length - 1], chord = dist(A, B);
  if (straight(P, 0, P.length - 1, px, 0.07) && L < 1.25 * chord) return lineShape(A, B);
  const R = resample(P, Math.max(diag / 60, L / 400)), s = arrowOf(R, px) || linesOf(R, px) || arcOf(R, px);
  if (s) return s.kind === 'arc' && Math.abs(s.sweep) >= 300 * DEG ? ellipseOf(R, A) || s : s; // most of a circle is a circle
  // most of a closed shape, not quite closed, is that shape (an ellipse's gap can be wide against its narrow side)
  if (L > 1.9 * size && chord <= 0.35 * size) {
    const Q = resample(P, L / 150);
    return ellipseOf(Q, A) || polygonOf(Q, size, px);
  }
  return null;
}

// ---------------- helpers ----------------

/** The stroke's points, without repeats, and without the little wobble on the spot where the Pencil came down and
 * where it was held still (within r of where it ended): one point of each is kept. */
function points(raw, r) {
  const P = [];
  for (let i = 0; i + 1 < raw.length; i += 3) {
    const q = [raw[i], raw[i + 1]];
    if (!P.length || dist(q, P[P.length - 1]) > 1e-3) P.push(q);
  }
  let j = P.length - 1;
  while (j > 0 && dist(P[j - 1], P[P.length - 1]) <= r) j--;
  if (j < P.length - 1) P.splice(j, P.length - 1 - j);
  j = 0;
  while (j < P.length - 2 && dist(P[j + 1], P[0]) <= r) j++;
  if (j > 0) P.splice(1, j);
  return P;
}
function bounds(P) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of P) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}
function length(P, a = 0, b = P.length - 1) {
  let L = 0;
  for (let i = a + 1; i <= b; i++) L += dist(P[i - 1], P[i]);
  return L;
}
/** The path as points `step` apart along it. */
function resample(P, step) {
  const out = [P[0]];
  let prev = P[0], acc = 0;
  for (let i = 1; i < P.length; i++) {
    const cur = P[i];
    let d = dist(prev, cur);
    while (acc + d >= step) {
      const q = lerp(prev, cur, (step - acc) / d);
      out.push(q);
      prev = q;
      d = dist(prev, cur);
      acc = 0;
    }
    acc += d;
    prev = cur;
  }
  if (acc > 0.3 * step || out.length < 2) out.push(P[P.length - 1]);
  else out[out.length - 1] = P[P.length - 1];
  return out;
}
/** A closed path started again from its straightest point, so that no corner sits at its ends, where corners can't be found. */
function cycle(R) {
  const n = R.length - 1; // R[n] is where the path came back to R[0]
  if (n < 2 * W + 2) return R;
  const at = (i) => R[((i % n) + n) % n];
  let best = 0, most = -1;
  for (let i = 0; i < n; i++) { const d = dist(at(i - W), at(i + W)); if (d > most) { most = d; best = i; } }
  const out = [];
  for (let i = 0; i <= n; i++) out.push(at(best + i));
  return out;
}
/** Furthest any point between a and b strays from the straight line joining them. */
function deviation(P, a, b) {
  const A = P[a], B = P[b], dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy) || 1e-9;
  let m = 0;
  for (let i = a + 1; i < b; i++) m = Math.max(m, Math.abs((P[i][0] - A[0]) * dy - (P[i][1] - A[1]) * dx) / L);
  return m;
}
/** Is P from a to b straight: within `share` of its length, or a few pixels for a short one, of a straight line? */
function straight(P, a, b, px, share) {
  return deviation(P, a, b) <= Math.max(share * dist(P[a], P[b]), 2.5 * px);
}
function turn(R, i, m) { // how far the path turns at point i, 0 to pi
  const a = R[Math.max(0, i - m)], b = R[i], c = R[Math.min(R.length - 1, i + m)];
  const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
}

/**
 * Corners of a resampled path (ShortStraw, Wolin et al. 2008): where the distance between the points W before and W
 * after ("the straw") is shortest, then corners added where a stretch between corners isn't straight, and dropped
 * where the stretch on both sides of one is. Returns indices into R, starting at 0 and ending at the last point.
 */
function corners(R) {
  const n = R.length, straw = new Float64Array(n).fill(Infinity);
  for (let i = W; i < n - W; i++) straw[i] = dist(R[i - W], R[i + W]);
  const inner = Array.from(straw.subarray(W, Math.max(W, n - W))).sort((p, q) => p - q);
  const t = inner.length ? inner[inner.length >> 1] * 0.95 : 0;
  const C = [0];
  for (let i = W; i < n - W; i++) {
    if (straw[i] >= t) continue;
    let best = i;
    for (; i < n - W && straw[i] < t; i++) if (straw[i] < straw[best]) best = i;
    C.push(best);
  }
  if (C[C.length - 1] !== n - 1) C.push(n - 1);
  const line = (a, b) => b - a < 2 || dist(R[a], R[b]) > 0.95 * length(R, a, b);
  for (let i = 1, guard = 0; i < C.length && guard < 300; guard++) {
    if (line(C[i - 1], C[i])) { i++; continue; }
    const q = (C[i] - C[i - 1]) / 4;
    let c = -1;
    for (let j = Math.ceil(C[i - 1] + q); j <= Math.floor(C[i] - q); j++) if (c < 0 || straw[j] < straw[c]) c = j;
    if (c > C[i - 1] && c < C[i]) C.splice(i, 0, c); else i++;
  }
  for (let i = 1; i < C.length - 1; i++) if (line(C[i - 1], C[i + 1])) C.splice(i--, 1);
  return { C, t };
}

/** The straight line through the points Q (their middle part: hands round corners off), as { c, u }: a point on it and its direction, along Q. */
function fitLine(Q) {
  const n = Q.length, cut = n > 8 ? Math.floor(n * 0.15) : 0, S = Q.slice(cut, n - cut);
  let mx = 0, my = 0;
  for (const p of S) { mx += p[0]; my += p[1]; }
  mx /= S.length; my /= S.length;
  let xx = 0, xy = 0, yy = 0;
  for (const p of S) { const dx = p[0] - mx, dy = p[1] - my; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
  let ang = 0.5 * Math.atan2(2 * xy, xx - yy);
  if (Math.cos(ang) * (Q[n - 1][0] - Q[0][0]) + Math.sin(ang) * (Q[n - 1][1] - Q[0][1]) < 0) ang += Math.PI;
  if (ang > Math.PI) ang -= 2 * Math.PI;
  ang = snapAngle(ang);
  return { c: [mx, my], u: [Math.cos(ang), Math.sin(ang)] };
}
function intersect(L1, L2) {
  const den = L1.u[0] * L2.u[1] - L1.u[1] * L2.u[0];
  if (Math.abs(den) < Math.sin(10 * DEG)) return null; // (nearly) parallel
  const wx = L2.c[0] - L1.c[0], wy = L2.c[1] - L1.c[1], s = (wx * L2.u[1] - wy * L2.u[0]) / den;
  return [L1.c[0] + s * L1.u[0], L1.c[1] + s * L1.u[1]];
}
function project(L, p) {
  const s = (p[0] - L.c[0]) * L.u[0] + (p[1] - L.c[1]) * L.u[1];
  return [L.c[0] + s * L.u[0], L.c[1] + s * L.u[1]];
}

/** The circle closest to the points Q (least squares, Kasa), as { c, r }. */
function fitCircle(Q) {
  let mx = 0, my = 0;
  for (const p of Q) { mx += p[0]; my += p[1]; }
  mx /= Q.length; my /= Q.length;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0, zz = 0;
  for (const p of Q) {
    const x = p[0] - mx, y = p[1] - my, z = x * x + y * y;
    xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z; zz += z;
  }
  const det = xx * yy - xy * xy;
  if (!(Math.abs(det) > 1e-9)) return null;
  const D = (yz * xy - xz * yy) / det, E = (xz * xy - yz * xx) / det, F = -zz / Q.length;
  const cx = -D / 2, cy = -E / 2, r2 = cx * cx + cy * cy - F;
  return r2 > 0 ? { c: [cx + mx, cy + my], r: Math.sqrt(r2) } : null;
}

// ---------------- open shapes ----------------

/** A line or an arc, then a head drawn back from its tip: an arrow. R: the path resampled. */
function arrowOf(R, px) {
  const n = R.length;
  if (n < 12) return null;
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + dist(R[i - 1], R[i]));
  // The tip is where the path turns sharply back on itself: try each such place, first to last.
  for (let i = 2; i < n - 2; i++) {
    if (turn(R, i, 2) < 110 * DEG) continue;
    let t = i;
    while (t + 1 < n - 2 && turn(R, t + 1, 2) >= turn(R, t, 2)) t++;
    while (i + 1 < n - 2 && turn(R, i + 1, 2) >= 110 * DEG) i++;
    // the very tip: the point nearby that reaches furthest the way the line was going
    const o = R[Math.max(0, t - 4)], ux = R[t][0] - o[0], uy = R[t][1] - o[1];
    for (let j = t, best = -Infinity; j <= Math.min(n - 3, t + 4); j++) {
      const f = (R[j][0] - o[0]) * ux + (R[j][1] - o[1]) * uy;
      if (f > best) { best = f; t = j; }
    }
    if (cum[n - 1] - cum[t] > 1.5 * cum[t]) break; // more left to go than came before: no arrowhead
    const arrow = arrowAt(R, t, cum, px);
    if (arrow) return arrow;
  }
  return null;
}
function arrowAt(R, t, cum, px) {
  const body = R.slice(0, t + 1), head = R.slice(t), T = R[t], bodyLen = cum[t];
  let reach = 0;
  for (const q of head) reach = Math.max(reach, dist(q, T));
  if (reach < Math.max(0.06 * bodyLen, 5 * px) || reach > 0.6 * bodyLen) return null;
  // the line itself: straight, or an arc
  let shaft, tip, ang, curved = false;
  if (straight(body, 0, t, px, 0.07) && bodyLen < 1.25 * dist(R[0], T)) {
    ({ b: tip } = lineShape(R[0], T));
    ang = Math.atan2(tip[1] - R[0][1], tip[0] - R[0][0]);
    shaft = [...R[0], ...tip];
  } else {
    const arc = arcOf(body, px);
    if (!arc) return null;
    const end = arc.t0 + arc.sweep, dir = Math.sign(arc.sweep);
    shaft = arc.pts;
    tip = [shaft[shaft.length - 2], shaft[shaft.length - 1]];
    ang = Math.atan2(dir * Math.cos(end), -dir * Math.sin(end)); // along the arc as it was drawn
    curved = true;
  }
  // the head: everything after the tip lies back from it, and spreads out to the side
  const u = [Math.cos(ang), Math.sin(ang)];
  let side = 0;
  for (const q of head) {
    const dx = q[0] - T[0], dy = q[1] - T[1], d = Math.hypot(dx, dy);
    if (dx * u[0] + dy * u[1] > 0.35 * d + Math.max(3 * px, 0.04 * bodyLen)) return null; // it goes on past the tip
    side = Math.max(side, Math.abs(dx * u[1] - dy * u[0]));
  }
  if (side < 0.25 * reach) return null; // straight back along the line: not a head
  const h = clamp(reach, 4 * px, 0.5 * bodyLen);
  return { kind: 'arrow', name: curved ? 'Curved arrow' : 'Arrow', a: R[0], b: tip, head: h, curved, pts: [...shaft, ...barbs(tip, ang, h)] };
}

/** Two to eight straight lines joined end to end. */
function linesOf(R, px) {
  let { C } = corners(R);
  const n = R.length, cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + dist(R[i - 1], R[i]));
  const hook = Math.max(0.1 * cum[n - 1], 8 * px); // the Pencil landing or lifting can leave a little hook: not a line of its own
  if (C.length > 2 && cum[C[1]] - cum[C[0]] < hook) C = C.slice(1);
  if (C.length > 2 && cum[C[C.length - 1]] - cum[C[C.length - 2]] < hook) C = C.slice(0, -1);
  const m = C.length - 1;
  if (m < 1 || m > 8) return null;
  for (let i = 0; i < m; i++) if (!straight(R, C[i], C[i + 1], px, 0.08)) return null;
  if (m === 1) return lineShape(R[C[0]], R[C[1]]);
  const lines = [];
  for (let i = 0; i < m; i++) lines.push(fitLine(R.slice(C[i], C[i + 1] + 1)));
  const V = [project(lines[0], R[C[0]])];
  for (let i = 1; i < m; i++) {
    if (Math.abs(lines[i - 1].u[0] * lines[i].u[1] - lines[i - 1].u[1] * lines[i].u[0]) < Math.sin(30 * DEG) && lines[i - 1].u[0] * lines[i].u[0] + lines[i - 1].u[1] * lines[i].u[1] > 0) return null; // a gentle bend: a curve
    const v = intersect(lines[i - 1], lines[i]);
    if (!v || dist(v, R[C[i]]) > 0.3 * Math.min(cum[C[i]] - cum[C[i - 1]], cum[C[i + 1]] - cum[C[i]])) return null;
    V.push(v);
  }
  V.push(project(lines[m - 1], R[C[m]]));
  return { kind: 'lines', name: 'Joined lines', pts: V.flat() };
}

/** A part of a circle, drawn one way round. */
function arcOf(R, px) {
  const f = fitCircle(R);
  if (!f) return null;
  const { c, r } = f;
  let err = 0, worst = 0;
  for (const p of R) { const e = Math.abs(dist(p, c) - r); err += e; worst = Math.max(worst, e); }
  err /= R.length;
  if (err > Math.max(0.05 * r, 1.5 * px) || worst > Math.max(0.15 * r, 4 * px)) return null;
  let sweep = 0, both = 0, prev = Math.atan2(R[0][1] - c[1], R[0][0] - c[0]);
  for (let i = 1; i < R.length; i++) {
    const a = Math.atan2(R[i][1] - c[1], R[i][0] - c[0]);
    let d = a - prev;
    if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
    sweep += d;
    both += Math.abs(d);
    prev = a;
  }
  if (both > 1.15 * Math.abs(sweep) + 0.1) return null; // it doubles back
  if (Math.abs(sweep) < 30 * DEG || Math.abs(sweep) > 340 * DEG) return null;
  const t0 = Math.atan2(R[0][1] - c[1], R[0][0] - c[0]), k = Math.max(8, Math.ceil(Math.abs(sweep) / (3 * DEG))), pts = [];
  for (let i = 0; i <= k; i++) { const a = t0 + (sweep * i) / k; pts.push(c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)); }
  return { kind: 'arc', name: 'Arc', pts, t0, sweep };
}

// ---------------- closed shapes ----------------

/** Three to six straight sides. A rectangle (all corners near right angles) is made exactly square-cornered. */
function polygonOf(R, size, px) {
  const n = R.length;
  if (n < 12) return null;
  const { C } = corners(R);
  let K = C.slice(0, -1); // the end is where the start is (or near it)
  // the start is a corner only if the path turns there, from the end's direction into the start's
  const e = R[n - 1 - W], f = R[W], ex = R[n - 1][0] - e[0], ey = R[n - 1][1] - e[1], sx = f[0] - R[0][0], sy = f[1] - R[0][1];
  if (K.length > 1 && Math.abs(Math.atan2(ex * sy - ey * sx, ex * sx + ey * sy)) < 35 * DEG) K.shift();
  const sides = () => K.map((a, i) => {
    const b = K[(i + 1) % K.length];
    return b > a ? R.slice(a, b + 1) : R.slice(a).concat(R.slice(1, b + 1)); // the last side runs on through the start
  });
  // Merge a tiny side (a wobble at a corner) into the next, and two sides that run on the same way into one.
  const way = (Q) => { const dx = Q[Q.length - 1][0] - Q[0][0], dy = Q[Q.length - 1][1] - Q[0][1], d = Math.hypot(dx, dy) || 1; return [dx / d, dy / d, d]; };
  for (let again = true; again && K.length > 3;) {
    again = false;
    const S = sides();
    for (let i = 0; i < S.length; i++) {
      const a = way(S[i]), b = way(S[(i + 1) % S.length]);
      if (a[2] < 0.05 * size || a[0] * b[0] + a[1] * b[1] > Math.cos(15 * DEG)) { K.splice((i + 1) % K.length, 1); again = true; break; }
    }
  }
  const S = sides();
  const m = K.length;
  if (m < 3 || m > 6) return null;
  for (const Q of S) if (!straight(Q, 0, Q.length - 1, px, 0.08)) return null;
  const lines = S.map(fitLine);
  if (m === 4 && lines.every((L, i) => Math.abs(L.u[0] * lines[(i + 3) % 4].u[0] + L.u[1] * lines[(i + 3) % 4].u[1]) < Math.sin(12 * DEG))) {
    const rect = rectangleOf(S, lines);
    if (rect) return rect;
  }
  const V = [];
  for (let i = 0; i < m; i++) {
    const v = intersect(lines[(i + m - 1) % m], lines[i]);
    if (!v || dist(v, R[K[i]]) > 0.25 * size) return null;
    V.push(v);
  }
  V.push(V[0]);
  return { kind: 'polygon', name: POLYGONS[m - 3], pts: V.flat() };
}

function rectangleOf(S, lines) {
  // the turn of the rectangle: the sides' directions averaged, with angles four times over so all four sides agree
  let sx = 0, sy = 0;
  lines.forEach((L, i) => {
    const a = 4 * Math.atan2(L.u[1], L.u[0]), w = dist(S[i][0], S[i][S[i].length - 1]);
    sx += w * Math.cos(a);
    sy += w * Math.sin(a);
  });
  const th = snapAngle(Math.atan2(sy, sx) / 4), c = Math.cos(th), s = Math.sin(th);
  const us = [], vs = []; // where each side runs, across its own direction, from its middle part
  for (const Q of S) {
    const n = Q.length, cut = n > 8 ? Math.floor(n * 0.15) : 0, M = Q.slice(cut, n - cut);
    let mu = 0, mv = 0;
    for (const p of M) { mu += p[0] * c + p[1] * s; mv += p[1] * c - p[0] * s; }
    const dx = Q[n - 1][0] - Q[0][0], dy = Q[n - 1][1] - Q[0][1];
    if (Math.abs(dx * c + dy * s) > Math.abs(dy * c - dx * s)) vs.push(mv / M.length); else us.push(mu / M.length);
  }
  if (us.length !== 2 || vs.length !== 2) return null;
  let [u0, u1] = us.sort((p, q) => p - q), [v0, v1] = vs.sort((p, q) => p - q), name = 'Rectangle';
  const w = u1 - u0, h = v1 - v0;
  if (Math.abs(w - h) <= 0.1 * Math.max(w, h)) { // nearly square: square
    const e = (w + h) / 4, cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    [u0, u1, v0, v1] = [cu - e, cu + e, cv - e, cv + e];
    name = 'Square';
  }
  const at = (u, v) => [u * c - v * s, u * s + v * c];
  const V = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
  return { kind: 'rect', name, pts: [...V, V[0]].flat() };
}

/** A circle or an ellipse, starting where the stroke started (p0) and going the same way round. */
function ellipseOf(R, p0) {
  let mx = 0, my = 0;
  for (const p of R) { mx += p[0]; my += p[1]; }
  mx /= R.length; my /= R.length;
  let xx = 0, xy = 0, yy = 0;
  for (const p of R) { const dx = p[0] - mx, dy = p[1] - my; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
  let th = 0.5 * Math.atan2(2 * xy, xx - yy), c = Math.cos(th), s = Math.sin(th);
  // centre: midway across how far the points reach each way along the axes
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of R) { const u = p[0] * c + p[1] * s, v = p[1] * c - p[0] * s; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, cx = cu * c - cv * s, cy = cu * s + cv * c;
  // radii: the ellipse through the middle of the hand's wobble (least squares for 1/a^2 and 1/b^2)
  let s40 = 0, s22 = 0, s04 = 0, s20 = 0, s02 = 0;
  const local = R.map((p) => { const dx = p[0] - cx, dy = p[1] - cy; return [dx * c + dy * s, dy * c - dx * s]; });
  for (const [u, v] of local) { const u2 = u * u, v2 = v * v; s40 += u2 * u2; s22 += u2 * v2; s04 += v2 * v2; s20 += u2; s02 += v2; }
  const det = s40 * s04 - s22 * s22;
  if (!(Math.abs(det) > 1e-12)) return null;
  const A = (s20 * s04 - s02 * s22) / det, B = (s02 * s40 - s20 * s22) / det;
  if (!(A > 0 && B > 0)) return null;
  let a = 1 / Math.sqrt(A), b = 1 / Math.sqrt(B);
  let err = 0, worst = 0, wind = 0, prev = Math.atan2(local[0][1], local[0][0]);
  for (const [u, v] of local) {
    const e = Math.abs(Math.hypot(u / a, v / b) - 1), ang = Math.atan2(v, u);
    err += e;
    worst = Math.max(worst, e);
    let d = ang - prev;
    if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
    wind += d;
    prev = ang;
  }
  if (err / R.length > 0.09 || worst > 0.3 || Math.abs(wind) < 300 * DEG) return null;
  let name = 'Ellipse';
  if (Math.min(a, b) / Math.max(a, b) >= 0.85) { a = b = (a + b) / 2; th = 0; name = 'Circle'; } else {
    const q = Math.round(th / (90 * DEG)) * 90 * DEG; // level or upright when close, else the nearest 15 degrees when close
    th = Math.abs(th - q) <= 10 * DEG ? q : snapAngle(th);
  }
  c = Math.cos(th); s = Math.sin(th);
  const per = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))), k = clamp(Math.round(per / 4), 48, 240);
  const du = (p0[0] - cx) * c + (p0[1] - cy) * s, dv = (p0[1] - cy) * c - (p0[0] - cx) * s;
  const t0 = Math.atan2(dv / b, du / a), dir = wind < 0 ? -1 : 1, pts = [];
  for (let i = 0; i <= k; i++) {
    const t = t0 + (dir * 2 * Math.PI * i) / k, u = a * Math.cos(t), v = b * Math.sin(t);
    pts.push(cx + u * c - v * s, cy + u * s + v * c);
  }
  return { kind: 'ellipse', name, pts };
}

// ---------------- changing a shape afterwards ----------------
// A neat shape is kept as an ordinary stroke. What shape it is can be told from its points alone, since no hand draws
// one exactly, so nothing extra is stored: shapes can be moved, resized, copied and backed up like any stroke, and
// shapes made before they could be changed can be changed too.

const POLYGONS = ['Triangle', 'Four-sided shape', 'Pentagon', 'Hexagon'];
const LEAST = 8;    // note units (2 mm): nothing can be dragged smaller than this
const FLAT = 0.01;  // an arc always bulges by this share of its width at least, so it stays an arc
const PULL = 5;     // CSS px: this close to a neat position, a dragged corner goes to it

/**
 * The neat shape a finished stroke is, or null if it is handwriting. pts: its points [x, y, radius, ...].
 * Returns { kind, name, V }, V being the points that can be dragged (dragShape):
 *   line: its ends.  arrow: its tail and tip.  arc (or a curved arrow): its start, middle and end.
 *   lines, polygon, rect: its corners.  ellipse: the ends of its two axes, and then c, its centre.
 * An arrow also has head, the length of its barbs.
 */
export function shapeOf(pts) {
  const n = pts.length / 3, P = [];
  if (n < 2 || n > 260) return null;
  for (let i = 0; i < pts.length; i += 3) {
    if (Math.abs(pts[i + 2] - pts[2]) > 0.02) return null; // a shape is as wide all the way along
    P.push([pts[i], pts[i + 1]]);
  }
  const [x0, y0, x1, y1] = bounds(P), size = Math.hypot(x1 - x0, y1 - y0);
  const tol = 0.03 + 3e-4 * size; // copied strokes are rounded to 1/100 of a unit
  if (size < 0.9 * LEAST) return null; // a dot
  if (n === 2) return { kind: 'line', name: 'Line', V: P };
  const T = P[n - 2], b1 = P[n - 3], b2 = P[n - 1]; // an arrow ends: tip, barb, tip, barb
  if (n > 4 && dist(P[n - 4], T) <= tol && dist(b1, T) > tol && Math.abs(dist(b1, T) - dist(b2, T)) <= 2 * tol) {
    const head = dist(b1, T), body = P.slice(0, n - 3);
    if (body.length === 2) return { kind: 'arrow', name: 'Arrow', V: body, head };
    const V = arcPoints(body, tol);
    return V && { kind: 'arc', name: 'Curved arrow', V, head };
  }
  if (dist(P[0], P[n - 1]) <= tol) {
    if (n > 40) return ellipsePoints(P.slice(0, -1), tol);
    const V = P.slice(0, -1), m = V.length;
    if (m < 3 || m > 6 || !longSides(P)) return null;
    const square = m === 4 && dist(lerp(V[0], V[2], 0.5), lerp(V[1], V[3], 0.5)) <= tol && Math.abs(dist(V[0], V[2]) - dist(V[1], V[3])) <= 2 * tol;
    return square ? rectangle(V) : { kind: 'polygon', name: POLYGONS[m - 3], V };
  }
  const V = n > 8 ? arcPoints(P, tol) : null;
  if (V) return { kind: 'arc', name: 'Arc', V };
  return n < 10 && longSides(P) ? { kind: 'lines', name: 'Joined lines', V: P } : null;
}
const rectangle = (V) => {
  const w = dist(V[0], V[1]), h = dist(V[1], V[2]);
  return { kind: 'rect', name: Math.abs(w - h) <= 1e-3 * Math.max(w, h) + 0.02 ? 'Square' : 'Rectangle', V };
};
/** Written lines have their points close together; the corners of a shape are far apart. */
const longSides = (P) => P.every((p, i) => !i || dist(p, P[i - 1]) >= LEAST / 2);

/** The start, middle and end of the part of a circle that P runs along exactly, in even steps, or null. */
function arcPoints(P, tol) {
  const n = P.length, a = P[0], b = P[n - 1], C = circleThrough(a, P[n >> 1], b);
  if (!C) return null;
  const { c, r } = C, step = dist(P[2], P[1]);
  let sweep = 0;
  for (let i = 1; i < n; i++) {
    if (Math.abs(dist(P[i], c) - r) > tol) return null;
    if (i > 1 && i < n - 1 && Math.abs(dist(P[i], P[i - 1]) - step) > 2 * tol) return null; // (the ends may have been erased)
    sweep += angleAt(c, P[i - 1], P[i]);
  }
  if (Math.abs(sweep) > 350 * DEG) return null;
  const t = Math.atan2(a[1] - c[1], a[0] - c[0]) + sweep / 2;
  return [a, [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)], b];
}
/** The angle at c from p to q, -pi to pi. */
const angleAt = (c, p, q) => { const ux = p[0] - c[0], uy = p[1] - c[1], vx = q[0] - c[0], vy = q[1] - c[1]; return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); };
function circleThrough(a, m, b) {
  const x = m[0] - a[0], y = m[1] - a[1], u = b[0] - a[0], v = b[1] - a[1], d = 2 * (x * v - y * u);
  if (Math.abs(d) < 1e-6 * (x * x + y * y + u * u + v * v)) return null; // in a straight line
  const p = x * x + y * y, q = u * u + v * v, cx = (v * p - y * q) / d, cy = (x * q - u * p) / d;
  return { c: [a[0] + cx, a[1] + cy], r: Math.hypot(cx, cy) };
}

/** An ellipse that the closed path P (its first point left out at the end) goes round exactly, in even steps, or null. */
function ellipsePoints(P, tol) {
  const n = P.length;
  let cx = 0, cy = 0, ax = 0, ay = 0, bx = 0, by = 0;
  for (const p of P) { cx += p[0] / n; cy += p[1] / n; }
  P.forEach((p, i) => { // P[i] = centre + A cos t + B sin t
    const t = (2 * Math.PI * i) / n, c = (2 * Math.cos(t)) / n, s = (2 * Math.sin(t)) / n;
    ax += (p[0] - cx) * c; ay += (p[1] - cy) * c; bx += (p[0] - cx) * s; by += (p[1] - cy) * s;
  });
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n, c = Math.cos(t), s = Math.sin(t);
    if (Math.hypot(cx + ax * c + bx * s - P[i][0], cy + ay * c + by * s - P[i][1]) > tol) return null;
  }
  // its axes: where A cos t + B sin t is longest and shortest
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by), round = Math.abs(la - lb) <= 2 * tol && Math.abs(ax * bx + ay * by) <= 2 * tol * Math.max(la, lb);
  const t = round ? 0 : 0.5 * Math.atan2(2 * (ax * bx + ay * by), la * la - lb * lb), c = Math.cos(t), s = Math.sin(t);
  const u = [ax * c + bx * s, ay * c + by * s], v = [bx * c - ax * s, by * c - ay * s];
  return ellipse([cx, cy], u, v, t);
}
/** An ellipse with centre c and half axes u and v; it is drawn from the point c + u cos t - v sin t. */
function ellipse(c, u, v, t) {
  const a = Math.hypot(...u), b = Math.hypot(...v), round = Math.abs(a - b) <= 0.05 + 1e-3 * Math.max(a, b);
  return { kind: 'ellipse', name: round ? 'Circle' : 'Ellipse', V: [[c[0] + u[0], c[1] + u[1]], [c[0] + v[0], c[1] + v[1]], [c[0] - u[0], c[1] - u[1]], [c[0] - v[0], c[1] - v[1]]], c, t };
}

const unit = (x, y) => { const d = Math.hypot(x, y) || 1; return [x / d, y / d]; };
const toward = (a, b) => unit(b[0] - a[0], b[1] - a[1]);
const plus = (p, u, d) => [p[0] + u[0] * d, p[1] + u[1] * d];

/**
 * For each point of shape g that can be dragged, the direction to put its dot in: away from the shape, and where the
 * next words are least likely to start (so not past an arrow's tip, nor under a boxed answer). was: the directions
 * so far, while it is being changed, so that the dots don't swap sides.
 */
export function outward(g, was) {
  const V = g.V, n = V.length, closed = g.kind === 'polygon' || g.kind === 'rect';
  if (g.kind === 'ellipse') return V.map((p) => toward(g.c, p));
  if (g.kind === 'arc') { const { c } = circleThrough(...V); return V.map((p) => toward(c, p)); }
  if (g.kind === 'line' || g.kind === 'arrow') { // to one side of it: above, or left if it is upright
    const u = toward(V[0], V[1]), q = was ? was[0] : [-1, -1.05], s = u[1] * q[0] - u[0] * q[1] < 0 ? -1 : 1, p = [u[1] * s, -u[0] * s];
    return [p, p];
  }
  if (g.kind === 'rect' && Math.abs(toward(V[0], V[1])[1] * toward(V[1], V[2])[1]) < 0.1) { // level: to its left and right
    const cx = (V[0][0] + V[2][0]) / 2;
    return V.map((p) => [p[0] < cx ? -1 : 1, 0]);
  }
  return V.map((p, i) => {
    const q = V[i - 1] || (closed ? V[n - 1] : null), w = V[i + 1] || (closed ? V[0] : null);
    if (!q || !w) return toward(q || w, p);
    const a = toward(p, q), b = toward(p, w), x = -a[0] - b[0], y = -a[1] - b[1];
    return Math.hypot(x, y) > 0.1 ? unit(x, y) : [a[1], -a[0]];
  });
}

/**
 * Shape g (from shapeOf) with its point i dragged to p; null if that is too small. px: one CSS pixel in note units.
 * The ends of lines and arrows keep to 15-degree steps, as when they are drawn. A box stays a box and a circle a
 * circle; the corners of other shapes go anywhere. Arcs follow their ends, and bend by their middle.
 */
export function dragShape(g, i, p, px = 1) {
  const V = g.V.slice(), n = V.length, near = (d, size) => d <= Math.min(PULL * px, 0.1 * size);
  if (g.kind === 'line' || g.kind === 'arrow') {
    const o = V[1 - i];
    if (dist(o, p) < LEAST) return null;
    V[i] = lineShape(o, p).b;
    return { ...g, V };
  }
  if (g.kind === 'arc') {
    const [a, m, b] = V, u = toward(a, b), L = dist(a, b), dx = m[0] - a[0], dy = m[1] - a[1];
    if (i === 1) {
      const mid = lerp(a, b, 0.5), d = (p[0] - mid[0]) * -u[1] + (p[1] - mid[1]) * u[0], least = Math.max(FLAT * L, 0.2);
      V[1] = plus(mid, [-u[1], u[0]], Math.abs(d) < least ? (d < 0 ? -least : least) : d);
      return { ...g, V };
    }
    V[i] = p;
    if (dist(V[0], V[2]) < LEAST) return null;
    const w = toward(V[0], V[2]), f = dist(V[0], V[2]) / L, x = (dx * u[0] + dy * u[1]) * f, y = (dy * u[0] - dx * u[1]) * f; // the same bend, turned and resized
    V[1] = [V[0][0] + x * w[0] - y * w[1], V[0][1] + x * w[1] + y * w[0]];
    return { ...g, V };
  }
  if (g.kind === 'rect') {
    const j = (i + 2) % 4, o = V[j], e = toward(o, V[(j + 1) % 4]), f = toward(o, V[(j + 3) % 4]); // the corner opposite stays put
    let w = (p[0] - o[0]) * e[0] + (p[1] - o[1]) * e[1], h = (p[0] - o[0]) * f[0] + (p[1] - o[1]) * f[1];
    const a = Math.max(LEAST, Math.abs(w)), b = Math.max(LEAST, Math.abs(h)), sq = near(Math.abs(a - b), Math.max(a, b)) ? (a + b) / 2 : 0;
    w = (w < 0 ? -1 : 1) * (sq || a);
    h = (h < 0 ? -1 : 1) * (sq || b);
    V[(j + 1) % 4] = plus(o, e, w);
    V[(j + 3) % 4] = plus(o, f, h);
    V[i] = plus(plus(o, e, w), f, h);
    return rectangle(V);
  }
  if (g.kind === 'ellipse') return dragEllipse(g, i, p, near);
  const closed = g.kind === 'polygon', N = [V[i - 1] || (closed ? V[n - 1] : null), V[i + 1] || (closed ? V[0] : null)].filter(Boolean);
  V[i] = snapCorner(p, N, near);
  return N.some((q) => dist(q, V[i]) < LEAST) ? null : { ...g, V };
}
/** A corner at p, or right beside it where the sides to its neighbours N run exactly at multiples of 15 degrees. */
function snapCorner(p, N, near) {
  const L = [];
  for (const q of N) {
    const a = Math.atan2(p[1] - q[1], p[0] - q[0]), m = Math.round(a / STEP) * STEP, l = { c: q, u: [Math.cos(m), Math.sin(m)] };
    l.at = project(l, p);
    l.d = dist(l.at, p);
    if (Math.abs(a - m) <= SNAP && near(l.d, Infinity)) L.push(l);
  }
  if (L.length === 2) { const x = intersect(L[0], L[1]); if (x && near(dist(x, p) / 1.5, Infinity)) return x; }
  return L.length ? L.sort((k, l) => k.d - l.d)[0].at : p;
}
/** An axis of an ellipse follows p: it gets longer or shorter, and turns if p goes clearly to one side. */
function dragEllipse(g, i, p, near) {
  const { V, c, t } = g, s = i < 2 ? 1 : -1, w = [s * (p[0] - c[0]), s * (p[1] - c[1])], long = [dist(V[0], c), dist(V[1], c)], k = i % 2;
  const u = toward(c, V[0]), v = toward(c, V[1]), turn = Math.sign(u[0] * v[1] - u[1] * v[0]);
  if (g.name === 'Circle') { const r = Math.max(LEAST / 2, Math.hypot(...w)); return ellipse(c, plus([0, 0], u, r), plus([0, 0], v, r), t); }
  const own = k ? v : u, was = Math.atan2(own[1], own[0]);
  let a = Math.atan2(w[1], w[0]);
  if (own[0] * w[0] + own[1] * w[1] >= Math.cos(8 * DEG) * Math.hypot(...w)) a = was;
  else { const q = Math.round(a / (90 * DEG)) * 90 * DEG; a = Math.abs(a - q) <= 8 * DEG ? q : snapAngle(a); }
  let r = Math.max(LEAST / 2, w[0] * Math.cos(a) + w[1] * Math.sin(a));
  if (near(Math.abs(r - long[1 - k]), r)) r = long[1 - k];
  const d = [Math.cos(a), Math.sin(a)], e = k ? [d[1] * turn, -d[0] * turn] : [-d[1] * turn, d[0] * turn], o = long[1 - k]; // e: the other axis, still on the same side
  return k ? ellipse(c, plus([0, 0], e, o), plus([0, 0], d, r), t) : ellipse(c, plus([0, 0], d, r), plus([0, 0], e, o), t);
}

/** The path [x, y, ...] of shape g, made the same way as by recognize(). */
export function pathOf(g) {
  const V = g.V, out = [];
  if (g.kind === 'arrow') { const [a, b] = V; return [...a, ...b, ...barbs(b, Math.atan2(b[1] - a[1], b[0] - a[0]), Math.min(g.head, 0.5 * dist(a, b)))]; }
  if (g.kind === 'arc') {
    const { c, r } = circleThrough(...V), sweep = angleAt(c, V[0], V[1]) + angleAt(c, V[1], V[2]), t0 = Math.atan2(V[0][1] - c[1], V[0][0] - c[0]);
    const k = Math.max(8, Math.ceil(Math.abs(sweep) / (3 * DEG))), way = Math.sign(sweep), t1 = t0 + sweep;
    for (let i = 0; i <= k; i++) { const t = t0 + (sweep * i) / k; out.push(c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)); }
    if (g.head) out.push(...barbs(V[2], Math.atan2(way * Math.cos(t1), -way * Math.sin(t1)), Math.min(g.head, 0.5 * r * Math.abs(sweep))));
    return out;
  }
  if (g.kind === 'ellipse') {
    const c = g.c, u = [V[0][0] - c[0], V[0][1] - c[1]], v = [V[1][0] - c[0], V[1][1] - c[1]], a = Math.hypot(...u), b = Math.hypot(...v);
    const per = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))), k = clamp(Math.round(per / 4), 48, 240);
    for (let i = 0; i <= k; i++) { const t = (2 * Math.PI * i) / k - g.t, x = Math.cos(t), y = Math.sin(t); out.push(c[0] + u[0] * x + v[0] * y, c[1] + u[1] * x + v[1] * y); }
    return out;
  }
  return (g.kind === 'polygon' || g.kind === 'rect' ? [...V, V[0]] : V).flat();
}
