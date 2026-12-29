/* The shell: page frame and the slots every area mounts into (spec §3, §10). It owns the layout switch, the top bar, the theme
   switch, the phone screens, tabs, Buy / Sell bar and bottom navigation, the tables splitter, the footer and the demo switcher.
   It never draws trading content: that is the areas' job (chart, book, ticket, tables, markets, accounts).

   Layouts (store.layout): 'desktop' >= 768 (768-1023 is the tablet stack: same DOM, CSS stacks it), 'phone' < 768 and any
   touch phone turned sideways (so rotating never rebuilds the screen).
   Optional slots (only drawn when an area registers the mount): watchlist (desktop, left of the chart; panes.wl 'c' collapses
   it to a 36px rail; under 1100px it is hidden and the star in the top bar shows it over the chart) and rulemeter (desktop strip
   above the market header; phone second line of the sticky header; landscape pill, land.js). An empty or [hidden] rulemeter
   slot takes no room.
   Desktop slots: account-switcher, rule-banner, market-header, chart, book-column, tables, ticket, rules-card.
   Phone, Trade screen: account-switcher as the top bar (in landscape a chip in the header instead), market-header, rule-banner, market-price, chart | book | trades |
   market-info (one tab at a time), tables. The rules show in the rulemeter line of the sticky header (the older rules-strip
   band under the chart repeated it and is no longer drawn). Buy / Sell is the only bar at the bottom: there is no bottom menu.
   Markets screen (from the market button): market-picker. Portfolio (from "Portfolio" beside the positions tabs):
   account-switcher, portfolio-summary, tables. Account (account.js): a sheet from the chip, and #/account. The ticket opens
   in a bottom sheet from Buy / Sell.
   Other parts: land.js (landscape chart), menu.js (⋯ menu), keys.js (shortcuts), portfolio.js (equity curve and gauges),
   screens.js (phone screen details), surface.css (depth, states and motion). */

