/* Trading hotkeys (feature 4), used by keys.js. trade(event) -> true when the key was a trading key.
     Shift+B / Shift+S   market buy / sell at the ticket's size (store.ticketSize)
     Shift+C             close this market's position
     Shift+X             cancel all orders on this market
     Shift+Alt+X         close all positions (always asks)
   The same account, market and feed reasons as the ticket (landState) stop an order here; the engine checks again. Whether an
   order is asked about first is order-gate.js (confirmOrder). */

import { esc } from '../core/dom.js';
import { size as fmtSize, price as fmtPrice, usd } from '../core/format.js';
import { landState } from './land.js';
import { confirmOrder, oneClickOn, hotRows } from './order-gate.js';

/* the same opening order is not sent twice within this */
const REPEAT_MS = 500;

export function initTradeKeys(ctx) {
  let busy = false;
  const sentAt = new Map();

  const say = (title, body, tone = 'wa') => ctx.toast({ title, body, tone });

  function sender(send) {
    return async () => {
      if (busy) return;
      busy = true;
      try {
        const r = await send();
        if (r && !r.ok) say('Order Rejected', r.message, 'no');
        else if (r && r.results) r.results.filter((x) => x && !x.ok).forEach((x) => say('Order Rejected', x.message, 'no'));
      } catch (e) {
        say('No Connection', 'Check your open orders before trying again.', 'no');
      }
      busy = false;
    };
  }

  function order(req, opts, send) {
    confirmOrder(ctx, req, { source: 'hotkey', ...opts }).then((ok) => { if (ok) sender(send)(); });
  }

  async function act(what) {
    const s = ctx.store.get();
    if (!s.session.signedIn) { say('Sign In To Trade', 'Sign in to use trading keys.'); return; }
    const a = ctx.account();
    const m = ctx.market();
    if (!a || !m) return;
    const [tick, positions, orders] = await Promise.all([ctx.engine.getTicker(m.id), ctx.engine.getPositions(a.id), ctx.engine.getOpenOrders(a.id)]);
    /* the screen moved on while we looked */
    if (ctx.store.get().market !== m.id || ctx.store.get().accountId !== a.id) return;
    const pos = positions.find((p) => p.market === m.id) || null;
    const blocked = (st, side) => {
      if (!st || !st.block || (st.block !== 'all' && st.block !== side)) return false;
      say(st.text, st.why);
      return true;
    };
    const units = (v) => fmtSize(v, m) + ' ' + esc(m.base);

    if (what === 'cancel') {
      const n = orders.filter((o) => o.market === m.id && !o.wholePosition).length;
      if (a.status === 'breached' || a.status === 'passed') { blocked(landState(ctx, tick, pos), 'buy'); return; }
      if (!n) { say('No Open Orders', 'Nothing to cancel on ' + m.id + '.', ''); return; }
      const go = sender(async () => {
        const r = await ctx.engine.cancelAll({ accountId: a.id, market: m.id });
        if (r.ok) say(n === 1 ? 'Order Cancelled' : 'Orders Cancelled', m.id, '');
        return r;
      });
      if (oneClickOn(ctx)) go();
      else ctx.confirm({ title: 'Cancel All Orders', body: 'Cancel ' + n + (n === 1 ? ' order' : ' orders') + ' on ' + esc(m.id) + '? Take profit and stop loss on a position stay.', yes: n === 1 ? 'Cancel Order' : 'Cancel Orders', no: 'Keep', tone: 'no', onYes: go });
      return;
    }

    if (what === 'closeall') {
      if (!positions.length) { say('No Position', 'You have no open positions.', ''); return; }
      /* a position is passed in so that close only does not count as a block: closing is what it allows */
      if (blocked(landState(ctx, null, positions[0]), 'none')) return;
      /* always asks, one-click or not */
      ctx.confirm({ title: 'Close All Positions', body: 'Close ' + positions.length + (positions.length === 1 ? ' position' : ' positions') + ' at market.' + hotRows(positions.map((p) => [esc(p.market) + (p.side === 'long' ? ' Long' : ' Short'), fmtSize(p.size, ctx.market(p.market))])), yes: 'Close All', tone: 'no', onYes: sender(() => ctx.engine.closeAll({ accountId: a.id })) });
      return;
    }

    if (what === 'close') {
      if (!pos) { say('No Position', 'Nothing open on ' + m.id + '.', ''); return; }
      if (blocked(landState(ctx, tick, pos), 'none')) return;
      const req = { accountId: a.id, market: m.id, side: pos.side === 'long' ? 'sell' : 'buy', type: 'market', size: pos.size, reduceOnly: true };
      order(req, { ref: tick.mark, position: pos, title: 'Close Position', rows: [['Market', esc(m.id)], [pos.side === 'long' ? 'Close Long' : 'Close Short', units(pos.size)], ['Price', 'Market \u2248 ' + fmtPrice(tick.mark, m)]], yes: 'Close Position' },
        () => ctx.engine.closePosition({ accountId: a.id, market: m.id }));
      return;
    }

    const state = landState(ctx, tick, pos);
    if (blocked(state, what)) return;
    const t = s.ticketSize;
    if (!t || t.market !== m.id || t.accountId !== a.id || !(t.size > 0)) { say('Enter A Size', 'Type a size in the ticket, then press the keys again.'); return; }
    const req = { accountId: a.id, market: m.id, side: what, type: 'market', size: t.size };
    if (t.tp != null) req.tp = t.tp;
    if (t.sl != null) req.sl = t.sl;
    /* close only: the order may only take the position down */
    if (state && state.block && pos) { req.reduceOnly = true; req.size = Math.min(req.size, pos.size); delete req.tp; delete req.sl; }
    const name = req.reduceOnly ? (what === 'buy' ? 'Buy / Close Short' : 'Sell / Close Long') : what === 'buy' ? 'Buy / Long' : 'Sell / Short';
    const list = [['Market', esc(m.id)], ['Size', units(req.size) + ' \u00b7 ' + usd(req.size * tick.mark)], ['Price', 'Market \u2248 ' + fmtPrice(tick.mark, m)]];
    if (req.tp != null) list.push(['Take Profit', fmtPrice(req.tp, m)]);
    if (req.sl != null) list.push(['Stop Loss', fmtPrice(req.sl, m)]);
    const slot = m.id + ':' + what;
    order(req, { ref: tick.mark, position: pos, title: 'Confirm ' + name, rows: list, yes: 'Confirm ' + name }, () => {
      if (!req.reduceOnly && Date.now() - (sentAt.get(slot) || 0) < REPEAT_MS) return null;
      sentAt.set(slot, Date.now());
      return ctx.engine.placeOrder(req);
    });
  }

  return function trade(e) {
    const s = ctx.store.get();
    if (!s.prefs.tradeKeys || s.layout === 'phone' || s.screen !== 'trade' || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
    /* with Alt held a Mac types another character, so the key itself is read */
    const k = e.altKey ? String(e.code || '').replace(/^Key/, '') : String(e.key).toUpperCase();
    const what = e.altKey ? (k === 'X' ? 'closeall' : null) : { B: 'buy', S: 'sell', C: 'close', X: 'cancel' }[k];
    if (!what) return false;
    if (!e.repeat) act(what).catch((err) => console.error(err));
    return true;
  };
}
