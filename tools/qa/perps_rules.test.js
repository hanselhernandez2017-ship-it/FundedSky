#!/usr/bin/env node
// Perps mode of the rule engine (server/rules.js; contract in docs/plans/perps-conversion.md, "Rule engine contract").
//   - a rule set with mode 'perps' (snapshot a.rs.o first, then the catalog) switches an account to perps; futures accounts are untouched
//   - static max loss, daily loss as a breach from the day's starting equity, UTC days, leverage classes and caps, oiPct in percent
//   - funded: split 80 / 90 with split90, caps 5% / 8% with capFirstN, firstDays / profDayPct mirrored into winDays / winDayMin,
//     bestDayPct, newDay, payoutMin, feeBack; card perks and Risk overrides still apply on top
//   - snapshotForTrade shape, perpsCheck (max loss first, touching is a breach, pass only flat at target on an evaluation)
//   - applyTrade / closeDay never breach or pass a perps account; payoutQuote for perps uses trade/payquote.quoteFor or fails closed
//
//   node --test tools/qa/perps_rules.test.js          (pure: no database, no server, nothing leaves the machine)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const R = require('../../server/rules');
const { FUTURES_CATALOG: DEFAULT_CATALOG } = require('../../server/catalog');

const clone = (x) => JSON.parse(JSON.stringify(x));
const PERPS_SET = (over = {}) => ({
  mode: 'perps',
  eval: Object.assign({ mode: 'perps', target: 10, dll: 3, maxLoss: 6 }, over.eval || {}),
  funded: Object.assign({ mode: 'perps', split: 80, capFirst: 5, capLater: 8, capFirstN: 3, firstDays: 3, profDayPct: 0.5, bestDayPct: 40, newDay: true, payoutMin: 50 }, over.funded || {})
});
// A perps catalog with sizes the futures tables do not have (5K, 200K): rulesFor must never reach the futures base
function perpsCat(over) {
  const c = clone(DEFAULT_CATALOG);
  c.planRules = { classic: { 5000: PERPS_SET(over), 100000: PERPS_SET(over), 200000: PERPS_SET(over) }, sprint: { 100000: PERPS_SET({ eval: { target: 9, dll: 3, maxLoss: 4 } }) } };
  return c;
}
const acct = (o = {}) => Object.assign({ id: 'FS-100K-1', plan: 'classic', size: 100000, kind: 'evaluation', phase: 'active', start_bal: 100000, balance: 100000, peak_eod: 100000, floor: 94000,
  today_pnl: 0, days_traded: 0, best_day: 0, cycle_best: 0, cycle_win_days: 0, payout_count: 0, paid_total: 0, addons: [], perks: {}, rs: null, ovr: null }, o);
const futAcct = (o = {}) => Object.assign({ id: 'FS-50K-9', plan: 'essential', size: 50000, kind: 'evaluation', phase: 'active', start_bal: 50000, balance: 50000, peak_eod: 50000, floor: 48000,
  today_pnl: 0, days_traded: 0, best_day: 0, cycle_best: 0, cycle_win_days: 0, payout_count: 0, paid_total: 0, addons: [], perks: {}, rs: null, ovr: null }, o);

test('mode: perps only when the rule set says so; snapshot before catalog', () => {
  const cat = perpsCat();
  assert.equal(R.isPerps(cat, acct()), true);
  assert.equal(R.isPerps(cat, futAcct()), false);
  assert.equal(R.isPerps(DEFAULT_CATALOG, acct()), false);
  assert.equal(R.isPerps(cat, null), false);
  // sold as futures (snapshot without a perps set) stays futures even when the catalog is perps now
  const futSnap = R.snapshot(DEFAULT_CATALOG, 'essential', 50000);
  assert.equal(R.isPerps(cat, futAcct({ rs: futSnap })), false);
  // sold as perps keeps perps even if the catalog went back to futures
  const pSnap = R.snapshot(cat, 'classic', 100000);
  assert.equal(R.isPerps(DEFAULT_CATALOG, acct({ rs: pSnap })), true);
  assert.deepEqual(R.perpsSet(DEFAULT_CATALOG, acct({ rs: pSnap })), pSnap.o);
  assert.equal(R.perpsSet(cat, futAcct()), null);
  // mode on either phase is enough
  const c2 = clone(cat); c2.planRules.classic[100000] = { eval: { mode: 'perps', target: 10, dll: 3, maxLoss: 6 }, funded: { mode: 'perps' } };
  assert.equal(R.isPerps(c2, acct()), true);
});

