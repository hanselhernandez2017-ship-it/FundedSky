/* Trading hotkeys (feature 4), used by keys.js. trade(actionId, event, onExtraChart) -> true when the key was taken. The keys are the
   trader's (hotkeys.js); by default:
     Shift+B / Shift+S   market buy / sell at the ticket's size (store.ticketSize; its TP / SL only for the side they are for)
     Shift+C             close this market's position
     Shift+X             cancel this market's orders (Take Profit, Stop Loss and take profit levels stay: cancel-run.js)
     Shift+Alt+X         close all positions (always asks)
     Shift+Alt+A         Flatten All (flatten.js)
     (not set)           reverse, stop to break-even (tables/quickrun.js)
   The same account, market and feed reasons as the ticket (landState) stop an order here; the engine checks again. Whether an
   order is asked about first is ticket/confirm.js (confirmOrder), the same gate as every order. */

import { esc } from '../core/dom.js';
import { size as fmtSize, price as fmtPrice, usd, pairName } from '../core/format.js';
import { landState } from './land.js';
import { confirmOrder, oneClickOn, ticketPreset, pendingToast } from '../ticket/confirm.js';
import { reverse, breakEven } from '../tables/quickrun.js';
import { flattenAll } from './flatten.js';
import { hotCancellable, runCancel } from './cancel-run.js';

export const hotRows = (list) => list.map(([k, v]) => '<div class="t2-hk"><span>' + k + '</span><b class="num">' + v + '</b></div>').join('');

