/* Keyboard shortcuts (spec §12). The shell owns market search, the timeframe digits and the help list; the chart owns its
   drawing and undo keys, and anything it already handled (preventDefault) is left alone. No single key sends an order.
   Trading keys (feature 4, trade-keys.js): only with prefs.tradeKeys on, only with Shift, never while typing. */

import { TIMEFRAMES } from '../engine/adapter.js';
import { openShortcuts } from './menu.js';
import { initTradeKeys } from './trade-keys.js';

const TF = { '1': '1m', '5': '5m', '15': '15m', '60': '1h', '240': '4h', '1440': '1d', '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d', 'd': '1d', 'h': '1h' };

export function initKeys(root, ctx) {
  let buf = '';
  let timer = null;
  let hud = null;
  const trade = initTradeKeys(ctx);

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
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); search(); return; }
    if (!typing && trade(e)) { e.preventDefault(); clear(); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    const inChart = !!(t && t.closest && t.closest('[data-mount="chart"]'));
    /* with focus in the chart, "/" belongs to the chart (indicators, spec §5.5) */
    if (e.key === '/') { if (!inChart) { e.preventDefault(); search(); } return; }
    if (e.key === '?') { e.preventDefault(); openShortcuts(ctx); return; }
    if (!inChart && t !== document.body) return;
    if (buf && e.key === 'Enter') {
      e.preventDefault();
      const tf = TF[buf.toLowerCase()];
      if (tf && TIMEFRAMES.includes(tf)) ctx.store.set({ tf });
      else ctx.toast({ title: 'No Such Timeframe', body: buf, tone: 'wa' });
      clear();
    } else if (buf && e.key === 'Escape') clear();
    else if (buf && e.key === 'Backspace') { e.preventDefault(); buf = buf.slice(0, -1); if (buf) show(); else clear(); }
    else if (/^[0-9]$/.test(e.key) || (buf && /^[mhd]$/i.test(e.key))) {
      if (buf.length < 4) { buf += e.key; show(); }
    } else if (!buf && /^[a-z]$/i.test(e.key) && ctx.store.get().layout !== 'phone') {
      e.preventDefault();
      search(e.key);
    }
  }

  addEventListener('keydown', key);
  return () => { removeEventListener('keydown', key); clear(); };
}
