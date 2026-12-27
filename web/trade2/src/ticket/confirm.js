/* Order confirm and One-Click, shared by the ticket, the chart, the tables and hotkeys.
   Exports:
     confirmOrder(ctx, req, opts) -> Promise<boolean>   true = send it. Skips the dialog only when oneClickAllowed says so.
     oneClickAllowed(ctx, req, opts) -> { skip, reason }  the One-Click safeguards (Risk review §2). A skip for an opening order
                                                         starts the 500 ms repeat block, so call it once, right before sending.
     setOneClick(ctx, on) -> close()                     turns One-Click on (after a one-time confirm) or off.
     oneClickOn(ctx) -> bool                             One-Click is on for the account on screen.
     makeClientId(source) -> 'ticket-…' | 'oneclick-…' | 'chart-…' | 'hotkey-…' | 'table-…'
     openOrderConfirm(ctx, {...})                        the confirm dialog itself (the ticket builds its own rows).
   One-Click skips the review only when: prefs.oneClick is on for this account (prefs.oneClickAcct), the order is not over
   prefs.oneClickMax x the starting balance in value (default 1x), at least 25% of each loss limit is left, it is not within
   500 ms of the last One-Click opening order on the same market and side, and nothing warns (opts.warn). Orders that only
   reduce or close a position skip with no cap and no repeat block. Enter never sends: callers pass forceConfirm for keys. */

import { esc, on } from '../core/dom.js';
import { usd, price as fmtPrice, size as fmtSize, TYPE_LABEL } from '../core/format.js';
import { roomShare } from '../core/risk.js';
import { ICON } from '../core/icons.js';

const REPEAT_MS = 500;
const LOW_ROOM = 0.25;
const recent = new Map();

const prefsOf = (ctx) => ctx.store.get().prefs || {};
const capShare = (p) => (p.oneClickMax > 0 && p.oneClickMax <= 1 ? p.oneClickMax : 1);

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

/* opts: { ref (price for a market order), position (the account's position in req.market, if any), warn (a rule warning),
   peek (true: only look, don't start the repeat block; for showing a marker) } */
export function oneClickAllowed(ctx, req, { ref = null, position = null, warn = '', peek = false } = {}) {
  const p = prefsOf(ctx);
  if (p.oneClick !== true) return { skip: false, reason: '' };
  const a = ctx.account(req.accountId);
  if (!a) return { skip: false, reason: '' };
  if (p.oneClickAcct !== req.accountId) return { skip: false, reason: 'One-Click is on for another account, so this order asks first.' };
  const pos = position && position.market === req.market ? position : null;
  const closing = !!req.reduceOnly || (!!pos && (pos.side === 'long') !== (req.side === 'buy') && req.size <= pos.size * (1 + 1e-9));
  if (closing) return { skip: true, reason: '' };
  if (warn) return { skip: false, reason: warn };
  const px = req.price || req.triggerPrice || ref;
  if (!(px > 0)) return { skip: false, reason: 'The price isn\u2019t known yet, so this order asks first.' };
  const cap = oneClickCap(ctx, a);
  if (req.size * px > cap + 1e-6) return { skip: false, reason: 'Orders worth more than ' + usd(cap, { d: 0 }) + ' ask first, even with One-Click on.' };
  const share = roomShare(a);
  if (share != null && share < LOW_ROOM) return { skip: false, reason: 'Less than 25% of a loss limit is left today, so orders ask first.' };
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
  const body = '<p class="tk-ocp">Buy and Sell send your order the moment you press them, with no review step.</p><ul class="tk-ocl">'
    + '<li>Only for <b>' + esc(a.label) + '</b>. It turns off when you switch accounts.</li>'
    + '<li>Orders still ask first when they are worth more than ' + usd(cap, { d: 0 }) + ', when less than 25% of a loss limit is left, or when the stop loss could go past your loss limits.</li>'
    + '<li>Enter and plain keys never send an order.</li></ul>';
  return ctx.confirm({ title: 'Turn On One-Click Trading', body, yes: 'Turn On One-Click', onYes: () => set({ oneClick: true, oneClickAcct: a.id }) });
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
   opts: { source ('ticket'|'chart'|'hotkey'|'table'), ref, position, warn, forceConfirm, title, pill, tags, rows, yes,
           onOpen(close), onClose }
   Sets req.clientId when it is missing: '<source>-…', or for a One-Click skip 'oneclick-…' (ticket) / '<source>-oc-…'. */
export function confirmOrder(ctx, req, opts = {}) {
  const source = opts.source || 'ticket';
  const oc = opts.forceConfirm ? { skip: false, reason: '' } : oneClickAllowed(ctx, req, opts);
  if (!req.clientId) req.clientId = makeClientId(oc.skip ? (source === 'ticket' ? 'oneclick' : source + '-oc') : source);
  if (oc.skip) return Promise.resolve(true);
  const m = ctx.market(req.market);
  const long = req.side === 'buy';
  const sideName = req.reduceOnly ? (long ? 'Buy / Close Short' : 'Sell / Close Long') : long ? 'Buy / Long' : 'Sell / Short';
  return new Promise((resolve) => {
    let said = false;
    const close = openOrderConfirm(ctx, {
      title: opts.title || 'Confirm ' + sideName,
      market: m ? m.id : req.market,
      pill: opts.pill || (long ? 'Buy' : 'Sell'),
      tags: opts.tags || [TYPE_LABEL[req.type] + (req.reduceOnly ? ' · Reduce Only' : '')],
      rows: opts.rows || defaultRows(ctx, req, opts.ref),
      yes: opts.yes || 'Confirm ' + sideName,
      side: req.side,
      warn: opts.warn || '',
      note: prefsOf(ctx).oneClick === true ? oc.reason : '',
      onYes: () => { said = true; resolve(true); },
      /* the sheet calls onClose before onYes; wait a tick so a Confirm is not read as a Cancel */
      onClose: () => { setTimeout(() => { if (!said) resolve(false); }, 0); if (opts.onClose) opts.onClose(); }
    });
    if (opts.onOpen) opts.onOpen(close);
  });
}
