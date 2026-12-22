// samples.js: the Pencil's positions as they arrive, cleaned up before anything is written or erased with them.
// - Safari sometimes hands over the same batch of positions twice (likely when the hand resting on the screen moves a
//   little). The line then jumped back and went over the same few points again, which the smoothing took for corners.
//   A batch that repeats what was just given is skipped.
// - Electrical noise, usually from a charger, can make the iPad see the Pencil far away for an instant. A leap that no
//   hand could make and that comes straight back is dropped. One that doesn't come back is kept: it may be real, and
//   writing is never thrown away on a guess.

const SEEN = 24;  // positions remembered, to recognise repeats
const LEAP = 80;  // CSS px between two positions: faster than a hand can move, at the Pencil's 240 positions a second
const WAIT = 5;   // positions to wait, after a leap, for the pen to come back

const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
const same = (a, b) => Math.abs(a.clientX - b.clientX) < 0.01 && Math.abs(a.clientY - b.clientY) < 0.01;

/** The positions of one stroke. Everything given and returned is a pointer event (clientX, clientY, pressure, timeStamp). */
export class Samples {
  /** down: the event of the pen touching the screen. */
  constructor(down) {
    this.seen = [down];
    this.at = down;    // the last position taken as real
    this.held = [];    // positions since a leap, until it is clear whether the pen comes back
    this.fine = false; // batches of several positions arrive (otherwise only about 60 a second do, further apart)
  }
  get leap() { return this.fine ? LEAP : 2 * LEAP; }

  /** The new, believable positions in a batch (often all of them). */
  take(batch) {
    if (batch.length > 1) this.fine = true;
    const fresh = batch.slice(this.repeats(batch)), out = [];
    this.seen.push(...fresh);
    if (this.seen.length > SEEN) this.seen.splice(0, this.seen.length - SEEN);
    for (const s of fresh) {
      if (this.held.length && this.settle(s, out)) continue;
      if (dist(s, this.at) > this.leap) this.held.push(s);
      else out.push((this.at = s));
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
    const H = this.held, h = H[H.length - 1], from = H.length > 1 ? H[H.length - 2] : this.at;
    if (this.back(s)) { this.held = []; return false; }
    const ux = h.clientX - from.clientX, uy = h.clientY - from.clientY, vx = s.clientX - h.clientX, vy = s.clientY - h.clientY;
    const u = Math.hypot(ux, uy), v = Math.hypot(vx, vy);
    const goesOn = v > 0.25 * u && ux * vx + uy * vy > 0.5 * u * v; // on and on the same way: a very fast stroke
    if (!goesOn && H.length < WAIT) { H.push(s); return true; }
    out.push(...H, s);
    this.held = [];
    this.at = s;
    return true;
  }
  /** Is s back where the pen was before the leap? */
  back(s) { return dist(s, this.at) < 0.4 * Math.min(...this.held.map((q) => dist(q, this.at))); }

  /** What is left to add as the pen lifts. up: the pointerup (or pointercancel) event. */
  finish(up) {
    const H = this.held;
    this.held = [];
    if (up.type !== 'pointerup') return []; // the system took the pen away, just after a leap: that was noise
    if (!H.length) return this.fine && dist(up, this.at) > LEAP ? [] : [up];
    this.held = H;
    const back = this.back(up);
    this.held = [];
    return back ? [up] : [...H, up];
  }
}
