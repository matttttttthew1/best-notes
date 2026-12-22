// ui.js: small DOM helpers, icons, sheets, menus, popovers and shared pickers.

/** h('button', { class: 'x', onclick }, 'text', childEl) -> element. Text is always set as text. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const k in props || {}) {
    const v = props[k];
    if (v == null) continue;
    if (k.startsWith('aria-')) el.setAttribute(k, String(v));
    else if (v === false) continue;
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const ICONS = {
  back: '<path d="M14.5 5 7.5 12l7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  more: '<circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
  undo: '<path d="M8.5 14 4 9.5 8.5 5"/><path d="M4 9.5h10a5.5 5.5 0 0 1 0 11h-3"/>',
  redo: '<path d="M15.5 14 20 9.5 15.5 5"/><path d="M20 9.5H10a5.5 5.5 0 0 0 0 11h3"/>',
  page: '<rect x="5" y="3" width="14" height="18" rx="2.2"/><path d="M8.5 8h7M8.5 11.5h7M8.5 15h4.5"/>',
  edit: '<path d="M4 20h4L19.2 8.8a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4.5 7h15M10 11v6M14 11v6M6.5 7l1 12a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2l1-12M9 7V4.5h6V7"/>',
  down: '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  up: '<path d="m6.5 14.5 5.5-5.5 5.5 5.5"/>',
  pages: '<rect x="4" y="3" width="6.8" height="8" rx="1.5"/><rect x="13.2" y="3" width="6.8" height="8" rx="1.5"/><rect x="4" y="13" width="6.8" height="8" rx="1.5"/><rect x="13.2" y="13" width="6.8" height="8" rx="1.5"/>',
  copy: '<rect x="8.5" y="8" width="11.5" height="13" rx="2"/><path d="M15.5 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2.5"/>',
  cut: '<circle cx="6.5" cy="17.5" r="2.8"/><circle cx="17.5" cy="17.5" r="2.8"/><path d="M8.6 15.6 18.5 3.5M15.4 15.6 5.5 3.5"/>',
  photo: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.6"/><path d="m4 17.5 5-4.5 3.5 3 3-2.5 4.5 4"/>',
  paste: '<path d="M9 4.5H7a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6.5a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="3.5" rx="1.2"/>',
  weight: '<path d="M4 6.5h16" stroke-width="1.2"/><path d="M4 12h16" stroke-width="2.4"/><path d="M4 18h16" stroke-width="3.8"/>',
  share: '<path d="M12 14.5V3.5"/><path d="m7.8 7.5 4.2-4.2 4.2 4.2"/><path d="M8.5 10.5H7a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6.5a2 2 0 0 0-2-2h-1.5"/>',
  import: '<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5"/><path d="M12 10.5v6.5"/><path d="m9.2 14.2 2.8 2.8 2.8-2.8"/>',
  backup: '<rect x="3" y="4" width="18" height="4.5" rx="1.2"/><path d="M4.8 8.5V18a2 2 0 0 0 2 2h10.4a2 2 0 0 0 2-2V8.5"/><path d="M12 17.2v-6"/><path d="m9.4 13.6 2.6-2.6 2.6 2.6"/>',
};
export function icon(name, size = 22) {
  return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}
export function iconEl(name, size) {
  const t = document.createElement('template');
  t.innerHTML = icon(name, size);
  return t.content.firstChild;
}

export const loadJSON = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (_) { return d; } };
export const saveJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* private mode */ } };

/**
 * Centered modal card. actions: [{ label, role: 'primary'|'danger'|'plain', onClick }]. Return false from onClick to keep it open.
 * locked: no closing by tapping outside or pressing Escape (for work in progress).
 */
export function sheet({ title, body, actions = [], onClose, locked = false }) {
  const panel = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('h2', null, title), body);
  const modal = h('div', { class: 'modal' }, h('div', { class: 'backdrop', onclick: () => { if (!locked) close(); } }), panel);
  let closed = false;
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!locked) close(); } };
  function close() {
    if (closed) return;
    closed = true;
    modal.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => modal.remove(), 280);
    if (onClose) onClose();
  }
  if (actions.length) {
    panel.append(h('div', { class: 'sheet-actions' }, actions.map((a) =>
      h('button', { class: 'btn btn-' + (a.role || 'plain'), onclick: () => { if (a.onClick && a.onClick() === false) return; close(); } }, a.label))));
  }
  document.addEventListener('keydown', onKey);
  document.body.append(modal);
  modal.getBoundingClientRect(); // flush styles so the entrance transition runs
  modal.classList.add('open');
  return { close, el: panel, primary: panel.querySelector('.btn-primary, .btn-danger') };
}

