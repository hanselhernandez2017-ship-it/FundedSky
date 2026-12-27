/* The shell: page frame and the slots every area mounts into (spec §3, §10). It owns the layout switch, the top bar, the theme
   switch, the phone screens, tabs, Buy / Sell bar and bottom navigation, the tables splitter, the footer and the demo switcher.
   It never draws trading content: that is the areas' job (chart, book, ticket, tables, markets, accounts).

   Layouts (store.layout): 'desktop' >= 768 (768-1023 is the tablet stack: same DOM, CSS stacks it), 'phone' < 768 and any
   touch phone turned sideways (so rotating never rebuilds the screen).
   Desktop slots: account-switcher, rule-banner, market-header, chart, book-column, tables, ticket, rules-card.
   Phone, Trade screen: market-header (sticky bar, with the account chip), rule-banner, market-price, chart | book | trades |
   market-info (one tab at a time), rules-strip, tables. Buy / Sell is the only bar at the bottom: there is no bottom menu.
   Markets screen (from the market button): market-picker. Portfolio (from "Portfolio" beside the positions tabs):
   account-switcher, portfolio-summary, tables. Account (account.js): a sheet from the chip, and #/account. The ticket opens
   in a bottom sheet from Buy / Sell.
   Other parts: land.js (landscape chart), menu.js (⋯ menu), keys.js (shortcuts), portfolio.js (equity curve and gauges),
   screens.js (phone screen details), surface.css (depth, states and motion). */

