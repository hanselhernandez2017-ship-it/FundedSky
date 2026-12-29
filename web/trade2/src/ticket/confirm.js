/* Order confirm and One-Click: the one gate for every order (ticket, chart, positions table, hotkeys).
   Exports:
     confirmOrder(ctx, req, opts) -> Promise<boolean>   true = send it. Skips the dialog only when oneClickAllowed says so.
     oneClickAllowed(ctx, req, opts) -> { skip, reason }  the One-Click safeguards (Risk review §2). A skip for an opening order
                                                         starts the 500 ms repeat block, so call it once, right before sending.
     setOneClick(ctx, on) -> close()                     turns One-Click on (after a one-time confirm) or off. The only
                                                         "Turn On One-Click Trading" dialog.
     oneClickOn(ctx) -> bool                             One-Click is on for the account on screen.
     ticketPreset(ctx, market, side)                     the ticket's size (store.ticketSize) for the chart's Buy / Sell and
                                                         Shift+B / Shift+S; its TP / SL only for the side they were set for.
     stopWarn(ctx, req)                                  Promise<string>: why this order's stop loss could go past the loss
                                                         limits ('' when it can't, or when there is no stop).
     makeClientId(source) -> 'ticket-…' | 'oneclick-…' | 'chart-…' | 'chart-oc-…' | 'hotkey-…' | 'hotkey-oc-…' | 'table-…' |
                             'table-oc-…' | 'reverse-…'   (live keeps it as trade_orders.cid: "I never clicked that")
     openOrderConfirm(ctx, {...})                        the confirm dialog itself.
   One-Click skips the confirm only when: prefs.oneClick is on for this account (prefs.oneClickAcct), the order is not over
   prefs.oneClickMax x the starting balance in value (default 1x), at least 25% of each loss limit is left, it is not within
   500 ms of the last One-Click opening order on the same market and side, and nothing warns (opts.warn, or stopWarn when the
   caller passes no warn). Orders that only reduce or close a position skip with no cap and no repeat block; one that skips
   because it is no bigger than the opposite position is sent reduce-only. The cap values an order at the highest of its limit,
   its trigger, ref and the mark.
   forceConfirm always asks (Enter in the ticket, Reverse, a hotkey or chart order whose ticket TP / SL were for the other side).
   Close All (shell/flatten.js) never comes here: it always has its own confirm. */

import { esc, on } from '../core/dom.js';
import { orderUsd as usd, price as fmtPrice, size as fmtSize, TYPE_LABEL, pairName } from '../core/format.js';
import { roomShare, ruleSafeInfo, unitLoss, stopSlip } from '../core/risk.js';
import { ICON } from '../core/icons.js';
import { warnHedge } from '../copy/ticket.js';

const REPEAT_MS = 500;
const LOW_ROOM = 0.25;
const recent = new Map();

const prefsOf = (ctx) => ctx.store.get().prefs || {};
const capShare = (p) => (p.oneClickMax > 0 && p.oneClickMax <= 1 ? p.oneClickMax : 1);

/* An order the trading engine took but has not confirmed (server answer pending: a 202 that may still run or not). Never shown as
   placed; the account is read again a few times (engine/live/actions.js) so Positions and Open Orders catch up on their own. */
export const PENDING = { title: 'Waiting for the Trading Engine', body: 'The trading engine has not confirmed this order yet, so it may or may not go through. Check Positions and Open Orders in a moment before trying again.' };
export function pendingToast(ctx, what) { ctx.toast({ title: PENDING.title, body: (what ? what + ': ' : '') + PENDING.body, tone: 'wa' }); }

