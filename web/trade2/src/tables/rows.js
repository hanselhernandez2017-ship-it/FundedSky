/* What each row shows. COLUMNS drive the desktop tables (cell HTML + sort value); cardParts() drives the phone cards.
   Both return HTML strings; the mount only writes a part into the DOM when its string changed, so buttons are never replaced
   under a pointer. perms = { canClose, canCancel } from the account status. */

import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, size, usd, pct, funding, dateTime, dateTimeUtc, tone, TYPE_LABEL } from '../core/format.js';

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
const when = (t) => '<span class="num mu" title="' + esc(dateTimeUtc(t)) + ' UTC">' + dateTime(t) + '</span>';

export const isTrigger = (r) => !!r.triggerPrice;
export const hasPrice = (r) => r.type === 'limit' || r.type === 'stop-limit';

/* "Mark ≥ 95,800": buy stops and sell take-profits trigger upwards; a position's TP / SL row carries the closing side. */
export function triggerText(r, m) {
  if (!r.triggerPrice) return DASH;
  const up = r.type === 'take-profit' ? r.side === 'sell' : r.type === 'stop-loss' ? r.side === 'buy' : r.side === 'buy';
  return 'Mark ' + (up ? '\u2265 ' : '\u2264 ') + price(r.triggerPrice, m);
}

const nearLiq = (r) => !!r.liqPrice && Math.abs(r.markPrice - r.liqPrice) / r.markPrice <= 0.1;
const liqHtml = (r, m) => num(r.liqPrice ? price(r.liqPrice, m) : DASH, 'wa' + (nearLiq(r) ? ' tb-near' : ''));
const fundNote = (r) => 'Funding so far: ' + usd(r.fundingPaid, { sign: true }) + ' (already in your balance)';
const tpslText = (r, m) => (r.tp ? price(r.tp, m) : '\u2014') + ' / ' + (r.sl ? price(r.sl, m) : '\u2014');
const roleText = (r) => (r.kind === 'order' ? (r.liquidity === 'maker' ? 'Maker' : 'Taker') : (TYPE_LABEL[r.kind] || cap(r.kind)));
const dirText = (r) => r.direction || sideWord(r.side);
const filledPct = (r) => (r.wholePosition || !r.size ? DASH : Math.round(r.filled / r.size * 100) + '%');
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
  if (hasPrice(r)) out.push('price');
  if (isTrigger(r) && !r.triggered) out.push('triggerPrice');
  if (!r.wholePosition) out.push('size');
  return out;
}

const col = (id, head, sort, html, extra) => ({ id, head, sort, html, ...extra });

const marketBtn = (r) => '<button class="tb-mkt" data-act="goto" title="Show ' + esc(r.market) + '">' + esc(r.market) + '</button>';
const sidePill = (long, text) => '<span class="pill tb-side ' + (long ? 'ok' : 'no') + '">' + esc(text) + '</span>';

