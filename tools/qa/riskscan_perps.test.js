#!/usr/bin/env node
// Risk detectors on FundedSky Trade (perps) fills (lane risk-detect, risk audit items 2, 4 and 5):
//   1. riskperps.js: positions rebuilt from trade_fills; hedging across linked accounts, copy trading, group trading, very short holds,
//      doubling after losses, max size on every trade and a payout right after funding fire on synthetic fills, and stay silent on
//      ordinary independent trading.
//   2. identity.js: one person across sign-ups (normalised name + date of birth, or the document); per-trader caps count every
//      sign-up of one identity (payments.checkCaps).
//   3. The scan reads trade_fills (a hedge between two of a trader's own accounts is found by scan({ dryRun })), the severe rules
//      hold payouts by default (DEF, actSevere), a hold covers the trader's waiting payout, and the payout evidence lists the match.
//   4. A Sumsub pass that matches another sign-up waits for staff (flows.sumsubHandle) instead of verifying.
//
//   node --test tools/qa/riskscan_perps.test.js                                                     (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/riskscan_perps.test.js
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. Everything this makes is tagged
// RPT-<run> (example.invalid addresses) and removed at the end, except audit entries.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.SUMSUB_BASE;
// nothing here may reach the network (Slack alerts, Sumsub)
global.fetch = async (url) => { throw new Error('no network in this test: ' + url); };

const RP = require('../../server/riskperps');
const ID = require('../../server/identity');
const RS = require('../../server/riskscan');
const R = require('../../server/rules');

// ---------- synthetic fills ----------
const T0 = Date.UTC(2026, 11, 14, 9, 0, 0) + 137; // not on a round second
let FID = 1;
const fill = (acct, market, sd, sz, px, atMs, o = {}) => ({ id: FID++, acct_id: acct, market, side: sd, sz, px, realized: o.realized || 0, kind: o.kind || 'trade', epoch: 1, created_at: new Date(atMs).toISOString() });
// open then close one position: returns two fills
function trip(acct, market, dir, sz, px, at, heldSec, pnl) { const o = dir > 0 ? 'buy' : 'sell', c = dir > 0 ? 'sell' : 'buy'; return [fill(acct, market, o, sz, px, at), fill(acct, market, c, sz, px, at + heldSec * 1000, { realized: pnl })]; }
const ACCTS = (map) => Object.fromEntries(Object.entries(map).map(([id, [uid, start]]) => [id, { uid, fs: 'FS-' + id, start: start || 50000, rules: { lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 } } }]));
const TH = { hedge: [60, 3], copy: [3, 10, 80], group: [3, 5, 3] };
const run = (fills, accts, o = {}) => RP.crossDetect(Object.assign({ pos: RP.positions(fills), accts, th: TH, since: new Date(T0 - 3600e3) }, o));
// seeded random numbers, so a failure can be repeated
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

test('positions: open to flat, a flip, scaling in, and a close of something opened before the window is skipped', () => {
  const f = [fill(1, 'BTC-PERP', 'sell', 1, 100, T0, { kind: 'close', realized: 5 }), fill(1, 'BTC-PERP', 'buy', 1, 100, T0 + 1000), fill(1, 'BTC-PERP', 'buy', 1, 101, T0 + 2000),
    fill(1, 'BTC-PERP', 'sell', 3, 102, T0 + 5000, { realized: 3 }), fill(1, 'BTC-PERP', 'buy', 1, 99, T0 + 9000, { realized: 3 })];
  const p = RP.positions(f); assert.equal(p.length, 2);
  assert.deepEqual([p[0].dir, p[0].maxSz, p[0].open, p[0].close], [1, 2, T0 + 1000, T0 + 5000]);
  assert.deepEqual([p[1].dir, p[1].sz, p[1].open, p[1].close], [-1, 1, T0 + 5000, T0 + 9000]);
});

