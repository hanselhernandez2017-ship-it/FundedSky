// SkyX: HTTP API and the live stream for trade.<base> (web/trade). Mounted by server/index.js with mount(app, { h, limit }).
//
// Public (signed out works, read only): markets, ticker, book, trades, candles, boot, and the stream (server-sent events).
// Signed in (the shared fs_sess session): the trader's accounts (GET /api/trade/accounts), and for one account (acct, default
// Practice) its state, history, and every change (order, cancel, close, leverage, reset). Changes are POSTs, so the CSRF origin
// check in index.js applies; each runs in engine.js under the account's row lock.
// Trade 2 adds POST /tpsl (position TP/SL), POST /modify (move or resize a resting order), GET /equity (Portfolio chart), history
// paging (limit, before, after), candle paging (before), market specs on every row, and a stable `code` on every refusal.
//
// The stream is one EventSource per tab: GET /api/trade/stream?m=<market>&iv=<interval>&acct=<id>. Events:
//   hello {feed}, mids {id: mid} for the market list (the whole list when the stream opens, then every 250 ms the markets whose mid
//   moved, or the whole list again after a second with none; one payload shared by every stream; at most 500 streams), q (the focused
//   market's quote), book, trades, candle, status {id, halted, why, status}, acct (the whole account, on every change and every 3 s
//   while it has positions or orders), marks {id: mark} (the marks the account's figures use, for the markets it holds, sent at most
//   10 times a second when one moves; Trade 2 moves P&L, equity, margin and rule figures to them between acct events, marks.js).
// Market status (the control board, engine.marketStatus / statusNow): status 'open' | 'close_only' | 'halted' on every market row,
// on q and status events (sent again whenever the board changes), per position in the account state, and in the account list.
// halted on a market row is true for a stale feed or a board halt; the staff reason is never sent to traders.
// Book, trades, quote and candle are sent at most 10 times a second. Server-sent events (not a websocket) keep it on plain HTTP:
// no new dependency, the same cookie, compression is skipped (Cache-Control: no-transform), and the page's CSP connect-src 'self'
// covers it. A browser opening a new market opens a new stream.
'use strict';

const INS = require('./instruments');
const HL = require('./hl');
const { bad, clean, HttpError } = require('../util');
const { fmtK, stepsOf, displayName } = require('../catalog');
// accounts on the Paper Trading Engine (trade_accounts.engine 'pte'): after the same session and owner checks, every account route
// hands the row to server/pte/tradeapi.js (loaded only when such an account is asked for)
const PTE = () => require('../pte/tradeapi');
const isPte = (a) => !!a && a.engine === 'pte';
// market logos from the engine's instrument list (memory only, filled when server/pte/market.js reads the list; no engine call here)
const LOGOS = () => require('../pte/logos');
// the markets SkyX offers (the trading engine's list, server/trade/offered.js)
const OFF = () => require('./offered');
// Copy Trading's fan-out (server/trade/copyfan.js): wraps each write route; a leading account's action is copied after its answer
const FAN = () => require('./copyfan').get();
// aka: the old ids of a market (a stock, index or commodity was AAPL-PERP on trading engine accounts before Dec 28 2026, now
// XYZ-AAPL-PERP on both engines: server/pte/instruments.js aliases). Trade 2 moves stars, alerts, drawings and links saved under them.
const AKA = (id) => require('../pte/instruments').aliases(id).slice(1);
// a saved keyboard shortcut map, or null when it is not one: at most 40 actions, each a short name and '' (off) or a binding of
// the shape web/trade2/src/shell/hotkeys.js accepts (the same pattern as its VALID; the tools test compares them)
const BINDING = /^(Ctrl\+)?(Shift\+)?(Alt\+)?(F[0-9]{1,2}|Home|End|PageUp|PageDown|Insert|Space|[^+\s]|\+)$/;
const keysIn = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null; const list = Object.entries(v);
  return list.length <= 40 && list.every(([id, b]) => /^[a-z][A-Za-z0-9:]{0,23}$/.test(id) && typeof b === 'string' && b.length <= 32 && (b === '' || BINDING.test(b))) ? Object.fromEntries(list) : null;
};

const STREAMS = new Set(); const PER_IP = new Map();
// signed-in traders with a stream in the last minute, for the footer's online count (marketextras.js)
const ONLINE = require('./marketextras').presence(() => [...STREAMS].map((S) => S.user));
const MAX_PER_IP = 8; const MAX_ALL = 500;
// the market list's mids, built every MIDS_MS and sent to every open stream (one payload, not one per stream): only the markets
// whose mid moved since the last send (allMids comes over Hyperliquid's socket, so this costs no request weight), or the whole list
// when a second has passed with nothing sent (the browser's stream watchdog and "Delayed" status count on an event every second).
// A new stream gets the whole list once (midsAll).
const MIDS_MS = 250;
let MIDS = { t: 0, o: {} }; let midsTimer = null;
const midsAll = () => { const F = require('./feed').get(); const o = {}; for (const i of F.list()) { const q = F.q.get(i.id); if (q && q.mid != null) o[i.id] = q.mid; } return o; };
const midsEvent = (o) => `event: mids\ndata: ${JSON.stringify(o)}\n\n`;
function midsTick() {
  if (!STREAMS.size) { clearInterval(midsTimer); midsTimer = null; return; }
  const o = midsAll(); const d = {}; let n = 0; for (const k of Object.keys(o)) if (MIDS.o[k] !== o[k]) { d[k] = o[k]; n++; }
  const now = Date.now(); if (!n && now - MIDS.t < 1000) return;
  const s = midsEvent(n ? d : o); MIDS = { t: now, o };
  for (const S of STREAMS) { if (S.pte) continue; try { S.res.write(s); } catch (e) { /* closed */ } }
}