import { mountSlots } from '../core/mounts.js';
import { on, setText, esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { timeUtc } from '../core/format.js';
import { inFrame } from '../core/env.js';
import { initResize } from './resize.js';
import { navLinks, siteBase } from './links.js';
import { hasDemo, openDemoSheet, applyPending } from './demo.js';
import { openMenu } from './menu.js';
import { initKeys } from './keys.js';
import { initLandscape, HANDHELD_LAND } from './land.js';
import { initPortfolio } from './portfolio.js';
import { initMiniPrice } from './screens.js';
import { chipHtml, initChip, openAccount, mountAccount } from './account.js';

export const PHONE_MAX = 767;

const LOGO = '<a class="logo" href="#/trade" aria-label="FundedSky perps, trade"><span>fundedsky</span><i>perps</i></a>';
const FOOT = 'Simulated Trading: No Real Money And No Orders On Any Exchange';
function themeBtn(theme) {
  const next = theme === 'light' ? 'dark' : 'light';
  return '<button class="t2-ib" data-act="theme" aria-label="Switch to ' + next + ' theme" title="Switch To ' + (next === 'light' ? 'Light' : 'Dark') + ' Theme">' + (theme === 'light' ? ICON.moon : ICON.sun) + '</button>';
}

function topRight(s) {
  if (!s.session.signedIn) {
    const co = siteBase('checkout');
    return '<a class="btn sm t2-get" href="' + (co || '#') + '"' + (co ? '' : ' data-inert="1"') + '>Get An Account</a><button class="btn sm pri" data-act="signin">Sign In</button>' + themeBtn(s.theme);
  }
  const app = siteBase('app');
  return '<div data-mount="account-switcher"></div><a class="t2-ib" href="' + (app ? app + '/' : '#') + '"' + (app ? '' : ' data-inert="1"') + ' aria-label="Notifications" title="Notifications">' + ICON.bell + '</a>' + themeBtn(s.theme)
    + '<button class="t2-ib t2-topmore" data-act="more" aria-label="More" title="More">' + ICON.dots + '</button>'
    + '<span class="t2-av" aria-hidden="true">' + esc((s.session.user && s.session.user.initials) || '') + '</span>';
}

function desktopHtml(s, demo, sample) {
  const nav = navLinks().map((l) => '<a href="' + l.href + '"' + (l.current ? ' aria-current="page"' : '') + (l.inert ? ' data-inert="1"' : '') + '>' + l.label + '</a>').join('');
  return '<div class="t2" data-layout="desktop">'
    + '<header class="t2-top">' + LOGO + '<nav class="t2-nav" aria-label="FundedSky">' + nav + '</nav><div class="t2-topr" data-topr>' + topRight(s) + '</div></header>'
    + '<main class="t2-main" id="t2main">'
    + '<div class="t2-bannerslot" data-mount="rule-banner"></div>'
    + '<section class="t2-p t2-hdr" data-mount="market-header" aria-label="Market"></section>'
    + '<section class="t2-p t2-chart" data-mount="chart" aria-label="Chart"></section>'
    + '<section class="t2-p t2-book" data-mount="book-column" aria-label="Order book and trades"></section>'
    + '<section class="t2-p t2-tables" data-mount="tables" aria-label="Positions and orders"></section>'
    + '<aside class="t2-side" aria-label="Order ticket and rules"><div class="t2-p t2-ticket" data-mount="ticket"></div><div class="t2-p t2-rules" data-mount="rules-card"></div></aside>'
    + '<div class="t2-hdl" data-resize="tbh" role="separator" aria-orientation="horizontal" aria-label="Resize the tables panel" tabindex="0"></div>'
    + '</main>'
    + '<footer class="t2-foot"><span class="t2-conn" data-conn><i></i><b>Connecting</b></span>' + (demo ? '<button class="t2-demob" data-act="demo">Demo States</button>' : '') + '<span>' + FOOT + '</span>'
    + '<span class="t2-footr">' + (sample ? '<span>Sample Data</span>' : '') + '<span class="fig" data-clock></span></span></footer>'
    + '</div>';
}

const PHONE_TABS = [['chart', 'Chart'], ['book', 'Book'], ['trades', 'Trades'], ['market-info', 'Info']];
function backHead(title) {
  return '<header class="t2-phead"><button type="button" class="t2-back" data-act="back" aria-label="Back to Trade">' + ICON.chevl + '<span>Trade</span></button><h1>' + title + '</h1></header>';
}

function phoneScreen(s) {
  const inn = s.session.signedIn;
  const signIn = '<div class="t2-card t2-out"><b>Sign In To Trade</b><p class="mu">Watch any market. Sign in to trade it with a free $50,000 Practice account.</p><button class="btn pri" data-act="signin">Sign In To Trade</button></div>';
  if (s.screen === 'markets') return '<section class="t2-full" data-mount="market-picker" data-variant="page"></section>';
  if (s.screen === 'portfolio') {
    return backHead('Portfolio') + '<div class="t2-pscroll">'
      + (inn ? '<div class="t2-inset" data-mount="account-switcher" data-variant="phone"></div><div class="t2-port" data-portfolio></div><div class="t2-inset" data-mount="portfolio-summary"></div>' : signIn)
      + '<section class="t2-card" data-mount="tables" data-variant="portfolio"></section></div>';
  }
  if (s.screen === 'account') return backHead('Account') + '<div class="t2-pscroll" data-account></div>';
  const tab = PHONE_TABS.some((t) => t[0] === s.phoneTab) ? s.phoneTab : 'chart';
  return '<header class="t2-phd"><div class="t2-phm" data-mount="market-header" data-variant="phone"></div>'
    + '<span class="t2-mini" aria-hidden="true"><b class="fig" data-mini="p"></b><i class="fig" data-mini="c"></i></span>'
    + (inn ? chipHtml() : '<button class="btn sm pri t2-signin" data-act="signin">Sign In</button>')
    + '<button class="t2-ib t2-more" data-act="more" aria-label="More: market info, landscape chart, theme" title="More">' + ICON.dots + '</button></header>'
    + '<div class="t2-pscroll t2-trade">'
    + '<div class="t2-inset" data-mount="rule-banner" data-variant="phone"></div>'
    + '<section class="t2-pprice" data-mount="market-price" aria-label="Price"></section>'
    + '<div class="t2-pbox"><div class="t2-ptabs"><div role="tablist" aria-label="Market views">' + PHONE_TABS.map(([k, l]) => '<button role="tab" data-tab="' + k + '" aria-selected="' + (k === tab) + '" tabindex="' + (k === tab ? 0 : -1) + '">' + l + '</button>').join('') + '<i class="t2-ink" aria-hidden="true"></i></div>'
    + '<button class="t2-ib t2-rot" data-act="land" aria-label="Landscape chart" title="Landscape Chart"' + (tab === 'chart' ? '' : ' hidden') + '>' + ICON.rotate + '</button></div>'
    + '<div class="t2-ppanel" role="tabpanel" data-panel="' + tab + '"><section data-mount="' + tab + '" data-variant="phone"></section></div></div>'
    + '<div class="t2-band" data-mount="rules-strip"></div>'
    + '<section class="t2-card" data-mount="tables" data-variant="phone"></section>'
    + '<p class="t2-pnote">' + FOOT + '. Sample data.</p></div>';
}

function phoneHtml(s) {
  return '<div class="t2" data-layout="phone" data-screen="' + s.screen + '">'
    + '<main class="t2-screen" id="t2screen">' + phoneScreen(s) + '</main>'
    + (s.screen === 'trade' ? '<div class="t2-pact"><button class="t2-buy" data-act="ticket" data-side="buy">Buy / Long</button><button class="t2-sell" data-act="ticket" data-side="sell">Sell / Short</button></div>' : '')
    + '</div>';
}

export function mountShell(root, ctx, { forceLayout = null, demo = false } = {}) {
  const { store } = ctx;
  let undoSlots = () => {};
  let undoPanel = () => {};
  let undoResize = () => {};
  let undoTop = () => {};
  let undoScreen = () => {};
  let closeTicket = null;
  let land = null;
  /* true while the trade screen is one step back in history, so "‹ Trade" can go back instead of adding an entry */
  let cameFromTrade = false;

  const layoutNow = () => forceLayout || (innerWidth <= PHONE_MAX || matchMedia(HANDHELD_LAND).matches ? 'phone' : 'desktop');
  const flashClass = (s) => document.documentElement.classList.toggle('t2-noflash', !!(s.prefs && s.prefs.flash === false));
  /* the underline under the phone tabs slides to the chosen one */
  function ink() {
    const b = root.querySelector('.t2-ptabs [aria-selected=true]');
    const i = root.querySelector('.t2-ink');
    if (!b || !i) return;
    i.style.width = b.offsetWidth + 'px';
    i.style.transform = 'translateX(' + b.offsetLeft + 'px)';
  }

  function render() {
    undoSlots();
    undoPanel();
    undoResize();
    undoTop();
    undoTop = () => {};
    undoScreen();
    if (closeTicket) closeTicket();
    if (land) land.reset();
    const s = store.get();
    document.documentElement.classList.toggle('t2-phone', s.layout === 'phone');
    root.innerHTML = s.layout === 'phone' ? phoneHtml(s) : desktopHtml(s, demo, !!ctx.engine.info.simulated);
    undoSlots = mountSlots(root, ctx, (el) => !el.closest('[data-panel]') && !el.closest('[data-topr]'));
    const top = root.querySelector('[data-topr]');
    if (top) undoTop = mountSlots(top, ctx);
    const panel = root.querySelector('[data-panel]');
    undoPanel = panel ? mountSlots(panel, ctx) : () => {};
    if (s.layout === 'desktop') undoResize = initResize(root.querySelector('#t2main'), store);
    const acct = root.querySelector('[data-account]');
    const undos = [initMiniPrice(root, ctx), initPortfolio(root, ctx), initChip(root, ctx), acct ? mountAccount(acct, ctx) : () => {}];
    undoScreen = () => undos.forEach((f) => f());
    status(s.conn);
    tickClock();
    scrollTo(0, 0);
    ink();
    if (land) land.sync();
  }

  /* signed in / out: only the top bar on desktop; the whole screen on phone */
  function sessionChanged(s) {
    const top = root.querySelector('[data-topr]');
    if (!top) { render(); return; }
    undoTop();
    top.innerHTML = topRight(s);
    undoTop = mountSlots(top, ctx);
  }

  /* theme: CSS variables do the work; only the switches change here (canvas areas watch 'theme' themselves) */
  function themeButtons(s) {
    root.querySelectorAll('[data-act="theme"]').forEach((b) => { b.outerHTML = themeBtn(s.theme); });
    root.querySelectorAll('[data-act="theme-set"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === s.theme)));
  }

  function status(c) {
    const el = root.querySelector('[data-conn]');
    if (!el || !c) return;
    const words = { live: 'Live · Simulated Prices', connecting: 'Connecting', reconnecting: 'Reconnecting', paused: 'Prices Paused', down: 'Disconnected' };
    el.dataset.state = c.state;
    setText(el.querySelector('b'), words[c.state] || c.state);
  }

  function tickClock() {
    const el = root.querySelector('[data-clock]');
    if (el) setText(el, timeUtc(ctx.now()) + ' UTC');
  }
  const clockTimer = setInterval(tickClock, 1000);

  /* phone: swap only the tab panel when the tab changes (no swipe between tabs: the chart needs horizontal drag) */
  function swapPanel(tab) {
    const panel = root.querySelector('[data-panel]');
    if (!panel) return;
    root.querySelectorAll('.t2-ptabs [data-tab]').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.tab === tab));
      b.tabIndex = b.dataset.tab === tab ? 0 : -1;
    });
    const rot = root.querySelector('.t2-rot');
    if (rot) rot.hidden = tab !== 'chart';
    ink();
    if (panel.dataset.panel === tab) return;
    /* if the tabs are stuck under the header, start the new tab at its top */
    const box = panel.parentElement;
    const head = root.querySelector('.t2-phd');
    const top = box.getBoundingClientRect().top + scrollY - (head ? head.offsetHeight : 0);
    undoPanel();
    panel.dataset.panel = tab;
    panel.innerHTML = '<section data-mount="' + tab + '" data-variant="phone"></section>';
    undoPanel = mountSlots(panel, ctx);
    if (scrollY > top) scrollTo(0, Math.max(0, top));
  }

  /* signed out or read only, the ticket itself says why */
  function openTicket(side, extra = {}) {
    store.set({ ticketSide: side });
    if (closeTicket) closeTicket();
    closeTicket = ctx.sheet({ title: store.get().market, mount: 'ticket', opts: { side, ...extra }, onClose: () => { closeTicket = null; } });
  }

  const off = [
    on(root, 'click', '[data-act="theme"]', () => store.set({ theme: store.get().theme === 'light' ? 'dark' : 'light' })),
    on(root, 'click', '[data-act="theme-set"]', (e, b) => store.set({ theme: b.dataset.v })),
    on(root, 'click', '[data-act="signin"]', () => ctx.signIn()),
    on(root, 'click', '[data-act="more"]', () => openMenu(ctx)),
    on(root, 'click', '[data-act="account"]', () => openAccount(ctx)),
    on(root, 'click', '.t2-rot', () => store.set({ landscape: true })),
    on(root, 'click', '[data-act="back"]', () => { if (cameFromTrade) history.back(); else ctx.router.go('trade'); }),
    store.watch('screen', (s, prev) => { cameFromTrade = prev.screen === 'trade'; }),
    on(root, 'click', '[data-act="demo"]', () => openDemoSheet(ctx)),
    on(root, 'keydown', '.t2-ptabs [role=tab]', (e, b) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const i = PHONE_TABS.findIndex((t) => t[0] === b.dataset.tab);
      const k = PHONE_TABS[(i + (e.key === 'ArrowRight' ? 1 : -1) + PHONE_TABS.length) % PHONE_TABS.length][0];
      store.set({ phoneTab: k });
      root.querySelector('.t2-ptabs [data-tab="' + k + '"]').focus();
    }),
    store.watch('prefs', flashClass),
    on(root, 'click', '.t2-ptabs [data-tab]', (e, b) => store.set({ phoneTab: b.dataset.tab })),
    on(root, 'click', '[data-inert]', (e) => { e.preventDefault(); ctx.toast({ title: 'Not Linked In The Preview', body: 'On the live site this opens your FundedSky dashboard.' }); }),
    on(root, 'click', '[data-act="ticket"]', (e, b) => openTicket(b.dataset.side)),
    store.watch(['layout', 'screen'], render),
    store.watch('session', sessionChanged),
    store.watch('theme', themeButtons),
    store.watch('phoneTab', (s) => { if (s.layout === 'phone' && s.screen === 'trade') swapPanel(s.phoneTab); }),
    store.watch('conn', (s) => status(s.conn)),
    /* phone: a book tap opens the ticket as Limit with that price (spec §10.4) */
    store.watch('ticketPrice', (s) => {
      if (s.layout === 'phone' && s.ticketPrice != null && !closeTicket && s.screen === 'trade') openTicket(s.ticketSide || 'buy', { type: 'limit' });
    })
  ];

  let rt = null;
  const onResize = () => {
    clearTimeout(rt);
    rt = setTimeout(() => store.set({ layout: layoutNow() }), 150);
  };
  addEventListener('resize', onResize);

  store.set({ layout: layoutNow() });
  document.documentElement.classList.toggle('t2-framed', inFrame);
  flashClass(store.get());
  render();
  land = initLandscape(root, ctx, openTicket);
  land.sync();
  applyPending(ctx.engine);
  const undoKeys = initKeys(root, ctx);
  /* iOS shows :active (pressed) states only when something listens for touches */
  const touch = () => {};
  document.addEventListener('touchstart', touch, { passive: true });
  if (document.fonts) document.fonts.ready.then(ink);

  return () => {
    off.forEach((f) => f());
    removeEventListener('resize', onResize);
    clearInterval(clockTimer);
    undoSlots();
    undoPanel();
    undoResize();
    undoTop();
    undoScreen();
    land.destroy();
    undoKeys();
    document.removeEventListener('touchstart', touch);
  };
}
