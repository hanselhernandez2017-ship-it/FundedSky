#!/usr/bin/env node
// The perps catalog (server/catalog.js DEFAULT_CATALOG) and the one-time update to it (server/lineupperps.js), for NEW purchases only:
//   - plans Sprint, Classic (Recommended), Wide: prices, floors (half the price), no activation fee, no resets, FundedSky Trade only,
//     add-ons 90% Split and Fee Back; rule sets mode 'perps' (eval and funded) in USD and percent; per-trader caps
//   - the older shared blocks carry Classic's numbers at every size (the Back Office publish check reads them)
//   - the update: futures plans retired (active false, nothing else changed), Keep 100% retired and off every plan, Free Reset and
//     Daily Payouts stay retired; accounts sold before keep the same rules, payout quotes and fees; an account without a rule snapshot
//     gets one from the catalog before; once, one winner with two servers, a stale claim retried, a Version History entry, an audit row
//   - checkout prices every plan and size, alone and with both add-ons, with no platform, an empty one or FundedSky Trade
//
//   node --test tools/qa/lineup_perps.test.js                                                            (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/lineup_perps.test.js    (also in process, lane database)
//   FS_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... node --test tools/qa/lineup_perps.test.js        (also over HTTP, lane running)
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. The database checks change the catalog
// and the update's kv record for a moment and put them back in the same test; rows they make are tagged LP-<run> (example.invalid
// addresses) and removed at the end, except audit entries.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const E2E = DB_OK && /^http:\/\/(127\.0\.0\.1|localhost):(80|81\d\d)$/.test(process.env.FS_E2E || '') ? process.env.FS_E2E : '';

const R = require('../../server/rules');
const C = require('../../server/catalog');
const LP = require('../../server/lineupperps');
const core = require('../../server/core');
const P26 = require('../../server/plans2026');
const K = require('../../server/keep100');
const L27 = require('../../server/lineup2027');

const SIZES = [5000, 10000, 25000, 50000, 100000, 200000];
// the plan of record (docs/plans/perps-conversion.md "Plans (catalog)")
const WANT = {
  sprint: { price: [25, 45, 115, 219, 419, 829], target: 9, dll: 3, max: 4, badge: '' },
  classic: { price: [49, 89, 219, 399, 769, 1499], target: 10, dll: 3, max: 6, badge: 'Recommended' },
  wide: { price: [59, 109, 279, 529, 999, 1949], target: 10, dll: 4, max: 8, badge: '' }
};
const LEV = { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 };
const D = C.DEFAULT_CATALOG;
// the futures catalog as a database has it before the update (launch plans, Keep 100%, the 2027 lineup), and after the update
const OLD = L27.buildCatalog(K.addTo(P26.buildCatalog(C.FUTURES_CATALOG)).cat).cat;
const BUILT = LP.buildCatalog(OLD); const NEW = BUILT.cat;
const pct = (size, p) => Math.round(size * p) / 100;

