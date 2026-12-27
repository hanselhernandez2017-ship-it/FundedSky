/* The mock engine: implements the whole contract (engine/adapter.js, ENGINE.md) in the browser on fake data.

   createMockEngine(options)
     seed            string   same seed, same markets, history and ticks                            default 'fundedsky'
     start           ms|null  virtual clock start; when set, time only moves with ticks (stable)     default null (real clock)
     frozen          bool     no ticks at all (screenshots); orders still work on the frozen book     default false
     tickMs          number   book / price tick                                                       default 100
     volMult         number   multiplies every market's volatility                                    default 1
     marketLatencyMs number   market orders fill after this delay (spec §14)                          default 300 (0 frozen)
     latencyMs       number   delay for every other action                                             default 60 (0 frozen)
     fundingEveryMs  number|null  pay funding every N ms instead of on the hour                        default null
     demo            bool     add the demo markets and the empty demo account, enable debug.scenario  default false

   Channels 'tickers', 'accounts' and 'account' publish every 3rd tick (300ms); 'book', 'ticker', 'candles' and 'trades' every tick.

   engine.debug (mock only, never in the real adapter): pause(), resume(), step(n), setPrice(market, price), fundingNow(),
   dayRollNow(), setAccountStatus(id, status, reason), setMarketStatus(id, status, reason), setFeedStatus(state, reason),
   setSession(signedIn), scenario(name) -> { accountId?, market?, reloadChart? }, scenarios, faults, now(). */

import { createFeed } from './feed.js';
import { createLedger } from './ledger.js';
import { seedAccounts, seedDemoAccounts, DEFAULT_ACCOUNT } from './seed.js';
import { DEMO_MARKETS } from './markets.js';
import { equityHistory } from './history.js';
import { SCENARIOS, runScenario } from './demo.js';
import { TF_SEC, TIMEFRAMES, ERR, refuse } from '../adapter.js';

const HOUR = 3600e3;
const SLOW_EVERY = 3;

