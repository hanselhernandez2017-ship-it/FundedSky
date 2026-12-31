/* AREA: tables (spec §7, §10.5, §10.6). Positions, Open Orders, Order History, Trade History and Funding History.
   Desktop: one table per tab (variant ''). Phone: cards (variant 'phone' under the chart, 'portfolio' on the Portfolio
   screen, which always shows all markets). Rows are keyed by position market / order id and updated part by part, so ticks
   never replace a button, an open editor or a swiped card. Order of the rows is held while the pointer is on them.
   Files: rows.js (columns and cards), editors.js (popovers / sheets), swipe.js (card swipe). The News, Economic Calendar and
   Trading Hours tabs after them are feeds/. */

import { hasCopyColumn, toggleCopyRow, openAction } from '../copy/history.js';
import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { size, price, usd, tone, pairName } from '../core/format.js';
import { columns, cardParts } from './rows.js';
import { bindTips } from '../markets/tip.js';
import { openEditor, tpslForm, closeLimitForm, orderForm, closeConfirm, parseNum, report, send } from './editors.js';
import { createSwipe } from './swipe.js';
import { openMenu } from './quick.js';
import { openShare } from '../share/index.js';
import { closePart, reverse, breakEven } from './quickrun.js';
import { confirmOrder } from '../ticket/confirm.js';
import { flattenAll } from '../shell/flatten.js';
import { openExport } from '../portfolio/export.js';
import { levelCancelled } from '../core/level-text.js';
import { FEED_TABS, FEED_PHONE_TABS, isFeed, createFeed, tabStrip } from '../feeds/index.js';

const TABS = [['positions', 'Positions'], ['orders', 'Open Orders'], ['history', 'Order History'], ['fills', 'Trade History'], ['funding', 'Funding History']];
const PHONE_TABS = [['positions', 'Positions'], ['orders', 'Orders'], ['history', 'History']];
const SUB_TABS = [['history', 'Orders'], ['fills', 'Trades'], ['funding', 'Funding']];
const PAST = ['history', 'fills', 'funding'];
const RANGES = [['1', '24h', 'Last 24 Hours'], ['7', '7d', 'Last 7 Days'], ['30', '30d', 'Last 30 Days'], ['90', '90d', 'Last 90 Days']];
const PAGE = 50;

const EMPTY = {
  positions: ['No Open Positions', 'Your positions show here after your first fill.'],
  orders: ['No Open Orders', 'Limit, stop and TP / SL orders wait here.'],
  history: ['No Orders Yet', 'Filled and cancelled orders show here.'],
  fills: ['No Trades Yet', 'Fills show here with price, fee and realized PnL.'],
  funding: ['No Funding Yet', 'Funding is paid or received every hour on open positions.']
};
const EMPTY_ICON = { positions: ICON.wallet, orders: ICON.list, history: ICON.list, fills: ICON.candle, funding: ICON.wallet };
const NOUN = { positions: 'Positions', orders: 'Orders', history: 'Order History', fills: 'Trades', funding: 'Funding' };

/* kept across re-mounts (screen or layout changes) for the length of the visit */
const view = { tab: 'positions', sub: 'history', range: '30', sort: {}, limit: PAGE };

/* the Portfolio's Trades and Orders sections: their own tabs, and their own tab and range for the visit */
const SECTION_TABS = { trades: [['positions', 'Positions'], ['fills', 'Trade History'], ['funding', 'Funding']], orders: [['orders', 'Open Orders'], ['history', 'Order History']] };
const SECTION_VIEWS = { trades: { tab: 'positions', sub: 'fills', range: '30', sort: {}, limit: PAGE }, orders: { tab: 'orders', sub: 'history', range: '30', sort: {}, limit: PAGE } };

const keyOf = (tab, r) => (tab === 'positions' ? r.market : r.id);
const timeOf = (r) => r.time || r.updatedAt || r.createdAt || r.openedAt || 0;

