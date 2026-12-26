/* The shell: page frame and the slots every area mounts into (spec §3, §10). It owns the layout switch, the top bar, the theme
   switch, the phone screens, tabs, Buy / Sell bar and bottom navigation, the tables splitter, the footer and the demo switcher.
   It never draws trading content: that is the areas' job (chart, book, ticket, tables, markets, accounts).

   Layouts (store.layout): 'desktop' >= 768 (768-1023 is the tablet stack: same DOM, CSS stacks it), 'phone' < 768.
   Desktop slots: account-switcher, rule-banner, market-header, chart, book-column, tables, ticket, rules-card.
   Phone, Trade screen: market-header (sticky bar), rule-banner, market-price, chart | book | trades | market-info (one tab at a
   time), rules-strip, tables. Markets screen: market-picker. Portfolio: account-switcher, portfolio-summary, tables.
   Account: account-switcher, rules-card, settings. The ticket opens in a bottom sheet from Buy / Sell. */

import { mountSlots } from '../core/mounts.js';
import { on, setText, esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { timeUtc } from '../core/format.js';
import { initResize } from './resize.js';
import { navLinks, siteBase } from './links.js';
import { mountDemo } from './demo.js';

export const PHONE_MAX = 767;

const LOGO = '<a class="logo" href="#/trade" aria-label="FundedSky perps, trade"><span>fundedsky</span><i>perps</i></a>';
const FOOT = 'Simulated Trading: No Real Money And No Orders On Any Exchange';
const CREDIT = 'Charts by <a href="https://www.tradingview.com/" target="_blank" rel="noopener">TradingView</a> Lightweight Charts™ (<a href="https://www.apache.org/licenses/LICENSE-2.0" target="_blank" rel="noopener">Licence</a>)';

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
    + '<span class="t2-av" aria-hidden="true">' + esc((s.session.user && s.session.user.initials) || '') + '</span>';
}

function desktopHtml(s) {
  const nav = navLinks().map((l) => '<a href="' + l.href + '"' + (l.current ? ' aria-current="page"' : '') + (l.inert ? ' data-inert="1"' : '') + '>' + l.label + '</a>').join('');
  return '<div class="t2" data-layout="desktop">'
    + '<header class="t2-top">' + LOGO + '<nav class="t2-nav" aria-label="FundedSky">' + nav + '</nav><div class="t2-topr" data-topr>' + topRight(s) + '</div></header>'
    + '<div class="t2-bannerslot" data-mount="rule-banner"></div>'
    + '<main class="t2-main" id="t2main">'
    + '<section class="t2-p t2-hdr" data-mount="market-header" aria-label="Market"></section>'
    + '<section class="t2-p t2-chart" data-mount="chart" aria-label="Chart"></section>'
    + '<section class="t2-p t2-book" data-mount="book-column" aria-label="Order book and trades"></section>'
    + '<section class="t2-p t2-tables" data-mount="tables" aria-label="Positions and orders"></section>'
    + '<aside class="t2-side" aria-label="Order ticket and rules"><div class="t2-p t2-ticket" data-mount="ticket"></div><div class="t2-p t2-rules" data-mount="rules-card"></div></aside>'
    + '<div class="t2-hdl" data-resize="tbh" role="separator" aria-orientation="horizontal" aria-label="Resize the tables panel" tabindex="0"></div>'
    + '</main>'
    + '<footer class="t2-foot"><span class="t2-conn" data-conn><i></i><b>Connecting</b></span><span>' + FOOT + '</span>'
    + '<span class="t2-footr"><span>' + CREDIT + '</span><span class="num" data-clock></span></span></footer>'
    + '</div>';
}

const PHONE_TABS = [['chart', 'Chart'], ['book', 'Book'], ['trades', 'Trades'], ['market-info', 'Info']];
const NAV = [['markets', 'Markets', ICON.markets], ['trade', 'Trade', ICON.candle], ['portfolio', 'Portfolio', ICON.wallet], ['account', 'Account', ICON.user]];