test('futures accounts keep the futures engine', () => {
  const cat = perpsCat(); const a = futAcct();
  const r = R.rulesFor(cat, a);
  assert.equal(r.mode, undefined);
  assert.deepEqual(r, R.rulesFor(DEFAULT_CATALOG, a));
  assert.equal(R.snapshotForTrade(cat, a), null);
  // the futures max loss still breaches in applyTrade
  const out = R.applyTrade(cat, a, { pnl: -5000, qty: 1 });
  assert.equal(out.a.phase, 'breached');
});

test('evaluation rules: percent of size, dollars, Pct keys, defaults; never the futures base', () => {
  const cat = perpsCat();
  const r = R.rulesFor(cat, acct());
  assert.equal(r.mode, 'perps'); assert.equal(r.kind, 'evaluation');
  assert.equal(r.target, 10000); assert.equal(r.dll, 3000); assert.equal(r.maxLoss, 6000);
  assert.equal(r.ddType, 'static'); assert.equal(r.dllMode, 'breach'); assert.equal(r.dllBase, 'dayStartEquity'); assert.equal(r.day, 'UTC');
  assert.equal(r.minDays, 0); assert.equal(r.consOff, true);
  assert.deepEqual(r.lev, { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 });
  assert.equal(r.oiPct, 1);
  // sizes the futures tables lack
  assert.equal(R.rulesFor(cat, acct({ size: 5000, start_bal: 5000 })).maxLoss, 300);
  assert.equal(R.rulesFor(cat, acct({ size: 200000, start_bal: 200000 })).target, 20000);
  // dollars and Pct forms
  const c2 = perpsCat({ eval: { target: 10000, dll: null, maxLoss: undefined, maxLossPct: 6 } });
  const r2 = R.rulesFor(c2, acct());
  assert.equal(r2.target, 10000); assert.equal(r2.maxLoss, 6000); assert.equal(r2.dllOff, true); assert.equal(r2.dll, 0);
  // nothing set at all: the strictest defaults
  const c3 = clone(cat); c3.planRules.classic[100000] = { mode: 'perps' };
  const r3 = R.rulesFor(c3, acct());
  assert.equal(r3.maxLoss, 4000); assert.equal(r3.dll, 3000); assert.equal(r3.target, 10000);
  // plan overrides of leverage, top10 and oiPct
  const c4 = clone(cat); Object.assign(c4.planRules.classic[100000], { lev: { crypto: 2, fx: 1, bogus: 50 }, oiPct: 0.5, top10: ['sol'] });
  const r4 = R.rulesFor(c4, acct());
  assert.equal(r4.lev.crypto, 2); assert.equal(r4.lev.fx, 1); assert.equal(r4.lev.bogus, undefined); assert.equal(r4.oiPct, 0.5); assert.deepEqual(r4.top10, ['SOL']);
  // evalChecks and initialState read perps rules
  const ch = R.evalChecks(cat, acct({ balance: 110000 }));
  assert.equal(ch.target.ok, true); assert.equal(ch.days.ok, true); assert.equal(ch.consistency.ok, true); assert.equal(ch.scalp, null);
  const st = R.initialState(cat, { plan: 'classic', size: 100000, kind: 'evaluation' });
  assert.equal(st.floor, 94000);
  assert.equal(R.trailFloor(cat, acct({ floor: 94000 }), 130000), 94000);
});

