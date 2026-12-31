#!/usr/bin/env node
// SkyX matches the dashboard for engine (PTE) accounts (engine parity follow-ups, lane F):
//   - unit: server/pte/tradeapi.js effective() is server/pte/live.js effective() (one rule) over every status / mode / payout case
//   - unit: tradeapi state() and remark() against a stubbed engine: Daily Loss is Updating (stale, no level, no room) when the day
//     start is not today's UTC day, exactly when the dashboard (trader.perpsLive) says so; the engine's startOfDayEquity and
//     maxDrawdownLevel win when sent (and stay through remark); the profit target is on the closed balance with equity as
//     secondary; an account still being opened is Opening / Setup Problem with the dashboard's words, no engine call, no trading
//   - unit: Trade 2 (web/trade2) maps it: Updating rows, Breach Price on the max loss line only, target line from the server
//   - against the local fake engine (tools/dev/pte-fake) and the lane database: an engine Phase 2 is not called open until the engine
//     opens it (bell then, and the 'phase2' email), exactly once; an fs Phase 2 is unchanged; the Back Office card and SkyX flag a
//     stale day start on a real engine account, the same as the dashboard
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_skyx_parity.test.js
//
// Local lane database only. Stop the lane's server while it runs (its provisioning worker and opening bells would race this test).
// Everything made here is removed at the end, and the engine mode is put back as it was.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { pathToFileURL } = require('url');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const LV = require('../../server/pte/live');
const TA = require('../../server/pte/tradeapi');
const R = require('../../server/rules');
const web = (f) => import(pathToFileURL(path.join(__dirname, '../../web/trade2/src', f)).href);

// ---------- unit: one status rule ----------
test('effective: SkyX uses the dashboard rule (live.effective) for every engine status, mode and payout lock', () => {
  const T = TA.create({});
  const rows = []; for (const status of ['active', 'paused', 'breached', 'closed']) for (const pay_lock of [null, 'PAY-1']) rows.push({ id: 1, engine: 'pte', status, pay_lock, closed_reason: status === 'paused' ? 'Paused by FundedSky' : null });
  const accs = []; const modes = [['OPEN', 'OPEN'], ['CLOSE_ONLY', 'OPEN'], ['OPEN', 'FLATTEN'], ['HALT', 'OPEN'], ['OPEN', 'HALT']];
  for (const [st, why] of [['ACTIVE', ''], ['FAILED', 'DAILY_LOSS'], ['FAILED', 'MAX_DRAWDOWN'], ['FAILED', 'MAINTENANCE'], ['FAILED', 'OTHER'], ['PASSED', ''], ['CLOSED', ''], ['PAYOUT_REVIEW', '']])
    for (const [operator, platform] of modes) accs.push({ balance: '25000', positions: [], status: st, statusReason: why, tradingMode: { operator, platform } });
  let n = 0;
  for (const row of rows) for (const acc of accs) {
    const a = T.effective(row, acc); const b = LV.effective(row, LV.parse(acc, 1));
    assert.deepEqual([a.status, a.closed_reason || null, !!a.halt], [b.status, b.closed_reason || null, !!b.halt], JSON.stringify([row, acc])); n++;
  }
  assert.ok(n > 300);
  // the outcomes SkyX always had
  const eff = (row, acc) => T.effective(Object.assign({ id: 1, engine: 'pte', status: 'active', pay_lock: null }, row), Object.assign({ balance: '1', positions: [], status: 'ACTIVE', tradingMode: { operator: 'OPEN', platform: 'OPEN' } }, acc));
  assert.equal(eff({}, { status: 'FAILED', statusReason: 'DAILY_LOSS' }).closed_reason, 'Daily loss limit');
  assert.equal(eff({ status: 'paused' }, { tradingMode: { operator: 'HALT', platform: 'OPEN' } }).halt, true, 'a mirrored halt keeps its own sentence');
  assert.equal(eff({ pay_lock: 'PAY-1' }, { tradingMode: { operator: 'CLOSE_ONLY', platform: 'OPEN' } }).status, 'active', 'our payout lock keeps the payout message');
  assert.equal(eff({}, { tradingMode: { operator: 'CLOSE_ONLY', platform: 'OPEN' } }).closed_reason, 'close-only mode');
  assert.equal(T.effective({ id: 1, engine: 'pte', status: 'active' }, null).status, 'active', 'not read: ours stands');
});