import { mountSlots } from '../core/mounts.js';
import { on, setText, esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { timeUtc, pairName } from '../core/format.js';
import { chooseTheme } from '../core/theme.js';
import { inFrame } from '../core/env.js';
import { initResize } from './resize.js';
import { navLinks, siteBase } from './links.js';
import { openMenu } from './menu.js';
import { initKeys } from './keys.js';
import { statusHtml, initStatus } from './statusbar.js';
import { initLandscape, HANDHELD_LAND } from './land.js';
import { initPortfolio } from './portfolio.js';
import { initMiniPrice } from './screens.js';
import { chipHtml, initChip, openAccount, mountAccount } from './account.js';
import { initNotify } from './notify-ui.js';
import { initTour } from './tour.js';
import { setOneClick } from '../ticket/confirm.js';

export const PHONE_MAX = 767;

/* the SkyX logo (owner, Dec 28 2026): the Glass X tile alone, no wordmark text (shell.css .logo) */
const LOGO = '<a class="logo" href="#/trade" aria-label="SkyX, trade"><img class="skx" src="/static/x-word-48.png?v=2" srcset="/static/x-word-48.png?v=2 1x, /static/x-word-72.png?v=2 2x, /static/x-word-96.png?v=2 3x" alt=""></a>';
const FOOT = 'Simulated Trading: No Real Money And No Orders On Any Exchange';
function themeBtn(theme) {
  const next = theme === 'light' ? 'dark' : 'light';
  return '<button class="t2-ib" data-act="theme" aria-label="Switch to ' + next + ' theme" title="Switch To ' + (next === 'light' ? 'Light' : 'Dark') + ' Theme">' + (theme === 'light' ? ICON.moon : ICON.sun) + '</button>';
}

/* the quick Hide P&L Values switch (also Ctrl+H and Trading Settings) */
function eyeBtn(prefs) {
  const off = !!(prefs && prefs.hidePnl);
  const label = off ? 'Show P&L Values' : 'Hide P&L Values';
  return '<button type="button" class="t2-ib t2-eye" data-act="eye" aria-pressed="' + off + '" aria-label="' + label + '" title="' + label + '">' + (off ? ICON.eyeOff : ICON.eye) + '</button>';
}

function topRight(s) {
  const more = '<button class="t2-ib" data-act="more" aria-label="More" title="More">' + ICON.dots + '</button>';
  if (!s.session.signedIn) {
    const co = siteBase('checkout');
    return '<a class="btn sm t2-get" href="' + (co || '#') + '"' + (co ? '' : ' data-inert="1"') + '>Get An Account</a><button class="btn sm pri" data-act="signin">Sign In</button>' + themeBtn(s.theme) + more;
  }
  const app = siteBase('app');
  return '<div data-mount="copy-chip" hidden></div><div data-mount="account-switcher"></div><a class="t2-ib" href="' + (app ? app + '/?notifications=1' : '#') + '"' + (app ? '' : ' data-inert="1"') + ' aria-label="Notifications" title="Notifications">' + ICON.bell + '</a>' + eyeBtn(s.prefs) + themeBtn(s.theme)
    + more
    + '<span class="t2-av" aria-hidden="true">' + esc((s.session.user && s.session.user.initials) || '') + '</span>';
}

const WATCH_NARROW = '(max-width: 1099px)';
/* below this the watchlist starts as its rail, so the chart keeps its width */
const WATCH_ROOMY = '(min-width: 1280px)';
const ruleMeter = (variant) => '<div class="t2-rm" data-mount="rulemeter"' + (variant ? ' data-variant="' + variant + '"' : '') + '></div>';
/* the area's mount draws the list, its header, and the narrow rail when panes.wl is 'c'; the shell only sizes the column */
const watchlistHtml = () => '<aside class="t2-p t2-wl" id="t2wl" aria-label="Watchlist"><div class="t2-wlb" data-mount="watchlist"></div></aside>';

function desktopHtml(s, demo, sample, has, disclosure) {
  const folio = s.screen === 'portfolio';
  const current = folio ? ' aria-current="page"' : '';
  const links = navLinks().map((l) => '<a href="' + l.href + '"' + (l.current && !folio ? ' aria-current="page"' : '') + (l.inert ? ' data-inert="1"' : '') + '>' + l.label + '</a>');
  links.splice(1, 0, '<a href="#/portfolio"' + current + '>Portfolio</a>');
  const nav = links.join('');
  /* shown at the widths that hide the navigation */
  const wallet = '<a class="t2-ib pf-btn" href="#/portfolio" title="Portfolio" aria-label="Portfolio"' + current + '>' + ICON.wallet + '</a>';
  return '<div class="t2" data-layout="desktop">'
    + '<header class="t2-top">' + LOGO + (has.wl ? '<button type="button" class="t2-ib t2-wlbtn" data-act="wl" aria-controls="t2wl" aria-label="Watchlist" title="Watchlist">' + ICON.star + '</button>' : '') + wallet + '<nav class="t2-nav" aria-label="FundedSky">' + nav + '</nav><div class="t2-topr" data-topr>' + topRight(s) + '</div></header>'
    + '<main class="t2-main' + (has.wl ? ' has-wl' : '') + '" id="t2main">'
    + '<div class="t2-bannerslot" data-mount="rule-banner"></div>'
    + (has.rm ? ruleMeter('') : '')
    + '<section class="t2-p t2-hdr" data-mount="market-header" aria-label="Market"></section>'
    + (has.wl ? watchlistHtml() : '')
    + '<section class="t2-p t2-chart" data-mount="chart" aria-label="Chart"></section>'
    + '<section class="t2-p t2-book" data-mount="book-column" aria-label="Order book and trades"></section>'
    + '<section class="t2-p t2-tables" data-mount="tables" aria-label="Positions and orders"></section>'
    + '<aside class="t2-side" aria-label="Order ticket and rules"><div class="t2-p t2-ticket" data-mount="ticket"></div><div class="t2-p t2-rules" data-mount="rules-card"></div></aside>'
    + '<div class="t2-hdl" data-resize="tbh" role="separator" aria-orientation="horizontal" aria-label="Resize the tables panel" tabindex="0"></div>'
    + '</main>'
    + '<footer class="t2-foot"><span class="t2-conn" data-conn><i></i><b>Connecting</b></span>' + statusHtml(has.ping) + (demo ? '<button class="t2-demob" data-act="demo">Demo States</button>' : '') + '<span>' + (disclosure || FOOT) + '</span>'
    + '<span class="t2-footr">' + (sample ? '<span>Sample Data</span>' : '') + '<span class="fig" data-clock></span></span></footer>'
    + '</div>';
}

const PHONE_TABS = [['chart', 'Chart'], ['book', 'Book'], ['trades', 'Trades'], ['market-info', 'Info']];
function backHead(title) {
  return '<header class="t2-phead"><button type="button" class="t2-back" data-act="back" aria-label="Back to Trade">' + ICON.chevl + '<span>Trade</span></button><h1>' + title + '</h1></header>';
}

function phoneScreen(s, has, disclosure) {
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
  return '<header class="t2-phd"><div class="t2-abar" data-mount="account-switcher" data-variant="bar"></div><div class="t2-phm" data-mount="market-header" data-variant="phone"></div>'
    + '<span class="t2-mini" aria-hidden="true"><b class="fig" data-mini="p"></b><i class="fig" data-mini="c"></i></span>'
    + (inn ? eyeBtn(s.prefs) + chipHtml() : '<button class="btn sm pri t2-signin" data-act="signin">Sign In</button>')
    + '<button class="t2-ib t2-more" data-act="more" aria-label="More: market info, landscape chart, theme" title="More">' + ICON.dots + '</button>' + (has.rm && inn ? ruleMeter('phone') : '') + '</header>'
    + '<div class="t2-pscroll t2-trade">'
    + '<div data-mount="copy-chip" data-variant="phone" hidden></div>'
    + '<div class="t2-inset" data-mount="rule-banner" data-variant="phone"></div>'
    + '<section class="t2-pprice" data-mount="market-price" aria-label="Price"></section>'
    + '<div class="t2-pbox"><div class="t2-ptabs"><div role="tablist" aria-label="Market views">' + PHONE_TABS.map(([k, l]) => '<button role="tab" data-tab="' + k + '" aria-selected="' + (k === tab) + '" tabindex="' + (k === tab ? 0 : -1) + '">' + l + '</button>').join('') + '<i class="t2-ink" aria-hidden="true"></i></div>'
    + '<button class="t2-ib t2-rot" data-act="land" aria-label="Landscape chart" title="Landscape Chart"' + (tab === 'chart' ? '' : ' hidden') + '>' + ICON.rotate + '</button></div>'
    + '<div class="t2-ppanel" role="tabpanel" data-panel="' + tab + '"><section data-mount="' + tab + '" data-variant="phone"></section></div></div>'
    + '<section class="t2-card" data-mount="tables" data-variant="phone"></section>'
    + '<p class="t2-pnote">' + (disclosure || FOOT + '. Sample data.') + '</p></div>';
}

function phoneHtml(s, has, disclosure) {
  return '<div class="t2" data-layout="phone" data-screen="' + s.screen + '">'
    + '<main class="t2-screen" id="t2screen">' + phoneScreen(s, has, disclosure) + '</main>'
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
  let tour = null;
  const has = { wl: ctx.mounts.has('watchlist'), rm: ctx.mounts.has('rulemeter'), ping: !!ctx.engine.ping };
  let statusBar = null;
  /* under 1100px the watchlist is shown over the chart until something else is pressed; not saved */
  let wlOpen = false;
  const narrow = matchMedia(WATCH_NARROW);
  const roomy = matchMedia(WATCH_ROOMY);
  let ownPane = false;
  /* panes.wlAuto marks a panes.wl the shell chose from the width; the trader's own choice drops the mark and then stays */
  function autoPane(wl) {
    const panes = store.get().panes || {};
    if (panes.wl === wl && panes.wlAuto) return;
    ownPane = true;
    store.set({ panes: { ...panes, wl, wlAuto: true } });
    ownPane = false;
  }
  function defaultPane() {
    const panes = store.get().panes || {};
    if (has.wl && (panes.wl === undefined || panes.wlAuto)) autoPane(roomy.matches ? '' : 'c');
  }
  /* The sticky tabs and the toasts sit under the phone header: --phh is its height. The header grows and shrinks with its
     rows (account bar, rule meter) and with the safe-area padding. A padding change leaves the content box as it was, so the
     observer watches the border box, and scrolling and viewport changes measure again. */
  function headHeight() {
    const head = root.querySelector('.t2-phd');
    const h = head ? head.getBoundingClientRect().height : 0;
    const style = document.documentElement.style;
    if (h && style.getPropertyValue('--phh') !== h + 'px') style.setProperty('--phh', h + 'px');
  }
  const headRo = new ResizeObserver(headHeight);
  let headQueued = false;
  const headLater = () => {
    if (headQueued) return;
    headQueued = true;
    requestAnimationFrame(() => { headQueued = false; headHeight(); });
  };
  const headEvents = [[window, 'scroll'], [window, 'resize'], [window.visualViewport, 'resize']].filter(([t]) => t);
  headEvents.forEach(([t, type]) => t.addEventListener(type, headLater, { passive: true }));

  const wlCollapsed = () => (store.get().panes || {}).wl === 'c';
  function watchlist() {
    const main = root.querySelector('#t2main');
    if (!main || !has.wl) return;
    if (!narrow.matches) wlOpen = false;
    main.classList.toggle('wl-c', wlCollapsed());
    main.classList.toggle('wl-open', wlOpen);
    const b = root.querySelector('.t2-wlbtn');
    if (b) b.setAttribute('aria-expanded', String(wlOpen));
    dispatchEvent(new Event('t2:resize'));
  }
  /* under 1100px: shown over the chart. A list left collapsed is opened, or only its rail would show. */
  function showWatchlist(show) {
    wlOpen = show;
    if (show && wlCollapsed()) autoPane('');
    watchlist();
    if (!show) defaultPane();
  }
  /* the list's own collapse button puts the overlay away */
  function paneChanged(s, prev) {
    if ((s.panes || {}).wl === (prev.panes || {}).wl) return;
    if (wlCollapsed()) wlOpen = false;
    /* pressed in the list itself (not in the overlay, where collapsing only puts it away) */
    if (!ownPane && !narrow.matches && s.panes && s.panes.wlAuto) {
      const panes = { ...s.panes };
      delete panes.wlAuto;
      store.set({ panes });
    }
    watchlist();
  }
  const wlOutside = (e) => { if (wlOpen && !e.target.closest('.t2-wl,.t2-wlbtn,.t2-scrim,.t2-toasts')) showWatchlist(false); };
  const wlEsc = (e) => { if (e.key === 'Escape' && wlOpen && !document.documentElement.classList.contains('t2-locked')) showWatchlist(false); };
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
    wlOpen = false;
    root.innerHTML = s.layout === 'phone' ? phoneHtml(s, has, ctx.disclosure) : desktopHtml(s, demo, !!ctx.engine.info.simulated, has, ctx.disclosure);
    undoSlots = mountSlots(root, ctx, (el) => !el.closest('[data-panel]') && !el.closest('[data-topr]'));
    const top = root.querySelector('[data-topr]');
    if (top) undoTop = mountSlots(top, ctx);
    const panel = root.querySelector('[data-panel]');
    undoPanel = panel ? mountSlots(panel, ctx) : () => {};
    if (s.layout === 'desktop') undoResize = initResize(root.querySelector('#t2main'), store);
    const acct = root.querySelector('[data-account]');
    const undos = [initMiniPrice(root, ctx), initPortfolio(root, ctx), initChip(root, ctx), acct ? mountAccount(acct, ctx) : () => {}];
    undoScreen = () => undos.forEach((f) => f());
    headRo.disconnect();
    const head = root.querySelector('.t2-phd');
    if (head) headRo.observe(head, { box: 'border-box' });
    else document.documentElement.style.removeProperty('--phh');
    watchlist();
    status(s.conn);
    tickClock();
    if (statusBar) statusBar.refresh();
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

  function eyeButtons(s) {
    root.querySelectorAll('[data-act="eye"]').forEach((b) => {
      if (b.getAttribute('aria-pressed') === String(!!s.prefs.hidePnl)) return;
      const held = document.activeElement === b;
      b.insertAdjacentHTML('afterend', eyeBtn(s.prefs));
      const next = b.nextElementSibling;
      b.remove();
      if (held) next.focus();
    });
  }

  /* theme: CSS variables do the work; only the switches change here (canvas areas watch 'theme' themselves) */
  function themeButtons(s) {
    root.querySelectorAll('[data-act="theme"]').forEach((b) => { b.outerHTML = themeBtn(s.theme); });
    root.querySelectorAll('[data-act="theme-set"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === s.theme)));
  }

  function status(c) {
    const el = root.querySelector('[data-conn]');
    if (!el || !c) return;
    const words = { live: ctx.engine.info.simulated ? 'Live · Simulated Prices' : 'Live', connecting: 'Connecting', reconnecting: 'Reconnecting', paused: 'Prices Paused', down: 'Disconnected' };
    el.dataset.state = c.state;
    setText(el.querySelector('b'), words[c.state] || c.state);
  }

  function tickClock() {
    const el = root.querySelector('[data-clock]');
    if (el) setText(el, timeUtc(ctx.now()) + ' UTC');
  }
  const clockTimer = setInterval(tickClock, 1000);

  /* phone: the bottom Buy / Sell are off on an account that cannot trade, for the same reasons as the ticket's button */
  function paintActs() {
    const a = store.get().session.signedIn ? ctx.account() : null;
    const why = !a ? '' : a.status === 'breached' ? 'Trading Stopped' : a.status === 'passed' ? 'Evaluation Passed' : a.status === 'halted' ? 'Trading Paused' : '';
    root.querySelectorAll('.t2-pact button').forEach((b) => {
      b.disabled = !!why;
      b.title = why;
      if (why) b.setAttribute('aria-label', b.textContent + ', ' + why);
      else b.removeAttribute('aria-label');
    });
  }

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
    closeTicket = ctx.sheet({ title: pairName(store.get().market), mount: 'ticket', opts: { side, ...extra }, onClose: () => { closeTicket = null; } });
  }

  const off = [
    on(root, 'click', '[data-act="theme"]', () => chooseTheme(store, store.get().theme === 'light' ? 'dark' : 'light')),
    on(root, 'click', '[data-act="eye"]', () => store.set({ prefs: { ...store.get().prefs, hidePnl: !store.get().prefs.hidePnl } })),
    store.watch('prefs', eyeButtons),
    on(root, 'click', '[data-act="theme-set"]', (e, b) => chooseTheme(store, b.dataset.v)),
    on(root, 'click', '[data-act="signin"]', () => ctx.signIn()),
    on(root, 'click', '[data-act="more"]', () => openMenu(ctx)),
    on(root, 'click', '[data-act="account"]', () => openAccount(ctx)),
    on(root, 'click', '[data-act="wl"]', () => showWatchlist(!wlOpen)),
    store.watch('panes', paneChanged),
    on(root, 'click', '.t2-wl .mk-wgo', () => { if (wlOpen) setTimeout(() => showWatchlist(false), 0); }),
    /* one tap switches the market and puts the list away again */
    store.watch('market', () => { if (wlOpen) showWatchlist(false); }),
    on(root, 'click', '.t2-rot', () => store.set({ landscape: true })),
    on(root, 'click', '[data-act="back"]', () => { if (cameFromTrade) history.back(); else ctx.router.go('trade'); }),
    store.watch('screen', (s, prev) => { cameFromTrade = prev.screen === 'trade'; }),
    on(root, 'click', '[data-act="demo"]', () => { if (ctx.demo) ctx.demo.open(ctx); }),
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
    store.watch(['accounts', 'accountId', 'session', 'layout', 'screen'], paintActs),
    /* One-Click is for one account: switching accounts turns it off (Risk review §2), whichever screen is open */
    store.watch('accountId', (s, prev) => {
      const p = s.prefs || {};
      if (!p.oneClick || p.oneClickAcct === s.accountId) return;
      setOneClick(ctx, false);
      if (prev.accountId) ctx.toast({ title: 'One-Click Turned Off', body: 'You switched accounts. Turn it on again for this account if you want it.' });
    }),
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
  document.addEventListener('pointerdown', wlOutside, true);
  addEventListener('keydown', wlEsc);
  narrow.addEventListener('change', watchlist);
  roomy.addEventListener('change', defaultPane);
  const undoNotify = initNotify(ctx);

  store.set({ layout: layoutNow() });
  document.documentElement.classList.toggle('t2-framed', inFrame);
  flashClass(store.get());
  defaultPane();
  render();
  statusBar = initStatus(root, ctx);
  paintActs();
  land = initLandscape(root, ctx, openTicket);
  land.sync();
  if (ctx.demo) ctx.demo.applyPending(ctx.engine);
  const undoKeys = initKeys(root, ctx);
  tour = initTour(root, ctx, {
    openTicket: (side) => openTicket(side),
    closeTicket: () => { if (closeTicket) closeTicket(); }
  });
  ctx.startTour = () => tour.start();
  ctx.openAccount = () => openAccount(ctx);
  /* iOS shows :active (pressed) states only when something listens for touches */
  const touch = () => {};
  document.addEventListener('touchstart', touch, { passive: true });
  if (document.fonts) document.fonts.ready.then(ink);

  return () => {
    off.forEach((f) => f());
    removeEventListener('resize', onResize);
    clearInterval(clockTimer);
    statusBar.destroy();
    undoSlots();
    undoPanel();
    undoResize();
    undoTop();
    undoScreen();
    land.destroy();
    undoKeys();
    tour.destroy();
    undoNotify();
    headRo.disconnect();
    headEvents.forEach(([t, type]) => t.removeEventListener(type, headLater));
    document.removeEventListener('pointerdown', wlOutside, true);
    removeEventListener('keydown', wlEsc);
    narrow.removeEventListener('change', watchlist);
    roomy.removeEventListener('change', defaultPane);
    document.removeEventListener('touchstart', touch);
  };
}
