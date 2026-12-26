/* Demo states (spec §14), for clicking through the preview: only with the mock engine. They are reached from the ⋯ menu
   (phone and desktop), the Account screen on phone, and a footer button on desktop with ?demo=1, so nothing floats over the
   app. Most states reload the page with ?demo=1&state=<id> (a fresh mock, so states never pile up); live ones (feed
   reconnecting, chart loading / error) apply in place. */

import { esc, on } from '../core/dom.js';

const LIVE = ['feed-reconnecting', 'chart-loading', 'chart-error'];

export function hasDemo(ctx) {
  return !!(ctx.engine.debug && ctx.engine.debug.scenarios);
}

function apply(ctx, k) {
  const dbg = ctx.engine.debug;
  /* a frame with no address of its own (about:srcdoc) cannot reload with a query, so those states apply in place too */
  if (LIVE.includes(k) || location.protocol === 'about:') {
    const r = dbg.scenario(k) || {};
    if (r.accountId) ctx.store.set({ accountId: r.accountId });
    if (r.market) ctx.router.go('trade', r.market);
    else ctx.router.go('trade');
    if (r.reloadChart) ctx.store.set({ chartReload: Date.now() });
    return;
  }
  const q = new URLSearchParams(location.search);
  q.set('demo', '1');
  q.set('state', k);
  /* start on the trade screen; the state picks its own market */
  history.replaceState(null, '', location.pathname + location.search + '#/trade');
  location.search = q.toString();
}

export function openDemoSheet(ctx) {
  if (!hasDemo(ctx)) return;
  const cur = new URLSearchParams(location.search).get('state') || 'normal';
  ctx.sheet({
    title: 'Demo States',
    mount: (el, c, opts) => {
      el.innerHTML = '<p class="t2-mnote">Preview only, on sample data. Pick a state to see it.</p><div class="t2-menu">'
        + ctx.engine.debug.scenarios.map(([k, l]) => '<button data-s="' + esc(k) + '" aria-pressed="' + (k === cur) + '">' + esc(l) + '</button>').join('') + '</div>';
      return on(el, 'click', '[data-s]', (e, b) => { opts.close(); apply(ctx, b.dataset.s); });
    }
  });
}

/* Applies ?state=<id> at boot (before the shell mounts). Returns the selection the scenario asks for. A feed state waits for
   the shell, because engine.connect() runs after this and would set the feed back to live. */
let pending = null;

export function bootScenario(engine, state) {
  if (!state || !engine.debug || !engine.debug.scenario) return {};
  if (state.startsWith('feed-')) { pending = state; return {}; }
  return engine.debug.scenario(state) || {};
}

export function applyPending(engine) {
  if (pending) engine.debug.scenario(pending);
  pending = null;
}