// ---------- unit: state() / remark() against a stubbed engine ----------
const S = { v: 1, mode: 'perps', kind: 'eval', start: 25000, target: 2000, dll: 1000, maxLoss: 2000, ddType: 'static', lines: { max: 23000, target: 27000 } };
const TODAY = () => R.utcMidnight(new Date()).toISOString();
const YDAY = () => R.utcMidnight(new Date(), -1).toISOString();
// a tradeapi instance on a stubbed engine: acc is the engine's account object; calls counts engine calls; quote moves the mark
function stubbed(acc, o = {}) {
  const st = { calls: 0, mark: null };
  class HttpError extends Error {}
  const T = TA.create({
    client: () => ({ HttpError, call: async (m, p) => { st.calls++; return { data: /\/orders$/.test(p) ? [] : acc() }; } }),
    market: () => ({ ready: async () => {}, instrument: () => null, quote: () => (st.mark ? { mark: st.mark } : null), ourId: () => 'BTC-PERP' }),
    eng: () => ({ controls: async () => {}, config: async () => ({ takerBps: 4.5, makerBps: 1.5, minNotional: 10 }), marketStatus: () => ({}), statusNow: () => 'open' }),
    db: () => ({ one: async () => ({ n: 2 }) }),
    restrict: () => ({ statusOf: () => 'open' })
  }, o);
  return { T, st };
}
const row0 = (x) => Object.assign({ id: 77, user_id: 5, kind: 'eval', engine: 'pte', status: 'active', ext_id: 'fs-FS-25K-77', balance: '25500', start_balance: '25000', rules: S, day_start_equity: '25600', day_start_at: TODAY(), fs_account: 'FS-25K-77' }, x);
// one open BTC long at a loss: balance 25500, equity 25300
const acc0 = (x) => Object.assign({ balance: '25500', equity: '25300', unrealizedPnl: '-200', status: 'ACTIVE', statusReason: '', tradingMode: { operator: 'OPEN', platform: 'OPEN' }, positions: [{ instrumentId: 'BTCUSDT-PERP', qty: '0.1', entryPrice: '62000', markPrice: '60000', unrealizedPnl: '-200' }] }, x);
// the dashboard's figures for the same row and engine read (server/trader.js perpsLive)
// a v1 risk snapshot (openapi RiskSnapshot): day base 25,800, daily line 24,800, max loss line 23,100
const RISKV1 = { startOfDayBalance: '25500', startOfDayEquity: '25800', dailyLossBase: '25800', dailyLossLevel: '24800', maxLossLevel: '23100', peakEquity: '25900', peakClosedBalance: '25500', targetAmount: '2000', targetProgress: '500', trailingLocked: null, tradingDays: 2, tradingState: 'OPEN', reasons: [], resumeAtUs: null, asOfUs: 1767225600000000, sequence: 40, trackingSinceUs: 1767000000000000, tradingDay: 20261231, historyComplete: true, rulesVersion: 1, startOfDayQuality: 'OBSERVED', targetBlockers: [] };
const dash = (row, acc) => require('../../server/trader').perpsLive(null, {}, row, [], { [row.id]: LV.parse(acc, 1) });

