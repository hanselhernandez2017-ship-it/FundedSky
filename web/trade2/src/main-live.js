/* SkyX v2: the live entry (trade.<base>, built by scripts/build-trade2.js --live). The engine is the live adapter
   (nothing on window can replace it); there is no mock and there are no demo states here, and the build fails if either gets in.

   Addresses:
     /BTC-PERP        opens on that market (also /trade/BTC-PERP); becomes #/trade/BTC-PERP before the router starts
     ?acct=T123       selects that account (emails use it); ?account= works too; a FundedSky id (FS-25K-1234) also works
     ?theme=, ?layout= as in the preview */

import { boot } from './boot.js';
import { createLiveEngine } from './engine/live/index.js';

/* the disclosure from the old platform page (web/trade/trade.js), word for word, for accounts on our own engine; an account on the
   trading engine (html.t2-pte, set by boot.js for the selected account) shows the engine's own line instead (its fills are not ours) */
const disclosure = (delayMs) => '<span class="t2-disc-fs">Simulated trading: no real money and no orders on any exchange. Fills use live public market data, with slippage modelled on the order book: orders that take liquidity fill on the book about '
  + delayMs / 1000 + ' s after you place them, and size you took in the last few seconds is not offered to you again.</span>'
  + '<span class="t2-disc-pte">Simulated trading on our trading engine partner: no real money and no orders on any exchange. Fills follow its order book.</span>'
  + ' Charts by <a href="https://www.tradingview.com/" rel="noopener">TradingView</a> Lightweight Charts™ (<a href="/static/lwc-LICENSE.txt">Licence</a>).';

boot((q) => {
  const prefix = /^\/trade(\/|$)/.test(location.pathname) ? '/trade/' : '/';
  const path = location.pathname.match(/\/([A-Z0-9]+(?:-[A-Z0-9]+){1,2})\/?$/);
  if (path) history.replaceState(history.state, '', (prefix === '/' ? '/' : '/trade') + location.search + (location.hash || '#/trade/' + path[1]));
  const raw = q.get('account') || q.get('acct');
  const accountQ = raw && /^\d+$/.test(raw) ? 'T' + raw : raw;
  /* a FundedSky id (FS-25K-1234) is matched once the account list is read (boot.js) */
  const engine = createLiveEngine({ defaultAccountId: /^T\d+$/i.test(accountQ || '') ? accountQ : null, defaultMarket: path ? path[1] : null });
  document.documentElement.classList.add('t2-live');
  return {
    engine,
    accountQ,
    favs: ['BTC-PERP', 'ETH-PERP', 'SOL-PERP'],
    pruneFavs: true,
    extra: {
      disclosure: disclosure(engine.info.execDelayMs || 300),
      /* null for an engine account: the old platform cannot trade it (the server would open this page again) */
      oldPlatformUrl: () => {
        const s = window.__T2.store.get();
        const cur = (s.accounts || []).find((a) => a.id === s.accountId);
        if (cur && cur.engine === 'pte') return null;
        const acct = String(s.accountId || '').replace(/^T/, '');
        return prefix + encodeURIComponent(s.market) + '?v=1' + (acct ? '&acct=' + encodeURIComponent(acct) : '');
      }
    }
  };
}, () => (document.documentElement.dataset.fsEngine === '1'
  /* served for an engine account (server/index.js marks the page): the old platform would only send it back here */
  ? 'SkyX could not start. <a href="">Try Again</a> or <a href="' + location.protocol + '//' + location.host.replace(/^trade\./, 'app.') + '/">Open Dashboard</a>'
  : 'SkyX could not start. <a href="">Try Again</a> or <a href="?v=1">Use The Old Platform</a>'));
