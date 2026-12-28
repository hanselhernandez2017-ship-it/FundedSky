/* Hash router, so the single-file build works from any address (a private link, a file share) with no server routes.
     #/trade/BTC-USD    trade screen on a market (desktop shows only this screen)
     #/markets          phone: market list
     #/portfolio        phone: positions, orders and history for all markets
     #/account          phone: account, rules and settings
   An unknown market id falls back to the default market; an old id of a market (aliasOf: AAPL-PERP -> XYZ-AAPL-PERP) opens it.
   The router writes screen and market into the store. */

export const SCREENS = ['trade', 'markets', 'portfolio', 'account'];

export function parseHash(hash, knownMarket, fallbackMarket, aliasOf) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const screen = SCREENS.includes(parts[0]) ? parts[0] : 'trade';
  const m0 = parts[0] === 'trade' && parts[1] ? parts[1].toUpperCase() : null;
  const m = m0 && aliasOf ? aliasOf(m0) : m0;
  return { screen, market: m && knownMarket(m) ? m : null, fallbackMarket, renamed: !!m0 && m !== m0 };
}

export function createRouter(store, { knownMarket, defaultMarket, aliasOf }) {
  const first = store.get().market || defaultMarket;
  /* the first history entry gets its market in the address, so Back to it brings that market again */
  const start = parseHash(location.hash, knownMarket, defaultMarket, aliasOf);
  if (start.screen === 'trade' && !start.market) {
    try { history.replaceState(history.state, '', '#/trade/' + encodeURIComponent(first)); } catch (e) { /* a frame with no address */ }
  }
  function apply() {
    const r = parseHash(location.hash, knownMarket, defaultMarket, aliasOf);
    /* no hash at all: that is the entry the app was opened on */
    const market = r.market || (location.hash ? store.get().market : first) || defaultMarket;
    /* an old id in the address becomes the current one (same history entry) */
    if (r.market && r.renamed) { try { history.replaceState(history.state, '', '#/trade/' + encodeURIComponent(r.market)); } catch (e) { /* a frame with no address */ } }
    store.set({ screen: r.screen, market });
  }
  function go(screen, market) {
    const m = market || store.get().market || defaultMarket;
    const next = screen === 'trade' ? '#/trade/' + encodeURIComponent(m) : '#/' + screen;
    if (market) store.set({ market });
    /* from inside an open sheet (its own history entry, see shell/sheet.js), replace that entry instead of adding one */
    if (location.hash !== next && history.state && history.state.t2sheet) location.replace(next);
    else if (location.hash !== next) location.hash = next;
    else apply();
  }
  addEventListener('hashchange', apply);
  apply();
  return { go, apply };
}