test('state: daily base fresh / stale / from the engine, max loss line from the engine, all as the dashboard shows them', async () => {
  // fresh: today's day start
  let acc = acc0(); let row = row0(); let { T } = stubbed(() => acc);
  let s = await T.state(row); let d = dash(row, acc);
  assert.equal(s.acct.dayStale, false); assert.equal(s.acct.rules.dailyLoss.stale, false);
  assert.equal(s.acct.rules.dailyLoss.floor, 24600); assert.equal(s.acct.rules.dailyLoss.left, 700); assert.equal(s.acct.rules.dailyLoss.used, 300); assert.equal(s.acct.dayStartEquity, 25600);
  assert.equal(s.acct.left.daily, d.ck.left.daily, 'Daily Loss Left = dashboard'); assert.equal(s.acct.left.max, d.ck.left.max, 'Max Loss Room = dashboard'); assert.equal(s.acct.rules.dailyLoss.used, d.used);
  assert.equal(s.acct.rules.maxLoss.src, 'calculated'); assert.equal(s.acct.floorSrc, 'calculated');
  // stale: the day roll for today has not reached us (yesterday, never, one ms before midnight)
  for (const at of [YDAY(), null, new Date(R.utcMidnight(new Date()).getTime() - 1).toISOString()]) {
    row = row0({ day_start_at: at }); s = await T.state(row); d = dash(row, acc);
    assert.equal(d.dayStale, true, 'the dashboard says stale: ' + at);
    assert.equal(s.acct.dayStale, true); const dl = s.acct.rules.dailyLoss;
    assert.deepEqual([dl.stale, dl.floor, dl.left, dl.used, dl.base, dl.limit], [true, null, null, null, null, 1000], 'no level, no room, no base: ' + at);
    assert.equal(s.acct.lines.daily, null); assert.equal(s.acct.left.daily, null); assert.equal(s.acct.dayStartEquity, null, 'no Today P&L from yesterday');
    assert.equal(s.acct.left.max, d.ck.left.max, 'max loss room still shown, as on the dashboard'); assert.equal(s.acct.left.max, 2300);
  }
  // a passed account is not judged for today
  row = row0({ status: 'passed', day_start_at: YDAY() }); s = await T.state(row); assert.equal(s.acct.dayStale, false);
  // the old top-level fields are not v1: never read (risk is what counts)
  acc = acc0({ startOfDayEquity: '25800', maxDrawdownLevel: '23100' }); ({ T } = stubbed(() => acc));
  row = row0({ day_start_at: YDAY() }); s = await T.state(row); assert.equal(s.acct.dayStale, true); assert.equal(s.acct.floorSrc, 'calculated');
  // the engine's own day base and max loss line (v1 risk snapshot), even with yesterday's mirror
  acc = acc0({ risk: RISKV1 }); ({ T } = stubbed(() => acc));
  row = row0({ day_start_at: YDAY() }); s = await T.state(row); d = dash(row, acc);
  assert.equal(s.acct.dayStale, false); assert.equal(s.acct.dayStartSrc, 'engine'); assert.equal(s.acct.dayStartEquity, 25800);
  assert.equal(s.acct.rules.dailyLoss.floor, 24800); assert.equal(s.acct.left.daily, d.ck.left.daily);
  assert.equal(s.acct.rules.maxLoss.floor, 23100); assert.equal(s.acct.rules.maxLoss.src, 'engine'); assert.equal(s.acct.left.max, 2200); assert.equal(s.acct.left.max, d.ck.left.max);
  // the engine's daily line wins over base - limit when it differs; SkyX and the dashboard agree
  acc = acc0({ risk: Object.assign({}, RISKV1, { dailyLossLevel: '24850' }) }); ({ T } = stubbed(() => acc));
  s = await T.state(row); d = dash(row, acc);
  assert.equal(s.acct.rules.dailyLoss.floor, 24850); assert.equal(s.acct.left.daily, 450); assert.equal(s.acct.left.daily, d.ck.left.daily);
  // risk null (an older account before activation): our mirror, as before
  acc = acc0({ risk: null }); ({ T } = stubbed(() => acc)); s = await T.state(row);
  assert.equal(s.acct.dayStale, true); assert.equal(s.acct.floorSrc, 'calculated'); assert.equal(s.acct.rules.maxLoss.floor, 23000);
});

