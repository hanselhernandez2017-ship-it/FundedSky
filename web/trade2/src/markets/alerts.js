/* Price alerts: the watcher and the helpers that change the store key 'alerts' (saved):
     [{ id, market, kind: 'above'|'below'|'pnl-above'|'pnl-below', value, accountId? (PnL alerts), createdAt, firedAt? }]
   Price alerts compare the MARK price; PnL alerts compare the unrealized PnL of the open position in that market.
   Each alert fires once: firedAt is set and notify('alert', …) is called. Other areas (the chart) may write the same
   array; the watcher follows the store, so their alerts are watched too. It never places, changes or closes an order. */

import { notify } from '../core/notify.js';
import { price, usd, orderUsd, pairName } from '../core/format.js';

export const isPnl = (kind) => String(kind).indexOf('pnl-') === 0;
export const isAbove = (kind) => /above$/.test(kind);
export const isHit = (kind, value, now) => Number.isFinite(now) && Number.isFinite(value) && (isAbove(kind) ? now >= value : now <= value);

export const allAlerts = (ctx) => (Array.isArray(ctx.store.get().alerts) ? ctx.store.get().alerts.filter((a) => a && a.id && a.market) : []);

export const alertValue = (a, m) => (isPnl(a.kind) ? orderUsd(Number(a.value), { sign: true }) : price(Number(a.value), m));

export const alertWhat = (a, m) => (isPnl(a.kind) ? 'PnL ' : '') + (isAbove(a.kind) ? 'Above ' : 'Below ') + alertValue(a, m);

export function addAlert(ctx, { market, kind, value, accountId }) {
  const a = { id: 'al' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), market, kind, value, createdAt: ctx.now() };
  if (isPnl(kind)) a.accountId = accountId;
  ctx.store.set({ alerts: allAlerts(ctx).concat(a) });
  return a;
}

export function removeAlert(ctx, id) {
  ctx.store.set({ alerts: allAlerts(ctx).filter((a) => a.id !== id) });
}

export function clearFired(ctx) {
  ctx.store.set({ alerts: allAlerts(ctx).filter((a) => !a.firedAt) });
}

let started = false;
let held = () => null;

/* true / false once the watcher knows whether the account of this PnL alert has a position in its market; null before that */
export const hasPosition = (a) => held(a);

export function startAlerts(ctx) {
  if (started) return;
  started = true;
  let ticks = new Map();
  /* accountId -> { off, positions: Map(market -> position) }, only for accounts that have an active PnL alert */
  const accounts = new Map();
  const owner = (a) => a.accountId || ctx.store.get().accountId;

  function check() {
    const hits = [];
    for (const a of allAlerts(ctx)) {
      if (a.firedAt) continue;
      let now;
      if (isPnl(a.kind)) {
        const acc = accounts.get(owner(a));
        const p = acc && acc.positions.get(a.market);
        now = p ? p.unrealizedPnl : NaN;
      } else {
        const t = ticks.get(a.market);
        now = t ? t.mark : NaN;
      }
      if (isHit(a.kind, Number(a.value), now)) hits.push({ a, now });
    }
    if (!hits.length) return;
    const ids = new Set(hits.map((x) => x.a.id));
    const at = ctx.now();
    ctx.store.set({ alerts: allAlerts(ctx).map((a) => (ids.has(a.id) ? { ...a, firedAt: at } : a)) });
    for (const { a, now } of hits) {
      const m = ctx.market(a.market);
      notify('alert', { title: pairName(a.market) + ' ' + alertWhat(a, m), body: isPnl(a.kind) ? 'Unrealized PnL ' + usd(now, { sign: true }) : 'Mark ' + price(now, m), market: a.market });
    }
  }

  function sync() {
    const need = new Set(allAlerts(ctx).filter((a) => !a.firedAt && isPnl(a.kind)).map(owner).filter(Boolean));
    for (const [id, acc] of accounts) {
      if (!need.has(id)) { acc.off(); accounts.delete(id); }
    }
    for (const id of need) {
      if (accounts.has(id)) continue;
      const acc = { off: () => {}, positions: new Map(), loaded: false };
      accounts.set(id, acc);
      acc.off = ctx.engine.subscribe('account', { accountId: id }, (s) => {
        acc.loaded = true;
        acc.positions = new Map(((s && s.positions) || []).map((p) => [p.market, p]));
        check();
      });
    }
  }

  held = (a) => { const acc = accounts.get(owner(a)); return acc && acc.loaded ? acc.positions.has(a.market) : null; };

  ctx.engine.subscribe('tickers', {}, (all) => { ticks = new Map(all.map((t) => [t.market, t])); check(); });
  ctx.store.watch(['alerts', 'accountId'], () => { sync(); check(); });
  sync();
}