export function makeClientId(source = 'ticket') {
  return source + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

export function oneClickOn(ctx) {
  const p = prefsOf(ctx);
  return p.oneClick === true && !!p.oneClickAcct && p.oneClickAcct === ctx.store.get().accountId;
}

/* The largest One-Click opening order for an account, in USD. */
export function oneClickCap(ctx, account) {
  return account ? account.startBalance * capShare(prefsOf(ctx)) : 0;
}

/* opts: { ref (price for a market order), mark (the market's mark now: a crossing limit is valued at it), position (the account's position in req.market, if any), warn (a rule warning),
   peek (true: only look, don't start the repeat block; for showing a marker) } */
export function oneClickAllowed(ctx, req, { ref = null, mark = null, position = null, warn = '', peek = false } = {}) {
  const p = prefsOf(ctx);
  if (p.oneClick !== true) return { skip: false, reason: '' };
  const a = ctx.account(req.accountId);
  if (!a) return { skip: false, reason: '' };
  if (p.oneClickAcct !== req.accountId) return { skip: false, reason: 'One-Click is on for another account, so this order asks first.' };
  const pos = position && position.market === req.market ? position : null;
  if (req.reduceOnly) return { skip: true, reason: '' };
  /* an opposite-side order no bigger than the position only closes it, so it skips; it is sent reduce-only, so if the position
     closed in the meantime it cannot open a new one with no cap and no confirm (not on a peek: that only looks) */
  if (pos && (pos.side === 'long') !== (req.side === 'buy') && req.size <= pos.size * (1 + 1e-9)) {
    if (!peek) req.reduceOnly = true;
    return { skip: true, reason: '' };
  }
  if (warn) return { skip: false, reason: warn };
  /* the cap values the order at the highest price it names (a deep crossing limit fills near the mark, not at its own price) */
  const px = Math.max(req.price || 0, req.triggerPrice || 0, ref || 0, mark || 0);
  if (!(px > 0)) return { skip: false, reason: 'The price isn\u2019t known yet, so this order asks first.' };
  const cap = oneClickCap(ctx, a);
  if (req.size * px > cap + 1e-6) return { skip: false, reason: 'Orders worth more than ' + usd(cap, { d: 0 }) + ' ask first, even with One-Click on.' };
  const share = roomShare(a);
  if (share != null && share < LOW_ROOM) return { skip: false, reason: 'Less than 25% of your Daily Loss or Max Loss is left, so orders ask first.' };
  const key = a.id + '|' + req.market + '|' + req.side;
  const now = Date.now();
  if (now - (recent.get(key) || 0) < REPEAT_MS) return { skip: false, reason: 'A second order this fast asks first.' };
  if (!peek) recent.set(key, now);
  return { skip: true, reason: '' };
}

/* On: a one-time confirm that says what changes, then prefs.oneClick for this account only. Off: at once. */
export function setOneClick(ctx, want) {
  const set = (patch) => ctx.store.set({ prefs: { ...prefsOf(ctx), ...patch } });
  if (!want) { set({ oneClick: false, oneClickAcct: null }); return () => {}; }
  const a = ctx.account();
  if (!a) return () => {};
  const cap = oneClickCap(ctx, a);
  const body = '<p class="tk-ocp">Orders send the moment you press: Buy and Sell in the ticket and on the chart, chart price orders, Close 25%, 50% and 75%, Stop To Break-Even, and Trading Hotkeys if they are on. There is no confirm step.</p><ul class="tk-ocl">'
    + '<li>Only for <b>' + esc(a.label) + '</b>. It turns off when you switch accounts.</li>'
    + '<li>Orders still ask first when they are worth more than ' + usd(cap, { d: 0 }) + ', when less than 25% of your Daily Loss or Max Loss is left, or when the Stop Loss could go past your loss limits. Close All and the Close 100% button always ask. Reverse asks unless you turn on Skip Reverse Confirmation.</li>'
    + '<li>Enter and single keys never send an order.</li>'
    + '<li>On a new evaluation, your first order ends its 14-day refund option (Refund Policy). The trading rules still apply, including the rules on fast trading.</li></ul>';
  return ctx.confirm({ title: 'Turn On One-Click Trading', body, yes: 'Turn On One-Click', onYes: () => set({ oneClick: true, oneClickAcct: a.id }) });
}

/* The ticket's size for the chart's Buy / Sell and Shift+B / Shift+S, when it is for this account and market. The ticket's
   TP / SL are prices for the side it was set to, so the other side gets none (dropped: true says there were some).
   trail: the ticket's trailing stop ({ by, value, activation? }), sent instead of sl (sl is then only where it starts).
   levels: the ticket's take profit levels ({ tps, beAfterTp1, trailAfterTp1 }), sent instead of tp.
   -> { size, tp, sl, trail, levels, reduceOnly, dropped } | null */
export function ticketPreset(ctx, market, side) {
  const s = ctx.store.get();
  const t = s.ticketSize;
  if (!t || t.market !== market || t.accountId !== s.accountId || !(t.size > 0)) return null;
  const same = !t.side || t.side === side;
  return { size: t.size, tp: same && t.tp != null ? t.tp : null, sl: same && t.sl != null ? t.sl : null, trail: same && t.trail ? t.trail : null, levels: same && t.levels ? t.levels : null, reduceOnly: same && !!t.reduceOnly, dropped: !same && (t.tp != null || t.sl != null || !!t.levels) };
}

/* For orders from outside the ticket that carry a stop loss: could the loss at that stop go past today's loss room (after the
   other positions and orders, at WARN_SHARE)? Same figures as the ticket's Max Size Inside Limits warning. -> Promise<string>, '' when fine or not known. */
export async function stopWarn(ctx, req) {
  const a = ctx.account(req.accountId);
  const m = ctx.market(req.market);
  /* a trailing stop: where it starts (req.trailStart, not sent to the server) */
  const stop = req.sl != null ? req.sl : req.trail && req.trailStart != null ? req.trailStart : null;
  if (!a || !a.rules || !m || req.reduceOnly || stop == null) return '';
  let positions = [];
  let orders = [];
  let book = null;
  let tick = null;
  try {
    [positions, orders, book, tick] = await Promise.all([ctx.engine.getPositions(a.id), ctx.engine.getOpenOrders(a.id), ctx.engine.getBook({ market: m.id, depth: 1 }), ctx.engine.getTicker(m.id)]);
  } catch (e) { return ''; }
  const slip = stopSlip(m, book);
  const funding = tick ? tick.funding || 0 : 0;
  const entry = req.price || (req.triggerPrice ? req.triggerPrice * (1 + (req.side === 'buy' ? 1 : -1) * slip) : tick ? tick.mark : null);
  if (!(entry > 0)) return '';
  const info = ruleSafeInfo({ account: a, side: req.side, entry, stop, step: m.sizeStep, market: m, positions, orders, fee: m.takerFee, slip, funding, book });
  if (info.warnSize == null || req.size <= info.warnSize + m.sizeStep / 2) return '';
  const u = unitLoss({ side: req.side, entry, stop, fee: m.takerFee, slip, funding });
  if (u == null) return '';
  const loss = req.size * u + info.other;
  const left = usd(info.room, { d: 0 });
  return loss > info.room
    ? 'At your Stop Loss this order would lose about ' + usd(loss, { d: 0 }) + ' with fees and some slippage, ' + usd(loss - info.room, { d: 0 }) + ' more than the ' + left + ' your loss limits leave today. A gap can make it more.'
    : 'At your Stop Loss this order would lose about ' + usd(loss, { d: 0 }) + ' with fees and some slippage, of the ' + left + ' your loss limits leave today. A gap can make it more.';
}

/* rows: [label, html value]. Enter confirms, Esc cancels, focus starts on Confirm. warn: a rule warning shown on top;
   note: why One-Click did not skip this one. */
export function openOrderConfirm(ctx, { title, market, pill, tags, rows, yes, side, warn = '', note = '', onYes, onClose }) {
  return ctx.sheet({
    title,
    onClose,
    mount: (el, c, o) => {
      el.innerHTML = '<div class="tk tk-cf">'
        + (warn ? '<div class="tk-banner wa" role="alert">' + ICON.warn + '<div><b>Check Your Stop Loss</b> <span>' + esc(warn) + '</span></div></div>' : '')
        + '<div class="tk-sum"><div class="tk-sumh"><b>' + esc(market) + '</b><span class="pill ' + (side === 'buy' ? 'ok' : 'no') + '">' + esc(pill) + '</span>' + tags.map((t) => '<span class="pill">' + esc(t) + '</span>').join('') + '</div>'
        + rows.map(([l, v]) => '<div class="tk-sumr"><span>' + esc(l) + '</span><b class="num">' + v + '</b></div>').join('') + '</div>'
        + (note ? '<p class="tk-cfnote">' + esc(note) + '</p>' : '')
        + '<div class="tk-btns"><button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn ' + (side === 'buy' ? 'buy' : 'sell') + '" data-yes autofocus>' + esc(yes) + '</button></div></div>';
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        o.close();
        onYes();
      };
      const offs = [
        on(el, 'click', '[data-no]', () => o.close()),
        on(el, 'click', '[data-yes]', go),
        on(el, 'keydown', '[data-yes]', (e) => { if (e.key === 'Enter' && e.repeat) e.preventDefault(); })
      ];
      return () => offs.forEach((f) => f());
    }
  });
}