function phoneScreen(s) {
  if (s.screen === 'markets') return '<section class="t2-full" data-mount="market-picker" data-variant="page"></section>';
  if (s.screen === 'portfolio') {
    return '<header class="t2-phead"><h1>Portfolio</h1></header><div class="t2-pscroll">'
      + (s.session.signedIn ? '<div data-mount="account-switcher" data-variant="phone"></div><div data-mount="portfolio-summary"></div>' : '')
      + '<section class="t2-card" data-mount="tables" data-variant="portfolio"></section></div>';
  }
  if (s.screen === 'account') {
    return '<header class="t2-phead"><h1>Account</h1>' + themeBtn(s.theme) + '</header><div class="t2-pscroll">'
      + (s.session.signedIn ? '<div data-mount="account-switcher" data-variant="phone"></div><section class="t2-card" data-mount="rules-card" data-variant="page"></section>' : '<div class="t2-card t2-out"><b>Sign In To Trade</b><p class="mu">Watch any market. Sign in to trade it with a free $50,000 Practice account.</p><button class="btn pri" data-act="signin">Sign In To Trade</button></div>')
      + '<div class="t2-card t2-prow"><span>Theme</span><div class="t2-seg" role="group" aria-label="Theme"><button data-act="theme-set" data-v="dark" aria-pressed="' + (s.theme === 'dark') + '">Dark</button><button data-act="theme-set" data-v="light" aria-pressed="' + (s.theme === 'light') + '">Light</button></div></div>'
      + '<nav class="t2-card t2-links" aria-label="FundedSky">' + navLinks().filter((l) => !l.current).map((l) => '<a href="' + l.href + '"' + (l.inert ? ' data-inert="1"' : '') + '>' + l.label + '<span aria-hidden="true">›</span></a>').join('') + '</nav>'
      + '<p class="t2-pnote">' + FOOT + '. Sample data. ' + CREDIT + '.</p></div>';
  }
  const tab = PHONE_TABS.some((t) => t[0] === s.phoneTab) ? s.phoneTab : 'chart';
  return '<header class="t2-phd"><div class="t2-phm" data-mount="market-header" data-variant="phone"></div><button class="t2-ib t2-more" data-act="more" aria-label="More: market info, theme, account" title="More">' + ICON.dots + '</button></header>'
    + '<div class="t2-pscroll">'
    + '<div data-mount="rule-banner" data-variant="phone"></div>'
    + '<section class="t2-pprice" data-mount="market-price" aria-label="Price"></section>'
    + '<div class="t2-pbox"><div class="t2-ptabs" role="tablist" aria-label="Market views">' + PHONE_TABS.map(([k, l]) => '<button role="tab" data-tab="' + k + '" aria-selected="' + (k === tab) + '">' + l + '</button>').join('') + '</div>'
    + '<div class="t2-ppanel" data-panel="' + tab + '"><section data-mount="' + tab + '" data-variant="phone"></section></div></div>'
    + '<div data-mount="rules-strip"></div>'
    + '<section class="t2-card" data-mount="tables" data-variant="phone"></section>'
    + '<p class="t2-pnote">' + FOOT + '. Sample data.</p></div>';
}

function phoneHtml(s) {
  return '<div class="t2" data-layout="phone" data-screen="' + s.screen + '">'
    + '<main class="t2-screen" id="t2screen">' + phoneScreen(s) + '</main>'
    + (s.screen === 'trade' ? '<div class="t2-pact"><button class="t2-buy" data-act="ticket" data-side="buy">Buy / Long</button><button class="t2-sell" data-act="ticket" data-side="sell">Sell / Short</button></div>' : '')
    + '<nav class="t2-pnav" aria-label="Trade navigation">' + NAV.map(([k, l, ic]) => '<a href="#/' + (k === 'trade' ? 'trade/' + encodeURIComponent(s.market) : k) + '"' + (s.screen === k ? ' aria-current="page"' : '') + '>' + ic + '<span>' + l + '</span></a>').join('') + '</nav>'
    + '</div>';
}