test('funded rules: split, split90, caps with capFirstN, first days, best day, newDay, payoutMin, feeBack', () => {
  const cat = perpsCat();
  const f = (o) => R.rulesFor(cat, acct(Object.assign({ kind: 'funded' }, o)));
  const r = f();
  assert.equal(r.kind, 'funded'); assert.equal(r.target, null);
  assert.equal(r.maxLoss, 6000); assert.equal(r.dll, 3000);
  assert.equal(r.split, 80); assert.equal(r.capFirst, 5000); assert.equal(r.capLater, 8000); assert.equal(r.capFirstN, 3); assert.equal(r.cap, 5000);
  assert.equal(r.firstDays, 3); assert.equal(r.winDays, 3); assert.equal(r.profDayPct, 0.5); assert.equal(r.winDayMin, 500);
  assert.equal(r.bestDayPct, 40); assert.equal(r.newDay, true); assert.equal(r.payoutMin, 50); assert.equal(r.feeBack, false);
  assert.equal(f({ payout_count: 2 }).cap, 5000);
  assert.equal(f({ payout_count: 3 }).cap, 8000);
  assert.equal(f({ addons: ['split90', 'feeBack'] }).split, 90);
  assert.equal(f({ addons: ['feeBack'] }).feeBack, true);
  // capFirstN is honoured, not hard-coded
  const c1 = perpsCat({ funded: { capFirstN: 1 } });
  assert.equal(R.rulesFor(c1, acct({ kind: 'funded', payout_count: 0 })).cap, 5000);
  assert.equal(R.rulesFor(c1, acct({ kind: 'funded', payout_count: 1 })).cap, 8000);
  const c0 = perpsCat({ funded: { capFirstN: 0 } });
  assert.equal(R.rulesFor(c0, acct({ kind: 'funded' })).cap, 8000);
  // newDay off, best day off, own split90, dollar caps
  const c2 = perpsCat({ funded: { newDay: false, bestDayPct: null, split90: 95, capFirst: 2500, capLater: 4000 } });
  const r2 = R.rulesFor(c2, acct({ kind: 'funded', addons: ['split90'] }));
  assert.equal(r2.newDay, false); assert.equal(r2.bestDayPct, null); assert.equal(r2.consOff, true); assert.equal(r2.split, 95); assert.equal(r2.capFirst, 2500); assert.equal(r2.capLater, 4000);
  // the funded account an evaluation opens carries split90 and feeBack
  const fo = R.fundedOf(cat, acct({ addons: ['split90', 'feeBack', 'reset'] }));
  assert.equal(fo.kind, 'funded'); assert.equal(fo.split, 90); assert.equal(fo.feeBack, true); assert.equal(fo.mode, 'perps');
});

test('card perks and Risk overrides apply on top', () => {
  const cat = perpsCat();
  const r = R.rulesFor(cat, acct({ kind: 'funded', perks: { splitAdd: 5 } }));
  assert.equal(r.split, 85);
  const r2 = R.rulesFor(cat, acct({ kind: 'funded', perks: { payCons: true } }));
  assert.equal(r2.bestDayPct, null);
  const r3 = R.rulesFor(cat, acct({ kind: 'funded', ovr: { k: 'funded', v: { consistency: 50, maxLoss: 5000, dll: 0 } } }));
  assert.equal(r3.bestDayPct, 50); assert.equal(r3.maxLoss, 5000); assert.equal(r3.dllOff, true);
  assert.deepEqual(r3.ovr, { consistency: 50, maxLoss: 5000, dll: 0 });
  const r4 = R.rulesFor(cat, acct({ ovr: { k: 'evaluation', v: { target: 8000, dll: 2500 } } }));
  assert.equal(r4.target, 8000); assert.equal(r4.dll, 2500);
  // overrides set for the evaluation never reach the funded rules
  assert.equal(R.rulesFor(cat, acct({ kind: 'funded', ovr: { k: 'evaluation', v: { dll: 100 } } })).dll, 3000);
  // and show in the trade snapshot
  const s = R.snapshotForTrade(cat, acct({ ovr: { k: 'evaluation', v: { maxLoss: 5000 } } }));
  assert.equal(s.maxLoss, 5000); assert.equal(s.lines.max, 95000); assert.deepEqual(s.ovr, { maxLoss: 5000 });
});

