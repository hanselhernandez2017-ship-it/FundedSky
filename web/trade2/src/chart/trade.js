/* Orders sent from the chart (on-chart Buy / Sell, right-click / long-press menu): the confirm rows and sending. Whether an
   order asks first is ticket/confirm.js (confirmOrder: One-Click and its safeguards, the one gate for every order), so the
   chart follows the same One-Click Max Order, loss-room and repeat rules as the ticket. clientId: 'chart-…' (confirmed) or
   'chart-oc-…' (sent by One-Click). One order in flight per market and side.
   Every money and rule check stays in the engine; refusals come back as { ok: false, message } and are shown as-is. */

import { esc } from '../core/dom.js';
import { landState } from '../shell/land.js';
import { confirmOrder, pendingToast } from '../ticket/confirm.js';
import { estLiq } from '../ticket/math.js';
import { shownLiq } from '../core/risk.js';

const inflight = new Set();
const DASH = '\u2014';

/* Can the account trade this market right now, and which side is blocked? Same reasons and order as the ticket
   (shell/land.js landState mirrors ticket reason()). -> { block: null|'all'|'buy'|'sell', text, why, act, closeOnly } */
export function tradeState(ctx, tick, pos, haveQuote) {
  const s = landState(ctx, tick, pos);
  if (s && s.block) return { block: s.block, text: s.text, why: s.why, act: s.act || '', closeOnly: s.block !== 'all' };
  if (!tick || !haveQuote) return { block: 'all', text: 'Loading\u2026', why: 'Waiting for prices.', act: '', closeOnly: false };
  return { block: null, text: '', why: '', act: '', closeOnly: false };
}

function sideName(req, pos) {
  const long = req.side === 'buy';
  if (req.reduceOnly) return long ? 'Buy / Close Short' : 'Sell / Close Long';
  if (pos && (pos.side === 'long') !== long) return long ? 'Buy / Close Short' : 'Sell / Close Long';
  return long ? 'Buy / Long' : 'Sell / Short';
}

/* The ticket's confirm rows and labels, filled with the chart order's figures. -> { title, pill, tags, rows, yes } */
async function chartConfirm(ctx, req, { m, account, pos, ref }) {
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
  if (!req.reduceOnly) rows.push(['Take Profit / Stop Loss', req.tp != null || req.sl != null || req.trail || req.tps ? '<span class="up">' + (req.tp != null ? esc(ctx.fmt.price(req.tp, m)) : req.tps ? esc(req.tps.map((x, i) => 'TP' + (i + 1) + ' ' + ctx.fmt.price(x.price, m)).join(', ')) : DASH) + '</span> / <span class="dn">' + (req.trail ? 'Trailing' : req.sl != null ? esc(ctx.fmt.price(req.sl, m)) : DASH) + '</span>' : 'None']);
  const liq = req.reduceOnly ? null : shownLiq(estLiq({ market: m, account, pos, side: req.side, qty: req.size, fill: ref, lev, mode, feeRate }), ref);
  rows.push(['Est. Liquidation', liq ? '<span class="wa">' + esc(ctx.fmt.price(liq, m)) + '</span>' : DASH]);
  rows.push(['Fee (' + (maker ? 'Maker' : 'Taker') + ')', esc(ctx.fmt.usd(req.size * ref * feeRate))]);
  const name = sideName(req, pos);
  const tags = [mode === 'isolated' ? 'Isolated' : 'Cross', ctx.fmt.TYPE_LABEL[req.type] + (req.reduceOnly ? ' \u00b7 Reduce Only' : ''), 'From Chart'];
  return { title: 'Confirm ' + name, pill: (long ? 'Long ' : 'Short ') + (req.reduceOnly ? '' : lev + '\u00d7'), tags, rows, yes: 'Confirm ' + name };
}

/* Sends one order. Opening orders: one in flight per market and side (the 500 ms repeat rule is confirm.js's). */
export async function sendChartOrder(ctx, req, m) {
  const key = req.accountId + '|' + req.market + '|' + req.side;
  const opening = !req.reduceOnly;
  if (opening) {
    if (inflight.has(key)) return { ok: false, skipped: true };
    inflight.add(key);
  }
  let r;
  try { r = await ctx.engine.placeOrder(req); } catch (e) { r = { ok: false, message: 'No connection. Check your positions and open orders before trying again.' }; }
  if (opening) inflight.delete(key);
  const what = (req.side === 'buy' ? 'Buy ' : 'Sell ') + ctx.fmt.size(req.size, m) + ' ' + m.base;
  if (!r || !r.ok) {
    ctx.toast({ title: 'Order Rejected', body: (r && r.message) || 'The order was not accepted.', tone: 'no' });
    return r || { ok: false };
  }
  const o = r.order;
  if (r.pending) pendingToast(ctx, what);
  /* filled in part, the rest cancelled: the shell's one Partly Filled message says it (notify-ui.js, 'partial' event) */
  else if (o.status === 'cancelled' && o.filled > 0) { /* told by the shell */ }
  else if (o.status === 'cancelled') ctx.toast({ title: 'Order Cancelled', body: what + ': ' + (o.reason || 'nothing filled.'), tone: 'wa' });
  else if (o.status === 'partially-filled' && o.reason) ctx.toast({ title: 'Partly Filled', body: 'Filled ' + ctx.fmt.size(o.filled, m) + ' / ' + ctx.fmt.size(o.size, m) + '. ' + o.reason, tone: 'wa' });
  else if (!r.fills || !r.fills.length) ctx.toast({ title: 'Order Placed', body: what + (o.price ? ' @ ' + ctx.fmt.price(o.price, m) : '') + (o.triggerPrice ? ' \u00b7 Trigger ' + ctx.fmt.price(o.triggerPrice, m) : '') + ' \u00b7 ' + ctx.fmt.TYPE_LABEL[o.type], tone: req.side === 'buy' ? 'ok' : 'sell' });
  return r;
}

/* The whole flow: the gate (confirm.js) decides and confirms, then send. info: { m, account, pos, ref, mark, note, forceConfirm }. */
export async function chartOrder(ctx, req, info) {
  const c = await chartConfirm(ctx, req, info);
  const ok = await confirmOrder(ctx, req, { source: 'chart', ref: info.ref, mark: info.mark, position: info.pos, forceConfirm: !!info.forceConfirm, note: info.note || '', ...c });
  return ok ? sendChartOrder(ctx, req, info.m) : { ok: false, skipped: true };
}