export function initTradeKeys(ctx) {
  let busy = false;

  const say = (title, body, tone = 'wa') => ctx.toast({ title, body, tone });

  function sender(send) {
    return async () => {
      if (busy) return;
      busy = true;
      try {
        const r = await send();
        if (r && !r.ok) say('Order Rejected', r.message, 'no');
        else if (r && r.pending) pendingToast(ctx);
        else if (r && r.results) r.results.filter((x) => x && !x.ok).forEach((x) => say('Order Rejected', x.message, 'no'));
      } catch (e) {
        say('No Connection', 'Check your positions and open orders before trying again.', 'no');
      }
      busy = false;
    };
  }

  function order(req, opts, send) {
    confirmOrder(ctx, req, { source: 'hotkey', ...opts }).then((ok) => { if (ok) sender(send)(); });
  }
  const sideWord = (side) => (side === 'buy' ? 'Buy' : 'Sell');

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

    if (what === 'reverse' || what === 'breakeven') {
      if (!pos) { say('No Position', 'Nothing open on ' + pairName(m.id) + '.', ''); return; }
      const env = (id) => ({ account: ctx.account(id), status: () => tick || m, conn: ctx.store.get().conn });
      (what === 'reverse' ? reverse : breakEven)(ctx, a.id, pos, env);
      return;
    }

    if (what === 'cancel') {
      const list = hotCancellable(orders, m.id);
      const n = list.length;
      if (a.status === 'breached' || a.status === 'passed') { blocked(landState(ctx, tick, pos), 'buy'); return; }
      if (!n) { say('No Open Orders', 'Nothing to cancel on ' + pairName(m.id) + '.', ''); return; }
      const go = sender(async () => {
        const r = await runCancel(ctx.engine, a.id, list);
        if (r.cancelled) say(r.cancelled === 1 ? 'Order Cancelled' : 'Orders Cancelled', (r.cancelled < n ? r.cancelled + ' of ' + n + ' on ' : '') + pairName(m.id), '');
        if (r.pending) pendingToast(ctx);
        /* sender shows one Order Rejected toast for each failure; pending is already said above */
        return { ok: true, results: r.results };
      });
      if (oneClickOn(ctx)) go();
      else ctx.confirm({ title: 'Cancel All Orders', body: 'Cancel ' + n + (n === 1 ? ' order' : ' orders') + ' on ' + esc(pairName(m.id)) + '? Take Profit, Stop Loss and take profit levels on a position stay.', yes: n === 1 ? 'Cancel Order' : 'Cancel Orders', no: n === 1 ? 'Keep Order' : 'Keep Orders', tone: 'no', onYes: go });
      return;
    }

    if (what === 'closeall') {
      if (!positions.length) { say('No Position', 'You have no open positions.', ''); return; }
      /* a position is passed in so that close only does not count as a block: closing is what it allows */
      if (blocked(landState(ctx, null, positions[0]), 'none')) return;
      /* always asks, one-click or not */
      ctx.confirm({ title: 'Close All Positions', body: 'Close ' + positions.length + (positions.length === 1 ? ' position' : ' positions') + ' at market.' + hotRows(positions.map((p) => [esc(pairName(p.market)) + (p.side === 'long' ? ' Long' : ' Short'), fmtSize(p.size, ctx.market(p.market))])), yes: 'Close All', tone: 'no', onYes: sender(() => ctx.engine.closeAll({ accountId: a.id })) });
      return;
    }

    if (what === 'close') {
      if (!pos) { say('No Position', 'Nothing open on ' + pairName(m.id) + '.', ''); return; }
      if (blocked(landState(ctx, tick, pos), 'none')) return;
      const req = { accountId: a.id, market: m.id, side: pos.side === 'long' ? 'sell' : 'buy', type: 'market', size: pos.size, reduceOnly: true };
      order(req, { ref: tick.mark, position: pos, title: 'Close Position', rows: [['Market', esc(pairName(m.id))], [pos.side === 'long' ? 'Close Long' : 'Close Short', units(pos.size)], ['Price', 'Market \u2248 ' + fmtPrice(tick.mark, m)]], yes: 'Close Position' },
        () => ctx.engine.closePosition({ accountId: a.id, market: m.id }));
      return;
    }

    const state = landState(ctx, tick, pos);
    if (blocked(state, what)) return;
    const t = ticketPreset(ctx, m.id, what);
    if (!t) { say('Enter A Size', 'Type a size in the ticket, then press the keys again.'); return; }
    const req = { accountId: a.id, market: m.id, side: what, type: 'market', size: t.size };
    /* the ticket's TP / SL are prices for the side it is set to; still checked against the price now */
    const long = what === 'buy';
    const okTp = t.tp != null && (long ? t.tp > tick.mark : t.tp < tick.mark);
    const okSl = t.sl != null && (long ? t.sl < tick.mark : t.sl > tick.mark);
    /* the ticket's take profit levels: all still on the profit side of the price now */
    const okLv = !!t.levels && t.levels.tps.every((x) => (long ? x.price > tick.mark : x.price < tick.mark));
    let note = '';
    if (t.dropped) note = 'The ticket\u2019s TP / SL are set for ' + sideWord(long ? 'sell' : 'buy') + ' orders, so this order has none.';
    else if ((t.tp != null && !okTp) || (t.sl != null && !okSl) || (t.levels && !okLv)) note = 'The ticket\u2019s TP / SL don\u2019t fit the price now, so this order has none.';
    else {
      if (okTp) req.tp = t.tp;
      if (okLv) Object.assign(req, t.levels);
      if (okSl) { if (t.trail) { req.trail = t.trail; req.trailStart = t.sl; } else req.sl = t.sl; }
      if (t.reduceOnly) req.reduceOnly = true;
    }
    /* close only: the order may only take the position down */
    if (state && state.block && pos) { req.reduceOnly = true; req.size = Math.min(req.size, pos.size); delete req.tp; delete req.sl; delete req.trail; delete req.trailStart; delete req.tps; delete req.beAfterTp1; delete req.trailAfterTp1; note = ''; }
    const name = req.reduceOnly ? (what === 'buy' ? 'Buy / Close Short' : 'Sell / Close Long') : what === 'buy' ? 'Buy / Long' : 'Sell / Short';
    const list = [['Market', esc(pairName(m.id))], ['Size', units(req.size) + ' \u00b7 ' + usd(req.size * tick.mark)], ['Price', 'Market \u2248 ' + fmtPrice(tick.mark, m)]];
    if (!req.reduceOnly) list.push(['Take Profit / Stop Loss', req.tp != null || req.sl != null || req.trail || req.tps ? '<span class="up">' + (req.tp != null ? fmtPrice(req.tp, m) : req.tps ? req.tps.map((x, i) => 'TP' + (i + 1) + ' ' + fmtPrice(x.price, m)).join(', ') : '\u2014') + '</span> / <span class="dn">' + (req.trail ? 'Trailing' : req.sl != null ? fmtPrice(req.sl, m) : '\u2014') + '</span>' : 'None']);
    order(req, { ref: tick.mark, position: pos, title: 'Confirm ' + name, tags: ['Market' + (req.reduceOnly ? ' \u00b7 Reduce Only' : ''), 'Hotkey'], rows: list, yes: 'Confirm ' + name, forceConfirm: !!note, note }, () => ctx.engine.placeOrder(req));
  }

  return function trade(what, e, onExtraChart) {
    const s = ctx.store.get();
    if (!s.prefs.tradeKeys || s.layout === 'phone' || s.screen !== 'trade') return false;
    /* these keys act on the main chart's market: never send from another chart */
    if (onExtraChart) {
      if (!e.repeat) say('Trade Keys Work On The Main Chart', 'Click the main chart, then press the keys again.');
      return true;
    }
    if (!e.repeat) (what === 'flatten' ? flattenAll(ctx) : act(what)).catch((err) => console.error(err));
    return true;
  };
}