// ---------- trading accounts ----------
// Each signed-in trader has a Practice account (made on first use) and one trade account for each evaluation, funded or competition
// account they own (kind eval | funded | comp, fs_account = accounts.id). Every account route takes acct (query or JSON body:
// 123 or T123); without it the Practice account is used. An id that is malformed, unknown or another trader's gets the same 404.
// Status: active trades; paused can only close and cancel (reduce-only orders too); breached, passed, closed and liquidated can
// only cancel. An active account with pay_lock (a payout on it is open) is treated like paused: canTrade false, payLock = the code. The engine checks the status again under the account's row lock.
const NOT_FOUND = 'That trading account was not found.';
const KIND_NAME = { eval: 'Evaluation', funded: 'Funded', comp: 'Competition' };
// null: no acct given (the Practice account); false: malformed (answered as not found); else the id as a string of digits
function parseAcct(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' && typeof v !== 'number') return false;
  const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(String(v).trim()); return m ? m[1] : false;
}
const why = (a) => clean(a && a.closed_reason, 300).replace(/[.\s]+$/, '');
// pay_lock: a payout on this account is open (bridge.payLockSync); the account trades again once it is paid, denied or cancelled
const PAY_LOCK_MSG = (code) => `Trading is paused while your payout ${clean(code, 30)} is reviewed. You can cancel waiting orders and close positions; new orders and leverage changes open again once the payout is sent, not approved or cancelled.`;
const locked = (a) => !!(a && a.status === 'active' && a.pay_lock);
function reasonOf(a) {
  const w = why(a);
  if (locked(a)) return PAY_LOCK_MSG(a.pay_lock);
  if (!a || a.status === 'active') return null;
  // a reason that already says it ("Paused by FundedSky") is the sentence itself, not "paused (Paused by FundedSky)"
  if (a.status === 'paused') return `This account is ${/^paused\b/i.test(w) ? 'p' + w.slice(1) : 'paused' + (w ? ' (' + w + ')' : '')}. You can close positions and cancel orders, but not open new ones.`;
  if (a.status === 'breached') return `This account broke a rule${w ? ': ' + w : ''}. It can no longer trade.`;
  if (a.status === 'passed') return 'This evaluation has passed, so it can no longer trade.';
  if (a.status === 'closed') return `This account is ${/^closed\b/i.test(w) ? 'c' + w.slice(1) : 'closed' + (w ? ': ' + w : '')}.`;
  if (a.status === 'liquidated') return 'This practice account was liquidated. Reset it to trade again.';
  // an engine account not open yet (server/pte/live.js OPENING_TEXT; SkyX's state names Opening or Setup Problem itself)
  if (a.status === 'provisioning') return require('../pte/live').OPENING_TEXT.opening.reason;
  return 'This account cannot trade right now.';
}
// op: 'open' (an order that can add risk, leverage), 'reduce' (close, reduce-only order), 'cancel'
function gate(a, op) {
  if (op === 'cancel' || (a.status === 'active' && !a.pay_lock)) return;
  if ((a.status === 'paused' || locked(a)) && op === 'reduce') return;
  bad(reasonOf(a), 409);
}
// the catalog keeps retired plans (active: false), so accounts sold on them still have a name
function planNameOf(fs, cat) {
  const p = cat && Array.isArray(cat.plans) ? cat.plans.find((x) => x.id === fs.plan) : null;
  return (p && p.name) || String(fs.plan || '').replace(/^./, (c) => c.toUpperCase());
}
function labelOf(a, fs, cat) {
  if (a.kind === 'practice') return 'Practice';
  const k = KIND_NAME[a.kind] || 'Account'; if (!fs) return k;
  // two-step plans (catalog steps 2): 'Classic 2-Step 50K Phase 1' / 'Phase 2' for the evaluations, 'Classic 2-Step 50K Funded' after
  if (stepsOf(fs.plan, cat) === 2) return `${displayName(fs.plan, { cat })} ${fmtK(+fs.size)} ${a.kind === 'eval' ? 'Phase ' + (Number(fs.stage) === 2 ? 2 : 1) : k}`;
  return `${String(planNameOf(fs, cat)).replace(/ Plan$/, '')} ${fmtK(+fs.size)} ${k}`;
}
const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);

// A stable code on every refusal ({ error, code }), so a client never has to read the sentence. Derived in one place from the HTTP
// status and the engine's / policy's own sentences (they throw util.bad, which carries no code). Codes: signed_out, forbidden,
// not_found, rate_limited, not_supported, unavailable, server_error, halted, close_only, no_price, pay_lock, personal_lock, checks_wait,
// liquidated, account_paused, account_locked, conflict, insufficient_margin, min_notional, too_many_orders, position_limit, invalid.
function codeOf(st, msg) {
  const m = String(msg || '');
  if (st === 401) return 'signed_out';
  if (st === 404) return 'not_found';
  if (st === 429) return 'rate_limited';
  if (st === 501) return 'not_supported';
  if (st === 503) return 'unavailable';
  if (st >= 500) return 'server_error';
  if (st === 403) return 'forbidden';
  const POL = require('./policy');
  if (m === POL.MSG.halted || / is halted\b/.test(m)) return 'halted';
  if (m === POL.MSG.close_only || m === require('./offered').MSG || / is close-only right now\b/.test(m)) return 'close_only';
  if (/^Trading is paused while your payout/.test(m)) return 'pay_lock';
  if (/^New trades are locked by /.test(m)) return 'personal_lock';
  if (/^Rule checks on this account are waiting/.test(m)) return 'checks_wait';
  if (/price feed is not live|no live price|no live order book|is not available right now/.test(m)) return 'no_price';
  if (/^This practice account was liquidated/.test(m)) return 'liquidated';
  if (/^This account is paused/.test(m)) return 'account_paused';
  if (/^This account broke a rule|^This evaluation has passed|^This account is closed|^This account cannot trade/.test(m)) return 'account_locked';
  if (/^Not enough margin/.test(m)) return 'insufficient_margin';
  if (/^The smallest order is/.test(m)) return 'min_notional';
  if (/^You can have at most \d+ open orders/.test(m)) return 'too_many_orders';
  if (/^A position (in .+ )?can be at most/.test(m)) return 'position_limit';
  return st === 409 ? 'conflict' : 'invalid';
}
// a JSON body that is a plain object (else {})
const bodyOf = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
// a price field: missing -> undefined (keep), null or '' -> null (remove), else a number above zero (number or number text only)
function pxIn(b, k, name) {
  if (!Object.prototype.hasOwnProperty.call(b, k) || b[k] === undefined) return undefined;
  const v = b[k]; if (v === null || v === '') return null;
  // number text is plain decimals with an optional exponent ("0x10" is not read as 16)
  const n = typeof v === 'number' || (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(v)) ? +v : NaN;
  if (!(n > 0) || !Number.isFinite(n)) bad(`Enter a valid ${name}.`); return n;
}
// a time in the query string: epoch milliseconds (digits only), or undefined when missing
function msIn(q, k) {
  const v = q[k]; if (v == null || v === '') return undefined;
  if (typeof v !== 'string' || !/^\d{1,15}$/.test(v)) bad(`Enter ${k} as a time in milliseconds.`); return +v;
}
// The account's rule lines (rules.perpsCheck on its snapshot) for the picker; null for Practice and accounts with no snapshot
function rulesOf(a, s, open) {
  if (a.kind === 'practice') return null;
  const S = a.rules && typeof a.rules === 'object' ? a.rules : {}; if (!Object.keys(S).length) return null;
  const out = { lines: [], left: null, target: num(S.target), dll: num(S.dll), maxLoss: num(S.maxLoss) };
  const R = require('../rules');
  if (S.mode === 'perps' && typeof R.perpsCheck === 'function') {
    try {
      const dse = num(a.day_start_equity) != null ? num(a.day_start_equity) : num(S.dayStartEquity) != null ? num(S.dayStartEquity) : Math.max(s.balance, s.equity);
      const c = R.perpsCheck(S, { equity: s.equity, dayStartEquity: dse, open, status: a.status }) || {};
      out.lines = c.lines && typeof c.lines === 'object' ? c.lines : []; out.left = c.left != null ? c.left : null;
    } catch (e) { console.error('[trade] rules T' + a.id, e.message); }
  }
  return out;
}

