#!/usr/bin/env node
// Platform API v1 account opening (gap report row B, lane pte-config), against the local fake engine (tools/dev/pte-fake) only:
//   - a real purchase (staff mode) -> the thin-market screen ($10M, 3x) runs once before the first POST, its answer is saved in the
//     stored body (audit pte.provision.thin), the account opens with every v1 field and purchaseId o<order>.<account>, and the
//     read-back against effectiveConfig is ok
//   - fees per class on the engine: a fill on a stock, an index, a commodity and an ETF pays 0.020% taker, crypto 0.045%; a Back
//     Office fee change reaches a new account as feePolicy overrides
//   - leverage per class: the engine's trading terms = min(our class cap, the instrument's cap, 3x when thin) on every market
//   - screen failures: 5xx/202 retried with nothing created and the body still a draft; 400 failed + alert; a cart of two accounts in
//     one order opens both (one purchaseId each); the engine refuses one purchase bound to two accounts in a phase
//   - read-back: an active rule we did not send, a changed v1 field, and an unreadable program (effectiveConfig null) are mismatches
//   - previewRules: applicable, scheduled, version conflict, open-position refusal, refused here (nothing sent), 5xx / 202 / 404
//   - settings: trade.cfg thin list to engine ids; the funded switch (kv pte.funded) is off unless { on: true }
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_provision_v1.test.js
//
// Local lane database only (fs_<lane> on localhost); stop the lane server first (its worker would race the test's runs).
// Everything made here is removed at the end; kv pte.mode, trade.cfg and pte.funded are put back. Alerts are recorded, not sent.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

let db, core, M, I, SW, PV, C, R, FAKE; const KV0 = {}; let mailT = null; let alertT = null;
const USERS = []; const ALERTS = [];
const PLAT = { role: 'platform', subject: 'fs-backend' };
const tag = () => crypto.randomBytes(5).toString('hex');
const CSV = fs.readFileSync(path.join(__dirname, 'fixtures', 'pte-evaluation-v1.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(','));

async function mkUser(role) {
  const t = tag(); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified) VALUES($1,$2,'x','Pte','V1',$3,true) RETURNING id", ['T-PV1' + t, 'pte-v1-' + t + '@qa.fundedsky.test', role || 'trader']);
  USERS.push(u.id); return u.id;
}
async function buy(uid, plan = 'classic', size = 50000, qty = 1) {
  const pr = await core.priceCart([{ plan, size, qty }], { userId: uid, noCard: true });
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation',$3,$4,$5,$6,$7,'paid','test',now()) RETURNING id, code",
    ['FS-ORD-QA' + tag(), uid, JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total]);
  const f = await core.fulfilOrder(o.id); assert.equal(f.accounts.length, qty); return { ids: f.accounts, id: f.accounts[0], order: o };
}
const fake = (p, body) => fetch(FAKE.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
const ta = (fsId) => db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [fsId]);
const prov = (acctId) => db.one('SELECT * FROM pte_provision WHERE acct_id=$1', [acctId]);
const audits = (action, id) => db.all('SELECT meta FROM audit WHERE action=$1 AND target=$2', [action, id]);
const held = (ext) => FAKE.state.account(ext);
const due = (acctId) => db.q('UPDATE pte_provision SET next_at=now() WHERE acct_id=$1', [acctId]);
const vdue = (acctId) => db.q('UPDATE pte_provision SET verify_next_at=now() WHERE acct_id=$1', [acctId]);
const setKv = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]);
const setMode = (mode) => setKv('pte.mode', { mode, reason: 'pte_provision_v1 test', by: null, byName: 'QA', at: new Date().toISOString() });
// staff purchase in staff mode -> { id, t (trade account), ext }
async function opened(plan, size) { await setMode('staff'); const st = await mkUser('support'); const b = await buy(st, plan, size); const t = await ta(b.id); return Object.assign(b, { st, t, ext: 'fs-' + b.id }); }