export function createMockEngine(options = {}) {
  const frozen = !!options.frozen;
  const o = { seed: 'fundedsky', start: null, frozen, tickMs: 100, volMult: 1, marketLatencyMs: frozen ? 0 : 300, latencyMs: frozen ? 0 : 60, fundingEveryMs: null, demo: false, ...options };
  let virt = o.start != null ? o.start : Date.now();
  const now = () => (o.start != null ? virt : Date.now());
  let lastFunding = now();
  const nextFundingAt = () => (o.fundingEveryMs ? lastFunding + o.fundingEveryMs : Math.ceil((now() + 1) / HOUR) * HOUR);

  const subs = { status: new Set(), session: new Set(), tickers: new Set(), ticker: new Set(), candles: new Set(), book: new Set(), trades: new Set(), accounts: new Set(), account: new Set(), events: new Set() };
  let status = { state: 'connecting', since: now(), reason: '', simulated: true };
  let session = { signedIn: true, user: { initials: 'TR', name: 'Trader' } };
  const faults = { candleFail: false, candleDelayMs: 0 };
  let timer = null;
  let tickN = 0;
  let day = Math.floor(now() / 86400e3);

  function safe(cb, v) {
    try { cb(v); } catch (e) { console.error(e); }
  }
  function emit(evt) {
    if (!session.signedIn) return;
    for (const s of subs.events) if (!s.params.accountId || s.params.accountId === evt.accountId) safe(s.cb, evt);
  }

  const feed = createFeed({ seed: o.seed, now, volMult: o.volMult, nextFundingAt, extraMarkets: o.demo ? DEMO_MARKETS : [] });
  const ledger = createLedger({ feed, now, emit });
  seedAccounts(ledger, feed, now);
  if (o.demo) seedDemoAccounts(ledger, now);

  const accountsNow = () => (session.signedIn ? ledger.accounts() : []);
  const accountPayload = (id) => (session.signedIn ? { account: ledger.account(id), positions: ledger.positions(id), orders: ledger.openOrders(id) } : { account: null, positions: [], orders: [] });
  const bookFor = (p) => feed.book(p.market, p.depth || 20, p.group || 0);

  /* Pushes current values (after a tick, or after an action with tickResult = null and slow = true). */
  function publish(tickResult, slow = true) {
    for (const s of subs.ticker) safe(s.cb, feed.ticker(s.params.market));
    for (const s of subs.book) safe(s.cb, bookFor(s.params));
    if (tickResult) {
      for (const s of subs.candles) {
        const hit = tickResult.changedBars.find((x) => x.market === s.params.market && x.tf === s.params.tf);
        if (hit) safe(s.cb, hit.bar);
      }
      for (const s of subs.trades) {
        const t = tickResult.newTrades.get(s.params.market);
        if (t && t.length) safe(s.cb, t);
      }
    }
    if (!slow) return;
    if (subs.tickers.size) {
      const all = feed.ids().map(feed.ticker);
      for (const s of subs.tickers) safe(s.cb, all);
    }
    if (subs.accounts.size) {
      const a = accountsNow();
      for (const s of subs.accounts) safe(s.cb, a);
    }
    for (const s of subs.account) safe(s.cb, accountPayload(s.params.accountId));
  }

  function tick() {
    if (o.start != null) virt += o.tickMs;
    tickN++;
    const r = feed.step(o.tickMs);
    ledger.step();
    if (now() >= nextFundingAt()) { ledger.applyFunding(); lastFunding = now(); }
    const d = Math.floor(now() / 86400e3);
    if (d !== day) { day = d; ledger.dayRoll(); }
    publish(r, tickN % SLOW_EVERY === 0);
  }

  function setFeedStatus(state, reason = '') {
    status = { state, since: now(), reason, simulated: true };
    if (state === 'reconnecting' || state === 'paused' || state === 'down') stop();
    else if (state === 'live') start();
    for (const s of subs.status) safe(s.cb, status);
  }
  function setSession(signedIn) {
    if (session.signedIn === !!signedIn) return;
    session = { ...session, signedIn: !!signedIn };
    for (const s of subs.session) safe(s.cb, session);
    publish(null);
  }

  function start() {
    if (timer || o.frozen) return;
    timer = setInterval(tick, o.tickMs);
  }
  function stop() {
    clearInterval(timer);
    timer = null;
  }

  const wait = (ms) => new Promise((res) => (ms ? setTimeout(res, ms) : res()));
  const signedOut = () => refuse(ERR.NOT_SIGNED_IN, 'Sign in to trade.');
  function act(fn, latency) {
    return async (req) => {
      const r0 = req || {};
      await wait(latency(r0));
      if (!session.signedIn) return signedOut();
      const r = fn(r0);
      publish(null);
      return r;
    };
  }
  const normal = () => o.latencyMs;

  function snapshot(ch, p) {
    switch (ch) {
      case 'status': return status;
      case 'session': return session;
      case 'tickers': return feed.ids().map(feed.ticker);
      case 'ticker': return feed.ticker(p.market);
      case 'book': return bookFor(p);
      case 'accounts': return accountsNow();
      case 'account': return accountPayload(p.accountId);
      default: return undefined;
    }
  }

  const engine = {
    info: { name: 'FundedSky Mock Engine', version: '1.1', simulated: true, defaultAccountId: DEFAULT_ACCOUNT, defaultMarket: 'BTC-USD' },
    capabilities: { orderTypes: ['market', 'limit', 'stop-market', 'stop-limit'], tif: ['gtc', 'ioc', 'post-only'], marginModes: ['cross', 'isolated'], triggerRefs: ['mark'], positionTpSl: true, orderTpSl: true, modifyOrder: true, reduceOnly: true, timeframes: TIMEFRAMES.slice(), maxBookDepth: 60, fundingIntervalH: 1 },

    async connect() { setFeedStatus('live'); },
    disconnect() { stop(); setFeedStatus('down', 'Disconnected'); },
    async getStatus() { return status; },
    async getSession() { return session; },

    subscribe(channel, params, cb) {
      if (typeof params === 'function') { cb = params; params = {}; }
      const set = subs[channel];
      if (!set) throw new Error('Unknown channel ' + channel);
      if (params && params.market && !feed.has(params.market)) throw new Error('Unknown market ' + params.market);
      if (channel === 'candles' && !TF_SEC[params.tf]) throw new Error('Unknown timeframe ' + params.tf);
      if (channel === 'candles') feed.history(params.market, params.tf);
      const s = { params: params || {}, cb };
      set.add(s);
      Promise.resolve().then(() => {
        if (!set.has(s)) return;
        const snap = snapshot(channel, s.params);
        if (snap !== undefined) safe(cb, snap);
      });
      return () => set.delete(s);
    },

    async getMarkets() { return feed.markets().map((m) => ({ ...m })); },
    async getTickers() { return feed.ids().map(feed.ticker); },
    async getTicker(market) { return feed.has(market) ? feed.ticker(market) : null; },
    async getCandles({ market, tf, limit = 500, before = null }) {
      if (faults.candleDelayMs) await wait(faults.candleDelayMs);
      if (faults.candleFail) throw new Error('Chart data unavailable');
      if (!feed.has(market) || !TF_SEC[tf]) return [];
      const h = feed.history(market, tf, before == null ? limit : 1);
      if (before != null) {
        let older = h.bars.filter((b) => b.time < before);
        if (older.length < limit) { feed.extendBack(market, tf, Math.max(limit, 300, limit + Math.ceil((h.bars[0].time - before) / TF_SEC[tf]))); older = feed.history(market, tf).bars.filter((b) => b.time < before); }
        return older.slice(-limit).map((b) => ({ ...b }));
      }
      return h.bars.slice(-limit).map((b) => ({ ...b }));
    },
    async getBook({ market, depth = 20, group = 0 }) { return feed.has(market) ? feed.book(market, depth, group) : null; },
    async getTrades({ market, limit = 50 }) { return feed.has(market) ? feed.trades(market, limit) : []; },

    async getAccounts() { return accountsNow(); },
    async getAccount(id) { return session.signedIn ? ledger.account(id) : null; },
    async getPositions(id) { return session.signedIn ? ledger.positions(id) : []; },
    async getOpenOrders(id) { return session.signedIn ? ledger.openOrders(id) : []; },
    async getOrderHistory(id, { limit = 200 } = {}) { return session.signedIn ? ledger.orderHistory(id, limit) : []; },
    async getFills(id, { limit = 200 } = {}) { return session.signedIn ? ledger.fills(id, limit) : []; },
    async getFundingHistory(id, { limit = 200 } = {}) { return session.signedIn ? ledger.fundingHistory(id, limit) : []; },

    placeOrder: act((r) => ledger.placeOrder(r), (r) => (!r.type || r.type === 'market' ? o.marketLatencyMs : o.latencyMs)),
    cancelOrder: act((r) => ledger.cancelOrder(r), normal),
    cancelAll: act((r) => ledger.cancelAll(r), normal),
    modifyOrder: act((r) => ledger.modifyOrder(r), normal),
    closePosition: act((r) => ledger.closePosition(r), (r) => (!r.type || r.type === 'market' ? o.marketLatencyMs : o.latencyMs)),
    closeAll: act((r) => ledger.closeAll(r), () => o.marketLatencyMs),
    async getLeverage(r) { return session.signedIn ? ledger.getLeverage(r) : null; },
    setLeverage: act((r) => ledger.setLeverage(r), normal),
    setPositionTpSl: act((r) => ledger.setPositionTpSl(r), normal),
    resetPractice: act((r) => ledger.resetPractice(r), normal),

    debug: {
      pause: stop,
      resume() { o.frozen = false; start(); },
      step(n = 1) { for (let i = 0; i < n; i++) tick(); },
      setPrice(market, price) { feed.setPrice(market, price); ledger.step(); publish(null); },
      fundingNow() { ledger.applyFunding(); lastFunding = now(); publish(null); },
      dayRollNow() { ledger.dayRoll(); publish(null); },
      setAccountStatus(id, st, reason) { ledger.setStatus(id, st, reason); publish(null); },
      setMarketStatus(id, st, reason = '') { const m = feed.market(id); if (!m) return refuse(ERR.UNKNOWN_MARKET, 'Market not found.'); m.status = st; m.statusReason = reason; publish(null); return { ok: true }; },
      setFeedStatus,
      setSession,
      scenarios: SCENARIOS,
      faults,
      /* seeded SAMPLE equity history, [[ms, equity, balance], …] oldest first. Under debug on purpose: see ENGINE.md */
      equityHistory: (accountId) => (session.signedIn ? equityHistory(ledger, feed, now, accountId) : []),
      scenario: (name) => runScenario(name, { ledger, feed, setSession, setFeedStatus, faults, publish: () => publish(null) }),
      now
    }
  };
  return engine;
}