export function columns(ctx, tab, perms, spark) {
  const M = (r) => ctx.market(r.market);
  const market = (sticky) => col('market', 'Market', (r) => r.market, marketBtn, { left: true, stick: sticky });
  const time = (key) => col('time', 'Time', (r) => r[key], (r) => when(r[key]), { left: true });
  const side = col('side', 'Side', (r) => r.side, (r) => sidePill(r.side === 'buy', sideWord(r.side)), { left: true });
  const type = col('type', 'Type', (r) => r.type, (r) => esc(TYPE_LABEL[r.type] || r.type) + (r.wholePosition ? ' ' + pill('Position') : ''), { left: true });

  if (tab === 'positions') return [
    col('market', 'Market', (r) => r.market, (r) => marketBtn(r) + ' ' + sidePill(r.side === 'long', posWord(r.side) + ' ' + r.leverage + '\u00d7'), { left: true, stick: true }),
    col('size', 'Size / Value', (r) => r.notional, (r) => two(num(size(r.size, M(r)) + ' ' + M(r).base, sideCls(r.side)), num(usd(r.notional)))),
    col('entry', 'Entry Price', (r) => r.entryPrice, (r) => num(price(r.entryPrice, M(r)))),
    col('mark', 'Mark Price', (r) => r.markPrice, (r) => num(price(r.markPrice, M(r)))),
    col('liq', 'Liq. Price', (r) => r.liqPrice || 0, (r) => liqHtml(r, M(r))),
    col('margin', 'Margin', (r) => r.margin, (r) => two(num(usd(r.margin)), r.marginMode === 'cross' ? 'Cross' : 'Isolated')),
    col('pnl', 'Unrealized PnL (ROE)', (r) => r.unrealizedPnl, (r) => '<span title="' + esc(fundNote(r)) + '">' + two(num(usd(r.unrealizedPnl, { sign: true }), tone(r.unrealizedPnl)), num(pct(r.roe), tone(r.unrealizedPnl))) + '</span>'),
    col('spark', 'Since Entry', null, (r) => spark(r, 76, 26)),
    col('tpsl', 'TP / SL', null, (r) => (perms.canClose
      ? '<button class="tb-edit num" data-act="tpsl" aria-haspopup="dialog" aria-label="Edit TP / SL for ' + esc(r.market) + '">' + tpslText(r, M(r)) + PENCIL + '</button>'
      : num(tpslText(r, M(r))))),
    col('act', 'Close', null, (r) => (perms.canClose
      ? '<span class="tb-btns"><button class="btn sm" data-act="closemkt" aria-label="Close ' + esc(r.market) + ' at market">Market</button><button class="btn sm" data-act="closelim" aria-haspopup="dialog" aria-label="Close ' + esc(r.market) + ' at limit">Limit</button></span>'
      : span('Read Only', 'mu')), { stickR: true })
  ];
  if (tab === 'orders') return [
    time('createdAt'),
    market(true),
    type,
    side,
    col('price', 'Price', (r) => r.price || 0, (r) => (hasPrice(r) ? editable('price', price(r.price, M(r)), perms.canClose, 'price') : span('Market', 'mu'))),
    col('size', 'Size', (r) => r.size, (r) => (r.wholePosition ? span('Entire Position', 'mu') : editable('size', size(r.size, M(r)), perms.canClose, 'size'))),
    col('filled', 'Filled', (r) => (r.size ? r.filled / r.size : 0), (r) => num(filledPct(r))),
    col('reduce', 'Reduce Only', null, (r) => (r.reduceOnly ? 'Yes' : 'No')),
    col('trigger', 'Trigger', (r) => r.triggerPrice || 0, (r) => (isTrigger(r) && !r.triggered ? editable('triggerPrice', triggerText(r, M(r)), perms.canClose, 'trigger price') : num(r.triggered ? 'Triggered' : DASH, 'mu'))),
    col('act', '', null, () => (perms.canCancel ? '<button class="tb-link tb-red" data-act="cancel">Cancel</button>' : ''), { stickR: true, headHtml: perms.canCancel ? '<button class="tb-link tb-red" data-act="cancelall">Cancel All</button>' : '' })
  ];
  if (tab === 'history') return [
    time('updatedAt'),
    market(true),
    type,
    side,
    col('price', 'Price', (r) => r.avgFillPrice || r.price || 0, (r) => num(r.avgFillPrice ? price(r.avgFillPrice, M(r)) : r.price ? price(r.price, M(r)) : 'Market')),
    col('size', 'Size', (r) => r.size, (r) => num(size(r.size, M(r)))),
    col('filled', 'Filled', (r) => r.filled, (r) => num(size(r.filled, M(r)))),
    col('status', 'Status', (r) => r.status, (r) => statusPill(r)),
    col('id', 'Order ID', null, (r) => '<button class="tb-id num" data-act="copy" title="Copy Order ID">' + esc(r.id) + '</button>')
  ];
  if (tab === 'fills') return [
    time('time'),
    market(true),
    col('dir', 'Direction', (r) => dirText(r), (r) => span(esc(dirText(r)), sideCls(r.side)), { left: true }),
    col('price', 'Price', (r) => r.price, (r) => num(price(r.price, M(r)))),
    col('size', 'Size', (r) => r.size, (r) => num(size(r.size, M(r)))),
    col('value', 'Value', (r) => r.price * r.size, (r) => num(usd(r.price * r.size))),
    col('fee', 'Fee', (r) => r.fee, (r) => num(usd(r.fee))),
    col('rpnl', 'Realized PnL', (r) => r.realizedPnl, (r) => pnlCell(r.realizedPnl)),
    col('role', 'Role', (r) => roleText(r), (r) => esc(roleText(r)))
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
const kv = (list) => list.map(([label, value]) => '<div class="tb-kv"><span>' + label + '</span><b>' + value + '</b></div>').join('');
const headRow = (market, pills, right) => '<b class="tb-sym">' + esc(market) + '</b>' + pills + (right ? '<span class="tb-when">' + right + '</span>' : '');
const tpslChips = (r, m, can) => {
  const chip = (cls, label, v) => (can
    ? '<button class="tb-tag ' + (v ? cls : '') + '" data-act="tpsl" aria-haspopup="dialog">' + label + ' <span class="num">' + (v ? price(v, m) : 'Add') + '</span></button>'
    : '<span class="tb-tag ' + (v ? cls : '') + '">' + label + ' <span class="num">' + (v ? price(v, m) : '\u2014') + '</span></span>');
  return chip('ok', 'TP', r.tp) + chip('no', 'SL', r.sl);
};
const btn = (act, label, cls) => '<button class="btn ' + (cls || '') + '" data-act="' + act + '">' + label + '</button>';

/* -> { parts: [[class, html]], swipe: [[act, label, cls, icon]] } */
export function cardParts(ctx, tab, r, perms, spark) {
  const m = ctx.market(r.market);
  if (tab === 'positions') {
    const t = tone(r.unrealizedPnl);
    return {
      parts: [
        ['tb-hd', headRow(r.market, sidePill(r.side === 'long', posWord(r.side) + ' ' + r.leverage + '\u00d7') + pill(r.marginMode === 'cross' ? 'Cross' : 'Isolated'))],
        ['tb-hero', '<div title="' + esc(fundNote(r)) + '"><span class="mu">Unrealized PnL</span><b class="num ' + t + '">' + usd(r.unrealizedPnl, { sign: true }) + '</b></div><span class="pill tb-roe num ' + (t === 'dn' ? 'no' : t === 'up' ? 'ok' : '') + '">ROE ' + pct(r.roe) + '</span>'],
        ['tb-chart', spark(r, 320, 44)],
        ['tb-grid', kv([['Size', num(size(r.size, m) + ' ' + m.base, sideCls(r.side))], ['Entry', num(price(r.entryPrice, m))], ['Mark', num(price(r.markPrice, m))],
          ['Liq. Price', liqHtml(r, m)], ['Margin', num(usd(r.margin))], ['Value', num(usd(r.notional))]])],
        ['tb-tags', tpslChips(r, m, perms.canClose)],
        ['tb-act', perms.canClose ? btn('closelim', 'Close Limit') + btn('closemkt', 'Close Market') : '']
      ],
      swipe: perms.canClose ? [['tpsl', 'TP / SL', 'sk', PENCIL], ['closemkt', 'Close', 'no', ICON.close]] : []
    };
  }
  if (tab === 'orders') {
    const cells = [['Price', hasPrice(r) ? num(price(r.price, m)) : 'Market'], ['Size', r.wholePosition ? sizeText(r, m) : num(sizeText(r, m))], ['Filled', num(filledPct(r))]];
    if (isTrigger(r)) cells.push(['Trigger', num(r.triggered ? 'Triggered' : triggerText(r, m))]);
    cells.push(['Reduce Only', r.reduceOnly ? 'Yes' : 'No']);
    const can = perms.canClose && editFields(r).length;
    const actions = (can ? btn('edit', 'Edit') : '') + (perms.canCancel ? btn('cancel', 'Cancel', 'tb-red') : '');
    const swipe = [];
    if (can) swipe.push(['edit', 'Edit', 'sk', PENCIL]);
    if (perms.canCancel) swipe.push(['cancel', 'Cancel', 'no', ICON.close]);
    return { parts: [['tb-hd', headRow(r.market, sidePill(isLongSide(r.side), sideWord(r.side) + ' ' + (TYPE_LABEL[r.type] || r.type)) + (r.wholePosition ? pill('Position') : ''), when(r.createdAt))], ['tb-grid', kv(cells)], ['tb-act', actions]], swipe };
  }
  const past = (pills, at, cells) => ({ parts: [['tb-hd', headRow(r.market, pills, when(at))], ['tb-grid', kv(cells)]], swipe: [] });
  if (tab === 'history') {
    return past(sidePill(isLongSide(r.side), sideWord(r.side) + ' ' + (TYPE_LABEL[r.type] || r.type)) + statusPill(r), r.updatedAt,
      [['Price', num(r.avgFillPrice ? price(r.avgFillPrice, m) : r.price ? price(r.price, m) : 'Market')], ['Size', num(size(r.size, m))], ['Filled', num(size(r.filled, m))]]);
  }
  if (tab === 'fills') {
    return past(sidePill(isLongSide(r.side), dirText(r)), r.time,
      [['Price', num(price(r.price, m))], ['Size', num(size(r.size, m))], ['Value', num(usd(r.price * r.size))], ['Fee', num(usd(r.fee))], ['Realized PnL', pnlCell(r.realizedPnl)], ['Role', esc(roleText(r))]]);
  }
  return past(sidePill(r.side === 'long', posWord(r.side)), r.time,
    [['Position Size', num(size(r.positionSize, m), sideCls(r.side))], ['Rate', num(funding(r.rate))], ['Payment', payCell(r.payment)]]);
}
