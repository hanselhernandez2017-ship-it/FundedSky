/* The ticket settings (spec §6.2). The order confirm and One-Click live in confirm.js.
   One-Click replaces the old Confirm Orders switch for new orders (prefs.confirmOrders now only affects chart drag edits). */

import { on } from '../core/dom.js';
import { selectHtml } from './view.js';
import { setOneClick, oneClickOn } from './confirm.js';

const SWITCHES = [['orderLines', 'Show Order Lines On Chart', 'Positions, orders and TP / SL'], ['flash', 'Flash Prices', 'Highlight price changes']];
const CAPS = [[0.1, '10%'], [0.25, '25%'], [0.5, '50%'], [1, '100%']];

function setPref(ctx, k, v) {
  ctx.store.set({ prefs: { ...ctx.store.get().prefs, [k]: v } });
}

export function settingsHtml(ctx) {
  const p = ctx.store.get().prefs || {};
  const cap = p.oneClickMax > 0 && p.oneClickMax <= 1 ? p.oneClickMax : 1;
  return '<label class="tk-sw"><span><b>One-Click Trading</b><small>Send orders without the review step</small></span><input type="checkbox" data-oc' + (oneClickOn(ctx) ? ' checked' : '') + '></label>'
    + '<label class="tk-sw"><span><b>One-Click Max Order</b><small>Share of the starting balance; bigger orders ask first</small></span>' + selectHtml('data-pref="oneClickMax"', CAPS.map(([v, l]) => '<option value="' + v + '"' + (v === cap ? ' selected' : '') + '>' + l + '</option>').join('')) + '</label>'
    + SWITCHES.map(([k, label, hint]) => '<label class="tk-sw"><span><b>' + label + '</b><small>' + hint + '</small></span><input type="checkbox" data-pref="' + k + '"' + (p[k] !== false ? ' checked' : '') + '></label>').join('')
    + '<label class="tk-sw"><span><b>Default Size Unit</b><small>Coin or US dollars</small></span>' + selectHtml('data-pref="sizeUnit"', '<option value="coin"' + (p.sizeUnit !== 'usd' ? ' selected' : '') + '>Coin</option><option value="usd"' + (p.sizeUnit === 'usd' ? ' selected' : '') + '>USD</option>') + '</label>';
}

export function bindSettings(ctx, root) {
  const sync = () => root.querySelectorAll('[data-oc]').forEach((x) => { x.checked = oneClickOn(ctx); });
  const offs = [
    on(root, 'change', '[data-pref]', (e, x) => setPref(ctx, x.dataset.pref, x.type === 'checkbox' ? x.checked : x.dataset.pref === 'oneClickMax' ? Number(x.value) : x.value)),
    /* turning on waits for the confirm, so the box shows the saved state until then */
    on(root, 'change', '[data-oc]', (e, x) => { const want = x.checked; x.checked = oneClickOn(ctx); setOneClick(ctx, want); }),
    ctx.store.watch(['prefs', 'accountId'], sync)
  ];
  return () => offs.forEach((f) => f());
}

export function openSettings(ctx) {
  return ctx.sheet({
    title: 'Ticket Settings',
    mount: (el) => {
      el.innerHTML = '<div class="tk tk-set">' + settingsHtml(ctx) + '</div>';
      return bindSettings(ctx, el);
    }
  });
}