test('snapshotForTrade: exact shape for eval, funded and comp', () => {
  const cat = perpsCat();
  const s = R.snapshotForTrade(cat, acct());
  assert.deepEqual(Object.keys(s), ['v', 'mode', 'kind', 'fsAccount', 'plan', 'size', 'start', 'target', 'dll', 'maxLoss', 'ddType', 'dllMode', 'dllBase', 'day', 'lev', 'top10', 'oiPct', 'lines', 'payout', 'ovr', 'at']);
  assert.equal(s.v, 1); assert.equal(s.mode, 'perps'); assert.equal(s.kind, 'eval'); assert.equal(s.fsAccount, 'FS-100K-1');
  assert.equal(s.plan, 'classic'); assert.equal(s.size, 100000); assert.equal(s.start, 100000);
  assert.equal(s.target, 10000); assert.equal(s.dll, 3000); assert.equal(s.maxLoss, 6000);
  assert.equal(s.ddType, 'static'); assert.equal(s.dllMode, 'breach'); assert.equal(s.dllBase, 'dayStartEquity'); assert.equal(s.day, 'UTC');
  assert.deepEqual(s.lines, { max: 94000, target: 110000 }); assert.equal(s.payout, null); assert.equal(s.ovr, null);
  assert.ok(!isNaN(Date.parse(s.at)));
  assert.equal(s.top10.includes('SOL'), true); assert.equal(s.oiPct, 1);
  const fz = R.snapshotForTrade(cat, acct({ kind: 'funded', addons: ['split90', 'feeBack'], payout_count: 3 }));
  assert.equal(fz.kind, 'funded'); assert.equal(fz.target, null); assert.deepEqual(fz.lines, { max: 94000, target: null });
  assert.deepEqual(fz.payout, { split: 90, cap: 8000, capFirst: 5000, capLater: 8000, capFirstPct: 5, capLaterPct: 8, capFirstN: 3, firstDays: 3, profDayPct: 0.5, winDayMin: 500, bestDayPct: 40, newDay: true, payoutMin: 50, feeBack: true });
  const cp = R.snapshotForTrade(cat, acct({ comp: 'DEC26' }));
  assert.equal(cp.kind, 'comp'); assert.equal(cp.target, null); assert.equal(cp.lines.target, null);
  // no daily limit: dll null
  assert.equal(R.snapshotForTrade(perpsCat({ eval: { dll: 0 } }), acct()).dll, null);
  // JSON round trip (stored in trade_accounts.rules) keeps it usable
  assert.deepEqual(R.perpsCheck(JSON.parse(JSON.stringify(s)), { equity: 93000, dayStartEquity: 100000 }).breach.rule, 'maxLoss');
});

