// fingers.js: what fingers do in a note. Fingers move the pages (sideways too, when zoomed in) with momentum, as in
// Safari; two fingers pinch to zoom; a quick tap with two fingers undoes and with three fingers redoes.
//
// The pages are moved here, not by Safari, because Safari can't be stopped once a scroll has started: a hand
// that slid a little as it came to rest would move the page under the Pencil (strokes turned into long lines)
// and Safari would cut the Pencil's strokes short (dots). A touch is taken to be the writing hand, and does
// nothing at all (no scrolling, no zooming, no taps, no buttons, no dragging the toolbar), if
//   - it lands while the Pencil is on the screen, or within half a second of it lifting,
//   - its contact is bigger than a fingertip, or
//   - the Pencil touches down while it is still there (a pinch it seemed to make is undone).
// Safari's own touch gestures are also switched off for every touch on the pages, and for the writing hand
// anywhere: when one of them starts (a press-and-hold menu, say), Safari cancels the touches on the screen, the
// Pencil's included, and the stroke being written stops there.

const SLOP = 10;          // px a finger moves before the page follows it
const PALM_SIZE = 95;     // px across: a bigger contact is part of a hand. An iPad reports contact size in steps of
                          // about 21 px: a fingertip is usually 42, 63 or 84 across (more when pressed harder), the
                          // side of a hand 104 or more.
const AFTER_PEN = 500;    // ms after the Pencil lifts during which a new touch counts as the hand
const PEN_GONE = 3000;    // ms without a word from a Pencil on the screen before it is taken to have lifted
const TAP_MS = 600;       // a two- or three-finger tap is over within this time,
const TAP_MOVE = 24;      // no finger moves more than this (px; while two are down, the page waits for this much too),
const TAP_LAND = 250;     // the fingers land within this time of each other (ms),
const TAP_SPREAD = [0, 0, 240, 330]; // and they are this close together (px) for 2 and 3 fingers (about 4.5 and 6 cm)
const PINCH = 0.15;       // two fingers zoom once the distance between them changes by this share (40 px at most),
const PINCH_PX = 16;      // and by at least this many px (TAP_MOVE while they may still be tapping)
const REST_MS = 400;      // a finger that hasn't moved for this long is resting (a thumb holding the iPad, say): it
                          // takes no part in moving the pages or zooming until it moves again
const DECEL = 0.998;      // share of momentum kept each millisecond (the same as iOS)

const sizeOf = (e) => Math.max(e.width || 0, e.height || 0);
const PRESSABLE = 'button, input, select, textarea, a, label';
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const div = (cls) => { const el = document.createElement('div'); el.className = cls; return el; };

export class Fingers {
  /**
   * root: the editor screen (every touch on it is checked). scroller: the element that scrolls.
   * onTap(n): an n-finger tap on the pages. onPen(): the Pencil touched down (anything a finger started stops).
   * onZoom(phase, scale, x, y): a pinch. 'start', then 'move' as the fingers move (scale: the distance between them
   * against when the pinch started; x, y: the point midway between them, client px), then 'end', or 'cancel' when
   * it turns out to be the writing hand.
   */
  constructor(root, scroller, { onTap, onPen, onZoom }) {
    this.root = root; this.s = scroller; this.onTap = onTap; this.onPen = onPen; this.onZoom = onZoom;
    this.touches = new Map(); // pointerId -> { x0, y0, x, y, t0, palm, page, moved, rx, ry, rt (where and when it last moved) }
    this.pens = new Map(); this.penAt = -1e9; this.penUpAt = -1e9; // pens: pointerId -> when it touched down
    this.drive = null; // the fingers moving the pages: { ids, cx, cy, left, top, lock, samples }
    this.pair = null;  // exactly two fingers on the pages, which may pinch: { ids, d0 }
    this.zoom = null;  // a pinch: { ids, d0, s, cx, cy }
    this.zoomRaf = 0;
    this.tap = null;   // the fingers that may be tapping: { t0, ids, max, dead, at }
    this.glideId = 0; this.lastUp = { palm: false, t: -1e9 };
    this.bar = div('scroll-bar');
    this.barX = div('scroll-bar x');
    root.append(this.bar, this.barX);
    root.addEventListener('pointerdown', this.on, true);
    root.addEventListener('pointermove', this.on, true);
    // Ends are heard on the window, so a finger lifted anywhere is never still "down" here.
    window.addEventListener('pointerup', this.on, true);
    window.addEventListener('pointercancel', this.on, true);
    root.addEventListener('click', this.onClick, true);
    root.addEventListener('touchstart', this.onTouch, { capture: true, passive: false });
    root.addEventListener('touchmove', this.onTouch, { capture: true, passive: false });
  }

