/* The live engine adapter (contract: ../adapter.js, ENGINE.md) on the real FundedSky Trade server: market data (channels.js) and
   the trader's accounts and actions (actions.js), over ONE stream (stream.js). No mock imports, and no `debug`.

   createLiveEngine({ defaultAccountId, defaultMarket })   defaultAccountId 'T123' (from ?acct=); without it the server's pick
                                                           (the newest active evaluation or funded account, else Practice). */
import { createStream } from './stream.js';
import { createMarketData } from './channels.js';
import { createAccountData } from './actions.js';
import { toId, serverId } from './accounts.js';
import { get, query } from './http.js';

export function createLiveEngine(opts = {}) {
  const stream = createStream();
  const data = createMarketData(stream);
  const sessionSubs = new Set();
  let session = null;
  let booting = null;

  const toSession = (me) => ({ signedIn: !!(me && me.canTrade !== false), user: me ? { initials: String(me.first || '').slice(0, 2).toUpperCase() || 'FS', name: me.first || 'Trader' } : null });
  async function getSession() {
    if (session) return session;
    if (!booting) {
      booting = get('/api/trade/boot' + query({ acct: serverId(opts.defaultAccountId) })).then((b) => {
        session = toSession(b.me);
        engine.info.links = b.links || null;
        if (b.account && b.account.acct && !b.acctNotFound && !engine.info.defaultAccountId) engine.info.defaultAccountId = toId(b.account.acct.id);
        if (session.signedIn) acc.seed(b);
        return session;
      }).finally(() => { booting = null; });
    }
    return booting;
  }
  const signedIn = async () => (await getSession()).signedIn;
  const acc = createAccountData(stream, { signedIn });

  stream.on('signedout', () => {
    session = toSession(null);
    stream.setAccount(null);
    acc.clear();
    for (const cb of sessionSubs) cb(session);
  });

  const engine = {
    /* simulated: false. In the UI it means "the preview's sample data" (Sample tags, no sign-in redirect, "Simulated Prices"):
       prices here are live. The accounts are simulated, which the page's disclosure line says. */
    info: { name: 'FundedSky Trade', version: '2.0', simulated: false, simulatedAccounts: true, defaultAccountId: opts.defaultAccountId || null, defaultMarket: opts.defaultMarket || 'BTC-PERP' },
    /* what the engine does today: no stop entries, IOC / Post Only or isolated margin, so the ticket and sheets hide them */
    capabilities: { orderTypes: ['market', 'limit'], tif: ['gtc'], marginModes: ['cross'], triggerRefs: ['mark'], positionTpSl: true, orderTpSl: true, modifyOrder: true, reduceOnly: true, timeframes: ['1m', '5m', '15m', '1h', '4h', '1d'], maxBookDepth: 20, fundingIntervalH: 1 },

    async connect() {
      await Promise.all([data.start(), getSession().catch((e) => console.warn('[live]', e.message))]);
      /* the Portfolio chart uses getEquityHistory only when the server has the route */
      if (!(await acc.hasEquityRoute())) delete engine.getEquityHistory;
    },
    disconnect: () => data.stop(),
    getStatus: data.getStatus,
    getSession,
    subscribe(channel, params, cb) {
      if (typeof params === 'function') {
        cb = params;
        params = {};
      }
      if (channel === 'session') {
        sessionSubs.add(cb);
        getSession().then((s) => { if (sessionSubs.has(cb)) cb(s); }).catch((e) => console.warn('[live]', e.message));
        return () => sessionSubs.delete(cb);
      }
      if (channel === 'accounts' || channel === 'account' || channel === 'events') return acc.subscribe(channel, params || {}, cb);
      return data.subscribe(channel, params || {}, cb);
    },
    getMarkets: data.getMarkets,
    getTickers: data.getTickers,
    getTicker: data.getTicker,
    getCandles: data.getCandles,
    getBook: data.getBook,
    getTrades: data.getTrades,

    getAccounts: acc.getAccounts,
    getAccount: acc.getAccount,
    getPositions: acc.getPositions,
    getOpenOrders: acc.getOpenOrders,
    getOrderHistory: acc.getOrderHistory,
    getFills: acc.getFills,
    getFundingHistory: acc.getFundingHistory,
    placeOrder: acc.placeOrder,
    cancelOrder: acc.cancelOrder,
    cancelAll: acc.cancelAll,
    modifyOrder: acc.modifyOrder,
    closePosition: acc.closePosition,
    closeAll: acc.closeAll,
    getLeverage: acc.getLeverage,
    setLeverage: acc.setLeverage,
    setPositionTpSl: acc.setPositionTpSl,
    resetPractice: acc.resetPractice,
    getEquityHistory: acc.getEquityHistory
  };
  return engine;
}
