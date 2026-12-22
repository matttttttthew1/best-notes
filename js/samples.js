// samples.js: the Pencil's positions as they arrive, cleaned up before anything is written or erased with them.
// - Safari sometimes hands over the same batch of positions twice (likely when the hand resting on the screen moves a
//   little). The line then jumped back and went over the same few points again, which the smoothing took for corners.
//   A batch that repeats what was just given is skipped.
// - Electrical noise, usually from a charger, can make the iPad see the Pencil far away for an instant. A leap that no
//   hand could make is dropped if the pen comes straight back, or lifts at once. If the pen goes on from there it is
//   kept: it may be real, and writing is never thrown away on a guess.

const SEEN = 24;  // positions remembered, to recognise repeats
const LEAP = 80, TICK = 5; // this many CSS px in one position's time (ms, a little more than the Pencil's 1/240 s) is faster than a hand can move
const WAIT = 12;  // positions to wait, after a leap, for the pen to come back (50 ms)

const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
const same = (a, b) => Math.abs(a.clientX - b.clientX) < 0.01 && Math.abs(a.clientY - b.clientY) < 0.01;
/** Does the step from b to c go on from the one from a to b: about the same way, and not suddenly much longer or shorter? */
const steady = (a, b, c) => {
  const ux = b.clientX - a.clientX, uy = b.clientY - a.clientY, vx = c.clientX - b.clientX, vy = c.clientY - b.clientY;
  const u = Math.hypot(ux, uy), v = Math.hypot(vx, vy);
  return Math.min(u, v) > 0.25 * Math.max(u, v) && ux * vx + uy * vy > 0.5 * u * v;
};

/** The positions of one stroke. Everything given and returned is a pointer event (clientX, clientY, pressure, timeStamp). */
export class Samples {
  /** down: the event of the pen touching the screen. */
  constructor(down) {
    this.seen = [down];
    this.at = this.was = down; // the last position taken as real, and the one before it
    this.held = [];    // positions since a leap, until it is clear whether the pen comes back
    this.fine = false; // batches of several positions arrive (otherwise only about 60 a second do, further apart)
  }
  get leap() { return this.fine ? LEAP : 2 * LEAP; }
  /** Is s further from the last position than a hand could have moved since? After a pause, as when the iPad was busy, it could; and a stroke already going that fast is real. */
  far(s) {
    const t = (s.timeStamp - this.at.timeStamp) / (this.fine ? TICK : 3.5 * TICK);
    return dist(s, this.at) > this.leap * (t > 1 ? Math.min(t, 40) : 1) && !steady(this.was, this.at, s);
  }

  /** The new, believable positions in a batch (often all of them). */
  take(batch) {
    if (batch.length > 1) this.fine = true;
    const fresh = batch.slice(this.repeats(batch)), out = [];
    this.seen.push(...fresh);
    if (this.seen.length > SEEN) this.seen.splice(0, this.seen.length - SEEN);
    for (const s of fresh) {
      if (this.held.length && this.settle(s, out)) continue;
      if (this.far(s)) { this.held.push(s); continue; }
      out.push(s);
      this.was = this.at;
      this.at = s;
    }
    return out;
  }

  /** How many of the batch, from its first, were given already: a run of positions in the same order as before. */
  repeats(batch) {
    const S = this.seen;
    let best = 0;
    for (let j = 0; j < S.length; j++) {
      let n = 0;
      while (n < batch.length && j + n < S.length && same(batch[n], S[j + n])) n++;
      if (n > best && (j + n === S.length || n === batch.length)) best = n;
    }
    // A single position can match by chance (a line going back over itself), unless it isn't newer either.
    return best > 1 || (best && !(batch[0].timeStamp > S[S.length - 1].timeStamp)) ? best : 0;
  }

  /** A position after a leap: true if it has been dealt with (kept waiting, or let through along with the leap). */
  settle(s, out) {
    const H = this.held, h = H[H.length - 1];
    if (this.back(s)) { this.held = []; return false; }
    const fast = steady(H.length > 1 ? H[H.length - 2] : this.at, h, s); // on and on the same way: a very fast stroke
    if (!fast && H.length < (this.fine ? WAIT : 4)) { H.push(s); return true; }
    out.push(...H, s);
    this.held = [];
    this.was = h;
    this.at = s;
    return true;
  }
  /** Is s back where the pen was before the leap? */
  back(s, H = this.held) { return dist(s, this.at) < 0.4 * Math.min(...H.map((q) => dist(q, this.at))); }

  /** What is left to add as the pen lifts. up: the pointerup (or pointercancel) event. */
  finish(up) {
    const H = this.held;
    this.held = [];
    if (up.type !== 'pointerup') return []; // the system took the pen away, perhaps just after a leap: noise
    if (!H.length) return this.fine && this.far(up) ? [] : [up];
    if (this.back(up, H)) return [up];
    return this.fine ? [] : [...H, up]; // it leapt and was gone: noise too, if positions come fast enough to be sure
  }
}
