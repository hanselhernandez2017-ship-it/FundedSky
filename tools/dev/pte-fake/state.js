'use strict';
/* In-memory state and rules of the fake Paper Trading Engine. Test tool only: never loaded by server/.
   Amounts are numbers rounded to 8 places inside and decimal strings on the wire. */
const { EventEmitter } = require('events');
const crypto = require('crypto');

const round = (n) => Math.round(n * 1e8) / 1e8;
const dec = (n) => (n === null || n === undefined ? null : String(Number(round(n).toFixed(8))));
const ID = /^[A-Za-z0-9._:-]{1,64}$/;
const DEC = /^-?\d+(\.\d+)?$/;
const nowUs = () => Date.now() * 1000;

class Fail extends Error {
  constructor(status, code, message, event) { super(message || code); this.status = status; this.code = code; this.event = event; }
}
const bad = (m) => new Fail(400, 'BAD_REQUEST', m);

function fields(body, required, optional = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('a JSON object is required');
  for (const k of required) if (body[k] === undefined) throw bad(k + ' is required');
  for (const k of Object.keys(body)) if (!required.includes(k) && !optional.includes(k)) throw bad('unknown field ' + k);
}
function num(v, name) {
  if (typeof v !== 'string' || !DEC.test(v)) throw bad(name + ' must be a decimal string');
  return Number(v);
}
function ident(v, name) { if (typeof v !== 'string' || !ID.test(v)) throw bad(name + ' has an invalid format'); return v; }
const sorted = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const aligned = (x, step) => Math.abs(x / step - Math.round(x / step)) < 1e-6;

// AccountConfig keys of Platform API v1 (Dec 31 2026, additionalProperties false)
const CONFIG_KEYS = ['maxLeverage', 'makerFeeRate', 'takerFeeRate', 'phase', 'dailyLossRate', 'maxDrawdownRate', 'drawdownType',
  'profitTargetRate', 'minTradingDays', 'payoutsEnabled', 'profitShareRate', 'feePerContract', 'microFeePerContract', 'schedule',
  'dailyLossAction', 'trailingLockProfit', 'maxContracts', 'maxContractsBeforePayout', 'microContractWeight', 'inactivityDays',
  'newsBlackoutSeconds', 'consistencyRate', 'shortHold', 'payoutRules', 'maxDepthShare', 'maxPositionNotional', 'stalePriceGuard',
  'tradingProfile', 'advancedTrading', 'dailyLossAmount', 'maxDrawdownAmount', 'profitTargetAmount', 'uncappedTrailing', 'breachExecution',
  'orderPolicy', 'fundingMode', 'competitionWindow', 'fundedPayout', 'programPolicy', 'feePolicy', 'behaviorPolicy', 'entryPolicy', 'marginMode'];

// The EVALUATION_V1 trading profile, from the engine team's evaluation-v1.csv (a copy next to this file; the fake reads its own copy,
// never server/, so a test compares our server's view of the profile with the engine's). id -> { fee, taker, maker, programMax,
// instrumentMax, thinMax }
const PROFILE = (() => {
  const out = new Map();
  try {
    const lines = require('fs').readFileSync(require('path').join(__dirname, 'evaluation-v1.csv'), 'utf8').trim().split(/\r?\n/);
    const head = lines.shift().split(',');
    for (const l of lines) { const r = Object.fromEntries(l.split(',').map((v, i) => [head[i], v]));
      out.set(r.instrumentId, { fee: r.feeGroup, taker: Number(r.takerFeeRate), maker: Number(r.makerFeeRate), programMax: Number(r.programMax), instrumentMax: Number(r.instrumentMax), thinMax: Number(r.effectiveIfThin) }); }
  } catch (e) { /* no CSV: the profile charges account rates */ }
  return out;
})();

// A stand-in logo (a coloured disc with the symbol). The real engine sends iconUrl as a path on the engine (production diagnostics,
// Dec 2026; its exact shape is not in the spec), so the fake lists iconUrl '/v1/instruments/<id>/icon' and serves this SVG there
// (rest.js, token needed like any /v1 read). fakeLogoSvg is also served without a token at /static/icons/<SYM>.svg.
const fakeLogoSvg = (sym, bg) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="' + bg + '"/><text x="32" y="40" font-family="Arial,sans-serif" font-size="' + (sym.length > 3 ? 15 : 20) + '" font-weight="700" fill="#fff" text-anchor="middle">' + sym + '</text></svg>';
const COLOURS = { BTC: '#E8891B', ETH: '#5B6CC9', SOL: '#7E4FD8' };
const colourOf = (sym) => COLOURS[sym] || ['#1C84DE', '#2E9E6B', '#C2453B', '#8A5CC9', '#C98A1C', '#3B8FA8'][[...String(sym)].reduce((a, c) => a + c.charCodeAt(0), 0) % 6];

// The live engine's 131 instruments (Dec 28 2026: every one <BASE>USDT-PERP, quote USDT, PERPETUAL_LINEAR, TRADING). Prices are
// rough stand-ins; BTC, ETH and SOL keep their old start prices, grids and leverage (tests rely on them).
const ENGINE_BASES = ('AAPL AAVE ADA AERO ALGO AMD AMZN APT ARB ASTER ATOM AVAX AVGO AZTEC BABA BB BCH BERA BE BMNR BNB BRENTOIL BTC CASHCAT ' +
  'CBRS CC CHIP COIN COPPER COST CRCL CRV CRWD CRWV CXMT DASH DELL DOGE DOT DRAM EIGEN ENA ETHFI ETH EWY EWZ FARTCOIN FET FIL GLW GOLD GOOGL ' +
  'GRAM GRASS HBAR HOOD HYPE ICP INIT INJ INTC IREN JUP KR200 LDO LINK LITE LIT LTC MEGA META MET MON MORPHO MRNA MRVL MSFT MSTR MU NATGAS ' +
  'NBIS NEAR NET NVDA ONDO OP ORCL PANW PENDLE PENGU PLATINUM PLTR PONS PUMP RENDER RKLB SEI SILVER SKHY SMSN SNDK SOFTBANK SOL SOXL SP500 ' +
  'SPCX SPX STRK SUI TAO TIA TRUMP TRX TSLA TSM UNITREE UNI USELESS VVV WIF WLD WLFI WTIOIL XLM XPL XRP XYZ100 ZEC ZETA ZHIPU ZRO').split(' ');
const START = { BTC: 65000, ETH: 3200, SOL: 150, BNB: 600, XRP: 0.6, DOGE: 0.15, ADA: 0.45, AVAX: 30, LINK: 15, LTC: 80, BCH: 400, DOT: 6, HYPE: 25,
  AAPL: 270, AMD: 160, AMZN: 220, AVGO: 330, BABA: 140, COIN: 300, COST: 900, GOOGL: 250, HOOD: 120, INTC: 35, META: 700, MSFT: 500, MSTR: 300,
  MU: 200, NVDA: 180, ORCL: 250, PLTR: 180, TSLA: 400, TSM: 280, CRWD: 480, NET: 200, PANW: 190, DELL: 130, MRNA: 30, MRVL: 80, SP500: 6800,
  XYZ100: 25000, KR200: 450, GOLD: 4000, SILVER: 50, COPPER: 5, PLATINUM: 1500, NATGAS: 4, BRENTOIL: 65, WTIOIL: 61, SPX: 0.9 };
const GRID = { BTC: ['0.1', '0.001', 100], ETH: ['0.01', '0.001', 100], SOL: ['0.01', '0.1', 50] };
// instrument maximum leverage the engine team gave for these (Dec 28 2026); the rest stand in at 20x
const MAXLEV = { CRWD: 3, NET: 3, WTIOIL: 10, SP500: 20 };
const startOf = (b) => START[b] || +(1 + ([...b].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 9000) / 100).toFixed(2);
const gridOf = (p) => (p >= 1000 ? ['0.1', '0.001'] : p >= 10 ? ['0.01', '0.01'] : p >= 1 ? ['0.001', '0.1'] : ['0.0001', '1']);
// BTC, ETH and SOL first (older tests read state.instruments[0] as BTC)
const FIRST = ['BTC', 'ETH', 'SOL'];
const INSTRUMENTS = FIRST.concat(ENGINE_BASES.filter((b) => !FIRST.includes(b))).map((base) => {
  const start = startOf(base); const g = GRID[base] || gridOf(start).concat([MAXLEV[base] || 20]); const instrumentId = base + 'USDT-PERP';
  return { instrumentId, base, quote: 'USDT', start, tickSize: g[0], stepSize: g[1], minQty: g[1], maxLeverage: g[2], iconUrl: '/v1/instruments/' + instrumentId + '/icon' };
});

