'use strict';
/* REST routes of the fake engine: the v1 paths from the OpenAPI file, plus /_fake/* test controls (no auth).
   Book, ticker, trades and candles are in market.js; /v1/webhook* is in hooks.js; /v1/ws is in ws.js. */
const { Fail, dec, fakeLogoSvg, colourOf } = require('./state');
const reports = require('./reports');

const ALL = ['platform', 'reviewer', 'trader'];
const PLATFORM = ['platform'];
const STAFF = ['platform', 'reviewer'];
const TRADE = ['platform', 'trader'];
const ok = (body, status = 200) => ({ status, body });
const bad = (m) => new Fail(400, 'BAD_REQUEST', m);
// instrument logo fields the fake passes through (the names server/pte/logos.js reads)
const LOGO_FIELDS = ['logoUrl', 'logo', 'iconUrl', 'icon', 'image', 'imageUrl'];

function int(q, name, fallback, max) {
  const v = q.get(name);
  if (v === null) return fallback;
  if (!/^\d+$/.test(v)) throw bad(name + ' must be a whole number');
  return max ? Math.min(Number(v), max) : Number(v);
}

module.exports = function rest(route, state) {
  const account = (c) => state.requireAccount(c.params.id, c.claims);

  const positions = (a) => [...a.positions].map(([instrumentId, p]) => {
    const mark = state.mark(instrumentId);
    return { instrumentId, qty: dec(p.qty), entryPrice: dec(p.entry), markPrice: dec(mark), unrealizedPnl: dec((mark - p.entry) * p.qty) };
  });
  // v1 effectiveConfig: the terms with the documented defaults expanded (guide "Default rules"); blocks we did not get stay null
  const effective = (c) => {
    const t = c.tradingProfile;
    return Object.assign({ drawdownType: 'STATIC', dailyLossAction: c.dailyLossRate || c.dailyLossAmount ? 'FAIL_ACCOUNT' : null, minTradingDays: 0, inactivityDays: 0, newsBlackoutSeconds: 0,
      stalePriceGuard: false, advancedTrading: false, breachExecution: 'BOOK', fundingMode: 'VENUE', marginMode: 'CROSS', payoutsEnabled: false, uncappedTrailing: false,
      orderPolicy: null, programPolicy: null, entryPolicy: null, behaviorPolicy: null, feePolicy: null, fundedPayout: null, competitionWindow: null, rulesVersion: 1 }, c, {
      schedule: Object.assign({ timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false, flatByMinute: null }, c.schedule || {}),
      tradingProfile: t ? Object.assign({ thinMaxLeverage: 3, thinVolumeThresholdUsd: null, thinSnapshotUs: null, volumeThinInstrumentIds: [] }, t) : null,
      usesOrderPolicy: c.orderPolicy !== undefined,
      defaultPolicies: { orderPolicy: { maxOpenOrders: 200 }, programPolicy: { profitTargetBasis: 'BALANCE', drawdownAction: 'FAIL_ACCOUNT', maxPhaseDays: 0 }, entryPolicy: {} },
    });
  };
  const accountView = (a) => ({
    accountId: a.accountId, traderId: a.traderId, phase: a.config.phase, risk: { startOfDayEquity: dec(a.sodEquity ?? a.initialBalance) }, status: a.status, statusReason: a.statusReason,
    initialBalance: dec(a.initialBalance), limitBase: dec(a.limitBase), balance: dec(a.balance),
    unrealizedPnl: dec(state.unrealized(a)), equity: dec(state.equity(a)), config: a.config, lastSequence: a.journal.length,
    createdTsUs: a.createdTsUs, updatedTsUs: a.updatedTsUs, positions: positions(a), tradingMode: state.modes(a),
    workingLeverage: Object.fromEntries(a.working),
    currentConfig: a.current || a.config, effectiveConfig: effective(a.current || a.config), rulesVersion: 1, scheduledRules: null, platformPaused: false, operatorPaused: false, risk: state.risk(a),
  });
  const orderView = (o) => ({
    orderId: o.orderId, clientOrderId: o.clientOrderId, instrumentId: o.instrumentId, side: o.side, type: o.type, tif: o.tif,
    qty: dec(o.qty), filledQty: dec(o.filledQty), limitPrice: dec(o.limitPrice), stopPrice: dec(o.stopPrice), reduceOnly: o.reduceOnly,
    status: o.status, triggered: o.triggered, reason: o.reason, createdTsUs: o.createdTsUs, updatedTsUs: o.updatedTsUs, ocoGroup: o.ocoGroup,
    bracketStopLoss: o.bracket && o.bracket.sl !== undefined ? dec(o.bracket.sl) : null,
    bracketTakeProfit: o.bracket && o.bracket.tp !== undefined ? dec(o.bracket.tp) : null,
    bracketTakeProfits: o.bracket && o.bracket.tps ? o.bracket.tps.map((t) => ({ price: dec(t.price), qty: dec(t.qty) })) : null,
    trailing: o.trailing ? Object.fromEntries(Object.entries(o.trailing).map(([k, v]) => [k, dec(v)])) : null,
    slippageRate: o.slippageRate ? dec(o.slippageRate) : null, chase: o.chase || null,
  });

  // state.service (POST /_fake/service): '' JSON bodies; 'gateway' as production answered on Dec 28 (/health 404, /ready a plain-text
  // 200); 'down' both 503
  route('GET', '/health', null, () => {
    if (state.service === 'gateway') throw new Fail(404, 'NOT_FOUND', 'no route');
    if (state.service === 'down') return { status: 503, raw: Buffer.from('event consumption stopped'), type: 'text/plain' };
    return ok({ status: 'ok' });
  });
  route('GET', '/ready', null, () => {
    if (state.service === 'gateway') return { status: 200, raw: Buffer.from('ready'), type: 'text/plain' };
    if (state.service === 'down') return { status: 503, raw: Buffer.from('not ready'), type: 'text/plain' };
    return ok({ status: 'ready' });
  });

  route('POST', '/v1/auth/tokens', null, (c) => {
    const [kind, value] = String(c.req.headers.authorization || '').split(' ');
    if (kind !== 'Basic' || Buffer.from(value || '', 'base64').toString() !== state.opts.apiKey + ':' + state.opts.apiSecret) {
      throw new Fail(401, 'UNAUTHORIZED', 'invalid API key or secret');
    }
    const b = c.body || {};
    for (const k of Object.keys(b)) if (!['role', 'subject', 'ttlSec', 'accounts'].includes(k)) throw bad('unknown field ' + k);
    return ok(state.issueToken(b));
  });

  route('GET', '/v1/instruments', ALL, () => ok(state.instruments.map((i) => ({
    instrumentId: i.instrumentId, base: i.base, quote: i.quote || 'USDT', kind: i.kind || 'PERPETUAL_LINEAR', tickSize: i.tickSize, stepSize: i.stepSize,
    minQty: i.minQty, maxLeverage: i.maxLeverage, maintenanceMarginTiers: [{ upTo: null, rate: '0.005' }], status: i.listStatus || i.status, markPrice: dec(i.price),
    ...Object.fromEntries(LOGO_FIELDS.filter((k) => i[k] != null).map((k) => [k, i[k]])),
  }))));

  reports.mount(route, state);

  route('POST', '/v1/accounts', PLATFORM, (c) => state.createAccount(c.body));
  route('GET', '/v1/accounts', ALL, (c) => {
    const q = c.query, after = q.get('after') || '';
    return ok([...state.accounts.values()]
      .filter((a) => state.canRead(c.claims, a) && a.accountId > after
        && (!q.get('traderId') || a.traderId === q.get('traderId')) && (!q.get('status') || a.status === q.get('status')))
      .sort((x, y) => (x.accountId < y.accountId ? -1 : 1))
      .slice(0, int(q, 'limit', 100, 500)).map(accountView));
  });
  route('GET', '/v1/accounts/{id}', ALL, (c) => ok(accountView(account(c))));
  route('GET', '/v1/accounts/{id}/personal-limits', ALL, (c) => ok(state.personalSnapshot(account(c))));
  route('POST', '/v1/accounts/{id}/personal-limits', TRADE, (c) => ok({ event: state.setPersonal(account(c), c.body, c.claims.subject) }));
  // per-market terms; /_fake/terms overrides one instrument ({instrumentId, maxLeverage, makerFeeRate, takerFeeRate, thinMarket,
  // omit}) or turns the route off ({off: true}, then 404 as an engine without it)
  route('GET', '/v1/accounts/{id}/trading-terms', ALL, (c) => {
    const a = account(c); const T = state.terms || {}; const cfg = accountView(a).config || {};
    if (T.off) throw new Fail(404, 'NOT_FOUND', 'no route');
    state.termReads = (state.termReads || 0) + 1;
    return ok({ rulesVersion: 1, instrumentRevision: 1, terms: state.instruments.filter((i) => !((T.by || {})[i.instrumentId] || {}).omit).map((i) => {
      const x = (T.by || {})[i.instrumentId] || {}; const f = state.feeRates ? state.feeRates(a, i.instrumentId) : null; const max = x.maxLeverage || (state.levCap ? state.levCap(a, i) : Math.min(i.maxLeverage, Number(cfg.maxLeverage) || i.maxLeverage));
      return { instrumentId: i.instrumentId, makerFeeRate: x.makerFeeRate || (f ? dec(f.maker) : (cfg.makerFeeRate || '0.00015')), takerFeeRate: x.takerFeeRate || (f ? dec(f.taker) : (cfg.takerFeeRate || '0.00045')), feePerContract: null, feeSource: f ? f.source : 'ACCOUNT', instrumentMaxLeverage: i.maxLeverage, accountMaxLeverage: Number(cfg.maxLeverage) || i.maxLeverage, profileMaxLeverage: null, thinMarket: !!x.thinMarket || (state.thin ? !!state.thin(a, i.instrumentId) : false), maxLeverage: max, workingLeverage: a.working.get(i.instrumentId) || max, accountCloseOnly: false, marketSessionOpen: true, calendarVersion: null, accountHalted: false };
    }) });
  });
  // the thin-market screen: volume under the threshold, or no fresh reading, is thin (guide "Screening thin markets by turnover")
  route('POST', '/v1/trading-profiles/resolve', PLATFORM, (c) => {
    const b = c.body || {};
    for (const k of Object.keys(b)) if (!['thinVolumeThresholdUsd', 'thinMaxLeverage', 'thinInstrumentIds'].includes(k)) throw bad('unknown field ' + k);
    if (typeof b.thinVolumeThresholdUsd !== 'string' || !/^\d+(\.\d{1,8})?$/.test(b.thinVolumeThresholdUsd) || !(Number(b.thinVolumeThresholdUsd) > 0)) throw bad('thinVolumeThresholdUsd must be a positive decimal string');
    if (b.thinMaxLeverage !== undefined && !(Number.isInteger(b.thinMaxLeverage) && b.thinMaxLeverage >= 1 && b.thinMaxLeverage <= 10)) throw bad('thinMaxLeverage must be 1 to 10');
    const manual = b.thinInstrumentIds === undefined ? [] : b.thinInstrumentIds;
    if (!Array.isArray(manual) || new Set(manual).size !== manual.length) throw bad('thinInstrumentIds must be distinct ids');
    const th = Number(b.thinVolumeThresholdUsd); const minute = Math.floor(Date.now() / 60000) * 60000;
    const markets = state.instruments.map((i) => { const v = state.volumes.has(i.instrumentId) ? state.volumes.get(i.instrumentId) : 5e7; const fresh = v !== null;
      return { instrumentId: i.instrumentId, volumeUsd: fresh ? dec(v) : null, lastMinuteUs: fresh ? (minute - 60000) * 1000 : null, status: fresh ? 'FRESH' : 'MISSING', thinMarket: !fresh || v < th || manual.includes(i.instrumentId) }; });
    const volumeThin = markets.filter((m) => m.status !== 'FRESH' || Number(m.volumeUsd) < th).map((m) => m.instrumentId);
    return ok({ tradingProfile: { version: 'EVALUATION_V1', thinInstrumentIds: manual, thinMaxLeverage: b.thinMaxLeverage || 3, thinVolumeThresholdUsd: b.thinVolumeThresholdUsd, thinSnapshotUs: minute * 1000, volumeThinInstrumentIds: volumeThin }, markets });
  });
  // a rule change simulated on a copy: no journal entry, no version (guide "Preview a rule change"). The fake judges version, config and
  // open positions only; /_fake/next can fault it like any other path
  route('POST', '/v1/accounts/{id}/rules/preview', PLATFORM, (c) => {
    const a = account(c); const b = c.body || {};
    for (const k of Object.keys(b)) if (!['requestId', 'expectedVersion', 'action', 'reason', 'config', 'scheduledRequestId', 'migrateTerms', 'prospectiveThresholds'].includes(k)) throw bad('unknown field ' + k);
    for (const k of ['requestId', 'expectedVersion', 'action', 'reason']) if (b[k] === undefined) throw bad(k + ' is required');
    if (!['APPLY_NOW', 'NEXT_DAY', 'CANCEL_CHANGE', 'PAUSE_TRADING', 'RESUME_TRADING'].includes(b.action)) throw bad('unknown action');
    if (b.config !== undefined) { const invalid = (m) => new Fail(422, 'INVALID_CONFIG', m); state.checkV1(b.config, invalid); }
    const data = { requestId: String(b.requestId), applicable: true, outcome: b.action === 'NEXT_DAY' ? 'RULES_SCHEDULED' : 'RULES_APPLIED', rulesVersion: 1 };
    const no = (code, detail) => Object.assign(data, { applicable: false, outcome: 'RULES_REJECTED', code, detail });
    if (b.expectedVersion !== 1) no('RULES_VERSION_CONFLICT', 'expectedVersion ' + b.expectedVersion + ' is not the current version 1');
    else if (b.action === 'APPLY_NOW' && a.positions.size && b.config && b.config.maxLeverage !== a.config.maxLeverage) no('RULES_NOT_APPLICABLE', 'open positions: only loss thresholds, targets and minimum days can change');
    if (data.applicable && b.action === 'NEXT_DAY') data.effectiveUs = (Math.floor(Date.now() / 86400000) + 1) * 86400000 * 1000;
    return ok({ event: { eventId: state.id('ev'), tenantId: state.tenantId, accountId: a.accountId, sequence: 0, tsUs: Date.now() * 1000, type: 'RULES_PREVIEW', data } });
  });
  route('GET', '/v1/accounts/{id}/positions', ALL, (c) => ok(positions(account(c))));
  route('GET', '/v1/accounts/{id}/fills', ALL, (c) => {
    const before = int(c.query, 'beforeSeq', Infinity);
    return ok(account(c).fills.filter((f) => f.sequence < before).reverse().slice(0, int(c.query, 'limit', 100, 1000)));
  });
  route('GET', '/v1/accounts/{id}/events', ALL, (c) => {
    const a = account(c), after = int(c.query, 'afterSeq', 0);
    return ok(a.journal.filter((e) => e.sequence > after).slice(0, int(c.query, 'limit', 100, 1000)));
  });
  route('GET', '/v1/accounts/{id}/equity', ALL, (c) => ok(account(c).equityPoints.slice(-int(c.query, 'limit', 500, 5000))));
  route('GET', '/v1/accounts/{id}/orders', ALL, (c) => {
    const status = c.query.get('status');
    return ok([...account(c).orders.values()].filter((o) => !status || o.status === status).reverse()
      .slice(0, int(c.query, 'limit', 100, 1000)).map(orderView));
  });
  route('POST', '/v1/accounts/{id}/orders', TRADE, (c) => state.placeOrder(account(c), c.body));
  route('POST', '/v1/accounts/{id}/orders/oco', TRADE, (c) => state.placeOco(account(c), c.body));
  route('POST', '/v1/accounts/{id}/leverage', TRADE, (c) => state.setLeverage(account(c), c.body));
  route('PATCH', '/v1/accounts/{id}/orders/{clientOrderId}', TRADE, (c) => state.replaceOrder(account(c), c.params.clientOrderId, c.body));
  route('DELETE', '/v1/accounts/{id}/orders/{clientOrderId}', TRADE, (c) => state.cancelOrder(account(c), c.params.clientOrderId));

  route('GET', '/v1/accounts/{id}/payouts', ALL, (c) => ok(account(c).payouts));
  route('POST', '/v1/accounts/{id}/payouts', TRADE, (c) => state.requestPayout(account(c), c.body));
  route('POST', '/v1/accounts/{id}/payouts/{payoutId}/review', STAFF, (c) => state.reviewPayout(account(c), c.params.payoutId, c.body, c.claims.subject));
  route('GET', '/v1/payouts/pending', STAFF, (c) => ok([...state.accounts.values()].flatMap((a) => a.payouts
    .filter((p) => p.status === 'REQUESTED')
    .map((p) => ({ accountId: a.accountId, payoutId: p.payoutId, amount: p.amount, profit: p.profit, requestedTsUs: p.requestedTsUs })))
    .slice(0, int(c.query, 'limit', 100, 1000))));

  route('POST', '/v1/accounts/{id}/close', PLATFORM, (c) => state.closeAccount(account(c), c.body));
  route('POST', '/v1/accounts/{id}/balance-adjustments', PLATFORM, (c) => state.adjust(account(c), c.body));
  route('PUT', '/v1/accounts/{id}/trading', PLATFORM, (c) => state.setTrading(account(c), c.body));
  route('GET', '/v1/trading', STAFF, () => ok(state.controls));
  route('PUT', '/v1/trading', PLATFORM, (c) => { state.setControl(c.body, 'PLATFORM'); return ok({ commandId: state.id('cmd') }, 202); });
  route('PUT', '/v1/news', PLATFORM, (c) => {
    if (!c.body || !Array.isArray(c.body.events)) throw bad('events must be an array');
    return ok({ commandId: state.id('cmd'), events: c.body.events.length }, 202);
  });

  route('GET', '/v1/risk/flags', STAFF, (c) => {
    // as the engine's OpenAPI: status open | dismissed | confirmed | all, default open
    const q = c.query, s0 = (q.get('status') || 'open').toUpperCase(), status = s0 === 'ALL' ? '' : s0, before = int(q, 'beforeId', Infinity);
    return ok(state.flags.filter((f) => f.id < before && (!status || f.status === status) && (!q.get('detector') || f.detector === q.get('detector')))
      .slice().reverse().slice(0, int(q, 'limit', 100, 1000)));
  });
  route('POST', '/v1/risk/flags/{id}/review', STAFF, (c) => ok(state.reviewFlag(Number(c.params.id), c.body, c.claims.subject)));

  route('GET', '/v1/reports/liabilities', STAFF, () => {
    const all = [...state.accounts.values()].flatMap((a) => a.payouts);
    const sum = (status) => {
      const list = all.filter((p) => p.status === status);
      return { count: list.length, amount: dec(list.reduce((s, p) => s + Number(p.amount), 0)), profit: dec(list.reduce((s, p) => s + Number(p.profit), 0)),
        oldestRequestedTsUs: list.length ? Math.min(...list.map((p) => p.requestedTsUs)) : null };
    };
    return ok({ requested: sum('REQUESTED'), approved: sum('APPROVED'), rejected: sum('REJECTED') });
  });
  route('GET', '/v1/usage', STAFF, (c) => {
    const list = [...state.accounts.values()];
    const count = (type) => list.reduce((s, a) => s + a.journal.filter((e) => e.type === type).length, 0);
    const totals = { accountsCreated: list.length, activeAccounts: list.filter((a) => a.status === 'ACTIVE').length, ordersAccepted: count('ORDER_ACCEPTED'),
      fills: count('FILLED'), liquidations: count('LIQUIDATED'), payoutsRequested: count('PAYOUT_REQUESTED'),
      events: list.reduce((s, a) => s + a.journal.length, 0), apiRequests: state.apiRequests, apiErrors: 0 };
    const day = new Date().toISOString().slice(0, 10);
    return ok({ from: c.query.get('from') || day, to: c.query.get('to') || day, days: [{ day, ...totals }], totals });
  });

  /* Instrument icons (iconUrl is a path on the engine). /v1/... needs a token like any v1 read; /static/icons/<SYM>.svg needs none.
     state.iconReads records { path, auth } for every icon request (auth: an Authorization header was sent), so tests can check
     who got credentials. */
  const icon = (sym, path, auth) => { state.iconReads.push({ path, auth }); const s = String(sym || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || '?'; return { status: 200, raw: Buffer.from(fakeLogoSvg(s, colourOf(s))), type: 'image/svg+xml' }; };
  route('GET', '/v1/instruments/{id}/icon', ALL, (c) => { const i = state.instrument(c.params.id); return icon(i.base, c.url.pathname, !!c.req.headers.authorization); });
  route('GET', '/static/icons/{file}', null, (c) => { const m = /^([A-Za-z0-9]+)\.svg$/.exec(c.params.file); if (!m) throw new Fail(404, 'NOT_FOUND', 'no such icon'); return icon(m[1], c.url.pathname, !!c.req.headers.authorization); });

  /* ---------- test controls ---------- */
  const targets = (body) => (body.accountId ? [state.requireAccount(body.accountId)] : [...state.accounts.values()].filter((a) => a.status === 'ACTIVE'));
  const fake = (path, fn) => route('POST', '/_fake/' + path, null, (c) => ok(fn(c.body || {}) || { ok: true }));
  // { instrumentId, volumeUsd }: 24h volume for the thin screen; volumeUsd null = no fresh candles (thin); omit volumeUsd to restore the default
  fake('volume', (b) => { if (b.volumeUsd === undefined) state.volumes.delete(String(b.instrumentId)); else state.volumes.set(String(b.instrumentId), b.volumeUsd === null ? null : Number(b.volumeUsd)); });
  fake('reset', () => state.reset());
  // { refuse: ['source', ...] } answers 400 when a candle request carries any of those params; { status: 500 } fails every candle
  // read; {} puts both back. state.candleReads counts candle requests.
  fake('candles', (b) => { state.candleRefuse = Array.isArray(b.refuse) ? b.refuse.map(String) : null; state.candleStatus = Number(b.status) || 0; state.candleReads = 0; });
  // { instrumentId, base, quote?, kind?, listStatus?, tickSize?, stepSize?, minQty?, maxLeverage?, price?, logoUrl? (or logo, iconUrl,
  // icon, image, imageUrl: sent as given) }: add an instrument as listed
  fake('oi', (b) => { state.oi = state.oi || {}; state.oi[b.instrumentId] = { usd: b.usd, status: b.status || 'LIVE' }; });
  fake('terms', (b) => { state.terms = state.terms || { by: {} }; if (b.off != null) state.terms.off = !!b.off; if (b.instrumentId) state.terms.by[b.instrumentId] = b; });
  fake('instrument', (b) => { const p = Number(b.price) || 100; state.instruments.push(Object.assign({ instrumentId: String(b.instrumentId), base: b.base, quote: b.quote, kind: b.kind, listStatus: b.listStatus, tickSize: b.tickSize || '0.01', stepSize: b.stepSize || '0.01', minQty: b.minQty || '0.01', maxLeverage: b.maxLeverage || 20, price: p, open: p, high: p, low: p, depth: null, feed: 'LIVE', status: 'TRADING' }, Object.fromEntries(LOGO_FIELDS.filter((k) => b[k] != null).map((k) => [k, b[k]])))); });
  fake('mark', (b) => ({ instrumentId: b.instrumentId, mark: dec(state.setMark(b.instrumentId, Number(b.price))) }));
  fake('walk', (b) => state.walk(Math.min(Number(b.steps) || 1, 10000)));
  fake('depth', (b) => { state.instrument(b.instrumentId).depth = b.qty === null || b.qty === undefined ? null : Number(b.qty); });
  fake('feed', (b) => state.setFeed(b.instrumentId, b.feedState));
  fake('roll', (b) => targets(b).forEach((a) => state.rollDay(a)));
  fake('funding', (b) => targets(b).forEach((a) => state.funding(a, b.instrumentId, Number(b.rate))));
  fake('halt', (b) => state.setControl({ mode: b.mode || 'HALT', reason: b.reason || 'test', instrumentId: b.instrumentId }, 'OPERATOR'));
  fake('flag', (b) => state.addFlag(b));
  // { accountId, type, data?, risk?, sequence?: 0 }: one event of any type, as given (v1 types the fake does not make itself, unknown
  // types). Into the account's journal (stream, REST and webhook as usual), or with sequence 0 a platform item outside the journal.
  fake('event', (b) => {
    if (typeof b.type !== 'string' || !b.type) throw new Fail(400, 'BAD_REQUEST', 'type is required');
    const data = b.data && typeof b.data === 'object' ? b.data : {};
    if (b.sequence === 0) return { event: state.platformEvent(b.type, data, typeof b.accountId === 'string' ? b.accountId : '') };
    return { event: state.push(state.requireAccount(b.accountId), b.type, data, b.risk !== undefined ? { risk: b.risk } : null) };
  });
  // { mode: 'null' }: risk null on account reads and no risk on new events (an older account); { mode: 'v1' } (default) puts it back
  fake('risk', (b) => { state.riskMode = b.mode === 'null' ? 'null' : 'v1'; return { risk: state.riskMode }; });
  fake('service', (b) => { state.service = ['gateway', 'down'].includes(b.mode) ? b.mode : ''; return { service: state.service || 'json' }; });
  fake('expire', (b) => ({ expired: state.expireTokens(b.subject) }));
  /* one-shot fault for the next matching request: { status, method, path, commit } */
  fake('next', (b) => { state.faults.push({ commit: true, ...b }); });
};