export function mountShell(root, ctx, { forceLayout = null, demo = false } = {}) {
  const { store } = ctx;
  let undoSlots = () => {};
  let undoPanel = () => {};
  let undoResize = () => {};
  let undoTop = () => {};
  let closeTicket = null;

  const layoutNow = () => forceLayout || (innerWidth <= PHONE_MAX ? 'phone' : 'desktop');

  function render() {
    undoSlots();
    undoPanel();
    undoResize();
    undoTop();
    undoTop = () => {};
    if (closeTicket) closeTicket();
    const s = store.get();
    root.innerHTML = s.layout === 'phone' ? phoneHtml(s) : desktopHtml(s);
    undoSlots = mountSlots(root, ctx, (el) => !el.closest('[data-panel]') && !el.closest('[data-topr]'));
    const top = root.querySelector('[data-topr]');
    if (top) undoTop = mountSlots(top, ctx);
    const panel = root.querySelector('[data-panel]');
    undoPanel = panel ? mountSlots(panel, ctx) : () => {};
    if (s.layout === 'desktop') undoResize = initResize(root.querySelector('#t2main'), store);
    status(s.conn);
    tickClock();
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
    root.querySelectorAll('.t2-ptabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    if (panel.dataset.panel === tab) return;
    undoPanel();
    panel.dataset.panel = tab;
    panel.innerHTML = '<section data-mount="' + tab + '" data-variant="phone"></section>';
    undoPanel = mountSlots(panel, ctx);
  }

  function openTicket(side, extra = {}) {
    if (!store.get().session.signedIn) { ctx.signIn(); return; }
    store.set({ ticketSide: side });
    if (closeTicket) closeTicket();
    closeTicket = ctx.sheet({ title: store.get().market, mount: 'ticket', opts: { side, ...extra }, onClose: () => { closeTicket = null; } });
  }

  function moreMenu() {
    const s = store.get();
    ctx.sheet({
      title: 'More',
      mount: (el, c, opts) => {
        el.innerHTML = '<div class="t2-menu"><button data-m="info">Market Info</button><button data-m="theme">Switch To ' + (s.theme === 'light' ? 'Dark' : 'Light') + ' Theme</button><button data-m="account">Account And Rules</button><button data-m="portfolio">Portfolio</button></div>';
        const offM = on(el, 'click', '[data-m]', (e, b) => {
          opts.close();
          if (b.dataset.m === 'theme') store.set({ theme: s.theme === 'light' ? 'dark' : 'light' });
          if (b.dataset.m === 'info') store.set({ phoneTab: 'market-info' });
          if (b.dataset.m === 'account' || b.dataset.m === 'portfolio') ctx.router.go(b.dataset.m);
        });
        return offM;
      }
    });
  }

  const off = [
    on(root, 'click', '[data-act="theme"]', () => store.set({ theme: store.get().theme === 'light' ? 'dark' : 'light' })),
    on(root, 'click', '[data-act="theme-set"]', (e, b) => store.set({ theme: b.dataset.v })),
    on(root, 'click', '[data-act="signin"]', () => ctx.signIn()),
    on(root, 'click', '[data-act="more"]', moreMenu),
    on(root, 'click', '.t2-ptabs [data-tab]', (e, b) => store.set({ phoneTab: b.dataset.tab })),
    on(root, 'click', '[data-inert]', (e) => { e.preventDefault(); ctx.toast({ title: 'Not Linked In The Preview', body: 'On the live site this opens your FundedSky dashboard.' }); }),
    on(root, 'click', '[data-act="ticket"]', (e, b) => openTicket(b.dataset.side)),
    store.watch(['layout', 'screen'], render),
    store.watch('session', sessionChanged),
    store.watch('theme', themeButtons),
    store.watch('phoneTab', (s) => { if (s.layout === 'phone' && s.screen === 'trade') swapPanel(s.phoneTab); }),
    store.watch('conn', (s) => status(s.conn)),
    store.watch('market', (s) => {
      const a = root.querySelector('.t2-pnav a[href^="#/trade"]');
      if (a) a.setAttribute('href', '#/trade/' + encodeURIComponent(s.market));
    }),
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
  render();
  const undoDemo = demo ? mountDemo(ctx) : () => {};

  return () => {
    off.forEach((f) => f());
    removeEventListener('resize', onResize);
    clearInterval(clockTimer);
    undoSlots();
    undoPanel();
    undoResize();
    undoTop();
    undoDemo();
  };
}
