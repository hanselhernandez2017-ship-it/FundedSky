/* AREA: markets. Header strip / phone sticky bar and price block (header.js), market info (info.js), market picker (picker.js, search.js),
   favourite star and wording (shared.js), tooltips (tip.js), watchlist (watchlist.js), price alerts (alerts.js, alertui.js). Spec §3.3, §9, §10.2.
   Selecting a market: ctx.router.go('trade', id). The watchlist is the starred markets: store key 'favs' (saved). Star is --sky, never gold. */

import { mountHeader, mountPrice } from './header.js';
import { mountInfo } from './info.js';
import { mountPicker } from './picker.js';
import { mountWatchlist } from './watchlist.js';
import { startAlerts } from './alerts.js';
import { mountAlerts } from './alertui.js';

/* The alert watcher starts with the app, not with a screen: a phone can open straight on Portfolio, where no markets part
   mounts. main.js sets window.__T2 (ctx) before it mounts the shell; any markets mount also starts it. */
const boot = setInterval(() => { if (window.__T2) { clearInterval(boot); startAlerts(window.__T2); } }, 200);
const watched = (mount) => (el, ctx, opts) => { startAlerts(ctx); return mount(el, ctx, opts); };

export const MOUNTS = {
  'market-header': watched(mountHeader), 'market-price': watched(mountPrice), 'market-info': watched(mountInfo), 'market-picker': watched(mountPicker),
  watchlist: watched(mountWatchlist), alerts: watched(mountAlerts)
};
