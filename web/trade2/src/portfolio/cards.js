/* The performance cards: stats, PnL calendar, markets, best and worst trades. All from the account's own fills and funding
   (stats.js). The calendar's month and picked day, and the markets' measure, are kept for the visit. */

import { on, esc } from '../core/dom.js';
import { coinIcon } from '../core/coins.js';
import { openShare, shareButton } from '../share/index.js';
import { usd, pct, num, tone, size, price, compactUsd, dateTimeUtc, timeUtc, pairName, isHidden } from '../core/format.js';
import { trades, summary, byDay, byMarket, dayOf } from './stats.js';

const DAY = 86400000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const view = { month: null, day: null, mode: 'pnl', acc: null };
const dash = '\u2013';

const money = (v) => (v == null ? dash : usd(v, { sign: true }));
/* "+212", "−1.2K": what fits in a calendar cell */
function short(v) {
  if (isHidden()) return '\u2022\u2022';
  const a = Math.abs(v);
  const s = a >= 1000 ? (a / 1000).toFixed(a >= 10000 ? 0 : 1) + 'K' : a >= 1 ? a.toFixed(0) : a.toFixed(2);
  return (v > 0 ? '+' : v < 0 ? '\u2212' : '') + s;
}

/* the 3/4 ring of the rule gauges */
function ring(frac) {
  const C = 2 * Math.PI * 30;
  const arc = C * 0.75;
  return '<div class="t2-g sk pf-ring"><svg viewBox="0 0 76 76" aria-hidden="true"><circle class="t2-gt" cx="38" cy="38" r="30" stroke-dasharray="' + arc + ' ' + C + '" transform="rotate(135 38 38)"/>'
    + (frac > 0.004 ? '<circle class="t2-gv" cx="38" cy="38" r="30" stroke-dasharray="' + (arc * frac).toFixed(1) + ' ' + C + '" transform="rotate(135 38 38)"/>' : '')
    + '</svg><b class="fig">' + (frac == null ? dash : Math.round(frac * 100) + '%') + '</b><span>Win Rate</span></div>';
}

const stat = (label, value, cls, sub) => '<div><span>' + label + '</span><b class="fig ' + (cls || '') + '">' + value + '</b>' + (sub ? '<small class="mu">' + sub + '</small>' : '') + '</div>';

