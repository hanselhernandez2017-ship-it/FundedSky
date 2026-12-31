#!/usr/bin/env node
// Paper Trading Engine: server/pte/config.js (snapshot -> Platform API v1 AccountConfig), server/pte/profile.js (EVALUATION_V1) and
// server/pte/instruments.js (id map, leverage class).
//   - every plan, size and route in the catalog (Starter/Classic/Pro; 1-Step; 2-Step Phase 1 and Phase 2; funded from either) against
//     docs/company/DECISIONS.md (Plans table), through the real catalog and rules.snapshotForTrade: an exact config snapshot each
//   - every request body against Roman's v1 schemas (tools/qa/fixtures/pte-v1-schemas.json, from openapi.en.json)
//   - fees per class (crypto 0.045% / 0.015%, stocks, indices, commodities 0.020% / 0.005%) = EVALUATION_V1 = the CSV; Back Office
//     fees that differ become feePolicy overrides for that group only
//   - leverage per class = EVALUATION_V1 program groups for every engine market; a changed class cap is reported, never hidden
//   - the thin screen ($10M, 3x) as a draft the worker resolves; validate() refusals; the funded builder (built, blocked, off)
//   - what the engine cannot express comes back in `unsupported`, never in the config
//   - BTC-PERP <-> BTCUSDT-PERP, k-coins, stocks never guessed, FUTURE never a perp, leverage class and cap per engine instrument
//
//   node --test tools/qa/pte_config.test.js          (pure: no database, no server, nothing leaves the machine)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = require('../../server/rules');
const C = require('../../server/catalog');
const { configFor, validate, ratio, fromBps, levDiffs, CONFIG_KEYS, FUNDED_DRAWDOWN } = require('../../server/pte/config');
const PR = require('../../server/pte/profile');
const CLS = require('../../server/pte/classes');
const I = require('../../server/pte/instruments');
const ENG = require('../../server/trade/engine');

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
const pct = (p) => ratio(p, 100).s;

// ---- Roman's v1 schemas (a JSON Schema subset: $ref, type, enum, const, required, additionalProperties false, ranges, pattern, items, anyOf) ----
const SCHEMAS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pte-v1-schemas.json'), 'utf8')).schemas;
function check(sch, v, at, out) {
  if (sch.$ref) return check(SCHEMAS[sch.$ref.split('/').pop()], v, at, out);
  if (sch.anyOf) { if (!sch.anyOf.some((s) => { const o = []; check(s, v, at, o); return !o.length; })) out.push(at + ': matches no allowed form'); return; }
  const t = sch.type;
  const typeOk = !t || (t === 'object' ? v && typeof v === 'object' && !Array.isArray(v) : t === 'array' ? Array.isArray(v) : t === 'integer' ? Number.isInteger(v) : t === 'null' ? v === null : typeof v === t);
  if (!typeOk) { out.push(`${at}: expected ${t}, got ${JSON.stringify(v)}`); return; }
  if (sch.enum && !sch.enum.includes(v)) out.push(`${at}: ${JSON.stringify(v)} not in ${sch.enum.join('/')}`);
  if (sch.const !== undefined && v !== sch.const) out.push(at + ': not ' + sch.const);
  if (typeof v === 'string') { if (sch.pattern && !new RegExp(sch.pattern).test(v)) out.push(`${at}: ${v} does not match ${sch.pattern}`); if (sch.maxLength != null && v.length > sch.maxLength) out.push(at + ': too long'); if (sch.minLength != null && v.length < sch.minLength) out.push(at + ': too short'); }
  if (typeof v === 'number') { if (sch.minimum != null && v < sch.minimum) out.push(at + ': below ' + sch.minimum); if (sch.maximum != null && v > sch.maximum) out.push(at + ': above ' + sch.maximum); }
  if (Array.isArray(v)) { if (sch.minItems != null && v.length < sch.minItems) out.push(at + ': too few'); if (sch.uniqueItems && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) out.push(at + ': repeated items'); if (sch.items) v.forEach((x, i) => check(sch.items, x, `${at}[${i}]`, out)); }
  if (t === 'object') {
    for (const k of sch.required || []) if (v[k] === undefined) out.push(`${at}.${k}: required`);
    for (const [k, x] of Object.entries(v)) { const ps = (sch.properties || {})[k]; if (ps) check(ps, x, `${at}.${k}`, out); else if (sch.additionalProperties === false) out.push(`${at}.${k}: not allowed`); }
  }
}
const schemaProblems = (name, v) => { const out = []; check(SCHEMAS[name], v, name, out); return out; };
const bodyOf = (out) => ({ accountId: 'fs-FS-50K-1', traderId: 'u1', initialBalance: out.initialBalance, config: out.config, purchaseId: 'o25254.FS-50K-1' });
// the worker sends the profile with the engine's screen in it; a resolved stand-in for the schema check
const resolved = (c) => Object.assign({}, c, { tradingProfile: Object.assign({}, c.tradingProfile, { thinSnapshotUs: 1798675200000000, volumeThinInstrumentIds: ['CASHCATUSDT-PERP'] }) });

