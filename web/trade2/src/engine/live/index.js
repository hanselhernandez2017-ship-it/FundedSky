/* The live engine adapter (contract: ../adapter.js, ENGINE.md) on the real SkyX server: market data (channels.js) and
   the trader's accounts and actions (actions.js), over ONE stream (stream.js). No mock imports, and no `debug`.

   createLiveEngine({ defaultAccountId, defaultMarket })   defaultAccountId 'T123' (from ?acct=); without it the server's pick
                                                           (the newest active evaluation or funded account, else Practice). */
import { createStream } from './stream.js';
import { createMarketData } from './channels.js';
import { createAccountData } from './actions.js';
import { toId, serverId, toCaps, useMarkets } from './accounts.js';
import { api, get, query } from './http.js';
import { createRiskSettings } from './personal.js';
import { createCopyTrading } from './copy.js';

export function createLiveEngine(opts = {}) {
  const stream = createStream();
  const data = createMarketData(stream);
  useMarkets(data.market);
  const sessionSubs = new Set();
  let session = null;
  let booting = null;

  const toSession = (me) => ({ signedIn: !!(me && me.canTrade !== false), user: me ? { initials: String(me.first || '').slice(0, 2).toUpperCase() || 'FS', name: me.first || 'Trader', tid: me.tid } : null });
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
  /* order types, tif, margin modes and leverageChange follow the selected account (actions.js changes this object in place) */
  const capabilities = { ...toCaps(null), triggerRefs: ['mark'], positionTpSl: true, orderTpSl: true, modifyOrder: true, reduceOnly: true, timeframes: ['1m', '5m', '15m', '1h', '4h', '1d'], maxBookDepth: 20, fundingIntervalH: 1 };
  const acc = createAccountData(stream, { signedIn, capabilities });

  stream.on('signedout', () => {
    session = toSession(null);
    stream.setAccount(null);
    acc.clear();
    data.setSource(null);
    for (const cb of sessionSubs) cb(session);
  });

  const engine = {
    /* simulated: false. In the UI it means "the preview's sample data" (Sample tags, no sign-in redirect, "Simulated Prices"):
       prices here are live. The accounts are simulated, which the page's disclosure line says. */
    info: { name: 'SkyX', version: '2.0', simulated: false, simulatedAccounts: true, defaultAccountId: opts.defaultAccountId || null, defaultMarket: opts.defaultMarket || 'BTC-PERP' },
    capabilities,

    async connect() {
      await Promise.all([data.start(), getSession().catch((e) => console.warn('[live]', e.message))]);
      /* the Portfolio chart uses getEquityHistory only when the server has the route */
      if (!(await acc.hasEquityRoute())) delete engine.getEquityHistory;
    },
    disconnect: () => data.stop(),
    getStatus: data.getStatus,
    getSession,
    /* the account on screen: its capabilities, and its engine's markets and charts (see adapter.js) */
    useAccount: (id) => data.setSource(acc.useAccount(serverId(id))),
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
    /* optional (not in METHODS): a market the list leaves out that an account still holds (boot.js ctx.market) */
    getMarket: data.getMarket,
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
    getEquityHistory: acc.getEquityHistory,
    /* optional: Portfolio > Analytics (server/analytics.js), for evaluation, funded and competition accounts */
    getAnalytics: (accountId) => get('/api/trade/accounts/' + encodeURIComponent(serverId(accountId)) + '/analytics'),

    /* optional (not in METHODS): the status bar and the saved keyboard shortcuts */
    async ping() {
      const t = performance.now();
      const r = await api('/api/trade/ping');
      return r && r.ok !== false ? performance.now() - t : null;
    },
    feedAge: stream.age,
    /* optional: positioning totals for one market, position caps per market, and the footer's system status and online count
       (server/trade/marketextras.js) */
    getPositioning: (market) => get('/api/trade/positioning' + query({ m: market })),
    getCaps: async (accountId) => (await get('/api/trade/caps' + query({ acct: serverId(accountId) }))).caps || {},
    getSiteStatus: () => get('/api/trade/status'),
    async getHotkeys() {
      if (!(await signedIn())) return null;
      return (await get('/api/trade/hotkeys')).keys || {};
    },
    async saveHotkeys(keys) {
      const r = await api('/api/trade/hotkeys', { method: 'POST', body: { keys } });
      return !(r && r.ok === false);
    },
    /* optional: the notification bell's categories that are switched off (server/notifcat.js) */
    async getBellPrefs() {
      if (!(await signedIn())) return null;
      return (await get('/api/trade/bell')).off || [];
    },
    async saveBellPrefs(off) {
      const r = await api('/api/trade/bell', { method: 'POST', body: { off } });
      return !(r && r.ok === false);
    },
    /* optional: Risk Settings (personal risk controls, personal.js) */
    ...createRiskSettings(),
    /* optional: Copy Trading (copy.js). onCopy: the server's results for a copied action; onSent: an action this tab sent and the
       server took (copy/state.js looks up its results when no event comes) */
    ...createCopyTrading(),
    onCopy: (cb) => stream.on('copy', cb),
    onSent: acc.onSent,
    refreshAccounts: acc.refresh
  };
  return engine;
}