test('hedge: opposite positions on two of one login\'s accounts, 3 times within 60 s, fires', () => {
  const f = []; for (let i = 0; i < 3; i++) { const at = T0 + i * 3600e3; f.push(...trip(1, 'ETH-PERP', 1, 10, 3000, at, 600, 50), ...trip(2, 'ETH-PERP', -1, 10, 3000, at + 20000, 600, -55)); }
  const hits = run(f, ACCTS({ 1: [7], 2: [7] })).filter((x) => x.type === 'hedge');
  assert.equal(hits.length, 1); assert.equal(hits[0].key, 'hedge:7'); assert.equal(hits[0].n, 3); assert.deepEqual(hits[0].accts.sort(), ['FS-1', 'FS-2']);
});
test('hedge: linked by a device across two sign-ups fires and says how; unlinked traders, same side, far apart or not overlapping do not', () => {
  const pairs = (b, dir2, gap, held1) => { const f = []; for (let i = 0; i < 3; i++) { const at = T0 + i * 3600e3; f.push(...trip(1, 'SOL-PERP', 1, 100, 150, at, held1 || 900, 10), ...trip(b, 'SOL-PERP', dir2, 100, 150, at + gap, 900, -12)); } return f; };
  const A = ACCTS({ 1: [7], 3: [8] }); const dev = (a, b) => ([a, b].sort().join() === '7,8' ? ['Same device'] : []);
  const h = run(pairs(3, -1, 30000), A, { link: dev }).filter((x) => x.type === 'hedge'); assert.equal(h.length, 1); assert.equal(h[0].key, 'hedge:7-8'); assert.deepEqual(h[0].link, ['Same device']); assert.match(h[0].sum, /Same device/);
  assert.equal(run(pairs(3, -1, 30000), A).filter((x) => x.type === 'hedge').length, 0, 'unlinked traders are copy or chance, not hedging');
  assert.equal(run(pairs(3, 1, 30000), A, { link: dev }).filter((x) => x.type === 'hedge').length, 0, 'same side');
  assert.equal(run(pairs(3, -1, 61000), A, { link: dev }).filter((x) => x.type === 'hedge').length, 0, 'more than 60 s apart');
  assert.equal(run(pairs(3, -1, 30000, 10), A, { link: dev }).filter((x) => x.type === 'hedge').length, 0, 'first position closed before the second opened');
  const two = pairs(3, -1, 30000).slice(0, 8); assert.equal(run(two, A, { link: dev }).filter((x) => x.type === 'hedge').length, 0, 'only 2 times');
});

test('copy: two unlinked traders, 10 matching positions within 3 s sized alike, fires; 9 times, sizes apart or the same person do not', () => {
  const mk = (n, sz2, start2) => { const f = []; for (let i = 0; i < n; i++) { const at = T0 + i * 1800e3; f.push(...trip(1, 'BTC-PERP', i % 2 ? -1 : 1, 0.5, 90000, at, 300, 20), ...trip(2, 'BTC-PERP', i % 2 ? -1 : 1, sz2, 90000, at + 1500, 300, 20)); } return { f, A: ACCTS({ 1: [11, 50000], 2: [12, start2 || 100000] }) }; };
  let c = mk(10, 1.0); let h = run(c.f, c.A).filter((x) => x.type === 'copy'); assert.equal(h.length, 1, 'double the size on double the account is a match'); assert.equal(h[0].key, 'copy:11-12'); assert.equal(h[0].n, 10);
  c = mk(9, 1.0); assert.equal(run(c.f, c.A).filter((x) => x.type === 'copy').length, 0);
  c = mk(10, 0.4); assert.equal(run(c.f, c.A).filter((x) => x.type === 'copy').length, 0, '0.8% vs 0.36% of the account');
  c = mk(10, 1.0); assert.equal(run(c.f, c.A, { same: () => true }).filter((x) => x.type === 'copy').length, 0, 'one verified person is not copy trading');
});

test('group: 3 traders opening together 3 times fires; twice, or only 2 traders, does not', () => {
  const mk = (times, users) => { const f = []; const map = {}; for (let u = 0; u < users; u++) map[20 + u] = [100 + u];
    for (let i = 0; i < times; i++) for (let u = 0; u < users; u++) f.push(...trip(20 + u, 'XYZ-NVDA-PERP', 1, 10 + u * 7, 180, T0 + i * 7200e3 + u * 1200, 3600, 5)); return { f, A: ACCTS(map) }; };
  let g = mk(3, 3); let h = run(g.f, g.A).filter((x) => x.type === 'group'); assert.equal(h.length, 1); assert.equal(h[0].key, 'group:100-101-102'); assert.equal(h[0].n, 3);
  g = mk(2, 3); assert.equal(run(g.f, g.A).filter((x) => x.type === 'group').length, 0);
  g = mk(5, 2); assert.equal(run(g.f, g.A).filter((x) => x.type === 'group').length, 0);
  g = mk(3, 4); h = run(g.f, g.A).filter((x) => x.type === 'group'); assert.equal(h.length, 1); assert.equal(h[0].uids.length, 4);
});