// The config every new engine account gets, for one plan, size and route (the snapshot the tests compare with exactly)
function expected(size, { phase, target, dll, max, funded }) {
  const c = {
    phase, maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045',
    tradingProfile: { version: 'EVALUATION_V1', thinInstrumentIds: [], thinMaxLeverage: 3, thinVolumeThresholdUsd: '10000000' },
    schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false },
    marginMode: 'CROSS', breachExecution: 'MARK', stalePriceGuard: true, fundingMode: 'HOURLY', advancedTrading: true,
    orderPolicy: { maxOpenOrders: 50, marketSlippageRate: '0.05' },
    programPolicy: funded ? { drawdownAction: 'FAIL_ACCOUNT' } : { drawdownAction: 'FAIL_ACCOUNT', profitTargetBasis: 'BALANCE' },
    payoutsEnabled: false,
    dailyLossRate: pct(dll), dailyLossAction: 'FAIL_ACCOUNT',
    maxDrawdownRate: pct(max), drawdownType: funded ? 'CLOSED_BALANCE_TRAILING' : 'STATIC'
  };
  if (!funded) c.profitTargetRate = pct(target);
  c.maxPositionNotional = '5000000'; c.maxDepthShare = '1';
  return c;
}
function checkShape(out) {
  const c = out.config;
  for (const k of Object.keys(c)) assert.ok(CONFIG_KEYS.includes(k), 'unknown AccountConfig key ' + k);
  assert.deepEqual(validate(c), [], 'our own v1 check passes');
  assert.deepEqual(schemaProblems('CreateAccountRequest', Object.assign(bodyOf(out), { config: resolved(c) })), [], "Roman's schema accepts the request");
  assert.ok(validate(c, { final: true }).some((x) => /resolve the profile first/.test(x)), 'a draft profile is never sent as it is');
  // the rules we do not have stay off: no minimum days, no time limit, no consistency, news, inactivity or hold-time rule
  for (const k of ['minTradingDays', 'consistencyRate', 'newsBlackoutSeconds', 'inactivityDays', 'shortHold', 'maxContracts', 'feePerContract', 'trailingLockProfit', 'fundedPayout', 'profitShareRate', 'payoutRules', 'entryPolicy', 'behaviorPolicy', 'competitionWindow']) assert.ok(!(k in c), k + ' must be omitted');
  assert.ok(!('maxPhaseDays' in c.programPolicy), 'no time limit');
  assert.ok(!out.unsupported.some((u) => u.rule === 'leverageByClass'), 'EVALUATION_V1 groups are exactly our class caps');
  assert.ok(out.unsupported.some((u) => u.rule === 'openInterestCap'));
  assert.ok(!out.unsupported.some((u) => /Rate$/.test(u.rule)), 'every rate exact');
  assert.deepEqual(out.resolve, { thinVolumeThresholdUsd: '10000000', thinMaxLeverage: 3, thinInstrumentIds: [] });
}

test('the catalog has exactly the plans the Plans table lists, and none has a minimum-days, consistency or time rule', () => {
  assert.deepEqual(cat.plans.map((p) => p.id).sort(), ['classic', 'classic2', 'sprint', 'sprint2', 'wide', 'wide2']);
  for (const [id, sizes] of Object.entries(cat.planRules)) for (const [size, r] of Object.entries(sizes)) for (const k of ['eval', 'funded']) {
    const x = r[k]; assert.ok(!(x.minDays > 0), `${id} ${size} ${k} minDays`); assert.equal(x.consistency, null); assert.equal(x.news, null); assert.equal(x.inactivity, null); assert.equal(x.scalp, null);
    assert.ok(!x.timeLimit && !x.maxDays, `${id} ${size} ${k} has no time limit`);
  }
});

