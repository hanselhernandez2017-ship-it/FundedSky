/* The ⋯ menu (phone header, desktop top bar) and the keyboard shortcuts list (spec §10.2, §12). */

import { on } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { navLinks } from './links.js';
import { hasDemo, openDemoSheet } from './demo.js';

const KEYS = [
  [['/'], 'Search Markets'],
  [['A', 'Z'], 'Start Typing A Market Name'],
  [['Ctrl', 'K'], 'Search Markets (⌘ K On Mac)'],
  [['1', '5', 'Enter'], 'Chart Timeframe: 1, 5, 15, 60, 240, 1D'],
  [['Esc'], 'Close The Top Menu, Dialog Or Sheet'],
  [['↑', '↓'], 'Resize The Tables Panel (Focus Its Edge)'],
  [['?'], 'Show This List']
];

const NAV_ICON = { Dashboard: ICON.grid, Accounts: ICON.wallet, Payouts: ICON.payout, Competitions: ICON.cup };

export function openShortcuts(ctx) {
  ctx.sheet({
    title: 'Keyboard Shortcuts',
    body: '<dl class="t2-keys">' + KEYS.map(([k, l]) => '<dt>' + k.map((x) => '<kbd>' + x + '</kbd>').join('') + '</dt><dd>' + l + '</dd>').join('') + '</dl><p class="t2-mnote">No single key ever sends an order.</p>'
  });
}

function item(id, label, icon) {
  return '<button data-m="' + id + '">' + icon + '<span>' + label + '</span></button>';
}

export function openMenu(ctx) {
  const s = ctx.store.get();
  const phone = s.layout === 'phone';
  const other = s.theme === 'light' ? 'Dark' : 'Light';
  const html = phone
    ? item('info', 'Market Info', ICON.info2) + item('land', 'Landscape Chart', ICON.rotate) + item('theme', 'Switch To ' + other + ' Theme', ICON.theme)
    : item('info', 'Market Info', ICON.info2) + navLinks().filter((l) => !l.current).map((l) => '<a href="' + l.href + '"' + (l.inert ? ' data-inert="1"' : '') + '>' + NAV_ICON[l.label] + '<span>' + l.label + '</span></a>').join('') + item('keys', 'Keyboard Shortcuts', ICON.keys);
  ctx.sheet({
    title: 'More',
    mount: (el, c, opts) => {
      el.innerHTML = '<div class="t2-menu">' + html + (hasDemo(ctx) ? item('demo', 'Demo States (Preview)', ICON.flask) : '') + '</div>';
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
          if (m === 'demo') openDemoSheet(ctx);
        })
      ];
      return () => offs.forEach((f) => f());
    }
  });
}
