/* AREA: tables (STARTER). Positions, Open Orders, Order History, Trade History and Funding History for the selected account.
   Desktop: one table per tab (variant ''); phone: cards (variant 'phone' under the chart, 'portfolio' on the Portfolio screen).
   Rows are keyed: when the set of rows is unchanged only the cells' text changes, so buttons are never replaced under a finger.
   The tables lane builds spec §7 and §10.5: two-line cells, sorting, This Market Only, TP / SL popover, Close Limit, inline order
   edit, Close All modal listing each position, skeleton loading, card swipe (pointer events, axis lock after 8px). */

import { esc, on, setText } from '../core/dom.js';
import { price, size, usd, pct, funding, dateTime, tone, TYPE_LABEL } from '../core/format.js';

const TABS = [['positions', 'Positions'], ['orders', 'Open Orders'], ['history', 'Order History'], ['fills', 'Trade History'], ['funding', 'Funding History']];
const PHONE_TABS = [['positions', 'Positions'], ['orders', 'Orders'], ['history', 'History']];

const EMPTY = {
  positions: ['No Open Positions', 'Your positions show here after your first fill.'],
  orders: ['No Open Orders', 'Limit, stop and TP / SL orders wait here.'],
  history: ['No Orders Yet', 'Filled and cancelled orders show here.'],
  fills: ['No Trades Yet', 'Fills show here with price, fee and realized PnL.'],
  funding: ['No Funding Yet', 'Funding is paid or received every hour on open positions.']
};

function columns(ctx, tab) {
  const M = (r) => ctx.market(r.market);
  const sideCls = (s) => (s === 'buy' || s === 'long' ? 'up' : 'dn');
  const C = (h, f, cls) => ({ h, f, cls: cls || '' });
  const title = (s) => s.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  if (tab === 'positions') return [
    C('Market', (r) => [r.market + ' · ' + (r.side === 'long' ? 'Long' : 'Short') + ' ' + r.leverage + '×', sideCls(r.side)]),
    C('Size', (r) => [size(r.size, M(r)) + ' ' + M(r).base, sideCls(r.side)]),
    C('Value', (r) => [usd(r.notional)]),
    C('Entry Price', (r) => [price(r.entryPrice, M(r))]),
    C('Mark Price', (r) => [price(r.markPrice, M(r))]),
    C('Liq. Price', (r) => [r.liqPrice ? price(r.liqPrice, M(r)) : '\u2013', 'wa']),
    C('Margin', (r) => [usd(r.margin) + ' ' + (r.marginMode === 'cross' ? 'Cross' : 'Isolated')]),
    C('Unrealized PnL (ROE)', (r) => [usd(r.unrealizedPnl, { sign: true }) + ' (' + pct(r.roe) + ')', tone(r.unrealizedPnl)]),
    C('TP / SL', (r) => [(r.tp ? price(r.tp, M(r)) : '\u2013') + ' / ' + (r.sl ? price(r.sl, M(r)) : '\u2013')]),
    C('Close', null, 'act')
  ];
  if (tab === 'orders') return [
    C('Time', (r) => [dateTime(r.createdAt), 'mu']),
    C('Market', (r) => [r.market]),
    C('Type', (r) => [(TYPE_LABEL[r.type] || r.type) + (r.wholePosition ? ' · Position' : '')]),
    C('Side', (r) => [r.side === 'buy' ? 'Buy' : 'Sell', sideCls(r.side)]),
    C('Price', (r) => [r.price ? price(r.price, M(r)) : 'Market']),
    C('Size', (r) => [r.wholePosition ? 'Whole Position' : size(r.size, M(r))]),
    C('Filled', (r) => [r.size ? Math.round(r.filled / r.size * 100) + '%' : '\u2013']),
    C('Reduce Only', (r) => [r.reduceOnly ? 'Yes' : 'No']),
    C('Trigger', (r) => [r.triggerPrice ? 'Mark ' + (r.side === 'buy' ? (r.type === 'stop-loss' ? '≥ ' : r.type === 'take-profit' ? '≤ ' : '≥ ') : (r.type === 'stop-loss' ? '≤ ' : r.type === 'take-profit' ? '≥ ' : '≤ ')) + price(r.triggerPrice, M(r)) : '\u2013']),
    C('', null, 'act')
  ];
  if (tab === 'history') return [
    C('Time', (r) => [dateTime(r.updatedAt), 'mu']), C('Market', (r) => [r.market]), C('Type', (r) => [TYPE_LABEL[r.type] || r.type]),
    C('Side', (r) => [r.side === 'buy' ? 'Buy' : 'Sell', sideCls(r.side)]), C('Price', (r) => [r.avgFillPrice ? price(r.avgFillPrice, M(r)) : r.price ? price(r.price, M(r)) : 'Market']),
    C('Size', (r) => [size(r.size, M(r))]), C('Filled', (r) => [size(r.filled, M(r))]), C('Status', (r) => [title(r.status)]), C('Order ID', (r) => [r.id, 'mu'])
  ];
  if (tab === 'fills') return [
    C('Time', (r) => [dateTime(r.time), 'mu']), C('Market', (r) => [r.market]), C('Direction', (r) => [r.direction || (r.side === 'buy' ? 'Buy' : 'Sell'), sideCls(r.side)]),
    C('Price', (r) => [price(r.price, M(r))]), C('Size', (r) => [size(r.size, M(r))]), C('Value', (r) => [usd(r.price * r.size)]), C('Fee', (r) => [usd(r.fee)]),
    C('Realized PnL', (r) => [r.realizedPnl ? usd(r.realizedPnl, { sign: true }) : '\u2013', tone(r.realizedPnl)]),
    C('Role', (r) => [r.kind === 'order' ? (r.liquidity === 'maker' ? 'Maker' : 'Taker') : (TYPE_LABEL[r.kind] || title(r.kind))])
  ];
  return [
    C('Time', (r) => [dateTime(r.time), 'mu']), C('Market', (r) => [r.market]), C('Position Size', (r) => [(r.side === 'long' ? '' : '\u2212') + size(r.positionSize, M(r)), sideCls(r.side)]),
    C('Rate', (r) => [funding(r.rate)]), C('Payment', (r) => [usd(r.payment, { sign: true }), tone(r.payment)])
  ];
}

