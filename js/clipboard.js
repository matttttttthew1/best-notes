// clipboard.js: what was last copied or cut with the lasso, ready to paste into any note. It is kept in localStorage
// as well, so it is still there after the app is closed and reopened (it is left out of backups).
// Stored as { w, h, items }: the items are strokes and photos whose points are measured from the top left of what was
// copied. A copied photo's image is kept with noteId 'clipboard' (db.js), so it can still be pasted after its note
// is gone; pasting copies it into the note.

const KEY = 'bn.clipboard';
let clip; // undefined: not read yet; null: nothing copied

export function getClip() {
  if (clip === undefined) {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      clip = d && Array.isArray(d.items) && d.items.length ? d : null;
    } catch (_) { clip = null; }
  }
  return clip;
}
export const hasClip = () => !!getClip();

export function setClip(d) {
  clip = d;
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (_) {
    // Too big to keep (Safari allows about 5 MB): it can still be pasted until the app is closed.
    try { localStorage.removeItem(KEY); } catch (__) { /* storage unavailable */ }
  }
}

/** Strokes in note units → clipboard items measured from x0, y0. Points are rounded to 1/100 of a unit. */
export function toClip(strokes, x0, y0, w, h) {
  const r = (v) => Math.round(v * 100) / 100;
  const items = strokes.map((s) => {
    const pts = [];
    for (let i = 0; i < s.pts.length; i += 3) pts.push(r(s.pts[i] - x0), r(s.pts[i + 1] - y0), r(s.pts[i + 2]));
    const c = s.tool === 'photo' ? { v: 2, tool: 'photo', img: s.img, pts } : { v: 2, tool: s.tool, color: s.color, size: s.size, pts };
    if (s.a) c.a = s.a;
    return c;
  });
  return { w: r(w), h: r(h), items };
}
