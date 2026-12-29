/* Hash router, so the single-file build works from any address (a private link, a file share) with no server routes.
     #/trade/BTC-USD    trade screen on a market (desktop shows only this screen)
     #/markets          phone: market list
     #/portfolio        the Portfolio; also #/portfolio/analytics, /analytics/performance, /trades and /orders, with
                        ?range=7|30 (analytics range) and ?acct= (picks that account, then leaves the address)
     #/account          phone: account, rules and settings
   An unknown market id falls back to the default market; an old id of a market (aliasOf: AAPL-PERP -> XYZ-AAPL-PERP) opens it.
   The router writes screen and market into the store. */

export const SCREENS = ['trade', 'markets', 'portfolio', 'account'];

/* the Portfolio's place from the address parts and query */
export function folioOf(parts, query) {
  const section = ['trades', 'orders'].includes(parts[1]) ? parts[1] : 'analytics';
  const range = query.get('range');
  return { section, tab: section === 'analytics' && parts[2] === 'performance' ? 'performance' : 'overview', range: range === '7' || range === '30' ? range : 'all' };
}
export const folioHash = (f) => '#/portfolio/' + f.section + (f.section === 'analytics' && f.tab === 'performance' ? '/performance' : '') + (f.range !== 'all' ? '?range=' + f.range : '');

export function parseHash(hash, knownMarket, fallbackMarket, aliasOf) {
  const [path, search] = String(hash || '').split('?');
  const query = new URLSearchParams(search || '');
  const parts = path.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const screen = SCREENS.includes(parts[0]) ? parts[0] : 'trade';
  const m0 = parts[0] === 'trade' && parts[1] ? parts[1].toUpperCase() : null;
  const m = m0 && aliasOf ? aliasOf(m0) : m0;
  return { screen, market: m && knownMarket(m) ? m : null, fallbackMarket, renamed: !!m0 && m !== m0, folio: folioOf(parts, query), acct: screen === 'portfolio' ? query.get('acct') : null };
}

export function createRouter(store, { knownMarket, defaultMarket, aliasOf, pickAccount }) {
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
    const patch = { screen: r.screen, market, folio: r.folio };
    if (r.acct) {
      const id = pickAccount ? pickAccount(r.acct) : null;
      if (id) patch.accountId = id;
      /* signed out it stays, for the way back from the sign-in page */
      if (store.get().session.signedIn) { try { history.replaceState(history.state, '', folioHash(r.folio)); } catch (e) { /* a frame with no address */ } }
    }
    store.set(patch);
  }
  /* a section, view or range of the Portfolio: the same history entry, so Back still leaves the Portfolio */
  function folio(change) {
    const next = { ...store.get().folio, ...change };
    try { history.replaceState(history.state, '', folioHash(next)); } catch (e) { /* a frame with no address */ }
    store.set({ folio: next });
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
  return { go, apply, folio };
}
