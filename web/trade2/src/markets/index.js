/* AREA: markets. Header strip / phone sticky bar and price block (header.js), market info (info.js), market picker (picker.js, search.js),
   favourite star and wording (shared.js), tooltips (tip.js). Spec §3.3, §9, §10.2.
   Selecting a market: ctx.router.go('trade', id). Favourites: store key 'favs' (saved). Star is --sky, never gold. */

import { mountHeader, mountPrice } from './header.js';
import { mountInfo } from './info.js';
import { mountPicker } from './picker.js';

export const MOUNTS = { 'market-header': mountHeader, 'market-price': mountPrice, 'market-info': mountInfo, 'market-picker': mountPicker };
