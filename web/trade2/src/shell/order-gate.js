/* The one place the shell touches One-Click and the confirm, so there is one thing to wire to ticket/confirm.js (Risk review §2):
     confirmOrder(ctx, req, opts)  -> replace the body with: return ticketConfirmOrder(ctx, req, opts);
     setOneClick(ctx, want, after) -> replace with ticket/confirm.js setOneClick(ctx, want) (after() is only a repaint hint)
     oneClickOn(ctx)               -> replace with ticket/confirm.js oneClickOn(ctx)
   Same names and shapes on purpose. Until then: prefs.oneClick (for the account it was turned on for) sends at once, and
   anything else is asked here. */

import { esc } from '../core/dom.js';

export function oneClickOn(ctx) {
  const p = ctx.store.get().prefs || {};
  return !!p.oneClick && (!p.oneClickAcct || p.oneClickAcct === ctx.store.get().accountId);
}

const setPrefs = (ctx, patch) => ctx.store.set({ prefs: { ...ctx.store.get().prefs, ...patch } });

export function setOneClick(ctx, want, after) {
  if (!want) { setPrefs(ctx, { oneClick: false, oneClickAcct: null }); return; }
  const a = ctx.account();
  if (!a) return;
  ctx.confirm({
    title: 'Turn On One-Click Trading',
    body: 'Buy, Sell, close buttons and trading hotkeys will <b>send orders instantly</b> on ' + esc(a.label) + ', with no confirm step. Close All still asks. You can turn it off in Trading Settings.',
    yes: 'Turn On',
    onYes: () => { setPrefs(ctx, { oneClick: true, oneClickAcct: a.id }); if (after) after(); }
  });
}

export const hotRows = (list) => list.map(([k, v]) => '<div class="t2-hk"><span>' + k + '</span><b class="num">' + v + '</b></div>').join('');

/* -> Promise<true> when the order should be sent (never settles if the trader cancels). Sets req.clientId: 'hotkey-…', or
   'hotkey-oc-…' when it went without asking.
   opts: { source, ref, position, title, yes, rows: [[label, html value]] } */
export function confirmOrder(ctx, req, opts) {
  const skip = oneClickOn(ctx);
  if (!req.clientId) req.clientId = (opts.source || 'hotkey') + (skip ? '-oc-' : '-') + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  if (skip) return Promise.resolve(true);
  return new Promise((resolve) => ctx.confirm({ title: opts.title, body: hotRows(opts.rows), yes: opts.yes, tone: req.side, onYes: () => resolve(true) }));
}