test('feesByClass: the pair an engine account pays per fee group (profile preset, feePolicy override, or the flat pair without a profile)', () => {
  const { feesByClass } = require('../../server/pte/config'); const flat = { makerFeeRate: '0.00015', takerFeeRate: '0.00045' };
  assert.deepEqual(feesByClass(flat), { CRYPTO: { maker: '0.00015', taker: '0.00045' }, NON_CRYPTO: { maker: '0.00015', taker: '0.00045' } });
  const p = Object.assign({ tradingProfile: { version: 'EVALUATION_V1' } }, flat);
  assert.deepEqual([feesByClass(p).CRYPTO.taker, feesByClass(p).NON_CRYPTO.taker, feesByClass(p).NON_CRYPTO.maker], ['0.00045', '0.0002', '0.00005']);
  const o = feesByClass(Object.assign({ feePolicy: { markets: [{ key: 'AAPLUSDT-PERP', makerFeeRate: '0.0001', takerFeeRate: '0.0003' }] } }, p));
  assert.deepEqual([o.CRYPTO.taker, o.NON_CRYPTO.taker], ['0.00045', '0.0003']);
});

test('1-Step evaluation, every plan and size: exact config snapshot from DECISIONS.md', () => {
  for (const plan of Object.keys(DECISIONS)) for (const size of SIZES) {
    const D = DECISIONS[plan].one; const out = configFor(snap(plan, size, 'evaluation'));
    checkShape(out);
    assert.equal(out.initialBalance, String(size));
    assert.deepEqual(out.config, expected(size, { phase: 'challenge', target: D.target, dll: D.dll, max: D.max }), `${plan} ${size}`);
  }
});

test('2-Step Phase 1 (8%) and Phase 2 (5%), every plan and size: exact config snapshot from DECISIONS.md', () => {
  for (const plan of Object.keys(DECISIONS)) for (const size of SIZES) {
    const D = DECISIONS[plan].two;
    for (const [stage, tgt, label] of [[1, P1, 'challenge-1'], [2, P2, 'challenge-2']]) {
      const out = configFor(snap(plan + '2', size, 'evaluation', stage));
      checkShape(out);
      assert.deepEqual(out.config, expected(size, { phase: label, target: tgt, dll: D.dll, max: D.max }), `${plan}2 ${size} P${stage}`);
    }
  }
});

test('funded builder (from 1-Step and from 2-Step): 1-Step funded limits, closed-balance trailing, payouts ours; blocked while the switch is off', () => {
  for (const plan of Object.keys(DECISIONS)) for (const size of SIZES) for (const id of [plan, plan + '2']) {
    const D = DECISIONS[plan].one; const out = configFor(snap(id, size, 'funded')); const c = out.config;
    checkShape(out);
    assert.deepEqual(c, expected(size, { phase: 'funded', dll: D.dll, max: D.max, funded: true }), `${id} ${size} funded`);
    assert.equal(c.drawdownType, FUNDED_DRAWDOWN); assert.ok(!('trailingLockProfit' in c), 'locks at the starting balance on its own');
    assert.equal(c.payoutsEnabled, false, 'the engine pays nothing: payouts are ours (balance adjustments)');
    const blocks = out.unsupported.filter((u) => u.block).map((u) => u.rule).sort();
    assert.deepEqual(blocks, ['fundedOnEngine', 'payoutFloor'], `${id} ${size}`);
    assert.ok(out.unsupported.some((u) => u.rule === 'payoutVsDailyLoss'));
    assert.ok(!out.unsupported.some((u) => u.rule === 'trailingState'), 'a fresh funded account has not trailed');
    const elig = out.ours.find((x) => x.rule === 'payoutEligibility').ours;
    assert.match(elig, /caps 5% x3 then 8%, 3 profitable days >= 0.5%, best day <= 40%, \$50 minimum/);
    assert.match(out.ours.find((x) => x.rule === 'split').ours, /^80%/);
    assert.ok(out.ours.some((x) => x.rule === 'payoutDebit'));
  }
  // the switch on lifts only its own block: the payout-floor question still keeps funded off the engine
  const on = configFor(snap('classic', 100000, 'funded'), { fundedOnEngine: true });
  assert.deepEqual(on.unsupported.filter((u) => u.block).map((u) => u.rule), ['payoutFloor']);
});