// ---------- the default (fresh database) catalog ----------
test('default catalog: Sprint, Classic (Recommended), Wide; prices, floors, no activation fee, no resets, FundedSky Trade only', () => {
  // the one-step plans on sale; the two-step plans after them are Draft (tools/qa/lineup_2step.test.js)
  assert.deepEqual(D.plans.map((p) => p.id), ['sprint', 'classic', 'wide', 'sprint2', 'classic2', 'wide2']);
  assert.deepEqual(D.plans.filter((p) => p.active).map((p) => p.id), ['sprint', 'classic', 'wide']);
  for (const p of D.plans.filter((x) => x.steps === 1)) { const w = WANT[p.id];
    assert.equal(p.kind, 'evaluation'); assert.equal(p.active, true); assert.equal(p.badge, w.badge); assert.equal(p.resets, false);
    assert.deepEqual(p.platforms, ['FundedSky Trade']); assert.deepEqual(p.addons, ['split90', 'feeBack']);
    assert.deepEqual(p.sizes, SIZES.map((size, i) => ({ size, price: w.price[i], activation: 0, floor: Math.round(w.price[i] / 2) }))); }
  assert.equal(D.version, 1); assert.deepEqual(D.promos, []);
});
test('default catalog: rule sets per plan and size, eval and funded, mode perps, USD and percent', () => {
  for (const [id, w] of Object.entries(WANT)) for (const size of SIZES) { const rs = D.planRules[id][size];
    assert.deepEqual(Object.keys(rs).sort(), ['eval', 'funded', 'version']); assert.equal(rs.version, 1);
    for (const ph of ['eval', 'funded']) { const P = rs[ph];
      assert.equal(P.mode, 'perps'); assert.equal(P.dll, pct(size, w.dll)); assert.equal(P.dllPct, w.dll); assert.equal(P.maxLoss, pct(size, w.max)); assert.equal(P.maxLossPct, w.max);
      assert.equal(P.ddType, 'static'); assert.equal(P.dllMode, 'breach'); assert.equal(P.dllBase, 'dayStartEquity'); assert.equal(P.day, 'UTC');
      assert.deepEqual(P.lev, LEV); assert.equal(P.oiPct, 1, 'a percent'); assert.equal(P.minDays, 0);
      for (const k of ['consistency', 'scalp', 'news', 'inactivity']) assert.equal(P[k], null, `${id} ${size} ${ph} ${k}`);
      assert.equal(P.overnight, true); assert.equal(P.weekend, true); }
    assert.equal(rs.eval.target, pct(size, w.target)); assert.equal(rs.eval.targetPct, w.target); assert.equal(rs.funded.target, undefined);
    const F = rs.funded;
    assert.deepEqual([F.split, F.capPctFirst, F.capPctLater, F.capFirstN, F.firstDays, F.profDayPct, F.bestDayPct, F.newDay, F.payoutMin], [80, 5, 8, 3, 3, 0.5, 0.4, true, 50]);
    assert.deepEqual(F.cap, { first: pct(size, 5), later: pct(size, 8), lifetime: 0 }); assert.equal(F.winDayMin, pct(size, 0.5));
    assert.deepEqual([F.buffer, F.daysBetween, F.reviewAfter], [0, 0, 0]); }
  // each rule set is its own object (an edit to one never reaches another)
  assert.notEqual(D.planRules.sprint[5000].eval.lev, D.planRules.sprint[5000].funded.lev);
});
test('default catalog: add-ons, trader caps, shared blocks with Classic\'s numbers at every size', () => {
  assert.deepEqual(Object.keys(D.addons).sort(), ['feeBack', 'split90']);
  assert.deepEqual({ name: D.addons.split90.name, pct: D.addons.split90.pct, split: D.addons.split90.split }, { name: '90% Split', pct: 20, split: 90 });
  assert.deepEqual({ name: D.addons.feeBack.name, pct: D.addons.feeBack.pct, refund: D.addons.feeBack.refund }, { name: 'Fee Back', pct: 15, refund: 'firstPayout' });
  assert.deepEqual(D.traderCaps, { eval: 400000, funded: 200000 });
  for (const size of SIZES) { const r = D.planRules.classic[size];
    assert.deepEqual(D.evalRules[size], { target: r.eval.target, maxLoss: r.eval.maxLoss, dll: r.eval.dll });
    assert.deepEqual(D.fundedCaps[size], r.funded.cap); assert.ok(D.fundedCaps[size].first > 0, 'the publish check needs a first cap'); }
  assert.equal(D.evalCommon.minDays, 0); assert.equal(D.fundedCommon.split, 80); assert.equal(D.fundedCommon.payoutMin, 50);
  assert.equal(C.isPerpsCatalog(D), true); assert.equal(C.isPerpsCatalog(OLD), false); assert.equal(C.isPerpsCatalog(C.FUTURES_CATALOG), false);
});

