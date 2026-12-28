/* Trading Settings: the one settings screen for orders, the ticket, sounds and the guide (features 1, 4, 11, 12). The same
   rows show in the Trading Settings sheet (top ⋯ menu, and the ticket's gear) and in the phone Account sheet and screen.
   One-Click goes through ticket/confirm.js setOneClick (its one-time confirm; prefs.oneClick alone does nothing without
   prefs.oneClickAcct). */

import { on } from '../core/dom.js';
import { oneClickOn, setOneClick } from '../ticket/confirm.js';
import { playSound } from './sound.js';
import { closeSheets } from './sheet.js';
import { openShortcuts } from './shortcuts.js';
import { siteBase } from './links.js';

const KINDS = [['fill', 'Order Fills', 'Fills and rejected orders'], ['tpsl', 'Take Profit / Stop Loss', 'When one of them closes a position'], ['rule', 'Rule Warnings', 'Loss limits and liquidation'], ['alert', 'Price Alerts', 'When a price or PnL alert triggers']];
const SAMPLE = { on: 'fill', fill: 'fill', tpsl: 'tp', rule: 'warning', alert: 'alert' };
const VIEW = [['orderLines', 'Show Order Lines On Chart', 'Positions, orders, TP and SL'], ['flash', 'Flash Prices', 'A short tint when the price moves']];
/* One-Click Max Order: share of the starting balance (value, not margin) */
const CAPS = [[0.1, '10%'], [0.25, '25%'], [0.5, '50%'], [1, '100%']];

const soundOf = (p) => (p && p.sound) || {};
const canNotify = () => !!window.Notification && Notification.permission === 'granted';
const capOf = (p) => (p.oneClickMax > 0 && p.oneClickMax <= 1 ? p.oneClickMax : 1);

/* what each switch shows now */
function checked(ctx, p, k) {
  if (k === 'oneClick') return oneClickOn(ctx);
  if (k === 'tradeKeys') return !!p.tradeKeys;
  if (k === 'systemNotify') return !!p.systemNotify && canNotify();
  if (k.indexOf('sound.') === 0) return soundOf(p)[k.slice(6)] !== false;
  return p[k] !== false;
}

function sw(ctx, p, k, label, hint, cls = '') {
  return '<button type="button" class="t2-sw' + cls + '" role="switch" aria-checked="' + checked(ctx, p, k) + '" data-trade="' + k + '"' + (cls && soundOf(p).on === false ? ' disabled' : '') + '><span><b>' + label + '</b><span class="mu">' + hint + '</span></span><i aria-hidden="true"></i></button>';
}

function seg(attr, label, hint, items, now) {
  return '<div class="t2-prow t2-pwrap"><span><b>' + label + '</b>' + (hint ? '<span class="mu">' + hint + '</span>' : '') + '</span><div class="t2-seg" role="group" aria-label="' + label + '">'
    + items.map(([v, l]) => '<button type="button" ' + attr + '="' + v + '" aria-pressed="' + (v === now) + '">' + l + '</button>').join('') + '</div></div>';
}

/* the legal pages live on the root site, not on app.; the preview on a private link points at fundedsky.com */
const legalUrl = (path) => (siteBase('app') || 'https://app.fundedsky.com').replace('//app.', '//') + path;
const legalLink = (path, label) => '<a class="btn" style="color:var(--tx);text-decoration:none" href="' + legalUrl(path) + '" target="_blank" rel="noopener">' + label + '</a>';
const legalRow = () => '<div class="t2-prow t2-pwrap"><span><b>Legal</b><span class="mu">Coin names, tickers and logos belong to their owners and are used only to identify markets. FundedSky is not affiliated with or endorsed by them.</span></span><span style="display:flex;flex-direction:row;gap:8px">' + legalLink('/terms', 'Terms') + legalLink('/risk-disclosure', 'Risk Disclosure') + '</span></div>';

