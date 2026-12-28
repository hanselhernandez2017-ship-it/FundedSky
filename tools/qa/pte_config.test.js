#!/usr/bin/env node
// Paper Trading Engine: server/pte/config.js (snapshot -> AccountConfig) and server/pte/instruments.js (id map, leverage class).
//   - every plan, size and route (Starter/Classic/Pro; 1-Step; 2-Step Phase 1 and Phase 2; funded from either) against the numbers in
//     docs/company/DECISIONS.md (Plans table), through the real catalog and rules.snapshotForTrade
//   - decimal strings only, keys AccountConfig allows only, UTC schedule, FAIL_ACCOUNT, fees, profitShareRate "1", KEEP_FLOOR
//   - what the engine cannot express comes back in `unsupported`, never in the config
//   - BTC-PERP <-> BTCUSDT-PERP, k-coins, stocks never guessed, FUTURE never a perp, leverage class and cap per engine instrument
//
//   node --test tools/qa/pte_config.test.js          (pure: no database, no server, nothing leaves the machine)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const R = require('../../server/rules');
const C = require('../../server/catalog');
const { configFor, ratio, fromBps, CONFIG_KEYS, FUNDED_DRAWDOWN } = require('../../server/pte/config');
const I = require('../../server/pte/instruments');

// docs/company/DECISIONS.md, "Plans (live, verified 2026-12-23)": percent of the starting balance
const DECISIONS = {
  sprint: { one: { target: 9, dll: 3, max: 4 }, two: { dll: 3, max: 5 } },
  classic: { one: { target: 10, dll: 3, max: 6 }, two: { dll: 4, max: 8 } },
  wide: { one: { target: 10, dll: 4, max: 8 }, two: { dll: 5, max: 10 } }
};
const P1 = 8, P2 = 5;
const SIZES = [5000, 10000, 25000, 50000, 100000, 200000];
const cat = { plans: C.perpsPlans().concat(C.twoStepPlans()), planRules: Object.assign({}, C.perpsPlanRules(), C.twoStepPlanRules()) };
const snap = (plan, size, kind, stage) => R.snapshotForTrade(cat, { id: 'a1', plan, size, start_bal: size, kind, stage: stage || 1, addons: [], payout_count: 0 });
const DEC_RE = /^-?[0-9]+(\.[0-9]+)?$/;
const pct = (p) => ratio(p, 100).s;

