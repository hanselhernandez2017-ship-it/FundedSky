/* The ⋯ menu (phone header, desktop top bar) and the keyboard shortcuts list (spec §10.2, §12). */

import { esc, on } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { navLinks } from './links.js';
import { openTradingSettings } from './settings.js';
import { oneClickOn } from '../ticket/confirm.js';

const KEYS = [
  [['/'], 'Search Markets'],
  [['A', 'Z'], 'Start Typing A Market Name'],
  [['Ctrl', 'K'], 'Search Markets (⌘ K On Mac)'],
  [['1', '5', 'Enter'], 'Chart Timeframe: 1, 5, 15, 60, 240, 1D'],
  [['Esc'], 'Close The Top Menu, Dialog Or Sheet'],
  [['↑', '↓'], 'Resize The Tables Panel (Focus Its Edge)'],
  [['?'], 'Show This List']
];

const TRADE_KEYS = [
  [['Shift', 'B'], 'Buy At Market, At The Ticket Size'],
  [['Shift', 'S'], 'Sell At Market, At The Ticket Size'],
  [['Shift', 'C'], 'Close This Market\u2019s Position'],
  [['Shift', 'X'], 'Cancel All Orders On This Market'],
  [['Shift', 'Alt', 'X'], 'Close All Positions (Always Asks)']
];
const keyList = (list) => '<dl class="t2-keys">' + list.map(([k, l]) => '<dt>' + k.map((x) => '<kbd>' + x + '</kbd>').join('') + '</dt><dd>' + l + '</dd>').join('') + '</dl>';

const NAV_ICON = { Dashboard: ICON.grid, Accounts: ICON.wallet, Payouts: ICON.payout, Competitions: ICON.cup };

export function openShortcuts(ctx) {
  const p = ctx.store.get().prefs || {};
  const note = !p.tradeKeys ? 'Trading Hotkeys are off. Turn them on in Trading Settings.' : oneClickOn(ctx) ? 'One-Click Trading is on: hotkeys send at once, except Close All and orders that need a check.' : 'Hotkeys ask you to confirm before anything is sent.';
  ctx.sheet({
    title: 'Keyboard Shortcuts',
    body: keyList(KEYS) + '<h3 class="t2-keyh">Trading Hotkeys</h3><p class="t2-mnote">' + note + '</p>' + keyList(TRADE_KEYS) + '<p class="t2-mnote">No single key ever sends an order.</p>'
  });
}

function item(id, label, icon) {
  return '<button data-m="' + id + '">' + icon + '<span>' + label + '</span></button>';
}

export function openMenu(ctx) {
  const s = ctx.store.get();
  const phone = s.layout === 'phone';
  const other = s.theme === 'light' ? 'Dark' : 'Light';
  /* the top bar has its own links while there is room for them */
  const links = matchMedia('(max-width:1180px)').matches ? navLinks().filter((l) => !l.current) : [];
  const trading = item('trading', 'Trading Settings', ICON.sliders);
  const html = phone
    ? item('info', 'Market Info', ICON.info2) + item('land', 'Landscape Chart', ICON.rotate) + item('theme', 'Switch To ' + other + ' Theme', ICON.theme) + trading
    : item('info', 'Market Info', ICON.info2) + trading + links.map((l) => '<a href="' + l.href + '"' + (l.inert ? ' data-inert="1"' : '') + '>' + NAV_ICON[l.label] + '<span>' + l.label + '</span></a>').join('') + item('keys', 'Keyboard Shortcuts', ICON.keys);
  /* only the live platform has an old one to go back to (main-live.js) */
  const oldUrl = ctx.oldPlatformUrl ? ctx.oldPlatformUrl() : null;
  const old = oldUrl ? '<a href="' + esc(oldUrl) + '">' + ICON.chevl + '<span>Use The Old Platform</span></a>' : '';
  ctx.sheet({
    title: 'More',
    mount: (el, c, opts) => {
      el.innerHTML = '<div class="t2-menu">' + html + old + (ctx.demo && ctx.demo.has(ctx) ? item('demo', 'Demo States (Preview)', ICON.flask) : '') + '</div>';
      const offs = [
        on(el, 'click', '[data-inert]', (e) => { e.preventDefault(); ctx.toast({ title: 'Not Linked In The Preview', body: 'On the live site this opens your FundedSky dashboard.' }); }),
        on(el, 'click', '[data-m]', (e, b) => {
          const m = b.dataset.m;
          opts.close();
          if (m === 'theme') ctx.store.set({ theme: s.theme === 'light' ? 'dark' : 'light' });
          if (m === 'info' && phone) { ctx.store.set({ phoneTab: 'market-info' }); ctx.router.go('trade'); }
          if (m === 'info' && !phone) ctx.sheet({ title: 'Market Info', mount: 'market-info' });
          if (m === 'land') { ctx.store.set({ phoneTab: 'chart' }); ctx.router.go('trade'); ctx.store.set({ landscape: true }); }
          if (m === 'keys') openShortcuts(ctx);
          if (m === 'trading') openTradingSettings(ctx);
          if (m === 'demo' && ctx.demo) ctx.demo.open(ctx);
        })
      ];
      return () => offs.forEach((f) => f());
    }
  });
}