test('fees per class: EVALUATION_V1 = our decision = the CSV; account fields are the crypto pair; Back Office changes become feePolicy overrides', () => {
  // the owner's rates (Dec 28 2026) are our engine's defaults
  assert.equal(fromBps(ENG.DEF.takerBps), '0.00045'); assert.equal(fromBps(ENG.DEF.makerBps), '0.00015');
  assert.equal(fromBps(ENG.DEF.tradfiTakerBps), '0.0002'); assert.equal(fromBps(ENG.DEF.tradfiMakerBps), '0.00005');
  assert.deepEqual({ ...PR.FEES.CRYPTO }, { taker: '0.00045', maker: '0.00015' }); assert.deepEqual({ ...PR.FEES.NON_CRYPTO }, { taker: '0.0002', maker: '0.00005' });
  // every engine market: the CSV's fee pair is the profile's for its group, and the group is our class (crypto vs stocks/indices/commodities)
  const rows = fs.readFileSync(path.join(__dirname, 'fixtures', 'pte-evaluation-v1.csv'), 'utf8').trim().split(/\r?\n/); const head = rows.shift().split(',');
  const csv = rows.map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
  assert.equal(csv.length, 131); assert.equal(Object.keys(PR.ROWS).length, 131);
  for (const r of csv) {
    const p = PR.ofId(r.instrumentId); assert.ok(p, r.instrumentId + ' in profile.js');
    assert.equal(p.fee, r.feeGroup, r.instrumentId); assert.equal(p.group, r.leverageGroup, r.instrumentId); assert.equal(p.instrumentMax, Number(r.instrumentMax), r.instrumentId);
    assert.equal(Number(r.takerFeeRate), Number(PR.FEES[r.feeGroup].taker)); assert.equal(Number(r.makerFeeRate), Number(PR.FEES[r.feeGroup].maker));
    const cls = CLS.ofBase(r.instrumentId.replace(/USDT-PERP$/, '')); assert.ok(cls, r.instrumentId + ' in our market table');
    assert.equal(r.feeGroup === 'CRYPTO', cls.cat === 'crypto', `${r.instrumentId}: fee class ${r.feeGroup} vs our ${cls.cat}`);
  }
  const S = snap('classic', 50000, 'evaluation');
  // default settings: the profile alone sets the fees (no override list)
  const d = configFor(S); assert.ok(!('feePolicy' in d.config)); assert.equal(d.config.takerFeeRate, '0.00045'); assert.equal(d.config.makerFeeRate, '0.00015');
  // stocks, indices and commodities changed in Back Office: overrides for exactly those 58 markets, crypto left to the profile
  const t = configFor(S, { tradfiTakerBps: 3, tradfiMakerBps: 1 });
  assert.equal(t.config.feePolicy.markets.length, 58);
  assert.ok(t.config.feePolicy.markets.every((m) => PR.ofId(m.key).fee === 'NON_CRYPTO' && m.takerFeeRate === '0.0003' && m.makerFeeRate === '0.0001'));
  assert.deepEqual(validate(t.config), []); assert.deepEqual(schemaProblems('AccountConfig', resolved(t.config)), []);
  assert.match(t.ours.find((x) => x.rule === 'fees').ours, /NON_CRYPTO: feePolicy.markets overrides 58 markets/);
  // crypto changed: the 73 crypto markets, and the account pair follows the crypto pair
  const k = configFor(S, { takerBps: 5, makerBps: 0 });
  assert.equal(k.config.feePolicy.markets.length, 73); assert.equal(k.config.takerFeeRate, '0.0005'); assert.equal(k.config.makerFeeRate, '0');
  assert.ok(k.config.feePolicy.markets.every((m) => m.takerFeeRate === '0.0005' && m.makerFeeRate === '0'));
});

