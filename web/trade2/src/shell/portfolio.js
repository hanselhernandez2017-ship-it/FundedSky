/* The Portfolio screen (#/portfolio). The content is portfolio/view.js; this file places it.
   - Phone: the curve, tiles and gauges go in the shell's [data-portfolio] slot, the performance cards after the positions
     tables, so open positions stay near the top.
   - Desktop: a wide screen under the top bar, over the trade screen (which is inert meanwhile). It is opened from
     "Portfolio" in the top navigation, or the wallet button where the navigation is hidden (under 1180px). Back, Escape,
     the close button and "Trade" return to the trade screen. */

import { on } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { mountPortfolioView } from '../portfolio/view.js';

/* true while the trade screen is one step back in history, so closing can go back instead of adding an entry */
let fromTrade = false;
let lastScreen = null;

/* the desktop way in: a link after "Trade" in the top navigation, and a button for widths that hide it */
function addEntry(root, open) {
  const top = root.querySelector('.t2-top');
  const nav = top && top.querySelector('.t2-nav');
  if (!nav || nav.querySelector('a[href="#/portfolio"]')) return;
  const link = document.createElement('a');
  link.href = '#/portfolio';
  link.textContent = 'Portfolio';
  nav.insertBefore(link, nav.children[1] || null);
  const btn = document.createElement('a');
  btn.className = 't2-ib pf-btn';
  btn.href = '#/portfolio';
  btn.title = 'Portfolio';
  btn.setAttribute('aria-label', 'Portfolio');
  btn.innerHTML = ICON.wallet;
  top.insertBefore(btn, nav);
  if (open) {
    nav.querySelectorAll('[aria-current]').forEach((a) => a.removeAttribute('aria-current'));
    link.setAttribute('aria-current', 'page');
    btn.setAttribute('aria-current', 'page');
  }
}

function initDesktop(root, ctx) {
  const open = ctx.store.get().screen === 'portfolio';
  addEntry(root, open);
  if (!open) return () => {};
  const app = root.querySelector('.t2');
  app.classList.add('pf-open');
  const behind = [...app.querySelectorAll(':scope > .t2-main, :scope > .t2-foot')];
  behind.forEach((x) => { x.inert = true; });
  const panel = document.createElement('div');
  panel.className = 'pf-screen';
  panel.tabIndex = -1;
  panel.setAttribute('role', 'main');
  panel.setAttribute('aria-label', 'Portfolio');
  app.appendChild(panel);
  let undo = () => {};

  function fill() {
    undo();
    undo = () => {};
    const signedIn = ctx.store.get().session.signedIn;
    panel.innerHTML = '<div class="pf-wrap"><header class="pf-title"><h1>Portfolio</h1><span class="mu" data-acct></span><button type="button" class="btn sm" data-pf-close>Back To Trade</button></header>'
      + (signedIn ? '<div class="pf-page"><div class="t2-port pf-top-part"></div><div class="t2-port pf-perf"></div></div>'
        : '<div class="t2-card t2-out"><b>Sign In To Trade</b><p class="mu">Watch any market. Sign in to trade it with a free $50,000 Practice account.</p><button type="button" class="btn pri" data-act="signin">Sign In To Trade</button></div>')
      + '</div>';
    if (!signedIn) return;
    const name = () => {
      const a = ctx.account();
      panel.querySelector('[data-acct]').textContent = a ? a.label : '';
    };
    name();
    const offName = ctx.store.watch('accountId', name);
    const offView = mountPortfolioView(panel.querySelector('.pf-top-part'), panel.querySelector('.pf-perf'), ctx);
    undo = () => { offName(); offView(); };
  }

  const close = () => { if (fromTrade) history.back(); else ctx.router.go('trade'); };
  /* the chart's keys and the market search belong to the screen behind */
  const keys = (e) => {
    if (document.documentElement.classList.contains('t2-locked')) return;
    const typing = e.target && e.target.closest && e.target.closest('input,textarea,select,[contenteditable=true]');
    if (e.key === 'Escape' && !e.defaultPrevented && !typing) { e.preventDefault(); close(); return; }
    const search = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
    const single = !typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '/' || /^[a-z0-9]$/i.test(e.key));
    if (search || single) e.preventDefault();
  };
  addEventListener('keydown', keys, true);
  const offs = [on(panel, 'click', '[data-pf-close]', close), ctx.store.watch('session', fill)];
  fill();
  panel.focus({ preventScroll: true });
  return () => {
    removeEventListener('keydown', keys, true);
    offs.forEach((f) => f());
    undo();
    behind.forEach((x) => { x.inert = false; });
    app.classList.remove('pf-open');
    panel.remove();
  };
}

export function initPortfolio(root, ctx) {
  const screen = ctx.store.get().screen;
  if (screen !== lastScreen) { fromTrade = lastScreen === 'trade'; lastScreen = screen; }
  if (ctx.store.get().layout !== 'phone') return initDesktop(root, ctx);
  const el = root.querySelector('[data-portfolio]');
  if (!el) return () => {};
  const perf = document.createElement('div');
  perf.className = 't2-port pf-perf';
  el.parentElement.appendChild(perf);
  const undo = mountPortfolioView(el, perf, ctx);
  return () => { undo(); perf.remove(); };
}