const ATH = { hft: [1, 60], martingale: [3], allin: [80] };
const own = (fills, accts) => RP.acctDetect({ pos: RP.positions(fills), accts, th: ATH, since: new Date(T0 - 3600e3), levCap: R.levCap });
test('very short holds: 20 positions held under a minute fire; 19, or minutes-long holds, do not', () => {
  const mk = (n, sec) => { const f = []; for (let i = 0; i < n; i++) f.push(...trip(5, 'ETH-PERP', 1, 1, 3000, T0 + i * 600e3, sec, i % 3 ? 4 : -3)); return f; };
  const A = ACCTS({ 5: [30] });
  assert.deepEqual(own(mk(20, 20), A).map((x) => x.key), ['hft:FS-5']);
  assert.equal(own(mk(19, 20), A).length, 0); assert.equal(own(mk(25, 400), A).length, 0);
});
test('doubling after losses: 3 doublings after losing positions fire; doubling after wins does not', () => {
  const A = ACCTS({ 6: [31] }); const mk = (pnl) => { const f = []; let sz = 0.1; for (let i = 0; i < 4; i++) { f.push(...trip(6, 'BTC-PERP', 1, sz, 90000, T0 + i * 900e3, 120, pnl)); sz *= 2; } return f; };
  const h = own(mk(-100), A).filter((x) => x.type === 'martingale'); assert.equal(h.length, 1); assert.match(h[0].sum, /3 times in a row/);
  assert.equal(own(mk(100), A).filter((x) => x.type === 'martingale').length, 0);
});
test('max size on every trade: 20 positions at the leverage cap fire; half the cap does not', () => {
  const A = ACCTS({ 8: [32, 50000] }); const mk = (frac) => { const f = []; for (let i = 0; i < 20; i++) f.push(...trip(8, 'BTC-PERP', 1, 50000 * 10 * frac / 90000, 90000, T0 + i * 3600e3, 1800, 10)); return f; };
  assert.deepEqual(own(mk(0.95), A).filter((x) => x.type === 'allin').map((x) => x.key), ['allin:FS-8']);
  assert.equal(own(mk(0.5), A).filter((x) => x.type === 'allin').length, 0);
});
test('payout right after funding: most of the profit from one position fires; spread profit or an old funding does not', () => {
  const funded = T0 - 864e5; const pos = (pnls) => RP.positions(pnls.flatMap((p, i) => trip(9, 'SOL-PERP', 1, 10, 150, T0 + i * 3600e3, 600, p)));
  const P = (fundedAt) => [{ code: 'PO-T1', uid: 40, fs: 'FS-9', amount: 900, requested_at: new Date(T0 + 864e5).toISOString(), funded_at: new Date(fundedAt).toISOString() }];
  assert.equal(RP.payoutPattern(P(funded), { 'FS-9': pos([900, 50, 40]) }, [70]).length, 1);
  assert.equal(RP.payoutPattern(P(funded), { 'FS-9': pos([300, 300, 300]) }, [70]).length, 0);
  assert.equal(RP.payoutPattern(P(funded - 10 * 864e5), { 'FS-9': pos([900, 50, 40]) }, [70]).length, 0);
});

test('ordinary independent trading: 40 traders, 7 days, random markets, sizes and times: nothing fires', () => {
  const r = rng(42); const MK = ['BTC-PERP', 'ETH-PERP', 'SOL-PERP', 'XRP-PERP', 'XYZ-NVDA-PERP']; const f = []; const map = {};
  for (let u = 0; u < 40; u++) { map[200 + u] = [500 + u, [10000, 25000, 50000, 100000][u % 4]];
    let t = T0 + Math.floor(r() * 3600e3); for (let i = 0; i < 25; i++) { const m = MK[Math.floor(r() * MK.length)]; const held = 60 + Math.floor(r() * 7200); f.push(...trip(200 + u, m, r() < 0.5 ? 1 : -1, +(0.1 + r() * 5).toFixed(3), 100, t, held, (r() - 0.48) * 200)); t += held * 1000 + Math.floor(r() * 4 * 3600e3); } }
  const A = ACCTS(map); const link = (a, b) => (Math.abs(a - b) === 1 && a % 10 === 0 ? ['Same internet address'] : []);
  assert.deepEqual(run(f, A, { link }).map((x) => x.key), []);
  assert.deepEqual(own(f, A).map((x) => x.key), []);
});