function actionHtml(tab, r, canClose) {
  if (!canClose) return '';
  if (tab === 'positions') return '<button class="btn sm" data-close="' + esc(r.market) + '">Market</button>';
  if (tab === 'orders') return '<button class="btn sm tb-red" data-cancel="' + esc(r.id) + '">Cancel</button>';
  return '';
}

function mountTables(el, ctx, opts) {
  const phone = opts.variant === 'phone' || opts.variant === 'portfolio';
  const tabs = phone ? PHONE_TABS : TABS;
  el.classList.add('tb', phone ? 'tb-phone' : 'tb-desk');
  let tab = 'positions';
  let data = { positions: [], orders: [], history: [], fills: [], funding: [] };
  let keys = '';
  let unsub = () => {};
  let unsubEv = () => {};

  el.innerHTML = '<div class="tb-tabs" role="tablist" aria-label="Positions and orders">' + tabs.map(([k, l]) => '<button role="tab" data-tab="' + k + '" aria-selected="' + (k === tab) + '">' + l + (k === 'positions' || k === 'orders' ? ' <span data-n="' + k + '"></span>' : '') + '</button>').join('')
    + '<span class="tb-sp"></span><button class="btn sm tb-red tb-all" data-all hidden></button></div><div class="tb-body"></div>';

  const canClose = () => { const a = ctx.account(); return !!(a && a.canClose); };

  function paint() {
    const body = el.querySelector('.tb-body');
    setText(el.querySelector('[data-n="positions"]'), '(' + data.positions.length + ')');
    setText(el.querySelector('[data-n="orders"]'), '(' + data.orders.length + ')');
    const all = el.querySelector('[data-all]');
    all.hidden = !canClose() || !((tab === 'positions' && data.positions.length) || (tab === 'orders' && data.orders.length));
    setText(all, tab === 'positions' ? 'Close All' : 'Cancel All');
    if (!ctx.store.get().session.signedIn) {
      if (keys !== 'out') { keys = 'out'; body.innerHTML = '<div class="empty"><b>Sign In To See Your Positions</b><a href="#" data-signin>Sign In To Trade</a></div>'; }
      return;
    }
    const rows = tab === 'history' && phone ? data.history : data[tab];
    const cols = columns(ctx, tab);
    const k = tab + ':' + canClose() + ':' + rows.map((r) => r.id || r.market).join(',');
    if (k !== keys) {
      keys = k;
      if (!rows.length) { body.innerHTML = '<div class="empty"><b>' + EMPTY[tab][0] + '</b>' + EMPTY[tab][1] + '</div>'; return; }
      if (phone) {
        body.innerHTML = rows.map((r) => '<div class="tb-card" data-key="' + esc(r.id || r.market) + '">' + cols.filter((c) => c.f).map((c, i) => '<div class="tb-kv' + (i === 0 ? ' head' : '') + '"><span>' + esc(c.h) + '</span><b class="num" data-c="' + i + '"></b></div>').join('') + (actionHtml(tab, r, canClose()) ? '<div class="tb-act">' + actionHtml(tab, r, canClose()).replace('>Market<', '>Close Market<') + '</div>' : '') + '</div>').join('');
      } else {
        body.innerHTML = '<table><thead><tr>' + cols.map((c) => '<th>' + esc(c.h) + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr data-key="' + esc(r.id || r.market) + '">' + cols.map((c, i) => (c.f ? '<td class="num" data-c="' + i + '"></td>' : '<td class="act">' + actionHtml(tab, r, canClose()) + '</td>')).join('') + '</tr>').join('') + '</tbody></table>';
      }
    }
    const fcols = phone ? cols.filter((c) => c.f) : cols;
    const rowEls = body.querySelectorAll('[data-key]');
    rows.forEach((r, ri) => {
      const rowEl = rowEls[ri];
      if (!rowEl) return;
      fcols.forEach((c, i) => {
        if (!c.f) return;
        const cell = rowEl.querySelector('[data-c="' + i + '"]');
        if (!cell) return;
        const [txt, cls] = c.f(r);
        setText(cell, txt);
        const want = 'num ' + (cls || '');
        if (cell.className !== want) cell.className = want;
      });
    });
  }

  async function loadHistory() {
    const id = ctx.store.get().accountId;
    if (!id) return;
    const [history, fills, fund] = await Promise.all([ctx.engine.getOrderHistory(id, { limit: 100 }), ctx.engine.getFills(id, { limit: 100 }), ctx.engine.getFundingHistory(id, { limit: 100 })]);
    if (id !== ctx.store.get().accountId) return;
    data = { ...data, history, fills, funding: fund };
    paint();
  }

  function watch() {
    unsub();
    unsubEv();
    const id = ctx.store.get().accountId;
    data = { positions: [], orders: [], history: [], fills: [], funding: [] };
    keys = '';
    if (!id) { paint(); return; }
    unsub = ctx.engine.subscribe('account', { accountId: id }, (p) => { data.positions = p.positions; data.orders = p.orders; paint(); });
    unsubEv = ctx.engine.subscribe('events', { accountId: id }, (ev) => { if (ev.type === 'fill' || ev.type === 'order' || ev.type === 'funding' || ev.type === 'notice') loadHistory(); });
    loadHistory();
  }

  watch();
  const act = async (p) => {
    const r = await p;
    if (r && r.ok === false) ctx.toast({ title: 'Order Rejected', body: r.message, tone: 'no' });
  };
  const offs = [
    on(el, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; el.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); keys = ''; paint(); }),
    on(el, 'click', '[data-close]', (e, b) => {
      const p = data.positions.find((x) => x.market === b.dataset.close);
      if (!p) return;
      const m = ctx.market(p.market);
      ctx.confirm({
        title: 'Close ' + p.market + ' At Market',
        body: 'Close ' + (p.side === 'long' ? 'Long ' : 'Short ') + size(p.size, m) + ' ' + m.base + ' at market price now? Estimated PnL ' + usd(p.unrealizedPnl, { sign: true }) + '.',
        yes: 'Close At Market', tone: 'no',
        onYes: () => act(ctx.engine.closePosition({ accountId: ctx.store.get().accountId, market: p.market }))
      });
    }),
    on(el, 'click', '[data-cancel]', (e, b) => act(ctx.engine.cancelOrder({ accountId: ctx.store.get().accountId, orderId: b.dataset.cancel }))),
    on(el, 'click', '[data-signin]', (e) => { e.preventDefault(); ctx.signIn(); }),
    on(el, 'click', '[data-all]', () => {
      const id = ctx.store.get().accountId;
      const n = tab === 'positions' ? data.positions.length : data.orders.length;
      const total = data.positions.reduce((a, p) => a + p.unrealizedPnl, 0);
      ctx.confirm(tab === 'positions'
        ? { title: 'Close All Positions', body: 'Close ' + n + (n === 1 ? ' position' : ' positions') + ' at market price now? Est. total PnL ' + usd(total, { sign: true }) + '. Waiting TP / SL orders on them are cancelled.', yes: 'Close All At Market', tone: 'no', onYes: () => act(ctx.engine.closeAll({ accountId: id })) }
        : { title: 'Cancel ' + n + (n === 1 ? ' Order' : ' Orders') + '?', body: 'This cancels every open order on this account, including TP / SL.', yes: 'Cancel All', tone: 'no', onYes: () => act(ctx.engine.cancelAll({ accountId: id })) });
    }),
    ctx.store.watch(['accountId', 'session'], watch)
  ];
  return () => { unsub(); unsubEv(); offs.forEach((f) => f()); };
}

export const MOUNTS = { tables: mountTables };