/** A dialog with a progress bar. set(fraction, text) updates it. */
export function progressSheet(title) {
  const fill = h('span', { class: 'prog-fill' }), text = h('p', { class: 'sheet-msg prog-text' }, '\u00a0');
  const s = sheet({ title, body: h('div', { class: 'prog' }, h('div', { class: 'prog-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill), text), locked: true });
  return {
    close: s.close,
    set(f, msg) {
      fill.style.transform = `scaleX(${Math.max(0, Math.min(1, f))})`;
      fill.parentNode.setAttribute('aria-valuenow', String(Math.round(f * 100)));
      if (msg != null) text.textContent = msg;
    },
  };
}

export function confirmDialog({ title, message, confirm = 'Delete', role = 'danger' }) {
  return new Promise((resolve) => {
    sheet({
      title, body: h('p', { class: 'sheet-msg' }, message), onClose: () => resolve(false),
      actions: [{ label: 'Cancel' }, { label: confirm, role, onClick: () => resolve(true) }],
    });
  });
}

export function shake(el) {
  if (el.animate) el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 260 });
}

/** Floating panel next to an anchor element. side: preferred side; flips if it doesn't fit. onClose: called once, when it closes. */
export function popover(anchor, content, { side = 'bottom', className = '', onClose } = {}) {
  const pop = h('div', { class: 'pop ' + className, role: 'dialog' }, content);
  const layer = h('div', { class: 'pop-layer' }, pop);
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }; // Escape closes only the popover
  function close() {
    if (!layer.isConnected) return;
    layer.remove();
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  }
  layer.addEventListener('pointerdown', (e) => { if (!pop.contains(e.target)) { e.preventDefault(); close(); } });
  document.addEventListener('keydown', onKey);
  document.body.append(layer);
  const place = () => {
    const a = anchor.getBoundingClientRect(), m = 10, gap = 10;
    const vw = innerWidth, vh = innerHeight, w = pop.offsetWidth, ph = pop.offsetHeight;
    const fits = { top: a.top - gap - ph >= m, bottom: a.bottom + gap + ph <= vh - m, left: a.left - gap - w >= m, right: a.right + gap + w <= vw - m };
    const flip = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
    let s = side;
    if (!fits[s] && fits[flip[s]]) s = flip[s];
    let x, y;
    if (s === 'top' || s === 'bottom') { x = a.left + a.width / 2 - w / 2; y = s === 'top' ? a.top - gap - ph : a.bottom + gap; }
    else { y = a.top + a.height / 2 - ph / 2; x = s === 'left' ? a.left - gap - w : a.right + gap; }
    x = Math.max(m, Math.min(x, vw - w - m));
    y = Math.max(m, Math.min(y, vh - ph - m));
    pop.style.left = x + 'px';
    pop.style.top = y + 'px';
    pop.style.transformOrigin = `${a.left + a.width / 2 - x}px ${a.top + a.height / 2 - y}px`;
  };
  place();
  return { close, el: pop, place };
}

/** Small action list. items: [{ label, icon, danger, onClick }] */
export function menu(anchor, items) {
  let p;
  const body = h('div', { class: 'menu', role: 'menu' }, items.map((it) =>
    h('button', { role: 'menuitem', class: it.danger ? 'danger' : null, disabled: !!it.disabled, onclick: () => { p.close(); it.onClick(); } }, iconEl(it.icon, 20), it.label)));
  p = popover(anchor, body, { side: 'bottom' });
  return p;
}

export function toast(msg) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 2600);
}

/** Page colour + page style picker. state: { paper, pattern }; onChange(state) on every change. */
export function paperPicker(state, onChange) {
  const colours = [['white', 'White'], ['black', 'Black']];
  const styles = [['blank', 'Blank'], ['lined', 'Lined'], ['dotted', 'Dotted'], ['grid', 'Grid'], ['engineering', 'Engineering']];
  const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Page colour' });
  const tiles = h('div', { class: 'paper-tiles', role: 'radiogroup', 'aria-label': 'Page style' });
  const sync = () => {
    for (const b of seg.children) b.setAttribute('aria-checked', String(b.dataset.v === state.paper));
    for (const b of tiles.children) b.setAttribute('aria-checked', String(b.dataset.v === state.pattern));
    tiles.dataset.paper = state.paper;
  };
  for (const [v, label] of colours) {
    seg.append(h('button', { role: 'radio', dataset: { v }, onclick: () => { state.paper = v; sync(); onChange(state); } }, h('span', { class: 'seg-dot ' + v }), label));
  }
  for (const [v, label] of styles) {
    tiles.append(h('button', { class: 'paper-tile', role: 'radio', dataset: { v }, onclick: () => { state.pattern = v; sync(); onChange(state); } },
      h('span', { class: 'paper-swatch ' + v }), h('span', { class: 'paper-name' }, label)));
  }
  sync();
  return h('div', { class: 'paper-picker' }, h('div', { class: 'pp-label' }, 'Page colour'), seg, h('div', { class: 'pp-label' }, 'Page style'), tiles);
}

// ---- colour helpers ----
function rgb(hex) {
  let s = String(hex).replace('#', '');
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  const n = parseInt(s, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** t < 0 darkens toward black, t > 0 lightens toward white. */
export function mix(hex, t) {
  const m = t < 0 ? 0 : 255, a = Math.abs(t);
  return 'rgb(' + rgb(hex).map((v) => Math.round(v + (m - v) * a)).join(',') + ')';
}
export function textOn(hex) {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#16181D' : '#FFFFFF';
}
export const folderVars = (c) => `--fc:${c};--fc-d:${mix(c, -0.2)};--fc-l:${mix(c, 0.16)};--fc-t:${textOn(c)}`;