// ---------- the update from the futures catalog ----------
test('update: perps plans first; futures plans retired with nothing else changed; version + 1; the catalog passed in untouched', () => {
  assert.deepEqual(NEW.plans.map((p) => p.id), ['sprint', 'classic', 'wide', 'starter', 'essential', 'prime', 'instant']);
  assert.deepEqual(NEW.plans.slice(0, 3), D.plans.slice(0, 3)); assert.deepEqual(NEW.planRules.sprint, D.planRules.sprint); assert.deepEqual(NEW.planRules.wide, D.planRules.wide);
  assert.equal(NEW.version, OLD.version + 1); assert.deepEqual(BUILT.retired, ['starter', 'essential', 'prime', 'instant']);
  for (const id of BUILT.retired) { const n = NEW.plans.find((p) => p.id === id), o = OLD.plans.find((p) => p.id === id);
    assert.equal(n.active, false); const { active: a1, addons: x1, ...nr } = n; const { active: a2, addons: x2, ...or } = o; assert.deepEqual(nr, or, id);
    assert.deepEqual(x1, (x2 || []).filter((x) => x !== 'split100'), id + ' add-ons: only Keep 100% taken off');
    assert.deepEqual(NEW.planRules[id], OLD.planRules[id], id + ' rule sets'); }
  assert.ok(OLD.plans.every((p) => !['sprint', 'classic', 'wide'].includes(p.id)) && OLD.plans.find((p) => p.id === 'essential').active, 'the old catalog object is not changed');
  for (const k of ['promos', 'bundles', 'bundleLadder', 'maxDiscountPct', 'instantRules', 'instantCommon', 'instantCaps', 'resetPct']) assert.deepEqual(NEW[k], OLD[k], k);
});
test('update: Keep 100% retired and off every plan; Free Reset and Daily Payouts stay retired; 90% Split and Fee Back in; trader caps', () => {
  for (const id of ['split100', 'reset', 'daily']) { assert.equal(NEW.addons[id].forSale, false, id); const { forSale: f1, ...n } = NEW.addons[id]; const { forSale: f2, ...o } = OLD.addons[id]; assert.deepEqual(n, o, id); }
  assert.ok(NEW.plans.every((p) => !(p.addons || []).some((x) => NEW.addons[x] && NEW.addons[x].forSale === false)), 'no retired add-on on a plan (the publish check refuses it)');
  assert.deepEqual(NEW.addons.split90, D.addons.split90); assert.deepEqual(NEW.addons.feeBack, D.addons.feeBack); assert.deepEqual(NEW.traderCaps, D.traderCaps);
  assert.deepEqual(BUILT.notes, [], 'from the 2027 catalog nothing is overwritten');
});
test('update: every size of every plan has a rule set and payout limits for the Back Office publish check', () => {
  for (const p of NEW.plans) for (const s of p.sizes) { const inst = p.id === 'instant' || p.kind === 'funded'; const Rr = inst ? NEW.instantRules : NEW.evalRules; const CAP = inst ? NEW.instantCaps : NEW.fundedCaps;
    assert.ok(Rr[s.size], `${p.id} ${s.size} rule set`); assert.ok(CAP[s.size] && CAP[s.size].first > 0, `${p.id} ${s.size} caps`); }
  for (const size of SIZES) assert.deepEqual(NEW.evalRules[size], D.evalRules[size]);
  assert.deepEqual(NEW.evalRules[150000], OLD.evalRules[150000], 'a size only the futures plans have keeps its own');
});
test('update: a catalog that already sells perps is left alone (fresh database, or the update already applied)', () => {
  assert.equal(LP.buildCatalog(D), null); assert.equal(LP.buildCatalog(NEW), null);
});
test('accounts sold before: the same rules, payout quotes, funded rules and fees under the new catalog; no snapshot: one from the old catalog', () => {
  const fees = { price: 159, activation: 0, reset: 111 };
  for (const pl of ['starter', 'essential', 'prime', 'instant']) for (const z of [25000, 50000, 100000, 150000]) for (const addons of [[], ['split100'], ['daily']]) {
    const kind = pl === 'instant' ? 'funded' : 'evaluation';
    const base = { id: 'FS-T', plan: pl, size: z, kind, phase: 'active', addons, perks: {}, payout_count: 0, paid_total: 0, today_pnl: 0, cycle_best: 200, cycle_win_days: 6, cycle_scalp: 0 };
    let a = Object.assign({}, base, { rs: R.snapshot(OLD, pl, z) }); if (addons.includes('split100')) a.rs = R.keep100Snap(a.rs); Object.assign(a, R.initialState(OLD, a));
    for (const k of [kind, 'funded']) for (const n of [0, 3]) { const x = Object.assign({}, a, { kind: k, payout_count: n, balance: a.start_bal + 2400, cycle_profit_start: a.start_bal });
      assert.deepEqual(R.rulesFor(NEW, x), R.rulesFor(OLD, x), `${pl} ${z} ${addons} ${k} ${n}`); assert.deepEqual(R.payoutQuote(NEW, x), R.payoutQuote(OLD, x)); }
    if (kind === 'evaluation') assert.deepEqual(R.fundedOf(NEW, a), R.fundedOf(OLD, a));
    assert.deepEqual(core.feesOf(NEW, a), core.feesOf(OLD, a), `${pl} ${z} fees (sold before fees were kept)`); assert.deepEqual(core.feesOf(NEW, Object.assign({}, a, { fees })), core.feesOf(OLD, Object.assign({}, a, { fees })));
    // without a snapshot: rules under the old catalog = rules under the new one with the snapshot the update writes
    const loose = Object.assign({}, base, { rs: null }); const snapped = Object.assign({}, base, { rs: R.snapshot(OLD, pl, z) });
    assert.deepEqual(R.rulesFor(NEW, snapped), R.rulesFor(OLD, loose), `${pl} ${z} no snapshot`); }
});