  /** Is the Pencil on the screen? (A lost "up" can't block fingers for long.) */
  get penDown() { return this.pens.size > 0 && performance.now() - this.penAt < PEN_GONE; }

  on = (e) => {
    const now = performance.now();
    if (e.pointerType === 'pen') this.pen(e, now);
    else if (e.pointerType === 'touch') {
      if (e.type === 'pointerdown') this.down(e, now);
      else if (e.type === 'pointermove') this.move(e, now);
      else this.up(e, now);
    }
  };

  /**
   * Touch events come right after the pointer events above, in the same moment (touches have their own ids, so
   * "just landed" is how a touch event is matched to its pointer). Keeping their default stops Safari's own
   * gestures from starting: on the pages (the pages have none we want), and for the writing hand anywhere.
   */
  onTouch = (e) => {
    const now = performance.now(), start = e.type === 'touchstart';
    if (start && e.touches.length === e.changedTouches.length) this.forget(now);
    if (!e.cancelable) return;
    const tg = e.target, onPage = tg instanceof Element && this.s.contains(tg) && !tg.closest(PRESSABLE);
    if (onPage || (start && [...this.touches.values()].some((t) => t.palm && now - t.t0 < 50))) e.preventDefault();
  };

  /** Every touch on the screen has just landed, so any touch or Pencil still on record lost its "up": drop it. */
  forget(now) {
    let gone = false;
    for (const [id, t] of this.touches) {
      if (now - t.t0 < 50) continue;
      this.touches.delete(id);
      gone = true;
      if (this.tap && this.tap.ids.delete(id)) this.tap.dead = true;
    }
    for (const [id, t0] of this.pens) if (now - t0 >= 50) this.pens.delete(id);
    if (gone) { this.drive = null; this.regroup(); }
  }

  pen(e, now) {
    if (e.type === 'pointerdown') {
      this.pens.clear(); // there is one Pencil: if another is still on record, its "up" was lost
      this.pens.set(e.pointerId, now);
      this.penAt = now;
      this.stopGlide();
      this.drive = null;
      if (this.zoom) this.endZoom(true); // the "pinch" was the hand coming to rest to write: undo it
      this.pair = null;
      for (const t of this.touches.values()) t.palm = true; // whatever is already touching is the hand
      if (this.tap) this.tap.dead = true;
      if (this.onPen) this.onPen();
    } else if (e.type === 'pointermove') {
      if (e.buttons && this.pens.has(e.pointerId)) this.penAt = now; // touching, not hovering
    } else if (this.pens.delete(e.pointerId)) {
      this.penAt = this.penUpAt = now;
      this.lastUp = { palm: false, t: now };
    }
  }

