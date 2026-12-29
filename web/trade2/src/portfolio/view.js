/* The Portfolio's content, the same on phone and desktop: `top` gets the equity curve, the account tiles and the rule gauges;
   `perf` gets the performance cards. */

import { esc } from '../core/dom.js';
import { usd, pct, tone, usedPct, lossPct } from '../core/format.js';
import { loadHistory } from './history.js';
import { initCurve } from './curve.js';
import { initCards } from './cards.js';
import { lossRoom } from '../accounts/parts.js';

/* a 3/4 ring: how much of a limit or target is used */
/* the loss rules pass no 'of': value is the room left and why the line that explains it */
function gauge(label, frac, value, of, toneName, tip, why) {
  const f = Math.max(0, Math.min(1, frac || 0));
  const C = 2 * Math.PI * 30;
  const arc = C * 0.75;
  return '<div class="t2-g ' + toneName + '" role="img" aria-label="' + esc(label + ': ' + value + (of ? ' of ' + of : '') + '. ' + (why ? why + '. ' : '') + tip) + '"><svg viewBox="0 0 76 76" aria-hidden="true"><circle class="t2-gt" cx="38" cy="38" r="30" stroke-dasharray="' + arc + ' ' + C + '" transform="rotate(135 38 38)"/>'
    + (f > 0.004 ? '<circle class="t2-gv" cx="38" cy="38" r="30" stroke-dasharray="' + (arc * f).toFixed(1) + ' ' + C + '" transform="rotate(135 38 38)"/>' : '')
    + '</svg><b class="fig">' + (of ? usedPct : lossPct)(frac) + '%</b><span>' + label + '</span><small class="fig">' + value + (of ? ' <i>/ ' + of + '</i>' : '') + '</small>' + (why ? '<small class="fig pf-why"><i>' + why + '</i></small>' : '') + '</div>';
}

const lossTone = (f) => (f >= 0.9 ? 'no' : f >= 0.75 ? 'wa' : '');

export function mountPortfolioView(top, perf, ctx) {
  top.innerHTML = '<section class="t2-card t2-eq pf-eq"></section><div class="t2-tiles pf-tiles" data-tiles></div><section class="t2-card t2-gauges pf-gauges" data-gauges hidden></section>';
  const curve = initCurve(top.querySelector('.pf-eq'), ctx);
  const cards = initCards(perf, ctx);
  let key = '';
  let seq = 0;
  let dead = false;

  /* the figures that move with the price */
  function figures(a) {
    const r = a.rules;
    const used = a.equity > 0 ? Math.min(1, (a.marginUsed + a.orderMargin) / a.equity) : 0;
    top.querySelector('[data-tiles]').innerHTML = '<div><span>Balance</span><b class="fig">' + usd(a.balance) + '</b></div><div><span>Available</span><b class="fig">' + usd(a.available) + '</b></div>'
      + '<div><span>Today\u2019s PnL</span><b class="fig ' + tone(a.todayPnl) + '">' + usd(a.todayPnl, { sign: true }) + '</b></div>'
      + '<div><span>Margin Usage</span><b class="fig">' + pct(used, { sign: false, d: 1 }) + '</b><i class="t2-meter"><i style="width:' + (used * 100).toFixed(1) + '%"></i></i></div>';
    const g = top.querySelector('[data-gauges]');
    g.hidden = !r;
    if (!r) return;
    const k = (n) => usd(n, { d: 0 });
    const dayG = () => { const d = r.dailyLoss.used / r.dailyLoss.limit; const day = lossRoom(a, 'daily'); return gauge('Daily Loss', d, day.left + ' left', '', lossTone(d), 'Equity floor ' + usd(r.dailyLoss.floor), day.why); };
    const maxG = () => { const m = r.maxLoss.used / r.maxLoss.limit; const max = lossRoom(a, 'max'); return gauge('Max Loss', m, max.left + ' left', '', lossTone(m), 'Equity floor ' + usd(r.maxLoss.floor), max.why); };
    g.innerHTML = '<h2>Rules</h2><div class="t2-gs">' + (r.dailyLoss ? dayG() : '')
      + (r.maxLoss ? maxG() : '')
      + (r.profitTarget ? gauge('Target', r.profitTarget.progress / r.profitTarget.target, k(Math.max(0, r.profitTarget.progress)), k(r.profitTarget.target), 'sk', 'Profit target') : '') + '</div>';
  }

  async function load(a) {
    const n = ++seq;
    let h;
    try { h = await loadHistory(ctx, a); } catch (e) { h = null; }
    if (dead || n !== seq || ctx.store.get().accountId !== a.id) return;
    if (!h) {
      /* try again on the next account update */
      key = '';
      return;
    }
    curve.set(h);
    cards.set(h, a.id);
  }

  /* the history is read again after a fill or funding (the balance moves) or when equity has moved a few dollars */
  function tick() {
    const a = ctx.account();
    top.hidden = perf.hidden = !a;
    if (!a) return;
    figures(a);
    const k = [a.id, a.status, a.balance.toFixed(4), a.positionsCount, a.tradingDays, Math.round(a.equity / 5)].join(':');
    if (k === key) return;
    key = k;
    load(a);
  }

  tick();
  const off = ctx.store.watch(['accounts', 'accountId'], tick);
  /* Hide P&L Values: the curve and the cards are drawn again, not only the figures that move */
  const offHide = ctx.store.watch('prefs', (s, was) => {
    if (!!(s.prefs || {}).hidePnl === !!(was.prefs || {}).hidePnl) return;
    key = '';
    tick();
  });
  return () => { dead = true; off(); offHide(); curve.destroy(); cards.destroy(); };
}