/* Simple rows for callers outside the ticket (chart, tables, hotkeys). ref: the price a market order would fill near. */
function defaultRows(ctx, req, ref) {
  const m = ctx.market(req.market);
  const px = req.price || req.triggerPrice || ref;
  const rows = [];
  if (req.triggerPrice != null) rows.push(['Trigger (Mark ' + (req.side === 'buy' ? '\u2265' : '\u2264') + ')', fmtPrice(req.triggerPrice, m)]);
  rows.push(['Price', req.price != null ? fmtPrice(req.price, m) : 'Market' + (ref ? ' \u2248 ' + fmtPrice(ref, m) : '')]);
  rows.push(['Size', fmtSize(req.size, m) + ' ' + esc(m.base) + (px ? ' · ' + usd(req.size * px) : '')]);
  if (req.tp != null || req.sl != null) rows.push(['Take Profit / Stop Loss', '<span class="up">' + (req.tp != null ? fmtPrice(req.tp, m) : '\u2014') + '</span> / <span class="dn">' + (req.sl != null ? fmtPrice(req.sl, m) : '\u2014') + '</span>']);
  if (px) rows.push(['Fee (Taker)', usd(req.size * px * m.takerFee)]);
  return rows;
}

/* The one door every order goes through before engine.placeOrder.
   opts: { source ('ticket'|'chart'|'hotkey'|'table'|'reverse'), ref, mark, position, warn (undefined: worked out here from req.sl),
           forceConfirm, note (shown in the confirm, e.g. why it always asks), title, pill, tags, rows, yes, onOpen(close), onClose }
   Sets req.clientId when it is missing: '<source>-…', or for a One-Click skip 'oneclick-…' (ticket) / '<source>-oc-…'. */
