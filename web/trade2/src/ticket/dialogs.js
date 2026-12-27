/* The order confirm (spec §6.3) and the ticket settings (spec §6.2). */

import { esc, on } from '../core/dom.js';
import { selectHtml } from './view.js';

const SWITCHES = [['confirmOrders', 'Confirm Orders', 'Ask before an order is sent'], ['orderLines', 'Show Order Lines On Chart', 'Positions, orders and TP / SL'], ['flash', 'Flash Prices', 'Highlight price changes']];

function setPref(ctx, k, v) {
  ctx.store.set({ prefs: { ...ctx.store.get().prefs, [k]: v } });
}

export function settingsHtml(ctx) {
  const p = ctx.store.get().prefs || {};
  return SWITCHES.map(([k, label, hint]) => '<label class="tk-sw"><span><b>' + label + '</b><small>' + hint + '</small></span><input type="checkbox" data-pref="' + k + '"' + (p[k] !== false ? ' checked' : '') + '></label>').join('')
    + '<label class="tk-sw"><span><b>Default Size Unit</b><small>Coin or US dollars</small></span>' + selectHtml('data-pref="sizeUnit"', '<option value="coin"' + (p.sizeUnit !== 'usd' ? ' selected' : '') + '>Coin</option><option value="usd"' + (p.sizeUnit === 'usd' ? ' selected' : '') + '>USD</option>') + '</label>';
}

export function bindSettings(ctx, root) {
  return on(root, 'change', '[data-pref]', (e, x) => setPref(ctx, x.dataset.pref, x.type === 'checkbox' ? x.checked : x.value));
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

/* rows: [label, html value]. Enter confirms, Esc cancels, focus starts on Confirm. */
export function openOrderConfirm(ctx, { title, market, pill, tags, rows, yes, side, onYes, onClose }) {
  return ctx.sheet({
    title,
    onClose,
    mount: (el, c, o) => {
      el.innerHTML = '<div class="tk tk-cf"><div class="tk-sum"><div class="tk-sumh"><b>' + esc(market) + '</b><span class="pill ' + (side === 'buy' ? 'ok' : 'no') + '">' + esc(pill) + '</span>' + tags.map((t) => '<span class="pill">' + esc(t) + '</span>').join('') + '</div>'
        + rows.map(([l, v]) => '<div class="tk-sumr"><span>' + esc(l) + '</span><b class="num">' + v + '</b></div>').join('') + '</div>'
        + '<label class="tk-ck"><input type="checkbox" data-again><span>Don\u2019t Ask Again (Turn Back On In Ticket Settings)</span></label>'
        + '<div class="tk-btns"><button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn ' + (side === 'buy' ? 'buy' : 'sell') + '" data-yes autofocus>' + esc(yes) + '</button></div></div>';
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        if (el.querySelector('[data-again]').checked) setPref(ctx, 'confirmOrders', false);
        o.close();
        onYes();
      };
      const offs = [
        on(el, 'click', '[data-no]', () => o.close()),
        on(el, 'click', '[data-yes]', go),
        on(el, 'keydown', 'input', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) go(); } }),
        on(el, 'keydown', '[data-yes]', (e) => { if (e.key === 'Enter' && e.repeat) e.preventDefault(); })
      ];
      return () => offs.forEach((f) => f());
    }
  });
}
