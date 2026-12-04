// fingers.js: what fingers do in a note. One finger scrolls the pages (with momentum, as in Safari); a quick tap
// with two fingers undoes and with three fingers redoes.
//
// The pages are scrolled here, not by Safari, because Safari can't be stopped once a scroll has started: a hand
// that slid a little as it came to rest would move the page under the Pencil (strokes turned into long lines)
// and Safari would cut the Pencil's strokes short (dots). A touch is taken to be the writing hand, and does
// nothing at all (no scrolling, no taps, no buttons, no dragging the toolbar), if
//   - it lands while the Pencil is on the screen, or within half a second of it lifting,
//   - its contact is bigger than a fingertip, or
//   - the Pencil touches down while it is still there.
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
const DECEL = 0.998;      // share of momentum kept each millisecond (the same as iOS)

const sizeOf = (e) => Math.max(e.width || 0, e.height || 0);
const PRESSABLE = 'button, input, select, textarea, a, label';

export class Fingers {
  /**
   * root: the editor screen (every touch on it is checked). scroller: the element that scrolls.
   * onTap(n): an n-finger tap on the pages. onPen(): the Pencil touched down (anything a finger started stops).
   */
  constructor(root, scroller, { onTap, onPen }) {
    this.root = root; this.s = scroller; this.onTap = onTap; this.onPen = onPen;
    this.touches = new Map(); // pointerId -> { x0, y0, y, t0, palm, page, moved }
    this.pens = new Map(); this.penAt = -1e9; this.penUpAt = -1e9; // pens: pointerId -> when it touched down
    this.drive = null; // the finger the page follows: { id, y, top, samples }
    this.tap = null;   // the fingers that may be tapping: { t0, ids, max, dead, at }
    this.glideId = 0; this.lastUp = { palm: false, t: -1e9 };
    this.bar = document.createElement('div');
    this.bar.className = 'scroll-bar';
    root.append(this.bar);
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
    for (const [id, t] of this.touches) {
      if (now - t.t0 < 50) continue;
      this.touches.delete(id);
      if (this.drive && this.drive.id === id) this.drive = null;
      if (this.tap && this.tap.ids.delete(id)) this.tap.dead = true;
    }
    for (const [id, t0] of this.pens) if (now - t0 >= 50) this.pens.delete(id);
  }

  pen(e, now) {
    if (e.type === 'pointerdown') {
      this.pens.clear(); // there is one Pencil: if another is still on record, its "up" was lost
      this.pens.set(e.pointerId, now);
      this.penAt = now;
      this.stopGlide();
      this.drive = null;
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
    this.touches.set(e.pointerId, { x0: e.clientX, y0: e.clientY, y: e.clientY, t0: now, palm, page, moved: false });
    if (palm) e.stopPropagation(); // nothing else sees it: no toolbar drag, no selection move
    if (!page) return;
    let tp = this.tap;
    if (palm) { if (tp) tp.dead = true; return; } // a hand coming down during a tap: not a tap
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
    t.y = e.clientY;
    if (!t.palm && sizeOf(e) > PALM_SIZE) { // a hand coming to rest can start small
      t.palm = true;
      if (this.drive && this.drive.id === e.pointerId) this.drive = null;
    }
    const dx = e.clientX - t.x0, dy = e.clientY - t.y0;
    if (Math.hypot(dx, dy) > TAP_MOVE) t.moved = true;
    const tp = this.tap, inTap = !!(tp && tp.ids.has(e.pointerId));
    if (inTap && (t.palm || t.moved)) tp.dead = true;
    if (t.palm || !t.page) return;
    let d = this.drive;
    if (!d) { // the first finger to move far enough takes the page with it
      const slop = inTap && !tp.dead && tp.ids.size > 1 ? TAP_MOVE : SLOP;
      if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
      d = this.drive = { id: e.pointerId, y: e.clientY, top: this.s.scrollTop, samples: [] };
      if (tp) tp.dead = true;
    }
    if (d.id !== e.pointerId) return;
    this.s.scrollTop = d.top - (e.clientY - d.y);
    d.samples.push([now, e.clientY]);
    if (d.samples.length > 12) d.samples.shift();
    this.showBar();
  }

  up(e, now) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    this.touches.delete(e.pointerId);
    this.lastUp = { palm: t.palm, t: now };
    const d = this.drive;
    if (d && d.id === e.pointerId) {
      this.drive = null;
      for (const [id, o] of this.touches) { // another finger still down carries on from where it is
        if (o.palm || !o.page) continue;
        this.drive = { id, y: o.y, top: this.s.scrollTop, samples: [] };
        break;
      }
      if (!this.drive && e.type === 'pointerup') this.glide(velocity(d.samples, now));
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

  /** A click made by the writing hand (on a toolbar button, say) is thrown away. */
  onClick = (e) => {
    if (this.lastUp.palm && performance.now() - this.lastUp.t < 800) { e.preventDefault(); e.stopPropagation(); }
  };

  /** Keep the page moving after a flick, slowing down as Safari does. v: px per ms (positive: finger moved down). */
  glide(v) {
    v = Math.max(-8, Math.min(8, v));
    if (Math.abs(v) < 0.15) return;
    let last = performance.now(), pos = this.s.scrollTop;
    const max = this.s.scrollHeight - this.s.clientHeight;
    const step = (now) => {
      const dt = Math.min(34, now - last);
      last = now;
      v *= Math.pow(DECEL, dt);
      pos = Math.max(0, Math.min(max, pos - v * dt));
      this.s.scrollTop = pos;
      this.showBar();
      if (Math.abs(v) < 0.02 || pos <= 0 || pos >= max) { this.glideId = 0; return; }
      this.glideId = requestAnimationFrame(step);
    };
    this.glideId = requestAnimationFrame(step);
  }
  stopGlide() { if (this.glideId) cancelAnimationFrame(this.glideId); this.glideId = 0; }

  /** A thin scroll indicator while the pages move, like Safari's. */
  showBar() {
    const s = this.s, H = s.clientHeight, total = s.scrollHeight, top = s.getBoundingClientRect().top;
    if (total <= H + 1) return;
    const pad = parseFloat(getComputedStyle(s).paddingTop) - 16, track = H - pad - 12;
    const len = Math.max(36, (track * H) / total), y = pad + ((track - len) * s.scrollTop) / (total - H);
    this.bar.style.height = len + 'px';
    this.bar.style.transform = `translateY(${top + y}px)`;
    this.bar.classList.add('show');
    clearTimeout(this.barTimer);
    this.barTimer = setTimeout(() => this.bar.classList.remove('show'), 700);
  }

  destroy() {
    this.stopGlide();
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

/** Finger speed over its last 100 ms of movement (px per ms); 0 if it stopped before lifting. */
function velocity(samples, now) {
  const recent = samples.filter(([t]) => now - t < 100);
  if (recent.length < 2 || now - recent[recent.length - 1][0] > 50) return 0;
  const [t0, y0] = recent[0], [t1, y1] = recent[recent.length - 1];
  return t1 > t0 ? (y1 - y0) / (t1 - t0) : 0;
}