test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db');
  core = require('../../server/core'); M = require('../../server/mail'); I = require('../../server/integrations'); R = require('../../server/rules');
  SW = require('../../server/pte/switch'); PV = require('../../server/pte/provision'); C = require('../../server/pte/client');
  mailT = M.t; M.t = () => {};
  alertT = I.alert; I.alert = async (kind, text) => { ALERTS.push({ kind, text }); };
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 3000 });
  SW.setConfigured(async () => true);
  for (const k of ['pte.mode', 'trade.cfg', 'pte.funded']) KV0[k] = await db.one('SELECT v FROM kv WHERE k=$1', [k]);
  // the thin screen's readings: two markets under $10M, one with no fresh candles; everything else at the fake's $50M
  await fake('/_fake/volume', { instrumentId: 'CASHCATUSDT-PERP', volumeUsd: 2e6 });
  await fake('/_fake/volume', { instrumentId: 'TSLAUSDT-PERP', volumeUsd: 9999999 });
  await fake('/_fake/volume', { instrumentId: 'PONSUSDT-PERP', volumeUsd: null });
  await fake('/_fake/volume', { instrumentId: 'SOLUSDT-PERP', volumeUsd: 10e6 });
});
test.after(async () => {
  if (!DB_OK) return;
  M.t = mailT; I.alert = alertT; await PV.stop();
  for (const [k, row] of Object.entries(KV0)) { if (row) await db.q('UPDATE kv SET v=$2 WHERE k=$1', [k, JSON.stringify(row.v)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]); }
  const ids = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [USERS])).map((x) => x.id);
  const ocodes = (await db.all('SELECT code FROM orders WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1)', [USERS])).map((x) => 'T' + x.id);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [ids.concat(ocodes, tids)]);
  await db.q('DELETE FROM trade_accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM days WHERE account_id = ANY($1)', [ids]).catch(() => {});
  await db.q('UPDATE accounts SET parent_id=NULL WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM user_packs WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  if (FAKE) await FAKE.stop(); await db.end();
});

T2('a purchase: thin screen once before the first POST, saved and audited; the account opens with every v1 field and its purchaseId; read-back ok', async () => {
  await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  const b = await opened('classic', 50000); const { t, ext } = b;
  let p = await prov(t.id);
  assert.ok(PV.needsResolve(p.body), 'queued as a draft: the threshold without a snapshot');
  assert.equal(p.body.purchaseId, `o${b.order.id}.${b.id}`);
  ALERTS.length = 0; const r = await PV.run();
  assert.equal(r.active, 1, JSON.stringify(r)); assert.equal(r.verify.ok, 1, JSON.stringify(r));
  p = await prov(t.id); const tp = p.body.config.tradingProfile;
  assert.ok(!PV.needsResolve(p.body)); assert.ok(Number.isInteger(tp.thinSnapshotUs)); assert.equal(tp.thinVolumeThresholdUsd, '10000000'); assert.equal(tp.thinMaxLeverage, 3);
  assert.deepEqual(tp.volumeThinInstrumentIds.slice().sort(), ['CASHCATUSDT-PERP', 'PONSUSDT-PERP', 'TSLAUSDT-PERP'], 'under $10M or unread; exactly $10M passes');
  assert.deepEqual((await ta(b.id)).ext_cfg, p.body.config, 'ext_cfg is what was sent');
  const au = await audits('pte.provision.thin', b.id); assert.equal(au.length, 1);
  assert.equal(au[0].meta.thin, 3); assert.equal(au[0].meta.unread, 1); assert.equal(au[0].meta.threshold, '10000000');
  // the engine holds the body exactly as stored (so a retry is a replay) with every v1 rule
  const a = held(ext); assert.equal(a.purchaseId, p.body.purchaseId); assert.deepEqual(a.config, p.body.config);
  for (const [k, v] of Object.entries({ maxLeverage: 10, breachExecution: 'MARK', stalePriceGuard: true, fundingMode: 'HOURLY', advancedTrading: true, marginMode: 'CROSS', drawdownType: 'STATIC', dailyLossRate: '0.03', maxDrawdownRate: '0.06', profitTargetRate: '0.1', payoutsEnabled: false })) assert.deepEqual(a.config[k], v, k);
  assert.deepEqual(a.config.orderPolicy, { maxOpenOrders: 50, marketSlippageRate: '0.05' }); assert.deepEqual(a.config.programPolicy, { drawdownAction: 'FAIL_ACCOUNT', profitTargetBasis: 'BALANCE' });
  assert.equal(a.config.phase, 'challenge'); assert.ok(!('minTradingDays' in a.config) && !('trailingLockProfit' in a.config));
  p = await prov(t.id); assert.equal(p.verify, 'ok'); assert.deepEqual(p.verify_diff, { diffs: [], extra: [], omitted: [] }); assert.equal(p.held.effectiveConfig.fundingMode, 'HOURLY');
  assert.ok(!ALERTS.some((x) => x.text.includes(ext)));
  // a later run never resolves again
  await due(t.id); await PV.run(); assert.equal((await audits('pte.provision.thin', b.id)).length, 1);
});