test('leverage per class: EVALUATION_V1 program groups = our class caps on every engine market, every plan and kind', () => {
  const csv = fs.readFileSync(path.join(__dirname, 'fixtures', 'pte-evaluation-v1.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
  for (const id of Object.keys(cat.planRules)) for (const size of SIZES) for (const kind of ['evaluation', 'funded']) {
    const S = snap(id, size, kind);
    assert.deepEqual(levDiffs(S.lev, S.top10), [], `${id} ${size} ${kind}`);
    for (const [iid, , , , group, , programMax] of csv) {
      const ours = CLS.ofBase(iid.replace(/USDT-PERP$/, '')).id;
      assert.equal(S.lev[R.levClass(ours, S)], Number(programMax), `${id} ${size} ${kind} ${iid} (${group})`);
      assert.equal(PR.GROUPS[group].max, Number(programMax));
    }
  }
  // a class cap changed in Back Office is reported (the lower cap wins on each side), never hidden, and never blocks
  const S = snap('classic', 50000, 'evaluation');
  const up = configFor(Object.assign({}, S, { lev: Object.assign({}, S.lev, { crypto: 5 }) }));
  const u = up.unsupported.find((x) => x.rule === 'leverageByClass'); assert.ok(u && !u.block); assert.match(u.engine, /CRYPTO_OTHER 3x on the engine, our crypto 5x/);
  assert.equal(up.config.maxLeverage, 10, 'the profile needs 10 whatever our caps');
  const top = configFor(Object.assign({}, S, { top10: S.top10.filter((x) => x !== 'TRX').concat('AVAX') }));
  assert.match(top.unsupported.find((x) => x.rule === 'leverageByClass').engine, /CRYPTO_5X is ADA BNB DOGE HYPE LINK SOL TRX XRP; our Top 10/);
});

test('thin markets: $10M / 3x screen as a draft; our manual list and a resolved profile go through unchanged', () => {
  const S = snap('classic', 50000, 'evaluation');
  const m = configFor(S, { thinIds: ['WIFUSDT-PERP', 'AEROUSDT-PERP', 'WIFUSDT-PERP'], thinVolume: 25e6, thinMaxLev: 2 });
  assert.deepEqual(m.config.tradingProfile, { version: 'EVALUATION_V1', thinInstrumentIds: ['AEROUSDT-PERP', 'WIFUSDT-PERP'], thinMaxLeverage: 2, thinVolumeThresholdUsd: '25000000' });
  assert.deepEqual(m.resolve, { thinVolumeThresholdUsd: '25000000', thinMaxLeverage: 2, thinInstrumentIds: ['AEROUSDT-PERP', 'WIFUSDT-PERP'] });
  // no volume screen (thinVolume 0): manual list only, nothing to resolve, sendable as it is
  const man = configFor(S, { thinVolume: 0 }); assert.equal(man.resolve, null); assert.deepEqual(validate(man.config, { final: true }), []);
  assert.deepEqual(man.config.tradingProfile, { version: 'EVALUATION_V1', thinInstrumentIds: [], thinMaxLeverage: 3 });
  // a profile the engine resolved is sent exactly as it came back
  const tp = { version: 'EVALUATION_V1', thinInstrumentIds: [], thinMaxLeverage: 3, thinVolumeThresholdUsd: '10000000', thinSnapshotUs: 1798675200000000, volumeThinInstrumentIds: ['CASHCATUSDT-PERP', 'GRAMUSDT-PERP'] };
  const r = configFor(S, { tradingProfile: tp }); assert.deepEqual(r.config.tradingProfile, tp); assert.equal(r.resolve, null);
  assert.deepEqual(validate(r.config, { final: true }), []); assert.deepEqual(schemaProblems('AccountConfig', r.config), []);
  // a thin cap outside 1-10 falls back to 3
  assert.equal(configFor(S, { thinMaxLev: 0 }).config.tradingProfile.thinMaxLeverage, 3);
});

test('validate(): the v1 conditions the gateway would refuse', () => {
  const base = resolved(configFor(snap('classic', 50000, 'evaluation')).config);
  const v = (x) => validate(Object.assign({}, base, x), { final: true }).join(' | ');
  assert.equal(v({}), '');
  // the schema checker is not a rubber stamp: Roman's schema refuses what the engine would
  const body = { accountId: 'fs-A', traderId: 'u1', initialBalance: '50000', config: base };
  assert.deepEqual(schemaProblems('CreateAccountRequest', body), []);
  assert.match(schemaProblems('CreateAccountRequest', Object.assign({}, body, { config: Object.assign({}, base, { nonsense: 1 }) })).join(), /nonsense: not allowed/);
  assert.match(schemaProblems('CreateAccountRequest', Object.assign({}, body, { config: Object.assign({}, base, { fundingMode: 'DAILY' }) })).join(), /not in VENUE\/HOURLY\/OFF/);
  assert.match(schemaProblems('CreateAccountRequest', Object.assign({}, body, { purchaseId: 'o1 FS 1' })).join(), /purchaseId/);
  assert.match(schemaProblems('CreateAccountRequest', Object.assign({}, body, { config: Object.assign({}, base, { orderPolicy: { maxOpenOrders: 201 } }) })).join(), /above 200/);
  assert.match(v({ stalePriceGuard: false }), /MARK needs stalePriceGuard/);
  assert.match(v({ maxLeverage: 5 }), /EVALUATION_V1 needs maxLeverage 10/);
  assert.match(v({ orderPolicy: { maxOpenOrders: 300 } }), /maxOpenOrders must be from 1 to 200/);
  assert.match(v({ orderPolicy: { marketSlippageRate: '1.5' } }), /marketSlippageRate must be between 0 and 1/);
  assert.match(v({ fundedPayout: { version: 'FUNDEDSKY_V1' } }), /not used: payouts stay/);
  assert.match(v({ nonsense: 1 }), /unknown field config.nonsense/);
  assert.match(v({ dailyLossAmount: '1500' }), /dailyLossRate or dailyLossAmount, not both/);
  assert.match(v({ drawdownType: 'CLOSED_BALANCE_TRAILING', trailingLockProfit: '3000' }), /omit trailingLockProfit/);
  assert.match(v({ dailyLossRate: 0.03 }), /dailyLossRate must be a decimal string/);
  assert.match(v({ payoutsEnabled: true }), /needs profitShareRate/);
  assert.match(v({ tradingProfile: Object.assign({}, base.tradingProfile, { thinInstrumentIds: ['A', 'A'] }) }), /distinct instrument ids/);
  assert.match(v({ programPolicy: { maxPhaseDays: 30 }, profitTargetRate: undefined }), /maxPhaseDays needs a profit target/);
  assert.match(v({ feePolicy: { markets: [{ key: 'BTCUSDT-PERP', makerFeeRate: '0.02', takerFeeRate: '0.0004' }] } }), /rates from 0 to 0.01/);
  // a bad setting never reaches the engine: configFor throws, bridge.openFor opens the account on SkyX with an alert
  assert.throws(() => configFor(snap('classic', 50000, 'evaluation'), { maxSlipPct: 0 }), /maxSlipPct/);
  const big = configFor(snap('classic', 50000, 'evaluation'), { maxOpenOrders: 500 });
  assert.equal(big.config.orderPolicy.maxOpenOrders, 200); assert.ok(big.unsupported.some((u) => u.rule === 'maxOpenOrders'));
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
  // no daily loss limit: omitted, with no FAIL_ACCOUNT for the day
  const nod = configFor(Object.assign({}, s, { dll: null })).config;
  assert.ok(!('dailyLossRate' in nod) && !('dailyLossAction' in nod));
  // a start that is not the size (e.g. a 50,000 account at 50,500): rates follow the start; inexact ones are flagged
  const odd = configFor(Object.assign({}, s, { start: 50500 }));
  assert.equal(odd.initialBalance, '50500');
  assert.ok(odd.unsupported.some((u) => u.rule === 'dailyLossRate'), 'inexact rate flagged');
  // a funded snapshot whose trail already moved cannot be carried
  const f = snap('classic', 50000, 'funded'); const moved = configFor(Object.assign({}, f, { trail: { high: 52000, lock: 50000 }, lines: { max: 49000 } }));
  assert.ok(moved.unsupported.some((u) => u.rule === 'trailingState' && u.block));
  // a Risk override is flagged
  assert.ok(configFor(Object.assign({}, s, { ovr: { evaluation: { maxLoss: 4000 } } })).unsupported.some((u) => u.rule === 'riskOverride'));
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
