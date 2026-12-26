/* Hash router, so the single-file build works from any address (a private link, a file share) with no server routes.
     #/trade/BTC-USD    trade screen on a market (desktop shows only this screen)
     #/markets          phone: market list
     #/portfolio        phone: positions, orders and history for all markets
     #/account          phone: account, rules and settings
   An unknown market id falls back to the default market. The router writes screen and market into the store. */

export const SCREENS = ['trade', 'markets', 'portfolio', 'account'];

export function parseHash(hash, knownMarket, fallbackMarket) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const screen = SCREENS.includes(parts[0]) ? parts[0] : 'trade';
  const m = parts[0] === 'trade' && parts[1] ? parts[1].toUpperCase() : null;
  return { screen, market: m && knownMarket(m) ? m : null, fallbackMarket };
}

export function createRouter(store, { knownMarket, defaultMarket }) {
  function apply() {
    const r = parseHash(location.hash, knownMarket, defaultMarket);
    const market = r.market || store.get().market || defaultMarket;
    store.set({ screen: r.screen, market });
  }
  function go(screen, market) {
    const m = market || store.get().market || defaultMarket;
    const next = screen === 'trade' ? '#/trade/' + encodeURIComponent(m) : '#/' + screen;
    if (market) store.set({ market });
    if (location.hash !== next) location.hash = next;
    else apply();
  }
  addEventListener('hashchange', apply);
  apply();
  return { go, apply };
}
