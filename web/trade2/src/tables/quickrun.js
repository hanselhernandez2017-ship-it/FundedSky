/* Sends the quick position actions (quick.js). Every one is checked again on fresh data when it is sent, so a confirm that sat
   open while the position or the account changed cannot do something else than it said.
   With one-click on (oneclick.js), partial closes and Break-Even send at once; Reverse always asks. */

import { esc } from '../core/dom.js';
import { size, price, usd } from '../core/format.js';
import { notify } from '../core/notify.js';
import { report, send } from './editors.js';
import { reasons, partSize, entryStop } from './quick.js';
import { maySkip } from './oneclick.js';

/* one action at a time per position, shared by every mount, and held for half a second after it, so a double click or a
   double tap cannot send twice */
const busy = new Set();

/* marks orders sent from the positions table (live keeps it as the order's client id) */
const clientId = () => 'table-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const closing = (accountId, pos, s, type) => ({ accountId, market: pos.market, side: pos.side === 'long' ? 'sell' : 'buy', type, size: s, reduceOnly: true });
const word = (side) => (side === 'long' ? 'Long' : 'Short');
const other = (side) => (side === 'long' ? 'Short' : 'Long');

function refused(ctx, why) {
  ctx.toast({ title: 'Not Available', body: why, tone: 'wa' });
}

/* getEnv() is read again at send time */
async function guard(ctx, accountId, pos, getEnv, pick, fn) {
  const key = accountId + '|' + pos.market;
  if (busy.has(key)) return;
  busy.add(key);
  try {
    let now = null;
    try { now = (await ctx.engine.getPositions(accountId)).find((p) => p.market === pos.market) || null; }
    catch (e) { console.warn(e); report(ctx, { ok: false, message: 'No connection. Please try again.' }); return; }
    if (!now || now.side !== pos.side) { refused(ctx, 'This position has changed. Nothing was sent.'); return; }
    const why = pick(reasons(ctx, getEnv(accountId), now));
    if (why) { refused(ctx, why); return; }
    await fn(now);
  } finally {
    setTimeout(() => busy.delete(key), 500);
  }
}

export function closePart(ctx, accountId, pos, getEnv, pct) {
  const go = () => guard(ctx, accountId, pos, getEnv, (q) => q.parts[pct], async (now) => {
    const s = partSize(now, ctx.market(now.market), pct);
    report(ctx, await send(ctx, () => ctx.engine.closePosition({ accountId, market: now.market, size: s })));
  });
  const why = reasons(ctx, getEnv(accountId), pos).parts[pct];
  if (why) return refused(ctx, why);
  const m = ctx.market(pos.market);
  const s = partSize(pos, m, pct);
  if (maySkip(ctx, closing(accountId, pos, s, 'market'))) return go();
  const left = Number((pos.size - s).toFixed(m.sizeDecimals));
  ctx.confirm({
    title: 'Close ' + pct + '% Of ' + pos.market + ' ' + word(pos.side) + '?',
    body: esc((pos.side === 'long' ? 'Sells ' : 'Buys ') + size(s, m) + ' ' + m.base + ' at market. ' + size(left, m) + ' ' + m.base + ' stays open.'),
    yes: 'Close ' + pct + '%', tone: 'no', onYes: go
  });
}

export function reverse(ctx, accountId, pos, getEnv) {
  const why = reasons(ctx, getEnv(accountId), pos).reverse;
  if (why) return refused(ctx, why);
  const m = ctx.market(pos.market);
  const to = other(pos.side);
  const go = () => guard(ctx, accountId, pos, getEnv, (q) => q.reverse, async (now) => {
    const first = await send(ctx, () => ctx.engine.closePosition({ accountId, market: now.market }));
    if (!report(ctx, first)) return;
    const closed = first.order.filled;
    const stayed = (body) => notify('info', { title: 'Reverse: New ' + to + ' Not Opened', body, tone: 'wa', market: now.market });
    if (closed < now.size - m.sizeStep / 2) { stayed('Only part of your ' + word(now.side) + ' closed. Check your positions.'); return; }
    const second = await send(ctx, () => ctx.engine.placeOrder({ accountId, market: now.market, side: now.side === 'long' ? 'sell' : 'buy', type: 'market', size: closed, clientId: clientId() }));
    if (!second.ok) { stayed('Your ' + word(now.side) + ' is closed. ' + second.message); return; }
    if (second.order.filled < closed - m.sizeStep / 2) notify('info', { title: 'Reverse: ' + to + ' Partly Filled', body: 'Filled ' + size(second.order.filled, m) + ' of ' + size(closed, m) + ' ' + m.base + '.', tone: 'wa', market: now.market });
  });
  ctx.confirm({
    title: 'Reverse ' + pos.market + ' ' + word(pos.side) + '?',
    body: esc('This closes your ' + word(pos.side) + ' and opens a new ' + to + ' position of the same size (' + size(pos.size, m) + ' ' + m.base + ') at market.') + '<br><b>Your stop and take profit do not carry over to the new position.</b><br><span class="mu">' + esc('Two orders, each with a fee (about ' + usd(2 * pos.size * pos.markPrice * m.takerFee) + ' in total).') + '</span>',
    yes: 'Close And Open ' + to, tone: pos.side === 'long' ? 'sell' : 'buy', onYes: go
  });
}

export function breakEven(ctx, accountId, pos, getEnv) {
  const why = reasons(ctx, getEnv(accountId), pos).breakeven;
  if (why) return refused(ctx, why);
  const m = ctx.market(pos.market);
  const go = () => guard(ctx, accountId, pos, getEnv, (q) => q.breakeven, async (now) => {
    const r = await send(ctx, () => ctx.engine.setPositionTpSl({ accountId, market: now.market, sl: entryStop(now, m) }));
    if (report(ctx, r)) ctx.toast({ title: 'Stop Moved To Break-Even', body: now.market + ' @ ' + price(entryStop(now, m), m), tone: 'ok' });
  });
  if (maySkip(ctx, closing(accountId, pos, pos.size, 'stop-market'))) return go();
  ctx.confirm({
    title: 'Move Stop To Break-Even?',
    body: esc('Sets the stop loss on your ' + pos.market + ' ' + word(pos.side) + ' to your entry price, ' + price(entryStop(pos, m), m) + '.' + (pos.sl ? ' It replaces your stop at ' + price(pos.sl, m) + '.' : '')) + '<br><span class="mu">Fees are not covered, and a fast market can fill worse.</span>',
    yes: 'Move Stop', tone: '', onYes: go
  });
}
