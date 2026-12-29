/* Sends the quick position actions (quick.js). Every one is checked again on fresh data when it is sent, so a confirm that sat
   open while the position or the account changed cannot do something else than it said.
   With One-Click on (oneclick.js, ticket/confirm.js), partial closes and Break-Even send at once; Reverse always asks, and is one
   order of twice the position's size (Risk review §2.7), so it can't stop half way. */

import { esc } from '../core/dom.js';
import { size, price, orderUsd, pairName } from '../core/format.js';
import { notify } from '../core/notify.js';
import { report, send } from './editors.js';
import { reasons, partSize, entryStop } from './quick.js';
import { maySkip } from './oneclick.js';
import { confirmOrder, makeClientId, oneClickCap } from '../ticket/confirm.js';
import { roomShare } from '../core/risk.js';
import { warnHedge } from '../copy/ticket.js';

/* one action at a time per position, shared by every mount, and held for half a second after it, so a double click or a
   double tap cannot send twice */
const busy = new Set();
/* A Reverse that failed with no connection may still have reached the server. Trying the same Reverse again (same account,
   market, side and size, within RETRY_MS) sends the same clientId, so the server returns that order instead of a second one. */
const RETRY_MS = 5 * 60e3;
const lost = new Map();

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
    catch (e) { console.warn(e); report(ctx, { ok: false, message: 'No connection. Check your positions and open orders before trying again.' }); return; }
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
  if (maySkip(ctx, closing(accountId, pos, s, 'market'), pos)) return go();
  const left = Number((pos.size - s).toFixed(m.sizeDecimals));
  ctx.confirm({
    title: 'Close ' + pct + '% Of ' + pairName(pos.market) + ' ' + word(pos.side) + '?',
    body: esc((pos.side === 'long' ? 'Sells ' : 'Buys ') + size(s, m) + ' ' + m.base + ' at market. ' + size(left, m) + ' ' + m.base + ' stays open.'),
    yes: 'Close ' + pct + '%', tone: 'no', onYes: go
  });
}

export function reverse(ctx, accountId, pos, getEnv) {
  const why = reasons(ctx, getEnv(accountId), pos).reverse;
  if (why) return refused(ctx, why);
  const m = ctx.market(pos.market);
  const to = other(pos.side);
  const flip = (p) => Number((p.size * 2).toFixed(m.sizeDecimals));
  const req = { accountId, market: pos.market, side: pos.side === 'long' ? 'sell' : 'buy', type: 'market', size: flip(pos) };
  const key = accountId + '|' + req.market + '|' + req.side + '|' + req.size;
  const was = lost.get(key);
  if (was && Date.now() - was.at < RETRY_MS) req.clientId = was.cid;
  const go = () => guard(ctx, accountId, pos, getEnv, (q) => q.reverse, async (now) => {
    /* the confirm said twice this size: if the position changed while it was open, send nothing */
    if (Math.abs(now.size - pos.size) > m.sizeStep / 2) { refused(ctx, 'Your ' + pairName(pos.market) + ' position changed size while the confirm was open. Nothing was sent. Check it and try Reverse again.'); return; }
    if (!req.clientId) req.clientId = makeClientId('reverse');
    let r;
    try {
      r = await ctx.engine.placeOrder(req);
      /* the server answered (filled or refused): the next Reverse is a new order; not confirmed yet (pending): a retry resends the same id */
      if (r && r.pending) lost.set(key, { cid: req.clientId, at: Date.now() }); else lost.delete(key);
    } catch (e) {
      console.warn(e);
      lost.set(key, { cid: req.clientId, at: Date.now() });
      r = { ok: false, message: 'No connection. Check your positions before trying again: Reverse again sends the same order, so it cannot fill twice.' };
    }
    if (!report(ctx, r)) return;
    const done = r.order.filled;
    if (done < req.size - m.sizeStep / 2) notify('info', { title: 'Reverse: Partly Filled', body: 'Filled ' + size(done, m) + ' of ' + size(req.size, m) + ' ' + m.base + '. Check your positions.', tone: 'wa', market: now.market });
  });
  /* Skip Reverse Confirmation (Trading Settings): the new position is an opening order, so it still asks when it is over the
     One-Click Max Order or less than 25% of a loss limit is left */
  let ask = '';
  if (ctx.store.get().prefs.skipReverseConfirm) {
    const a = ctx.account(accountId);
    const share = a ? roomShare(a) : null;
    if (!a || pos.size * pos.markPrice > oneClickCap(ctx, a) + 1e-6) ask = 'This Reverse is over your One-Click Max Order, so it asks first.';
    else if (share != null && share < 0.25) ask = 'Less than 25% of your Daily Loss or Max Loss is left, so Reverse asks first.';
    else { warnHedge(ctx, req, pos); go(); return; }
  }
  const fee = 2 * pos.size * pos.markPrice * m.takerFee;
  confirmOrder(ctx, req, {
    source: 'reverse', forceConfirm: true, ref: pos.markPrice, position: pos,
    title: 'Reverse ' + pairName(pos.market) + ' ' + word(pos.side) + '?', pill: 'Reverse', tags: ['Market'],
    rows: [['Now', word(pos.side) + ' ' + size(pos.size, m) + ' ' + esc(m.base)], ['After', to + ' ' + size(pos.size, m) + ' ' + esc(m.base)],
      ['Order', (req.side === 'buy' ? 'Buy ' : 'Sell ') + size(req.size, m) + ' ' + esc(m.base) + ' at market \u2248 ' + price(pos.markPrice, m)], ['Fee (Taker)', orderUsd(fee)]],
    note: (ask ? ask + ' ' : '') + 'One market order closes your ' + word(pos.side) + ' and opens a ' + to + ' of the same size. The new position has no Stop Loss or Take Profit. The price can move while it fills (slippage), and the new ' + to + ' may fill only in part.',
    yes: 'Close And Open ' + to
  }).then((ok) => { if (ok) go(); });
}

export function breakEven(ctx, accountId, pos, getEnv) {
  const why = reasons(ctx, getEnv(accountId), pos).breakeven;
  if (why) return refused(ctx, why);
  const m = ctx.market(pos.market);
  const go = () => guard(ctx, accountId, pos, getEnv, (q) => q.breakeven, async (now) => {
    const r = await send(ctx, () => ctx.engine.setPositionTpSl({ accountId, market: now.market, sl: entryStop(now, m) }));
    if (report(ctx, r)) ctx.toast({ title: 'Stop Moved To Break-Even', body: pairName(now.market) + ' @ ' + price(entryStop(now, m), m) + '. Fees are not covered.', tone: 'ok' });
  });
  if (maySkip(ctx, closing(accountId, pos, pos.size, 'stop-market'), pos)) return go();
  ctx.confirm({
    title: 'Stop To Break-Even?',
    body: esc('Sets the Stop Loss on your ' + pairName(pos.market) + ' ' + word(pos.side) + ' to your entry price, ' + price(entryStop(pos, m), m) + '.' + (pos.sl ? ' It replaces your Stop Loss at ' + price(pos.sl, m) + '.' : '')) + '<br><span class="mu">Fees are not covered, and a fast market can fill worse.</span>',
    yes: 'Stop To Break-Even', tone: '', onYes: go
  });
}
