/* The Portfolio's content, the same on phone and desktop, in three sections (folio in the store, the address
   #/portfolio/<section>):
   - Analytics: analytics.js for evaluation, funded and competition accounts; for Practice the equity curve, the account
     tiles and the performance cards built from its own history (mountBasic below).
   - Trades: positions, trade history and funding. Orders: open orders and order history. Both are the trade screen's tables. */

import { esc, on } from '../core/dom.js';
import { usd, usedPct, lossPct } from '../core/format.js';
import { loadHistory } from './history.js';
import { initCurve } from './curve.js';
import { initCards } from './cards.js';
import { lossRoom } from '../accounts/parts.js';
import { tilesHtml } from './tiles.js';
import { hasAnalytics, mountAnalytics } from './analytics.js';
import { MOUNTS as TABLES } from '../tables/index.js';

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

const SECTIONS = [['analytics', 'Analytics'], ['trades', 'Trades'], ['orders', 'Orders']];

export function mountPortfolioView(host, ctx) {
  host.innerHTML = '<div class="pf-secs" role="tablist" aria-label="Portfolio sections">' + SECTIONS.map(([k, l]) => '<button type="button" role="tab" data-sec="' + k + '">' + l + '</button>').join('') + '</div><div data-secbody></div>';
  const body = host.querySelector('[data-secbody]');
  const phone = ctx.store.get().layout === 'phone';
  let shown = '';
  let undo = () => {};
  /* accounts SkyX turned out to have no analytics for (the server says so) */
  const plain = new Set();

  function show() {
    const sec = ctx.store.get().folio.section;
    const a = ctx.account();
    const kind = sec !== 'analytics' ? sec : hasAnalytics(ctx, a) && !plain.has(a.id) ? 'analytics' : 'basic';
    host.querySelectorAll('[data-sec]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.sec === sec)));
    host.dataset.kind = kind;
    const next = kind + ':' + (kind === 'analytics' && a ? a.id : '');
    if (next === shown) return;
    shown = next;
    undo();
    body.innerHTML = '<div></div>';
    const el = body.firstElementChild;
    if (kind === 'analytics') undo = mountAnalytics(el, ctx, { onBasic: () => { plain.add(a.id); show(); } });
    else if (kind === 'basic') {
      /* the two-column card grid is the desktop's; a phone stacks the plain cards */
      if (!phone) el.className = 'pf-page';
      el.innerHTML = '<div class="t2-port pf-top-part"></div><div class="t2-port pf-perf"></div>';
      undo = mountBasic(el.firstElementChild, el.lastElementChild, ctx);
    } else {
      el.innerHTML = (phone && kind === 'trades' ? '<div class="t2-inset" data-summary></div>' : '') + '<section class="t2-card pf-tables"></section>';
      const sum = el.querySelector('[data-summary]');
      const offSum = sum ? ctx.mounts.run('portfolio-summary', sum, ctx, {}) : () => {};
      const offTables = TABLES.tables(el.querySelector('.pf-tables'), ctx, { variant: phone ? 'portfolio' : '', section: kind });
      undo = () => { offSum(); offTables(); };
    }
  }

  /* the engine reads an account's full figures (Available, Today's PnL) while someone follows it; on a phone nothing else
     on this screen does */
  let unfollow = () => {};
  let followed = null;
  function follow() {
    const a = ctx.account();
    if ((a && a.id) === followed) return;
    followed = a && a.id;
    unfollow();
    unfollow = followed ? ctx.engine.subscribe('account', { accountId: followed }, () => {}) : () => {};
  }
  const offFollow = ctx.store.watch(['accountId', 'accounts'], follow);
  follow();

  const offs = [offFollow, () => unfollow(), on(host, 'click', '[data-sec]', (e, b) => ctx.router.folio({ section: b.dataset.sec })), ctx.store.watch(['folio', 'accountId', 'accounts'], show)];
  show();
  return () => { offs.forEach((f) => f()); undo(); };
}

function mountBasic(top, perf, ctx) {
  top.innerHTML = '<section class="t2-card t2-eq pf-eq"></section><div class="t2-tiles pf-tiles" data-tiles></div><section class="t2-card t2-gauges pf-gauges" data-gauges hidden></section>';
  const curve = initCurve(top.querySelector('.pf-eq'), ctx);
  const cards = initCards(perf, ctx);
  let key = '';
  let seq = 0;
  let dead = false;

  /* the figures that move with the price */
  function figures(a) {
    const r = a.rules;
    top.querySelector('[data-tiles]').innerHTML = tilesHtml(a);
    const g = top.querySelector('[data-gauges]');
    g.hidden = !r;
    if (!r) return;
    const k = (n) => usd(n, { d: 0 });
    const dayG = () => { if (r.dailyLoss.stale) return gauge('Daily Loss', 0, 'Updating', '', '', 'Limit ' + k(r.dailyLoss.limit), 'Today\u2019s 00:00 UTC start is on its way'); const d = r.dailyLoss.used / r.dailyLoss.limit; const day = lossRoom(a, 'daily'); return gauge('Daily Loss', d, day.left + ' left', '', lossTone(d), 'Equity floor ' + usd(r.dailyLoss.floor), day.why); };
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
