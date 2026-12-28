/* The engine contract. The UI talks ONLY to an object with this shape; today that is the mock engine, later the
   real engine's adapter (same methods, talking to the engine team's API). Full description with field units: web/trade2/ENGINE.md.

   Rules for every implementation:
   - Getters and actions return Promises. Business refusals never throw: actions resolve to { ok:false, code, message }.
     Only transport failures (no connection) reject.
   - subscribe(channel, params, cb) returns an unsubscribe function and calls cb with the CURRENT value soon after subscribing
     (a snapshot), then on every change. Candles and trades are the exception: cb gets only the changed bar / the new trades;
     load history with getCandles / getTrades first.
   - Times: ms since epoch (UTC), except candle.time which is SECONDS (bar open), the unit Lightweight Charts uses.
   - Money is USD (accounts are paid in USDC; prices are quoted in USD). Sizes are in the market's base unit (BTC, NVDA, oz...).
   - Sides: orders and fills 'buy' | 'sell'; positions 'long' | 'short'. Sizes are always positive. */

export const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];
export const TF_SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
export const ORDER_TYPES = ['market', 'limit', 'stop-market', 'stop-limit'];
export const TIFS = ['gtc', 'ioc', 'post-only'];
export const MARGIN_MODES = ['cross', 'isolated'];
export const ACCOUNT_KINDS = ['practice', 'evaluation', 'funded'];
export const ACCOUNT_STATUSES = ['active', 'halted', 'close-only', 'payout-review', 'breached', 'passed'];
export const CATEGORIES = ['crypto', 'stocks', 'indices', 'metals', 'energy'];
export const CHANNELS = ['status', 'session', 'tickers', 'ticker', 'candles', 'book', 'trades', 'accounts', 'account', 'events'];
export const FEED_STATES = ['connecting', 'live', 'reconnecting', 'paused', 'down'];
export const MARKET_STATUSES = ['open', 'close-only', 'halted'];

/* Refusal codes an action may resolve with. The message is shown to the trader as-is (plain sentence). */
export const ERR = {
  NOT_SIGNED_IN: 'NOT_SIGNED_IN',
  ACCOUNT_READ_ONLY: 'ACCOUNT_READ_ONLY',
  ACCOUNT_HALTED: 'ACCOUNT_HALTED',
  CLOSE_ONLY: 'CLOSE_ONLY',
  MARKET_HALTED: 'MARKET_HALTED',
  MARKET_CLOSED: 'MARKET_CLOSED',
  INSUFFICIENT_MARGIN: 'INSUFFICIENT_MARGIN',
  MIN_SIZE: 'MIN_SIZE',
  MIN_NOTIONAL: 'MIN_NOTIONAL',
  BAD_PRICE: 'BAD_PRICE',
  BAD_TRIGGER: 'BAD_TRIGGER',
  BAD_TPSL: 'BAD_TPSL',
  LEVERAGE_TOO_HIGH: 'LEVERAGE_TOO_HIGH',
  REDUCE_ONLY: 'REDUCE_ONLY',
  POST_ONLY_WOULD_TAKE: 'POST_ONLY_WOULD_TAKE',
  NO_LIQUIDITY: 'NO_LIQUIDITY',
  UNKNOWN_ORDER: 'UNKNOWN_ORDER',
  UNKNOWN_MARKET: 'UNKNOWN_MARKET',
  UNKNOWN_ACCOUNT: 'UNKNOWN_ACCOUNT',
  NOT_SUPPORTED: 'NOT_SUPPORTED',
  RATE_LIMIT: 'RATE_LIMIT'
};

/* Optional: useAccount(accountId) -> Promise<boolean>. The app calls it with the account on screen; true means the markets
   (list, prices, books, candles) now come from another source, so the app reads getMarkets() again and rebuilds.
   Optional: feedKey() -> string naming that source, so caches of chart history can keep them apart. */

/* Every method an engine must have. assertEngine() checks a candidate at boot so a half-done adapter fails loudly. */
export const METHODS = [
  'connect', 'disconnect', 'getStatus', 'getSession', 'subscribe',
  'getMarkets', 'getTickers', 'getTicker', 'getCandles', 'getBook', 'getTrades',
  'getAccounts', 'getAccount', 'getPositions', 'getOpenOrders', 'getOrderHistory', 'getFills', 'getFundingHistory',
  'placeOrder', 'cancelOrder', 'cancelAll', 'modifyOrder', 'closePosition', 'closeAll',
  'getLeverage', 'setLeverage', 'setPositionTpSl', 'resetPractice'
];

export function assertEngine(e) {
  const missing = METHODS.filter((m) => !e || typeof e[m] !== 'function');
  if (missing.length) throw new Error('Engine adapter is missing: ' + missing.join(', '));
  if (!e.info || !e.capabilities) throw new Error('Engine adapter needs info and capabilities');
  return e;
}

/* Helpers for implementations. */
export function refuse(code, message) {
  return { ok: false, code, message };
}

export function roundTo(v, step) {
  const d = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return Number((Math.round(v / step) * step).toFixed(d));
}
