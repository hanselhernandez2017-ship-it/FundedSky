/* Chart-only UI helpers: one consistent line-icon set for the toolbar and rail (24px grid, 1.5 stroke, round caps, the
   TradingView toolbar look of Direction A), saved chart preferences, and one anchored popover.
   Saved keys (spec §13), all in localStorage:
     fs.t2.chart          { v, type, ind: [...], show: {...}, scale }   per user, not per market
     fs.t2.draw.<market>  drawings on that market
   Owner, Dec 26: no indicators on by default (they come from TradingView later, and the trader turns them on). PREFS_V 2
   clears the indicator list once for anyone who saved the old defaults (Volume, MA 20, MA 50). */

import { esc } from '../core/dom.js';

function sv(inner, size = 16, sw = 1.5) {
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + sw + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
}

export const CI = {
  candles: sv('<path d="M8 4v3M8 15v5M16 4v6M16 17v3"/><rect x="5.5" y="7" width="5" height="8" rx="1"/><rect x="13.5" y="10" width="5" height="7" rx="1"/>'),
  line: sv('<path d="M3 17l5-6 4 3 4-7 5 5"/>'),
  area: sv('<path d="M3 16l5-6 4 3 4-7 5 5"/><path d="M3 20h18" opacity=".5"/><path d="M3 16v4M21 11v9" opacity=".5"/>'),
  bars: sv('<path d="M7 4v16M7 8H4M7 15h3M17 4v16M17 7h-3M17 13h3"/>'),
  ha: sv('<path d="M8 3v18M16 3v18"/><rect x="5.5" y="6" width="5" height="9" rx="2.5"/><rect x="13.5" y="9" width="5" height="8" rx="2.5"/>'),
  fx: sv('<path d="M13.5 4H12a3 3 0 00-3 3v13M6 10h6.5"/><path d="M15 13l5 6M20 13l-5 6"/>'),
  undo: sv('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 010 10h-3"/>'),
  redo: sv('<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 000 10h3"/>'),
  cam: sv('<path d="M4 8.5h3l1.8-2.5h6.4L17 8.5h3V19H4z"/><circle cx="12" cy="13" r="3.2"/>'),
  gear: sv('<path d="M10.3 3.6l-.4 2.1a6.6 6.6 0 00-1.8 1L6.1 6 4.4 9l1.6 1.4a6.7 6.7 0 000 2.1L4.4 14l1.7 3 2-.7a6.6 6.6 0 001.8 1l.4 2.1h3.4l.4-2.1a6.6 6.6 0 001.8-1l2 .7 1.7-3-1.6-1.4a6.7 6.7 0 000-2.1L19.6 9l-1.7-3-2 .7a6.6 6.6 0 00-1.8-1l-.4-2.1z"/><circle cx="12" cy="12" r="2.6"/>'),
  full: sv('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  unfull: sv('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
  rotate: sv('<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M17 4.5a3 3 0 013 2.5M7 19.5a3 3 0 01-3-2.5"/>'),
  cursor: sv('<path d="M6 3.5l12 7.2-5.3 1.4-2.6 5.4z"/>'),
  cross: sv('<path d="M12 3v7M12 14v7M3 12h7M14 12h7"/>'),
  dot: sv('<circle cx="12" cy="12" r="2.4" fill="currentColor"/>'),
  trend: sv('<path d="M5.2 18.8L18.8 5.2"/><circle cx="4" cy="20" r="1.8"/><circle cx="20" cy="4" r="1.8"/>'),
  ray: sv('<path d="M5.6 17L21 7"/><circle cx="4" cy="18" r="1.8"/>'),
  hline: sv('<path d="M3 12h7M14 12h7"/><circle cx="12" cy="12" r="1.8"/>'),
  fib: sv('<path d="M3 5h18M3 9.5h18M3 14h18M3 19h18"/><path d="M6 19L18 5" opacity=".55"/>'),
  rect: sv('<rect x="4" y="6" width="16" height="12" rx="1"/><circle cx="4" cy="6" r="1.4" fill="currentColor"/><circle cx="20" cy="18" r="1.4" fill="currentColor"/>'),
  text: sv('<path d="M5 7V5h14v2M12 5v14M9 19h6"/>'),
  measure: sv('<path d="M3.5 15.5l12-12 5 5-12 12z"/><path d="M7.5 11.5l2 2M10.5 8.5l2 2M13.5 5.5l2 2"/>'),
  magnet: sv('<path d="M6 4v7a6 6 0 0012 0V4"/><path d="M6 8h4M14 8h4M10 4v7a2 2 0 004 0V4"/>'),
  lock: sv('<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V7.5a4 4 0 018 0V11"/>'),
  unlock: sv('<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V7.5a4 4 0 017.6-1.8"/>'),
  eye: sv('<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  eyeoff: sv('<path d="M3 3l18 18"/><path d="M10.6 5.6A9.5 9.5 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 01-2.9 3.7M6.3 6.9C3.9 8.6 2.5 12 2.5 12s3.5 6.5 9.5 6.5a9 9 0 004.4-1.1"/><path d="M10 10a2.8 2.8 0 004 4"/>'),
  trash: sv('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  pencil: sv('<path d="M4 20l4.2-1L19 8.2 15.8 5 5 15.8z"/><path d="M13.8 7l3.2 3.2"/>'),
  close: sv('<path d="M6 6l12 12M18 6L6 18"/>', 14, 2),
  chev: sv('<path d="M6 9l6 6 6-6"/>', 12, 2),
  search: sv('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>', 14),
  grip: '<svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true" fill="currentColor"><circle cx="2" cy="2" r="1.1"/><circle cx="6" cy="2" r="1.1"/><circle cx="2" cy="6" r="1.1"/><circle cx="6" cy="6" r="1.1"/><circle cx="2" cy="10" r="1.1"/><circle cx="6" cy="10" r="1.1"/></svg>'
};

const PKEY = 'fs.t2.chart';
const PREFS_V = 2;
export const DEFAULT_PREFS = {
  v: PREFS_V,
  type: 'candles',
  ind: [],
  show: { orders: true, trades: true, countdown: true, mark: false, watermark: false, qt: true },
  scale: 'auto'
};

const clone = (x) => JSON.parse(JSON.stringify(x));

export function loadPrefs() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PKEY) || 'null'); } catch (e) { p = null; }
  if (!p || typeof p !== 'object') return clone(DEFAULT_PREFS);
  if (p.v !== PREFS_V) {
    p = { type: p.type, scale: p.scale, v: PREFS_V };
    savePrefs({ ...clone(DEFAULT_PREFS), ...p });
  }
  return { ...clone(DEFAULT_PREFS), ...p, show: { ...DEFAULT_PREFS.show, ...(p.show || {}) }, ind: Array.isArray(p.ind) ? p.ind.filter((x) => x && x.type) : clone(DEFAULT_PREFS.ind) };
}