export function initCards(el, ctx, opts = {}) {
  let data = null;

  const icon = (id) => coinIcon(ctx.market(id) || id, 20);
  const base = (id) => (ctx.market(id) || {}).base || pairName(id).replace(/-USD$/, '');

  function statsHtml(s) {
    return '<section class="t2-card pf-c pf-stats"><h2>Stats</h2><div class="pf-top">' + ring(s.winRate)
      + '<div class="pf-net"><span class="mu">Net PnL</span><b class="fig ' + tone(s.net) + '">' + money(s.net) + '</b><small class="mu">Realized PnL minus all fees and funding, including opening fees and funding on open positions</small>'
      + '<small class="mu fig">' + s.wins + (s.wins === 1 ? ' Win' : ' Wins') + ' \u00b7 ' + s.losses + (s.losses === 1 ? ' Loss' : ' Losses') + '</small></div></div>'
      + '<div class="pf-grid">'
      + stat('Trades', s.count, '', 'Closed')
      + stat('Profit Factor', s.factor == null ? dash : num(s.factor, 2), '', s.factor == null ? (s.count ? 'No Losses Yet' : '') : 'Won \u00f7 Lost')
      + stat('Avg Win', money(s.avgWin), s.avgWin ? 'up' : '')
      + stat('Avg Loss', money(s.avgLoss), s.avgLoss ? 'dn' : '')
      + stat('Best Trade', money(s.best && s.best.pnl), s.best ? tone(s.best.pnl) : '', s.best ? esc(base(s.best.market)) + ' ' + s.best.side : '')
      + stat('Worst Trade', money(s.worst && s.worst.pnl), s.worst ? tone(s.worst.pnl) : '', s.worst ? esc(base(s.worst.market)) + ' ' + s.worst.side : '')
      + stat('Fees Paid', usd(s.fees))
      + stat('Funding', money(s.funding), tone(s.funding), s.funding < -0.005 ? 'Net Paid' : s.funding > 0.005 ? 'Net Received' : '')
      + '</div><p class="pf-hint mu">Win Rate, Profit Factor, averages and Best / Worst use price PnL before fees and funding.</p></section>';
  }

  function calendarHtml(days) {
    const now = new Date(ctx.now());
    const first = data.fills.length ? new Date(data.fills[data.fills.length - 1].time) : now;
    const index = (d) => d.getUTCFullYear() * 12 + d.getUTCMonth();
    const month = view.month == null ? index(now) : Math.max(index(first), Math.min(index(now), view.month));
    view.month = month;
    const y = Math.floor(month / 12);
    const m = month % 12;
    const start = dayOf(Date.UTC(y, m, 1));
    const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const lead = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7;
    const today = dayOf(ctx.now());
    let max = 0;
    let total = 0;
    for (let i = 0; i < len; i++) {
      const d = days.get(start + i);
      if (d) { max = Math.max(max, Math.abs(d.pnl)); total += d.pnl; }
    }
    let cells = '<i></i>'.repeat(lead);
    for (let i = 0; i < len; i++) {
      const k = start + i;
      const d = days.get(k);
      const date = MONTHS[m] + ' ' + (i + 1);
      if (!d) { cells += '<span class="pf-day' + (k === today ? ' today' : '') + (k > today ? ' next' : '') + '"><em>' + (i + 1) + '</em></span>'; continue; }
      const closed = d.orders.size;
      const t = tone(d.pnl);
      const alpha = t && max ? (0.12 + 0.3 * Math.abs(d.pnl) / max).toFixed(2) : 0;
      cells += '<button type="button" class="pf-day has ' + t + (k === today ? ' today' : '') + '" data-day="' + k + '" aria-pressed="' + (view.day === k) + '" style="--a:' + alpha + '" aria-label="' + date + ': ' + (closed ? money(d.pnl) + ' realized, ' + closed + (closed === 1 ? ' closed trade' : ' closed trades') : 'no closed trades, ' + d.fills.length + (d.fills.length === 1 ? ' fill' : ' fills')) + '"><em>' + (i + 1) + '</em><b class="fig">' + (closed ? short(d.pnl) : '\u00b7') + '</b></button>';
    }
    const picked = view.day != null && view.day >= start && view.day < start + len ? days.get(view.day) : null;
    const payouts = 'A green day is not the same as a profitable day for payouts.';
    let list = '<p class="pf-hint mu">Pick a day to see its trades. Days are in UTC; PnL is before fees and funding. ' + payouts + '</p>';
    if (picked) {
      const d = new Date(view.day * DAY);
      list = '<div class="pf-dayh"><b>' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + '</b><span class="fig ' + tone(picked.pnl) + '">' + money(picked.pnl) + '</span></div><ul class="pf-list">'
        + picked.fills.map((f) => {
          const mk = ctx.market(f.market);
          const closes = String(f.direction).startsWith('Close');
          return '<li>' + icon(f.market) + '<span><b>' + esc(base(f.market)) + ' <i>' + esc(f.direction) + '</i></b><small class="mu fig">' + timeUtc(f.time) + ' \u00b7 ' + size(f.size, mk) + ' @ ' + price(f.price, mk) + '</small></span><b class="fig ' + (closes ? tone(f.realizedPnl) : 'mu') + '">' + (closes ? money(f.realizedPnl) : dash) + '</b></li>';
        }).join('') + '</ul><p class="pf-hint mu">' + payouts + '</p>';
    }
    return '<section class="t2-card pf-c pf-cal"><h2>PnL Calendar<span class="fig ' + tone(total) + '">' + money(total) + '</span></h2>'
      + '<div class="pf-month"><button type="button" class="pf-nav" data-month="-1" aria-label="Previous month"' + (month <= index(first) ? ' disabled' : '') + '>\u2039</button><b>' + MONTHS[m] + ' ' + y + '</b><button type="button" class="pf-nav" data-month="1" aria-label="Next month"' + (month >= index(now) ? ' disabled' : '') + '>\u203a</button></div>'
      + '<div class="pf-week mu">' + WEEK.map((w) => '<span>' + w + '</span>').join('') + '</div><div class="pf-days">' + cells + '</div>' + list + '</section>';
  }

  function marketsHtml() {
    const rows = byMarket(data.fills, view.mode);
    const max = Math.max(1e-9, ...rows.map((r) => Math.abs(r.value)));
    const pnl = view.mode === 'pnl';
    const seg = '<div class="t2-seg pf-seg" role="group" aria-label="Measure">' + [['pnl', 'PnL'], ['volume', 'Volume']].map(([k, l]) => '<button type="button" data-mode="' + k + '" aria-pressed="' + (view.mode === k) + '">' + l + '</button>').join('') + '</div>';
    return '<section class="t2-card pf-c pf-mix"><h2>Markets' + seg + '</h2>' + (rows.length
      ? '<ul class="pf-bars">' + rows.map((r) => '<li>' + icon(r.market) + '<b>' + esc(base(r.market)) + '</b><span class="pf-bar"><i class="' + (pnl ? tone(r.value) : 'vol') + '" style="width:' + Math.max(2, Math.abs(r.value) / max * 100).toFixed(1) + '%"></i></span><span class="fig ' + (pnl ? tone(r.value) : '') + '">' + (pnl ? money(r.value) : compactUsd(r.value)) + '</span><small class="mu fig">' + pct(r.share, { sign: false, d: 0 }) + '</small></li>').join('') + '</ul>'
        + '<p class="pf-hint mu">' + (pnl ? 'Realized PnL by market, before fees and funding. The percent is each market\u2019s share of all gains and losses.' : 'Traded value by market, opens and closes.') + '</p>'
      : '<div class="empty"><b>No Closed Trades Yet</b>Close a position to see your PnL by market.</div>') + '</section>';
  }

  function rankHtml(s) {
    const list = (title, rows, none) => '<div><h3>' + title + '</h3>' + (rows.length
      ? '<ul class="pf-list">' + rows.map((t) => '<li>' + icon(t.market) + '<span><b>' + esc(base(t.market)) + ' <i>' + t.side + '</i></b><small class="mu fig">' + dateTimeUtc(t.time) + ' UTC</small></span><b class="fig ' + tone(t.pnl) + '">' + money(t.pnl) + '</b>'
        /* the card shows one closing fill, so a trade closed in several has none: its figure would not match */
        + (t.fills === 1 ? shareButton(base(t.market) + ' ' + t.side + ' trade').replace('data-act="share"', () => 'data-act="share" data-fill="' + esc(t.fillId) + '"') : '<i class="sh-btn" aria-hidden="true"></i>') + '</li>').join('') + '</ul>'
      : '<p class="pf-none mu">' + none + '</p>') + '</div>';
    return '<section class="t2-card pf-c pf-rank"><h2>Best And Worst Trades</h2><div class="pf-two">' + list('Best', s.top, 'No winning trades yet.') + list('Worst', s.bottom, 'No losing trades yet.') + '</div></section>';
  }

  function render() {
    if (!data) return;
    /* keep the keyboard focus on the same control through a redraw */
    const f = el.contains(document.activeElement) ? document.activeElement : null;
    const attr = f && ['data-day', 'data-month', 'data-mode', 'data-fill'].find((a) => f.hasAttribute(a));
    const sel = attr ? '[' + attr + '="' + f.getAttribute(attr) + '"]' : '';
    const sample = data.sample ? '<span class="pill">Sample Data</span>' : '';
    const head = '<div class="pf-head"><h2>Performance</h2>' + sample + '</div>';
    if (!data.fills.length && !data.funding.length) {
      el.innerHTML = head + '<section class="t2-card pf-c pf-empty"><div class="empty"><b>No Trades Yet</b>Your stats, PnL calendar and best trades appear here after your first trade.</div></section>';
      return;
    }
    const s = summary(trades(data.fills), data.fills, data.funding);
    const all = !opts.only;
    el.innerHTML = head + (all ? statsHtml(s) : '') + calendarHtml(byDay(data.fills)) + (all ? marketsHtml() : '') + rankHtml(s);
    if (sel) { const b = el.querySelector(sel); if (b) b.focus({ preventScroll: true }); }
  }

  const offs = [
    on(el, 'click', '[data-day]', (e, b) => { const k = Number(b.dataset.day); view.day = view.day === k ? null : k; render(); }),
    on(el, 'click', '[data-month]', (e, b) => { view.month += Number(b.dataset.month); view.day = null; render(); }),
    on(el, 'click', '[data-mode]', (e, b) => { view.mode = b.dataset.mode; render(); }),
    on(el, 'click', '[data-fill]', (e, b) => openShare(ctx, { accountId: view.acc, fillId: b.dataset.fill }))
  ];
  let key = '';
  return {
    set(h, accountId) {
      if (view.acc !== accountId) { view.acc = accountId; view.month = null; view.day = null; }
      const k = [accountId, h.fills.length, h.fills.length ? h.fills[0].id : '', h.funding.length, h.funding.length ? h.funding[0].id : '', dayOf(ctx.now()), isHidden()].join(':');
      data = h;
      if (k === key) return;
      key = k;
      render();
    },
    destroy() { offs.forEach((f) => f()); }
  };
}