function mount(app, { h, limit }) {
  const FEED = () => require('./feed').get(); const ENG = () => require('./engine').get(); const db = () => require('../db');
  // acct from the JSON body (changes) or the query string; an array (?acct=1&acct=2) is malformed
  // (acctId is the same field under Trade 2's name; acct wins when both are sent, and either is checked against the session user)
  const acctParam = (req) => { const b = bodyOf(req); const v = b.acct != null && b.acct !== '' ? b.acct : b.acctId; return parseAcct(v != null && v !== '' ? v : req.query.acct); };
  async function pick(userId, id) {
    if (id === null) return ENG().ensurePractice(userId);
    if (id === false) bad(NOT_FOUND, 404);
    const a = await db().one('SELECT * FROM trade_accounts WHERE id=$1 AND user_id=$2', [id, userId]); if (!a) bad(NOT_FOUND, 404); return a;
  }
  // engine state plus whether it can trade, and why not
  async function stateOf(id) {
    const row = await db().one('SELECT * FROM trade_accounts WHERE id=$1', [id]); if (isPte(row)) return PTE().state(row);
    const st = await ENG().state(id); if (!st) bad(NOT_FOUND, 404);
    st.acct.canTrade = st.acct.status === 'active' && !st.acct.payLock;
    st.acct.reason = st.acct.canTrade ? null : reasonOf(row || Object.assign({}, st.acct, { pay_lock: st.acct.payLock }));
    return st;
  }
  // Practice first, then active accounts, then newest
  async function listAccounts(userId) {
    const prac = await ENG().ensurePractice(userId);
    const A = await db().all('SELECT * FROM trade_accounts WHERE user_id=$1', [userId]); const ids = A.map((a) => a.id);
    const fsIds = [...new Set(A.map((a) => a.fs_account).filter(Boolean))];
    // CP: each account's live Copy Trading role (one indexed read; a failure only leaves copy out, never the list)
    const [P, O, FS, cat, CP] = await Promise.all([
      db().all('SELECT * FROM trade_positions WHERE acct_id = ANY($1::bigint[])', [ids]),
      db().all("SELECT * FROM trade_orders WHERE acct_id = ANY($1::bigint[]) AND status IN ('open','waiting')", [ids]),
      fsIds.length ? db().all('SELECT id, plan, size, kind, phase, stage FROM accounts WHERE id = ANY($1::text[]) AND user_id=$2', [fsIds, userId]) : [],
      fsIds.length ? require('../core').catalog().catch(() => null) : null,
      require('./copygroups').rolesFor(ids).catch((e) => { console.error('[trade] copy roles', e && e.message); return null; })]);
    const F = FEED(); const q = (id) => F.quote(id); const ins = (id) => F.instrument(id); const { summary } = require('./engine'); const E = ENG(); await E.controls();
    const rows = await Promise.all(A.map(async (a) => {
      const p = P.filter((x) => x.acct_id === a.id); const o = O.filter((x) => x.acct_id === a.id); const s = summary(a, p, o, q, ins);
      const f = a.fs_account ? FS.find((x) => x.id === a.fs_account) : null;
      const fsAccount = f ? { id: f.id, plan: f.plan, planName: planNameOf(f, cat), size: +f.size, kind: f.kind, phase: f.phase } : null;
      // markets this account holds or has orders in that are not open; checksWait: it holds a halted market (rule checks wait)
      const markets = [...new Set(p.map((x) => x.market).concat(o.map((x) => x.market)))].map((id) => ({ id, status: E.statusNow(id) })).filter((x) => x.status !== 'open');
      const row = { id: a.id, label: labelOf(a, f, cat), kind: a.kind, status: a.status, canTrade: a.status === 'active' && !a.pay_lock, reason: reasonOf(a), payLock: a.pay_lock || null, fsAccount,
        start: +a.start_balance, balance: s.balance, equity: s.equity, upnl: s.upnl, positions: p.length, orders: o.length, rules: rulesOf(a, s, p.length > 0), createdAt: a.created_at,
        markets, checksWait: p.some((x) => E.statusNow(x.market) === 'halted') };
      // copy: { group, role 'leader' | 'follower', on, scale, leaderId, offReason, status (the group's) } or null (in no group)
      if (CP) row.copy = CP.get(a.id) || null;
      return isPte(a) ? PTE().listRow(a, row) : row;
    }));
    const rank = (r) => (r.kind === 'practice' ? 0 : r.status === 'active' ? 1 : 2);
    rows.sort((x, y) => rank(x) - rank(y) || new Date(y.createdAt) - new Date(x.createdAt) || y.id - x.id);
    return { accounts: rows, practice: prac.id, markets: E.marketStatus() };
  }
  // every refusal under /api/trade (h(), the rate limiter, Coming Soon, the stream) gets its code next to the sentence
  app.use('/api/trade', (req, res, next) => {
    const json = res.json.bind(res);
    res.json = (b) => (res.statusCode >= 400 && b && typeof b === 'object' && !Array.isArray(b) && typeof b.error === 'string' && b.code == null ? json(Object.assign({ code: codeOf(res.statusCode, b.error) }, b)) : json(b));
    next();
  });
  // switched off (production default until TRADE_ON=1): every trade API answers 503 and nothing creates the feed
  app.use('/api/trade', (req, res, next) => (require('./feed').enabled() ? next() : res.status(503).set('Cache-Control', 'no-store').json({ error: 'SkyX is coming soon.' })));
  // Trade rate limits. Signed in, a trader is counted by user id (an office or a mobile carrier puts many traders behind one
  // address), then by address against a looser cap (ipN) as a second guard; a request the user's own limit refuses is not counted
  // against the address, so one trader's spam never uses up the others' room. Signed out, by address (n).
  const byUser = (req) => (req.user && req.user.id ? 'u:' + req.user.id + ':' : null);
  const U = (n, ms, name, ipN) => { const mine = limit(n, ms, name, byUser); const ip = limit(ipN || n * 10, ms, name + '-ip'); return (req, res, next) => (byUser(req) ? mine(req, res, () => ip(req, res, next)) : mine(req, res, next)); };
  const P = U(120, 60000, 'trade-pub', 600);
  const mkt = (v) => { const id = clean(v, 60); const ins = INS.ID_RE.test(id) ? FEED().instrument(id) : null; if (!ins) bad('That market is not available.', 404); return ins; };
  const pub = (res, s) => res.set('Cache-Control', `public, max-age=${s}`);
  const signedIn = (req) => { if (!req.user) bad('Sign in to trade.', 401); if (req.user.status !== 'active') bad('Your account cannot trade right now. Contact support.', 403); };
  const acctOf = async (req) => { signedIn(req); return pick(req.user.id, acctParam(req)); };
  // market routes with ?acct=: the session user's own engine='pte' account gets the engine's market data; anything else (no acct,
  // signed out, unknown or another trader's id, an account on our engine) gets today's answer
  const pteOf = async (req) => { if (!req.user || req.user.status !== 'active') return null; const id = acctParam(req); if (!id) return null; const a = await db().one('SELECT * FROM trade_accounts WHERE id=$1 AND user_id=$2', [id, req.user.id]); return isPte(a) ? a : null; };
  const priv = (res, s) => res.set('Cache-Control', `private, max-age=${s}`);

  // status: the board's 'open' | 'close_only' | 'halted'; halted: a stale feed or a board halt (no orders, fills or triggers).
  // A market SkyX no longer offers (server/trade/offered.js) reads as close_only when the board has it open: both pages then show
  // their close-only state for a position still held in it (the engine refuses new exposure with offered.MSG either way)
  const mstat = (id) => { const s = ENG().statusNow(id); return s === 'open' && !OFF().exact(id) ? 'close_only' : s; };
  // A market row. c: the engine's trade.cfg (fees, minimum order); s24: { high, low } over 24 h when known (else null).
  // pxDec / tick: Hyperliquid's price rule at the current mark (5 significant figures, at most 6 - szDec decimals), so they change
  // as the price crosses a power of ten; sizeStep 10^-szDec. takerFee / makerFee are fractions of notional (4.5 bps -> 0.00045), the pair for the market's class (engine.feesFor).
  // mmr: the maintenance rate the engine liquidates on (engine.mmrOf: half the initial margin at Hyperliquid's max leverage, which is
  // Hyperliquid's own rule for its first margin tier; its higher tiers for very large positions are not modelled).
  // oi is in coins (Hyperliquid's openInterest); openInterest is the same in USD at the mark.
  const marketRow = (ins, c, s24) => { const q = FEED().quote(ins.id) || {}; const st = mstat(ins.id); const C = c || require('./engine').DEF; const px = q.mark || q.mid; const s = s24 || {};
    return { id: ins.id, label: ins.label, sym: ins.sym, name: ins.name, cat: ins.cat, szDec: ins.szDec, maxLev: ENG().marketMaxLev(ins), thin: !!ENG().thinOf(ins), mid: q.mid, prev: q.prevDayPx, vol: Math.round(q.dayNtlVlm || 0), funding: q.funding, halted: !!q.halted || st === 'halted', status: st,
      mark: q.mark != null ? q.mark : null, oracle: q.oracle != null ? q.oracle : null, oi: q.oi != null ? q.oi : null, openInterest: q.oi > 0 && px > 0 ? Math.round(q.oi * px) : null,
      high24: s.high != null && Number.isFinite(s.high) ? s.high : null, low24: s.low != null && Number.isFinite(s.low) ? s.low : null,
      pxDec: INS.pxDecimals(px, ins.szDec), tick: INS.tickOf(px, ins.szDec), sizeStep: INS.sizeStepOf(ins.szDec), minNotional: C.minNotional, takerFee: require('./engine').feesFor(C, ins).taker / 1e4, makerFee: require('./engine').feesFor(C, ins).maker / 1e4,
      mmr: require('./engine').mmrOf(ins), hours: INS.hoursOf(ins), ...(LOGOS().url(ins.id) ? { logo: LOGOS().url(ins.id) } : {}), ...(AKA(ins.id).length ? { aka: AKA(ins.id) } : {}) }; };
  // 24-hour high / low for the whole list, rebuilt at most every 10 s (feed.stats24 reads the cached hourly bars; it fetches only
  // for a market someone is watching, so this never reads Hyperliquid once per market)
  let H24 = { t: 0, m: new Map(), p: null };
  const highLow = () => {
    if (Date.now() - H24.t < 10000) return Promise.resolve(H24.m); if (H24.p) return H24.p;
    const F = FEED(); const m = new Map();
    H24.p = Promise.all(F.list().map((i) => F.stats24(i.id).then((s) => { if (s && s.high != null) m.set(i.id, s); }, () => {}))).then(() => { H24 = { t: Date.now(), m, p: null }; return m; }, () => { H24.p = null; return H24.m; });
    return H24.p;
  };
  const quoteOut = (id, q) => { if (!q) return q; const st = mstat(id); return Object.assign({}, q, { status: st }, st === 'halted' && !q.halted ? { halted: true, haltWhy: 'halted by FundedSky' } : {}); };
  // Our feed's list holds only the markets the trading engine offers (server/trade/offered.js): the engine's own pairs that we also
  // price. A market we price but the engine does not list (removed Dec 28 2026) is left out here, so it is in no list, search or
  // picker; it still answers ticker, book, candles and the stream so a position in it can be watched and closed. The engine's pairs
  // we do not price are shown to engine accounts only (their list is the engine's, PTE().markets()).
  app.get('/api/trade/markets', h(async (req, res) => { const pa = await pteOf(req); if (pa) { priv(res, 2); return PTE().markets(pa); } pub(res, 2); const F = FEED(); const E = ENG(); await Promise.all([E.controls(), OFF().ensure()]); const [c, hl] = await Promise.all([E.config(), highLow()]);
    const L = F.list().filter((i) => OFF().exact(i.id)); const top = new Set(L.map((i) => i.id));
    return { cats: INS.CATS.map((k) => ({ id: k, name: INS.CAT_NAME[k] })), markets: L.map((i) => marketRow(i, c, hl.get(i.id))), trending: F.trending(F.list().length).filter((id) => top.has(id)).slice(0, 12), feed: F.name, haltAll: E.marketStatus().all }; }));
  // GET /api/trade/logo/:id: the market's logo from the engine's instrument list, read and checked by our server (server/pte/logos.js:
  // https to public hosts only, size and type limits, SVG without script, cached a day). Public; 404 when there is none. The
  // headers keep an SVG opened on its own from running anything.
  app.get('/api/trade/logo/:id', limit(300, 60000, 'trade-logo'), async (req, res) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox", 'Cross-Origin-Resource-Policy': 'same-site' });
    const id = clean(req.params.id, 60); let r = null;
    let waiting = false;
    try {
      if (INS.ID_RE.test(id)) {
        // listed from the saved map right after a restart: wait for the read that is under way, and do not let a browser keep the miss
        if (LOGOS().pending(id)) await OFF().reading(5000);
        waiting = LOGOS().pending(id); r = await LOGOS().serve(id);
      }
    } catch (e) { r = null; }
    if (!r) return res.status(404).set('Cache-Control', waiting ? 'no-store' : 'public, max-age=300').type('text/plain').send('No logo for this market.');
    res.set('Cache-Control', 'public, max-age=86400').type(r.type).send(r.body);
  });
  app.get('/api/trade/ticker', P, h(async (req, res) => { const pa = await pteOf(req); if (pa) { priv(res, 2); return PTE().ticker(clean(req.query.m, 60), pa); } const ins = mkt(req.query.m); pub(res, 2); const F = FEED(); await ENG().controls(); const q = quoteOut(ins.id, F.quote(ins.id)); const s = await F.stats24(ins.id).catch(() => ({}));
    const next = Math.ceil(Date.now() / 3600e3) * 3600e3; return { market: marketRow(ins, await ENG().config(), s), q, high: s.high, low: s.low, nextFunding: next }; }));
  // book and trades from memory only (the stream keeps them current for a watched market); never a Hyperliquid read per request
  app.get('/api/trade/book', P, h(async (req, res) => { if (await pteOf(req)) { priv(res, 1); return PTE().book(clean(req.query.m, 60)); } const ins = mkt(req.query.m); pub(res, 1); const b = FEED().book(ins.id); return { market: ins.id, book: b && Date.now() - b.t < 10000 ? { bids: b.bids.slice(0, 20), asks: b.asks.slice(0, 20), t: b.t } : null }; }));
  app.get('/api/trade/trades', P, h(async (req, res) => { if (await pteOf(req)) { priv(res, 1); return PTE().trades(clean(req.query.m, 60)); } const ins = mkt(req.query.m); pub(res, 1); return { market: ins.id, trades: await FEED().recentTrades(ins.id) }; }));
  app.get('/api/trade/candles', U(120, 60000, 'trade-candles', 600), h(async (req, res) => { const pa = await pteOf(req); const ins = pa ? null : mkt(req.query.m); const iv = HL.INTERVALS.includes(req.query.iv) ? req.query.iv : bad('Choose a timeframe.');
    const n = Math.max(50, Math.min(500, parseInt(req.query.n, 10) || 500)); const before = msIn(req.query, 'before');
    if (pa) { priv(res, iv === '1m' ? 5 : 15); return PTE().candles(clean(req.query.m, 60), iv, n, before); }
    pub(res, iv === '1m' ? 5 : 15);
    if (before === undefined) return { market: ins.id, iv, candles: await FEED().candles(ins.id, iv, n, 'chart') };
    // before (ms): the n bars that open before it, from the feed's cached last 500 bars only (older than that: an empty list,
    // never an extra Hyperliquid read per scroll)
    const all = await FEED().candles(ins.id, iv, undefined, 'chart'); return { market: ins.id, iv, before, candles: all.filter((b) => b.t < before).slice(-n) }; }));

  // sparklines for many markets in one answer (server/trade/sparks.js): ?m=A,B,C (at most 60) and ?acct= for an engine account.
  // Its own limit, so a long market list never uses up the chart's candle requests; pending ids are asked for again shortly.
  app.get('/api/trade/sparks', U(60, 60000, 'trade-sparks', 300), h(async (req, res) => { const pa = await pteOf(req);
    const ids = [...new Set(String(req.query.m || '').split(',').map((x) => clean(x, 60)).filter((x) => INS.ID_RE.test(x)))].slice(0, 60);
    if (!ids.length) bad('Choose the markets.');
    priv(res, 15);
    if (pa) return require('./sparks').get().get('pte', ids, (id) => PTE().sparkBars(id));
    const F = FEED(); return require('./sparks').get().get('fs:' + F.name, ids.filter((id) => F.instrument(id)), (id) => F.candles(id, '1h', 25, 'bulk')); }));
  app.get('/api/trade/boot', h(async (req, res) => {
    res.set('Cache-Control', 'no-store'); const H = require('../hosts'); const base = H.BASE(); const u = (kind, p) => (base ? H.urlFor(kind, p, base) : p);
    const links = { login: u('app', '/login?next=' + encodeURIComponent('/trade')), signup: u('app', '/signup?next=' + encodeURIComponent('/trade')), checkout: u('checkout', '/'), dashboard: u('app', '/'), home: u('root', '/') };
    await ENG().controls(); const mk = ENG().marketStatus();
    // v2: the current trade.v2 mode gives this user Trade 2 (the fs_tv opt-out cookie is ignored); the old page then links to ?v=2
    const V = require('./version'); let v2 = false; try { v2 = V.byMode(await V.read(), req.user || null); } catch (e) { console.error('[trade] version read', e.message); }
    if (!req.user) return { me: null, v2, links, feed: FEED().name, markets: mk };
    const me = { first: req.user.first || '', tid: req.user.tid, canTrade: req.user.status === 'active' };
    if (!me.canTrade) return { me, v2, links, feed: FEED().name, markets: mk };
    // boot?acct= opens that account; a bad id falls back to Practice and says so.
    // No acct (a link without ?acct= and no remembered choice): the newest active evaluation or funded account, else Practice.
    const want = acctParam(req); let a = null;
    if (want) a = await db().one('SELECT * FROM trade_accounts WHERE id=$1 AND user_id=$2', [want, req.user.id]);
    else if (want === null) a = await db().one("SELECT * FROM trade_accounts WHERE user_id=$1 AND kind IN ('eval','funded') AND status='active' ORDER BY created_at DESC, id DESC LIMIT 1", [req.user.id]);
    const nf = want === false || (!!want && !a); if (!a) a = await ENG().ensurePractice(req.user.id);
    const L = await listAccounts(req.user.id);
    return Object.assign({ me, v2, links, feed: FEED().name, account: await stateOf(a.id), accounts: L.accounts, practice: L.practice }, nf ? { acctNotFound: true } : {});
  }));
  app.get('/api/trade/accounts', h(async (req, res) => { res.set('Cache-Control', 'no-store'); signedIn(req); return listAccounts(req.user.id); }));
  app.get('/api/trade/account', h(async (req, res) => { res.set('Cache-Control', 'no-store'); const a = await acctOf(req); return isPte(a) ? PTE().state(a) : stateOf(a.id); }));
  app.get('/api/trade/history', h(async (req, res) => { res.set('Cache-Control', 'no-store'); const a = await acctOf(req); const k = ['orders', 'fills', 'funding'].includes(req.query.kind) ? req.query.kind : 'orders';
    // paging (engine.history checks them): limit 1-500 (default 200), before=<id> older rows, after=<id> newer rows (oldest first)
    const qs = (x) => (typeof req.query[x] === 'string' && req.query[x] !== '' ? req.query[x] : undefined);
    if (isPte(a)) return { kind: k, rows: await PTE().history(a, k, { limit: qs('limit'), before: qs('before'), after: qs('after') }) };
    return { kind: k, rows: await ENG().history(a.id, k, { limit: qs('limit'), before: qs('before'), after: qs('after') }) }; }));
  // trade writes: n per 10 s per trader (see U above). Each action has its own count, so a burst of one (orders, single cancels)
  // never refuses another; closing and Cancel All, the ways out, have their own generous ones.
  const W = (n, name) => U(n, 10000, name);
  // 'cp_' ids belong to the Copy Trading fan-out (its follower orders); a browser may not send one
  const ownCid = (b) => { if (b && typeof b.cid === 'string' && /^cp_/i.test(b.cid)) bad('The order is missing its id. Refresh the page and try again.'); };
  // the limits the order ticket shows for one market: signed out the market's own (thin markets lower), signed in this account's
  // (prop accounts: the class cap and the open-interest cap); another trader's account id is a 404 like everywhere else
  app.get('/api/trade/limits', P, h(async (req, res) => { res.set('Cache-Control', 'no-store');
    const a = req.user && req.user.status === 'active' ? await pick(req.user.id, acctParam(req)) : null; if (isPte(a)) return PTE().limits(a, clean(req.query.m, 60));
    const ins = mkt(req.query.m); await ENG().controls(); return ENG().limits(a ? a.id : null, ins.id); }));
  // each write goes through FAN().wrap(kind, account, body, call): call(info) is the route's own engine call, unchanged; for an account
  // that leads a Copy Trading group the action is recorded first and copied after the answer (never slowing or changing it)
  app.post('/api/trade/order', W(40, 'trade-order'), h(async (req) => { const a = await acctOf(req); const b = req.body || {}; ownCid(b); if (isPte(a)) noTrail(bodyOf(req)); else gate(a, b.reduceOnly === true || b.reduceOnly === 'true' ? 'reduce' : 'open');
    return FAN().wrap('order', a, bodyOf(req), (info) => (isPte(a) ? PTE().placeOrder(a, bodyOf(req), info) : ENG().placeOrder(a.id, b))); }));
  app.post('/api/trade/cancel', W(60, 'trade-cancel'), h(async (req) => { const a = await acctOf(req); return FAN().wrap('cancel', a, bodyOf(req), () => (isPte(a) ? PTE().cancel(a, bodyOf(req).id) : ENG().cancel(a.id, (req.body || {}).id))); }));
  app.post('/api/trade/cancel-all', W(20, 'trade-cancel-all'), h(async (req) => { const a = await acctOf(req); const m = (req.body || {}).market; const id = m ? (isPte(a) ? clean(m, 60) : mkt(m).id) : null;
    return FAN().wrap('cancel_all', a, { market: id }, () => (isPte(a) ? PTE().cancelAll(a, id) : ENG().cancelAll(a.id, id))); }));
  app.post('/api/trade/close', W(120, 'trade-close'), h(async (req) => { const a = await acctOf(req); const b = req.body || {}; ownCid(b); if (!isPte(a)) gate(a, 'reduce'); const id = isPte(a) ? null : mkt(b.market).id;
    return FAN().wrap('close', a, isPte(a) ? bodyOf(req) : Object.assign({}, bodyOf(req), { market: id }), (info) => (isPte(a) ? PTE().closePosition(a, bodyOf(req), info) : ENG().closePosition(a.id, id, b.cid))); }));
  app.post('/api/trade/leverage', W(30, 'trade-lev'), h(async (req) => { const a = await acctOf(req); const b = req.body || {}; if (isPte(a)) return PTE().setLeverage(a, bodyOf(req)); gate(a, 'open'); const id = mkt(b.market).id;
    return FAN().wrap('leverage', a, { market: id, lev: b.lev }, () => ENG().setLeverage(a.id, id, b.lev)); }));
  // Trade 2 routes. The engine functions (setPositionTpSl, modifyOrder, equityHistory) come with the engine lane; until then each
  // route answers 501 not_supported after the sign-in and account checks.
  // engine (PTE) accounts have no trailing stop yet (Trade 2 hides it there; this refuses an old or hand-made request)
  const noTrail = (b) => {
    if (b && b.trail != null && b.trail !== '' && b.trail !== false) bad('Trailing stops are not available on this account.', 409);
    // take profit levels and break-even / trailing after TP1 (our engine only)
    if (b && ((Array.isArray(b.tps) && b.tps.length) || b.beAfterTp1 === true || (b.trailAfterTp1 != null && b.trailAfterTp1 !== false))) bad('Take profit levels are not available on this account.', 409);

    // chase orders and a market order's own max slippage (our engine only; Trade 2 hides both there, caps.chase / no maxSlipPct)
    if (b && b.type === 'chase') bad('Chase orders are not available on this account.', 409);
    if (b && b.slip != null && b.slip !== '') bad('Max slippage is not available on this account.', 409);
  };
  const needs = (fn) => { if (typeof ENG()[fn] !== 'function') bad('This is not available yet.', 501); };
  // a halted market (board or Halt All) takes cancels only, so a new or moved trigger or price is refused before the engine's lock
  const notHalted = async (id) => { await ENG().controls(); if (mstat(id) === 'halted') require('./policy').marketGate('halted'); };
  // TP/SL on a whole position: { acct|acctId, market, tp?, sl? }; a missing field keeps it, null (or '') removes it. Reduces risk
  // only, so paused and payout-locked accounts can set it too (gate 'reduce'); removing works on a halted market, setting does not.
  // trail: { by: 'px' | 'pct', value, activation? } sets a trailing stop as the position's stop loss (our engine only; engine.trailIn checks it)
  app.post('/api/trade/tpsl', W(60, 'trade-tpsl'), h(async (req) => { const a = await acctOf(req); if (isPte(a)) { noTrail(bodyOf(req)); return FAN().wrap('tpsl', a, bodyOf(req), () => PTE().setPositionTpSl(a, bodyOf(req))); } needs('setPositionTpSl'); const b = bodyOf(req); const ins = mkt(b.market);
    const tp = pxIn(b, 'tp', 'take profit price'); const sl = pxIn(b, 'sl', 'stop loss price'); const trail = b.trail != null && b.trail !== '' && b.trail !== false ? b.trail : undefined;
    if (tp === undefined && sl === undefined && trail === undefined) bad('Enter a take profit or a stop loss price.');
    gate(a, 'reduce'); if (tp != null || sl != null || trail !== undefined) await notHalted(ins.id);
    const o = {}; if (tp !== undefined) o.tp = tp; if (sl !== undefined) o.sl = sl; if (trail !== undefined) o.trail = trail; return FAN().wrap('tpsl', a, Object.assign({ market: ins.id }, o), () => ENG().setPositionTpSl(a.id, ins.id, o)); }));
  // Move or resize a resting order: { acct|acctId, orderId, price?, size?, trigger? } -> engine.modifyOrder(acct, id, { px, sz, trigger })
  // (only the fields sent). The order must be this account's (404 otherwise, like cancel). A reduce-only, TP or SL order is a
  // 'reduce' change; anything else can add risk, so it needs an account that can open.
  app.post('/api/trade/modify', W(40, 'trade-order'), h(async (req) => { const a = await acctOf(req); if (isPte(a)) return FAN().wrap('modify', a, bodyOf(req), () => PTE().modifyOrder(a, bodyOf(req))); needs('modifyOrder'); const b = bodyOf(req);
    const id = b.orderId != null ? b.orderId : b.id; if (!(typeof id === 'number' || typeof id === 'string') || !/^\d{1,18}$/.test(String(id))) bad('That order was not found.', 404);
    const r = await db().one('SELECT market, type, reduce_only FROM trade_orders WHERE id=$1 AND acct_id=$2', [String(id), a.id]); if (!r) bad('That order was not found.', 404);
    const px = pxIn(b, 'price', 'price'); const trigger = pxIn(b, 'trigger', 'trigger price'); const sz = pxIn(b, 'size', 'size');
    if (px === null || trigger === null || sz === null) bad('Enter a new price or size above zero.'); if (px === undefined && trigger === undefined && sz === undefined) bad('Enter a new price or size.');
    gate(a, r.reduce_only || r.type === 'tp' || r.type === 'sl' ? 'reduce' : 'open'); await notHalted(r.market);
    const o = {}; if (px !== undefined) o.px = px; if (sz !== undefined) o.sz = sz; if (trigger !== undefined) o.trigger = trigger;
    return FAN().wrap('modify', a, { orderId: String(id), price: px, size: sz, trigger }, () => ENG().modifyOrder(a.id, String(id), o)); }));
  // Equity over time for the Portfolio chart: ?acct=&from=&to=&step= (epoch ms; all optional, the engine picks the defaults and
  // the limits). Read only, this account's current epoch only (engine.equityHistory).
  app.get('/api/trade/equity', U(60, 60000, 'trade-equity'), h(async (req, res) => { res.set('Cache-Control', 'no-store'); const a = await acctOf(req);
    const from = msIn(req.query, 'from'); const to = msIn(req.query, 'to'); const step = msIn(req.query, 'step'); if (from != null && to != null && from > to) bad('The start must be before the end.');
    if (isPte(a)) return PTE().equity(a, { from, to }); needs('equityHistory');
    const o = {}; if (from !== undefined) o.from = from; if (to !== undefined) o.to = to; if (step !== undefined) o.step = step;
    const pts = await ENG().equityHistory(a.id, o); return Array.isArray(pts) ? { acct: a.id, points: pts } : Object.assign({ acct: a.id }, pts); }));
  // Trade 2 status bar: the round trip to the server (nothing is read). Limited per signed-in user, so an office behind one
  // address does not share a bucket; signed out, per address
  const pingLimit = (req, res, next) => limit(60, 60000, req.user ? 'ping-u' + req.user.id : 'ping')(req, res, next);
  app.get('/api/trade/ping', pingLimit, (req, res) => { res.set('Cache-Control', 'no-store').json({ ok: true }); });
  // The trader's keyboard shortcuts, kept in users.settings.t2Keys: { actionId: 'Shift+B' | '' } (only what differs from the
  // defaults; web/trade2/src/shell/hotkeys.js decides what a key may do, so here it is only bounded text)
  app.get('/api/trade/hotkeys', h(async (req, res) => { res.set('Cache-Control', 'no-store'); signedIn(req); const u = await db().one("SELECT settings->'t2Keys' AS k FROM users WHERE id=$1", [req.user.id]); return { keys: keysIn(u && u.k) || {} }; }));
  app.post('/api/trade/hotkeys', W(30, 'trade-keys'), h(async (req) => { signedIn(req); const k = keysIn((req.body || {}).keys); if (!k) bad('Those shortcuts could not be saved.');
    await db().q("UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || $2::jsonb WHERE id=$1", [req.user.id, JSON.stringify({ t2Keys: k })]); return { ok: true, keys: k }; }));
  // Which categories the trader's notification bell leaves out, kept in users.settings.bellOff (server/notifcat.js)
  app.get('/api/trade/bell', h(async (req, res) => { res.set('Cache-Control', 'no-store'); signedIn(req); const u = await db().one("SELECT settings->'bellOff' AS o FROM users WHERE id=$1", [req.user.id]); return { off: require('../notifcat').offList(u && u.o) }; }));
  app.post('/api/trade/bell', W(30, 'trade-bell'), h(async (req) => { signedIn(req); const N = require('../notifcat'); const sent = (req.body || {}).off; if (!Array.isArray(sent) || !sent.every((x) => N.IDS.includes(x))) bad('That notification choice could not be saved.');
    const off = N.offList(sent); await db().q("UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || $2::jsonb WHERE id=$1", [req.user.id, JSON.stringify({ bellOff: off })]); return { ok: true, off }; }));
  app.post('/api/trade/reset', U(10, 3600e3, 'trade-reset', 100), h(async (req) => { const a = await acctOf(req); if (a.kind !== 'practice') bad('Only the Practice account can be reset.', 403); if ((req.body || {}).confirm !== 'RESET') bad('Confirm the reset first.'); await ENG().reset(a.id, req.user.id); return stateOf(a.id); }));

  // Portfolio > Analytics (server/analytics.js), the same figures and CSV the dashboard's /api/trader route gives. :id is this
  // trade account (123 or T123) or its FundedSky id; analytics.load reads only the signed-in trader's own, so anything else is a 404
  const anId = (v) => { const id = parseAcct(v); return id ? 'T' + id : clean(v, 40); };
  app.get('/api/trade/accounts/:id/analytics', U(60, 60000, 'trade-analytics'), h(async (req, res) => { res.set('Cache-Control', 'no-store'); signedIn(req); return require('../analytics').view(req.user, anId(req.params.id)); }));
  app.get('/api/trade/accounts/:id/analytics.csv', U(20, 60000, 'trade-analytics-csv'), async (req, res) => {
    try { signedIn(req); const f = await require('../analytics').csv(req.user, anId(req.params.id), req.query.what, req.query.range); res.set('Cache-Control', 'no-store'); res.attachment(f.name); res.type('text/csv; charset=utf-8').send(f.body); }
    catch (e) { if (!e.status) console.error('[trade] analytics csv', e.message); res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not make the file' }); }
  });

  // Risk Settings: the trader's own stricter limits (personal risk controls, server/trade/personalapi.js)
  require('./personalapi').mount(app, { h, limit: U, acctOf, ENG, isPte, bodyOf, PTE });
  // Copy Trading between the trader's own accounts (server/trade/copyapi.js, copygroups.js)
  require('./copyapi').mount(app, { h, limit: U, signedIn, bodyOf });
  // Positioning, position caps and the footer status (server/trade/marketextras.js)
  require('./marketextras').mount(app, { h, limit: U, pick, acctParam, isPte, PTE, online: ONLINE });

  // ---------- the stream ----------
  // ?acct= is checked before the stream opens (404 for a bad, unknown or other trader's id); signed out (or not allowed to trade)
  // it carries prices only. Account events are sent only for that one account.
  app.get('/api/trade/stream', (req, res) => {
    const who = req.user && req.user.status === 'active' ? req.user.id : null;
    (who ? pick(who, parseAcct(req.query.acct)) : Promise.resolve(null)).then((a) => {
      if (!req.socket || req.socket.destroyed) return;
      if (isPte(a)) return openPteStream(req, res, a);
      openStream(req, res, a ? a.id : null);
    }, (e) => {
      if (res.headersSent) return; const st = e instanceof HttpError ? e.status : 500; if (st === 500) console.error('[trade] stream', e && e.message);
      res.status(st).set('Cache-Control', 'no-store').json({ error: st === 500 ? 'Something went wrong on our side. Try again.' : e.message });
    });
  });
  // a PTE account's stream (server/pte/tradeapi.js stream): the same per-IP and total limits, closed on shutdown like the others
  function openPteStream(req, res, a) {
    const ip = String(req.ip || ''); const n = PER_IP.get(ip) || 0;
    if (n >= MAX_PER_IP || STREAMS.size >= MAX_ALL) return res.status(429).json({ error: 'Too many live connections. Close a tab and try again.' });
    PER_IP.set(ip, n + 1);
    const S = { pte: true, m: null, user: req.user.id, sess: req.sess, res, acct: a.id, timers: [] }; STREAMS.add(S);
    let end = null;
    // Copy Trading toasts for this (leading) engine account, written between the engine stream's own events
    const onCopy = (ev) => { if (ev && ev.acct === a.id) { try { res.write(`event: copy\ndata: ${JSON.stringify(ev)}\n\n`); } catch (e) { /* closed */ } } };
    const close = () => {
      if (!STREAMS.has(S)) return; STREAMS.delete(S); ONLINE.mark(S.user); const k = (PER_IP.get(ip) || 1) - 1; if (k > 0) PER_IP.set(ip, k); else PER_IP.delete(ip);
      for (const t of S.timers) clearInterval(t); FAN().bus.removeListener('copy', onCopy); if (end) end();
    };
    req.on('close', close); res.on('close', close); res.on('error', close);
    end = PTE().stream(req, res, a, S); FAN().bus.on('copy', onCopy);
  }
  function openStream(req, res, acctId) {
    // a market asked for is that market or nothing (never another market's prices under its name); the top trending one only when none was asked
    const F = FEED(); const E = require('./engine').get(); const want = clean(req.query.m, 60); const ins = want ? (INS.ID_RE.test(want) ? F.instrument(want) : null) : F.instrument(F.trending(F.list().length).find((id) => OFF().exact(id)) || 'BTC-PERP');
    const iv = HL.INTERVALS.includes(req.query.iv) ? req.query.iv : '15m';
    const ip = String(req.ip || ''); const n = PER_IP.get(ip) || 0;
    // a market not (or no longer) listed: the stream still opens with hello { market: null, unavailable } and carries mids and the
    // account, like the engine stream (server/pte/tradeapi.js); before the list has loaded it is a 503 and the browser retries
    if (!ins && !(want && F.list().length)) return res.status(503).json({ error: 'Prices are not available yet. Try again in a moment.' });
    if (n >= MAX_PER_IP || STREAMS.size >= MAX_ALL) return res.status(429).json({ error: 'Too many live connections. Close a tab and try again.' });
    PER_IP.set(ip, n + 1);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (ev, d) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`); } catch (e) { /* closed */ } };
    res.write('retry: 3000\n\n');
    const m = ins ? ins.id : null; const S = { m, user: acctId ? req.user.id : null, sess: req.sess, res, acct: acctId || null, dirty: { q: true, book: true, candle: null }, trades: [], timers: [] };
    STREAMS.add(S); let flushT = null; let flushAt = 0;
    if (m) { F.watch(m, 'book', null, true); F.watch(m, 'trades'); F.watch(m, 'ctx'); F.watch(m, 'candle', iv); }
    send('hello', Object.assign({ feed: F.name, market: m, iv, signedIn: !!S.user, status: m ? E.statusNow(m) : 'open' }, m ? {} : { unavailable: want }));
    // the focused market's quote, book and prints go out as soon as they change, at most every 100 ms (soon below)
    const onTick = (id) => { if (id === m) { S.dirty.q = true; soon(); } if (held.has(id)) marksSoon(); };
    const onBook = (id) => { if (id === m) { S.dirty.book = true; S.dirty.q = true; soon(); } };
    const onBbo = (id) => { if (id === m) { S.dirty.q = true; soon(); } };
    const onTrades = (id, L) => { if (id === m) { S.trades.push(...L); if (S.trades.length > 50) S.trades.splice(0, S.trades.length - 50); soon(); } };
    const onCandle = (id, civ, bar) => { if (id === m && civ === iv) S.dirty.candle = bar; };
    const onStatus = (id) => { if (m && id === m) { const q = F.quote(m) || {}; const st = E.statusNow(m); send('status', { id, halted: !!q.halted || st === 'halted', why: q.halted ? q.haltWhy || '' : st === 'halted' ? 'halted by FundedSky' : '', status: st }); } };
    // the control board changed a market's status: the focused market's status again, and the account (its positions' statuses)
    const onControls = () => { onStatus(m); pushAcct(); };
    F.on('tick', onTick); F.on('book', onBook); F.on('bbo', onBbo); F.on('ctx', onTick); F.on('trades', onTrades); F.on('candle', onCandle); F.on('halt', onStatus); F.on('resume', onStatus);
    // account updates for the signed-in user: a change is read 25 ms after it is announced (a fill's several events become one
    // read), one read at a time, and a change announced during a read is read again after it, so states are never sent out of order
    let acctTimer = null; let hasLive = false; let reading = false; let again = false;
    // held: the markets of the last state sent, with the mark that state used (marks below sends only the ones that moved since)
    let held = new Map();
    const readAcct = async () => {
      acctTimer = null; if (reading) { again = true; return; } reading = true;
      try { const st = await stateOf(S.acct); if (st && STREAMS.has(S)) { hasLive = !!(st.sum.positions.length || st.orders.length); held = new Map(st.sum.positions.map((p) => [p.market, p.mark])); send('acct', st); } } catch (e) { /* next time */ } finally { reading = false; }
      if (again && STREAMS.has(S)) { again = false; pushAcct(); }
    };
    const pushAcct = () => { if (!S.acct || acctTimer) return; acctTimer = setTimeout(readAcct, 25); };
    // the marks the account's figures use (engine summary: the feed's quote mark), for the markets it holds, when one moved
    const marks = () => {
      if (!held.size) return; let d = null;
      for (const [id, was] of held) { const q = F.quote(id); const mk = q && q.mark; if (mk > 0 && mk !== was) { (d = d || {})[id] = mk; held.set(id, mk); } }
      if (d) send('marks', d);
    };
    // a held market's mid or mark moved: its mark goes out at once, at most every 50 ms (the 100 ms tick below also checks, for a
    // Hyperliquid mark that has just gone stale, when the engine falls back to the mid)
    let marksTimer = null; let marksAt = 0;
    const marksSoon = () => { if (marksTimer) return; marksTimer = setTimeout(() => { marksTimer = null; marksAt = Date.now(); marks(); }, Math.max(0, 50 - (Date.now() - marksAt))); };
    const onAcct = (id) => { if (id === S.acct) pushAcct(); };
    // Copy Trading: one summary per copied action of this (leading) account, for the toast ("Copied 3 · Skipped 1")
    const onCopy = (ev) => { if (S.acct && ev && ev.acct === S.acct) send('copy', ev); };
    FAN().bus.on('copy', onCopy);
    if (S.acct) pushAcct();
    E.on('acct', onAcct); E.on('liquidated', onAcct); E.on('controls', onControls); if (m && E.statusNow(m) !== 'open') onStatus(m);
    // flush: what changed since the last one; soon(): a flush now, or 100 ms after the last one (coalesced, at most 10 a second),
    // so a book reaches the browser within 100 ms of arriving instead of waiting for a fixed tick
    function flush() {
      flushT = null; flushAt = Date.now(); if (!m || !STREAMS.has(S)) return; const D = S.dirty;
      if (D.q) { D.q = false; const q = F.quote(m); if (q) send('q', quoteOut(m, q)); }
      if (D.book) { D.book = false; const b = F.book(m); if (b) send('book', { m, bids: b.bids.slice(0, 20), asks: b.asks.slice(0, 20), t: b.t, src: b.src || null }); }
      if (S.trades.length) { send('trades', S.trades.splice(0)); }
      if (D.candle) { send('candle', D.candle); D.candle = null; }
    }
    function soon() { if (flushT) return; flushT = setTimeout(flush, Math.max(0, 100 - (Date.now() - flushAt))); }
    const tick = () => { marks(); const D = S.dirty; if (m && (D.q || D.book || D.candle || S.trades.length)) soon(); };
    const every = (ms, fn) => { const h0 = setInterval(fn, ms); S.timers.push(h0); };
    every(100, tick); if (!midsTimer) { midsTimer = setInterval(midsTick, MIDS_MS); if (midsTimer.unref) midsTimer.unref(); } every(3000, () => { if (hasLive) pushAcct(); }); every(15000, () => { try { res.write(': ping\n\n'); } catch (e) { /* closed */ } });
    // a session signed out elsewhere (or expired) stops getting account updates
    every(60000, async () => { if (!S.sess) return; try { const ok = await require('../db').one('SELECT 1 FROM sessions WHERE token=$1 AND expires_at > now()', [S.sess]); if (!ok) { send('signedout', {}); res.end(); } } catch (e) { /* keep going */ } });
    res.write(midsEvent(midsAll()));
    const close = () => {
      if (!STREAMS.has(S)) return; STREAMS.delete(S); ONLINE.mark(S.user); const k = (PER_IP.get(ip) || 1) - 1; if (k > 0) PER_IP.set(ip, k); else PER_IP.delete(ip);
      for (const t of S.timers) clearInterval(t); if (acctTimer) clearTimeout(acctTimer); if (marksTimer) clearTimeout(marksTimer); if (flushT) clearTimeout(flushT);
      F.removeListener('tick', onTick); F.removeListener('book', onBook); F.removeListener('bbo', onBbo); F.removeListener('ctx', onTick); F.removeListener('trades', onTrades); F.removeListener('candle', onCandle); F.removeListener('halt', onStatus); F.removeListener('resume', onStatus);
      E.removeListener('acct', onAcct); E.removeListener('liquidated', onAcct); E.removeListener('controls', onControls); FAN().bus.removeListener('copy', onCopy);
      if (m) { F.unwatch(m, 'book', null, true); F.unwatch(m, 'trades'); F.unwatch(m, 'ctx'); F.unwatch(m, 'candle', iv); }
    };
    req.on('close', close); res.on('close', close); res.on('error', close);
  }
}

// Start the feed and the engine (server start-up, inside db.job). TRADE_OFF=1 leaves the whole platform off (pages still load
// and say prices are unavailable).
async function start() {
  if (!require('./feed').enabled()) { console.log('[trade] off (production starts it only with TRADE_ON=1; TRADE_OFF=1 always stops it)'); return; }
  const F = require('./feed').get(); await F.start(); await require('./engine').get().start();
  // the Copy Trading fan-out: listens to the engine (breaches, liquidations), sweeps actions left by a restart and pending closes
  require('./copyfan').get().start();
}
function stop() { try { require('./copyfan').get().stop(); } catch (e) { /* not started */ } clearInterval(midsTimer); midsTimer = null; for (const S of [...STREAMS]) { for (const t of S.timers) clearInterval(t); try { S.res.end(); } catch (e) { /* already closed */ } } if (!require('./feed').enabled()) return; try { require('./engine').get().stop(); require('./feed').get().stop(); } catch (e) { /* not started */ } }
const streams = () => STREAMS.size;

module.exports = { mount, start, stop, streams, parseAcct, reasonOf, gate, labelOf, PAY_LOCK_MSG };