test('remark: the figures follow the mark on the same lines (engine lines kept, stale stays Updating)', async () => {
  let acc = acc0({ risk: RISKV1 }); let { T, st } = stubbed(() => acc);
  const row = row0({ day_start_at: YDAY() }); let s = await T.state(row);
  st.mark = 59000; let m = T.remark(row, s);
  assert.equal(m.sum.equity, 25200, 'equity moved by the P&L');
  assert.equal(m.acct.rules.maxLoss.floor, 23100, 'engine max loss line kept'); assert.equal(m.acct.left.max, 2100);
  assert.equal(m.acct.rules.dailyLoss.floor, 24800, 'engine day start kept'); assert.equal(m.acct.left.daily, 400); assert.equal(m.acct.dayStale, false);
  acc = acc0(); ({ T, st } = stubbed(() => acc)); s = await T.state(row); st.mark = 59000; m = T.remark(row, s);
  assert.equal(m.acct.dayStale, true); assert.equal(m.acct.rules.dailyLoss.left, null); assert.equal(m.acct.left.daily, null); assert.equal(m.acct.rules.maxLoss.floor, 23000);
});

test('profit target: on the closed balance (the engine\'s basis), equity as secondary; remark does not move it', async () => {
  const acc = acc0(); const { T, st } = stubbed(() => acc); const row = row0();
  const s = await T.state(row); const t = s.acct.rules.profitTarget;
  assert.deepEqual([t.line, t.left, t.progress, t.basis, t.equityLeft], [27000, 1500, 500, 'closed', 1700]);
  assert.equal(s.acct.left.target, 1500, 'left.target on the closed balance too (list rows)');
  // the dashboard's target check is on the closed balance: same need and have
  st.mark = 63000; const m = T.remark(row, s);
  assert.equal(m.acct.rules.profitTarget.left, 1500); assert.equal(m.acct.rules.profitTarget.progress, 500); assert.equal(m.acct.rules.profitTarget.equityLeft, 1400, 'equity at today\'s prices moves');
  assert.equal(m.acct.left.target, 1500);
});

test('opening / setup problem: the dashboard\'s state and words, no engine call, no trading, no room', async () => {
  const keep = Object.assign({}, LV._opts); let prov = { status: 'queued', tries: 0 };
  LV._opts.db = () => ({ all: async () => [Object.assign({ acct_id: '77' }, prov)] });
  try {
    const { T, st } = stubbed(() => acc0());
    const row = row0({ status: 'provisioning', day_start_at: null, day_start_equity: null, balance: '25000' });
    let s = await T.state(row);
    assert.equal(st.calls, 0, 'the engine is not asked');
    assert.deepEqual([s.acct.status, s.acct.opening, s.acct.canTrade, s.acct.reason, s.acct.rules], ['provisioning', 'opening', false, LV.OPENING_TEXT.opening.reason, null]);
    assert.deepEqual([s.acct.lines, s.acct.left, s.orders, s.sum.positions], [{}, {}, [], []]); assert.equal(s.sum.equity, 25000);
    prov = { status: 'failed', tries: 1 }; s = await T.state(row);
    assert.deepEqual([s.acct.opening, s.acct.reason, s.acct.canTrade], ['setup', LV.OPENING_TEXT.setup.reason, false]);
    // the account list row: no rule room from our own engine's maths
    const lr = await T.listRow(row, { id: 77, status: 'provisioning', rules: { lines: { max: 23000 }, left: { max: 2000 } } });
    assert.deepEqual([lr.status, lr.opening, lr.canTrade, lr.rules], ['provisioning', 'setup', false, null]);
    // an order, a cancel or a close on it is refused with the same words before the engine is asked (not "not found")
    const calls0 = st.calls;
    const PO = TA.create({ client: () => ({ HttpError: class extends Error {}, call: async () => { st.calls++; return { data: {} }; } }), market: () => ({ ready: async () => {}, has: () => true, instrument: (id) => ({ id, pteId: 'BTCUSDT-PERP', label: 'BTC-PERP' }), quote: () => null }) });
    for (const f of [() => PO.placeOrder(row, { market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01, cid: 'qaorder0001' }), () => PO.cancel(row, 'qaorder0001'), () => PO.closePosition(row, { market: 'BTC-PERP' })])
      await assert.rejects(f(), (e) => e.status === 409 && e.message === LV.OPENING_TEXT.setup.reason);
    assert.deepEqual(await PO.history(row, 'fills', {}), [], 'no history yet, not a 404'); assert.deepEqual((await PO.equity(row, {})).points, []);
    assert.equal(st.calls, calls0, 'nothing sent to the engine');
    // the gates: an order on it is refused with the opening sentence
    assert.equal(require('../../server/trade/api').reasonOf(row), LV.OPENING_TEXT.opening.reason);
    assert.throws(() => require('../../server/trade/api').gate(row, 'open'), (e) => e.message === LV.OPENING_TEXT.opening.reason);
    // the dashboard words are the same strings
    const d = require('../../server/trader').perpsLive(null, {}, row, [], { 77: { opening: 'setup' } }); assert.equal(d.state, 'setup');
  } finally { Object.assign(LV._opts, keep); }
});

