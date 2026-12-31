/* The ⋯ menu (phone header, desktop top bar) (spec §10.2). Keyboard Shortcuts is shortcuts.js. */

import { esc, on } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { navLinks } from './links.js';
import { openTradingSettings } from './settings.js';
import { openShortcuts } from './shortcuts.js';
import { chooseTheme } from '../core/theme.js';
import { flattenAll } from './flatten.js';

const NAV_ICON = { Dashboard: ICON.grid, Accounts: ICON.wallet, Payouts: ICON.payout, Competitions: ICON.cup };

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
  const acc = ctx.account();
  const flat = s.session.signedIn ? '<button data-m="flatten" class="t2-mred"' + (acc && acc.status === 'halted' ? ' disabled' : '') + '>' + ICON.close + '<span>Close All</span></button>' : '';
  const html = phone
    ? item('info', 'Market Info', ICON.info2) + item('land', 'Landscape Chart', ICON.rotate) + item('theme', 'Switch To ' + other + ' Theme', ICON.theme) + trading + flat
    : item('info', 'Market Info', ICON.info2) + trading + links.map((l) => '<a href="' + l.href + '"' + (l.inert ? ' data-inert="1"' : '') + '>' + NAV_ICON[l.label] + '<span>' + l.label + '</span></a>').join('') + item('keys', 'Keyboard Shortcuts', ICON.keys) + flat;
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
          /* after the menu has closed, so its history entry is not taken over */
          if (m === 'flatten') setTimeout(() => flattenAll(ctx), 250);
          if (m === 'theme') chooseTheme(ctx.store, s.theme === 'light' ? 'dark' : 'light');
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
