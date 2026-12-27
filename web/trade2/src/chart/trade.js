/* Orders sent from the chart (on-chart Buy / Sell, right-click / long-press menu): one place for the one-click decision,
   the confirm, sending and the repeat guard, so the chart has a single seam to the ticket's rules.

   MERGE NOTE (Risk review, /tmp/team/trade2/easy/risk-review.md): the ticket lane is building
   src/ticket/confirm.js with oneClickAllowed(ctx, req) -> { skip, reason } and confirmOrder(...). When it lands, the bodies
   of oneClickCheck() and confirmChartOrder() below should call those instead; nothing else in the chart needs to change.
   Until then the fallback below follows the review's mandatory points that apply to the chart:
   - one-click (or confirms turned off in Ticket Settings) skips the confirm only for orders that pass the checks;
   - an opening order worth more than the account's starting balance always asks (the one-click size cap);
   - with Daily Loss or Max Loss room under 25% of its limit (the 75% warning), opening orders always ask;
   - closes and reduce-only orders are never capped;
   - in-flight lock plus a 500 ms repeat block per market and side for opening orders;
   - clientId is tagged with the source: 'chart-oc-' (sent without a confirm) or 'chart-' (confirmed).
   Every money and rule check stays in the engine; refusals come back as { ok: false, message } and are shown as-is. */

import { esc } from '../core/dom.js';
import { landState } from '../shell/land.js';
import { openOrderConfirm } from '../ticket/dialogs.js';
import { estLiq } from '../ticket/math.js';

const REPEAT_MS = 500;
const inflight = new Set();
const lastSent = new Map();
const DASH = '\u2014';

/* Can the account trade this market right now, and which side is blocked? Same reasons and order as the ticket
   (shell/land.js landState mirrors ticket reason()). -> { block: null|'all'|'buy'|'sell', text, why, act, closeOnly } */
export function tradeState(ctx, tick, pos, haveQuote) {
  const s = landState(ctx, tick, pos);
  if (s && s.block) return { block: s.block, text: s.text, why: s.why, act: s.act || '', closeOnly: s.block !== 'all' };
  if (!tick || !haveQuote) return { block: 'all', text: 'Loading\u2026', why: 'Waiting for prices.', act: '', closeOnly: false };
  return { block: null, text: '', why: '', act: '', closeOnly: false };
}

function roomLow(account) {
  const r = account && account.rules;
  if (!r) return false;
  return [r.dailyLoss, r.maxLoss].some((x) => x && x.limit > 0 && typeof x.left === 'number' && x.left < x.limit * 0.25);
}

/* -> { skip, reason }. skip: send without the confirm. reason: why it asks even though one-click is on (shown as a tag). */
export function oneClickCheck(ctx, req, { account, ref }) {
  const p = ctx.store.get().prefs || {};
  const wants = p.oneClick === true || p.confirmOrders === false;
  if (!wants) return { skip: false, reason: '' };
  if (req.reduceOnly) return { skip: true, reason: '' };
  if (account && account.startBalance > 0 && req.size * ref > account.startBalance) return { skip: false, reason: 'Above One-Click Size Cap' };
  if (roomLow(account)) return { skip: false, reason: 'Near Loss Limit' };
  return { skip: true, reason: '' };
}

function sideName(req, pos) {
  const long = req.side === 'buy';
  if (req.reduceOnly) return long ? 'Buy / Close Short' : 'Sell / Close Long';
  if (pos && (pos.side === 'long') !== long) return long ? 'Buy / Close Short' : 'Sell / Close Long';
  return long ? 'Buy / Long' : 'Sell / Short';
}

