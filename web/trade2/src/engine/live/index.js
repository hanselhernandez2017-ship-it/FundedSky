/* The live engine adapter (contract: ../adapter.js, ENGINE.md) on the real FundedSky Trade server. Market data is done here;
   account data and actions throw 'not yet' until the account lane fills them. No mock imports, and no `debug`. */
import { createStream } from './stream.js';
import { createMarketData } from './channels.js';
import { get } from './http.js';

const notYet = (name) => async () => { throw new Error('not yet: ' + name); };
const ACCOUNT_METHODS = [
  'getAccounts', 'getAccount', 'getPositions', 'getOpenOrders', 'getOrderHistory', 'getFills', 'getFundingHistory',
  'placeOrder', 'cancelOrder', 'cancelAll', 'modifyOrder', 'closePosition', 'closeAll',
  'getLeverage', 'setLeverage', 'setPositionTpSl', 'resetPractice'
];

export function createLiveEngine() {
  const stream = createStream();
  const data = createMarketData(stream);
  const sessionSubs = new Set();
  let session = null;

  const toSession = (me) => ({ signedIn: !!me, user: me ? { initials: String(me.first || '').slice(0, 2).toUpperCase() || 'FS', name: me.first || 'Trader' } : null });
  async function getSession() {
    if (!session) session = toSession((await get('/api/trade/boot')).me);
    return session;
  }
  stream.on('signedout', () => {
    session = toSession(null);
    stream.setAccount(null);
    for (const cb of sessionSubs) cb(session);
  });

  const engine = {
    info: { name: 'FundedSky Trade', version: '2.0', simulated: false, defaultAccountId: null, defaultMarket: 'BTC-PERP' },
    capabilities: { orderTypes: ['market', 'limit'], tif: ['gtc'], marginModes: ['cross'], triggerRefs: ['mark'], positionTpSl: true, orderTpSl: true, modifyOrder: true, reduceOnly: true, timeframes: ['1m', '5m', '15m', '1h', '4h', '1d'], maxBookDepth: 20, fundingIntervalH: 1 },

    connect: () => data.start(),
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
      if (channel === 'accounts' || channel === 'account' || channel === 'events') throw new Error('not yet: ' + channel);
      return data.subscribe(channel, params || {}, cb);
    },
    getMarkets: data.getMarkets,
    getTickers: data.getTickers,
    getTicker: data.getTicker,
    getCandles: data.getCandles,
    getBook: data.getBook,
    getTrades: data.getTrades
  };
  for (const name of ACCOUNT_METHODS) engine[name] = notYet(name);
  return engine;
}