// ---------- with the database ----------
const dbt = (name, fn) => test(name, { skip: !DB_OK && 'needs a local DATABASE_URL' }, fn);
const e2e = (name, fn) => test(name, { skip: !E2E && 'needs FS_E2E (a running lane) and a local DATABASE_URL' }, fn);
const db = require('../../server/db');
const TAG = 'LP-' + Date.now().toString(36).toUpperCase();
const made = { users: [], accounts: [] };
test.after(async () => {
  if (DB_OK) { try { await db.q('DELETE FROM accounts WHERE id = ANY($1)', [made.accounts]); await db.q('DELETE FROM users WHERE id = ANY($1)', [made.users]); } catch (e) { console.error('cleanup', e.message); } }
  try { await db.pool.end(); } catch (e) { /* no database */ }
});
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const kvPut = (k, v) => (v === undefined ? db.q('DELETE FROM kv WHERE k=$1', [k]) : db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]));
// Runs fn with the catalog set to cat and the update's record removed; the catalog, the record and Version History are put back after
async function asBefore(cat, fn) {
  const live = (await db.one('SELECT data FROM catalog WHERE id=1')).data; const key = await kvGet(LP.KEY); const vers = await kvGet('store.catalog.versions');
  await db.q('UPDATE catalog SET data=$1 WHERE id=1', [cat]); await kvPut(LP.KEY, undefined); await core.catalog(true);
  try { return await fn(); } finally {
    await db.q('UPDATE catalog SET data=$1 WHERE id=1', [live]); await kvPut(LP.KEY, key); await kvPut('store.catalog.versions', vers); await core.catalog(true);
  }
}
const item = (plan, size, addons, platform) => Object.assign({ plan, size, addons: addons || [], qty: 1 }, platform === undefined ? {} : { platform });