export async function confirmOrder(ctx, req, opts = {}) {
  const source = opts.source || 'ticket';
  /* a follower's opening order from the chart or a hotkey (Reverse too): the ticket's hedging warning, as a toast */
  if (source === 'chart' || source === 'hotkey' || source === 'reverse') warnHedge(ctx, req, opts.position || null);
  const warn = opts.warn !== undefined ? opts.warn || '' : opts.forceConfirm ? '' : await stopWarn(ctx, req);
  const oc = opts.forceConfirm ? { skip: false, reason: '' } : oneClickAllowed(ctx, req, { ...opts, warn });
  if (!req.clientId) req.clientId = makeClientId(oc.skip ? (source === 'ticket' ? 'oneclick' : source + '-oc') : source);
  if (oc.skip) return true;
  const m = ctx.market(req.market);
  const long = req.side === 'buy';
  const sideName = req.reduceOnly ? (long ? 'Buy / Close Short' : 'Sell / Close Long') : long ? 'Buy / Long' : 'Sell / Short';
  const ocOn = oneClickOn(ctx);
  return new Promise((resolve) => {
    let said = false;
    const close = openOrderConfirm(ctx, {
      title: opts.title || 'Confirm ' + sideName,
      market: pairName(m ? m.id : req.market),
      pill: opts.pill || (long ? 'Buy' : 'Sell'),
      tags: opts.tags || [TYPE_LABEL[req.type] + (req.reduceOnly ? ' · Reduce Only' : '')],
      rows: opts.rows || defaultRows(ctx, req, opts.ref),
      yes: opts.yes || 'Confirm ' + sideName,
      side: req.side,
      warn,
      note: opts.note || (ocOn && !warn ? oc.reason : ''),
      onYes: () => { said = true; resolve(true); },
      /* the sheet calls onClose before onYes; wait a tick so a Confirm is not read as a Cancel */
      onClose: () => { setTimeout(() => { if (!said) resolve(false); }, 0); if (opts.onClose) opts.onClose(); }
    });
    if (opts.onOpen) opts.onOpen(close);
  });
}