function checkShape(out) {
  const c = out.config;
  for (const k of Object.keys(c)) assert.ok(CONFIG_KEYS.includes(k), 'unknown AccountConfig key ' + k);
  for (const k of ['maxLeverage', 'makerFeeRate', 'takerFeeRate', 'phase']) assert.ok(k in c, 'missing required ' + k);
  for (const k of ['makerFeeRate', 'takerFeeRate', 'dailyLossRate', 'maxDrawdownRate', 'profitTargetRate', 'profitShareRate', 'trailingLockProfit', 'maxDepthShare', 'maxPositionNotional'])
    if (k in c) { assert.equal(typeof c[k], 'string', k + ' must be a Decimal string'); assert.match(c[k], DEC_RE, k); }
  assert.match(out.initialBalance, DEC_RE);
  assert.ok(Number.isInteger(c.maxLeverage) && c.maxLeverage >= 1 && c.maxLeverage <= 125);
  assert.equal(c.makerFeeRate, '0.00015'); assert.equal(c.takerFeeRate, '0.00045');
  assert.deepEqual(c.schedule, { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false });
  for (const k of ['minTradingDays', 'consistencyRate', 'newsBlackoutSeconds', 'inactivityDays', 'shortHold', 'maxContracts', 'feePerContract']) assert.ok(!(k in c), k + ' must be omitted');
  assert.equal(c.maxLeverage, 10, 'account-wide maxLeverage = highest class cap (BTC/ETH 10x)');
  assert.ok(out.unsupported.some((u) => u.rule === 'leverageByClass'));
  assert.ok(out.unsupported.some((u) => u.rule === 'openInterestCap'));
  assert.ok(out.unsupported.some((u) => u.rule === 'dailyLossBase'));
  const walk = (o, at) => { for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object') walk(v, k); else if (typeof v === 'number') assert.ok(['maxLeverage', 'dayStartMinute'].includes(k), `JSON number at ${at}.${k}`); } };
  walk(c, 'config');
}

test('1-Step evaluation, every plan and size, matches DECISIONS.md', () => {
  for (const plan of Object.keys(DECISIONS)) for (const size of SIZES) {
    const D = DECISIONS[plan].one; const out = configFor(snap(plan, size, 'evaluation')); const c = out.config;
    checkShape(out);
    assert.equal(out.initialBalance, String(size));
    assert.equal(c.phase, 'challenge');
    assert.equal(c.profitTargetRate, pct(D.target), `${plan} ${size} target`);
    assert.equal(c.dailyLossRate, pct(D.dll), `${plan} ${size} daily`);
    assert.equal(c.maxDrawdownRate, pct(D.max), `${plan} ${size} max`);
    assert.equal(c.drawdownType, 'STATIC'); assert.equal(c.dailyLossAction, 'FAIL_ACCOUNT');
    assert.equal(c.payoutsEnabled, false); assert.ok(!('profitShareRate' in c) && !('payoutRules' in c) && !('trailingLockProfit' in c));
    assert.ok(!out.unsupported.some((u) => /Rate$/.test(u.rule)), 'every rate exact');
  }
});

test('2-Step Phase 1 and Phase 2, every plan and size, match DECISIONS.md', () => {
  for (const plan of Object.keys(DECISIONS)) for (const size of SIZES) {
    const D = DECISIONS[plan].two;
    for (const [stage, tgt, label] of [[1, P1, 'challenge-1'], [2, P2, 'challenge-2']]) {
      const out = configFor(snap(plan + '2', size, 'evaluation', stage)); const c = out.config;
      checkShape(out);
      assert.equal(c.phase, label);
      assert.equal(c.profitTargetRate, pct(tgt), `${plan}2 ${size} P${stage} target`);
      assert.equal(c.dailyLossRate, pct(D.dll), `${plan}2 ${size} P${stage} daily`);
      assert.equal(c.maxDrawdownRate, pct(D.max), `${plan}2 ${size} P${stage} max`);
      assert.equal(c.drawdownType, 'STATIC'); assert.equal(c.payoutsEnabled, false);
    }
  }
});

test('funded (from 1-Step and from 2-Step) uses the 1-Step funded limits, trailing, payouts on, split in our ledger', () => {
  for (const plan of Object.keys(DECISIONS)) for (const size of SIZES) for (const id of [plan, plan + '2']) {
    const D = DECISIONS[plan].one; const out = configFor(snap(id, size, 'funded')); const c = out.config;
    checkShape(out);
    assert.equal(c.phase, 'funded');
    assert.ok(!('profitTargetRate' in c));
    assert.equal(c.dailyLossRate, pct(D.dll), `${id} ${size} funded daily`);
    assert.equal(c.maxDrawdownRate, pct(D.max), `${id} ${size} funded max`);
    assert.equal(c.drawdownType, FUNDED_DRAWDOWN);
    assert.equal(Number(c.trailingLockProfit), size * D.max / 100);
    assert.equal(c.payoutsEnabled, true); assert.equal(c.profitShareRate, '1');
    assert.deepEqual(c.payoutRules, { floorAfterPayout: 'KEEP_FLOOR' });
    for (const r of ['fundedTrailingMaxLoss', 'payoutVsDailyLoss']) assert.ok(out.unsupported.some((u) => u.rule === r), r);
    assert.ok(!out.unsupported.some((u) => u.rule === 'trailingState'), 'a fresh funded account has not trailed');
    const elig = out.ours.find((x) => x.rule === 'payoutEligibility').ours;
    assert.match(elig, /caps 5% x3 then 8%, 3 profitable days >= 0.5%, best day <= 40%, \$50 minimum/);
    assert.match(out.ours.find((x) => x.rule === 'split').ours, /^80%/);
  }
});

test('refusals and edge cases', () => {
  assert.throws(() => configFor(null), /not a perps/);
  assert.throws(() => configFor({ mode: 'futures' }), /not a perps/);
  const comp = R.snapshotForTrade(cat, { id: 'c', plan: 'classic', size: 50000, start_bal: 50000, kind: 'evaluation', comp: true });
  assert.throws(() => configFor(comp), /competition/);
  const s = snap('classic', 50000, 'evaluation');
  assert.throws(() => configFor(Object.assign({}, s, { start: 0 })), /starting balance/);
  assert.throws(() => configFor(Object.assign({}, s, { maxLoss: 60000 })), /outside/);
  assert.throws(() => configFor(Object.assign({}, s, { target: null })), /profit target/);
  // no daily loss limit: omitted, with no FAIL_ACCOUNT and no daily-base question
  const nod = configFor(Object.assign({}, s, { dll: null })).config;
  assert.ok(!('dailyLossRate' in nod) && !('dailyLossAction' in nod));
  // a start that is not the size (e.g. a 50,000 account at 50,500): rates follow the start; inexact ones are flagged
  const odd = configFor(Object.assign({}, s, { start: 50500 }));
  assert.equal(odd.initialBalance, '50500');
  assert.ok(odd.unsupported.some((u) => u.rule === 'dailyLossRate'), 'inexact rate flagged');
  // a funded snapshot whose trail already moved cannot be carried
  const f = snap('classic', 50000, 'funded'); const moved = configFor(Object.assign({}, f, { trail: { high: 52000, lock: 50000 }, lines: { max: 49000 } }));
  assert.ok(moved.unsupported.some((u) => u.rule === 'trailingState'));
  // fees follow trade.cfg; a Risk override is flagged
  const fee = configFor(s, { takerBps: 5, makerBps: 0 }).config; assert.equal(fee.takerFeeRate, '0.0005'); assert.equal(fee.makerFeeRate, '0');
  assert.ok(configFor(Object.assign({}, s, { ovr: { evaluation: { maxLoss: 4000 } } })).unsupported.some((u) => u.rule === 'riskOverride'));
  // a rule set that raises a class above 10x raises the account-wide cap, never above 125
  assert.equal(configFor(Object.assign({}, s, { lev: { btc_eth: 200 } })).config.maxLeverage, 125);
  assert.equal(fromBps(4.5), '0.00045');
});

test('instrument ids: ours <-> engine', () => {
  assert.equal(I.toPte('BTC-PERP'), 'BTCUSDT-PERP');
  assert.equal(I.toPte('eth-perp'), 'ETHUSDT-PERP');
  assert.equal(I.toPte('KPEPE-PERP'), '1000PEPEUSDT-PERP');
  assert.equal(I.toPte('KAS-PERP'), 'KASUSDT-PERP', 'a coin that merely starts with K is not a 1000x contract');
  assert.equal(I.toPte('XYZ-NVDA-PERP'), null, 'stocks are never guessed');
  assert.equal(I.toPte('XYZ-NVDA-PERP', null, { 'XYZ-NVDA-PERP': 'NVDAUSD-PERP' }), 'NVDAUSD-PERP');
  assert.equal(I.toPte('nonsense'), null);
  assert.equal(I.fromPte('BTCUSDT-PERP'), 'BTC-PERP');
  assert.equal(I.fromPte('1000PEPEUSDT-PERP'), 'KPEPE-PERP');
  assert.equal(I.fromPte({ instrumentId: 'X1', base: 'SOL', quote: 'USDT', kind: 'PERPETUAL_LINEAR' }), 'SOL-PERP');
  assert.equal(I.fromPte({ instrumentId: 'ESZ6', base: 'ES', quote: 'USD', kind: 'FUTURE' }), null, 'dated futures are not perps');
  assert.equal(I.fromPte('BTCUSDT'), null);
  assert.equal(I.fromPte('NVDAUSD-PERP', { 'NVDAUSD-PERP': 'XYZ-NVDA-PERP' }), 'XYZ-NVDA-PERP');
  const list = [
    { instrumentId: 'BTCUSDT-PERP', base: 'BTC', quote: 'USDT', kind: 'PERPETUAL_LINEAR', maxLeverage: 125 },
    { instrumentId: 'BTCUSDC-PERP', base: 'BTC', quote: 'USDC', kind: 'PERPETUAL_LINEAR', maxLeverage: 50 },
    { instrumentId: 'SOLUSDT-PERP', base: 'SOL', quote: 'USDT', kind: 'PERPETUAL_LINEAR', maxLeverage: 3 },
    { instrumentId: 'ESZ6', base: 'ES', quote: 'USD', kind: 'FUTURE', maxLeverage: 20 }
  ];
  const m = I.map(list);
  assert.deepEqual(m.toPte, { 'BTC-PERP': 'BTCUSDT-PERP', 'SOL-PERP': 'SOLUSDT-PERP' });
  assert.deepEqual(m.fromPte, { 'BTCUSDT-PERP': 'BTC-PERP', 'SOLUSDT-PERP': 'SOL-PERP' });
  assert.deepEqual(m.unmapped.sort(), ['BTCUSDC-PERP', 'ESZ6']);
  assert.equal(I.map(list.slice().reverse()).toPte['BTC-PERP'], 'BTCUSDT-PERP', 'USDT wins whatever the order');
  assert.equal(I.toPte('ETH-PERP', list), null, 'with a list, only listed instruments');
  assert.equal(I.toPte('SOL-PERP', list), 'SOLUSDT-PERP');
});

test('engine shapes: other perp kinds, separators, statuses, and the reason each instrument is skipped', () => {
  for (const kind of ['PERPETUAL', 'perp', 'PERPETUAL_LINEAR', 'linear_perpetual', 'Linear-Perpetual']) assert.equal(I.fromPte({ instrumentId: 'X', base: 'ETH', quote: 'USDT', kind }), 'ETH-PERP', kind);
  assert.equal(I.fromPte({ instrumentId: 'X', base: 'ETH', quote: 'USDT', kind: 'PERPETUAL_INVERSE' }), null);
  assert.equal(I.fromPte('BTC-USDT-PERP'), 'BTC-PERP');
  assert.equal(I.fromPte('BTC_USDT_PERP'), 'BTC-PERP');
  assert.equal(I.fromPte('1000PEPE-USDT-PERP'), 'KPEPE-PERP');
  assert.equal(I.fromPte('BTC-EUR-PERP'), null, 'unknown quote');
  assert.equal(I.fromPte({ instrumentId: 'BTCUSDT', base: 'BTC', quote: 'USDT' }), 'BTC-PERP', 'a bare id is fine when base and quote are given');
  assert.equal(I.fromPte({ instrumentId: 'BTCUSDT' }), null);
  assert.equal(I.statusOf('trading'), 'TRADING'); assert.equal(I.statusOf('OPEN'), 'TRADING'); assert.equal(I.statusOf('active'), 'TRADING'); assert.equal(I.statusOf(undefined), 'TRADING'); assert.equal(I.statusOf('halted'), 'HALTED');
  const m = I.map([
    { instrumentId: 'BTCUSDC-PERP', base: 'BTC', quote: 'USDC', kind: 'PERPETUAL' },
    { instrumentId: 'BTC-USDT-PERP', base: 'BTC', quote: 'USDT', kind: 'PERP' },
    { instrumentId: 'ESZ6', base: 'ES', quote: 'USD', kind: 'FUTURE' },
    { instrumentId: 'WEIRD', base: '', quote: '' },
    { instrumentId: 'A.B-PERP', base: 'A.B', quote: 'USDT' },
    { base: 'X', quote: 'USDT' }
  ]);
  assert.deepEqual(m.toPte, { 'BTC-PERP': 'BTC-USDT-PERP' });
  const why = Object.fromEntries(m.skipped.map((x) => [x.pteId, x.reason]));
  assert.match(why['BTCUSDC-PERP'], /^duplicate of BTC-PERP: BTC-USDT-PERP kept/);
  assert.match(why.ESZ6, /^kind FUTURE is not a linear perpetual/);
  assert.match(why.WEIRD, /^cannot read base\/quote/);
  assert.match(why['A.B-PERP'], /^base A\.B is not a valid symbol of ours/);
  assert.equal(why[''], 'no instrumentId');
  assert.deepEqual(m.unmapped.sort(), ['A.B-PERP', 'BTCUSDC-PERP', 'ESZ6', 'WEIRD']);
});

test('leverage class and cap per engine instrument', () => {
  const S = snap('classic', 50000, 'evaluation');
  assert.equal(I.levClass('BTCUSDT-PERP', S), 'btc_eth');
  assert.equal(I.levClass('ETHUSDT-PERP', S), 'btc_eth');
  assert.equal(I.levClass('SOLUSDT-PERP', S), 'top10');
  assert.equal(I.levClass('1000PEPEUSDT-PERP', S), 'crypto');
  assert.equal(I.levClass({ instrumentId: 'ESZ6', base: 'ES', quote: 'USD', kind: 'FUTURE' }, S), 'fx', 'unmapped = off');
  assert.equal(I.levClass('NVDAUSD-PERP', S, { 'NVDAUSD-PERP': 'XYZ-NVDA-PERP' }), 'equity');
  assert.equal(I.levClass('GOLDUSD-PERP', S, { 'GOLDUSD-PERP': 'XYZ-GOLD-PERP' }), 'metals_energy');
  assert.equal(I.levCap(S, { instrumentId: 'BTCUSDT-PERP', base: 'BTC', quote: 'USDT', kind: 'PERPETUAL_LINEAR', maxLeverage: 125 }), 10);
  assert.equal(I.levCap(S, { instrumentId: 'SOLUSDT-PERP', base: 'SOL', quote: 'USDT', kind: 'PERPETUAL_LINEAR', maxLeverage: 3 }), 3, 'never above the instrument');
  assert.equal(I.levCap(S, 'SOLUSDT-PERP'), 5);
  assert.equal(I.levCap(S, 'WIFUSDT-PERP'), 3);
  assert.equal(I.levCap(S, 'NVDAUSD-PERP', { 'NVDAUSD-PERP': 'XYZ-NVDA-PERP' }), 4);
  assert.equal(I.levCap(S, 'ESZ6'), 0);
  assert.equal(I.levCap(S, 'EURUSD-PERP', { 'EURUSD-PERP': 'XYZ-EURUSD-PERP' }), 0, 'forex off');
});