T2('fees per class on the engine: stocks, indices, commodities and ETFs 0.020% taker, crypto 0.045%; leverage per class = min(class, instrument, thin 3x)', async () => {
  await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  const b = await opened('wide', 100000); await PV.run(); const { ext } = b; const S = (await ta(b.id)).rules;
  assert.equal(held(ext).status, 'ACTIVE');
  const orders = [['AAPLUSDT-PERP', '1', 0.0002], ['SP500USDT-PERP', '0.01', 0.0002], ['GOLDUSDT-PERP', '0.01', 0.0002], ['DRAMUSDT-PERP', '1', 0.0002], ['BTCUSDT-PERP', '0.01', 0.00045], ['WIFUSDT-PERP', '1', 0.00045]];
  for (const [iid, qty] of orders) await C.call('POST', `/v1/accounts/${ext}/orders`, { as: PLAT, body: { clientOrderId: 'qa-' + tag(), instrumentId: iid, side: 'BUY', type: 'MARKET', qty }, read: false });
  await new Promise((r) => setTimeout(r, 50));
  const fills = (await C.call('GET', `/v1/accounts/${ext}/fills`, { as: PLAT })).data;
  for (const [iid, , rate] of orders) {
    const f = fills.find((x) => x.instrumentId === iid); assert.ok(f, iid + ' filled');
    assert.ok(Math.abs(Number(f.fee) / (Number(f.qty) * Number(f.avgPrice)) - rate) < 1e-9, `${iid} pays ${rate} (paid ${f.fee} on ${f.qty} at ${f.avgPrice})`);
  }
  // every market: the engine's cap equals what SkyX applies, min(our class cap, the instrument's cap), and 3x on a thin market
  const terms = (await C.call('GET', `/v1/accounts/${ext}/trading-terms`, { as: PLAT })).data.terms; const byId = Object.fromEntries(terms.map((x) => [x.instrumentId, x]));
  const CLS = require('../../server/pte/classes'); const thin = new Set(held(ext).config.tradingProfile.volumeThinInstrumentIds);
  for (const [iid, feeGroup, taker, maker, , instrumentMax] of CSV) {
    const tm = byId[iid]; assert.ok(tm, iid);
    const ours = Math.min(S.lev[R.levClass(CLS.ofBase(iid.replace(/USDT-PERP$/, '')).id, S)], Number(instrumentMax), thin.has(iid) ? 3 : Infinity);
    assert.equal(tm.maxLeverage, ours, `${iid} leverage`);
    assert.equal(Number(tm.takerFeeRate), Number(taker), iid); assert.equal(Number(tm.makerFeeRate), Number(maker), iid); assert.equal(tm.feeSource, 'PROFILE', `${iid} ${feeGroup}`);
  }
  assert.equal(byId['BTCUSDT-PERP'].maxLeverage, 10); assert.equal(byId['SOLUSDT-PERP'].maxLeverage, 5); assert.equal(byId['AAPLUSDT-PERP'].maxLeverage, 4); assert.equal(byId['GOLDUSDT-PERP'].maxLeverage, 8);
  assert.equal(byId['TSLAUSDT-PERP'].thinMarket, true); assert.equal(byId['CASHCATUSDT-PERP'].maxLeverage, 2, 'thin, and the instrument is 2x');
});