/* Emits: 'event' (after append; sequence 0 = platform item), 'mark' (instrumentId, price), 'tokens' (subject), 'reset'. */
class State extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.setMaxListeners(0);
    this.opts = { tenantId: 'fake-tenant', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', delayMs: 100, seed: 1, ...opts };
    this.tenantId = this.opts.tenantId;
    this.reset();
  }

  reset() {
    for (const t of this.timers || []) clearTimeout(t);
    this.timers = new Set();
    this.accounts = new Map();
    this.purchases = new Map();
    // POST /_fake/volume: instrumentId -> 24h USD volume for the thin screen (null = no fresh candles); others 50,000,000
    this.volumes = new Map();
    this.tokens = new Map();
    this.controls = [];
    this.flags = [];
    this.faults = [];
    this.iconReads = [];
    this.oi = {}; this.terms = { by: {} }; this.termReads = 0;
    /* 'v1': risk snapshot on account reads and every event; 'null': risk null on reads and no risk on events (an older account) */
    this.riskMode = 'v1';
    this.apiRequests = 0;
    this.n = 0;
    this.seed = Number(this.opts.seed) >>> 0;
    // opts.bases: list only these engine bases (tests written for a short list pass ['BTC', 'ETH', 'SOL'])
    const only = Array.isArray(this.opts.bases) && this.opts.bases.length ? new Set(this.opts.bases) : null;
    this.instruments = INSTRUMENTS.filter((i) => !only || only.has(i.base)).map(({ start, ...i }) => ({ ...i, price: start, open: start, high: start, low: start,
      depth: null, feed: 'LIVE', status: 'TRADING' }));
    this.emit('reset');
  }

  id(prefix) { return prefix + '-' + (++this.n) + '-' + crypto.randomBytes(3).toString('hex'); }

  later(fn) {
    if (!this.opts.delayMs) return setImmediate(fn);
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, this.opts.delayMs);
    this.timers.add(t);
  }

  /* ---------- tokens ---------- */
  issueToken({ role, subject, ttlSec = 900, accounts = [] }) {
    if (!['platform', 'reviewer', 'trader'].includes(role)) throw bad('role must be platform, reviewer or trader');
    ident(subject, 'subject');
    if (!Number.isInteger(ttlSec) || ttlSec < 60 || ttlSec > 3600) throw bad('ttlSec must be 60 to 3600');
    if (!Array.isArray(accounts) || accounts.length > 100) throw bad('accounts must be an array of up to 100 ids');
    accounts.forEach((a) => ident(a, 'accounts'));
    if (accounts.length && role !== 'trader') throw bad('accounts is for traders only');
    const token = 'fake.' + crypto.randomBytes(24).toString('base64url');
    const expiresAtMs = Date.now() + ttlSec * 1000;
    this.tokens.set(token, { role, subject, accounts, expiresAtMs });
    return { token, expiresAtMs };
  }

  /* claims of a live token, or null */
  auth(token) {
    const c = this.tokens.get(token);
    return c && c.expiresAtMs > Date.now() ? c : null;
  }

  expireTokens(subject) {
    const gone = [...this.tokens.values()].filter((c) => !subject || c.subject === subject);
    gone.forEach((c) => { c.expiresAtMs = Date.now() - 1; });
    this.emit('tokens', subject);
    return gone.length;
  }

  canRead(claims, a) {
    return claims.role !== 'trader' || a.traderId === claims.subject || claims.accounts.includes(a.accountId);
  }

  account(id) { return this.accounts.get(id) || null; }

  /* throws 404 when unknown or another trader's */
  requireAccount(id, claims) {
    const a = this.account(id);
    if (!a || (claims && !this.canRead(claims, a))) throw new Fail(404, 'NOT_FOUND', 'account not found');
    return a;
  }

  /* ---------- journal ---------- */
  push(a, type, data = {}, extra) {
    const ev = { eventId: this.id('ev'), tenantId: this.tenantId, accountId: a.accountId, sequence: a.journal.length + 1, tsUs: nowUs(), type, data };
    /* extra top-level fields (POST /_fake/event: risk, inputTsUs) */
    if (extra && typeof extra === 'object') for (const [k, v] of Object.entries(extra)) if (!(k in ev)) ev[k] = v;
    if (!('risk' in ev)) { const risk = this.risk(a, ev.sequence); if (risk) ev.risk = risk; }
    a.journal.push(ev);
    a.updatedTsUs = ev.tsUs;
    this.emit('event', ev);
    return ev;
  }

  platformEvent(type, data = {}, accountId = '') {
    const ev = { eventId: this.id('ev'), tenantId: this.tenantId, accountId, sequence: 0, tsUs: nowUs(), type, data };
    this.emit('event', ev);
    return ev;
  }

  events(accountId) {
    const a = this.account(accountId);
    return a ? a.journal : null;
  }

  reject(a, type, code, data, message) {
    const ev = this.push(a, type, { ...data, reason: code });
    throw new Fail(422, code, message || code.toLowerCase().replace(/_/g, ' '), ev);
  }

  /* ---------- prices ---------- */
  instrument(id) {
    const i = this.instruments.find((x) => x.instrumentId === id);
    if (!i) throw new Fail(404, 'NOT_FOUND', 'unknown instrument');
    return i;
  }

  mark(id) { return this.instrument(id).price; }

  feedState(id) { return this.instrument(id).feed; }

  quote(id) {
    const i = this.instrument(id), t = Number(i.tickSize);
    return { bid: round(i.price - t), ask: round(i.price + t) };
  }

  setMark(id, price) {
    const i = this.instrument(id), t = Number(i.tickSize);
    if (!(price > 0)) throw bad('price must be positive');
    i.price = round(Math.round(price / t) * t);
    i.high = Math.max(i.high, i.price);
    i.low = Math.min(i.low, i.price);
    this.emit('mark', id, i.price);
    for (const a of this.accounts.values()) {
      if (a.status !== 'ACTIVE') continue;
      this.match(a, id);
      this.checkRules(a);
    }
    return i.price;
  }

  setFeed(id, feedState) {
    this.instrument(id).feed = feedState;
    if (feedState === 'LIVE') this.setMark(id, this.mark(id));
  }

  rand() {
    let t = (this.seed = (this.seed + 0x6D2B79F5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  walk(steps = 1) {
    for (let s = 0; s < steps; s++) {
      for (const i of this.instruments) if (i.feed === 'LIVE') this.setMark(i.instrumentId, i.price * (1 + (this.rand() - 0.5) * 0.001));
    }
  }

  unrealized(a) {
    let u = 0;
    for (const [id, p] of a.positions) u += (this.mark(id) - p.entry) * p.qty;
    return round(u);
  }

  equity(a) { return round(a.balance + this.unrealized(a)); }

  /* ---------- accounts ---------- */
  createAccount(body) {
    fields(body, ['accountId', 'traderId', 'initialBalance', 'config'], ['purchaseId']);
    ident(body.accountId, 'accountId');
    ident(body.traderId, 'traderId');
    if (body.purchaseId !== undefined) ident(body.purchaseId, 'purchaseId');
    const initial = num(body.initialBalance, 'initialBalance');
    const signature = JSON.stringify(sorted(body));
    const old = this.account(body.accountId);
    if (old) {
      if (old.signature === signature) return { status: 200, body: { accountId: old.accountId, replayed: true } };
      throw new Fail(409, 'ALREADY_EXISTS', 'account already exists');
    }
    // one account per purchase and phase (guide: "Each tenant can bind one account per purchase and phase")
    const pkey = body.purchaseId !== undefined && body.config && typeof body.config === 'object' ? body.purchaseId + '|' + body.config.phase : null;
    if (pkey && this.purchases.has(pkey) && this.purchases.get(pkey) !== body.accountId) throw new Fail(409, 'ALREADY_EXISTS', 'purchase already bound to another account in this phase');
    const c = body.config;
    const invalid = (m) => new Fail(422, 'INVALID_CONFIG', m);
    if (!c || typeof c !== 'object') throw bad('config must be an object');
    for (const k of Object.keys(c)) if (!CONFIG_KEYS.includes(k)) throw bad('unknown field config.' + k);
    for (const k of ['maxLeverage', 'makerFeeRate', 'takerFeeRate', 'phase']) if (c[k] === undefined) throw bad('config.' + k + ' is required');
    for (const k of Object.keys(c)) if (/Rate$|Share$|Notional$|LockProfit$|Amount$/.test(k)) num(c[k], 'config.' + k);
    if (!(initial > 0)) throw invalid('initialBalance must be positive');
    if (!Number.isInteger(c.maxLeverage) || c.maxLeverage < 1) throw invalid('maxLeverage must be a positive integer');
    if (c.payoutRules && c.maxDrawdownRate && !c.payoutRules.floorAfterPayout) throw invalid('payoutRules.floorAfterPayout is required with maxDrawdownRate');
    if (c.schedule && !c.schedule.timezone) throw invalid('schedule.timezone is required');
    this.checkV1(c, invalid);
    const a = {
      accountId: body.accountId, traderId: body.traderId, signature, config: c, status: 'ACTIVE', statusReason: '',
      initialBalance: initial, limitBase: initial, baseline: initial, balance: initial, createdTsUs: nowUs(), updatedTsUs: nowUs(),
      journal: [], positions: new Map(), orders: new Map(), fills: [], payouts: [], adjustments: new Map(), equityPoints: [],
      managed: new Set(), working: new Map(), levRequests: new Set(),
      mode: 'OPEN', dayStart: initial, peak: initial, tradingDay: 1, days: new Set(), paused: false,
      sodBalance: initial, sodEquity: initial, peakClosed: initial, peakEq: initial,
      /* CLOSED_BALANCE_TRAILING (guide "Closed balance drawdown"): the working peak of the closed balance and the attained floor
         (risk.maxLossLevel); peakClosed above is the reporting peak (risk.peakClosedBalance). See cbtSample and adjust */
      cbt: null,
    };
    if (c.drawdownType === 'CLOSED_BALANCE_TRAILING') a.cbt = { peak: initial, floor: null };
    if (a.cbt) a.cbt.floor = round(initial - this.lossLimit(a));
    a.purchaseId = body.purchaseId;
    // the active terms (v1 currentConfig / effectiveConfig), apart from config (the original terms), as on the engine
    a.current = JSON.parse(JSON.stringify(c));
    this.accounts.set(a.accountId, a);
    if (pkey) this.purchases.set(pkey, a.accountId);
    const event = this.push(a, 'ACCOUNT_CREATED', { traderId: a.traderId, initialBalance: body.initialBalance, config: c });
    this.push(a, 'PHASE_STARTED', { phase: c.phase });
    return { status: 201, body: { accountId: a.accountId, event } };
  }

  // The v1 conditions the fake checks (guide and openapi AccountConfig); the real gateway checks more
  checkV1(c, invalid) {
    const ENUM = { drawdownType: ['STATIC', 'TRAILING', 'EOD_TRAILING', 'CLOSED_BALANCE_TRAILING'], breachExecution: ['BOOK', 'MARK'], fundingMode: ['VENUE', 'HOURLY', 'OFF'], marginMode: ['CROSS', 'ISOLATED'] };
    for (const [k, v] of Object.entries(ENUM)) if (c[k] !== undefined && !v.includes(c[k])) throw bad('config.' + k + ' must be one of ' + v.join(', '));
    if (c.breachExecution === 'MARK' && c.stalePriceGuard !== true) throw invalid('breachExecution MARK requires stalePriceGuard=true');
    if (c.drawdownType === 'CLOSED_BALANCE_TRAILING' && !c.maxDrawdownRate && !c.maxDrawdownAmount) throw invalid('CLOSED_BALANCE_TRAILING requires a drawdown limit');
    if (c.drawdownType === 'CLOSED_BALANCE_TRAILING' && c.trailingLockProfit && Number(c.trailingLockProfit) !== 0) throw invalid('omit trailingLockProfit with CLOSED_BALANCE_TRAILING');
    if (c.payoutsEnabled === true && !c.profitShareRate) throw invalid('profitShareRate is required when payoutsEnabled is true');
    const t = c.tradingProfile;
    if (t !== undefined) {
      if (!t || typeof t !== 'object' || t.version !== 'EVALUATION_V1') throw bad('config.tradingProfile.version must be EVALUATION_V1');
      if (!Array.isArray(t.thinInstrumentIds)) throw bad('config.tradingProfile.thinInstrumentIds is required');
      if (c.maxLeverage !== 10) throw invalid('EVALUATION_V1 requires maxLeverage 10');
      if ((t.thinVolumeThresholdUsd === undefined) !== (t.thinSnapshotUs === undefined)) throw invalid('supply thinVolumeThresholdUsd and thinSnapshotUs together');
      if (t.thinMaxLeverage !== undefined && !(Number.isInteger(t.thinMaxLeverage) && t.thinMaxLeverage >= 1 && t.thinMaxLeverage <= 10)) throw bad('thinMaxLeverage must be 1 to 10');
    }
    const op = c.orderPolicy;
    if (op !== undefined) {
      if (!op || typeof op !== 'object') throw bad('config.orderPolicy must be an object');
      if (op.maxOpenOrders !== undefined && !(Number.isInteger(op.maxOpenOrders) && op.maxOpenOrders >= 1 && op.maxOpenOrders <= 200)) throw bad('orderPolicy.maxOpenOrders must be 1 to 200');
      if (op.marketSlippageRate !== undefined && op.marketSlippageRate !== null && !(num(op.marketSlippageRate, 'orderPolicy.marketSlippageRate') > 0 && Number(op.marketSlippageRate) < 1)) throw invalid('marketSlippageRate must be in (0, 1)');
    }
  }

  // EVALUATION_V1 on this account: the profile row of an instrument, else null
  profileRow(a, instrumentId) { const t = a.config.tradingProfile; return t && t.version === 'EVALUATION_V1' ? PROFILE.get(instrumentId) || null : null; }
  thin(a, instrumentId) { const t = a.config.tradingProfile || {}; return [].concat(t.thinInstrumentIds || [], t.volumeThinInstrumentIds || []).includes(instrumentId); }
  // fee rates for a fill: feePolicy.markets, then the profile, then the account (guide: "feePolicy.markets overrides kinds, then tradingProfile and base rates apply")
  feeRates(a, instrumentId) {
    const fp = a.config.feePolicy; const m = fp && Array.isArray(fp.markets) ? fp.markets.find((x) => x.key === instrumentId) : null;
    if (m) return { maker: Number(m.makerFeeRate), taker: Number(m.takerFeeRate), source: 'INSTRUMENT' };
    const p = this.profileRow(a, instrumentId); if (p) return { maker: p.maker, taker: p.taker, source: 'PROFILE' };
    return { maker: Number(a.config.makerFeeRate), taker: Number(a.config.takerFeeRate), source: 'ACCOUNT' };
  }
  // the lowest of account, instrument, program group and (thin markets) thin caps
  levCap(a, inst) {
    const p = this.profileRow(a, inst.instrumentId); let cap = Math.min(a.config.maxLeverage, inst.maxLeverage);
    if (p) { cap = Math.min(a.config.maxLeverage, p.instrumentMax, p.programMax); if (this.thin(a, inst.instrumentId)) cap = Math.min(cap, a.config.tradingProfile.thinMaxLeverage || 3); }
    return cap;
  }

  modes(a, instrumentId) {
    const rank = ['OPEN', 'CLOSE_ONLY', 'FLATTEN', 'HALT'];
    const out = { platform: a.mode, operator: 'OPEN' };
    for (const c of this.controls) {
      if (c.instrumentId && c.instrumentId !== instrumentId) continue;
      const k = c.setBy === 'OPERATOR' ? 'operator' : 'platform';
      if (rank.indexOf(c.mode) > rank.indexOf(out[k])) out[k] = c.mode;
    }
    return out;
  }

  /* ---------- orders ---------- */
  openOrders(a) { return [...a.orders.values()].filter((o) => o.status === 'OPEN'); }

  checkQty(a, inst, qty, clientOrderId) {
    if (!(qty >= Number(inst.minQty)) || !aligned(qty, Number(inst.stepSize))) this.reject(a, 'ORDER_REJECTED', 'INVALID_QTY', { clientOrderId });
  }

  checkTick(a, inst, price, clientOrderId) {
    if (!(price > 0) || !aligned(price, Number(inst.tickSize))) this.reject(a, 'ORDER_REJECTED', 'INVALID_TICK', { clientOrderId });
  }

  triggered(type, side, mark, stop) {
    const up = (type === 'STOP_MARKET') === (side === 'BUY');
    return up ? mark >= stop : mark <= stop;
  }

  newOrder(a, o) {
    const order = { orderId: this.id('o'), filledQty: 0, limitPrice: null, stopPrice: null, reduceOnly: false, status: 'OPEN',
      triggered: false, reason: '', createdTsUs: nowUs(), updatedTsUs: nowUs(), ocoGroup: null, bracket: null, live: false, ...o };
    a.orders.set(order.clientOrderId, order);
    const data = { clientOrderId: order.clientOrderId, instrumentId: order.instrumentId, side: order.side, type: order.type,
      tif: order.tif, qty: dec(order.qty), reduceOnly: order.reduceOnly };
    if (order.limitPrice !== null) data.limitPrice = dec(order.limitPrice);
    if (order.stopPrice !== null) data.stopPrice = dec(order.stopPrice);
    if (order.ocoGroup) data.ocoGroup = order.ocoGroup;
    if (order.bracket) data.bracket = order.bracketWire;
    order.accepted = this.push(a, 'ORDER_ACCEPTED', { orderId: order.orderId, order: data });
    return order;
  }

  usedIds(a, clientOrderId) {
    if (a.orders.has(clientOrderId)) this.reject(a, 'ORDER_REJECTED', 'DUPLICATE_CLIENT_ORDER_ID', { clientOrderId });
  }

  tradable(a, inst, reducing, clientOrderId) {
    const no = (code) => this.reject(a, 'ORDER_REJECTED', code, { clientOrderId });
    if (a.status === 'CLOSED') no('ACCOUNT_CLOSED');
    if (a.status !== 'ACTIVE') no('ACCOUNT_LOCKED');
    if (a.paused) no('TRADING_PAUSED');
    // POST /rules (rulecmd.js): the platform's PAUSE_TRADING, and a market halted on this account (exits included)
    if (a.platformPaused) no('TRADING_PAUSED');
    if (a.config && a.config.orderPolicy && Array.isArray(a.config.orderPolicy.markets) && a.config.orderPolicy.markets.some((m) => m && m.instrumentId === inst.instrumentId && m.halted === true)) no('TRADING_HALTED');
    if (inst.status !== 'TRADING') no('INSTRUMENT_NOT_TRADABLE');
    if (inst.feed !== 'LIVE') no('FEED_NOT_LIVE');
    const m = this.modes(a, inst.instrumentId);
    if (m.platform === 'HALT' || m.operator === 'HALT') no('TRADING_HALTED');
    if (!reducing && (m.platform !== 'OPEN' || m.operator !== 'OPEN')) no('CLOSE_ONLY_MODE');
  }

  placeOrder(a, body) {
    fields(body, ['clientOrderId', 'instrumentId', 'side', 'type', 'qty'], ['tif', 'limitPrice', 'stopPrice', 'reduceOnly', 'bracket', 'trailing', 'slippageRate', 'chase']);
    const cid = ident(body.clientOrderId, 'clientOrderId');
    const { side, type } = body;
    if (!['BUY', 'SELL'].includes(side)) throw bad('side must be BUY or SELL');
    if (!['MARKET', 'LIMIT', 'STOP_MARKET', 'TAKE_PROFIT_MARKET', 'STOP_LIMIT', 'TRAILING_STOP', 'CHASE'].includes(type)) throw bad('unknown order type');
    const tif = body.tif || (type === 'LIMIT' || type === 'STOP_LIMIT' ? 'GTC' : type === 'CHASE' ? 'POST_ONLY' : 'IOC');
    if (!['GTC', 'IOC', 'FOK', 'POST_ONLY'].includes(tif)) throw bad('unknown tif');
    if (type === 'STOP_LIMIT') { if (!['GTC', 'IOC'].includes(tif)) throw bad('STOP_LIMIT accepts GTC or IOC'); }
    else if (type === 'CHASE') { if (tif !== 'POST_ONLY') throw bad('CHASE is POST_ONLY only'); }
    else if (type !== 'LIMIT' && body.tif && tif !== 'IOC') throw bad('only limit orders allow ' + tif);
    const qty = num(body.qty, 'qty');
    const limitPrice = type === 'LIMIT' || type === 'STOP_LIMIT' ? num(body.limitPrice, 'limitPrice') : null;
    const stopPrice = /_MARKET$/.test(type) || type === 'STOP_LIMIT' ? num(body.stopPrice, 'stopPrice') : null;
    const reduceOnly = !!body.reduceOnly;
    let trailing = null;
    if (body.trailing !== undefined || type === 'TRAILING_STOP') {
      const t = body.trailing || {};
      fields(t, [], ['rate', 'distance', 'activationPrice']);
      if (type !== 'TRAILING_STOP' || !reduceOnly || (t.rate === undefined) === (t.distance === undefined)) throw bad('TRAILING_STOP requires reduceOnly and exactly one of rate or distance');
      trailing = {};
      if (t.rate !== undefined) { trailing.rate = num(t.rate, 'trailing.rate'); if (trailing.rate < 0.001 || trailing.rate > 0.5) throw bad('trailing.rate must be 0.001 to 0.50'); }
      if (t.distance !== undefined) trailing.distance = num(t.distance, 'trailing.distance');
      if (t.activationPrice !== undefined) trailing.activationPrice = num(t.activationPrice, 'trailing.activationPrice');
    }
    let slippage = null;
    if (body.slippageRate !== undefined) {
      slippage = num(body.slippageRate, 'slippageRate');
      const max = a.config.orderPolicy && a.config.orderPolicy.marketSlippageRate;
      if (type !== 'MARKET' || !(slippage > 0 && slippage < 1) || (max && slippage > Number(max))) throw bad('slippageRate: MARKET only, within the account limit');
    }
    let chase = null;
    if (body.chase !== undefined || type === 'CHASE') {
      const c = body.chase || {};
      fields(c, ['bookSide', 'priceLimit', 'stepTicks', 'intervalMs', 'durationMs'], []);
      if (type !== 'CHASE' || limitPrice !== null || body.stopPrice !== undefined || body.bracket !== undefined) throw bad('invalid chase');
      if (!['BID', 'ASK'].includes(c.bookSide) || !(c.stepTicks >= 1 && c.stepTicks <= 10000) || !(c.intervalMs >= 100 && c.intervalMs <= 60000) || !(c.durationMs >= 1000 && c.durationMs <= 86400000) || c.intervalMs > c.durationMs) throw bad('invalid chase');
      chase = { ...c };
    }
    let bracket = null;
    if (body.bracket !== undefined) {
      fields(body.bracket, [], ['stopLossPrice', 'takeProfitPrice', 'takeProfits']);
      bracket = {};
      if (body.bracket.stopLossPrice !== undefined) bracket.sl = num(body.bracket.stopLossPrice, 'stopLossPrice');
      if (body.bracket.takeProfitPrice !== undefined) bracket.tp = num(body.bracket.takeProfitPrice, 'takeProfitPrice');
      if (body.bracket.takeProfits !== undefined) bracket.tps = this.targets(body.bracket, qty, cid);
      if (reduceOnly || (bracket.sl === undefined && bracket.tp === undefined && !bracket.tps) || cid.length > 61) throw bad('invalid bracket');
    }
    const inst = this.instrument(body.instrumentId);
    this.usedIds(a, cid);
    this.personalGate(a, reduceOnly, cid);
    const no = (code) => this.reject(a, 'ORDER_REJECTED', code, { clientOrderId: cid });
    this.tradable(a, inst, reduceOnly, cid);
    this.checkQty(a, inst, qty, cid);
    if (limitPrice !== null) this.checkTick(a, inst, limitPrice, cid);
    if (stopPrice !== null) this.checkTick(a, inst, stopPrice, cid);
    if (bracket) for (const p of [bracket.sl, bracket.tp, ...(bracket.tps || []).map((t) => t.price)]) if (p !== undefined) this.checkTick(a, inst, p, cid);
    this.permit(a, type, bracket, no);
    if (bracket && bracket.tps && this.openOrders(a).some((o) => o.instrumentId === inst.instrumentId && ((o.bracket && o.bracket.tps) || a.managed.has(o.ocoGroup)))) no('INVALID_ORDER');
    const slots = bracket ? (bracket.sl !== undefined) + (bracket.tp !== undefined) + (bracket.tps ? bracket.tps.length : 0) : 0;
    const policy = a.config.orderPolicy;
    if (this.openOrders(a).length + (policy ? this.reserved(a) + slots : 0) >= (policy && policy.maxOpenOrders || 50)) no('MAX_OPEN_ORDERS');
    if (stopPrice !== null && this.triggered(type === 'STOP_LIMIT' ? 'STOP_MARKET' : type, side, inst.price, stopPrice)) no('WOULD_IMMEDIATELY_TRIGGER');
    if (slippage !== null && !reduceOnly) {
      const q = this.quote(inst.instrumentId); const worst = side === 'BUY' ? q.ask : q.bid;
      if (Math.abs(worst - inst.price) / inst.price > slippage || (inst.depth !== null && inst.depth < qty)) no('DEPTH_EXCEEDED');
    }
    const held = a.positions.get(inst.instrumentId);
    const signed = side === 'BUY' ? qty : -qty;
    if (reduceOnly) {
      if (!held || Math.sign(held.qty) === Math.sign(signed)) no('REDUCE_ONLY_REJECTED');
    } else {
      this.checkExposure(a, inst, signed, limitPrice || stopPrice || (chase ? Number(chase.priceLimit) : inst.price), no);
    }
    // a chase order rests at the best price of the side it follows, within its limit
    const rest = chase ? this.chasePrice(inst.instrumentId, side, chase) : limitPrice;
    const order = this.newOrder(a, { clientOrderId: cid, instrumentId: inst.instrumentId, side, type, tif, qty, limitPrice: rest, stopPrice,
      reduceOnly, bracket, bracketWire: body.bracket, trailing, chase, slippageRate: slippage });
    this.later(() => this.activate(a, order));
    return { status: 201, body: { orderId: order.orderId, clientOrderId: cid, event: order.accepted } };
  }

  checkExposure(a, inst, signed, price, no) {
    const held = a.positions.get(inst.instrumentId);
    let total = Math.abs((held ? held.qty : 0) + signed) * price;
    for (const [id, p] of a.positions) if (id !== inst.instrumentId) total += Math.abs(p.qty) * this.mark(id);
    const c = a.config;
    if (c.maxPositionNotional && total > Number(c.maxPositionNotional)) no('MAX_POSITION');
    let margin = total;
    for (const [id, p] of a.positions) if (id !== inst.instrumentId) margin -= Math.abs(p.qty) * this.mark(id);
    margin /= this.workingLev(a, inst);
    for (const [id, p] of a.positions) if (id !== inst.instrumentId) margin += Math.abs(p.qty) * this.mark(id) / this.workingLev(a, this.instrument(id));
    if (margin > this.equity(a)) no('INSUFFICIENT_MARGIN');
  }

  /* ---------- v1 optional orders and working leverage ---------- */
  workingLev(a, inst) { const w = a.working.get(inst.instrumentId); return w ? Math.min(w, this.levCap(a, inst)) : this.levCap(a, inst); }

  // advancedTrading and the orderPolicy allowlist (the refusal code is an assumption)
  permit(a, type, bracket, no) {
    const c = a.config; const list = c.orderPolicy && c.orderPolicy.allowedOrderTypes;
    if ((['STOP_LIMIT', 'TRAILING_STOP', 'CHASE'].includes(type) || (bracket && bracket.tps)) && c.advancedTrading !== true) no('INVALID_ORDER');
    if (list && !list.includes(type)) no('INVALID_ORDER');
  }

  // protective places held for open entries whose legs do not exist yet
  reserved(a) {
    let n = 0;
    for (const o of this.openOrders(a)) {
      if (!o.bracket || o.reduceOnly) continue;
      const have = this.openOrders(a).filter((x) => x.ocoGroup === o.clientOrderId && x !== o).length;
      n += Math.max(0, (o.bracket.sl !== undefined) + (o.bracket.tp !== undefined) + (o.bracket.tps ? o.bracket.tps.length : 0) - have);
    }
    return n;
  }

  // takeProfits: 1 to 3 distinct levels with a shared stop (required here: an assumption), sizes within qty
  targets(body, qty, cid) {
    const T = body.takeProfits;
    if (!Array.isArray(T) || !T.length || T.length > 3 || body.takeProfitPrice !== undefined || body.stopLossPrice === undefined || cid.length > 48) throw bad('invalid takeProfits');
    const out = T.map((t) => { fields(t, ['price', 'qty'], []); return { price: num(t.price, 'takeProfits.price'), qty: num(t.qty, 'takeProfits.qty') }; });
    if (new Set(out.map((t) => t.price)).size !== out.length || out.some((t) => !(t.qty > 0)) || out.reduce((s, t) => s + t.qty, 0) > qty + 1e-9) throw bad('invalid takeProfits');
    return out;
  }

  chasePrice(instrumentId, side, chase) {
    const q = this.quote(instrumentId); const tick = Number(this.instrument(instrumentId).tickSize);
    const own = side === 'BUY' ? 'BID' : 'ASK';
    const px = chase.bookSide === own ? (side === 'BUY' ? q.bid : q.ask) : round(side === 'BUY' ? q.ask - tick : q.bid + tick);
    const lim = Number(chase.priceLimit);
    return side === 'BUY' ? Math.min(px, lim) : Math.max(px, lim);
  }

  trail(a, o, mark) {
    const t = o.trailing; const sell = o.side === 'SELL'; const tick = Number(this.instrument(o.instrumentId).tickSize);
    if (t.extreme === undefined && t.activationPrice !== undefined && (sell ? mark < t.activationPrice : mark > t.activationPrice)) return;
    if (t.extreme !== undefined && (sell ? mark <= t.extreme : mark >= t.extreme)) return;
    t.extreme = mark;
    const d = t.distance !== undefined ? t.distance : mark * t.rate;
    const raw = (mark + (sell ? -d : d)) / tick;
    o.stopPrice = round((sell ? Math.floor(raw + 1e-9) : Math.ceil(raw - 1e-9)) * tick);
    this.push(a, 'TRAILING_STOP_UPDATED', { orderId: o.orderId, extreme: dec(t.extreme), stopPrice: dec(o.stopPrice), markRef: this.ref(o.instrumentId) });
  }

  setLeverage(a, body) {
    fields(body, ['requestId', 'instrumentId', 'leverage'], []);
    const inst = this.instrument(body.instrumentId); const lev = body.leverage;
    const no = (code) => this.reject(a, 'ORDER_REJECTED', code, {});
    const p = a.config.orderPolicy;
    const allowed = p && p.allowLeverageChange !== undefined ? p.allowLeverageChange : a.config.advancedTrading === true;
    if (!allowed) no('INVALID_ORDER');
    // POST /rules (rulecmd.js): a pause or a halt of this market also blocks leverage changes (guide)
    if (a.platformPaused) no('TRADING_PAUSED');
    if (a.config.orderPolicy && Array.isArray(a.config.orderPolicy.markets) && a.config.orderPolicy.markets.some((m) => m && m.instrumentId === inst.instrumentId && m.halted === true)) no('TRADING_HALTED');
    if (a.levRequests.has(body.requestId)) no('DUPLICATE_LEVERAGE_REQUEST');
    if (!Number.isInteger(lev) || lev < 1 || lev > this.levCap(a, inst)) no('MAX_LEVERAGE');
    let margin = 0;
    for (const [id, pos] of a.positions) margin += Math.abs(pos.qty) * this.mark(id) / (id === inst.instrumentId ? lev : this.workingLev(a, this.instrument(id)));
    for (const o of this.openOrders(a)) if (!o.reduceOnly && o.instrumentId === inst.instrumentId) margin += (o.qty - o.filledQty) * (o.limitPrice || o.stopPrice || inst.price) / lev;
    if (margin > this.equity(a)) no('INSUFFICIENT_MARGIN');
    a.levRequests.add(body.requestId);
    const previous = this.workingLev(a, inst);
    a.working.set(inst.instrumentId, lev);
    return { status: 200, body: { event: this.push(a, 'LEVERAGE_CHANGED', { requestId: body.requestId, instrumentId: inst.instrumentId, previousLeverage: previous, leverage: lev }) } };
  }

  /* first look at a new or amended order, after the delay */
  activate(a, o) {
    if (o.status !== 'OPEN' || a.status !== 'ACTIVE') return;
    o.live = true;
    if (o.type === 'MARKET') {
      const q = this.quote(o.instrumentId);
      this.fill(a, o, o.side === 'BUY' ? q.ask : q.bid, 'TAKER');
      if (o.status === 'OPEN') this.cancel(a, o, 'insufficient_depth');
    } else if (o.type === 'TRAILING_STOP') {
      this.trail(a, o, this.mark(o.instrumentId));
    } else if (o.type === 'CHASE') {
      o.live = true;
    } else if (o.type === 'LIMIT') {
      const q = this.quote(o.instrumentId), px = o.side === 'BUY' ? q.ask : q.bid;
      const crosses = o.side === 'BUY' ? px <= o.limitPrice : px >= o.limitPrice;
      if (crosses && o.tif === 'POST_ONLY') this.cancel(a, o, 'post_only_would_cross');
      else if (crosses) this.fill(a, o, px, 'TAKER');
      if (o.status === 'OPEN' && (o.tif === 'IOC' || o.tif === 'FOK')) this.cancel(a, o, o.tif.toLowerCase() + '_not_filled');
    } else {
      this.match(a, o.instrumentId);
    }
    this.checkRules(a);
  }

  /* resting orders against the current mark */
  match(a, instrumentId) {
    const inst = this.instrument(instrumentId);
    if (inst.feed !== 'LIVE') return;
    for (const o of this.openOrders(a)) {
      if (o.instrumentId !== instrumentId || !o.live || o.status !== 'OPEN') continue;
      if (o.type === 'LIMIT' || (o.type === 'STOP_LIMIT' && o.triggered)) {
        const through = o.side === 'BUY' ? inst.price < o.limitPrice : inst.price > o.limitPrice;
        if (through) this.fill(a, o, o.limitPrice, 'MAKER');
      } else if (o.type === 'CHASE') {
        // filled when the mark passes through it, else it follows the book; it ends with its duration
        if (nowUs() - o.createdTsUs > o.chase.durationMs * 1000) { this.cancel(a, o, 'chase_expired'); continue; }
        if (o.side === 'BUY' ? inst.price < o.limitPrice : inst.price > o.limitPrice) { this.fill(a, o, o.limitPrice, 'MAKER'); continue; }
        const next = this.chasePrice(instrumentId, o.side, o.chase);
        if (next !== o.limitPrice) {
          const previous = o.limitPrice; o.limitPrice = next; o.updatedTsUs = nowUs();
          this.push(a, 'CHASE_REPRICED', { orderId: o.orderId, previousPrice: dec(previous), limitPrice: dec(next), remainingQty: dec(round(o.qty - o.filledQty)) });
        }
      } else if (o.type === 'STOP_LIMIT') {
        const q = this.quote(instrumentId); const px = o.side === 'BUY' ? q.ask : q.bid;
        if (o.side === 'BUY' ? px < o.stopPrice : px > o.stopPrice) continue;
        o.triggered = true;
        this.push(a, 'ORDER_TRIGGERED', { orderId: o.orderId, triggerRef: this.ref(instrumentId) });
        if (o.side === 'BUY' ? px <= o.limitPrice : px >= o.limitPrice) this.fill(a, o, px, 'TAKER');
        if (o.status === 'OPEN' && o.tif === 'IOC') this.cancel(a, o, 'ioc_not_filled');
      } else if (o.stopPrice !== null && this.triggered(o.type === 'TRAILING_STOP' ? 'STOP_MARKET' : o.type, o.side, inst.price, o.stopPrice)) {
        o.triggered = true;
        this.push(a, 'ORDER_TRIGGERED', { orderId: o.orderId, triggerRef: this.ref(instrumentId) });
        const q = this.quote(instrumentId);
        this.fill(a, o, o.side === 'BUY' ? q.ask : q.bid, 'TAKER');
        if (o.status === 'OPEN') this.cancel(a, o, 'insufficient_depth');
      } else if (o.type === 'TRAILING_STOP') {
        this.trail(a, o, inst.price);
      }
    }
  }

  ref(instrumentId) {
    return { venue: 'BINANCE_USDM', venueSymbol: instrumentId.replace('-PERP', ''), updateId: ++this.n, exchangeTsUs: nowUs(), receiveTsUs: nowUs() };
  }

  cancel(a, o, reason) {
    if (o.status !== 'OPEN') return null;
    o.status = 'CANCELED';
    o.reason = reason;
    o.updatedTsUs = nowUs();
    return this.push(a, 'ORDER_CANCELED', { orderId: o.orderId, reason });
  }

  /* one fill at a price; forced = the depth cap is lifted by the caller */
  fill(a, o, price, liquidity) {
    const inst = this.instrument(o.instrumentId);
    let qty = round(o.qty - o.filledQty);
    if (inst.depth !== null) qty = Math.min(qty, inst.depth);
    const held = a.positions.get(o.instrumentId);
    const sign = o.side === 'BUY' ? 1 : -1;
    if (o.reduceOnly) qty = held && Math.sign(held.qty) === -sign ? Math.min(qty, Math.abs(held.qty)) : 0;
    if (!(qty > 0)) { if (o.reduceOnly) this.cancel(a, o, 'reduce_only'); return; }
    const before = held ? held.qty : 0, after = round(before + sign * qty);
    let realized = 0, entry = held ? held.entry : price;
    if (before && Math.sign(before) !== sign) {
      realized = round((price - held.entry) * Math.min(qty, Math.abs(before)) * Math.sign(before));
      if (Math.sign(after) === sign) entry = price;
    } else if (before) {
      entry = (held.entry * Math.abs(before) + price * qty) / Math.abs(after);
    }
    if (after) a.positions.set(o.instrumentId, { qty: after, entry });
    else a.positions.delete(o.instrumentId);
    const fr = this.feeRates(a, o.instrumentId); const fee = round(qty * price * (liquidity === 'MAKER' ? fr.maker : fr.taker));
    a.balance = round(a.balance + realized - fee);
    /* v1: every position reduction (partial close or reversal) samples the closed balance after the fee: the reporting peak and,
       on CLOSED_BALANCE_TRAILING, the working peak and floor */
    if (before && Math.sign(before) !== sign) { a.peakClosed = Math.max(a.peakClosed, a.balance); this.cbtSample(a); }
    this.personalFill(a, o, before, after);
    a.days.add(a.tradingDay);
    o.filledQty = round(o.filledQty + qty);
    o.updatedTsUs = nowUs();
    const complete = o.filledQty >= o.qty;
    if (complete) o.status = 'FILLED';
    const data = { orderId: o.orderId, instrumentId: o.instrumentId, side: o.side, qty: dec(qty), avgPrice: dec(price), fee: dec(fee),
      liquidity, bookRef: this.ref(o.instrumentId), consumedLevels: [{ price: dec(price), qty: dec(qty) }], orderComplete: complete,
      realizedPnl: dec(realized), balanceAfter: dec(a.balance), positionQtyAfter: dec(after), positionEntryPriceAfter: dec(after ? entry : 0) };
    const ev = this.push(a, 'FILLED', data);
    a.fills.push({ sequence: ev.sequence, orderId: o.orderId, instrumentId: o.instrumentId, side: o.side, qty: data.qty, avgPrice: data.avgPrice,
      fee: data.fee, liquidity, realizedPnl: data.realizedPnl, balanceAfter: data.balanceAfter, tsUs: ev.tsUs });
    a.equityPoints.push({ ts: Date.now(), balance: dec(a.balance), equity: dec(this.equity(a)) });
    if (o.bracket && !o.reduceOnly && Math.sign(after) === sign) this.bracketLegs(a, o, qty);
    if (o.ocoGroup && o.reduceOnly) this.shrinkSiblings(a, o, qty);
    if (before && (!after || Math.sign(after) !== Math.sign(before))) {
      for (const r of this.openOrders(a)) if (r !== o && r.instrumentId === o.instrumentId && r.reduceOnly && r.side === (before > 0 ? 'SELL' : 'BUY')) this.cancel(a, r, 'position_closed');
    }
  }

  // a managed group (takeProfits): the shared stop follows what is filled, targets fill nearest first
  groupLegs(a, group, entry, instrumentId, side, filled, qty) {
    a.managed.add(group);
    const leg = (cid, type, size, price) => {
      if (!(size > 0)) return;
      const old = a.orders.get(cid);
      if (old) { if (old.status === 'OPEN') old.qty = round(old.filledQty + size); return; }
      const o = this.newOrder(a, { clientOrderId: cid, instrumentId, side, type, tif: type === 'LIMIT' ? 'GTC' : 'IOC', qty: size, reduceOnly: true, ocoGroup: group,
        limitPrice: type === 'LIMIT' ? price : null, stopPrice: type === 'LIMIT' ? null : price });
      o.live = true;
    };
    const held = a.orders.get(group + ':sl');
    leg(group + ':sl', 'STOP_MARKET', round((held && held.status === 'OPEN' ? held.qty - held.filledQty : 0) + qty), entry.sl);
    let before = 0;
    entry.tps.forEach((t, i) => {
      const want = round(Math.min(t.qty, Math.max(0, filled - before)) - Math.min(t.qty, Math.max(0, filled - qty - before)));
      before += t.qty;
      const old = a.orders.get(group + ':tp' + (i + 1));
      leg(group + ':tp' + (i + 1), 'LIMIT', round((old && old.status === 'OPEN' ? old.qty - old.filledQty : 0) + want), t.price);
    });
  }

  bracketLegs(a, entry, qty) {
    if (entry.bracket.tps) return this.groupLegs(a, entry.clientOrderId, entry.bracket, entry.instrumentId, entry.side === 'BUY' ? 'SELL' : 'BUY', entry.filledQty, qty);
    for (const [leg, type] of [['sl', 'STOP_MARKET'], ['tp', 'LIMIT']]) {
      if (entry.bracket[leg] === undefined) continue;
      const cid = entry.clientOrderId + ':' + leg;
      const old = a.orders.get(cid);
      if (old) { if (old.status === 'OPEN') old.qty = round(old.qty + qty); continue; }
      const o = this.newOrder(a, { clientOrderId: cid, instrumentId: entry.instrumentId, side: entry.side === 'BUY' ? 'SELL' : 'BUY',
        type, tif: type === 'LIMIT' ? 'GTC' : 'IOC', qty, reduceOnly: true, ocoGroup: entry.clientOrderId,
        limitPrice: leg === 'tp' ? entry.bracket.tp : null, stopPrice: leg === 'sl' ? entry.bracket.sl : null });
      o.live = true;
    }
  }

  shrinkSiblings(a, o, qty) {
    if (a.managed.has(o.ocoGroup)) {
      const open = this.openOrders(a).filter((s) => s !== o && s.ocoGroup === o.ocoGroup && s.reduceOnly);
      // a target fill shrinks the stop; a stop fill trims the distant targets first
      let left = qty;
      const list = o.type === 'STOP_MARKET' ? open.reverse() : open.filter((s) => s.type === 'STOP_MARKET');
      for (const s of list) {
        const cut = Math.min(left, s.qty - s.filledQty); s.qty = round(s.qty - cut);
        if (s.qty <= s.filledQty) this.cancel(a, s, 'oco_filled');
        if (o.type === 'STOP_MARKET') left = round(left - cut);
        if (!(left > 0)) break;
      }
      return;
    }
    for (const s of this.openOrders(a)) {
      if (s === o || s.ocoGroup !== o.ocoGroup) continue;
      s.qty = round(s.qty - qty);
      if (s.qty <= s.filledQty) this.cancel(a, s, 'oco_filled');
    }
  }

  placeOco(a, body) {
    fields(body, ['clientOrderId', 'instrumentId', 'qty'], ['stopLossPrice', 'takeProfitPrice', 'takeProfits']);
    const cid = ident(body.clientOrderId, 'clientOrderId');
    if (cid.length > 61) throw bad('clientOrderId must be at most 61 characters');
    const qty = num(body.qty, 'qty');
    const sl = body.stopLossPrice === undefined ? null : num(body.stopLossPrice, 'stopLossPrice');
    const tp = body.takeProfitPrice === undefined ? null : num(body.takeProfitPrice, 'takeProfitPrice');
    const tps = body.takeProfits === undefined ? null : this.targets(body, qty, cid);
    if (sl === null && tp === null && !tps) throw bad('stopLossPrice or takeProfitPrice is required');
    const inst = this.instrument(body.instrumentId);
    for (const c of [cid, cid + ':sl', cid + ':tp']) this.usedIds(a, c);
    this.tradable(a, inst, true, cid);
    this.checkQty(a, inst, qty, cid);
    for (const p of [sl, tp]) if (p !== null) this.checkTick(a, inst, p, cid);
    const held = a.positions.get(inst.instrumentId);
    if (!held || qty > Math.abs(held.qty)) this.reject(a, 'ORDER_REJECTED', 'REDUCE_ONLY_REJECTED', { clientOrderId: cid });
    const side = held.qty > 0 ? 'SELL' : 'BUY';
    if (sl !== null && this.triggered('STOP_MARKET', side, inst.price, sl)) this.reject(a, 'ORDER_REJECTED', 'WOULD_IMMEDIATELY_TRIGGER', { clientOrderId: cid });
    if ((sl !== null && a.config.orderPolicy && a.config.orderPolicy.allowedOrderTypes && !a.config.orderPolicy.allowedOrderTypes.includes('STOP_MARKET')) || (tps && a.config.advancedTrading !== true)) this.reject(a, 'ORDER_REJECTED', 'INVALID_ORDER', { clientOrderId: cid });
    if (tps) {
      if (this.openOrders(a).some((o) => o.instrumentId === inst.instrumentId && a.managed.has(o.ocoGroup))) this.reject(a, 'ORDER_REJECTED', 'INVALID_ORDER', { clientOrderId: cid });
      this.groupLegs(a, cid, { sl, tps }, inst.instrumentId, side, qty, qty);
      const o = a.orders.get(cid + ':sl');
      return { status: 201, body: { orderId: o.orderId, clientOrderId: cid, event: o.accepted } };
    }
    const legs = [];
    const common = { instrumentId: inst.instrumentId, side, qty, reduceOnly: true, ocoGroup: cid };
    if (sl !== null) legs.push(this.newOrder(a, { ...common, clientOrderId: cid + ':sl', type: 'STOP_MARKET', tif: 'IOC', stopPrice: sl }));
    if (tp !== null) legs.push(this.newOrder(a, { ...common, clientOrderId: cid + ':tp', type: 'LIMIT', tif: 'GTC', limitPrice: tp }));
    this.later(() => legs.forEach((o) => this.activate(a, o)));
    return { status: 201, body: { orderId: legs[0].orderId, clientOrderId: cid, event: legs[0].accepted } };
  }

  liveOrder(a, cid, type) {
    const o = a.orders.get(cid);
    if (!o || o.status !== 'OPEN') this.reject(a, type, 'UNKNOWN_ORDER', { clientOrderId: cid });
    return o;
  }

  replaceOrder(a, cid, body) {
    fields(body, [], ['qty', 'limitPrice', 'stopPrice']);
    if (!Object.keys(body).length) throw bad('nothing to change');
    const o = this.liveOrder(a, cid, 'REPLACE_REJECTED');
    const inst = this.instrument(o.instrumentId);
    const no = (code) => this.reject(a, 'REPLACE_REJECTED', code, { clientOrderId: cid });
    // managed groups, chase and trailing stops are not amended; a stop limit only before it triggers
    if (a.managed.has(o.ocoGroup) || o.type === 'CHASE' || o.type === 'TRAILING_STOP' || (o.type === 'STOP_LIMIT' && o.triggered)) no('INVALID_ORDER');
    const next = {};
    if (body.qty !== undefined) {
      next.qty = num(body.qty, 'qty');
      if (o.ocoGroup && o.reduceOnly) no('INVALID_ORDER');
      if (next.qty <= o.filledQty || !aligned(next.qty, Number(inst.stepSize))) no('INVALID_QTY');
    }
    for (const k of ['limitPrice', 'stopPrice']) {
      if (body[k] === undefined) continue;
      next[k] = num(body[k], k);
      if (o[k] === null) no('INVALID_ORDER');
      if (!aligned(next[k], Number(inst.tickSize))) no('INVALID_TICK');
    }
    if (next.stopPrice !== undefined && this.triggered(o.type === 'STOP_LIMIT' ? 'STOP_MARKET' : o.type, o.side, inst.price, next.stopPrice)) no('WOULD_IMMEDIATELY_TRIGGER');
    const restarted = (next.limitPrice !== undefined && next.limitPrice !== o.limitPrice) || (next.qty !== undefined && next.qty > o.qty);
    Object.assign(o, next, { updatedTsUs: nowUs() });
    const order = { clientOrderId: cid, qty: dec(o.qty) };
    if (o.limitPrice !== null) order.limitPrice = dec(o.limitPrice);
    if (o.stopPrice !== null) order.stopPrice = dec(o.stopPrice);
    const event = this.push(a, 'ORDER_REPLACED', { orderId: o.orderId, restarted, order });
    if (restarted) { o.live = false; this.later(() => this.activate(a, o)); }
    return { status: 200, body: { event } };
  }

  cancelOrder(a, cid) {
    const o = this.liveOrder(a, cid, 'CANCEL_REJECTED');
    const event = this.push(a, 'CANCEL_REQUESTED', { orderId: o.orderId, effectiveTsUs: nowUs() + this.opts.delayMs * 1000 });
    this.later(() => {
      this.cancel(a, o, 'user_requested');
      // cancelling a managed group's stop cancels the group and an unfilled entry
      if (a.managed.has(o.ocoGroup) && o.type === 'STOP_MARKET') for (const s of this.openOrders(a)) if (s.ocoGroup === o.ocoGroup || s.clientOrderId === o.ocoGroup) this.cancel(a, s, 'user_requested');
    });
    return { status: 200, body: { event } };
  }

  /* ---------- rules ---------- */
  /* the max loss amount: maxDrawdownAmount as given, else maxDrawdownRate x limitBase (SCALE_LIMITS moves the base, never an amount) */
  lossLimit(a) {
    const c = a.config;
    if (c.maxDrawdownAmount !== undefined) return Number(c.maxDrawdownAmount);
    return c.maxDrawdownRate ? round(Number(c.maxDrawdownRate) * a.limitBase) : null;
  }

  /* CLOSED_BALANCE_TRAILING: floor = min(initialBalance, max(previousFloor, workingPeak - lossLimit)) (guide, worked example 100,000 /
     4,000: 96,000; closing at 103,000 -> 99,000; at 104,000 it locks at 100,000) */
  cbtSample(a) {
    if (!a.cbt) return;
    a.cbt.peak = Math.max(a.cbt.peak, a.balance);
    this.cbtFloor(a);
  }
  cbtFloor(a) {
    const lim = this.lossLimit(a);
    a.cbt.floor = round(Math.min(a.initialBalance, Math.max(a.cbt.floor, a.cbt.peak - lim)));
  }

  /* the v1 risk snapshot (openapi RiskSnapshot), null in riskMode 'null' */
  risk(a, sequence) {
    if (this.riskMode === 'null') return null;
    const c = a.config, floor = this.floor(a), lock = c.trailingLockProfit === undefined ? null : a.initialBalance + Number(c.trailingLockProfit);
    const daily = c.dailyLossRate ? round(a.dayStart - Number(c.dailyLossRate) * a.limitBase) : c.dailyLossAmount ? round(a.dayStart - Number(c.dailyLossAmount)) : null;
    const trailing = c.drawdownType && c.drawdownType !== 'STATIC';
    const locked = !trailing || floor === null ? null : c.drawdownType === 'CLOSED_BALANCE_TRAILING' ? floor >= a.initialBalance : lock !== null ? floor >= lock : false;
    const target = c.profitTargetRate ? round(Number(c.profitTargetRate) * a.limitBase) : null;
    const state = a.status === 'ACTIVE' ? (a.paused ? 'PAUSED' : a.mode) : a.status;
    return {
      startOfDayBalance: dec(a.sodBalance), startOfDayEquity: dec(a.sodEquity), dailyLossBase: dec(a.dayStart), dailyLossLevel: dec(daily),
      maxLossLevel: dec(floor), peakEquity: dec(a.peakEq), peakClosedBalance: dec(a.peakClosed), targetAmount: dec(target),
      targetProgress: target === null ? null : dec(a.balance - a.baseline), trailingLocked: locked, tradingDays: a.days.size, tradingState: state,
      reasons: a.paused ? ['daily_loss'] : [], resumeAtUs: null, asOfUs: nowUs(), sequence: sequence || a.journal.length, trackingSinceUs: a.createdTsUs,
      tradingDay: a.tradingDay, historyComplete: true, rulesVersion: a.rulesVersion || 1, startOfDayQuality: 'OBSERVED', targetBlockers: [],
    };
  }

  floor(a) {
    const c = a.config;
    if (a.cbt) return a.cbt.floor;
    if (!c.maxDrawdownRate) return null;
    const room = Number(c.maxDrawdownRate) * a.limitBase;
    if (!c.drawdownType || c.drawdownType === 'STATIC') return round(a.initialBalance - room);
    const f = a.peak - room;
    return round(c.trailingLockProfit === undefined ? f : Math.min(f, a.initialBalance + Number(c.trailingLockProfit)));
  }

  checkRules(a) {
    this.checkPersonal(a);
    if (a.status !== 'ACTIVE') return;
    const c = a.config, equity = this.equity(a);
    if (c.drawdownType === 'TRAILING') a.peak = Math.max(a.peak, equity);
    a.peakEq = Math.max(a.peakEq, equity);
    const floor = this.floor(a);
    if (floor !== null && equity <= floor) {
      return this.breach(a, a.cbt ? 'CLOSED_BALANCE_DRAWDOWN' : c.drawdownType && c.drawdownType !== 'STATIC' ? 'TRAILING_DRAWDOWN' : 'MAX_DRAWDOWN', equity, floor);
    }
    if (c.dailyLossRate && !a.paused) {
      const line = round(a.dayStart - Number(c.dailyLossRate) * a.limitBase);
      if (equity <= line) {
        if (c.dailyLossAction !== 'PAUSE_DAY') return this.breach(a, 'DAILY_LOSS', equity, line);
        a.paused = true;
        this.push(a, 'TRADING_PAUSED', { rule: 'DAILY_LOSS', value: dec(equity), limit: dec(line), tradingDay: a.tradingDay });
        return this.flatten(a, 'daily_pause');
      }
    }
    if (a.positions.size) {
      let need = 0;
      for (const [id, p] of a.positions) need += Math.abs(p.qty) * this.mark(id) * 0.005;
      if (equity <= need) return this.breach(a, 'MAINTENANCE_MARGIN', equity, round(need));
    }
    if (c.profitTargetRate && !a.positions.size && a.days.size >= (c.minTradingDays || 0)
      && a.balance - a.baseline >= Number(c.profitTargetRate) * a.limitBase) {
      a.status = 'PASSED';
      a.statusReason = 'PROFIT_TARGET';
      for (const o of this.openOrders(a)) this.cancel(a, o, 'account_locked');
      this.push(a, 'PHASE_PASSED', { phase: c.phase, balance: dec(a.balance), tradingDays: a.days.size });
      this.push(a, 'ACCOUNT_LOCKED', { reason: a.statusReason });
    }
  }

  breach(a, rule, value, limit) {
    a.status = 'FAILED';
    a.statusReason = rule;
    const first = a.positions.keys().next().value;
    this.push(a, 'RULE_BREACHED', { rule, value: dec(value), limit: dec(limit), provisional: false, ...(first ? { markRef: this.ref(first) } : {}) });
    this.push(a, 'PHASE_FAILED', { phase: a.config.phase, reason: rule });
    this.flatten(a, 'account_locked', true);
    this.push(a, 'ACCOUNT_LOCKED', { reason: rule });
  }

  /* cancel every order and close every position at the current quote */
  flatten(a, reason, liquidation) {
    for (const o of this.openOrders(a)) this.cancel(a, o, reason);
    for (const [instrumentId, p] of [...a.positions]) {
      const inst = this.instrument(instrumentId), side = p.qty > 0 ? 'SELL' : 'BUY', q = this.quote(instrumentId);
      const price = side === 'BUY' ? q.ask : q.bid, qty = Math.abs(p.qty), depth = inst.depth;
      const o = this.newOrder(a, { clientOrderId: this.id('sys'), instrumentId, side, type: 'MARKET', tif: 'IOC', qty, reduceOnly: true });
      inst.depth = null;
      this.fill(a, o, price, 'TAKER');
      inst.depth = depth;
      if (liquidation) this.push(a, 'LIQUIDATED', { instrumentId, qty: dec(qty), avgPrice: dec(price), ref: this.ref(instrumentId), reason });
    }
    if (liquidation && a.balance < 0) this.push(a, 'DEFICIT_RECORDED', { deficit: dec(-a.balance) });
  }

  rollDay(a) {
    a.tradingDay += 1;
    a.paused = false;
    a.dayStart = Math.max(a.balance, this.equity(a));
    a.sodBalance = a.balance; a.sodEquity = this.equity(a);
    this.personalRoll(a);
    if (a.config.drawdownType === 'EOD_TRAILING') a.peak = Math.max(a.peak, a.balance);
    // a scheduled rule change (rulecmd.js) is applied or rejected before DAY_ROLLED
    if (this.beforeRoll) this.beforeRoll(a);
    this.push(a, 'DAY_ROLLED', { tradingDay: a.tradingDay, startOfDayEquity: dec(this.equity(a)), startOfDayBalance: dec(a.balance), previousDay: this.dayTotals(a, a.tradingDay - 1) });
    this.checkRules(a);
  }

  /* DAY_ROLLED.data.previousDay (daily totals version 2): the journal since the last roll (or the start). Fake-only rounding. */
  dayTotals(a, tradingDay) {
    let i = a.journal.length - 1; while (i >= 0 && a.journal[i].type !== 'DAY_ROLLED') i--;
    const t = { fills: 0, closedTrades: 0, realizedPnl: 0, fees: 0, grossProfit: 0, grossLoss: 0, funding: 0, balanceAdjustments: 0, payoutDebits: 0 };
    for (const e of a.journal.slice(i + 1)) {
      const d = e.data || {};
      if (e.type === 'FILLED') { const r = Number(d.realizedPnl) || 0; t.fills++; t.realizedPnl += r; t.fees += Number(d.fee) || 0; if (r) t.closedTrades++; if (r > 0) t.grossProfit += r; if (r < 0) t.grossLoss += r; }
      else if (e.type === 'FUNDING_APPLIED') t.funding += Number(d.amount) || 0;
      else if (e.type === 'BALANCE_ADJUSTED') t.balanceAdjustments += Number(d.amount) || 0;
      else if (e.type === 'PAYOUT_APPROVED') t.payoutDebits += Number(d.amount) || 0;
    }
    const netPnl = round(t.realizedPnl - t.fees), netPnlWithFunding = round(netPnl + t.funding);
    return { tradingDay, fills: t.fills, closedTrades: t.closedTrades, realizedPnl: dec(round(t.realizedPnl)), fees: dec(round(t.fees)), grossProfit: dec(round(t.grossProfit)), grossLoss: dec(round(t.grossLoss)),
      funding: dec(round(t.funding)), netPnl: dec(netPnl), netPnlWithFunding: dec(netPnlWithFunding), closingBalance: dec(a.balance), complete: true,
      balanceAdjustments: dec(round(t.balanceAdjustments)), payoutDebits: dec(round(t.payoutDebits)), balanceChange: dec(round(netPnlWithFunding + t.balanceAdjustments - t.payoutDebits)) };
  }

  funding(a, instrumentId, rate) {
    const p = a.positions.get(instrumentId);
    if (!p) return;
    const mark = this.mark(instrumentId), amount = round(-p.qty * mark * rate);
    a.balance = round(a.balance + amount);
    this.push(a, 'FUNDING_APPLIED', { instrumentId, positionQty: dec(p.qty), markPrice: dec(mark), rate: dec(rate), amount: dec(amount), ref: this.ref(instrumentId) });
    this.checkRules(a);
  }

  /* ---------- staff controls ---------- */
  setTrading(a, body) {
    fields(body, ['mode', 'reason'], ['instrumentId']);
    if (!['OPEN', 'CLOSE_ONLY', 'FLATTEN'].includes(body.mode)) throw bad('mode must be OPEN, CLOSE_ONLY or FLATTEN');
    if (typeof body.reason !== 'string' || !body.reason) throw bad('reason is required');
    if (a.status === 'CLOSED') this.reject(a, 'COMMAND_REJECTED', 'ACCOUNT_CLOSED', { commandId: this.id('cmd') });
    a.mode = body.mode;
    const event = this.push(a, 'TRADING_MODE_SET', { mode: 'TRADING_' + body.mode, reason: body.reason, byOperator: false, actor: 'platform', instrumentId: body.instrumentId });
    if (body.mode === 'FLATTEN') { this.flatten(a, 'flatten'); this.checkRules(a); }
    return { status: 200, body: { event } };
  }

  setControl(body, setBy) {
    fields(body, ['mode', 'reason'], ['instrumentId']);
    if (!['OPEN', 'CLOSE_ONLY', 'FLATTEN', 'HALT'].includes(body.mode) || (setBy === 'PLATFORM' && body.mode === 'HALT')) throw bad('invalid mode');
    const instrumentId = body.instrumentId || null;
    if (instrumentId) this.instrument(instrumentId);
    this.controls = this.controls.filter((c) => c.setBy !== setBy || c.instrumentId !== instrumentId);
    if (body.mode !== 'OPEN') this.controls.push({ mode: body.mode, instrumentId, setBy, allPlatforms: false, reason: body.reason, tsUs: nowUs() });
    this.platformEvent('TRADING_MODE_SET', { mode: 'TRADING_' + body.mode, instrumentId: instrumentId || undefined, byOperator: setBy === 'OPERATOR', reason: body.reason });
    if (body.mode === 'FLATTEN') for (const a of this.accounts.values()) if (a.status === 'ACTIVE') this.flatten(a, 'flatten');
  }

  closeAccount(a, body) {
    fields(body, ['reason']);
    if (typeof body.reason !== 'string' || !body.reason.trim()) throw bad('reason is required');
    if (a.status === 'CLOSED') this.reject(a, 'COMMAND_REJECTED', 'ACCOUNT_CLOSED', { commandId: this.id('cmd') });
    const pending = a.payouts.find((p) => p.status === 'REQUESTED');
    if (pending) this.decide(a, pending, false, 'account closed', 'system');
    a.status = 'CLOSED';
    a.statusReason = body.reason;
    const event = this.push(a, 'ACCOUNT_CLOSED', { reason: body.reason, operator: 'platform' });
    this.flatten(a, 'account_closed');
    return { status: 200, body: { event } };
  }

  adjust(a, body) {
    fields(body, ['adjustmentId'], ['amount', 'mode', 'reason', 'reverses']);
    const id = ident(body.adjustmentId, 'adjustmentId');
    const no = (code) => this.reject(a, 'COMMAND_REJECTED', code, { commandId: this.id('cmd') });
    let amount, mode;
    if (body.reverses !== undefined) {
      if (body.amount !== undefined || body.mode !== undefined) throw bad('omit amount and mode when reversing');
    } else {
      amount = num(body.amount, 'amount');
      mode = body.mode;
      if (!amount) throw bad('amount must not be zero');
      if (!['KEEP_LIMITS', 'SCALE_LIMITS', 'COUNT_AS_PROFIT'].includes(mode)) throw bad('mode is required');
    }
    /* a refused id is not stored, so it can be sent again (the guide does not say; question for the engine team) */
    if (a.adjustments.has(id)) no('DUPLICATE_ADJUSTMENT_ID');
    if (a.status === 'CLOSED') no('ACCOUNT_CLOSED');
    if (a.status === 'PAYOUT_REVIEW') no('PAYOUT_PENDING');
    let orig = null;
    if (body.reverses !== undefined) {
      orig = a.adjustments.get(body.reverses);
      if (!orig) no('UNKNOWN_ADJUSTMENT');
      if (orig.reversed || orig.reverses) no('INVALID_ADJUSTMENT');
      amount = -orig.amount;
      mode = orig.mode;
    }
    /* KEEP_LIMITS and SCALE_LIMITS are capital changes: the starting balance, the profit baseline, the working peak and the attained
       floor move with the amount (guide "Balance adjustments" and "Closed balance drawdown"). COUNT_AS_PROFIT is not: the balance
       and profit move, the starting balance, peak and floor stay. Every mode moves the day's opening values (never a daily P&L). */
    const capital = mode !== 'COUNT_AS_PROFIT';
    if (amount < 0) {
      const m = this.modes(a);
      if (m.platform === 'HALT' || m.operator === 'HALT') no('TRADING_HALTED');
      let used = 0;
      for (const [iid, p] of a.positions) used += Math.abs(p.qty) * this.mark(iid) / this.levCap(a, this.instrument(iid));
      if (this.equity(a) + amount <= used) no('INSUFFICIENT_MARGIN');
      if (a.cbt) {
        /* fresh LIVE prices for every open position, and equity strictly above the floor after the debit */
        for (const iid of a.positions.keys()) if (this.feedState(iid) !== 'LIVE') no('INVALID_ADJUSTMENT');
        const floorAfter = capital ? round(a.cbt.floor + amount) : a.cbt.floor;
        if (!(round(this.equity(a) + amount) > floorAfter)) no('INVALID_ADJUSTMENT');
      }
    }
    if (orig) orig.reversed = true;
    a.balance = round(a.balance + amount);
    a.dayStart = round(a.dayStart + amount);
    if (capital) {
      a.initialBalance = round(a.initialBalance + amount);
      a.baseline = round(a.baseline + amount);
      a.peak = round(a.peak + amount);
      a.peakClosed = round(a.peakClosed + amount);
      a.peakEq = round(a.peakEq + amount);
      if (mode === 'SCALE_LIMITS') a.limitBase = round(a.limitBase + amount);
      if (a.cbt) {
        a.cbt.peak = round(a.cbt.peak + amount);
        /* the attained floor keeps its distance to the starting balance; a narrower limit (SCALE_LIMITS) can raise it, never lower it */
        a.cbt.floor = round(a.cbt.floor + amount);
        this.cbtFloor(a);
      }
    }
    a.adjustments.set(id, { amount, mode, reverses: body.reverses });
    const event = this.push(a, 'BALANCE_ADJUSTED', { adjustmentId: id, amount: dec(amount), mode, reason: body.reason, operator: 'platform',
      reverses: body.reverses, balanceAfter: dec(a.balance), initialBalanceAfter: dec(a.initialBalance), limitBaseAfter: dec(a.limitBase) });
    this.checkRules(a);
    return { status: 201, body: { adjustmentId: id, event } };
  }

  /* ---------- payouts ---------- */
  requestPayout(a, body) {
    fields(body, ['payoutId'], ['amount']);
    const id = ident(body.payoutId, 'payoutId');
    const amount = body.amount === undefined ? null : num(body.amount, 'amount');
    const no = (code) => this.reject(a, 'COMMAND_REJECTED', code, { commandId: this.id('cmd') });
    const old = a.payouts.find((p) => p.payoutId === id);
    if (old) {
      if (amount === null || amount === Number(old.profit)) return { status: 200, body: { payout: old, replayed: true } };
      no(old.status === 'REQUESTED' ? 'PAYOUT_PENDING' : 'DUPLICATE_PAYOUT_ID');
    }
    const c = a.config, rules = c.payoutRules || {};
    if (a.status === 'PAYOUT_REVIEW') no('PAYOUT_PENDING');
    if (a.status === 'CLOSED') no('ACCOUNT_CLOSED');
    if (a.status !== 'ACTIVE') no('ACCOUNT_LOCKED');
    if (!c.payoutsEnabled) no('PAYOUTS_DISABLED');
    if (a.positions.size) no('OPEN_POSITIONS');
    if (this.openOrders(a).length) no('OPEN_ORDERS');
    const available = round(a.balance - a.baseline);
    if (available <= 0) no('NO_PROFIT');
    const profit = amount === null ? available : amount;
    if (profit <= 0) throw bad('amount must be positive');
    if (profit > available || (rules.cap && profit > Number(rules.cap) * a.limitBase)) no('PAYOUT_ABOVE_LIMIT');
    if (rules.minAmount && profit < Number(rules.minAmount)) no('PAYOUT_BELOW_MINIMUM');
    const share = c.profitShareRate === undefined ? 1 : Number(c.profitShareRate);
    const payout = { payoutId: id, amount: dec(profit * share), profit: dec(profit), status: 'REQUESTED', reviewer: null, reason: null,
      requestedTsUs: nowUs(), decidedTsUs: null };
    a.payouts.push(payout);
    a.status = 'PAYOUT_REVIEW';
    const event = this.push(a, 'PAYOUT_REQUESTED', { payoutId: id, amount: payout.amount, profit: payout.profit, shareRate: dec(share) });
    return { status: 201, body: { event } };
  }

  decide(a, payout, approve, reason, reviewer) {
    Object.assign(payout, { status: approve ? 'APPROVED' : 'REJECTED', reviewer, reason: reason || null, decidedTsUs: nowUs() });
    if (a.status === 'PAYOUT_REVIEW') a.status = 'ACTIVE';
    if (!approve) return this.push(a, 'PAYOUT_REJECTED', { payoutId: payout.payoutId, reason, reviewer });
    const profit = Number(payout.profit);
    a.balance = round(a.balance - profit);
    /* assumption: a payout is not a daily loss */
    a.dayStart = round(a.dayStart - profit);
    return this.push(a, 'PAYOUT_APPROVED', { payoutId: payout.payoutId, reviewer, amount: payout.amount, balanceAfter: dec(a.balance) });
  }

  reviewPayout(a, payoutId, body, reviewer) {
    fields(body, ['approve'], ['reason']);
    if (typeof body.approve !== 'boolean') throw bad('approve must be a boolean');
    const no = (code) => this.reject(a, 'COMMAND_REJECTED', code, { commandId: this.id('cmd') });
    const p = a.payouts.find((x) => x.payoutId === payoutId);
    if (!p || p.status !== 'REQUESTED') no('UNKNOWN_PAYOUT');
    const m = this.modes(a);
    if (body.approve && (m.platform === 'HALT' || m.operator === 'HALT')) no('TRADING_HALTED');
    const event = this.decide(a, p, body.approve, body.reason, reviewer);
    this.checkRules(a);
    return { status: 200, body: { event } };
  }

  /* ---------- risk flags ---------- */
  addFlag(body) {
    const f = { id: this.flags.length + 1, detector: body.detector || 'copy_trading', accounts: body.accounts || [], score: body.score || '0.9',
      detail: body.detail || {}, status: 'OPEN', firstSeenMs: Date.now(), lastSeenMs: Date.now(), reviewer: null, note: null, reviewedAtMs: null };
    this.flags.push(f);
    this.platformEvent('RISK_FLAG', { id: f.id, detector: f.detector, accounts: f.accounts }, f.accounts[0] || '');
    return f;
  }

  reviewFlag(id, body, reviewer) {
    fields(body, ['decision'], ['note']);
    if (!['DISMISSED', 'CONFIRMED'].includes(body.decision)) throw bad('decision must be DISMISSED or CONFIRMED');
    const f = this.flags.find((x) => x.id === id);
    if (!f) throw new Fail(404, 'NOT_FOUND', 'flag not found');
    if (f.status !== 'OPEN') throw bad('flag is already reviewed');
    Object.assign(f, { status: body.decision, note: body.note || null, reviewer, reviewedAtMs: Date.now() });
    return { id, status: f.status };
  }
}

require('./personal')(State, Fail);

module.exports = { ENGINE_BASES, fakeLogoSvg, colourOf, State, Fail, dec, round, CONFIG_KEYS, PROFILE };