export function savePrefs(p) {
  try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch (e) { /* private mode */ }
}

export function loadDrawings(market) {
  try {
    const v = JSON.parse(localStorage.getItem('fs.t2.draw.' + market) || '[]');
    return Array.isArray(v) ? v.filter((d) => d && d.type && Array.isArray(d.points)) : [];
  } catch (e) { return []; }
}

export function saveDrawings(market, list) {
  try {
    if (list.length) localStorage.setItem('fs.t2.draw.' + market, JSON.stringify(list));
    else localStorage.removeItem('fs.t2.draw.' + market);
  } catch (e) { /* ignore */ }
}

/* One popover at a time, anchored under (or above) an element, appended inside the chart root so it also shows in
   fullscreen. align 'right' lines up right edges; side 'right' opens beside the anchor (the drawing bar's flyouts).
   openPop(root, anchor, html, { onClose, cls, align, side, label }) -> { el, close } */
let current = null;
export function openPop(root, anchor, html, { onClose = null, cls = '', align = 'left', side = '', label = '' } = {}) {
  closePop();
  const el = document.createElement('div');
  el.className = 'ch-pop ' + cls;
  el.setAttribute('role', 'dialog');
  if (label) el.setAttribute('aria-label', label);
  el.innerHTML = html;
  /* outside fullscreen and landscape a chart popover goes on the page, so the phone's tab bar and header (their own layers)
     can't cover it */
  if (root.classList && root.classList.contains('ch') && document.fullscreenElement !== root && !root.classList.contains('ch-max') && !root.classList.contains('ch-land')) root = document.body;
  root.appendChild(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  let left = align === 'right' ? r.right - w : r.left;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  let top = r.bottom + 4;
  if (top + hgt > innerHeight - 8) top = Math.max(8, r.top - hgt - 4);
  if (side === 'right') {
    left = Math.min(r.right + 6, innerWidth - w - 8);
    top = Math.max(8, Math.min(r.top, innerHeight - hgt - 8));
  }
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  if (anchor.setAttribute) anchor.setAttribute('aria-expanded', 'true');
  const outside = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  /* Escape on the document while open: a click inside can re-render the focused row and drop focus to the body. */
  const key = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); if (anchor.focus) anchor.focus({ preventScroll: true }); }
  };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  document.addEventListener('keydown', key, true);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', key, true);
    if (anchor.setAttribute) anchor.setAttribute('aria-expanded', 'false');
    el.remove();
    if (current && current.el === el) current = null;
    if (onClose) onClose();
  }
  current = { el, close };
  const f = el.querySelector('[autofocus]') || el.querySelector('button,input,select');
  if (f) f.focus({ preventScroll: true });
  return current;
}

export function closePop() {
  if (current) current.close();
}

export function popOpen() {
  return !!current;
}

/* Menu rows: items = [[value, label, iconHtml?, shortcut?]]. */
export function menuRows(items, active) {
  return items.map((it) => '<button class="ch-mi" role="menuitemradio" data-v="' + esc(it[0]) + '" aria-checked="' + (it[0] === active) + '">' + (it[2] || '') + '<span>' + esc(it[1]) + '</span>' + (it[3] ? '<kbd>' + esc(it[3]) + '</kbd>' : '') + '</button>').join('');
}

/* Hex colour plus alpha -> rgba() (tokens are hex; canvas fills need alpha). */
export function alpha(hex, a) {
  if (!hex || hex[0] !== '#') return hex;
  const n = parseInt(hex.slice(1), 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}