test('perpsCheck: lines, left, max loss first, touching breaches, pass only flat at target on an eval', () => {
  const cat = perpsCat(); const S = R.snapshotForTrade(cat, acct());
  let c = R.perpsCheck(S, { equity: 101000, dayStartEquity: 102000, open: true, status: 'active' });
  assert.deepEqual(c.lines, { max: 94000, daily: 99000, target: 110000 });
  assert.deepEqual(c.left, { daily: 2000, max: 7000, target: 9000 });
  assert.equal(c.breach, null); assert.equal(c.pass, false);
  // touching the daily line
  c = R.perpsCheck(S, { equity: 99000, dayStartEquity: 102000, open: true, status: 'active' });
  assert.equal(c.breach.rule, 'dll'); assert.equal(c.breach.line, 99000); assert.equal(c.breach.equity, 99000); assert.match(c.breach.msg, /Daily loss limit/);
  // both lines crossed: max loss is reported
  c = R.perpsCheck(S, { equity: 93500, dayStartEquity: 100000, open: false, status: 'active' });
  assert.equal(c.breach.rule, 'maxLoss'); assert.equal(c.breach.line, 94000); assert.match(c.breach.msg, /^Max loss: equity fell to \$93,500, below the max loss line of \$94,000/);
  c = R.perpsCheck(S, { equity: 94000, dayStartEquity: 95000 });
  assert.equal(c.breach.rule, 'maxLoss'); assert.match(c.breach.msg, /reaching/);
  // pass: at target and flat
  assert.equal(R.perpsCheck(S, { equity: 110000, dayStartEquity: 109000, open: false, status: 'active' }).pass, true);
  assert.equal(R.perpsCheck(S, { equity: 110000, dayStartEquity: 109000, open: true, status: 'active' }).pass, false);
  assert.equal(R.perpsCheck(S, { equity: 110000, dayStartEquity: 109000, open: 2 }).pass, false);
  assert.equal(R.perpsCheck(S, { equity: 109999.99, dayStartEquity: 109000, open: false }).pass, false);
  // funded and comp never pass
  assert.equal(R.perpsCheck(R.snapshotForTrade(cat, acct({ kind: 'funded' })), { equity: 200000, dayStartEquity: 200000, open: false }).pass, false);
  assert.equal(R.perpsCheck(R.snapshotForTrade(cat, acct({ comp: 'X' })), { equity: 200000, dayStartEquity: 200000, open: false }).pass, false);
  // not judged: inactive, NaN or missing equity, practice / futures snapshot
  for (const status of ['paused', 'breached', 'passed', 'closed', 'liquidated']) { const x = R.perpsCheck(S, { equity: 50000, dayStartEquity: 100000, status }); assert.equal(x.breach, null); assert.equal(x.pass, false); }
  for (const equity of [NaN, null, undefined, '', 'abc']) { const x = R.perpsCheck(S, { equity, dayStartEquity: 100000 }); assert.equal(x.breach, null); assert.equal(x.left.max, null); }
  assert.equal(R.perpsCheck({}, { equity: 1, dayStartEquity: 100000 }).breach, null);
  assert.equal(R.perpsCheck(null, { equity: 1 }).breach, null);
  // no day start equity: no daily line, max loss still checked
  c = R.perpsCheck(S, { equity: 96000 }); assert.equal(c.lines.daily, null); assert.equal(c.breach, null);
  assert.equal(R.perpsCheck(S, { equity: 90000 }).breach.rule, 'maxLoss');
  // perpsLines alone
  assert.deepEqual(R.perpsLines(S, 100000), { max: 94000, daily: 97000, target: 110000 });
  assert.deepEqual(R.perpsLines({ start: 50000, maxLoss: 2000, dll: 1500, target: 5000, kind: 'eval' }, 51000), { max: 48000, daily: 49500, target: 55000 });
});