// ---------- identity ----------
test('identity: names match across accents, case, punctuation and order; the document catches a respelled name', () => {
  assert.equal(ID.normName('  José  O\'Brien-Smith '), ID.normName('smith brien jose'));
  assert.equal(ID.normName('Ana María López'), ID.normName('LOPEZ ana maria'));
  const a = { name: 'Jon Smith', dob: '1990-02-03', idLast4: '7788', country: 'Canada' }, b = { name: 'John Smith', dob: '1990-02-03', idLast4: '7788', country: 'Canada' };
  assert.ok(ID.keysOf(a).some((k) => ID.keysOf(b).includes(k)), 'same document');
  assert.ok(!ID.keysOf(a).some((k) => ID.keysOf({ name: 'John Smith', dob: '1990-02-04', idLast4: '7788', country: 'Canada' }).includes(k)), 'another birthday');
  const C = ID.clusters([{ id: 1, kyc: a, kyc_status: 'verified' }, { id: 2, kyc: b, kyc_status: 'submitted' }, { id: 3, kyc: { name: 'Smith Jon', dob: '1990-02-03' }, kyc_status: 'verified' }, { id: 4, kyc: b, kyc_status: 'rejected' }]);
  assert.equal(C.of[1], C.of[2]); assert.equal(C.of[1], C.of[3]); assert.equal(C.of[4], undefined, 'a rejected check links nobody');
  assert.deepEqual(C.reason(1, 3), [ID.WHY.n]); assert.deepEqual(C.reason(2, 3), []);
});
test('defaults: the severe rules hold payouts, the others alert only', () => {
  for (const k of ['hedge', 'copy', 'group', 'payment', 'multi', 'latency']) assert.equal(RS.DEF[k].act, 'hold', k);
  for (const k of ['share', 'hft', 'martingale', 'allin', 'consistency', 'vpn', 'lev', 'oi', 'funding']) assert.equal(RS.DEF[k].act, 'alert', k);
  assert.deepEqual(RS.DEF.hedge.th, [60, 3]); assert.equal(RS.DEF.group.th.length, 3); assert.equal(RS.DEF.copy.th.length, 3);
});

