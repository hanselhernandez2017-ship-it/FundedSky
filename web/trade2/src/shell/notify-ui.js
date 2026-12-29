/* What the trader is told (feature 11): every notify() call (core/notify.js) and the engine's `events` channel become a toast,
   a short sound and, if asked for and the tab is hidden, a system notification. prefs.sound switches sounds per kind. */

import { pairName, partlyText, scrub } from '../core/format.js';
import { notify, onNotify } from '../core/notify.js';
import { toast, clearErrors } from './toast.js';
import { initSound, playSound } from './sound.js';

const TONE = { up: 'ok', ok: 'ok', dn: 'sell', sell: 'sell', wa: 'wa', sk: 'sk', no: 'no' };
const DEFAULT_TONE = { rule: 'wa', alert: 'sk', liq: 'no' };
/* which switch of prefs.sound covers a kind; a kind without one makes no sound */
const SWITCH = { fill: 'fill', tpsl: 'tpsl', rule: 'rule', liq: 'rule', alert: 'alert' };

export function initNotify(ctx) {
  const stopSound = initSound();
  /* one tone per burst: partial fills of an order and a close of many positions must not rattle */
  const heard = new Map();
  function sound(d) {
    const p = (ctx.store.get().prefs || {}).sound || {};
    const sw = SWITCH[d.kind];
    if (d.silent || !sw || p.on === false || p[sw] === false) return;
    const name = d.sound || (d.kind === 'tpsl' ? (d.tone === 'dn' ? 'sl' : 'tp') : d.kind === 'liq' || d.kind === 'rule' ? 'warning' : d.kind);
    /* a notice that replaces one with the same key (a fill adding up, a rule level after the last) rings once per 5 s */
    const key = d.key || name;
    const now = Date.now();
    if (now - (heard.get(key) || 0) < (key === name ? 400 : 5000)) return;
    heard.set(key, now);
    if (heard.size > 200) heard.clear();
    playSound(name);
  }

  function system(d) {
    if (d.silent || !(ctx.store.get().prefs || {}).systemNotify || !document.hidden) return;
    if (!window.Notification || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(d.title, { body: scrub(d.body || ''), tag: d.key || d.kind + ':' + d.at });
      n.onclick = () => { window.focus(); if (d.market) ctx.router.go('trade', d.market); n.close(); };
    } catch (e) { /* some phones only allow notifications from a service worker */ }
  }

  const offShow = onNotify((d) => {
    const tone = d.kind === 'liq' ? 'no' : TONE[d.tone] || DEFAULT_TONE[d.kind] || '';
    toast({ title: d.title, body: d.body || '', tone, key: d.key || '', ms: d.kind === 'alert' || d.kind === 'rule' ? 8000 : undefined });
    sound(d);
    system(d);
  });

  /* a refusal is toasted by whoever sent the order; it gets the warning tone here */
  const plain = ctx.toast;
  ctx.toast = (o) => {
    if (o && o.title === 'Order Rejected') sound({ kind: 'fill', sound: 'warning' });
    return plain(o);
  };

  /* Engine events -> notify() (only for the account on screen; breach and pass for any account). Partial fills of one order add
     up into one message ("Buy 0.0600 BTC"). The engine's own loss warning ('warn') is not shown: accounts/rulewatch.js sends
     the 75% and 90% notices for Daily and Max Loss (keys rule-daily-<id> / rule-max-<id>), and the pause, breach and pass
     notices here use the same keys, so each replaces the warning before it. */
  const filled = new Map();
  /* orders told as Partly Filled (one message, owner Dec 28 2026): order id -> the size filled when it was told. Fills up to that
     size no longer say Order Filled; a limit whose rest was still waiting says Order Filled again when more of it fills later. */
  const partial = new Map();
  function onEvent(ev) {
    const s = ctx.store.get();
    const acc = ctx.account(ev.accountId);
    const label = acc ? acc.label : '';
    if (ev.type === 'rule' && ev.level !== 'warn' && (ev.accountId === s.accountId || ev.level === 'breach' || ev.level === 'pass')) {
      const title = ev.level === 'breach' ? 'Account Breached' : ev.level === 'pass' ? 'Profit Target Reached' : 'Rule Warning';
      const rule = (ev.data && ev.data.rule === 'Daily Loss') ? 'daily' : 'max';
      const key = ev.level === 'pass' ? 'target-' + ev.accountId : 'rule-' + rule + '-' + ev.accountId;
      notify('rule', { title, body: label + ': ' + ev.message, key, tone: ev.level === 'pass' ? 'sk' : ev.level === 'breach' ? 'no' : 'wa', sound: ev.level === 'pass' ? 'tp' : 'warning' });
    }
    if (ev.accountId !== s.accountId) return;
    if (ev.type === 'liquidation') notify('liq', { title: 'Liquidated', body: ev.message, tone: 'no', market: ev.market });
    if (ev.type === 'partial' && ev.data) {
      const o = ev.data;
      partial.set(o.id, o.status === 'cancelled' ? Infinity : o.filled);
      if (partial.size > 200) partial.delete(partial.keys().next().value);
      notify('fill', { key: 'fill:' + o.id, title: 'Partly Filled', body: partlyText(o, ctx.market(o.market)), tone: 'wa', market: o.market });
    }
    if (ev.type === 'fill' && ev.data) {
      const f = ev.data;
      const m = ctx.market(f.market);
      const tot = (filled.get(f.orderId) || 0) + f.size;
      filled.set(f.orderId, tot);
      if (partial.has(f.orderId) && tot <= partial.get(f.orderId) + (m ? m.sizeStep / 2 : 1e-9)) return;
      const body = (f.side === 'buy' ? 'Buy ' : 'Sell ') + ctx.fmt.size(tot, m) + ' ' + (m ? m.base : '') + ' @ ' + ctx.fmt.price(f.price, m) + (f.realizedPnl ? ' \u00b7 PnL ' + ctx.fmt.usd(f.realizedPnl, { sign: true }) : '');
      const more = { key: 'fill:' + f.orderId, body, market: f.market };
      if (f.kind === 'take-profit') notify('tpsl', { ...more, title: 'Take Profit Filled', tone: 'up', sound: 'tp' });
      else if (f.kind === 'stop-loss') notify('tpsl', { ...more, title: 'Stop Loss Filled', tone: 'dn', sound: 'sl' });
      else if (f.kind === 'liquidation' || f.kind === 'breach') notify('liq', { ...more, title: f.kind === 'breach' ? 'Closed By Rule' : 'Liquidated' });
      else notify('fill', { ...more, title: 'Order Filled', tone: f.side === 'buy' ? 'up' : 'dn' });
    }
    if (ev.type === 'order' && ev.data) {
      const o = ev.data;
      const why = String(o.reason || '');
      /* a newer order's own TP / SL replaced this one (one TP and one SL per position: the newest wins) */
      if (o.status === 'cancelled' && /^Replaced by the (take profit|stop loss) of a newer order$/.test(why)) {
        const tp = o.type === 'take-profit';
        const m = ctx.market(o.market);
        notify('info', { title: tp ? 'Take Profit Replaced' : 'Stop Loss Replaced', body: pairName(o.market) + ': Your earlier ' + (tp ? 'take profit' : 'stop loss') + (o.triggerPrice != null ? ' at ' + ctx.fmt.price(o.triggerPrice, m) : '') + ' was replaced by the one on your newer order.', tone: 'wa', market: o.market, key: 'tpsl-replaced:' + o.id });
      }
      /* only orders the engine dropped on its own: the trader's own cancels stay quiet */
      if (o.status === 'rejected' || (o.status === 'cancelled' && /^(Reduce Only|Nothing to fill)/.test(why))) notify('fill', { title: o.status === 'rejected' ? 'Order Rejected' : 'Order Cancelled', body: pairName(o.market) + (why ? ': ' + why : ''), tone: 'wa', sound: 'warning', market: o.market });
    }
    if (ev.type === 'funding') notify('info', { title: 'Funding ' + (ev.data.payment >= 0 ? 'Received' : 'Paid'), body: pairName(ev.data.market) + ' ' + ctx.fmt.usd(ev.data.payment, { sign: true }) });
    if (ev.type === 'notice') notify('info', { title: 'Done', body: ev.message, tone: 'up' });
  }
  const offEvents = ctx.engine.subscribe('events', {}, onEvent);
  const offAccount = ctx.store.watch('accountId', clearErrors);

  return () => { offShow(); offEvents(); offAccount(); stopSound(); ctx.toast = plain; };
}