function mountTables(el, ctx, opts) {
  const phone = opts.variant === 'phone' || opts.variant === 'portfolio';
  const sec = SECTION_TABS[opts.section] ? opts.section : '';
  const st = sec ? SECTION_VIEWS[sec] : view;
  /* all markets, and the page scrolls rather than the panel */
  const portfolio = opts.variant === 'portfolio' || !!sec;
  /* News, Economic Calendar and Trading Hours (feeds/) sit after the account's tabs; not on the Portfolio screen */
  const tabs = sec ? SECTION_TABS[sec] : portfolio ? PHONE_TABS : phone ? PHONE_TABS.concat(FEED_PHONE_TABS) : TABS.concat(FEED_TABS);
  el.classList.add('tb', phone ? 'tb-phone' : 'tb-desk');
  el.dataset.tour = 'positions';
  const status = {};
  let menu = null;
  if (portfolio) el.classList.add('tb-port');
  if (sec) el.classList.add('tb-sec');
  let data = {};
  let loaded = {};
  let failed = {};
  let unsub = () => {};
  let unsubEv = () => {};
  let editor = null;
  let inline = null;
  let shape = '';
  let hover = false;
  let gen = 0;
  const cache = new Map();

  const ranges = '<span class="tb-ranges" data-ranges role="group" aria-label="Time range" hidden>' + RANGES.map(([v, l, long]) => '<button class="tb-chip" data-days="' + v + '" aria-label="' + long + '" title="' + long + '">' + l + '</button>').join('') + '</span>';
  /* the phone trade screen links on to the Portfolio screen from the end of the tab row (design A, no bottom menu) */
  const more = phone && !portfolio ? '<a class="tb-pf" href="#/portfolio">Portfolio ' + ICON.chev + '</a>' : '';
  el.innerHTML = '<div class="tb-bar"><div class="tb-tabs" role="tablist" aria-label="Positions and orders">' + tabs.map(([k, l]) => '<button role="tab" data-tab="' + k + '">' + l + (k === 'positions' || k === 'orders' ? ' <span data-n="' + k + '"></span>' : '') + '</button>').join('') + '</div>' + more
    + (phone ? '' : '<div class="tb-tools">' + ranges + '<label class="tb-check"' + (sec ? ' hidden' : '') + '><input type="checkbox" data-only>This Market Only</label><button class="btn sm tb-csv" data-act="export" hidden>Export CSV</button><button class="btn sm tb-red tb-all" data-act="all" hidden>Cancel All</button><button class="btn sm tb-red tb-all" data-act="closeall" title="Cancel all orders and close all positions on this account" hidden>Close All</button></div>')
    + '</div>'
    + (phone ? '<div class="tb-sub" hidden><span class="tb-subtabs">' + (sec ? [] : SUB_TABS).map(([k, l]) => '<button class="tb-chip" data-sub="' + k + '">' + l + '</button>').join('') + '</span>' + ranges + '<button class="btn sm tb-csv" data-act="export">Export CSV</button></div><div class="tb-bulk" hidden>' + (portfolio ? '' : '<span class="tb-scope" role="group" aria-label="Markets shown"><button class="tb-chip" data-scope="">All Markets</button><button class="tb-chip" data-scope="1"></button></span>') + '<span class="tb-bulkbtns"><button class="btn sm tb-red" data-act="all">Cancel All</button><button class="btn sm tb-red" data-act="closeall">Close All</button></span></div>' : '')
    + '<div class="tb-body"></div>'
    + (phone ? '' : '<div class="tb-total-row" hidden><span>Unrealized PnL <b data-t-pnl></b></span><span>Margin Used <b data-t-margin></b></span><span>Account Leverage <b data-t-lev></b></span></div>');
  const body = el.querySelector('.tb-body');
  const range = el.querySelector('[data-ranges]');
  const foot = el.querySelector('.tb-total-row');
  const swipe = phone ? createSwipe(body) : null;
  const feed = createFeed(body, ctx);
  const strip = tabStrip(el.querySelector('.tb-tabs'));

  const accountId = () => ctx.store.get().accountId;
  const onlyThis = () => !portfolio && !!(ctx.store.get().prefs || {}).tbThisMarket;
  /* what the quick actions check: the account, each market's status and the price feed */
  const env = (id) => ({ account: ctx.account(id), status: (market) => status[market] || ctx.market(market), conn: ctx.store.get().conn });
  const perms = () => {
    const a = ctx.account();
    return { canClose: !!(a && a.canClose), canCancel: !!a && a.status !== 'breached' && a.status !== 'passed', env: env() };
  };
  const current = () => {
    if (sec) return st.tab;
    if (isFeed(st.tab)) return portfolio ? 'positions' : st.tab;
    return phone ? (st.tab === 'positions' || st.tab === 'orders' ? st.tab : st.sub) : st.tab;
  };

  /* rows of the tab on screen: market filter, date range, then sort (newest first by default) */
  /* the desktop panel is narrow below about 1100px (screens under about 1420px wide): see columns() in rows.js */
  const narrow = () => !phone && el.clientWidth > 0 && el.clientWidth < 1100;
  const tight = () => !phone && el.clientWidth > 0 && el.clientWidth < 1350;

  function rowsOf(tab, cols) {
    let rows = data[tab] || [];
    if (onlyThis()) rows = rows.filter((r) => r.market === ctx.store.get().market);
    if (PAST.includes(tab)) {
      const from = ctx.now() - Number(st.range) * 86400e3;
      rows = rows.filter((r) => timeOf(r) >= from);
    }
    const sort = st.sort[tab];
    const c = sort && cols && cols.find((x) => x.id === sort.id);
    const get = c ? c.sort : timeOf;
    const dir = c && sort.dir === 'asc' ? 1 : -1;
    return rows.slice().sort((a, b) => { const x = get(a); const y = get(b); return x === y ? 0 : (x > y ? 1 : -1) * dir; });
  }

  function chrome(tab) {
    el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === (phone && !sec && PAST.includes(tab) ? 'history' : tab))));
    for (const k of ['positions', 'orders']) {
      const n = el.querySelector('[data-n="' + k + '"]');
      if (!n) continue;
      setText(n, loaded[k] ? String(data[k].length) : '');
      n.classList.toggle('zero', !!loaded[k] && !data[k].length);
    }
    el.querySelectorAll('[data-days]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.days === st.range)));
    const past = PAST.includes(tab);
    const signedIn = ctx.store.get().session.signedIn;
    const p = perms();
    const open = tab === 'positions' || tab === 'orders';
    const listed = open && loaded[tab] ? rowsOf(tab).length : 0;
    const show = signedIn && tab === 'orders' && listed > 0 && p.canCancel;
    el.querySelector('[data-act="all"]').hidden = !show;
    /* account-wide; its confirm can narrow it to this market */
    /* a halted or paused account takes no closes: the button stays, disabled, like the rows' Read Only */
    const a = ctx.account();
    const stopped = !!a && a.status === 'halted';
    const any = (loaded.positions && data.positions.length > 0 && (p.canClose || stopped)) || (loaded.orders && data.orders.length > 0 && p.canCancel);
    const closeBtn = el.querySelector('[data-act="closeall"]');
    closeBtn.hidden = !(signedIn && open && any);
    closeBtn.disabled = stopped;
    closeBtn.title = stopped ? a.statusReason || 'Trading on this account is paused.' : 'Cancel all orders and close all positions on this account';
    if (phone) {
      el.querySelector('.tb-bulk').hidden = !(signedIn && (show || !closeBtn.hidden || !portfolio));
      el.querySelector('.tb-sub').hidden = !past || !signedIn;
      el.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sub === tab)));
      el.querySelectorAll('[data-scope]').forEach((b) => {
        if (b.dataset.scope) setText(b, pairName(ctx.store.get().market) + ' Only');
        b.setAttribute('aria-pressed', String(!!b.dataset.scope === onlyThis()));
      });
      range.hidden = !past;
    } else {
      range.hidden = !past || !signedIn;
      el.querySelector('[data-act="export"]').hidden = !past || !signedIn;
      el.querySelector('[data-only]').checked = onlyThis();
    }
    const other = isFeed(tab);
    if (phone) { if (other) el.querySelector('.tb-bulk').hidden = true; }
    else el.querySelector('.tb-check').hidden = other || !!sec;
  }

  /* the account line under the positions: shown while the rows leave room for it */
  function totals() {
    if (!foot) return;
    const a = ctx.account();
    const list = data.positions || [];
    const table = body.querySelector('table[data-t=positions]');
    const room = el.clientHeight - el.querySelector('.tb-bar').offsetHeight;
    const show = !sec && !!a && !!table && !isFeed(current()) && list.length > 0 && table.offsetHeight + 32 <= room;
    foot.hidden = !show;
    if (!show) return;
    const pnl = foot.querySelector('[data-t-pnl]');
    setText(pnl, usd(a.unrealizedPnl, { sign: true }));
    pnl.className = tone(a.unrealizedPnl);
    setText(foot.querySelector('[data-t-margin]'), usd(a.marginUsed));
    setText(foot.querySelector('[data-t-lev]'), (a.equity > 0 ? (list.reduce((sum, p) => sum + p.notional, 0) / a.equity).toFixed(1) : '0.0') + '\u00d7');
  }

  /* one message instead of the list (empty, signed out, loading, error) */
  function message(sig, html) {
    if (shape === sig) return;
    shape = sig;
    cache.clear();
    inline = null;
    body.innerHTML = html;
    totals();
    fades();
  }

  function skeleton() {
    message('skel', phone
      ? '<div class="tb-skel" role="status" aria-label="Loading">' + '<div class="tb-skcard"><i></i><i></i><i></i></div>'.repeat(3) + '</div>'
      : '<div class="tb-skel" role="status" aria-label="Loading">' + '<div class="tb-skrow"><i></i><i></i><i></i><i></i><i></i><i></i></div>'.repeat(4) + '</div>');
  }

  const emptyHtml = (tab, title, hint, cta) => '<div class="empty tb-empty"><span class="tb-ei" aria-hidden="true">' + EMPTY_ICON[tab] + '</span><b>' + esc(title) + '</b><span>' + esc(hint) + '</span>' + (cta || '') + '</div>';
  const tradeCta = () => {
    const a = ctx.account();
    if (!a || !a.canOpen) return '';
    return phone ? '<button class="btn sm pri" data-act="ticket" data-side="buy">Place An Order</button>' : '<button class="btn sm pri" data-act="toticket">Place An Order</button>';
  };

  function paint(force) {
    const tab = current();
    chrome(tab);
    strip.reveal();
    if (isFeed(tab)) {
      if (!phone) el.classList.toggle('tb-slim', narrow());
      if (shape !== 'feed:' + tab) {
        shape = 'feed:' + tab;
        cache.clear();
        inline = null;
        feed.show(tab);
        totals();
        fades();
      }
      return;
    }
    feed.hide();
    if (!ctx.store.get().session.signedIn) return message('out', emptyHtml('positions', 'Sign In To See Your Positions', 'Orders, fills and funding show here once you are in.', '<button class="btn sm pri" data-signin>Sign In To Trade</button>'));
    if (!accountId()) return message('noacc', emptyHtml('positions', 'No Account', 'Get an account to start trading.'));
    if (failed[tab]) return message('err:' + tab, '<div class="empty tb-empty" role="alert"><span class="tb-ei no" aria-hidden="true">' + ICON.warn + '</span><b>Couldn\'t Load ' + NOUN[tab] + '</b><button class="btn sm" data-act="retry">Retry</button></div>');
    if (!loaded[tab]) return skeleton();
    const p = perms();
    const nar = narrow();
    el.classList.toggle('tb-slim', nar);
    const cols = phone ? null : columns(ctx, tab, p, nar, tight());
    const rows = rowsOf(tab, cols);
    const more = PAST.includes(tab) && (data[tab] || []).length >= st.limit;
    if (!rows.length) {
      const all = (data[tab] || []).length;
      const filtered = onlyThis() && all ? ['No ' + NOUN[tab] + ' On ' + pairName(ctx.store.get().market), 'Turn off This Market Only to see the other markets.']
        : PAST.includes(tab) && all ? ['Nothing In This Time Range', 'Pick a longer range to see older rows.'] : EMPTY[tab];
      if (phone && onlyThis() && all) filtered[1] = 'Choose All Markets to see the other markets.';
      const cta = onlyThis() && all ? '<button class="btn sm" data-act="allmarkets">Show All Markets</button>' : PAST.includes(tab) && all ? '' : tab === 'funding' ? '' : tradeCta();
      return message('empty:' + tab + filtered[0] + cta.length, emptyHtml(tab, filtered[0], filtered[1], cta));
    }
    const sort = st.sort[tab];
    const sig = 'list:' + tab + ':' + more + (phone ? '' : ':' + cols.map((c) => c.id + c.head).join() + ':' + (sort ? sort.id + sort.dir : '') + ':' + p.canClose + p.canCancel + (nar ? ':n' : '')) + (tab === 'history' && hasCopyColumn(ctx) ? ':cp' : '');
    if (sig !== shape) {
      shape = sig;
      force = true;
      cache.clear();
      inline = null;
      const moreBtn = more ? '<div class="tb-more"><button class="btn sm" data-act="more">Load More</button></div>' : '';
      body.innerHTML = phone
        ? '<div class="tb-cards"></div>' + moreBtn
        : '<table data-t="' + tab + '"' + (nar ? ' class="tb-narrow"' : '') + '><thead><tr>' + cols.map((c) => {
          const on1 = sort && sort.id === c.id;
          const cls = (c.left ? 'l ' : '') + (c.stick ? 'tb-stick ' : '') + (c.stickR ? 'tb-stickr' : '');
          const head = c.headHtml != null ? c.headHtml : c.sort ? '<button class="tb-th" data-sort="' + c.id + '">' + c.head + '<span aria-hidden="true">' + (on1 ? (sort.dir === 'asc' ? '\u2191' : '\u2193') : '') + '</span></button>' : c.head;
          return '<th class="' + cls + '"' + (on1 ? ' aria-sort="' + (sort.dir === 'asc' ? 'ascending' : 'descending') + '"' : '') + '>' + head + '</th>';
        }).join('') + '</tr></thead><tbody></tbody></table>' + moreBtn;
    }
    reconcile(tab, rows, cols, p, force);
    totals();
    fades();
  }

  function makeRow(key, cols, shapeParts) {
    let node;
    if (phone) {
      node = document.createElement('div');
      node.className = 'tb-sw';
      const cmp = shapeParts.some(([cls]) => cls === 'tb-xtra');
      node.innerHTML = '<div class="tb-under"></div><article class="tb-card' + (cmp ? ' cmp' : '') + '">' + shapeParts.map(([cls], i) => '<div class="' + cls + '" data-s="' + i + '"></div>').join('')
        + (cmp ? '<button type="button" class="tb-exp" data-act="expand" aria-expanded="false" aria-label="Details for ' + esc(pairName(key)) + '">' + ICON.chev + '</button>' : '') + '</article>';
      node.querySelector('.tb-under').inert = true;
    } else {
      node = document.createElement('tr');
      node.innerHTML = cols.map((c, i) => '<td class="' + (c.left ? 'l ' : '') + (c.stick ? 'tb-stick ' : '') + (c.stickR ? 'tb-stickr' : '') + '" data-s="' + i + '"></td>').join('');
    }
    node.dataset.key = key;
    return { node, parts: [], slots: [...node.querySelectorAll('[data-s]')], under: '' };
  }

  /* a short tint when the mark or the PnL moves, at most every 700ms per cell */
  function flash(rec, r, cols) {
    const next = { mark: r.markPrice, pnl: Math.round(r.unrealizedPnl * 100) / 100 };
    const prev = rec.vals;
    rec.vals = next;
    if (!prev || (ctx.store.get().prefs || {}).flash === false) return;
    const t = performance.now();
    for (const k of ['mark', 'pnl']) {
      if (next[k] === prev[k]) continue;
      const i = phone ? (k === 'pnl' ? 1 : -1) : cols.findIndex((c) => c.id === k);
      if (i < 0) continue;
      rec.flashed = rec.flashed || {};
      if (t - (rec.flashed[k] || 0) < 700) continue;
      rec.flashed[k] = t;
      const node = phone ? rec.slots[i].querySelector('b') : rec.slots[i];
      if (!node) continue;
      node.classList.remove('tb-fu', 'tb-fd');
      void node.offsetWidth;
      node.classList.add(next[k] > prev[k] ? 'tb-fu' : 'tb-fd');
    }
  }

  function reconcile(tab, rows, cols, p, force) {
    const host = body.querySelector(phone ? '.tb-cards' : 'tbody');
    const want = new Set(rows.map((r) => keyOf(tab, r)));
    for (const [k, rec] of cache) {
      if (want.has(k)) continue;
      if (inline && inline.key === k) inline = null;
      rec.node.remove();
      cache.delete(k);
    }
    const fresh = [];
    for (const r of rows) {
      const key = keyOf(tab, r);
      let rec = cache.get(key);
      const card = phone ? cardParts(ctx, tab, r, p, !portfolio) : null;
      const parts = phone ? card.parts.map((x) => x[1]) : cols.map((c) => c.html(r));
      if (!rec) { rec = makeRow(key, cols, card && card.parts); cache.set(key, rec); fresh.push(rec.node); }
      parts.forEach((html, i) => {
        if (inline && inline.key === key && inline.col === i) return;
        if (rec.parts[i] === html) return;
        rec.parts[i] = html;
        rec.slots[i].innerHTML = html;
        if (phone) rec.slots[i].hidden = !html;
      });
      if (phone) {
        const under = card.swipe.map(([act, label, cls, icon]) => '<button class="' + cls + '" data-act="' + act + '">' + icon + '<span>' + label + '</span></button>').join('');
        if (under !== rec.under) { rec.under = under; rec.node.querySelector('.tb-under').innerHTML = under; }
      }
      if (tab === 'positions' || tab === 'orders') rec.node.classList.toggle('cur', r.market === ctx.store.get().market);
      if (tab === 'positions') flash(rec, r, cols);
    }
    const held = !force && (inline || editor || menu || hover || (swipe && swipe.busy()));
    if (held) {
      const top = host.firstChild;
      for (const node of fresh) host.insertBefore(node, top);
      return;
    }
    let at = host.firstChild;
    for (const r of rows) {
      const node = cache.get(keyOf(tab, r)).node;
      if (node === at) at = at.nextSibling;
      else host.insertBefore(node, at);
    }
  }

  function fades() {
    const x = body.scrollLeft;
    body.classList.toggle('xl', x > 1);
    body.classList.toggle('xr', x + body.clientWidth < body.scrollWidth - 1);
  }

  async function loadPast() {
    const id = accountId();
    const g = gen;
    if (!id) return;
    const get = { history: 'getOrderHistory', fills: 'getFills', funding: 'getFundingHistory' };
    await Promise.all(PAST.map(async (k) => {
      try {
        const rows = await ctx.engine[get[k]](id, { limit: st.limit });
        if (g !== gen) return;
        data[k] = rows;
        loaded[k] = true;
        failed[k] = false;
      } catch (e) {
        console.warn(e);
        if (g === gen && !loaded[k]) failed[k] = true;
      }
    }));
    if (g === gen) paint();
  }

  async function loadOpen() {
    const id = accountId();
    const g = gen;
    try {
      const [positions, orders] = await Promise.all([ctx.engine.getPositions(id), ctx.engine.getOpenOrders(id)]);
      if (g !== gen || loaded.positions) return;
      data.positions = positions;
      data.orders = orders;
      loaded.positions = loaded.orders = true;
      failed.positions = failed.orders = false;
    } catch (e) {
      console.warn(e);
      if (g === gen && !loaded.positions) failed.positions = failed.orders = true;
    }
    if (g === gen) paint();
  }

  function closeEditor() {
    if (editor) editor.close();
    editor = null;
    if (menu) menu.close();
  }

  function watch() {
    gen++;
    unsub();
    unsubEv();
    closeEditor();
    data = { positions: [], orders: [], history: [], fills: [], funding: [] };
    loaded = {};
    failed = {};
    st.limit = PAGE;
    shape = '';
    cache.clear();
    inline = null;
    const id = accountId();
    if (!id || !ctx.store.get().session.signedIn) { paint(); return; }
    unsub = ctx.engine.subscribe('account', { accountId: id }, (p) => {
      data.positions = p.positions;
      data.orders = p.orders;
      loaded.positions = loaded.orders = true;
      failed.positions = failed.orders = false;
      if (menu && !p.positions.some((x) => x.market === menu.key)) menu.close();
      paint();
    });
    unsubEv = ctx.engine.subscribe('events', { accountId: id }, (ev) => { if (ev.type === 'fill' || ev.type === 'order' || ev.type === 'funding' || ev.type === 'notice') loadPast(); });
    paint();
    loadOpen();
    loadPast();
  }

  /* ---------- inline price / size edit (desktop open orders) ---------- */
  function endInline(refocus) {
    if (!inline) return;
    const { key, col, field } = inline;
    inline = null;
    const rec = cache.get(key);
    if (rec) rec.parts[col] = null;
    paint();
    if (refocus && rec) {
      const b = rec.slots[col].querySelector('[data-field="' + field + '"]');
      if (b) b.focus();
    }
  }

  function startInline(btn) {
    const tr = btn.closest('tr');
    const td = btn.closest('td');
    const field = btn.dataset.field;
    const order = data.orders.find((o) => o.id === tr.dataset.key);
    if (!order) return;
    endInline(false);
    const m = ctx.market(order.market);
    const value = field === 'size' ? (order.size - order.filled).toFixed(m.sizeDecimals) : order[field].toFixed(m.priceDecimals);
    const label = field === 'size' ? (order.filled ? 'Remaining size' : 'Size') : field === 'price' ? 'Price' : 'Trigger price';
    inline = { key: order.id, col: Number(td.dataset.s), field, value };
    td.innerHTML = '<form class="tb-inline" novalidate><input class="num" inputmode="decimal" autocomplete="off" aria-label="' + label + '" value="' + value + '" size="' + Math.max(6, value.length) + '"><button type="submit" class="ok" aria-label="Send change" title="Send Change (Enter)">\u2713</button><button type="button" data-act="inlinex" aria-label="Cancel edit" title="Cancel (Esc)">\u00d7</button></form>';
    const input = td.querySelector('input');
    input.focus();
    input.select();
  }

  async function sendInline(form) {
    if (!inline || inline.busy) return;
    const edit = inline;
    const order = data.orders.find((o) => o.id === edit.key);
    const input = form.querySelector('input');
    const v = parseNum(input.value);
    if (!order) return endInline(false);
    if (input.value === edit.value) return endInline(true);
    if (!(v > 0)) { input.setAttribute('aria-invalid', 'true'); ctx.toast({ title: 'Check The Value', body: 'Enter a number above 0.', tone: 'no' }); return; }
    edit.busy = true;
    form.querySelector('[type=submit]').disabled = true;
    const r = await send(ctx, () => ctx.engine.modifyOrder({ accountId: accountId(), orderId: order.id, [edit.field]: v }));
    edit.busy = false;
    if (!report(ctx, r)) { if (form.isConnected) { form.querySelector('[type=submit]').disabled = false; input.focus(); } return; }
    ctx.toast({ title: 'Order Changed', body: pairName(order.market), tone: 'ok' });
    if (inline === edit) endInline(false);
  }

  /* ---------- actions ---------- */
  async function cancelOne(order, btn) {
    btn.disabled = true;
    const m = ctx.market(order.market);
    const r = await send(ctx, () => ctx.engine.cancelOrder({ accountId: accountId(), orderId: order.id }));
    btn.disabled = false;
    if (!report(ctx, r)) return;
    if (order.leg) { ctx.toast(levelCancelled(order, size(order.size - (order.filled || 0), m), m.base, 'Cancelled')); return; }
    const accId = accountId();
    const what = order.type === 'take-profit' && order.wholePosition ? 'Take Profit Removed' : order.type === 'stop-loss' && order.wholePosition ? 'Stop Loss Removed' : 'Order Cancelled';
    ctx.toast({ title: what, body: (order.side === 'buy' ? 'Buy ' : 'Sell ') + (order.wholePosition ? pairName(order.market) : size(order.size, m) + ' ' + m.base + ' @ ' + price(order.price || order.triggerPrice, m)), action: { label: 'Undo', onClick: () => restore(accId, order) } });
  }

  /* Undo a cancel: put a TP / SL back on the position (a TP / SL row is never placed as an order: the live engine has no
     take-profit / stop-loss order type), or place the unfilled rest again (a new order, at the back of the queue). A new order
     goes through the order gate (confirm.js) like any other, so One-Click's cap and safeguards apply. */
  async function restore(id, order) {
    if (order.type === 'take-profit' || order.type === 'stop-loss') {
      const tp = order.type === 'take-profit';
      const r = await send(ctx, () => ctx.engine.setPositionTpSl({ accountId: id, market: order.market, [tp ? 'tp' : 'sl']: order.triggerPrice }));
      if (!report(ctx, r)) return;
      /* a trailing stop comes back as a fixed stop at the trigger it had */
      if (order.trail) ctx.toast({ title: 'Stop Loss Restored As A Fixed Stop', body: 'At ' + price(order.triggerPrice, ctx.market(order.market)) + '. Set a new trailing stop if you want one.', tone: 'ok' });
      else ctx.toast({ title: tp ? 'Take Profit Restored' : 'Stop Loss Restored', body: pairName(order.market) + (order.wholePosition ? '' : ': on the whole position'), tone: 'ok' });
      return;
    }
    const m = ctx.market(order.market);
    const req = { accountId: id, market: order.market, side: order.side, type: order.triggered ? 'limit' : order.type, size: Number((order.size - order.filled).toFixed(m.sizeDecimals)), price: order.price || undefined, triggerPrice: order.triggered ? undefined : order.triggerPrice || undefined, tif: order.tif, reduceOnly: order.reduceOnly, tp: order.tp || undefined, sl: order.sl || undefined };
    let pos = null;
    let mark = null;
    try {
      const [list, tick] = await Promise.all([ctx.engine.getPositions(id), ctx.engine.getTicker(order.market)]);
      pos = (list || []).find((p) => p.market === order.market) || null;
      mark = tick ? tick.mark : null;
    } catch (e) { console.warn(e); }
    if (!(await confirmOrder(ctx, req, { source: 'table', ref: req.price || req.triggerPrice || mark, mark, position: pos }))) return;
    if (report(ctx, await send(ctx, () => ctx.engine.placeOrder(req)))) ctx.toast({ title: 'Order Restored', body: pairName(order.market), tone: 'ok' });
  }

  function openFor(btn, title, mount) {
    closeEditor();
    const mine = openEditor(ctx, { anchor: btn, title, mount, onClose: () => { if (editor === mine) editor = null; } });
    editor = mine;
  }

  function act(name, btn) {
    if (btn.getAttribute('aria-disabled') === 'true') { ctx.toast({ title: 'Not Available', body: btn.title, tone: 'wa' }); return; }
    const host = btn.closest('[data-key]');
    const key = host && host.dataset.key;
    const id = accountId();
    const pos = key && data.positions.find((p) => p.market === key);
    const order = key && data.orders.find((o) => o.id === key);
    const posTitle = () => pairName(pos.market) + ' ' + (pos.side === 'long' ? 'Long ' : 'Short ') + size(pos.size, ctx.market(pos.market));
    if (name === 'tpsl' && pos) openFor(btn, 'TP / SL · ' + posTitle(), tpslForm(ctx, id, pos));
    else if (name === 'share' && pos) { closeEditor(); openShare(ctx, { accountId: id, market: pos.market }); }
    else if (name === 'share' && key) { closeEditor(); openShare(ctx, { accountId: id, fillId: key }); }
    else if (name === 'closelim' && pos) openFor(btn, 'Close At Limit · ' + posTitle(), closeLimitForm(ctx, id, pos));
    else if (name === 'closemkt' && pos) { closeEditor(); closeConfirm(ctx, { accountId: id, market: pos.market }); }
    else if ((name === 'part' || name === 'reverse' || name === 'breakeven') && pos) quick(name, pos, Number(btn.dataset.pct), id);
    else if (name === 'edit' && order) openFor(btn, 'Edit Order', orderForm(ctx, id, order));
    else if (name === 'cancel' && order) cancelOne(order, btn);
    else if (name === 'inline') startInline(btn);
    else if (name === 'inlinex') endInline(true);
    else if (name === 'all' || name === 'cancelall') cancelListed();
    else if (name === 'closeall') { closeEditor(); flattenAll(ctx, { onlyThis: onlyThis() }); }
    else if (name === 'export') { closeEditor(); openExport(ctx, { kind: current(), days: Number(st.range) }); }
    else if (name === 'more') { st.limit += PAGE; loadPast(); }
    else if (name === 'retry') watch();
    else if (name === 'copy') copyId(btn.textContent);
    else if (name === 'copyres' && key) { toggleCopyRow(key); paint(true); }
    else if (name === 'goto') ctx.router.go('trade', key && pos ? pos.market : btn.dataset.mkt);
    else if (name === 'allmarkets') setOnly(false);
    else if (name === 'toticket') focusTicket();
    else if (name === 'expand') {
      const open1 = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open1));
      btn.closest('.tb-card').classList.toggle('x', open1);
    }
  }

  /* 100% is the same as Close At Market, which always asks */
  function quick(name, pos, pct, id) {
    closeEditor();
    if (name === 'reverse') reverse(ctx, id, pos, env);
    else if (name === 'breakeven') breakEven(ctx, id, pos, env);
    else if (pct < 100) closePart(ctx, id, pos, env, pct);
    else closeConfirm(ctx, { accountId: id, market: pos.market });
  }

  function contextMenu(e, row) {
    const pos = data.positions.find((p) => p.market === row.dataset.key);
    if (!pos || e.target.closest('input')) return;
    e.preventDefault();
    closeEditor();
    const id = accountId();
    /* the keyboard's menu key reports no position: open beside the row */
    const at = row.getBoundingClientRect();
    const run = (name, pct) => {
      const now = data.positions.find((p) => p.market === pos.market);
      if (!now || id !== accountId()) return;
      if (name === 'tpsl' || name === 'closelim') {
        const rec = cache.get(now.market);
        const btn = rec && rec.node.querySelector('[data-act="' + name + '"]');
        if (btn) act(name, btn);
      } else quick(name, now, pct, id);
    };
    const mine = openMenu(ctx, env(id), pos, e.clientX || at.left + 16, e.clientY || at.bottom, run, () => { if (menu === mine) menu = null; });
    menu = mine;
  }

  /* desktop empty state: the ticket is already on screen, so move to it */
  function focusTicket() {
    const t = document.querySelector('[data-mount="ticket"]');
    if (!t) return;
    t.scrollIntoView({ block: 'nearest' });
    const f = t.querySelector('input:not([type=checkbox]):not([type=range]):not([disabled]),button:not([disabled])');
    if (f) f.focus();
  }

  function copyId(text) {
    const done = () => ctx.toast({ title: 'Order ID Copied', body: text });
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done).catch(() => ctx.toast({ title: 'Could Not Copy', body: text }));
    else ctx.toast({ title: 'Order ID', body: text });
  }

  function cancelListed() {
    const id = accountId();
    const rows = rowsOf('orders');
    if (!rows.length) return;
    const only = onlyThis() ? ctx.store.get().market : '';
    const n = rows.length;
    const run = async () => { const r = await send(ctx, () => ctx.engine.cancelAll(only ? { accountId: id, market: only } : { accountId: id })); if (report(ctx, r)) ctx.toast({ title: n === 1 ? 'Order Cancelled' : 'Orders Cancelled', body: only || 'All markets' }); };
    if (ctx.store.get().prefs.skipCancelConfirm) { run(); return; }
    ctx.confirm({
      title: 'Cancel ' + n + (only ? ' ' + only : '') + (n === 1 ? ' Order' : ' Orders') + '?',
      body: esc(only ? 'This cancels every open order on ' + only + ', including TP / SL.' : 'This cancels every open order on this account, including TP / SL.'),
      yes: 'Cancel All', no: 'Keep Orders', tone: 'no',
      onYes: run
    });
  }

  const setOnly = (v) => ctx.store.set({ prefs: { ...ctx.store.get().prefs, tbThisMarket: v } });
  const offs = [
    on(el, 'click', '[data-tab]', (e, b) => {
      st.tab = b.dataset.tab;
      if (phone && !sec && st.tab !== 'positions' && st.tab !== 'orders' && !isFeed(st.tab)) st.tab = st.sub;
      closeEditor();
      body.scrollLeft = 0;
      body.scrollTop = 0;
      paint();
    }),
    on(el, 'click', '[data-sub]', (e, b) => { st.sub = st.tab = b.dataset.sub; paint(); }),
    on(el, 'click', '[data-sort]', (e, b) => {
      const tab = current();
      const cur = st.sort[tab];
      st.sort[tab] = { id: b.dataset.sort, dir: cur && cur.id === b.dataset.sort && cur.dir === 'desc' ? 'asc' : 'desc' };
      paint();
      const again = body.querySelector('[data-sort="' + b.dataset.sort + '"]');
      if (again) again.focus({ preventScroll: true });
    }),
    on(el, 'click', '[data-act]', (e, b) => {
      if (swipe && b.closest('.tb-under')) swipe.close();
      act(b.dataset.act, b);
    }),
    /* a tap anywhere on a slim position row (not on a button) opens or closes its details */
    on(el, 'click', '.tb-card.cmp', (e, c) => { if (!e.target.closest('button,a,input')) c.querySelector('.tb-exp').click(); }),
    on(el, 'submit', '.tb-inline', (e, f) => { e.preventDefault(); sendInline(f); }),
    on(el, 'keydown', '.tb-inline', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endInline(true); } }),
    on(el, 'change', '[data-only]', (e, c) => setOnly(c.checked)),
    on(el, 'click', '[data-scope]', (e, b) => setOnly(!!b.dataset.scope)),
    on(el, 'click', '[data-days]', (e, b) => { st.range = b.dataset.days; paint(); }),
    on(el, 'click', '[data-signin]', (e) => { e.preventDefault(); ctx.signIn(); }),
    ctx.store.watch(['accountId', 'session'], watch),
    /* the Breach Price and Pass Price header tips */
    bindTips(el),
    /* heldAt: a held market's row arrived (boot.js heldMarket), so its decimals and name replace the stand-in */
    ctx.store.watch(['accounts', 'heldAt'], () => paint()),
    ctx.store.watch(['copyRev'], () => paint()),
    /* the Copy Trading toast's "View In Order History" */
    ctx.store.watch(['copyShow'], (s) => {
      if (sec) return;
      openAction(ctx, data.history || [], s.copyShow.action);
      st.tab = 'history';
      st.sub = 'history';
      paint(true);
      el.scrollIntoView({ block: 'nearest' });
    }),
    ctx.store.watch(['market', 'prefs'], () => paint(true)),
    ctx.store.watch(['conn'], () => paint()),
    /* repaint only when a market opens, pauses or turns close only */
    ctx.engine.subscribe('tickers', {}, (list) => {
      let moved = false;
      for (const t of list) {
        const was = status[t.market];
        if (was && was.status === t.status && was.statusReason === t.statusReason) continue;
        status[t.market] = { status: t.status, statusReason: t.statusReason };
        moved = true;
      }
      if (moved && loaded.positions) paint();
    })
  ];
  if (!phone) offs.push(on(el, 'contextmenu', 'table[data-t=positions] tbody tr', contextMenu));
  const enter = (e) => { if (e.pointerType === 'mouse' && e.target.closest('tbody')) hover = true; };
  const leave = () => { hover = false; paint(); };
  const scroller = () => { fades(); if (editor && !phone) closeEditor(); };
  let lastLeft = 0;
  const scrolled = () => { if (body.scrollLeft !== lastLeft) { lastLeft = body.scrollLeft; scroller(); } else fades(); };
  body.addEventListener('pointerover', enter);
  body.addEventListener('pointerleave', leave);
  body.addEventListener('scroll', scrolled, { passive: true });
  let wasNarrow = narrow();
  let wasTight = tight();
  const ro = window.ResizeObserver ? new ResizeObserver(() => { if (narrow() !== wasNarrow || tight() !== wasTight) { wasNarrow = narrow(); wasTight = tight(); paint(true); } totals(); fades(); }) : null;
  if (ro) { ro.observe(body); ro.observe(el); }
  watch();

  return () => {
    gen++;
    unsub();
    unsubEv();
    closeEditor();
    feed.hide();
    strip.stop();
    if (swipe) swipe.destroy();
    if (ro) ro.disconnect();
    offs.forEach((f) => f());
  };
}

export const MOUNTS = { tables: mountTables };
