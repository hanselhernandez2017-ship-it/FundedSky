/* Keyboard shortcuts (spec §12). The shell owns market search, the timeframe digits and the help list; the chart owns its
   drawing and undo keys, and anything it already handled (preventDefault) is left alone. No single key sends an order.
   The trader can change the keys (hotkeys.js, shortcuts.js).
   Trading keys (feature 4, trade-keys.js): only with prefs.tradeKeys on, only with Shift or Alt, never while typing.
   In a multi-chart layout they work on the main chart only; a typed timeframe goes to the chart in use. */

import { TFS } from '../chart/calc.js';
import { openShortcuts, loadHotkeys } from './shortcuts.js';
import { combo, bindings, actionFor } from './hotkeys.js';
import { initTradeKeys } from './trade-keys.js';

const TF = { '1': '1m', '5': '5m', '15': '15m', '60': '1h', '240': '4h', '1440': '1d', '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d', 'd': '1d', 'h': '1h', '3': '3m', '30': '30m', '120': '2h', '480': '8h', '720': '12h', '3m': '3m', '30m': '30m', '2h': '2h', '8h': '8h', '12h': '12h', '3d': '3d', '1w': '1w' };

export function initKeys(root, ctx) {
  let buf = '';
  let timer = null;
  let hud = null;
  const trade = initTradeKeys(ctx);

  /* The extra chart of a multi-chart layout in use, or null (multi.js: the first .chm-cell is the main chart). A chart's
     popovers sit on the page and focus falls back to the body when they close, so the last chart touched still counts. */
  let lastCell = null;
  const cellOf = (t) => (t && t.closest ? t.closest('.chm-cell') : null);
  const note = (e) => { if (!(e.target.closest && e.target.closest('.ch-pop'))) lastCell = cellOf(e.target); };
  function extraCell(t) {
    const c = t === document.body || (t && t.closest && t.closest('.ch-pop')) ? lastCell : cellOf(t);
    return c && c.isConnected && c !== c.parentNode.firstElementChild ? c : null;
  }
  function setTf(t, tf) {
    const cell = extraCell(t);
    if (cell) cell.dispatchEvent(new CustomEvent('t2-tf', { detail: tf }));
    else ctx.store.set({ tf });
  }

  function clear() {
    buf = '';
    clearTimeout(timer);
    if (hud) { hud.remove(); hud = null; }
  }

  function show() {
    if (!hud) {
      hud = document.createElement('div');
      hud.className = 't2-hud';
      hud.setAttribute('role', 'status');
      document.body.appendChild(hud);
    }
    hud.innerHTML = 'Timeframe <b class="num"></b> <span>Enter</span>';
    hud.querySelector('b').textContent = buf;
    clearTimeout(timer);
    timer = setTimeout(clear, 2500);
  }

  /* opens the market picker; a typed letter starts the search */
  function search(letter = '') {
    if (ctx.store.get().layout === 'phone') { ctx.router.go('markets'); return; }
    const b = root.querySelector('.mk-pick');
    if (b && b.getAttribute('aria-expanded') !== 'true') b.click();
    const input = letter && root.querySelector('.mk-pop input');
    if (!input) return;
    input.value = letter;
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function key(e) {
    const html = document.documentElement.classList;
    if (e.defaultPrevented || html.contains('t2-locked') || html.contains('t2-touring')) return;
    const t = e.target;
    const typing = t && t.closest && t.closest('input,textarea,select,[contenteditable=true]');
    const inChart = !!(t && t.closest && t.closest('[data-mount="chart"]'));
    const pressed = combo(e);
    /* a timeframe being typed keeps its letters */
    const act = buf && /^[mhdw]$/i.test(e.key) ? null : actionFor(bindings((ctx.store.get().prefs || {}).hotkeys), pressed);
    if (act && act.id.indexOf('search') === 0) {
      /* a Ctrl key searches from anywhere; with focus in the chart, "/" belongs to the chart (indicators, spec §5.5) */
      const ctrl = e.ctrlKey || e.metaKey;
      if ((ctrl || !typing) && !(inChart && pressed === '/')) { e.preventDefault(); search(); return; }
    }
    if (typing) return;
    if (act && act.id === 'pnl') {
      e.preventDefault();
      clear();
      const p = ctx.store.get().prefs || {};
      if (!e.repeat) ctx.store.set({ prefs: { ...p, hidePnl: !p.hidePnl } });
      return;
    }
    if (act && act.id === 'leverage') {
      /* the ticket's own leverage button, so the same dialog and the same reasons it is off */
      const b = root.querySelector('[data-mount="ticket"] [data-act="lev"][data-k="lev"]');
      if (b) { e.preventDefault(); clear(); if (!e.repeat) b.click(); }
      return;
    }
    if (act && act.group === 'order' && trade(act.id, e, !!extraCell(t))) { e.preventDefault(); clear(); return; }
    if (act && act.id.indexOf('tf:') === 0) { e.preventDefault(); clear(); if (!e.repeat) setTf(t, act.id.slice(3)); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '?') { e.preventDefault(); openShortcuts(ctx); return; }
    if (!inChart && t !== document.body) return;
    if (buf && e.key === 'Enter') {
      e.preventDefault();
      /* capital M is Monthly, small m is minutes */
      const tf = buf === '1M' ? '1M' : TF[buf.toLowerCase()];
      if (tf && TFS[tf]) setTf(t, tf);
      else ctx.toast({ title: 'No Such Timeframe', body: buf, tone: 'wa' });
      clear();
    } else if (buf && e.key === 'Escape') clear();
    else if (buf && e.key === 'Backspace') { e.preventDefault(); buf = buf.slice(0, -1); if (buf) show(); else clear(); }
    else if (/^[0-9]$/.test(e.key) || (buf && /^[mhdw]$/i.test(e.key))) {
      if (buf.length < 4) { buf += e.key; show(); }
    } else if (!buf && /^[a-z]$/i.test(e.key) && ctx.store.get().layout !== 'phone') {
      e.preventDefault();
      search(e.key);
    }
  }

  addEventListener('keydown', key);
  addEventListener('pointerdown', note, true);
  addEventListener('focusin', note, true);
  const offSession = ctx.store.watch('session', () => loadHotkeys(ctx));
  loadHotkeys(ctx);
  return () => { removeEventListener('keydown', key); removeEventListener('pointerdown', note, true); removeEventListener('focusin', note, true); offSession(); clear(); };
}