// ---------- database ----------
const DBT = { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' };
const db = require('../../server/db');
const RUN = crypto.randomBytes(3).toString('hex').toUpperCase(); const USERS = [], FS = [], CODES = [];
const KV_BACK = {};
async function kvSet(k, v) { if (!(k in KV_BACK)) KV_BACK[k] = (await db.one('SELECT v FROM kv WHERE k=$1', [k])) || null; if (v === undefined) await db.q('DELETE FROM kv WHERE k=$1', [k]); else await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]); }
async function mkUser(n, kyc, st) {
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,country,kyc) VALUES($1,$2,'x','Rpt',$3,'trader','active',$4,true,'Canada',$5) RETURNING id, tid",
    [`T-RPT${RUN}${n}`, `rpt-${RUN.toLowerCase()}-${n}@example.invalid`, 'User' + n, st || 'verified', JSON.stringify(kyc || {})]); USERS.push(u.id); return u;
}
async function mkAcct(uid, n, kind, size) { const id = `FS-RPT${RUN}-${n}`; FS.push(id);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform,funded_at) VALUES($1,$2,'classic',$3::int,$4,'active',$3::int,$3::int,$3::int,$6,'FundedSky Trade',$5)", [id, uid, size, kind, kind === 'funded' ? new Date(Date.now() - 20 * 864e5) : null, size * 0.94]); return id; }
async function mkTrade(uid, fs, kind) { return (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,start_balance,balance,rules) VALUES($1,$2,$3,50000,50000,$4) RETURNING id", [uid, kind === 'funded' ? 'funded' : 'eval', fs, JSON.stringify({ lev: { btc_eth: 10 }, start: 50000 })])).id; }
async function addFill(acct, market, sd, sz, px, at, realized) { await db.q("INSERT INTO trade_fills(acct_id,market,side,px,sz,realized,kind,created_at) VALUES($1,$2,$3,$4,$5,$6,'trade',$7)", [acct, market, sd, px, sz, realized || 0, new Date(at)]); }

test('database: caps count every sign-up of one identity; another person is not counted', DBT, async () => {
  const k1 = { name: 'Jon Rpt Smith', dob: '1991-04-05', idLast4: '4321', country: 'Canada', idType: 'Passport' };
  const a = await mkUser('a', k1); const b = await mkUser('b', Object.assign({}, k1, { name: 'John R. Smith' })); const c = await mkUser('c', { name: 'Other Person', dob: '1991-04-05', idLast4: '9999', country: 'Canada' });
  await mkAcct(a.id, 1, 'evaluation', 200000); await mkAcct(a.id, 2, 'evaluation', 150000);
  const P = require('../../server/payments'); const cat = { traderCaps: { eval: 400000, funded: 200000 }, plans: [] };
  assert.deepEqual((await ID.personIds(b.id)).sort(), [a.id, b.id].sort());
  await assert.rejects(P.checkCaps(b.id, [{ plan: 'classic', size: 100000, qty: 1 }], cat), (e) => e.status === 409 && /every sign-up with your identity/.test(e.message) && /\$350,000/.test(e.message));
  await P.checkCaps(b.id, [{ plan: 'classic', size: 50000, qty: 1 }], cat);
  await P.checkCaps(c.id, [{ plan: 'classic', size: 300000, qty: 1 }], cat);
  // a rejected identity check links nobody
  await db.q("UPDATE users SET kyc_status='rejected' WHERE id=$1", [b.id]); assert.deepEqual(await ID.personIds(a.id), [a.id]);
  await db.q("UPDATE users SET kyc_status='verified' WHERE id=$1", [b.id]);
});

test('database: the scan finds a hedge on perps fills, the rule holds payouts by default, and the evidence lists it', DBT, async () => {
  const u = await mkUser('h', { name: 'Hedge Rpt Trader', dob: '1985-01-01', idLast4: '1111', country: 'Canada' });
  const ev = await mkAcct(u.id, 'H1', 'evaluation', 50000); const fu = await mkAcct(u.id, 'H2', 'funded', 50000);
  const t1 = await mkTrade(u.id, ev, 'eval'), t2 = await mkTrade(u.id, fu, 'funded');
  const base = Date.now() - 3 * 3600e3 + 377;
  for (let i = 0; i < 3; i++) { const at = base + i * 1800e3; await addFill(t1, 'ETH-PERP', 'buy', 5, 3000, at); await addFill(t2, 'ETH-PERP', 'sell', 5, 3000, at + 25000); await addFill(t1, 'ETH-PERP', 'sell', 5, 3010, at + 900e3, 50); await addFill(t2, 'ETH-PERP', 'buy', 5, 3010, at + 900e3, -50); }
  const d = await RS.scan({ dryRun: true, only: 'hedge', key: 'hedge:' + u.id }); assert.equal(d.hit, true, JSON.stringify(d));
  // a tighter window than the 25 s gap finds nothing
  assert.equal((await RS.scan({ dryRun: true, only: 'hedge', th: [10, 3], key: 'hedge:' + u.id })).hit, false);
  // what the rule does: a hedge alert holds the waiting payout, and approval stays blocked until the alert is decided
  const code = 'PO-RPT' + RUN; CODES.push(code);
  await db.q("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,1,1000,80,800,'requested')", [code, fu, u.id]);
  const key = 'hedge:' + u.id + ':rpt' + RUN; const U = { [u.id]: { id: u.id, email: 'x@example.invalid', settings: {} } };
  const rec = await RS.act({ key, id: 'RK-RPT' + RUN, type: 'hedge', uids: [u.id], accts: [ev, fu] }, RS.DEF.hedge.act, U);
  assert.deepEqual(rec.held, [code]); assert.ok(await RS.blockFor(u.id, code));
  const hold = ((await db.one("SELECT v FROM kv WHERE k='store.risk.payhold'")) || {}).v || {}; assert.equal(hold[code].auto, key);
  // the payout's evidence panel shows the hedge match, with the rule reached
  const e = await RS.evidence(code, 30); const m = e.matches.find((x) => x.type === 'hedge');
  assert.ok(m, JSON.stringify(e.matches)); assert.equal(m.count, 3); assert.equal(m.fires, true); assert.equal(e.trader.id, u.id);
  await RS.release(key, 'test', 'cleanup'); assert.equal(await RS.blockFor(u.id, code), null);
  const after = ((await db.one("SELECT v FROM kv WHERE k='store.risk.payhold'")) || {}).v || {}; assert.equal(after[code], undefined);
});

test('database: evidence lists sign-ups linked by device and identity', DBT, async () => {
  const k = { name: 'Linked Rpt Person', dob: '1979-07-07', idLast4: '2468', country: 'Canada' };
  const a = await mkUser('la', k), b = await mkUser('lb', Object.assign({}, k, { name: 'Person Linked Rpt' })), c = await mkUser('lc', { name: 'Device Rpt Friend', dob: '1970-01-01' });
  const did = crypto.randomBytes(16).toString('hex'); await kvSet('did.' + a.id, [did]); await kvSet('did.' + c.id, [did]);
  const fa = await mkAcct(a.id, 'LA', 'funded', 50000); const code = 'PO-RPL' + RUN; CODES.push(code);
  await db.q("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,1,500,80,400,'requested')", [code, fa, a.id]);
  const e = await RS.evidence(code, 30); const by = Object.fromEntries(e.links.map((l) => [l.id, l.why]));
  assert.ok((by[b.id] || []).includes(ID.WHY.n), JSON.stringify(e.links)); assert.deepEqual(by[c.id], ['Same device']); assert.equal(e.matches.length, 0);
});

test('database: actSevere turns a stored Alert Only into Hold Payouts unless staff chose Alert Only', DBT, async () => {
  await kvSet('risk.act_severe', undefined);
  await kvSet('store.risk.detectors', { hedge: { on: true, th: [5, 3], sev: 'high', act: 'alert' }, copy: { on: true, th: [3, 10], sev: 'high', act: 'alert' }, payment: { on: true, th: [2], sev: 'high', act: 'pause' }, share: { on: true, th: [2], sev: 'medium', act: 'alert' } });
  const aud = await db.one("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'ui.risk.detection_rule_changed','Copy Trading Between Traders · Alert Only','{}') RETURNING id");
  try {
    const r = await RS.actSevere(); assert.deepEqual(r.set, ['hedge']); assert.deepEqual(r.kept, ['copy']);
    const st = ((await db.one("SELECT v FROM kv WHERE k='store.risk.detectors'")) || {}).v;
    assert.equal(st.hedge.act, 'hold'); assert.deepEqual(st.hedge.th, [5, 3], 'thresholds kept'); assert.equal(st.copy.act, 'alert'); assert.equal(st.payment.act, 'pause'); assert.equal(st.share.act, 'alert');
    assert.equal(await RS.actSevere(), null, 'once only');
  } finally { await db.q('DELETE FROM audit WHERE id=$1', [aud.id]); }
});

test('database: a Sumsub pass matching another sign-up waits for staff; one with no match verifies', DBT, async () => {
  const F = require('../../server/flows'); const k = { name: 'Sumsub Rpt Twin', dob: '1988-08-08', idLast4: '1357', country: 'Canada' };
  await mkUser('sa', k, 'verified'); const b = await mkUser('sb', Object.assign({}, k, { name: 'TWIN sumsub rpt' }), 'submitted'); const c = await mkUser('sc', { name: 'Sumsub Rpt Single', dob: '1960-06-06' }, 'submitted');
  const ev = (uid) => ({ type: 'applicantReviewed', externalUserId: 'fs-' + uid, applicantId: 'app-rpt-' + uid, createdAtMs: new Date().toISOString().replace('T', ' ').slice(0, 23), reviewResult: { reviewAnswer: 'GREEN' } });
  const r1 = await F.sumsubHandle(ev(b.id), {}); const u1 = await db.one('SELECT kyc_status, kyc FROM users WHERE id=$1', [b.id]);
  assert.equal(u1.kyc_status, 'submitted', JSON.stringify(r1)); assert.ok(u1.kyc.dup && u1.kyc.dup.with.length === 1, JSON.stringify(u1.kyc));
  await F.sumsubHandle(ev(c.id), {}); assert.equal((await db.one('SELECT kyc_status FROM users WHERE id=$1', [c.id])).kyc_status, 'verified');
});

test.after(async () => {
  if (!DB_OK) return;
  try {
    const hold = ((await db.one("SELECT v FROM kv WHERE k='store.risk.payhold'")) || {}).v || {}; const left = CODES.filter((c) => hold[c]);
    if (left.length) await db.q("UPDATE kv SET v = v - $1::text[] WHERE k='store.risk.payhold'", [left]);
    await db.q("UPDATE kv SET v = v - $1::text[] WHERE k='risk.auto'", [Object.keys(((await db.one("SELECT v FROM kv WHERE k='risk.auto'")) || {}).v || {}).filter((x) => x.includes(':rpt' + RUN))]);
    await db.q('DELETE FROM payouts WHERE code = ANY($1)', [CODES]);
    await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FS]);
    await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FS]);
    for (const t of ['notifications', 'points_log', 'sessions']) await db.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [USERS]).catch(() => {});
    await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
    for (const [k, v] of Object.entries(KV_BACK)) { if (v) await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v.v)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]); }
  } catch (e) { console.error('cleanup', e.message); }
  try { await db.end(); } catch (e) { /* no database */ }
});