export function tradingHtml(ctx, layout) {
  const p = ctx.store.get().prefs || {};
  return '<section class="t2-card t2-set" aria-label="Orders"><h2>Orders</h2>'
    + sw(ctx, p, 'oneClick', 'One-Click Trading', 'Orders and Flatten All send at once. Large orders, Reverse and Close All still ask.')
    + seg('data-ocmax', 'One-Click Max Order', 'Orders worth more than this share of your starting balance ask first (value includes leverage)', CAPS, capOf(p))
    + (layout === 'phone' ? '' : sw(ctx, p, 'tradeKeys', 'Trading Hotkeys', 'Order keys from your Keyboard Shortcuts') + '<button type="button" class="t2-sw" data-shortcuts><span><b>Keyboard Shortcuts</b><span class="mu">See, change or turn off each key</span></span></button>')
    + seg('data-unit', 'Default Size Unit', '', [['coin', 'Coin'], ['usd', 'USD']], p.sizeUnit === 'usd' ? 'usd' : 'coin')
    + '</section><section class="t2-card t2-set" aria-label="Chart And Prices"><h2>Chart And Prices</h2>'
    + VIEW.map(([k, l, d]) => sw(ctx, p, k, l, d)).join('')
    + '</section><section class="t2-card t2-set" aria-label="Sounds And Notifications"><h2>Sounds And Notifications</h2>'
    + sw(ctx, p, 'sound.on', 'Sounds', 'Short tones for fills and warnings')
    + KINDS.map(([k, l, d]) => sw(ctx, p, 'sound.' + k, l, d, ' t2-sub')).join('')
    + sw(ctx, p, 'systemNotify', 'Browser Notifications', 'Shown when this tab is in the background')
    + '<button type="button" class="t2-sw" data-guide><span><b>Restart Guide</b><span class="mu">A short tour of the trade screen</span></span></button></section>'
    + '<section class="t2-card t2-set" aria-label="Legal">' + legalRow() + '</section>';
}

export function initTrading(root, ctx) {
  const prefs = () => ctx.store.get().prefs || {};
  const set = (patch) => ctx.store.set({ prefs: { ...prefs(), ...patch } });
  let closeAsk = () => {};
  function paint() {
    const p = prefs();
    root.querySelectorAll('[data-trade]').forEach((b) => {
      b.setAttribute('aria-checked', String(checked(ctx, p, b.dataset.trade)));
      if (b.classList.contains('t2-sub')) b.disabled = soundOf(p).on === false;
    });
    root.querySelectorAll('[data-ocmax]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.ocmax) === capOf(p))));
    root.querySelectorAll('[data-unit]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.unit === (p.sizeUnit === 'usd' ? 'usd' : 'coin'))));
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
      /* turning on waits for the one-time confirm; the switch follows prefs when it changes */
      if (k === 'oneClick') closeAsk = setOneClick(ctx, v) || (() => {});
      else if (k === 'tradeKeys') set({ tradeKeys: v });
      else if (k === 'systemNotify') { if (v) askSystem(); else set({ systemNotify: false }); }
      else if (k.indexOf('sound.') === 0) {
        const s = k.slice(6);
        set({ sound: { ...soundOf(prefs()), [s]: v } });
        if (v) playSound(SAMPLE[s]);
      } else set({ [k]: v });
      paint();
    }),
    on(root, 'click', '[data-ocmax]', (e, b) => set({ oneClickMax: Number(b.dataset.ocmax) })),
    on(root, 'click', '[data-unit]', (e, b) => set({ sizeUnit: b.dataset.unit })),
    on(root, 'click', '[data-shortcuts]', () => openShortcuts(ctx)),
    on(root, 'click', '[data-guide]', () => {
      closeSheets();
      setTimeout(() => { if (ctx.startTour) ctx.startTour(); }, 320);
    }),
    ctx.store.watch(['prefs', 'accountId'], paint)
  ];
  return () => { offs.forEach((f) => f()); closeAsk(); };
}

export function openTradingSettings(ctx) {
  return ctx.sheet({
    title: 'Trading Settings',
    mount: (el) => {
      const s = ctx.store.get();
      el.innerHTML = '<div class="t2-setsheet">' + tradingHtml(ctx, s.layout) + '</div>';
      return initTrading(el, ctx);
    }
  });
}