// ---------- unit: Trade 2 ----------
test('Trade 2: Updating rows, Breach Price on the max loss line only, target line and closed-balance wording', async () => {
  const { toAccount } = await web('engine/live/accounts.js'); const { breachPrice, targetLine } = await web('core/breach.js'); const P = await web('accounts/parts.js');
  const acc = acc0(); const { T } = stubbed(() => acc);
  const st = await T.state(row0({ day_start_at: YDAY() }));
  const a = toAccount({ id: 77, label: 'Classic 25K', kind: 'eval', start: 25000 }, st);
  assert.equal(a.rules.dailyLoss.stale, true); assert.equal(a.rules.dailyLoss.floor, null); assert.equal(a.dayStartEquity, null); assert.equal(a.todayPnl, null);
  const rows = P.ruleRows(a); const dr = rows.find((r) => r.key === 'daily');
  assert.deepEqual([dr.value, dr.stale, dr.frac], ['Updating', true, 0]); assert.match(dr.tip, /still applies/); assert.match(dr.limit, /1,000/);
  assert.equal(P.lossRoom(a, 'daily').left, 'Updating'); assert.notEqual(P.lossRoom(a, 'max').left, 'Updating');
  // Breach Price: max loss line only (equity 25300, line 23000, 0.1 BTC at 60000 -> 37000)
  const b = breachPrice({ side: 'long', size: 0.1, mark: 60000, equity: a.equity, rules: a.rules }); assert.deepEqual(b, { price: 37000, rule: 'max' });
  // fresh: the daily line is nearer, so it is the one
  const a2 = toAccount({ id: 77, label: 'Classic 25K', kind: 'eval', start: 25000 }, await T.state(row0()));
  assert.equal(breachPrice({ side: 'long', size: 0.1, mark: 60000, equity: a2.equity, rules: a2.rules }).rule, 'daily');
  // target: the server's line, progress on the closed balance, equity in the tip
  assert.equal(targetLine(a2), 27000); assert.equal(a2.rules.profitTarget.basis, 'closed');
  const tr = P.ruleRows(a2).find((r) => r.key === 'target'); assert.match(tr.left, /on closed balance/); assert.match(tr.tip, /At today\u2019s prices, with your open positions: \$1,700/);
  // the opening state: Opening / Setup Problem pill, nothing trades
  const op = toAccount({ id: 77, label: 'Classic 25K', kind: 'eval', start: 25000 }, { acct: { id: 77, status: 'provisioning', opening: 'setup', reason: LV.OPENING_TEXT.setup.reason, rules: null, start: 25000 }, sum: { balance: 25000, equity: 25000, upnl: 0, positions: [] }, orders: [] });
  assert.deepEqual([op.status, op.opening, op.canOpen, op.canClose, op.rules, op.statusReason], ['halted', 'setup', false, false, null, LV.OPENING_TEXT.setup.reason]);
  assert.match(P.statusPill(op), /Setup Problem/);
});

