/* Leverage & Margin sheet (spec §6.1.1): Cross / Isolated, − / value / +, a slider to the market's maximum and Confirm.
   Nothing changes until Confirm; the engine's refusal shows inline. */

import { esc, on } from '../core/dom.js';
import { usd, pairName } from '../core/format.js';
import { slider } from './slider.js';

const WHY = {
  cross: 'Cross shares your whole balance across positions.',
  isolated: 'Isolated limits the loss to this position\u2019s margin.'
};

export function openLeverage(ctx, { account, market, lev, hasPosition, onDone }) {
  const modes = ctx.engine.capabilities.marginModes || ['cross'];
  let mode = lev.marginMode;
  let value = lev.leverage;
  const max = lev.max;
  const ticks = [...new Set([1, Math.round(max / 4), Math.round(max / 2), Math.round(max * 3 / 4), max])].filter((x) => x >= 1);

  return ctx.sheet({
    title: 'Leverage & Margin',
    mount: (el, c, o) => {
      el.innerHTML = '<div class="tk tk-levs">'
        + (modes.length > 1 ? '<div class="tk-seg" role="group" aria-label="Margin mode">' + modes.map((k) => '<button type="button" data-mm="' + k + '"' + (hasPosition && k !== lev.marginMode ? ' disabled' : '') + '>' + (k === 'cross' ? 'Cross' : 'Isolated') + '</button>').join('') + '</div>' : '')
        + '<p class="tk-note" data-why></p>'
        + (hasPosition && modes.length > 1 ? '<p class="tk-note">Close your ' + esc(pairName(market.id)) + ' position before switching between Cross and Isolated.</p>' : '')
        + '<div class="tk-step"><button type="button" data-d="-1" aria-label="Lower leverage">\u2212</button><label class="tk-stepv"><input class="num" data-lev inputmode="numeric" autocomplete="off" aria-label="Leverage"><em>×</em></label><button type="button" data-d="1" aria-label="Raise leverage">+</button></div>'
        + '<div data-slider></div><div class="tk-ticks num">' + ticks.map((t) => '<button type="button" data-t="' + t + '" style="left:' + (max > 1 ? (t - 1) / (max - 1) * 100 : 0) + '%">' + t + '×</button>').join('') + '</div>'
        + '<div class="tk-pv"><div><span data-maxl></span><b class="num" data-maxv></b></div><div><span>' + esc(pairName(market.id)) + ' Max Leverage</span><b class="num">' + max + '×</b></div></div>'
        + '<div class="tk-err" role="alert" hidden></div>'
        + '<div class="tk-btns"><button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn pri" data-yes autofocus></button></div></div>';
      const box = el.firstElementChild;
      const input = box.querySelector('[data-lev]');
      const err = box.querySelector('.tk-err');
      const sl = slider(box.querySelector('[data-slider]'), { min: 1, max: Math.max(1, max), step: 1, label: 'Leverage', ticks, text: (v) => v + '×', onInput: (v) => { value = v; paint(true); } });

      function paint(writeInput) {
        const a = ctx.account(account.id) || account;
        if (writeInput) input.value = String(value);
        sl.set(value);
        box.querySelectorAll('[data-mm]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mm === mode)));
        box.querySelector('[data-why]').textContent = WHY[mode];
        box.querySelector('[data-maxl]').textContent = 'Max Position At ' + value + '×';
        box.querySelector('[data-maxv]').textContent = usd(a.available * value / (1 + market.takerFee * value), { d: 0 });
        box.querySelector('[data-yes]').textContent = 'Confirm ' + value + '× ' + (mode === 'cross' ? 'Cross' : 'Isolated');
        err.hidden = true;
      }

      async function confirm() {
        const yes = box.querySelector('[data-yes]');
        if (yes.disabled) return;
        yes.disabled = true;
        const r = await ctx.engine.setLeverage({ accountId: account.id, market: market.id, leverage: value, marginMode: mode });
        yes.disabled = false;
        if (!r.ok) { err.hidden = false; err.textContent = r.message; return; }
        o.close();
        onDone();
      }

      const offs = [
        on(box, 'click', '[data-mm]', (e, b) => { mode = b.dataset.mm; paint(true); }),
        on(box, 'click', '[data-d]', (e, b) => { value = Math.max(1, Math.min(max, value + Number(b.dataset.d))); paint(true); }),
        on(box, 'click', '[data-t]', (e, b) => { value = Number(b.dataset.t); paint(true); }),
        on(box, 'input', '[data-lev]', () => {
          const n = Math.round(Number(input.value.replace(/[^\d]/g, '')));
          if (n >= 1) { value = Math.min(max, n); paint(false); }
        }),
        on(box, 'focusout', '[data-lev]', () => paint(true)),
        on(box, 'keydown', '[data-lev]', (e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); confirm(); } }),
        on(box, 'click', '[data-no]', () => o.close()),
        on(box, 'click', '[data-yes]', confirm)
      ];
      paint(true);
      return () => offs.forEach((f) => f());
    }
  });
}