/* The ticket's own confirm (ticket/dialogs.js), filled with the chart order's figures. */
export async function confirmChartOrder(ctx, req, { m, account, pos, ref, reason, onYes }) {
  let lv = null;
  try { lv = await ctx.engine.getLeverage({ accountId: req.accountId, market: m.id }); } catch (e) { lv = null; }
  const lev = (lv && lv.leverage) || 1;
  const mode = (lv && lv.marginMode) || 'cross';
  const long = req.side === 'buy';
  const held = pos ? (pos.side === 'long' ? pos.size : -pos.size) : 0;
  const after = held + (long ? req.size : -req.size);
  const increase = Math.max(0, Math.abs(after) - Math.abs(held));
  const maker = req.type === 'limit';
  const feeRate = maker ? m.makerFee : m.takerFee;
  const rows = [];
  if (req.triggerPrice != null) rows.push(['Trigger (Mark ' + (long ? '\u2265' : '\u2264') + ')', esc(ctx.fmt.price(req.triggerPrice, m))]);
  rows.push(['Price', req.price != null ? esc(ctx.fmt.price(req.price, m)) : 'Market \u2248 ' + esc(ctx.fmt.price(ref, m))]);
  rows.push(['Size', esc(ctx.fmt.size(req.size, m)) + ' ' + esc(m.base) + ' \u00b7 ' + esc(ctx.fmt.usd(req.size * ref))]);
  rows.push(['Margin', esc(ctx.fmt.usd(req.reduceOnly ? 0 : increase * ref / lev))]);
  const liq = req.reduceOnly ? null : estLiq({ market: m, account, pos, side: req.side, qty: req.size, fill: ref, lev, mode, feeRate });
  rows.push(['Est. Liquidation', liq ? '<span class="wa">' + esc(ctx.fmt.price(liq, m)) + '</span>' : DASH]);
  rows.push(['Fee (' + (maker ? 'Maker' : 'Taker') + ')', esc(ctx.fmt.usd(req.size * ref * feeRate))]);
  const name = sideName(req, pos);
  const tags = [mode === 'isolated' ? 'Isolated' : 'Cross', ctx.fmt.TYPE_LABEL[req.type] + (req.reduceOnly ? ' \u00b7 Reduce Only' : ''), 'From Chart'];
  if (reason) tags.push(reason);
  return openOrderConfirm(ctx, {
    title: 'Confirm ' + name, market: m.id, pill: (long ? 'Long ' : 'Short ') + (req.reduceOnly ? '' : lev + '\u00d7'), tags, rows,
    yes: 'Confirm ' + name, side: req.side, onYes
  });
}

/* Sends one order. Opening orders: one in flight per market and side, and a 500 ms repeat block. */
export async function sendChartOrder(ctx, req, m) {
  const key = req.accountId + '|' + req.market + '|' + req.side;
  const opening = !req.reduceOnly;
  if (opening) {
    if (inflight.has(key)) return { ok: false, skipped: true };
    if (Date.now() - (lastSent.get(key) || 0) < REPEAT_MS) return { ok: false, skipped: true };
    inflight.add(key);
    lastSent.set(key, Date.now());
  }
  let r;
  try { r = await ctx.engine.placeOrder(req); } catch (e) { r = { ok: false, message: 'No connection. Check your open orders before trying again.' }; }
  if (opening) { inflight.delete(key); lastSent.set(key, Date.now()); }
  const what = (req.side === 'buy' ? 'Buy ' : 'Sell ') + ctx.fmt.size(req.size, m) + ' ' + m.base;
  if (!r || !r.ok) {
    ctx.toast({ title: 'Order Rejected', body: (r && r.message) || 'The order was not accepted.', tone: 'no' });
    return r || { ok: false };
  }
  const o = r.order;
  if (o.status === 'cancelled') ctx.toast({ title: 'Order Cancelled', body: what + ': ' + (o.reason || 'nothing filled.'), tone: 'wa' });
  else if (o.status === 'partially-filled' && o.reason) ctx.toast({ title: 'Partly Filled', body: 'Filled ' + ctx.fmt.size(o.filled, m) + ' / ' + ctx.fmt.size(o.size, m) + '. ' + o.reason, tone: 'wa' });
  else if (!r.fills || !r.fills.length) ctx.toast({ title: 'Order Placed', body: what + (o.price ? ' @ ' + ctx.fmt.price(o.price, m) : '') + (o.triggerPrice ? ' \u00b7 Trigger ' + ctx.fmt.price(o.triggerPrice, m) : '') + ' \u00b7 ' + ctx.fmt.TYPE_LABEL[o.type], tone: req.side === 'buy' ? 'ok' : 'sell' });
  return r;
}

/* The whole flow: decide, confirm if needed, send. info: { m, account, pos, ref }. */
export async function chartOrder(ctx, req, info) {
  const chk = oneClickCheck(ctx, req, info);
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  if (chk.skip) return sendChartOrder(ctx, { ...req, clientId: 'chart-oc-' + id }, info.m);
  return confirmChartOrder(ctx, req, { ...info, reason: chk.reason, onYes: () => sendChartOrder(ctx, { ...req, clientId: 'chart-' + id }, info.m) });
}