// ---------- against the fake engine ----------
let db, core, PV, C, SW, OPN, mail, FAKE, modeWas; const USERS = []; const FSIDS = []; const ORDERS = []; const MAILS = []; let keepT;
test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); core = require('../../server/core'); PV = require('../../server/pte/provision'); C = require('../../server/pte/client');
  SW = require('../../server/pte/switch'); OPN = require('../../server/pte/opening'); mail = require('../../server/mail');
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 1500, attempts: 1 });
  SW.setConfigured(async () => true);
  LV._opts.ttlMs = 0; LV.reset();
  modeWas = await db.one("SELECT v FROM kv WHERE k='pte.mode'");
  // the emails core and opening.js send, caught here (the local database has email off anyway; test users are never mailed)
  keepT = mail.t; mail.t = (key, uid, vars) => { MAILS.push({ key, uid, account: vars && vars.account, vars }); };
});
test.after(async () => {
  if (!DB_OK) return;
  mail.t = keepT;
  if (modeWas) await db.q("UPDATE kv SET v=$1 WHERE k='pte.mode'", [JSON.stringify(modeWas.v)]); else await db.q("DELETE FROM kv WHERE k='pte.mode'");
  await require('../../server/trade/bridge').drain().catch(() => {});
  const all = (await db.all('SELECT id FROM accounts WHERE id = ANY($1) OR parent_id = ANY($1)', [FSIDS])).map((x) => x.id);
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [all])).map((x) => x.id);
  const pids = (await db.all('SELECT id FROM pte_provision WHERE acct_id = ANY($1::bigint[])', [tids])).map((x) => String(x.id));
  await db.q('DELETE FROM auto_sent WHERE key = ANY($1)', [pids.flatMap((p) => ['pte.open.wait.' + p, 'pte.open.ready.' + p])]).catch(() => {});
  await db.q('DELETE FROM pte_provision WHERE acct_id = ANY($1::bigint[])', [tids]).catch(() => {});
  for (const t of ['trade_fills', 'trade_days', 'trade_events', 'trade_positions', 'trade_orders']) await db.q(`DELETE FROM ${t} WHERE acct_id = ANY($1::bigint[])`, [tids]).catch(() => {});
  await db.q('DELETE FROM trade_accounts WHERE id = ANY($1::bigint[])', [tids]).catch(() => {});
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [all]).catch(() => {});
  await db.q('DELETE FROM days WHERE account_id = ANY($1)', [all]).catch(() => {});
  await db.q('UPDATE accounts SET parent_id=NULL WHERE id = ANY($1)', [all]).catch(() => {});
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [all]).catch(() => {});
  await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM orders WHERE id = ANY($1)', [ORDERS]).catch(() => {});
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]).catch(() => {});
  await FAKE.stop(); await db.pool.end().catch(() => {});
});

