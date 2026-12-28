/* Export CSV: order history, trade history (fills) or funding for a range of UTC days, built here from the history the app
   already reads (engine getters; `since` lets the live adapter stop paging early). */

import { esc, on } from '../core/dom.js';
import { toCsv, inRange, dayStart, timeOf } from './csv.js';

const KINDS = [['history', 'orders', 'Orders', 'getOrderHistory', 'order-history'], ['fills', 'fills', 'Trades', 'getFills', 'trade-history'], ['funding', 'funding', 'Funding', 'getFundingHistory', 'funding']];
const PRESETS = [[7, '7 Days'], [30, '30 Days'], [90, '90 Days'], [0, 'All Time']];
const MAX = 20000;
const FIRST = '2020-01-01';

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function openExport(ctx, { kind = 'fills', days = 30 } = {}) {
  const account = ctx.account();
  if (!account || !ctx.store.get().session.signedIn) return null;
  let pick = KINDS.find((k) => k[0] === kind || k[1] === kind) || KINDS[1];
  const today = () => day(ctx.now());
  const fromOf = (n) => (n ? day(ctx.now() - (n - 1) * 86400e3) : FIRST);

  return ctx.sheet({
    title: 'Export CSV',
    mount: (el) => {
      let from = fromOf(days);
      let to = today();
      let busy = false;
      let alive = true;
      el.innerHTML = '<div class="pf-exp"><p class="t2-mnote">' + esc(account.label) + '</p>'
        + '<div class="t2-seg pf-exseg" role="group" aria-label="What to export">' + KINDS.map(([id, , label]) => '<button type="button" data-kind="' + id + '">' + label + '</button>').join('') + '</div>'
        + '<div class="pf-exdays"><label><span>From (UTC)</span><input type="date" data-from></label><label><span>To (UTC)</span><input type="date" data-to></label></div>'
        + '<div class="pf-expre" role="group" aria-label="Quick ranges">' + PRESETS.map(([n, label]) => '<button type="button" class="btn sm" data-pre="' + n + '">' + label + '</button>').join('') + '</div>'
        + '<p class="t2-mnote">Times are in UTC. Numbers are not formatted.' + (account.engine === 'pte' ? ' The trading engine keeps a limited history, so very old rows may be missing.' : '') + '</p>'
        + '<p class="pf-exmsg" role="status" data-msg hidden></p>'
        + '<div class="pf-exgo"><button type="button" class="btn pri" data-go autofocus>Download CSV</button></div></div>';
      const inFrom = el.querySelector('[data-from]');
      const inTo = el.querySelector('[data-to]');
      const msg = el.querySelector('[data-msg]');
      const say = (text) => { msg.textContent = text; msg.hidden = !text; };
      function paint() {
        inFrom.value = from;
        inTo.value = to;
        inFrom.max = inTo.max = today();
        el.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === pick[0])));
        el.querySelectorAll('[data-pre]').forEach((b) => b.setAttribute('aria-pressed', String(from === fromOf(Number(b.dataset.pre)) && to === today())));
      }
      async function go() {
        if (busy) return;
        const a = dayStart(from);
        if (a == null || dayStart(to) == null) return say('Choose both dates.');
        if (from > to) return say('The From date is after the To date.');
        const [, k, label, getter, file] = pick;
        const button = el.querySelector('[data-go]');
        busy = true;
        button.disabled = true;
        button.textContent = 'Preparing\u2026';
        say('');
        try {
          const all = await ctx.engine[getter](account.id, { limit: MAX, since: a });
          if (!alive) return;
          const rows = inRange(k, all, from, to);
          if (!rows.length) say('No ' + label.toLowerCase() + ' in this date range.');
          else {
            download('fundedsky-' + file + '-' + String(account.id).replace(/[^A-Za-z0-9-]/g, '') + '-' + from + '-to-' + to + '.csv', toCsv(k, rows));
            const cut = all.length >= MAX && timeOf(k, all[all.length - 1]) >= a;
            say('Downloaded ' + rows.length + (rows.length === 1 ? ' row.' : ' rows.') + (cut ? ' Only the newest ' + MAX.toLocaleString('en-US') + ' rows were read. Choose a shorter range for older ones.' : ''));
          }
        } catch (e) {
          console.warn(e);
          if (alive) say('Could not load the history. Try again.');
        } finally {
          busy = false;
          if (alive) { button.disabled = false; button.textContent = 'Download CSV'; }
        }
        return null;
      }
      const offs = [
        on(el, 'click', '[data-kind]', (e, b) => { pick = KINDS.find((k) => k[0] === b.dataset.kind); say(''); paint(); }),
        on(el, 'click', '[data-pre]', (e, b) => { from = fromOf(Number(b.dataset.pre)); to = today(); say(''); paint(); }),
        on(el, 'change', '[data-from]', (e, i) => { from = i.value; say(''); paint(); }),
        on(el, 'change', '[data-to]', (e, i) => { to = i.value; say(''); paint(); }),
        on(el, 'click', '[data-go]', go)
      ];
      paint();
      return () => { alive = false; offs.forEach((f) => f()); };
    }
  });
}