  down(e, now) {
    this.stopGlide(); // a finger landing stops a glide, as in Safari
    const palm = this.penDown || now - this.penUpAt < AFTER_PEN || sizeOf(e) > PALM_SIZE;
    const page = this.s.contains(e.target) && !e.target.closest('.sel, .sel-bar');
    const x = e.clientX, y = e.clientY;
    this.touches.set(e.pointerId, { x0: x, y0: y, x, y, t0: now, palm, page, moved: false, rx: x, ry: y, rt: now });
    if (palm) e.stopPropagation(); // nothing else sees it: no toolbar drag, no selection move
    if (!page) return;
    let tp = this.tap;
    if (palm) { if (tp) tp.dead = true; return; } // a hand coming down during a tap: not a tap
    this.regroup();
    // A hand already resting doesn't stop a tap; neither do fingers left from an old one.
    if (!tp || now - tp.t0 > TAP_MS) tp = this.tap = { t0: now, ids: new Set(), max: 0, dead: false, at: [] };
    tp.ids.add(e.pointerId);
    tp.max = Math.max(tp.max, tp.ids.size);
    tp.at.push([e.clientX, e.clientY]);
    if (now - tp.t0 > TAP_LAND) tp.dead = true;
  }

  move(e, now) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX;
    t.y = e.clientY;
    if (!t.palm && sizeOf(e) > PALM_SIZE) { // a hand coming to rest can start small
      t.palm = true;
      if (t.page) this.regroup();
    }
    if (Math.hypot(t.x - t.rx, t.y - t.ry) > SLOP) { // moving, not resting
      const woke = now - t.rt > REST_MS;
      t.rx = t.x;
      t.ry = t.y;
      t.rt = now;
      if (woke && !t.palm && t.page) this.regroup();
    }
    const dx = t.x - t.x0, dy = t.y - t.y0;
    if (Math.hypot(dx, dy) > TAP_MOVE) t.moved = true;
    const tp = this.tap, inTap = !!(tp && tp.ids.has(e.pointerId));
    if (inTap && (t.palm || t.moved)) tp.dead = true;
    if (t.palm || !t.page) return;
    const tapping = inTap && !tp.dead && tp.ids.size > 1;
    // Pinching is worked out once a frame, when every finger has reported where it is: one finger's move alone would
    // put the point between them in the wrong place.
    if ((this.pair || this.zoom) && !this.zoomRaf) this.zoomRaf = requestAnimationFrame(this.zoomFrame);
    if (this.zoom) return;
    let d = this.drive;
    if (!d) { // the first finger to move far enough takes the page with it
      const slop = tapping ? TAP_MOVE : SLOP;
      if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
      t.rx = t.x; t.ry = t.y; t.rt = now; // it is moving, so not resting
      d = this.drive = this.anchor(this.pageFingers(), null);
      // A move clearly up or down (or sideways) stays that way until the fingers lift, as in Safari.
      const sideways = this.s.scrollWidth > this.s.clientWidth + 1;
      d.lock = !sideways || Math.abs(dy) > 2 * Math.abs(dx) ? 'y' : Math.abs(dx) > 2 * Math.abs(dy) ? 'x' : null;
      if (tp) tp.dead = true;
    }
    if (!d.ids.includes(e.pointerId)) return;
    const s = this.s, [cx, cy] = this.centre(d.ids);
    if (d.lock !== 'y') s.scrollLeft = d.left - (cx - d.cx);
    if (d.lock !== 'x') s.scrollTop = d.top - (cy - d.cy);
    d.samples.push([now, when(e, now), s.scrollLeft, s.scrollTop]);
    if (d.samples.length > 12) d.samples.shift();
    this.showBar();
  }

  up(e, now) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    this.touches.delete(e.pointerId);
    this.lastUp = { palm: t.palm, t: now };
    if (t.page && !t.palm) {
      const d = this.drive;
      this.regroup(); // the fingers still down carry on from where they are
      if (d && !this.drive && e.type === 'pointerup') this.glide(velocity(d.samples, now, when(e, now)));
    }
    const tp = this.tap;
    if (!tp || !tp.ids.delete(e.pointerId)) return;
    if (t.moved || t.palm || e.type === 'pointercancel') tp.dead = true;
    if (tp.ids.size) return;
    this.tap = null;
    if (tp.dead || (tp.max !== 2 && tp.max !== 3) || now - tp.t0 > TAP_MS || this.penDown) return;
    let spread = 0;
    for (const a of tp.at) for (const b of tp.at) spread = Math.max(spread, Math.hypot(a[0] - b[0], a[1] - b[1]));
    if (spread <= TAP_SPREAD[tp.max] && this.onTap) this.onTap(tp.max);
  }

  // ---- moving and zooming ----
  /** The fingers on the pages that may move them or zoom: not the hand, and not resting. */
  pageFingers() {
    const ids = [], now = performance.now();
    for (const [id, t] of this.touches) if (!t.palm && t.page && now - t.rt <= REST_MS) ids.push(id);
    return ids;
  }
  centre(ids) {
    let x = 0, y = 0;
    for (const id of ids) { const t = this.touches.get(id); x += t.x; y += t.y; }
    return [x / ids.length, y / ids.length];
  }
  spread(ids) { const a = this.touches.get(ids[0]), b = this.touches.get(ids[1]); return Math.hypot(a.x - b.x, a.y - b.y); }
  /** The pages follow the point midway between the fingers ids from here on. */
  anchor(ids, d) {
    const [cx, cy] = this.centre(ids);
    return { ids, cx, cy, left: this.s.scrollLeft, top: this.s.scrollTop, lock: d ? d.lock : null, samples: d ? d.samples : [] };
  }
  /** The fingers on the pages changed: a pinch ends, and the fingers still down carry on moving the pages. */
  regroup() {
    cancelAnimationFrame(this.zoomRaf);
    this.zoomRaf = 0;
    if (this.zoom) this.endZoom(false);
    const ids = this.pageFingers();
    this.pair = ids.length === 2 ? { ids, d0: this.spread(ids) } : null;
    if (this.drive) this.drive = ids.length ? this.anchor(ids, this.drive) : null;
  }
  zoomFrame = () => {
    this.zoomRaf = 0;
    if (this.zoom) { this.moveZoom(); return; }
    const P = this.pair, tp = this.tap, now = performance.now();
    if (!P || this.penDown || P.ids.some((id) => now - this.touches.get(id).rt > REST_MS)) return; // one is resting
    const tapping = !!(tp && !tp.dead && P.ids.every((id) => tp.ids.has(id)));
    if (Math.abs(this.spread(P.ids) - P.d0) > Math.max(tapping ? TAP_MOVE : PINCH_PX, Math.min(PINCH * P.d0, 40))) this.startZoom(P.ids);
  };
  startZoom(ids) {
    const [cx, cy] = this.centre(ids);
    this.zoom = { ids, d0: this.spread(ids), s: 1, cx, cy };
    this.drive = null; // the pinch moves the pages itself
    if (this.tap) this.tap.dead = true;
    if (this.onZoom) this.onZoom('start', 1, cx, cy);
  }
  moveZoom() {
    const Z = this.zoom;
    [Z.cx, Z.cy] = this.centre(Z.ids);
    Z.s = this.spread(Z.ids) / Z.d0;
    if (this.onZoom) this.onZoom('move', Z.s, Z.cx, Z.cy);
  }
  endZoom(cancel) {
    const Z = this.zoom;
    this.zoom = null;
    // a finger left down moves the pages once it has moved on from here
    for (const t of this.touches.values()) { t.x0 = t.x; t.y0 = t.y; }
    if (this.onZoom) this.onZoom(cancel ? 'cancel' : 'end', Z.s, Z.cx, Z.cy);
  }

  /** A click made by the writing hand (on a toolbar button, say) is thrown away. */
  onClick = (e) => {
    if (this.lastUp.palm && performance.now() - this.lastUp.t < 800) { e.preventDefault(); e.stopPropagation(); }
  };

  /** Keep the pages moving after a flick, slowing down as Safari does. v: [x, y] scroll px per ms. */
  glide([vx, vy]) {
    vx = clamp(vx, -8, 8);
    vy = clamp(vy, -8, 8);
    if (Math.hypot(vx, vy) < 0.15) return;
    const s = this.s, mx = s.scrollWidth - s.clientWidth, my = s.scrollHeight - s.clientHeight;
    let last = performance.now(), x = s.scrollLeft, y = s.scrollTop;
    const step = (now) => {
      const dt = Math.min(34, now - last), f = Math.pow(DECEL, dt);
      last = now;
      vx *= f;
      vy *= f;
      x = clamp(x + vx * dt, 0, mx);
      y = clamp(y + vy * dt, 0, my);
      if (x <= 0 || x >= mx) vx = 0; // stopped by an edge
      if (y <= 0 || y >= my) vy = 0;
      s.scrollLeft = x;
      s.scrollTop = y;
      this.showBar();
      if (Math.hypot(vx, vy) < 0.02) { this.glideId = 0; return; }
      this.glideId = requestAnimationFrame(step);
    };
    this.glideId = requestAnimationFrame(step);
  }
  stopGlide() { if (this.glideId) cancelAnimationFrame(this.glideId); this.glideId = 0; }

  /** Thin scroll indicators while the pages move, like Safari's. */
  showBar() {
    const s = this.s, r = s.getBoundingClientRect(), H = s.clientHeight, W = s.clientWidth;
    if (s.scrollHeight > H + 1) {
      const total = s.scrollHeight, pad = parseFloat(getComputedStyle(s).paddingTop) - 16, track = H - pad - 12;
      const len = Math.max(36, (track * H) / total), y = pad + ((track - len) * s.scrollTop) / (total - H);
      this.bar.style.height = len + 'px';
      this.bar.style.transform = `translateY(${r.top + y}px)`;
      this.bar.classList.add('show');
    }
    if (s.scrollWidth > W + 1) {
      const total = s.scrollWidth, track = W - 24, len = Math.max(36, (track * W) / total), x = 12 + ((track - len) * s.scrollLeft) / (total - W);
      this.barX.style.width = len + 'px';
      this.barX.style.transform = `translateX(${r.left + x}px)`;
      this.barX.classList.add('show');
    }
    clearTimeout(this.barTimer);
    this.barTimer = setTimeout(() => { this.bar.classList.remove('show'); this.barX.classList.remove('show'); }, 700);
  }

  destroy() {
    this.stopGlide();
    cancelAnimationFrame(this.zoomRaf);
    clearTimeout(this.barTimer);
    this.root.removeEventListener('pointerdown', this.on, true);
    this.root.removeEventListener('pointermove', this.on, true);
    window.removeEventListener('pointerup', this.on, true);
    window.removeEventListener('pointercancel', this.on, true);
    this.root.removeEventListener('click', this.onClick, true);
    this.root.removeEventListener('touchstart', this.onTouch, true);
    this.root.removeEventListener('touchmove', this.onTouch, true);
  }
}

/** When an event happened, by its own timestamp; the handling time `now` if the timestamp looks wrong. */
function when(e, now) {
  const t = e.timeStamp;
  return t > 0 && t <= now && now - t < 500 ? t : now;
}

/** Scroll speed over the last 100 ms of finger movement ([x, y] px per ms); 0 if the fingers stopped before lifting.
 *  samples: [handled, happened, left, top]. Timed by when the events happened first: if the app was busy (drawing
 *  tiles, say) as the finger lifted, the lift is handled late and would make a flick look like a finger that stopped.
 *  Then by when they were handled, so it glides at least whenever it did before. */
function velocity(samples, now, at) {
  const speed = (i, t) => {
    const recent = samples.filter((s) => t - s[i] < 100);
    if (recent.length < 2 || t - recent[recent.length - 1][i] > 50) return null;
    const a = recent[0], b = recent[recent.length - 1], dt = b[i] - a[i];
    return dt > 0 ? [(b[2] - a[2]) / dt, (b[3] - a[3]) / dt] : null;
  };
  return speed(1, at) || speed(0, now) || [0, 0];
}