dbt('this database: the catalog sells perps and the update ran (or was skipped on a fresh database); running it again does nothing', async () => {
  const cat = await core.catalog(true); assert.equal(C.isPerpsCatalog(cat), true); assert.deepEqual(cat.plans.filter((p) => p.active).map((p) => p.id), ['sprint', 'classic', 'wide']);
  const k = await kvGet(LP.KEY); assert.ok(k && (k.version != null), 'the update left its record'); assert.equal(await LP.done(), true);
  if (!k.skipped) { const vers = await kvGet('store.catalog.versions'); assert.ok(vers.some((x) => Number(x.v) === Number(k.from) && x.cat && !C.isPerpsCatalog(x.cat)), 'the catalog from before, to roll back to');
    assert.ok(vers.some((x) => Number(x.v) === Number(k.version) && /Perps plans/.test(x.text))); assert.ok(await db.one("SELECT 1 FROM audit WHERE action='catalog.lineupperps'"), 'audit row'); }
  assert.equal(await LP.run(), false); assert.equal((await core.catalog(true)).version, cat.version);
});
dbt('update on a futures database: once, by one of two servers; a snapshot for an account without one; Version History and audit; then never again', async () => {
  const u = await db.one(`INSERT INTO users(tid,email,pass_hash,first,last,role,status) VALUES($1,$2,'x','Perps','Lineup','trader','active') RETURNING id`, [`${TAG}-t`, `${TAG.toLowerCase()}@example.invalid`]); made.users.push(u.id);
  const old = JSON.parse(JSON.stringify(OLD)); old.version = 800;
  await asBefore(old, async () => {
    const id = await db.tx((c) => core.createAccount(c, { userId: u.id, plan: 'essential', size: 50000, platform: 'Tradovate' })); made.accounts.push(id);
    await db.q('UPDATE accounts SET rs=NULL WHERE id=$1', [id]);
    assert.equal(await LP.done(), false, 'not perps yet: the old updates may still run');
    const got = await Promise.all([LP.run(), LP.run()]); assert.equal(got.filter(Boolean).length, 1, JSON.stringify(got));
    const c = await core.catalog(true); assert.equal(c.version, 801); assert.deepEqual(c.plans.map((p) => p.id), NEW.plans.map((p) => p.id)); assert.equal(c.addons.split100.forSale, false);
    const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); assert.ok(a.rs, 'snapshot written'); const { at: _t1, ...rs } = a.rs; const { at: _t2, ...want } = R.snapshot(old, 'essential', 50000); assert.deepEqual(rs, JSON.parse(JSON.stringify(want)));
    assert.deepEqual(R.rulesFor(c, a), R.rulesFor(old, Object.assign({}, a, { rs: null })));
    const k = await kvGet(LP.KEY); assert.equal(k.from, 800); assert.equal(k.version, 801); assert.ok(k.did.includes('snapshots:1'));
    const vers = await kvGet('store.catalog.versions'); assert.equal(Number(vers[0].v), 801); assert.ok(vers.some((x) => Number(x.v) === 800 && x.cat && x.cat.plans.find((p) => p.id === 'essential').active));
    assert.ok(await db.one("SELECT 1 FROM audit WHERE action='catalog.lineupperps' AND (meta->>'version')::int=801"));
    // an owner's later edit (or a roll back to the futures catalog) is never overwritten
    await db.q('UPDATE catalog SET data=$1 WHERE id=1', [Object.assign({}, old, { version: 900 })]); await core.catalog(true);
    assert.equal(await LP.run(), false); assert.equal((await core.catalog(true)).version, 900); assert.equal(await LP.done(), true, 'ran: the old futures updates stay off');
  });
});
dbt('update: a failure before saving gives the claim back; a stale claim is retried by one server, a fresh one is not', async () => {
  const old = JSON.parse(JSON.stringify(OLD)); old.version = 700;
  await asBefore(old, async () => {
    await kvPut(LP.KEY, { at: new Date().toISOString(), started: true });
    assert.equal(await LP.run(), false, 'a fresh claim (another server working): left alone'); assert.equal((await core.catalog(true)).version, 700);
    await kvPut(LP.KEY, { at: new Date(Date.now() - LP.STALE_MS - 1000).toISOString(), started: true });
    const got = await Promise.all([LP.run(), LP.run()]); assert.equal(got.filter(Boolean).length, 1); assert.equal((await core.catalog(true)).version, 701);
  });
  await asBefore({ plans: [null], version: 1 }, async () => {
    await assert.rejects(LP.run()); assert.equal(await kvGet(LP.KEY), undefined, 'nothing saved: the claim is given back');
  });
});
dbt('checkout prices (core.priceCart): every plan and size, alone and with both add-ons; no platform, empty, or FundedSky Trade', async () => {
  for (const [id, w] of Object.entries(WANT)) for (let i = 0; i < SIZES.length; i++) for (const plat of [undefined, '', 'FundedSky Trade']) {
    const p = await core.priceCart([item(id, SIZES[i], [], plat)]); assert.equal(p.total, w.price[i], `${id} ${SIZES[i]}`);
    assert.equal(p.items[0].platform, 'FundedSky Trade'); assert.equal(p.items[0].activation, 0);
    const b = await core.priceCart([item(id, SIZES[i], ['split90', 'feeBack'], plat)]); assert.deepEqual(b.items[0].addons, ['split90', 'feeBack']);
    assert.equal(b.total, w.price[i] + Math.round(w.price[i] * 0.2) + Math.round(w.price[i] * 0.15), `${id} ${SIZES[i]} with both add-ons`); }
  // retired plans and add-ons are not sold
  await assert.rejects(core.priceCart([item('essential', 50000)]), /Unknown plan/);
  const k = await core.priceCart([item('classic', 50000, ['split100', 'reset'])]); assert.deepEqual(k.items[0].addons, []); assert.equal(k.total, 399);
});

// ---------- over HTTP (a running lane) ----------
function api(host, method, path, body) {
  const u = new URL(E2E); const H = { Host: `${host ? host + '.' : ''}fundedsky.localhost:${u.port}`, 'User-Agent': 'lineup-perps-test', Origin: `http://${host ? host + '.' : ''}fundedsky.localhost:${u.port}` };
  const data = body ? JSON.stringify(body) : null; if (data) { H['Content-Type'] = 'application/json'; H['Content-Length'] = Buffer.byteLength(data); }
  return new Promise((ok, no) => { const r = http.request({ host: u.hostname, port: u.port, path, method, headers: H }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch (e) { j = null; } ok({ status: res.statusCode, json: j, text: t }); }); }); r.on('error', no); if (data) r.write(data); r.end(); });
}
e2e('public catalog and guest cart: the perps plans only, and Classic 50K with both add-ons', async () => {
  const pub = await api('checkout', 'GET', '/api/catalog'); assert.equal(pub.status, 200);
  assert.deepEqual(pub.json.plans.filter((p) => p.active !== false).map((p) => p.id), ['sprint', 'classic', 'wide']);
  const g = await api('checkout', 'POST', '/api/cart/price', { items: [item('classic', 50000, ['split90', 'feeBack'])] }); assert.equal(g.status, 200, g.text);
  assert.equal(g.json.total, 399 + 80 + 60); assert.equal(g.json.items[0].platform, 'FundedSky Trade');
  const s = await api('checkout', 'POST', '/api/cart/price', { items: [item('sprint', 5000, [], '')] }); assert.equal(s.status, 200, s.text); assert.equal(s.json.total, 25);
});
