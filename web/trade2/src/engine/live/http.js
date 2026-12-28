/* Same-origin JSON calls to the FundedSky Trade API (server/trade/api.js). The browser sends the fs_sess cookie itself.

   api(path, { method, body })  resolves to the data, or to a refusal { ok:false, code, message } (an HTTP 4xx answer).
                                Rejects only on a transport failure: no connection, a 5xx or an unreadable answer.
   get(path)                    the same, but a refusal rejects too (for getters that have no refusal shape).
   query(obj)                   '?a=1&b=2', leaving out null and ''. */
import { ERR, refuse } from '../adapter.js';

/* The ERR code from the server's `code` (BY_CODE) when it is specific, else from the status and the sentence. First match applies. */
const BY_MESSAGE = [
  [/trading account was not found/i, ERR.UNKNOWN_ACCOUNT],
  [/order was not found/i, ERR.UNKNOWN_ORDER],
  [/market is not available/i, ERR.UNKNOWN_MARKET],
  [/close.?only/i, ERR.CLOSE_ONLY],
  [/price feed is not live|no live order book|halted/i, ERR.MARKET_HALTED],
  [/not enough margin/i, ERR.INSUFFICIENT_MARGIN],
  [/smallest order is/i, ERR.MIN_NOTIONAL],
  [/smallest size|size above zero/i, ERR.MIN_SIZE],
  [/take profit|stop loss/i, ERR.BAD_TPSL],
  [/limit price|valid (price|limit)|would fill at once/i, ERR.BAD_PRICE],
  [/leverage .*can be/i, ERR.LEVERAGE_TOO_HIGH],
  [/reduce-only/i, ERR.REDUCE_ONLY],
  [/^New trades are locked by /, ERR.CLOSE_ONLY],
  [/paused|payout .*reviewed/i, ERR.ACCOUNT_HALTED],
  [/can no longer trade|broke a rule|is closed|was liquidated|cannot trade|cannot be reset/i, ERR.ACCOUNT_READ_ONLY]
];

/* the server's own `code` (api.js codeOf) where it names one refusal; the generic ones (not_found, invalid, conflict...) fall
   through to the sentence above */
const BY_CODE = {
  signed_out: ERR.NOT_SIGNED_IN, rate_limited: ERR.RATE_LIMIT, not_supported: ERR.NOT_SUPPORTED, halted: ERR.MARKET_HALTED,
  no_price: ERR.MARKET_HALTED, close_only: ERR.CLOSE_ONLY, pay_lock: ERR.CLOSE_ONLY, personal_lock: ERR.CLOSE_ONLY, checks_wait: ERR.CLOSE_ONLY,
  account_paused: ERR.CLOSE_ONLY, liquidated: ERR.ACCOUNT_HALTED, account_locked: ERR.ACCOUNT_READ_ONLY, forbidden: ERR.ACCOUNT_READ_ONLY,
  insufficient_margin: ERR.INSUFFICIENT_MARGIN, min_notional: ERR.MIN_NOTIONAL
};

export function codeFor(status, message, serverCode) {
  if (serverCode && ERR[serverCode]) return serverCode;
  if (serverCode && BY_CODE[serverCode]) return BY_CODE[serverCode];
  if (status === 401) return ERR.NOT_SIGNED_IN;
  if (status === 429) return ERR.RATE_LIMIT;
  const hit = BY_MESSAGE.find(([re]) => re.test(message));
  return hit ? hit[1] : ERR.NOT_SUPPORTED;
}

export function query(params = {}) {
  const q = Object.entries(params).filter(([, v]) => v != null && v !== '').map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v));
  return q.length ? '?' + q.join('&') : '';
}

export async function api(path, { method = 'GET', body } = {}) {
  const init = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  let data = null;
  try { data = await res.json(); } catch (e) { /* not JSON */ }
  if (res.ok && data !== null) return data;
  if (res.status >= 400 && res.status < 500) {
    const message = (data && data.error) || (res.status === 429 ? 'Too many requests. Wait a moment and try again.' : 'That did not work. Refresh the page and try again.');
    return refuse(codeFor(res.status, message, data && data.code), message);
  }
  const err = new Error((data && data.error) || 'The server could not be reached (' + res.status + ').');
  err.status = res.status;
  throw err;
}

export async function get(path) {
  const r = await api(path);
  if (r && r.ok === false) {
    const err = new Error(r.message);
    err.code = r.code;
    throw err;
  }
  return r;
}