T2('a Back Office fee change reaches a NEW account as feePolicy overrides (the profile rates are fixed); the thin list and slippage come from trade.cfg', async () => {
  await setKv('trade.cfg', { tradfiTakerBps: 3, tradfiMakerBps: 1, thinMarkets: ['WIF-PERP', 'XYZ-NVDA-PERP', 'NOPE-PERP'], maxSlipPct: 0.04 });
  const o = await PV.cfgOpts(db); assert.deepEqual(o.thinIds, ['NVDAUSDT-PERP', 'WIFUSDT-PERP'], 'our ids as engine ids; one the engine does not list is left out');
  const b = await opened('sprint', 25000); await PV.run(); const { ext, t } = b;
  const c = held(ext).config; assert.equal(c.feePolicy.markets.length, 58); assert.deepEqual(c.tradingProfile.thinInstrumentIds, ['NVDAUSDT-PERP', 'WIFUSDT-PERP']); assert.equal(c.orderPolicy.marketSlippageRate, '0.04');
  await C.call('POST', `/v1/accounts/${ext}/orders`, { as: PLAT, body: { clientOrderId: 'qa-' + tag(), instrumentId: 'AAPLUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '1' }, read: false });
  await C.call('POST', `/v1/accounts/${ext}/orders`, { as: PLAT, body: { clientOrderId: 'qa-' + tag(), instrumentId: 'ETHUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.1' }, read: false });
  await new Promise((r) => setTimeout(r, 50));
  const fills = (await C.call('GET', `/v1/accounts/${ext}/fills`, { as: PLAT })).data; const rate = (iid) => { const f = fills.find((x) => x.instrumentId === iid); return Number(f.fee) / (Number(f.qty) * Number(f.avgPrice)); };
  assert.ok(Math.abs(rate('AAPLUSDT-PERP') - 0.0003) < 1e-9); assert.ok(Math.abs(rate('ETHUSDT-PERP') - 0.00045) < 1e-9, 'crypto stays on the profile');
  assert.equal((await prov(t.id)).verify, 'ok', 'the overrides read back');
  await db.q("DELETE FROM kv WHERE k='trade.cfg'");
});

T2('thin screen failures: 5xx and 202 retried with nothing created and the body still a draft; 400 failed with an alert, never posted', async () => {
  await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  const b = await opened('classic', 10000); const { t, ext } = b;
  // a read is retried 3 times by the client: three 500s make one failed pass
  for (let i = 0; i < 3; i++) await fake('/_fake/next', { status: 500, method: 'POST', path: '/v1/trading-profiles/resolve', commit: false });
  let r = await PV.run(); assert.equal(r.retry, 1, JSON.stringify(r));
  let p = await prov(t.id); assert.equal(p.status, 'queued'); assert.ok(PV.needsResolve(p.body)); assert.equal(held(ext), null, 'no account without the screen'); assert.match(p.last_error, /INTERNAL/);
  await due(t.id); await fake('/_fake/next', { status: 202, method: 'POST', path: '/v1/trading-profiles/resolve', commit: false });
  r = await PV.run(); p = await prov(t.id); assert.equal(p.status, 'queued'); assert.match(p.last_error, /PENDING/); assert.equal(held(ext), null);
  await due(t.id); r = await PV.run(); assert.equal(r.active, 1, JSON.stringify(r)); assert.equal(held(ext).status, 'ACTIVE');
  // 400: our screen request is wrong -> failed, alert, nothing created, not retried
  const b2 = await opened('classic', 10000);
  await fake('/_fake/next', { status: 400, code: 'BAD_REQUEST', method: 'POST', path: '/v1/trading-profiles/resolve', commit: false });
  ALERTS.length = 0; await PV.run();
  p = await prov(b2.t.id); assert.equal(p.status, 'failed'); assert.match(p.last_error, /refused the thin-market screen/); assert.equal(held(b2.ext), null);
  assert.ok(ALERTS.some((x) => x.kind === 'risk' && x.text.includes(b2.ext))); assert.equal((await PV.run()).sent, 0);
});

T2('purchaseId: two accounts from one order both open (one key each); the engine refuses one purchase bound to two accounts in a phase', async () => {
  await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  await setMode('staff'); const st = await mkUser('support'); const b = await buy(st, 'classic', 5000, 2);
  await PV.run(); const keys = [];
  for (const id of b.ids) { const a = held('fs-' + id); assert.ok(a, id); assert.equal(a.status, 'ACTIVE'); keys.push(a.purchaseId); }
  assert.deepEqual(keys, b.ids.map((id) => `o${b.order.id}.${id}`)); assert.notEqual(keys[0], keys[1]);
  const p = await prov((await ta(b.ids[0])).id); const other = Object.assign({}, p.body, { accountId: 'fs-QA-' + tag() });
  await assert.rejects(C.call('POST', '/v1/accounts', { as: PLAT, body: other, read: false }), (e) => e.status === 409);
  // no order: no key (staff seeding, packs); an id the pattern refuses is left out rather than sent
  assert.equal(PV.purchaseIdOf({ id: 'FS-1', order_id: null }), null); assert.equal(PV.purchaseIdOf({ id: 'FS 1', order_id: 5 }), null);
});

T2('read-back against effectiveConfig: an active rule we did not send, a changed v1 field, an unreadable program -> mismatch + one alert each', async () => {
  await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  for (const [edit, want] of [
    [(a) => { a.current = Object.assign({}, a.current, { fundingMode: 'VENUE' }); }, (d) => assert.deepEqual(d.diffs.map((x) => [x.key, x.sent, x.held]), [['fundingMode', 'HOURLY', 'VENUE']])],
    [(a) => { a.current = Object.assign({}, a.current, { programPolicy: Object.assign({}, a.current.programPolicy, { maxPhaseDays: 30 }) }); }, (d) => assert.deepEqual(d.extra.map((x) => [x.key, x.held]), [['programPolicy.maxPhaseDays', 30]])],
    [(a) => { a.current = Object.assign({}, a.current, { orderPolicy: { maxOpenOrders: 200, marketSlippageRate: '0.05' } }); }, (d) => assert.deepEqual(d.diffs.map((x) => x.field), ['effectiveConfig.orderPolicy.maxOpenOrders'])]
  ]) {
    const b = await opened('classic', 25000);
    await fake('/_fake/next', { status: 404, code: 'NOT_FOUND', method: 'GET', path: '/v1/accounts/' + b.ext }); await PV.run();
    edit(held(b.ext)); ALERTS.length = 0; await vdue(b.t.id); await PV.verify();
    const p = await prov(b.t.id); assert.equal(p.verify, 'mismatch'); want(p.verify_diff);
    assert.equal(ALERTS.filter((x) => x.text.includes(b.ext)).length, 1); assert.equal((await ta(b.id)).status, 'active', 'alert only');
  }
  const PVp = require('../../server/pte/provision');
  const body = { traderId: 'u1', initialBalance: '1', config: { maxLeverage: 10 } };
  assert.deepEqual(PVp.compare(body, { traderId: 'u1', initialBalance: '1', config: { maxLeverage: 10 }, effectiveConfig: null }).diffs.map((x) => x.field), ['effectiveConfig']);
  // expanded defaults are not rules we did not send
  assert.deepEqual(PVp.compare(body, { traderId: 'u1', initialBalance: '1', config: {}, effectiveConfig: { maxLeverage: 10, fundingMode: 'VENUE', marginMode: 'CROSS', dailyLossAction: 'FAIL_ACCOUNT', minTradingDays: 0, usesOrderPolicy: false, defaultPolicies: { orderPolicy: { maxOpenOrders: 200 } } } }), { diffs: [], extra: [], omitted: [] });
});

T2('previewRules: applicable / scheduled / version conflict / open positions; refused here with nothing sent; 5xx, 202 and 404 handled', async () => {
  await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  const b = await opened('classic', 50000); await PV.run(); const { ext } = b;
  const cur = (await C.call('GET', '/v1/accounts/' + ext, { as: PLAT })).data.currentConfig;
  const req = (x) => Object.assign({ requestId: 'qa-' + tag(), expectedVersion: 1, action: 'APPLY_NOW', reason: 'QA preview', config: cur }, x);
  assert.deepEqual(await PV.previewRules(ext, req()), { ok: true, outcome: 'RULES_APPLIED', rulesVersion: 1, effectiveUs: null });
  const nd = await PV.previewRules(ext, req({ action: 'NEXT_DAY' })); assert.equal(nd.ok, true); assert.equal(nd.outcome, 'RULES_SCHEDULED'); assert.ok(nd.effectiveUs > Date.now() * 1000);
  const vc = await PV.previewRules(ext, req({ expectedVersion: 2 })); assert.equal(vc.ok, false); assert.equal(vc.why, 'refused'); assert.equal(vc.code, 'RULES_VERSION_CONFLICT');
  // refused here: the engine is never asked
  const n0 = FAKE.state.apiRequests;
  const bad = await PV.previewRules(ext, req({ config: Object.assign({}, cur, { maxLeverage: 5 }) })); assert.equal(bad.why, 'invalid'); assert.match(bad.problems.join(), /EVALUATION_V1 needs maxLeverage 10/);
  assert.equal((await PV.previewRules(ext, req({ action: 'PAUSE_TRADING' }))).why, 'invalid', 'a pause takes no config');
  assert.equal((await PV.previewRules(ext, { action: 'APPLY_NOW' })).why, 'invalid');
  if (typeof n0 === 'number') assert.equal(FAKE.state.apiRequests, n0, 'nothing sent');
  // faults: a 5xx after the client's retries and a 202 can be retried; a 404 cannot
  for (let i = 0; i < 3; i++) await fake('/_fake/next', { status: 500, method: 'POST', path: '/rules/preview', commit: false });
  const e5 = await PV.previewRules(ext, req()); assert.equal(e5.why, 'error'); assert.equal(e5.retry, true); assert.equal(e5.status, 500);
  await fake('/_fake/next', { status: 202, method: 'POST', path: '/rules/preview', commit: false });
  const e2 = await PV.previewRules(ext, req()); assert.equal(e2.code, 'PENDING'); assert.equal(e2.retry, true);
  const nf = await PV.previewRules('fs-QA-none', req()); assert.equal(nf.why, 'error'); assert.equal(nf.status, 404); assert.equal(nf.retry, false);
  // with an open position, only loss thresholds, targets and minimum days can change
  await C.call('POST', `/v1/accounts/${ext}/orders`, { as: PLAT, body: { clientOrderId: 'qa-' + tag(), instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.01' }, read: false });
  await new Promise((r) => setTimeout(r, 50));
  const lev = await PV.previewRules(ext, req({ config: Object.assign({}, cur, { maxLeverage: 9, tradingProfile: undefined }) }));
  assert.equal(lev.ok, false); assert.equal(lev.code, 'RULES_NOT_APPLICABLE');
  assert.equal(held(ext).journal.filter((e) => /^RULES_/.test(e.type)).length, 0, 'a preview never writes the journal');
});

T2('the funded switch is off unless kv pte.funded is { on: true }; funded still opens on SkyX (switch.js rule 0)', async () => {
  await db.q("DELETE FROM kv WHERE k='pte.funded'"); assert.equal((await PV.cfgOpts(db)).fundedOnEngine, false);
  for (const v of ['on', { on: 'true' }, { enabled: true }, 1]) { await setKv('pte.funded', v); assert.equal((await PV.cfgOpts(db)).fundedOnEngine, false, JSON.stringify(v)); }
  await setKv('pte.funded', { on: true }); assert.equal((await PV.cfgOpts(db)).fundedOnEngine, true);
  await setMode('all'); const st = await mkUser('support');
  assert.deepEqual(await SW.pick(db, { id: 'FS-X', user_id: st, order_id: 1, parent_id: null, comp: null }, { mode: 'perps', kind: 'funded', start: 50000 }), { engine: 'fs', why: 'funded' });
  await db.q("DELETE FROM kv WHERE k='pte.funded'"); await setMode('off');
});
