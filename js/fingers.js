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

const SLOP = 10;         // px a finger moves before the page follows it
const PALM_SIZE = 80;    // px across: a bigger contact is part of a hand, not a fingertip
const AFTER_PEN = 500;   // ms after the Pencil lifts during which a new touch counts as the hand
const TAP_MS = 450;      // a two- or three-finger tap is over within this time,
const TAP_MOVE = 14;     // no finger moves more than this (px),
const TAP_LAND = 200;    // the fingers land within this time of each other (ms),
const TAP_SIZE = 64;     // each contact is fingertip-sized (px across),
const TAP_SPREAD = [0, 0, 220, 300]; // the fingers are this close together (px) for 2 and 3 fingers,
const TAP_AFTER_PEN = 800; // and it starts this long after the Pencil last lifted (ms): a hand moving between lines isn't a tap
const DECEL = 0.998;     // share of momentum kept each millisecond (the same as iOS)

const sizeOf = (e) => Math.max(e.width || 0, e.height || 0);

export class Fingers {
  /**
   * root: the editor screen (every touch on it is checked). scroller: the element that scrolls.
   * onTap(n): an n-finger tap on the pages. onPen(): the Pencil touched down (anything a finger started stops).
   */
  constructor(root, scroller, { onTap, onPen }) {
    this.root = root; this.s = scroller; this.onTap = onTap; this.onPen = onPen;
    this.touches = new Map(); // pointerId -> { x0, y0, y, t0, palm, page, moved }
    this.pens = new Set(); this.penAt = -1e9; this.penUpAt = -1e9;
    this.drive = null; // the finger the page follows: { id, on, y, top, samples }
    this.tap = null; this.glideId = 0; this.lastUp = { palm: false, t: -1e9 };
    this.bar = document.createElement('div');
    this.bar.className = 'scroll-bar';
    root.append(this.bar);
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) root.addEventListener(t, this.on, true);
    root.addEventListener('click', this.onClick, true);
    // Belt and braces: touch-action: none already keeps Safari from scrolling the pages.
    scroller.addEventListener('touchmove', this.noScroll, { passive: false });
  }

  /** Is the Pencil on the screen? (A lost "up" can't block fingers for long.) */
  get penDown() { return this.pens.size > 0 && performance.now() - this.penAt < 1500; }
  /** Was this touch judged to be the writing hand? */
  isPalm(id) { const t = this.touches.get(id); return !!(t && t.palm); }

  on = (e) => {
    const now = performance.now();
    if (e.pointerType === 'pen') this.pen(e, now);
    else if (e.pointerType === 'touch') {
      if (e.type === 'pointerdown') this.down(e, now);
      else if (e.type === 'pointermove') this.move(e, now);
      else this.up(e, now);
    }
  };

  pen(e, now) {
    if (e.type === 'pointerdown') {
      this.pens.add(e.pointerId);
      this.penAt = now;
      this.stopGlide();
      this.drive = null;
      for (const t of this.touches.values()) t.palm = true; // whatever is already touching is the hand
      if (this.tap) this.tap.dead = true;
      if (this.onPen) this.onPen();
    } else if (e.type === 'pointermove') {
      if (e.buttons) this.penAt = now; // touching, not hovering
    } else {
      this.pens.delete(e.pointerId);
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
    if (!this.tap) this.tap = { t0: now, n: 0, max: 0, dead: false, at: [] };
    const tp = this.tap;
    tp.n++;
    tp.max = Math.max(tp.max, tp.n);
    tp.at.push([e.clientX, e.clientY]);
    if (palm || sizeOf(e) > TAP_SIZE || now - tp.t0 > TAP_LAND) tp.dead = true;
    if (!palm && !this.drive) this.drive = { id: e.pointerId, on: false };
  }

  move(e, now) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    t.y = e.clientY;
    const size = sizeOf(e);
    if (this.tap && t.page && size > TAP_SIZE) this.tap.dead = true;
    if (!t.palm && size > PALM_SIZE) { // a hand coming to rest can start small
      t.palm = true;
      if (this.tap) this.tap.dead = true;
      if (this.drive && this.drive.id === e.pointerId) this.drive = null;
    }
    if (Math.hypot(e.clientX - t.x0, e.clientY - t.y0) > TAP_MOVE) t.moved = true;
    const d = this.drive;
    if (t.palm || !d || d.id !== e.pointerId) return;
    if (!d.on) {
      if (Math.abs(e.clientY - t.y0) < SLOP && Math.abs(e.clientX - t.x0) < SLOP) return;
      Object.assign(d, { on: true, y: e.clientY, top: this.s.scrollTop, samples: [] });
      if (this.tap) this.tap.dead = true;
    }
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
      if (d.on && e.type === 'pointerup') this.glide(velocity(d.samples, now));
      for (const [id, o] of this.touches) { // another finger still down carries on from where it is
        if (o.palm || !o.page) continue;
        this.drive = d.on ? { id, on: true, y: o.y, top: this.s.scrollTop, samples: [] } : { id, on: false };
        break;
      }
    }
    const tp = this.tap;
    if (!t.page || !tp) return;
    if (t.moved || e.type === 'pointercancel') tp.dead = true;
    if (--tp.n > 0) return;
    this.tap = null;
    if (tp.dead || (tp.max !== 2 && tp.max !== 3) || now - tp.t0 > TAP_MS || tp.t0 - this.penUpAt < TAP_AFTER_PEN || this.penDown) return;
    let spread = 0;
    for (const a of tp.at) for (const b of tp.at) spread = Math.max(spread, Math.hypot(a[0] - b[0], a[1] - b[1]));
    if (spread <= TAP_SPREAD[tp.max] && this.onTap) this.onTap(tp.max);
  }

  /** A click made by the writing hand (on a toolbar button, say) is thrown away. */
  onClick = (e) => {
    if (this.lastUp.palm && performance.now() - this.lastUp.t < 800) { e.preventDefault(); e.stopPropagation(); }
  };
  noScroll = (e) => { if (e.cancelable && !e.target.closest('button, input')) e.preventDefault(); };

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
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) this.root.removeEventListener(t, this.on, true);
    this.root.removeEventListener('click', this.onClick, true);
    this.s.removeEventListener('touchmove', this.noScroll);
  }
}

/** Finger speed over its last 100 ms of movement (px per ms); 0 if it stopped before lifting. */
function velocity(samples, now) {
  const recent = samples.filter(([t]) => now - t < 100);
  if (recent.length < 2 || now - recent[recent.length - 1][0] > 50) return 0;
  const [t0, y0] = recent[0], [t1, y1] = recent[recent.length - 1];
  return t1 > t0 ? (y1 - y0) / (t1 - t0) : 0;
}
