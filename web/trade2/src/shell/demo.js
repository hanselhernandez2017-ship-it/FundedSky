/* Demo switcher (spec §14): only with ?demo=1 and only with the mock engine. A small button bottom-left opens a list of
   states. Most states reload the page with ?demo=1&state=<id> (a fresh mock, so states never pile up); live ones (feed
   reconnecting, chart loading / error) apply in place. */

import { esc, on, h } from '../core/dom.js';

const LIVE = ['feed-reconnecting', 'chart-loading', 'chart-error'];

export function mountDemo(ctx) {
  const dbg = ctx.engine.debug;
  if (!dbg || !dbg.scenarios) return () => {};
  const cur = new URLSearchParams(location.search).get('state') || 'normal';
  const el = h('<div class="t2-demo"><button class="t2-demob" aria-expanded="false" aria-controls="t2demo">Demo States</button>'
    + '<div class="t2-demop" id="t2demo" hidden><b>Demo States (Mock Only)</b>' + dbg.scenarios.map(([k, l]) => '<button data-s="' + esc(k) + '" aria-pressed="' + (k === cur) + '">' + esc(l) + '</button>').join('') + '</div></div>');
  document.body.appendChild(el);
  const panel = el.querySelector('.t2-demop');
  const btn = el.querySelector('.t2-demob');
  const offs = [
    on(el, 'click', '.t2-demob', () => { panel.hidden = !panel.hidden; btn.setAttribute('aria-expanded', String(!panel.hidden)); }),
    on(el, 'click', '[data-s]', (e, b) => {
      const k = b.dataset.s;
      if (LIVE.includes(k)) {
        const r = dbg.scenario(k);
        if (r.reloadChart) ctx.store.set({ chartReload: Date.now() });
        panel.hidden = true;
        return;
      }
      const q = new URLSearchParams(location.search);
      q.set('demo', '1');
      q.set('state', k);
      location.search = q.toString();
    })
  ];
  return () => { offs.forEach((f) => f()); el.remove(); };
}

/* Applies ?state=<id> at boot (before the shell mounts). Returns the selection the scenario asks for. */
export function bootScenario(engine, state) {
  if (!state || !engine.debug || !engine.debug.scenario) return {};
  return engine.debug.scenario(state) || {};
}