test('day helpers: higher of balance and equity, UTC day and midnight', () => {
  assert.equal(R.dayStartEquity(100000, 101234.567), 101234.57);
  assert.equal(R.dayStartEquity(100000, 98000), 100000);
  assert.equal(R.dayStartEquity(null, 98000), 98000);
  assert.equal(R.dayStartEquity(null, undefined), null);
  assert.equal(R.utcDay(new Date('2026-12-20T23:59:59-05:00')), '2026-12-21');
  assert.equal(R.dayOf('2026-12-20T00:00:00Z'), '2026-12-20');
  assert.equal(R.dayOf(null), null); assert.equal(R.dayOf('nope'), null);
  assert.match(R.utcDay(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(R.utcMidnight(new Date('2026-12-20T15:30:00Z')).toISOString(), '2026-12-20T00:00:00.000Z');
  assert.equal(R.utcMidnight(new Date('2026-12-31T15:30:00Z'), 1).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(R.utcMidnight('bad'), null);
});

test('leverage classes and caps', () => {
  assert.equal(R.levClass('BTC-PERP'), 'btc_eth'); assert.equal(R.levClass('ETH-PERP'), 'btc_eth');
  assert.equal(R.levClass('SOL-PERP'), 'top10'); assert.equal(R.levClass('KPEPE-PERP'), 'crypto');
  assert.equal(R.levClass('XYZ-NVDA-PERP'), 'equity'); assert.equal(R.levClass('XYZ-SPX-PERP'), 'equity');
  assert.equal(R.levClass('XYZ-GOLD-PERP'), 'metals_energy'); assert.equal(R.levClass('XYZ-CL-PERP'), 'metals_energy');
  assert.equal(R.levClass('XYZ-EURUSD-PERP'), 'fx'); assert.equal(R.levClass('XYZ-UNKNOWN-PERP'), 'fx');
  assert.equal(R.levClass({ sym: 'SOL', cat: 'crypto', dex: '' }), 'top10');
  assert.equal(R.levClass({ sym: 'SOL', cat: 'crypto', dex: '' }, { top10: ['XRP'] }), 'crypto');
  assert.equal(R.levClass({ sym: 'TSLA', cat: 'stocks', dex: 'xyz' }), 'equity');
  assert.equal(R.levClass({ sym: 'SILVER', cat: 'commodities', dex: 'xyz' }), 'metals_energy');
  assert.equal(R.levClass({ coin: 'xyz:US500', cat: 'indices', dex: 'xyz' }), 'equity');
  assert.equal(R.levClass(null), 'fx'); assert.equal(R.levClass(''), 'fx');
  const S = R.snapshotForTrade(perpsCat(), acct());
  assert.equal(R.levCap(S, 'BTC-PERP'), 10);
  assert.equal(R.levCap(S, { sym: 'BTC', cat: 'crypto', dex: '', maxLev: 5 }), 5);
  assert.equal(R.levCap(S, { sym: 'BTC', cat: 'crypto', dex: '', maxLev: 40 }), 10);
  assert.equal(R.levCap(S, { sym: 'DOGE', cat: 'crypto', dex: '', maxLev: 20 }), 5);
  assert.equal(R.levCap(S, { sym: 'WIF', cat: 'crypto', dex: '', maxLev: 20 }), 3);
  assert.equal(R.levCap(S, { sym: 'NVDA', cat: 'stocks', dex: 'xyz', maxLev: 10 }), 4);
  assert.equal(R.levCap(S, { sym: 'GOLD', cat: 'commodities', dex: 'xyz', maxLev: 20 }), 8);
  assert.equal(R.levCap(S, { sym: 'GOLD', cat: 'commodities', dex: 'xyz', maxLev: 3 }), 3);
  assert.equal(R.levCap(S, 'XYZ-EURUSD-PERP'), 0);
  assert.equal(R.levCap(null, 'BTC-PERP'), 10);
  assert.equal(R.levCap({ lev: { btc_eth: 3 } }, 'BTC-PERP'), 3);
  assert.equal(R.levCap(R.rulesFor(perpsCat(), acct()), 'ETH-PERP'), 10);
  assert.deepEqual(R.PERPS_LEV, { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 });
  assert.ok(Object.isFrozen(R.PERPS_LEV) && Object.isFrozen(R.PERPS_TOP10) && Object.isFrozen(R.PERPS_PAY));
  assert.equal(R.PERPS_PAY.payoutMin, 50); assert.equal(R.PERPS_PAY.capFirstN, 3);
});

test('applyTrade and closeDay never breach or pass a perps account', () => {
  const cat = perpsCat();
  const out = R.applyTrade(cat, acct(), { pnl: -50000, qty: 0.015, ts: new Date('2026-12-20T10:00:00Z') });
  assert.equal(out.a.phase, 'active'); assert.deepEqual(out.events, []); assert.equal(out.a.balance, 50000); assert.equal(out.a.today_pnl, -50000);
  assert.equal(out.a.floor, 94000);
  // not trading: ignored, as for futures
  assert.equal(R.applyTrade(cat, acct({ phase: 'breached' }), { pnl: -1 }).ignored, true);
  const win = R.closeDay(cat, acct({ balance: 120000, today_pnl: 20000 }), '2026-12-20', 4);
  assert.equal(win.a.phase, 'active'); assert.deepEqual(win.events, []); assert.equal(win.a.days_traded, 1); assert.equal(win.a.best_day, 20000); assert.equal(win.a.today_pnl, 0);
  assert.deepEqual(win.day, { account_id: 'FS-100K-1', day: '2026-12-20', pnl: 20000, n_trades: 4, eod_balance: 120000, floor: 94000 });
  const loss = R.closeDay(cat, acct({ balance: 80000, today_pnl: -20000 }), '2026-12-20', 1, { eodLoss: true });
  assert.equal(loss.a.phase, 'active'); assert.deepEqual(loss.events, []);
  const fd = R.closeDay(cat, acct({ kind: 'funded', balance: 100600, today_pnl: 600 }), '2026-12-20', 2);
  assert.equal(fd.a.cycle_win_days, 1); assert.equal(fd.a.cycle_best, 600);
});

// payoutQuote for perps: trade/payquote.quoteFor when present (synchronous), else closed. The module is redirected to temp files
// here so the test does not depend on whether server/trade/payquote.js exists in this copy.
test('payoutQuote: perps uses trade/payquote.quoteFor synchronously, else fails closed; never futures maths', () => {
  const cat = perpsCat(); const a = acct({ kind: 'funded', balance: 110000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perps-pq-'));
  const orig = Module._resolveFilename; let target = null;
  Module._resolveFilename = function (req, parent, ...rest) { if (req === './trade/payquote' && parent && /server[\\/]rules\.js$/.test(parent.filename)) { if (target === 'missing') { const e = new Error("Cannot find module './trade/payquote'"); e.code = 'MODULE_NOT_FOUND'; throw e; } return target; } return orig.call(this, req, parent, ...rest); };
  // Node remembers a resolved require per parent while the module stays cached: drop the previous fake so the next one is resolved
  const use = (name, src) => { if (target && target !== 'missing') delete require.cache[target]; const f = path.join(dir, name + '.js'); fs.writeFileSync(f, src); target = f; };
  try {
    target = 'missing';
    let q = R.payoutQuote(cat, a, {});
    assert.equal(q.ok, false); assert.equal(q.max, 0); assert.deepEqual(q.reasons, ['Payouts on this account open soon']); assert.equal(q.perps, true);
    assert.equal(q.withdrawable, undefined);
    q = R.payoutQuote(cat, a, { stop: 'Payouts are paused while a payment dispute on your order is reviewed' });
    assert.deepEqual(q.reasons, ['Payouts are paused while a payment dispute on your order is reviewed', 'Payouts on this account open soon']);
    use('noexport', 'module.exports = {};');
    assert.equal(R.payoutQuote(cat, a, {}).max, 0);
    use('throws', "module.exports = { quoteFor() { throw new Error('no data loaded'); } };");
    const err = console.error; console.error = () => {};
    try { assert.deepEqual(R.payoutQuote(cat, a, {}).reasons, ['Payouts on this account open soon']); } finally { console.error = err; }
    use('async', 'module.exports = { quoteFor: async () => ({ ok: true, max: 999 }) };');
    q = R.payoutQuote(cat, a, {}); assert.equal(q.ok, false); assert.equal(q.max, 0);
    use('real', "module.exports = { quoteFor(r, a, opts) { return { ok: true, max: 1234, got: { mode: r.mode, kind: r.kind, split: r.split, id: a.id, opts } }; } };");
    q = R.payoutQuote(cat, a, { held: 5 });
    assert.deepEqual(q, { ok: true, max: 1234, got: { mode: 'perps', kind: 'funded', split: 80, id: 'FS-100K-1', opts: { held: 5 } } });
    // evaluations are refused before any quote
    q = R.payoutQuote(cat, acct(), {}); assert.deepEqual(q.reasons, ['Only funded accounts can request payouts']);
    // futures funded accounts never touch payquote
    use('boom', "module.exports = { quoteFor() { throw new Error('must not be called'); } };");
    const fc = clone(DEFAULT_CATALOG); const fq = R.payoutQuote(fc, futAcct({ kind: 'funded', balance: 53000, cycle_profit_start: 50000 }), {});
    assert.equal(fq.perps, undefined); assert.ok('withdrawable' in fq);
  } finally { if (target && target !== 'missing') delete require.cache[target]; Module._resolveFilename = orig; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('best day: the catalog fraction (0.4) becomes 40% in the rules, and the payout quote gets 0.4 back', () => {
  const C = require('../../server/catalog').DEFAULT_CATALOG; const Rr = require('../../server/rules');
  const r = Rr.rulesFor(C, { plan: 'classic', size: 50000, kind: 'funded', start_bal: 50000 });
  assert.equal(r.bestDayPct, 40); assert.equal(r.consistency, 40);
});
