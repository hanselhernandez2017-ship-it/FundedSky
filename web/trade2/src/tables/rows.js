/* What each row shows. COLUMNS drive the desktop tables (cell HTML + sort value); cardParts() drives the phone cards.
   Both return HTML strings; the mount only writes a part into the DOM when its string changed, so buttons are never replaced
   under a pointer. perms = { canClose, canCancel } from the account status. */

import { copyCell, hasCopyColumn } from '../copy/history.js';
import { coinIcon } from '../core/coins.js';
import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, size, usd, pct, funding, dateTimeUtc, tone, TYPE_LABEL, pairName } from '../core/format.js';
import { deskClose, phoneQuick } from './quick.js';
import { shareButton } from '../share/index.js';
import { isClosing } from '../share/data.js';
import { shownLiq } from '../core/risk.js';
import { ruleCols, ruleKv } from './rulecols.js';

export const PENCIL = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';

const DASH = '\u2013';
const isLongSide = (s) => s === 'buy' || s === 'long';
const sideCls = (s) => (isLongSide(s) ? 'up' : 'dn');
const sideWord = (s) => (s === 'buy' ? 'Buy' : 'Sell');
const posWord = (s) => (s === 'long' ? 'Long' : 'Short');
const cap = (s) => String(s || '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const span = (html, cls) => '<span class="' + (cls || '') + '">' + html + '</span>';
const num = (html, cls) => span(html, 'num ' + (cls || ''));
const two = (a, b) => '<span class="tb-two">' + a + '<small>' + b + '</small></span>';
const pill = (text, cls, title) => '<span class="pill ' + (cls || '') + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + esc(text) + '</span>';
/* every time is UTC, like the rules and the Portfolio: table columns say so in their header, phone cards on each time */
const when = (t, zone) => '<span class="num mu">' + dateTimeUtc(t) + (zone ? ' UTC' : '') + '</span>';

export const isTrigger = (r) => !!r.triggerPrice;
export const hasPrice = (r) => r.type === 'limit' || r.type === 'stop-limit';

/* "Mark ≥ 95,800": buy stops and sell take-profits trigger upwards; a position's TP / SL row carries the closing side. */
export function triggerText(r, m) {
  if (!r.triggerPrice) return DASH;
  const up = r.type === 'take-profit' ? r.side === 'sell' : r.type === 'stop-loss' ? r.side === 'buy' : r.side === 'buy';
  return 'Mark ' + (up ? '\u2265 ' : '\u2264 ') + price(r.triggerPrice, m);
}

const nearLiq = (r) => !!r.liqPrice && Math.abs(r.markPrice - r.liqPrice) / r.markPrice <= 0.1;
const hasLiq = (r) => shownLiq(r.liqPrice, r.markPrice) != null;
const liqHtml = (r, m) => (hasLiq(r) ? num(price(r.liqPrice, m), 'wa' + (nearLiq(r) ? ' tb-near' : '')) : '<span class="fa" title="No liquidation price in a reachable range">\u2014</span>');
const fundNote = (r) => 'Funding so far: ' + usd(r.fundingPaid, { sign: true }) + ' (already in your balance)';
/* a trailing stop (engine-moved stop loss): its distance, "1%" or "$250" */
export const trailDist = (t, m) => (t.by === 'pct' ? String(+t.value) + '%' : price(t.value, m));
/* a position's SL: where it is now, with a "Trail" badge when the engine moves it */
const slNow = (r, m) => (r.sl ? price(r.sl, m) + (r.slTrail ? ' ' + pill('Trail', 'tb-trb', 'Trailing Stop: the stop loss follows the mark price by ' + trailDist(r.slTrail, m)) : '') : '\u2014');
/* a position's TP: its whole-position take profit, or its nearest take profit level and how many more ("TP1 105 +1"); the TP / SL
   editor and Open Orders list every level */
const tpNow = (r, m) => (r.tps && r.tps.length ? 'TP' + r.tps[0].no + ' ' + price(r.tps[0].price, m) + (r.tps.length > 1 ? ' +' + (r.tps.length - 1) : '') : r.tp ? price(r.tp, m) : '\u2014');
const tpslText = (r, m) => tpNow(r, m) + ' / ' + slNow(r, m);
/* the TP / SL waiting on a resting order: "TP 93,800 / SL 89,900"; narrow tables put the two under each other. A trailing stop
   waiting for its entry has no price yet (it is measured from the fill): "Trailing SL 1%". */
const attached = (r, m, sep) => [r.tps && r.tps.length ? r.tps.map((x) => 'TP' + x.no + ' ' + price(x.price, m) + ' (' + String(+x.pct) + '%)').join(sep) : r.tp ? 'TP ' + price(r.tp, m) : '', r.slTrail ? 'Trailing SL ' + trailDist(r.slTrail, m) : r.sl ? 'SL ' + price(r.sl, m) : ''].filter(Boolean).join(sep);
/* an order's type; a trailing stop is a stop loss the engine moves */
const typeOf = (r) => (r.chase ? 'Chase' : r.trail ? 'Trailing Stop' : r.leg ? 'Take Profit ' + r.leg.no : TYPE_LABEL[r.type] || r.type);
const roleText = (r) => (r.kind === 'order' ? (r.liquidity === 'maker' ? 'Maker' : 'Taker') : (TYPE_LABEL[r.kind] || cap(r.kind)));
const dirText = (r) => r.direction || sideWord(r.side);
const filledPct = (r) => (r.wholePosition || !r.size ? DASH : Math.round(r.filled / r.size * 100) + '%');
/* order history: the average fill, else the limit price, else (a stop, take profit or stop loss that never filled) its trigger price */
const pastPx = (r, m) => (r.avgFillPrice ? price(r.avgFillPrice, m) : r.price ? price(r.price, m) : r.triggerPrice ? 'Trigger ' + price(r.triggerPrice, m) : 'Market');
/* order history: a whole-position TP / SL that never filled has no size */
const pastSize = (r, m) => (r.wholePosition && !r.filled ? span('Position', 'mu') : num(size(r.size || r.filled, m)));
const pastFilled = (r, m) => (r.wholePosition && !r.filled ? num(DASH, 'mu') : num(size(r.filled, m)));
const sizeText = (r, m) => (r.wholePosition ? 'Entire Position' : size(r.size, m));
const pnlCell = (v) => num(v ? usd(v, { sign: true }) : DASH, tone(v));
const payCell = (v) => num(usd(v, { sign: true, d: Math.abs(v) < 0.01 && v ? 4 : 2 }), tone(v));

export function statusPill(r) {
  const s = r.status;
  const cls = s === 'filled' ? 'ok' : s === 'partially-filled' || s === 'triggered' ? 'sk' : s === 'rejected' ? 'no' : '';
  return pill(cap(s), cls, r.reason);
}

/* Inline-editable value on desktop: a button that the mount swaps for an input. */
function editable(field, text, can, label) {
  if (!can) return num(text);
  return '<button class="tb-edit num" data-act="inline" data-field="' + field + '" aria-label="Edit ' + label + '" title="Edit ' + label + '">' + text + PENCIL + '</button>';
}

/* A triggered stop-limit is already a limit order, so only its price and size can change. */
export function editFields(r) {
  const out = [];
  if (r.noEdit) return out;
  if (hasPrice(r)) out.push('price');
  /* a trailing stop moves by itself: its trigger is not edited */
  if (isTrigger(r) && !r.triggered && !r.trail) out.push('triggerPrice');
  /* a take profit level keeps the size the engine gives it (re-sized from its entry's fills) */
  if (!r.wholePosition && !r.leg) out.push('size');
  return out;
}

const col = (id, head, sort, html, extra) => ({ id, head, sort, html, ...extra });

const shareTrade = (r) => shareButton(pairName(r.market) + ' ' + (r.direction ? r.direction : posWord(r.side) + ' position'));
const marketBtn = (r) => '<button class="tb-mkt" data-act="goto" data-mkt="' + esc(r.market) + '" title="Show ' + esc(pairName(r.market)) + '">' + coinIcon(r.market, 16) + esc(pairName(r.market)) + '</button>';
const sidePill = (long, text) => '<span class="pill tb-side ' + (long ? 'ok' : 'no') + '">' + esc(text) + '</span>';

export function columns(ctx, tab, perms, narrow, tight) {
  const M = (r) => ctx.market(r.market);
  const market = (sticky) => col('market', 'Market', (r) => r.market, marketBtn, { left: true, stick: sticky });
  const time = (key) => col('time', 'Time (UTC)', (r) => r[key], (r) => when(r[key]), { left: true });
  const side = col('side', 'Side', (r) => r.side, (r) => sidePill(r.side === 'buy', sideWord(r.side)), { left: true });
  const type = col('type', 'Type', (r) => r.type, (r) => esc(typeOf(r)) + (r.wholePosition ? ' ' + pill('Position') : ''), { left: true });

  if (tab === 'positions') {
    const pnl = col('pnl', 'Unrealized PnL', (r) => r.unrealizedPnl, (r) => '<span title="' + esc(fundNote(r)) + '">' + two(num(usd(r.unrealizedPnl, { sign: true }), tone(r.unrealizedPnl)), num(pct(r.roe), tone(r.unrealizedPnl))) + '</span>');
    const tpsl = col('tpsl', 'TP / SL', null, (r) => (perms.canClose
      ? '<button class="tb-edit num" data-act="tpsl" aria-haspopup="dialog" aria-label="Edit TP / SL for ' + esc(pairName(r.market)) + '">' + tpslCell(r, M(r)) + PENCIL + '</button>'
      : num(tpslCell(r, M(r)))));
    const close = col('act', 'Close', null, (r) => (perms.canClose
      ? deskClose(ctx, perms.env, r, narrow)
      : span('Read Only', 'mu')), { stickR: true });
    const sizeCol = col('size', 'Size / Value', (r) => r.notional, (r) => two(num(size(r.size, M(r)) + ' ' + M(r).base, sideCls(r.side)), num(usd(r.notional))));
    const liq = col('liq', 'Liq. Price', (r) => r.liqPrice || 0, (r) => liqHtml(r, M(r)));
    const margin = col('margin', 'Margin', (r) => r.margin, (r) => two(num(usd(r.margin)), r.marginMode === 'cross' ? 'Cross' : 'Isolated'));
    /* TP over SL, so the cell stays clear of the sticky Close column */
    const tpslCell = (r, m) => (r.tp || r.sl || (r.tps && r.tps.length) ? two(tpNow(r, m), slNow(r, m)) : DASH);
    const marketCol = (stack) => col('market', 'Market', (r) => r.market, (r) => (stack ? '<span class="tb-mstack">' : '') + marketBtn(r) + ' ' + (stack ? '<span class="sh-row">' : '') + sidePill(r.side === 'long', posWord(r.side) + ' ' + r.leverage + '\u00d7') + shareTrade(r) + (stack ? '</span></span>' : ''), { left: true, stick: true });
    /* A narrow panel (about 1024-1279px wide screens): Mark sits under Entry and the market's pill under its
       name, and PnL moves next to the prices, so PnL is always in view next to the sticky Close column without scrolling. */
    /* Breach Price / Pass Price; with them a panel under ~1350px also stacks Entry over Mark (see tables/index.js) */
    const prop = ruleCols(ctx, M, narrow);
    if (narrow || (tight && prop.length)) return [
      marketCol(true),
      sizeCol,
      col('entry', 'Entry / Mark', (r) => r.entryPrice, (r) => two(num(price(r.entryPrice, M(r))), num(price(r.markPrice, M(r))))),
      pnl,
      liq,
      ...prop,
      margin,
      tpsl,
      close
    ];
    return [
      marketCol(false),
      sizeCol,
      col('entry', 'Entry', (r) => r.entryPrice, (r) => num(price(r.entryPrice, M(r)))),
      col('mark', 'Mark', (r) => r.markPrice, (r) => num(price(r.markPrice, M(r)))),
      liq,
      ...prop,
      margin,
      pnl,
      tpsl,
      close
    ];
  }
  /* narrow (as for positions): two-line cells, so no table scrolls sideways at 1024px */
  const stacked = (a, b) => (b ? two(a, b) : a);
  const timeSplit = (key) => col('time', 'Time (UTC)', (r) => r[key], (r) => { const [d, t] = dateTimeUtc(r[key]).split(', '); return '<span class="num mu">' + two(d, t) + '</span>'; }, { left: true });
  const marketSide = col('market', 'Market', (r) => r.market, (r) => '<span class="tb-mstack">' + marketBtn(r) + sidePill(r.side === 'buy', sideWord(r.side)) + '</span>', { left: true, stick: true });
  const typeStack = col('type', 'Type', (r) => r.type, (r) => stacked(esc(typeOf(r)), r.wholePosition ? pill('Position') : ''), { left: true });
  /* a chase order's price is moved by the engine, never by hand */
  const orderPrice = (r) => (hasPrice(r) ? (r.chase ? span(price(r.price, M(r))) : editable('price', price(r.price, M(r)), perms.canClose && !r.noEdit, 'price')) : span('Market', 'mu'));
  const priceTpsl = (r, sep) => (r.tp || r.sl || r.slTrail || (r.tps && r.tps.length) ? two(orderPrice(r), num(attached(r, M(r), sep), 'tb-attach')) : orderPrice(r));
  const orderSize = (r) => (r.wholePosition ? span('Entire Position', 'mu') : r.leg ? num(size(r.size, M(r))) : editable('size', size(r.size, M(r)), perms.canClose && !r.noEdit, 'size'));
  /* a trailing stop's trigger moves by itself: shown, never edited */
  const orderTrigger = (r) => (r.trail && !r.triggered ? num(triggerText(r, M(r))) + ' <span class="mu">' + esc('Trail ' + trailDist(r.trail, M(r))) + '</span>' : isTrigger(r) && !r.triggered ? editable('triggerPrice', triggerText(r, M(r)), perms.canClose && !r.noEdit, 'trigger price') : num(r.triggered ? 'Triggered' : DASH, 'mu'));
  const reduce = col('reduce', 'Reduce Only', null, (r) => (r.reduceOnly ? 'Yes' : 'No'), { left: true });
  const cancel = col('act', '', null, (r) => (perms.canCancel && !r.noCancel ? '<button class="tb-link tb-red" data-act="cancel">Cancel</button>' : ''), { stickR: true });
  if (tab === 'orders' && narrow) return [
    timeSplit('createdAt'),
    marketSide,
    typeStack,
    col('price', 'Price / Trigger', (r) => r.price || 0, (r) => (isTrigger(r) ? two(orderPrice(r), orderTrigger(r)) : priceTpsl(r, '<br>'))),
    col('size', 'Size / Filled', (r) => r.size, (r) => stacked(orderSize(r), r.wholePosition ? '' : num(filledPct(r)))),
    reduce,
    cancel
  ];
  if (tab === 'orders') return [
    time('createdAt'),
    market(true),
    type,
    side,
    col('price', 'Price', (r) => r.price || 0, (r) => priceTpsl(r, ' / ')),
    col('size', 'Size', (r) => r.size, orderSize),
    col('filled', 'Filled', (r) => (r.size ? r.filled / r.size : 0), (r) => num(filledPct(r))),
    reduce,
    col('trigger', 'Trigger', (r) => r.triggerPrice || 0, orderTrigger),
    cancel
  ];
  const pastPrice = col('price', 'Price', (r) => r.avgFillPrice || r.price || r.triggerPrice || 0, (r) => num(pastPx(r, M(r))));
  const status = col('status', 'Status', (r) => r.status, (r) => statusPill(r));
  const orderId = col('id', 'Order ID', null, (r) => '<button class="tb-id num" data-act="copy" title="Copy Order ID">' + esc(r.id) + '</button>');
  /* Copy Trading: shown while the account is in a group */
  const copyCol = hasCopyColumn(ctx) ? [col('copy', 'Copy', null, (r) => copyCell(ctx, r), { left: true })] : [];
  if (tab === 'history' && narrow) return [
    timeSplit('updatedAt'),
    marketSide,
    typeStack,
    pastPrice,
    col('size', 'Size / Filled', (r) => r.size, (r) => two(pastSize(r, M(r)), pastFilled(r, M(r)))),
    status,
    ...copyCol,
    orderId
  ];
  if (tab === 'history') return [
    time('updatedAt'),
    market(true),
    type,
    side,
    pastPrice,
    col('size', 'Size', (r) => r.size, (r) => pastSize(r, M(r))),
    col('filled', 'Filled', (r) => r.filled, (r) => pastFilled(r, M(r))),
    status,
    ...copyCol,
    orderId
  ];
  const direction = col('dir', 'Direction', (r) => dirText(r), (r) => span(esc(dirText(r)), sideCls(r.side)), { left: true });
  const rpnl = col('rpnl', 'Realized PnL', (r) => r.realizedPnl, (r) => (isClosing(r) ? shareTrade(r) : '') + pnlCell(r.realizedPnl));
  const role = col('role', 'Role', (r) => roleText(r), (r) => esc(roleText(r)));
  if (tab === 'fills' && narrow) return [
    timeSplit('time'),
    market(true),
    direction,
    col('price', 'Price / Size', (r) => r.price, (r) => two(num(price(r.price, M(r))), num(size(r.size, M(r))))),
    col('value', 'Value / Fee', (r) => r.price * r.size, (r) => two(num(usd(r.price * r.size)), num(usd(r.fee)))),
    rpnl,
    role
  ];
  if (tab === 'fills') return [
    time('time'),
    market(true),
    direction,
    col('price', 'Price', (r) => r.price, (r) => num(price(r.price, M(r)))),
    col('size', 'Size', (r) => r.size, (r) => num(size(r.size, M(r)))),
    col('value', 'Value', (r) => r.price * r.size, (r) => num(usd(r.price * r.size))),
    col('fee', 'Fee', (r) => r.fee, (r) => num(usd(r.fee))),
    rpnl,
    role
  ];
  return [
    time('time'),
    market(true),
    col('psize', 'Position Size', (r) => r.positionSize, (r) => num((r.side === 'long' ? '' : '\u2212') + size(r.positionSize, M(r)), sideCls(r.side))),
    col('rate', 'Rate', (r) => r.rate, (r) => num(funding(r.rate))),
    col('pay', 'Payment', (r) => r.payment, (r) => payCell(r.payment))
  ];
}

/* ---------- phone cards ---------- */
const kv = (list) => list.map(([label, value]) => '<div class="tb-kv' + (label === 'TP / SL' ? ' wide' : label === 'Trigger' ? ' two' : '') + '"><span>' + label + '</span><b>' + value + '</b></div>').join('');
const headRow = (market, pills, right) => coinIcon(market, 20) + '<b class="tb-sym">' + esc(pairName(market)) + '</b>' + pills + (right ? '<span class="tb-when">' + right + '</span>' : '');
const btn = (act, label, cls) => '<button class="btn ' + (cls || '') + '" data-act="' + act + '">' + label + '</button>';

/* -> { parts: [[class, html]], swipe: [[act, label, cls, icon]] } */
export function cardParts(ctx, tab, r, perms, compact) {
  const m = ctx.market(r.market);
  if (tab === 'positions' && compact) {
    /* Under the chart (design A phone): a slim row, market and side over size / entry / liq, PnL and ROE on the right.
       Tapping it opens the rest (tb-xtra: the details and the buttons); swiping still gives TP / SL and Close. */
    const t = tone(r.unrealizedPnl);
    return {
      parts: [
        ['tb-hd', headRow(r.market, sidePill(r.side === 'long', posWord(r.side) + ' ' + r.leverage + '\u00d7') + shareTrade(r))],
        ['tb-cpnl', '<b class="num ' + t + '" title="' + esc(fundNote(r)) + '">' + usd(r.unrealizedPnl, { sign: true }) + '</b><span class="num ' + t + '">' + pct(r.roe) + '</span>'],
        ['tb-line', span(num(size(r.size, m) + ' ' + m.base, sideCls(r.side))) + span('Entry ' + num(price(r.entryPrice, m))) + span('Liq. ' + liqHtml(r, m))],
        ['tb-xtra', '<div class="tb-grid">' + kv([['Mark', num(price(r.markPrice, m))], ['Liq. Price', liqHtml(r, m)], ...ruleKv(ctx, r, m), ['Margin', num(usd(r.margin)) + ' <span class="mu">' + (r.marginMode === 'cross' ? 'Cross' : 'Isolated') + '</span>'], ['Value', num(usd(r.notional))], ['TP / SL', num(tpslText(r, m))]]) + '</div>'],
        ['tb-xtra tb-qk', perms.canClose ? phoneQuick(ctx, perms.env, r) + '<div class="tb-act">' + btn('tpsl', 'TP / SL') + btn('closelim', 'Close At Limit') + '</div>' : '']
      ],
      swipe: perms.canClose ? [['tpsl', 'TP / SL', 'sk', PENCIL], ['closemkt', 'Close', 'no', ICON.close]] : []
    };
  }
  if (tab === 'positions') {
    const t = tone(r.unrealizedPnl);
    return {
      parts: [
        ['tb-hd', headRow(r.market, sidePill(r.side === 'long', posWord(r.side) + ' ' + r.leverage + '\u00d7') + pill(r.marginMode === 'cross' ? 'Cross' : 'Isolated') + shareTrade(r))],
        ['tb-hero', '<div title="' + esc(fundNote(r)) + '"><span class="mu">Unrealized PnL</span><b class="num ' + t + '">' + usd(r.unrealizedPnl, { sign: true }) + '</b></div><span class="pill tb-roe num ' + (t === 'dn' ? 'no' : t === 'up' ? 'ok' : '') + '">ROE ' + pct(r.roe) + '</span>'],
        ['tb-grid', kv([['Size', num(size(r.size, m) + ' ' + m.base, sideCls(r.side))], ['Entry', num(price(r.entryPrice, m))], ['Mark', num(price(r.markPrice, m))],
          ['Liq. Price', liqHtml(r, m)], ...ruleKv(ctx, r, m), ['Margin', num(usd(r.margin))], ['Value', num(usd(r.notional))], ['TP / SL', num(tpslText(r, m))]])],
        ['tb-quickwrap', perms.canClose ? phoneQuick(ctx, perms.env, r) : ''],
        ['tb-act', perms.canClose ? btn('tpsl', 'TP / SL') + btn('closelim', 'Close At Limit') : '']
      ],
      swipe: perms.canClose ? [['tpsl', 'TP / SL', 'sk', PENCIL], ['closemkt', 'Close', 'no', ICON.close]] : []
    };
  }
  if (tab === 'orders') {
    const cells = [['Price', hasPrice(r) ? num(price(r.price, m)) : 'Market'], ['Size', r.wholePosition ? sizeText(r, m) : num(sizeText(r, m))], ['Filled', num(filledPct(r))]];
    if (isTrigger(r)) cells.push(['Trigger', num(r.triggered ? 'Triggered' : triggerText(r, m))]);
    cells.push(['Reduce Only', r.reduceOnly ? 'Yes' : 'No']);
    if (r.tp || r.sl || r.slTrail || (r.tps && r.tps.length)) cells.push(['TP / SL', num(r.slTrail || (r.tps && r.tps.length) ? attached(r, m, ' / ') : tpslText(r, m))]);
    const can = perms.canClose && editFields(r).length;
    const actions = (can ? btn('edit', 'Edit') : '') + (perms.canCancel && !r.noCancel ? btn('cancel', 'Cancel', 'tb-red') : '');
    const swipe = [];
    if (can) swipe.push(['edit', 'Edit', 'sk', PENCIL]);
    if (perms.canCancel && !r.noCancel) swipe.push(['cancel', 'Cancel', 'no', ICON.close]);
    return { parts: [['tb-hd', headRow(r.market, sidePill(isLongSide(r.side), sideWord(r.side) + ' ' + typeOf(r)) + (r.wholePosition ? pill('Position') : ''), when(r.createdAt, true))], ['tb-grid', kv(cells)], ['tb-act', actions]], swipe };
  }
  const past = (pills, at, cells) => ({ parts: [['tb-hd', headRow(r.market, pills, when(at, true))], ['tb-grid', kv(cells)]], swipe: [] });
  if (tab === 'history') {
    const out = past(sidePill(isLongSide(r.side), sideWord(r.side) + ' ' + typeOf(r)) + statusPill(r), r.updatedAt,
      [['Price', num(pastPx(r, m))], ['Size', pastSize(r, m)], ['Filled', pastFilled(r, m)]]);
    if (hasCopyColumn(ctx)) out.parts.push(['tb-copy', copyCell(ctx, r)]);
    return out;
  }
  if (tab === 'fills') {
    return past(sidePill(isLongSide(r.side), dirText(r)) + (isClosing(r) ? shareTrade(r) : ''), r.time,
      [['Price', num(price(r.price, m))], ['Size', num(size(r.size, m))], ['Value', num(usd(r.price * r.size))], ['Fee', num(usd(r.fee))], ['Realized PnL', pnlCell(r.realizedPnl)], ['Role', esc(roleText(r))]]);
  }
  return past(sidePill(r.side === 'long', posWord(r.side)), r.time,
    [['Position Size', num(size(r.positionSize, m), sideCls(r.side))], ['Rate', num(funding(r.rate))], ['Payment', payCell(r.payment)]]);
}
