// palette.js: the colours to choose from, the ones you add yourself, and the panel that shows them. The toolbar uses
// it for its colour folder and for changing a quick colour; the lasso uses it to recolour what is selected.
import { h, iconEl, loadJSON, saveJSON } from './ui.js';
import { inkColor } from './ink.js';

const KEY = 'bn.colors.v1', MOST = 24; // your own colours, at most this many of each kind

// Eight hues in four shades. Each row is about equally strong all the way along: Light and Bright stand out on black
// paper, Dark on white, and the plain row works on both.
const HUES = ['red', 'orange', 'gold', 'green', 'teal', 'blue', 'purple', 'pink'];
const SHADES = [
  ['Light', ['#FFC4BC', '#FFC6A8', '#EDD193', '#AAE5B9', '#8EE5EF', '#BFD5FD', '#D8CBFD', '#FEC0D8']],
  ['Bright', ['#FD8C7F', '#FE904E', '#DBA914', '#51CD7D', '#12C8D8', '#87B1FD', '#BB9DFF', '#FD82B9']],
  ['', ['#D83A34', '#E8762B', '#C99A06', '#1F9D55', '#0E9AA7', '#1D5BD6', '#7A3FD1', '#D9468F']],
  ['Dark', ['#7F211C', '#733201', '#5B4400', '#05572B', '#075259', '#1D438C', '#503384', '#79204D']],
];
// 'ink' is black on white paper and white on black paper.
const NEUTRAL = ['ink', '#D3D8E0', '#A3ABB8', '#6B7280', '#434956', '#DDB592', '#B47B50', '#8A5A3B'];
const HI_HUES = ['yellow', 'lime', 'green', 'teal', 'blue', 'purple', 'pink', 'orange'];
const HI_SOFT = ['#FFE14D', '#D8F27A', '#8EF0A3', '#8FEBE4', '#8CD3FF', '#C8A8FF', '#FF9BD2', '#FFB866'];
const HI_STRONG = ['#FFCC00', '#AEE63B', '#4FD97C', '#3FD0CB', '#4BB0FF', '#A176FF', '#FF62B6', '#FF8A3D'];

const NAMES = {
  ink: 'Black (white on black paper)', '#D3D8E0': 'Light grey', '#A3ABB8': 'Silver', '#6B7280': 'Grey', '#434956': 'Dark grey',
  '#DDB592': 'Tan', '#B47B50': 'Light brown', '#8A5A3B': 'Brown', '#0B2E6B': 'Navy',
};
const cap = (s) => s[0].toUpperCase() + s.slice(1);
for (const [shade, row] of SHADES) row.forEach((c, i) => { NAMES[c] = shade ? `${shade} ${HUES[i]}` : cap(HUES[i]); });
HI_SOFT.forEach((c, i) => { NAMES[c] = cap(HI_HUES[i]); });
HI_STRONG.forEach((c, i) => { NAMES[c] = `Strong ${HI_HUES[i]}`; });

export const colorName = (c) => NAMES[c] || NAMES[String(c).toUpperCase()] || 'Your colour';
export const sameColor = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
/** Highlighters have colours of their own; every pen shares the others. */
export const colorKind = (tool) => (tool === 'highlighter' ? 'hi' : 'ink');

/** The colours to choose from, eight to a row, those that stand out most on this paper first. */
export function colorRows(kind, paper) {
  if (kind === 'hi') return [HI_SOFT, HI_STRONG];
  const rows = SHADES.map(([, row]) => row);
  return [NEUTRAL, ...(paper === 'black' ? rows : rows.slice().reverse())];
}

// ---- your own colours ----
const load = () => { const d = loadJSON(KEY, null) || {}; return { ink: Array.isArray(d.ink) ? d.ink : [], hi: Array.isArray(d.hi) ? d.hi : [] }; };
export const ownColors = (kind) => load()[kind];
function keepColor(kind, c) {
  const d = load();
  if (colorRows(kind, 'white').flat().concat(d[kind]).some((q) => sameColor(q, c))) return;
  d[kind].push(c);
  if (d[kind].length > MOST) d[kind].shift();
  saveJSON(KEY, d);
}
function dropColor(kind, c) {
  const d = load();
  d[kind] = d[kind].filter((q) => !sameColor(q, c));
  saveJSON(KEY, d);
}

/**
 * The colours as a panel for a popover: the rows above, then your own with a button to add one.
 * value: the colour in use, or null. onPick(c): one was chosen. onLive(c), if given, is called while a new colour is being
 * mixed; otherwise onPick is called once it is done. Returns { el, finish }: call finish when the popover closes.
 */
export function colorPanel({ title, kind, paper, value, onPick, onLive }) {
  const sw = (c) => h('button', { class: 'pal-sw', 'aria-label': colorName(c), title: colorName(c), 'aria-pressed': String(sameColor(c, value)), style: `--c:${inkColor(c, paper)}`, onclick: () => onPick(c) });
  const mix = h('input', { type: 'color', value: inkColor(value || colorRows(kind, paper)[1][0], paper), 'aria-label': 'Add a colour' });
  const add = h('label', { class: 'pal-sw pal-add', title: 'Add a colour' }, iconEl('plus', 18), mix);
  const own = h('div', { class: 'pal-grid' }), foot = h('div');
  let mixed = null;
  const fill = () => {
    const mine = ownColors(kind);
    own.replaceChildren(...mine.map(sw), add);
    foot.replaceChildren(mine.some((c) => sameColor(c, value)) ? h('button', { class: 'sp-del', onclick: () => { dropColor(kind, value); fill(); } }, iconEl('trash', 18), 'Remove from your colours') : '');
  };
  // Safari sends 'input' while a colour is being chosen and 'change' at the end; closing the panel also ends it.
  const finish = () => {
    if (!mixed) return;
    const c = mixed;
    mixed = null;
    keepColor(kind, c);
    value = c;
    if (!onLive) onPick(c);
    fill();
  };
  mix.addEventListener('input', () => { mixed = mix.value; if (onLive) onLive(mixed); });
  mix.addEventListener('change', () => { mixed = mix.value; if (onLive) onLive(mixed); finish(); });
  fill();
  const el = h('div', { class: 'pal-pop' },
    h('div', { class: 'sp-head' }, h('strong', null, title)),
    h('div', { class: 'pal-grid' }, colorRows(kind, paper).flat().map(sw)),
    h('div', { class: 'pal-own' }, 'Your colours'), own, foot);
  return { el, finish };
}
