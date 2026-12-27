/* The "Trading" section of the settings (features 1, 4, 11, 12), shown in the Account sheet and screen on phone and in the
   Trading Settings sheet from the top ⋯ menu. */

import { on } from '../core/dom.js';
import { oneClickOn, setOneClick } from './order-gate.js';
import { playSound } from './sound.js';
import { closeSheets } from './sheet.js';

const KINDS = [['fill', 'Order Fills', 'Fills and rejected orders'], ['tpsl', 'Take Profit And Stop Loss', 'When one closes a position'], ['rule', 'Rule Warnings', 'Loss limits and liquidation'], ['alert', 'Price Alerts', 'When a price or PnL alert hits']];
const SAMPLE = { on: 'fill', fill: 'fill', tpsl: 'tp', rule: 'warning', alert: 'alert' };

const soundOf = (p) => (p && p.sound) || {};
const canNotify = () => !!window.Notification && Notification.permission === 'granted';

/* what each switch shows now */
function checked(ctx, p, k) {
  if (k === 'oneClick') return oneClickOn(ctx);
  if (k === 'tradeKeys') return !!p.tradeKeys;
  if (k === 'systemNotify') return !!p.systemNotify && canNotify();
  return soundOf(p)[k.slice(6)] !== false;
}

function sw(ctx, p, k, label, hint, cls = '') {
  return '<button type="button" class="t2-sw' + cls + '" role="switch" aria-checked="' + checked(ctx, p, k) + '" data-trade="' + k + '"' + (cls && soundOf(p).on === false ? ' disabled' : '') + '><span><b>' + label + '</b><span class="mu">' + hint + '</span></span><i aria-hidden="true"></i></button>';
}

export function tradingHtml(ctx, layout) {
  const p = ctx.store.get().prefs || {};
  return '<section class="t2-card t2-set" aria-label="Trading"><h2>Trading</h2>'
    + sw(ctx, p, 'oneClick', 'One-Click Trading', 'Orders send instantly, with no confirm')
    + (layout === 'phone' ? '' : sw(ctx, p, 'tradeKeys', 'Trading Hotkeys', 'Shift with B, S, C or X. Press ? for the list'))
    + sw(ctx, p, 'sound.on', 'Sounds', 'Short tones for fills and warnings')
    + KINDS.map(([k, l, d]) => sw(ctx, p, 'sound.' + k, l, d, ' t2-sub')).join('')
    + sw(ctx, p, 'systemNotify', 'System Notifications', 'Shown when this tab is in the background')
    + '<button type="button" class="t2-sw" data-guide><span><b>Restart Guide</b><span class="mu">Six short steps around the screen</span></span></button></section>';
}

export function initTrading(root, ctx) {
  const prefs = () => ctx.store.get().prefs || {};
  const set = (patch) => ctx.store.set({ prefs: { ...prefs(), ...patch } });
  function paint() {
    const p = prefs();
    root.querySelectorAll('[data-trade]').forEach((b) => {
      b.setAttribute('aria-checked', String(checked(ctx, p, b.dataset.trade)));
      if (b.classList.contains('t2-sub')) b.disabled = soundOf(p).on === false;
    });
  }

  function askSystem() {
    if (!window.Notification) { ctx.toast({ title: 'Notifications Not Available', body: 'This browser cannot show them.', tone: 'wa' }); return; }
    let done = false;
    const answer = (r) => {
      if (done) return;
      done = true;
      if (r === 'granted') { set({ systemNotify: true }); paint(); }
      else ctx.toast({ title: 'Notifications Blocked', body: 'Allow them for this site in your browser settings.', tone: 'wa' });
    };
    try {
      const r = Notification.requestPermission(answer);
      if (r && r.then) r.then(answer);
    } catch (e) { answer('denied'); }
  }

  const offs = [
    on(root, 'click', '[data-trade]', (e, b) => {
      const k = b.dataset.trade;
      const v = !checked(ctx, prefs(), k);
      if (k === 'oneClick') setOneClick(ctx, v, paint);
      else if (k === 'tradeKeys') set({ tradeKeys: v });
      else if (k === 'systemNotify') { if (v) askSystem(); else set({ systemNotify: false }); }
      else {
        const s = k.slice(6);
        set({ sound: { ...soundOf(prefs()), [s]: v } });
        if (v) playSound(SAMPLE[s]);
      }
      paint();
    }),
    on(root, 'click', '[data-guide]', () => {
      closeSheets();
      setTimeout(() => { if (ctx.startTour) ctx.startTour(); }, 320);
    }),
    ctx.store.watch(['prefs', 'accountId'], paint)
  ];
  return () => offs.forEach((f) => f());
}

export function openTradingSettings(ctx) {
  ctx.sheet({
    title: 'Trading Settings',
    mount: (el) => {
      const s = ctx.store.get();
      el.innerHTML = '<div class="t2-setsheet">' + tradingHtml(ctx, s.layout) + '</div>';
      return initTrading(el, ctx);
    }
  });
}
