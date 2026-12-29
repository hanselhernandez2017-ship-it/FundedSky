/* Positioning: how FundedSky's own traders are placed in the market on screen, funded or evaluation accounts, as two bars
   (traders long / short, value long / short). Totals only, from the server, which gives nothing while either side has under
   10 traders. Signed in only: a guest sees one line and nothing is asked. Used by the desktop column's Info tab (opts.variant '') and inside Market Info ('inline', markets/info.js). */

import { on, esc } from '../core/dom.js';
import { compactUsd, pairName } from '../core/format.js';

const REFRESH_MS = 45000;
const GROUPS = [['funded', 'Funded'], ['eval', 'Evaluation']];
/* the switch stays where the trader left it until the page is reloaded; before that it follows the account on screen */
let chosen = null;

function bar(title, long, short, text) {
  const total = long + short;
  const pct = total > 0 ? Math.round(long / total * 100) : 50;
  return '<div class="bk-pos-row"><span class="bk-pos-t">' + title + '</span>'
    + '<div class="bk-pos-n"><span class="up num">' + text(long) + ' Long</span><span class="dn num">' + text(short) + ' Short</span></div>'
    + '<div class="bk-pos-bar" aria-hidden="true"><i style="flex-grow:' + pct + '"></i><i style="flex-grow:' + (100 - pct) + '"></i></div></div>';
}

export function mountPositioning(el, ctx, opts) {
  el.classList.add('bk-pos');
  if (opts && opts.variant === 'inline') el.classList.add('inline');
  let gen = 0;
  let data = null;
  let failed = false;

  const guest = () => !ctx.store.get().session.signedIn;
  const group = () => chosen || ((ctx.account() || {}).kind === 'eval' ? 'eval' : 'funded');

  function paint() {
    const g = group();
    const m = ctx.market();
    const d = data && data[g];
    let body;
    if (guest()) {
      el.innerHTML = '<div class="bk-pos-h"><h4>Positioning</h4></div><p class="bk-pos-none mu">Sign in to see how FundedSky traders are positioned.</p>';
      return;
    }
    if (!ctx.engine.getPositioning || failed) body = '<p class="bk-pos-none mu"><b>Not Available Right Now</b></p>';
    else if (!d) body = '<p class="bk-pos-none mu">Loading</p>';
    else if (!d.enough) body = '<p class="bk-pos-none mu"><b>Not Enough Traders Yet</b>Shown once at least 10 traders are long and 10 are short.</p>';
    else {
      body = bar('Traders', d.traders.long, d.traders.short, (v) => String(v))
        + (d.notional ? bar('Notional', d.notional.long, d.notional.short, (v) => compactUsd(v)) : '')
        + '<p class="bk-pos-note mu">Open ' + esc(pairName(m.id)) + ' positions on FundedSky ' + (g === 'eval' ? 'evaluation' : 'funded') + ' accounts, totals only.</p>';
    }
    const had = el.contains(document.activeElement) && document.activeElement.dataset.g;
    el.innerHTML = '<div class="bk-pos-h"><h4>Positioning</h4><div class="bk-pos-seg" role="group" aria-label="Account type">'
      + GROUPS.map(([k, l]) => '<button type="button" data-g="' + k + '" aria-pressed="' + (k === g) + '">' + l + '</button>').join('') + '</div></div>' + body;
    if (had) el.querySelector('[data-g="' + had + '"]').focus();
  }

  async function read() {
    if (!ctx.engine.getPositioning || guest()) return;
    const my = gen;
    let r = null;
    try { r = await ctx.engine.getPositioning(ctx.market().id); } catch (e) { r = null; }
    if (my !== gen) return;
    /* a refresh that fails keeps the figures already shown */
    if (r && r.funded) { data = r; failed = false; } else if (!data) failed = true;
    paint();
  }

  function restart() {
    gen++;
    data = null;
    failed = false;
    paint();
    read();
  }

  const offs = [
    on(el, 'click', '[data-g]', (e, b) => { chosen = b.dataset.g; paint(); }),
    ctx.store.watch(['market', 'feed', 'session'], restart),
    ctx.store.watch('accountId', paint)
  ];
  const timer = setInterval(() => { if (!document.hidden) read(); }, REFRESH_MS);
  restart();
  return () => { gen++; clearInterval(timer); offs.forEach((f) => f()); };
}