async function buy2(mode) {
  await db.q("INSERT INTO kv(k,v) VALUES('pte.mode',$1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify({ mode })]);
  const tag = crypto.randomBytes(4).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,status) VALUES($1,$2,'x','PTE Phase2','trader',true,'active') RETURNING *", ['T-P2' + tag, 'ptephase2-' + tag + '@qa.fundedsky.test']); USERS.push(u.id);
  // a 2-Step Phase 1 on a paid order, made as fulfilOrder makes it (the plan is not on sale in the local catalog, as in pte_provision)
  const od = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation','[]','[]',0,0,0,'paid','test',now()) RETURNING id", ['FS-ORD-P2' + tag.toUpperCase(), u.id]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: u.id, orderId: od.id, plan: 'classic2', size: 50000, platform: 'FundedSky Trade', addons: [] })); FSIDS.push(id);
  return { u, id };
}
const bells = (uid, like) => db.all('SELECT * FROM notifications WHERE user_id=$1 AND title LIKE $2 ORDER BY id', [uid, like]);
const pass1 = (id) => db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [id, { passed: new Date().toISOString() }]);

T2('engine Phase 2: "passed, being opened" now; "Phase 2 is ready" bell and the phase2 email once the engine opens it, once', async () => {
  MAILS.length = 0;
  const { u, id: p1 } = await buy2('all');
  assert.equal((await db.one('SELECT engine FROM accounts WHERE id=$1', [p1])).engine, 'pte');
  await PV.run(); assert.equal((await db.one('SELECT status FROM trade_accounts WHERE fs_account=$1', [p1])).status, 'active', 'Phase 1 opened on the engine');
  await pass1(p1);
  const r = await core.openPhase2(null, p1, { why: 'test' }); assert.ok(r.created); const p2 = r.id;
  const t2 = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [p2]); assert.equal(t2.engine, 'pte'); assert.equal(t2.status, 'provisioning');
  await new Promise((res) => setImmediate(res));
  const passed = await bells(u.id, 'You passed Phase 1%'); assert.equal(passed.length, 1);
  assert.match(passed[0].body, /being opened on SkyX/); assert.doesNotMatch(passed[0].body, /is open on SkyX/); assert.equal(passed[0].go, 'account?acct=' + p2);
  assert.equal(MAILS.filter((m) => m.key === 'phase2').length, 0, 'no "Phase 2 is open" email yet');
  const au = await db.one("SELECT meta FROM audit WHERE action='pte.phase2.deferred' AND target=$1", [p2]); assert.ok(au); assert.equal(au.meta.phase1, p1);
  // the dashboard says Opening meanwhile; bells say nothing yet
  const x = (await require('../../server/trader').boot(u, null, 'app.fundedsky.localhost')).ACC.find((y) => y.id === p2); assert.equal(x.status, 'Opening');
  await OPN.bells(); assert.equal((await bells(u.id, `Your Phase 2 account ${p2} is ready`)).length, 0);
  // the engine opens it
  await db.q('UPDATE pte_provision SET next_at=now() WHERE acct_id=$1', [t2.id]); await PV.run();
  assert.equal((await db.one('SELECT status FROM trade_accounts WHERE id=$1', [t2.id])).status, 'active');
  await OPN.bells(); await new Promise((res) => setImmediate(res));
  const ready = await bells(u.id, `Your Phase 2 account ${p2} is ready`); assert.equal(ready.length, 1, 'one Phase 2 ready bell');
  assert.match(ready[0].body, /open on SkyX now/); assert.match(ready[0].body, /Phase 2 target/); assert.equal(ready[0].go, 'account?acct=' + p2);
  const pm = MAILS.filter((m) => m.key === 'phase2'); assert.deepEqual(pm.map((m) => [m.uid, m.account, m.vars.phase1]), [[u.id, p2, p1]], 'one phase2 email, for Phase 2');
  assert.ok(pm[0].vars.target && pm[0].vars.max_loss, 'with its target and limits');
  assert.equal((await bells(u.id, `Your account ${p2} is ready`)).length, 0, 'not the purchase ready bell as well');
  await OPN.bells(); await OPN.bells();
  assert.equal((await bells(u.id, `Your Phase 2 account ${p2} is ready`)).length, 1); assert.equal(MAILS.filter((m) => m.key === 'phase2').length, 1);
  assert.equal((await db.all("SELECT 1 FROM audit WHERE action='pte.phase2.deferred' AND target=$1", [p2])).length, 1);
  // openPhase2 again (outbox retry, sweep): the same Phase 2, nothing sent again
  const again = await core.openPhase2(null, p1, { why: 'test' }); assert.deepEqual(again, { id: p2, created: false });
  assert.equal((await bells(u.id, 'You passed Phase 1%')).length, 1);

  // the Back Office card, SkyX and the dashboard on the now open engine Phase 2: fresh, then a missed day roll
  const PW = require('../../server/perpsw'); const trader = require('../../server/trader');
  const real = TA.create({ eng: () => ({ controls: async () => {}, config: async () => ({ takerBps: 4.5, makerBps: 1.5, minNotional: 10 }), marketStatus: () => ({}), statusNow: () => 'open' }), market: () => ({ ready: async () => {}, instrument: () => null, quote: () => null }), restrict: () => ({ statusOf: () => 'open' }) });
  let ev = await PW.engineView(p2); assert.equal(ev.dayStale, false); assert.notEqual(ev.lines.daily, null);
  let row = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [t2.id]); let st = await real.state(row); assert.equal(st.acct.dayStale, false); assert.notEqual(st.acct.rules.dailyLoss.left, null);
  // v1: the engine's day base is on the read, so a missed day roll of ours is not stale
  await db.q('UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1', [t2.id, R.utcMidnight(new Date(), -1)]);
  require('../../server/pte/live').reset(); ev = await PW.engineView(p2); assert.equal(ev.dayStale, false); assert.equal(ev.dayStartSrc, 'engine'); assert.equal(ev.floorSrc, 'engine');
  // an older engine account whose risk is null: our mirror, and a missed day roll is Updating
  await fetch(FAKE.url + '/_fake/risk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'null' }) }); require('../../server/pte/live').reset();
  ev = await PW.engineView(p2); assert.equal(ev.dayStale, true, 'Back Office flags it'); assert.equal(ev.lines.daily, null); assert.ok(ev.dayStartEquity > 0, 'the old value is still shown, with the flag'); assert.ok(ev.dayStartAt);
  row = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [t2.id]); st = await real.state(row);
  assert.equal(st.acct.dayStale, true, 'SkyX: Updating'); assert.equal(st.acct.rules.dailyLoss.left, null); assert.equal(st.acct.rules.dailyLoss.stale, true);
  const xb = (await trader.boot(u, null, 'app.fundedsky.localhost')).ACC.find((y) => y.id === p2); assert.equal(xb.perps.dayStale, true, 'the dashboard agrees');
  assert.equal(st.acct.left.max, xb.perps.left.max, 'same max loss room');
  await fetch(FAKE.url + '/_fake/risk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'v1' }) }); require('../../server/pte/live').reset();
});

T2('fs Phase 2 (our engine): unchanged, "is open on SkyX" and the phase2 email straight away, nothing deferred', async () => {
  MAILS.length = 0;
  const { u, id: p1 } = await buy2('off');
  assert.notEqual((await db.one('SELECT engine FROM accounts WHERE id=$1', [p1])).engine, 'pte');
  await pass1(p1);
  const r = await core.openPhase2(null, p1, { why: 'test' }); assert.ok(r.created);
  await new Promise((res) => setImmediate(res));
  const passed = await bells(u.id, 'You passed Phase 1%'); assert.equal(passed.length, 1); assert.match(passed[0].body, /is open on SkyX/);
  assert.deepEqual(MAILS.filter((m) => m.key === 'phase2').map((m) => m.account), [r.id]);
  assert.equal(await db.one("SELECT 1 FROM audit WHERE action='pte.phase2.deferred' AND target=$1", [r.id]), null);
  await OPN.bells(); assert.equal((await bells(u.id, `Your Phase 2 account ${r.id} is ready`)).length, 0);
});
