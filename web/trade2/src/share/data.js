/* The one trade a card shows, read from the engine when the sheet opens (a snapshot). Nothing is made up: an open position
   comes from getPositions; a closed trade from its closing fill. No balance, size or account name is ever collected (only whether it is a
   practice account).
   A fill has no entry price of its own, so it is worked out from what the fill realized:
     entry = exit - realizedPnl / (closed size, negative for a short)
   The closed size is the fill's size, except for an order that flipped the position (Reverse), where the earlier fills say how
   much was open. fill.entryPrice / fill.closedSize / fill.leverage are used instead when the engine sends them; without a
   leverage the card shows the unleveraged price return and says so, never a guessed ROE. */

import { TF_SEC } from '../engine/adapter.js';
import { isSample } from '../portfolio/history.js';

const DAY = 86400;
const EPS = 1e-9;

export const isClosing = (fill) => /^Close/.test(fill.direction || '');

/* Walks this market's fills up to the target: how much was open just before it, and since when. qty 0 = not known. */
function replay(fills, target) {
  const list = fills.filter((f) => f.market === target.market).reverse().sort((a, b) => a.time - b.time);
  let qty = 0;
  let since = null;
  for (const f of list) {
    const dir = f.side === 'buy' ? 1 : -1;
    const closing = isClosing(f);
    const matches = closing ? Math.sign(qty) === -dir : Math.sign(qty) === dir;
    if (f.id === target.id) return { qty: matches ? Math.abs(qty) : 0, since: matches ? since : null };
    if (!closing) {
      if (!matches) { qty = 0; since = f.time; }
      qty += dir * f.size;
    } else if (!matches) {
      qty = 0;
      since = null;
    } else {
      const rest = f.size - Math.abs(qty);
      qty += dir * Math.min(f.size, Math.abs(qty));
      if (Math.abs(qty) < EPS) {
        qty = rest > EPS ? dir * rest : 0;
        since = rest > EPS ? f.time : null;
      }
    }
  }
  return { qty: 0, since: null };
}

/* Price points of the trade: entry, the closes in between, then the exit (or the mark now). */
async function line(ctx, market, entry, openedAt, endAt, last) {
  const from = (openedAt || endAt - DAY * 1000) / 1000;
  const to = endAt / 1000;
  const tf = Object.keys(TF_SEC).find((k) => (to - from) / TF_SEC[k] <= 96) || '1d';
  let bars = [];
  try {
    bars = await ctx.engine.getCandles({ market, tf, limit: 120, before: Math.floor(to) + 1 });
  } catch (e) { console.warn(e); }
  const mid = bars.filter((b) => b.time >= from && b.time + TF_SEC[tf] <= to).map((b) => b.close);
  return (openedAt ? [entry] : []).concat(mid, last);
}

async function openTrade(ctx, accountId, market) {
  const pos = (await ctx.engine.getPositions(accountId)).find((p) => p.market === market);
  if (!pos) return null;
  const at = ctx.now();
  return {
    open: true, market, side: pos.side, leverage: pos.leverage, roe: pos.roe, pnl: pos.unrealizedPnl,
    entry: pos.entryPrice, exit: pos.markPrice, openedAt: pos.openedAt, at,
    line: await line(ctx, market, pos.entryPrice, pos.openedAt, at, pos.markPrice)
  };
}

async function closedTrade(ctx, accountId, fillId) {
  const fills = await ctx.engine.getFills(accountId, { limit: 1000 });
  const fill = fills.find((f) => f.id === fillId);
  if (!fill || !isClosing(fill)) return null;
  const dir = fill.direction === 'Close Long' ? 1 : -1;
  const past = replay(fills, fill);
  let closed = fill.closedSize || fill.size;
  let entry = fill.entryPrice;
  if (!entry) {
    if (!fill.closedSize && fill.kind === 'order') {
      const orders = await ctx.engine.getOrderHistory(accountId, { limit: 500 });
      const order = orders.find((o) => o.id === fill.orderId);
      /* only an order that was not reduce only can have opened the other side with the same fill */
      if (!order || !order.reduceOnly) {
        if (past.qty) closed = Math.min(fill.size, past.qty);
        else if ((await ctx.engine.getPositions(accountId)).some((p) => p.market === fill.market && p.openedAt === fill.time)) return null;
      }
    }
    entry = fill.price - fill.realizedPnl / (closed * dir);
  }
  if (!(entry > 0)) return null;
  const move = dir * (fill.price - entry) / entry;
  const leverage = fill.leverage || null;
  return {
    open: false, market: fill.market, side: dir > 0 ? 'long' : 'short', leverage, roe: leverage ? move * leverage : move, pnl: fill.realizedPnl,
    entry, exit: fill.price, openedAt: past.since, at: fill.time,
    line: await line(ctx, fill.market, entry, past.since, fill.time, fill.price)
  };
}

/* ref = { accountId, market } for an open position, { accountId, fillId } for a closed trade. null when it is gone. */
export async function loadTrade(ctx, ref) {
  const trade = ref.fillId ? await closedTrade(ctx, ref.accountId, ref.fillId) : await openTrade(ctx, ref.accountId, ref.market);
  if (!trade) return null;
  trade.info = ctx.market(trade.market);
  /* mock data (the same test Portfolio uses): every live account is simulated too, so that flag says nothing about samples */
  trade.sample = isSample(ctx);
  trade.practice = (await ctx.engine.getAccount(ref.accountId)).kind === 'practice';
  return trade;
}
