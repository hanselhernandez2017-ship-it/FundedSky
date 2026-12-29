#!/usr/bin/env node
// Tests for the SkyX Copy Trading fan-out (server/trade/copyfan.js; capture in server/trade/api.js; the external engine's path through
// server/pte/tradeapi.js). Pure sizing and wording first; then our engine on the lane's database with a fake price feed (the engine
// tests' FakeFeed) and the real copygroups.js; then the external engine in-process (the fake engine, tools/dev/pte-fake, on a free
// 127.0.0.1 port, as pte_tpsl.test.js does); last, the capture through the lane server's own routes (HTTP, when FS_PORT answers).
//
//   bash tools/dev/lane.sh down copy-fan    (parts 2 and 3 use the database only; a running lane server's own fan-out shares it)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_copy_fan node --test --test-concurrency=1 tools/qa/trade_copy_fanout.test.js
//   bash tools/dev/lane.sh up copy-fan && FS_PORT=8161 DATABASE_URL=... node --test --test-name-pattern=http tools/qa/trade_copy_fanout.test.js
//
// It makes its own users, sessions and accounts and removes them at the end. Nothing here reaches fundedsky.com or a real engine.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const FAN = require('../../server/trade/copyfan');
const R = require('../../server/rules');
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => 'qa' + crypto.randomBytes(8).toString('hex');

// ---------- part 1: pure ----------
test('copiedOf: only the copied part of the open position, capped, same direction', () => {
  const c = (s) => ({ s, copied: true }); const m = (s) => ({ s, copied: false });
  assert.equal(FAN.copiedOf(0, [c(1)]), 0, 'flat');
  near(FAN.copiedOf(2, [c(2)]), 2);
  near(FAN.copiedOf(3, [m(1), c(2)]), 2);
  near(FAN.copiedOf(3, [c(2), m(1)]), 2);
  near(FAN.copiedOf(1, [m(-2), c(2), m(1)]), 1);
  near(FAN.copiedOf(1.5, [c(-0.5), c(2)]), 1.5);
  near(FAN.copiedOf(-1, [c(-3), m(2)]), -1);
  assert.equal(FAN.copiedOf(2, [m(2), c(-1), c(1)]), 0, 'copies before the position last opened do not count');
  assert.equal(FAN.copiedOf(-1, [m(-1)]), 0);
  near(FAN.copiedOf(2, [c(5)]), 2);
});
test('sizeFor: scale, rounding down to the step, closing part proportional to the copied position, flips', () => {
  let s = FAN.sizeFor({ L0: 0, dirn: 1, qty: 1, cp: 0, scale: 2, step: 0.001 }); assert.deepEqual([s.fc, s.fo, s.size, s.ro], [0, 2, 2, false]);
  s = FAN.sizeFor({ L0: 0, dirn: 1, qty: 0.003, cp: 0, scale: 0.2, step: 0.001 }); assert.equal(s.size, 0); assert.equal(s.small, true, '0.0006 is below one step');
  s = FAN.sizeFor({ L0: 0, dirn: 1, qty: 0.0037, cp: 0, scale: 0.5, step: 0.001 }); assert.equal(s.fo, 0.001, '0.00185 rounds down');
  s = FAN.sizeFor({ L0: 0, dirn: 1, qty: 1, cp: 0, scale: 0.5, step: 1, min: 1 }); assert.equal(s.size, 0); assert.equal(s.small, true, 'below the minimum size');
  s = FAN.sizeFor({ L0: 2, dirn: -1, qty: 1, cp: 3, scale: 2, step: 0.001 }); assert.deepEqual([s.fc, s.fo, s.ro], [1.5, 0, true], 'half the leader closes half the copied position');
  s = FAN.sizeFor({ L0: 2, dirn: -1, qty: 2, cp: 3.3, scale: 2, step: 0.001 }); assert.equal(s.fc, 3.3, 'a full close closes all of the copied position');
  s = FAN.sizeFor({ L0: 2, dirn: -1, qty: 3, cp: 4, scale: 2, step: 0.001 }); assert.deepEqual([s.fc, s.fo, s.size, s.ro], [4, 2, 6, false], 'a flip: close the copied position, open the new side');
  s = FAN.sizeFor({ L0: 2, dirn: -1, qty: 1, cp: 0, scale: 2, step: 0.001 }); assert.deepEqual([s.fc, s.fo, s.size], [0, 0, 0], 'nothing copied to close');
  s = FAN.sizeFor({ L0: 0, dirn: 1, qty: 1, cp: 0, scale: 2, step: 0.001, reduceOnly: true }); assert.equal(s.size, 0, 'a reduce-only order never opens');
  s = FAN.sizeFor({ L0: -1, dirn: -1, qty: 1, cp: -2, scale: 2, step: 0.01 }); assert.deepEqual([s.fc, s.fo], [0, 2], 'adding to the same side');
  assert.equal(FAN.floorStep(0.2999, 0.01), 0.29); assert.equal(FAN.floorStep(0.29999999999, 0.01), 0.3, 'float noise is not a step'); assert.equal(FAN.floorStep(0.3, 0.1), 0.3); assert.equal(FAN.floorStep(5, 1), 5);
});
test('reasonOf: trader wording with a stable code, never the engine text; failures say they are not retried', () => {
  const { HttpError } = require('../../server/util');
  const e = (m, st) => new HttpError(st || 409, m); const ctx = { label: 'BTC-USD', sym: 'BTC', sz: 0.25, step: 0.001 };
  const cases = [['Not enough margin: this order needs $2,500.00 and you have $10.00 available.', 'margin', /^Not enough margin for 0\.25 BTC\./],
    ['The smallest order is $10 of value.', 'too_small', /below BTC-USD's minimum size/], ['A position in BTC-USD can be at most 5 (about $500), 1% of its open interest.', 'open_interest', /open interest limit for BTC-USD/],
    ['A position can be at most $5,000,000 of value.', 'position_limit', /maximum position in BTC-USD/], ['New trades are locked by your Personal Daily Loss Limit until 00:00 UTC.', 'risk_settings', /daily loss limit reached/],
    ['Trading is paused while your payout P-1 is reviewed.', 'payout', /payout request/], ['This market is no longer offered. You can still close your position.', 'market_not_offered', /isn't offered/],
    ['This market is in close-only mode. You can close or reduce positions and cancel orders, but not add to them.', 'close_only', /close-only/], ['This market is halted. You can cancel orders, but no orders can be placed or filled until it reopens.', 'market_paused', /isn't trading right now/],
    ['This account is paused. You can close positions and cancel orders, but not open new ones.', 'inactive', /\(paused\)/], ['This account broke a rule: Max loss. It can no longer trade.', 'inactive', /\(breached\)/],
    ['Leverage for BTC-USD can be 1× to 5× on this account.', 'rule', /leverage/], ['You can have at most 50 open orders.', 'rule', /too many open orders/],
    ['Some brand-new sentence from the engine.', 'skipped', /couldn't take this order/]];
  for (const [m, code, re] of cases) { const r = FAN.reasonOf(e(m), ctx); assert.equal(r.code, code, m); assert.match(r.reason, re, m); assert.ok(!r.reason.includes(m), 'not the engine text: ' + m); assert.match(r.reason, /It won't be placed later\.$/); assert.equal(r.status, 'skipped'); }
  const f = FAN.reasonOf(new Error('ECONNRESET')); assert.equal(f.status, 'failed'); assert.equal(f.code, 'failed'); assert.match(f.reason, /It won't be retried/);
  assert.equal(FAN.reasonOf(e('Trading on this account is not available right now. Try again in a moment.', 503)).status, 'failed');
  assert.equal(FAN.reasonOf(e('That order is already cancelled.')).status, 'noop');
  const a = FAN.cidFor(1, 2, 3, 1); assert.match(a, /^cp_[0-9a-f]{30}$/); assert.equal(a, FAN.cidFor(1, 2, 3, 1), 'fixed: a retry is the same order'); assert.notEqual(a, FAN.cidFor(1, 2, 3, 2), 'a new Practice epoch is a new id');
  assert.equal(FAN.symOf('XYZ-AAPL-PERP'), 'AAPL'); assert.equal(FAN.symOf('BTC-PERP'), 'BTC');
});

// ---------- part 2: our engine on the database ----------
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 20, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  setBook(id, bids, asks) { this.B.set(id, { bids, asks, t: Date.now() }); const q = this.Q.get(id) || {}; this.set(id, { bid: bids[0][0], ask: asks[0][0], mid: q.mid || (bids[0][0] + asks[0][0]) / 2 }); }
  instrument(id) { return this.I.get(id) || null; } list() { return [...this.I.values()]; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const ladder = (px, step, sz, n, dir) => Array.from({ length: n }, (_, i) => [+(px + dir * i * step).toFixed(6), sz]);
const CFG = { startBalance: 10000, takerBps: 5, makerBps: 2, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000, execDelayMs: 0 };
const RULES = (start) => ({ v: 1, mode: 'perps', kind: 'eval', start, target: start * 0.08, dll: start * 0.05, maxLoss: start * 0.1, ddType: 'static', dllMode: 'breach', lev: Object.assign({}, R.PERPS_LEV), top10: R.PERPS_TOP10.slice(), oiPct: 1, lines: { max: start * 0.9, target: start * 1.08 } });
let db, CG, E, F, fan; const USERS = [];
// the Copy Trading launch switch (server/trade/copyswitch.js, kv trade.copy): on for these tests ('all'), put back as it was at the end
const SW = require('../../server/trade/copyswitch'); let SW_WAS;
async function setSwitch(mode) { await db.q("INSERT INTO kv(k,v) VALUES('trade.copy',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ mode })]); SW.clear(); } const NOTES = []; const AUD = []; const TOASTS = []; const LOGS = [];
const MINE = async () => (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [USERS])).map((r) => r.id);
function prices() {
  F.set('BTC-PERP', { mid: 100, mark: 100, oracle: 100, oi: 1e6, halted: false, haltWhy: '' }); F.setBook('BTC-PERP', ladder(99.9, 0.1, 50, 30, -1), ladder(100.1, 0.1, 50, 30, 1));
  F.set('ETH-PERP', { mid: 50, mark: 50, oracle: 50, oi: 1e6, halted: false, haltWhy: '' }); F.setBook('ETH-PERP', ladder(49.95, 0.05, 100, 20, -1), ladder(50.05, 0.05, 100, 20, 1));
}
async function user() {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','QA','trader') RETURNING id", ['QA-CF-' + tag, `qa-cf-${tag}@example.test`]); USERS.push(u.id); return u.id;
}
// a prop account of this user (eval / funded), start balance, engine
async function acct(uid, start, o) {
  const x = Object.assign({ kind: 'eval', engine: 'fs', ext: null }, o || {});
  const fs = `FS-${Math.round(start / 1000)}K-Q${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,sim,engine) VALUES($1,$2,'classic',$3::numeric,$4,'active',$3::numeric,$3::numeric,$3::numeric,$3::numeric*0.9,'{}',$5)",
    [fs, uid, start, x.kind === 'funded' ? 'funded' : 'evaluation', x.engine]);
  return db.one('INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,engine,ext_id) VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8) RETURNING *', [uid, x.kind, fs, 'active', start, RULES(start), x.engine, x.ext]);
}
const rowOf = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
// a group: leader + followers by start balance -> { uid, L, F: [rows], g }
async function setup(leaderStart, followerStarts, o) {
  const uid = await user(); const L = await acct(uid, leaderStart, o); const Fs = []; for (const s of followerStarts) Fs.push(await acct(uid, s, o));
  const g = await CG.create(uid, { leader: L.id, followers: Fs.map((f) => f.id), consent: true });
  await fan.loadLeaders(); return { uid, L, F: Fs, g };
}
const pos = async (id, m) => { const p = await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1 AND market=$2', [id, m || 'BTC-PERP']); return p ? +p.sz : 0; };
const results = (actionId) => db.all('SELECT * FROM copy_results WHERE action_id=$1 ORDER BY follower_acct', [actionId]);
const lastAction = async (leader, kind) => db.one('SELECT * FROM copy_actions WHERE leader_acct=$1 AND ($2::text IS NULL OR kind=$2) ORDER BY id DESC LIMIT 1', [leader, kind || null]);
// the leader's own call through the capture, as api.js does it, then wait for the fan-out
// settle: the leader's answer is saved ('ready') after it is sent, then the group is kicked; wait for that before draining (a busy
// database can take longer than a fixed sleep, and drain() returns at once while nothing is queued yet)
async function settle(L, since) {
  for (let i = 0; i < 200 && (await db.one("SELECT 1 FROM copy_actions WHERE leader_acct=$1 AND id > $2 AND state='intent'", [L.id, since])); i++) await sleep(10);
  await sleep(5); await fan.drain();
}
const maxAct = async () => +(await db.one('SELECT COALESCE(max(id), 0) AS n FROM copy_actions')).n;
async function lead(kind, L, body, call) { const since = await maxAct(); const r = await fan.wrap(kind, await rowOf(L.id), body, call); await settle(L, since); return r; }
const order = (L, b) => { const body = Object.assign({ cid: cid(), market: 'BTC-PERP', type: 'market' }, b); return lead('order', L, body, () => E.placeOrder(L.id, body)); };
const T2 = DB_OK ? test : test.skip;

test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db');
  await require('../../server/migrate').copySchema();
  CG = require('../../server/trade/copygroups');
  SW_WAS = await db.one("SELECT v FROM kv WHERE k='trade.copy'"); await setSwitch('all');
  const ENG = require('../../server/trade/engine');
  F = new FakeFeed(); F.add('BTC-PERP', { szDec: 3 }); F.add('ETH-PERP', { szDec: 2, hlMaxLev: 10, maxLev: 10 }); prices();
  E = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
  fan = FAN.create({ db: () => db, eng: () => E, feed: () => F, groups: () => CG, pte: () => PTE.api, pteMarket: () => PTE.market,
    notify: async (uid, title, body) => { NOTES.push({ uid, title, body }); }, audit: async (actor, action, target, meta) => { AUD.push({ action, target, meta }); },
    staleMs: 60000, intentMs: 3000, bellMs: 400, log: (m) => LOGS.push(m) });
  fan.bus.on('copy', (ev) => TOASTS.push(ev));
  // the stop hook, as start() registers it (start() itself is not used: its sweeper would pick up other groups on this database)
  CG.onStop((ev) => fan.stopQueue(ev));
});
test.after(async () => {
  if (DB_OK) {
    if (SW_WAS) await db.q("UPDATE kv SET v=$1 WHERE k='trade.copy'", [JSON.stringify(SW_WAS.v)]).catch(() => {}); else await db.q("DELETE FROM kv WHERE k='trade.copy'").catch(() => {});
    SW.clear();
    const G = await db.all('SELECT id FROM copy_groups WHERE user_id = ANY($1)', [USERS]);
    const A = await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM audit WHERE target = ANY($1::text[])', [G.map((g) => 'CG' + g.id).concat(A.map((a) => 'T' + a.id))]).catch(() => {});
    await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
    await db.end().catch(() => {});
  }
  if (PTE.fake) PTE.fake.stop();
});

T2('market order: followers copy what filled x scale, rounded down; results, latency, copy ids, copy_fills and one toast', async () => {
  prices(); const S = await setup(50000, [100000, 25000, 10000]); TOASTS.length = 0;
  await order(S.L, { side: 'buy', sz: 1 });
  const act = await lastAction(S.L.id, 'order'); assert.equal(act.state, 'done'); assert.equal(+act.payload.res.filled, 1); assert.equal(+act.payload.res.psz, 0);
  const rs = await results(act.id); assert.equal(rs.length, 3);
  for (const [f, want] of [[S.F[0], 2], [S.F[1], 0.5], [S.F[2], 0.2]]) {
    const r = rs.find((x) => +x.follower_acct === f.id); assert.equal(r.status, 'done'); assert.equal(r.code, 'filled'); near(+r.size, want); near(+r.filled, want); assert.ok(r.avg_px > 0);
    assert.match(r.reason, /^Filled /); assert.ok(r.latency_ms >= 0); assert.match(r.follower_cid, /^cp_[0-9a-f]{30}$/); near(await pos(f.id), want);
    const o = await db.one('SELECT cid FROM trade_orders WHERE id=$1', [r.follower_order_id]); assert.equal(o.cid, r.follower_cid);
    const cf = await db.all('SELECT * FROM copy_fills WHERE acct_id=$1', [f.id]); assert.equal(cf.length >= 1, true); assert.equal(+cf[0].action_id, +act.id); assert.equal(+cf[0].leader_acct, S.L.id);
  }
  assert.equal(TOASTS.length, 1); assert.equal(TOASTS[0].text, 'Copied 3'); assert.equal(TOASTS[0].acct, S.L.id);
  // 0.2033 BTC: the 25K copies 0.10165 rounded down to 0.101 ($10.10); the 10K's 0.04066 -> 0.040 is under the $10 minimum (Too Small)
  TOASTS.length = 0; NOTES.length = 0;
  await order(S.L, { side: 'buy', sz: 0.2033 });
  const a2 = await lastAction(S.L.id, 'order'); const r2 = await results(a2.id);
  const small = r2.find((x) => +x.follower_acct === S.F[2].id); assert.equal(small.status, 'skipped'); assert.equal(small.code, 'too_small'); assert.match(small.reason, /below BTC-USD's minimum size/);
  near(+r2.find((x) => +x.follower_acct === S.F[1].id).filled, 0.101); near(+r2.find((x) => +x.follower_acct === S.F[0].id).filled, 0.406);
  // under one size step on the 10K: no order at all
  await order(S.L, { side: 'buy', sz: 0.104 }); const a3 = await lastAction(S.L.id, 'order');
  assert.equal((await results(a3.id)).find((x) => +x.follower_acct === S.F[2].id).code, 'too_small');
  assert.equal(TOASTS[0].text, 'Copied 2 · Skipped 1'); assert.equal(NOTES.length, 1, 'skip + notify: one bell'); assert.match(NOTES[0].title, /Copy Trading: Copy Skipped/); assert.match(NOTES[0].body, /Copied to 2 of 3 accounts/);
  assert.ok(AUD.some((x) => x.action === 'trade.copy.skipped' && x.target === 'T' + S.F[2].id && x.meta.code === 'too_small'));
  // a browser can never send a 'cp_' id (api.js); the leader is answered with its own result, unchanged
});

T2('closes: proportional to the copied position only; a manual position on the follower is never touched; full close', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 2 }); near(await pos(f.id), 4);
  // a manual trade on the follower (never copied back)
  const before = await db.one('SELECT count(*)::int n FROM copy_actions WHERE group_id=$1', [S.g.id]);
  await fan.wrap('order', await rowOf(f.id), { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 }, () => E.placeOrder(f.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 }));
  await fan.drain(); near(await pos(f.id), 5); assert.equal((await db.one('SELECT count(*)::int n FROM copy_actions WHERE group_id=$1', [S.g.id])).n, before.n, 'a follower is never copied back');
  // the leader closes half (a reduce-only order): half of the copied 4 closes, the manual 1 stays
  await order(S.L, { side: 'sell', sz: 1, reduceOnly: true }); near(await pos(S.L.id), 1); near(await pos(f.id), 3);
  // the leader closes the rest (Close): the copied 2 close, the manual 1 stays
  const c = cid(); await lead('close', S.L, { market: 'BTC-PERP', cid: c }, () => E.closePosition(S.L.id, 'BTC-PERP', c));
  near(await pos(S.L.id), 0); near(await pos(f.id), 1);
  const act = await lastAction(S.L.id, 'close'); const r = (await results(act.id))[0]; assert.equal(r.status, 'done'); near(+r.filled, 2);
  // a close with nothing copied left: no order, Nothing To Copy, no toast and no bell
  TOASTS.length = 0; NOTES.length = 0; await order(S.L, { side: 'buy', sz: 1 }); await order(S.L, { side: 'sell', sz: 1, reduceOnly: true });
  near(await pos(f.id), 1, 1e-9);
});

T2('flip: the follower closes its copied position and opens the new side; a refused new side still closes (Close Only Copied)', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 2);
  await order(S.L, { side: 'sell', sz: 3 }); near(await pos(S.L.id), -2); near(await pos(f.id), -4);
  await order(S.L, { side: 'buy', sz: 2, reduceOnly: true }); near(await pos(f.id), 0);
  // the new side cannot open on a follower without the margin (Practice, 10K start: scale 0.2, almost no money left):
  // only the closing part goes, never the opposite of the leader
  const p = await E.ensurePractice(S.uid); await CG.addMember(S.uid, S.g.id, p.id, { consent: true });
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(p.id), 0.2);
  await db.q('UPDATE trade_accounts SET balance=1 WHERE id=$1', [p.id]); await E.refresh(p.id);
  await order(S.L, { side: 'sell', sz: 3 }); near(await pos(f.id), -4);
  const act = await lastAction(S.L.id, 'order'); const r = (await results(act.id)).find((x) => +x.follower_acct === p.id);
  assert.equal(r.status, 'partial'); assert.equal(r.code, 'close_part'); assert.match(r.reason, /Only the closing part was copied/); assert.match(r.reason, /Not enough margin/); near(await pos(p.id), 0);
  assert.match(r.follower_cid, /^cp_[0-9a-f]{30}$/); assert.ok((await db.one("SELECT 1 FROM trade_orders WHERE acct_id=$1 AND cid=$2", [p.id, r.follower_cid + '-c'])), 'the retry is <cid>-c');
  assert.ok(!/margin:|\$\d/.test(r.reason.split('.')[0]), 'trader words only');
});

T2('limit orders copy the price; modify and cancel follow; Cancel All cancels copied orders only; ordering is kept', async () => {
  prices(); const S = await setup(50000, [100000, 25000]); const [f1, f2] = S.F;
  const body = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 95, tp: 110, sl: 90 };
  const r = await lead('order', S.L, body, () => E.placeOrder(S.L.id, body));
  const act = await lastAction(S.L.id, 'order'); const rs = await results(act.id);
  for (const [f, sz] of [[f1, 2], [f2, 0.5]]) {
    const x = rs.find((y) => +y.follower_acct === f.id); assert.equal(x.status, 'resting'); assert.equal(x.code, 'resting'); assert.match(x.reason, /waiting to fill/);
    const o = await db.one('SELECT * FROM trade_orders WHERE id=$1', [x.follower_order_id]); near(+o.px, 95); near(+o.sz, sz); assert.equal(o.status, 'open');
    const legs = await db.all('SELECT type, trigger_px, cid FROM trade_orders WHERE parent_id=$1 ORDER BY type', [o.id]); assert.deepEqual(legs.map((l) => [l.type, +l.trigger_px]), [['sl', 90], ['tp', 110]]);
    assert.ok(legs.every((l) => l.cid.startsWith(x.follower_cid + '~')), 'legs carry the copy id');
  }
  // a manual resting order on a follower (never touched)
  const man = await E.placeOrder(f1.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 80 });
  // three leader changes in a row without waiting: move, resize, cancel -> applied in that order on every follower
  const id = String(r.order.id); const since = await maxAct();
  await fan.wrap('modify', await rowOf(S.L.id), { orderId: id, price: 96 }, () => E.modifyOrder(S.L.id, id, { px: 96 }));
  await fan.wrap('modify', await rowOf(S.L.id), { orderId: id, size: 2 }, () => E.modifyOrder(S.L.id, id, { sz: 2 }));
  let o1 = await db.one('SELECT * FROM trade_orders WHERE id=$1', [rs.find((y) => +y.follower_acct === f1.id).follower_order_id]);
  await settle(S.L, since);
  o1 = await db.one('SELECT * FROM trade_orders WHERE id=$1', [o1.id]); near(+o1.px, 96); near(+o1.sz, 4, 1e-9);
  const o2 = await db.one('SELECT * FROM trade_orders WHERE id=$1', [rs.find((y) => +y.follower_acct === f2.id).follower_order_id]); near(+o2.px, 96); near(+o2.sz, 1);
  const mods = await db.all("SELECT id FROM copy_actions WHERE leader_acct=$1 AND kind='modify' ORDER BY id", [S.L.id]); assert.equal(mods.length, 2);
  for (const m of mods) assert.ok((await results(m.id)).every((x) => x.status === 'done'));
  await lead('cancel', S.L, { id }, () => E.cancel(S.L.id, id));
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [o1.id])).status, 'cancelled');
  // Cancel All: copied orders go, the manual one stays
  const b2 = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 94 }; await lead('order', S.L, b2, () => E.placeOrder(S.L.id, b2));
  await lead('cancel_all', S.L, { market: null }, () => E.cancelAll(S.L.id, null));
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') AND cid LIKE 'cp\\_%'", [f1.id])).n, 0);
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [man.order.id])).status, 'open', 'the manual order stays');
});

T2('chase orders are copied as chase orders: each follower rests at the best bid and follows the book itself; cancel follows; market slippage is copied', async () => {
  prices(); const S = await setup(50000, [100000, 25000]); const [f1, f2] = S.F;
  const body = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'chase', sz: 1, chase: { maxPct: 2, ttlSec: 120 } };
  const r = await lead('order', S.L, body, () => E.placeOrder(S.L.id, body));
  near(+r.order.px, 99.9); assert.equal(r.order.chase.maxPct, 2);
  const act = await lastAction(S.L.id, 'order'); const rs = await results(act.id);
  const fo = {};
  for (const [f, sz] of [[f1, 2], [f2, 0.5]]) {
    const x = rs.find((y) => +y.follower_acct === f.id); assert.equal(x.status, 'resting', JSON.stringify(x));
    const o = await db.one('SELECT * FROM trade_orders WHERE id=$1', [x.follower_order_id]); fo[f.id] = o.id;
    near(+o.px, 99.9); near(+o.sz, sz); assert.equal(o.type, 'limit'); assert.equal(+o.chase.max, 2); assert.equal(+o.chase.ttl, 120); assert.ok(o.cid.startsWith('cp_'));
  }
  // the book moves up: the engine moves every chase (leader and followers) on its own; nothing new is copied
  const before = await maxAct();
  F.set('BTC-PERP', { mid: 100.5 }); F.setBook('BTC-PERP', ladder(100.4, 0.1, 50, 30, -1), ladder(100.6, 0.1, 50, 30, 1)); await E.processMarket('BTC-PERP');
  near(+(await db.one('SELECT px FROM trade_orders WHERE id=$1', [r.order.id])).px, 100.4);
  for (const f of [f1, f2]) near(+(await db.one('SELECT px FROM trade_orders WHERE id=$1', [fo[f.id]])).px, 100.4);
  assert.equal(await maxAct(), before, 'engine moves are not copy actions');
  await lead('cancel', S.L, { id: String(r.order.id) }, () => E.cancel(S.L.id, String(r.order.id)));
  for (const f of [f1, f2]) assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [fo[f.id]])).status, 'cancelled');
  // a market order's own max slippage goes to the followers too: 0.15% holds the walk to the first ask level (50 at 100.6, mid 100.5)
  prices(); const m = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 10, slip: 0.15 };
  await lead('order', S.L, m, () => E.placeOrder(S.L.id, m));
  const ma = await lastAction(S.L.id, 'order'); assert.equal(+ma.payload.slip, 0.15);
  for (const x of await results(ma.id)) assert.equal(x.status, 'done', JSON.stringify(x));
  near(await pos(f1.id), 20); near(await pos(f2.id), 5);
});

T2('TP/SL on the position and leverage are copied; a follower with nothing copied is left alone', async () => {
  prices(); const S = await setup(50000, [100000, 25000]); const [f1, f2] = S.F;
  await order(S.L, { side: 'buy', sz: 1 });
  // f2 closes its copy by hand: nothing copied left there
  await E.closePosition(f2.id, 'BTC-PERP', cid());
  await lead('tpsl', S.L, { market: 'BTC-PERP', tp: 120, sl: 85 }, () => E.setPositionTpSl(S.L.id, 'BTC-PERP', { tp: 120, sl: 85 }));
  const legs = await db.all("SELECT type, trigger_px FROM trade_orders WHERE acct_id=$1 AND type IN ('tp','sl') AND status='open' ORDER BY type", [f1.id]);
  assert.deepEqual(legs.map((l) => [l.type, +l.trigger_px]), [['sl', 85], ['tp', 120]]);
  const act = await lastAction(S.L.id, 'tpsl'); const rs = await results(act.id);
  assert.equal(rs.find((x) => +x.follower_acct === f1.id).status, 'done'); assert.equal(rs.find((x) => +x.follower_acct === f2.id).status, 'noop');
  await lead('leverage', S.L, { market: 'ETH-PERP', lev: 3 }, () => E.setLeverage(S.L.id, 'ETH-PERP', 3));
  assert.equal(((await rowOf(f1.id)).lev || {})['ETH-PERP'], 3);
});

T2('skip reasons: margin, paused, payout and breached followers; closes still go through; merged bells', async (t) => {
  prices(); const S = await setup(50000, [50000, 50000, 50000]); const [fb, fc, fd] = S.F; NOTES.length = 0;
  const fa = await E.ensurePractice(S.uid); await CG.addMember(S.uid, S.g.id, fa.id, { consent: true });
  await order(S.L, { side: 'buy', sz: 1 });
  await db.q('UPDATE trade_accounts SET balance=1 WHERE id=$1', [fa.id]); await E.refresh(fa.id);
  await db.q("UPDATE trade_accounts SET status='paused', closed_reason='Paused by FundedSky' WHERE id=$1", [fb.id]);
  await db.q("UPDATE trade_accounts SET pay_lock='P-QA1' WHERE id=$1", [fc.id]);
  await db.q("UPDATE trade_accounts SET status='breached', closed_reason='Max loss' WHERE id=$1", [fd.id]);
  await order(S.L, { side: 'buy', sz: 1 });
  let act = await lastAction(S.L.id, 'order'); let rs = await results(act.id); const by = (f) => rs.find((x) => +x.follower_acct === f.id);
  assert.deepEqual([by(fa).code, by(fb).code, by(fc).code, by(fd).code], ['margin', 'inactive', 'payout', 'inactive']);
  assert.match(by(fb).reason, /can't trade \(paused\)/); assert.match(by(fd).reason, /can't trade \(breached\)/);
  const m = await CG.roleOf(fd.id); assert.equal(m.on, false); assert.match(m.offReason, /breached a rule/);
  assert.ok(NOTES.some((n) => n.title === 'Copy Trading: Copies Skipped'), 'one bell for the action'); assert.ok(NOTES.some((n) => n.title === 'Account Stopped Copying'));
  // a reduce on the leader: the paused and payout-locked followers still close their copied part
  await order(S.L, { side: 'sell', sz: 1, reduceOnly: true });
  act = await lastAction(S.L.id, 'order'); rs = await results(act.id);
  assert.equal(by(fb).status, 'done'); assert.equal(by(fc).status, 'done'); near(await pos(fb.id), 0.5); near(await pos(fc.id), 0.5);
  // more skips within the bell window are merged into one later bell. The window (bellMs 400) is timed from the last bell: let it pass,
  // then one skip opens a new window with its own bell, and the next skip inside it is merged (the test no longer depends on how long
  // the orders above took)
  await sleep(450); await order(S.L, { side: 'buy', sz: 1 }); const n0 = NOTES.length; const t0 = Date.now();
  await order(S.L, { side: 'buy', sz: 1 });
  if (Date.now() - t0 < 350) { assert.equal(NOTES.length, n0, 'no new bell inside the window'); await sleep(600); assert.equal(NOTES.length, n0 + 1); assert.match(NOTES[NOTES.length - 1].body, /more copies were skipped/); }
  else t.diagnostic('a copied order took longer than the bell window here; the merge was not checked');
});

T2('group-wide open interest: the combined position of the group stays within each follower\'s cap', async () => {
  prices(); F.set('ETH-PERP', { oi: 500 }); const S = await setup(50000, [100000, 25000]);
  // cap per account: 1% of 500 = 5 ETH. Leader 2 + 100K copy 4 = 6 > 5 -> skipped; 25K copy 1 -> 3 total
  const body = { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'market', sz: 2 }; await lead('order', S.L, body, () => E.placeOrder(S.L.id, body));
  const act = await lastAction(S.L.id, 'order'); const rs = await results(act.id);
  const big = rs.find((x) => +x.follower_acct === S.F[0].id); assert.equal(big.status, 'skipped'); assert.equal(big.code, 'open_interest'); assert.match(big.reason, /across this Copy Trading group/);
  assert.equal(rs.find((x) => +x.follower_acct === S.F[1].id).status, 'done'); near(await pos(S.F[1].id, 'ETH-PERP'), 1); near(await pos(S.F[0].id, 'ETH-PERP'), 0);
  prices();
});

T2('idempotent: a retried leader request is one action; a lost result is never placed twice', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  const body = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 };
  await lead('order', S.L, body, () => E.placeOrder(S.L.id, body)); const again = await lead('order', S.L, body, () => E.placeOrder(S.L.id, body));
  assert.equal(again.dup, true); assert.equal((await db.one("SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1 AND leader_cid=$2", [S.L.id, body.cid])).n, 1); near(await pos(f.id), 2);
  // a crash after the follower's order, before its result was saved: the same cid answers with the first order
  const act = await lastAction(S.L.id, 'order'); await db.q('DELETE FROM copy_results WHERE action_id=$1', [act.id]); await db.q("UPDATE copy_actions SET state='ready' WHERE id=$1", [act.id]);
  await fan.kick(act.group_id); await fan.drain();
  near(await pos(f.id), 2, 1e-9); assert.equal((await results(act.id)).length, 1); assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND cid LIKE 'cp\\_%'", [f.id])).n, 1);
  // a refused leader order leaves nothing to copy
  const n = (await db.one('SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1', [S.L.id])).n;
  await assert.rejects(fan.wrap('order', await rowOf(S.L.id), { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1e6 }, () => E.placeOrder(S.L.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1e6 })));
  await sleep(30); assert.equal((await db.one('SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1', [S.L.id])).n, n);
  // an intent whose answer was never saved (a restart): recovered by the leader's cid, and too old to open now -> skipped Late
  const b3 = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 }; await E.placeOrder(S.L.id, b3);
  await db.q("UPDATE copy_members SET joined_at = now() - interval '1 hour' WHERE group_id=$1", [S.g.id]);
  const i = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,leader_cid,payload,state,created_at) VALUES($1,$2,'order','BTC-PERP',$3,$4,'intent',now() - interval '5 minutes') RETURNING id", [S.g.id, S.L.id, b3.cid, JSON.stringify(b3)]);
  await fan.kick(S.g.id); await fan.drain(); const ri = await results(i.id); assert.equal(ri.length, 1); assert.equal(ri[0].code, 'late');
});

T2('leader down pauses the group (followers keep positions); stop with keep or close; copied resting orders cancelled', async () => {
  prices(); const S = await setup(50000, [100000, 50000]); const [f1, f2] = S.F; NOTES.length = 0;
  await order(S.L, { side: 'buy', sz: 1 });
  const pend = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 91 }; await lead('order', S.L, pend, () => E.placeOrder(S.L.id, pend));
  await E.setPositionTpSl(f1.id, 'BTC-PERP', { sl: 80 });
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%' AND type='limit'", [f1.id])).n, 1);
  await fan.accountDown(S.L.id, 'breached'); await sleep(10); await fan.drain();
  // the leader's breach cancels the followers' copied pending orders; positions and their stop stay
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%' AND type='limit'", [f1.id])).n, 0);
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND type='sl'", [f1.id])).n, 1);
  let g = (await CG.list(S.uid)).groups[0]; assert.equal(g.status, 'paused'); assert.match(g.pausedReason, /breached/); near(await pos(f1.id), 2);
  assert.ok(NOTES.some((n) => n.title === 'Copy Trading Paused'));
  await fan.accountDown(S.L.id, 'breached'); assert.equal(NOTES.filter((n) => n.title === 'Copy Trading Paused').length, 1, 'once');
  // paused: nothing is captured
  const n = (await db.one('SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1', [S.L.id])).n;
  const b = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 }; await lead('order', S.L, b, () => E.placeOrder(S.L.id, b));
  assert.equal((await db.one('SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1', [S.L.id])).n, n);
  await CG.resume(S.uid, S.g.id);
  // copied resting entries and manual positions on the followers, then stop: f2 removed with keep, then the group ends with close
  const lim = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 90 }; await lead('order', S.L, lim, () => E.placeOrder(S.L.id, lim));
  await E.placeOrder(f1.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.5 });
  near(await pos(f1.id), 2.5); near(await pos(f2.id), 1);
  await CG.removeMember(S.uid, S.g.id, f2.id); await sleep(30); await fan.drain();
  near(await pos(f2.id), 1, 1e-9); assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%' AND type='limit'", [f2.id])).n, 0, 'keep: the resting copy is cancelled');
  await CG.end(S.uid, S.g.id, { positions: 'close' }); await sleep(30); await fan.drain();
  near(await pos(f1.id), 0.5, 1e-9); assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%' AND type='limit'", [f1.id])).n, 0);
  assert.equal((await CG.pendingCloses()).filter((x) => x.group === S.g.id).length, 0, 'close done');
  const st = await db.one("SELECT r.* FROM copy_results r JOIN copy_actions a ON a.id=r.action_id WHERE a.leader_cid LIKE 'stop-%' AND r.follower_acct=$1", [f1.id]); assert.equal(st.status, 'done'); assert.match(st.reason, /Closed 1 copied position at market/);
  const cf = await db.all("SELECT * FROM copy_fills WHERE acct_id=$1 AND action_kind='stop'", [f1.id]); assert.ok(cf.length >= 1, 'the stop close is tagged too');
  assert.ok(AUD.some((x) => x.action === 'trade.copy.stop' && x.target === 'T' + f1.id && x.meta.positions === 'close'));
});

T2('consent and staff lock (copygroups.js): consent recorded with the Terms version; staff switch-off and pause hold', async () => {
  const uid = await user(); const L = await acct(uid, 50000); const f = await acct(uid, 50000); const f2 = await acct(uid, 50000);
  await assert.rejects(CG.create(uid, { leader: L.id, followers: [f.id] }), /Tick the box/);
  const g = await CG.create(uid, { leader: L.id, followers: [f.id], consent: true });
  const a = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.copy.create'", ['CG' + g.id]); assert.equal(a.meta.consent.terms, require('../../server/legaldocs').VERSION); assert.ok(a.meta.consent.at); assert.deepEqual(a.meta.consent.accts.sort(), [L.id, f.id].sort());
  await assert.rejects(CG.addMember(uid, g.id, f2.id), /Tick the box/); await CG.addMember(uid, g.id, f2.id, { consent: true });
  await CG.setOn(null, g.id, f.id, false, { by: 'staff', actor: null, reason: 'Switched off by FundedSky Support.' });
  await assert.rejects(CG.setOn(uid, g.id, f.id, true), (e) => e.status === 409 && e.message === 'FundedSky Support switched this account off. Contact Support for details.');
  await CG.setOn(null, g.id, f.id, true, { by: 'staff' }); await CG.setOn(uid, g.id, f.id, false); await CG.setOn(uid, g.id, f.id, true);
  await CG.pause(null, g.id, { by: 'staff', reason: 'Paused by FundedSky Support.' }); await assert.rejects(CG.resume(uid, g.id), /FundedSky Support paused/);
  await CG.resume(null, g.id, { by: 'staff' });
  await db.q("UPDATE trade_accounts SET pay_lock='P-QA2' WHERE id=$1", [f2.id]); await CG.setOn(uid, g.id, f2.id, false);
  await assert.rejects(CG.setOn(uid, g.id, f2.id, true), /payout request/);
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [f2.id]);
  // the staff lock survives leaving: removed and added back, or used to start a new group -> the same 409 until staff clear it
  await CG.setOn(null, g.id, f.id, false, { by: 'staff', reason: 'Switched off by FundedSky Support.' }); await CG.removeMember(uid, g.id, f.id);
  const f3 = await acct(uid, 50000); const STAFF = /^FS-\d+K-Q[0-9A-F]+ can't join Copy Trading: FundedSky Support stopped copying on this account\. Contact Support for details\.$/;
  await assert.rejects(CG.addMember(uid, g.id, f.id, { consent: true }), (e) => e.status === 409 && STAFF.test(e.message) && e.message.startsWith(f.fs_account + ' '));
  await assert.rejects(CG.create(uid, { leader: f.id, followers: [f3.id], consent: true }), (e) => e.status === 409 && STAFF.test(e.message));
  await assert.rejects(CG.create(uid, { leader: f3.id, followers: [f.id], consent: true }), (e) => e.status === 409 && STAFF.test(e.message));
  assert.equal((await CG.staffClear(g.id, L.id)).changed, false, 'nothing to clear on the leader');
  assert.equal((await CG.staffClear(g.id, f.id, { actor: null })).changed, true); assert.equal((await CG.staffClear(g.id, f.id)).changed, false, 'once');
  await CG.addMember(uid, g.id, f.id, { consent: true });
  // a group stopped by staff locks every account in it (leader too); the trader's own stop does not
  await CG.end(null, g.id, { by: 'staff', reason: 'Stopped by FundedSky Support. Contact Support for details.' });
  await assert.rejects(CG.create(uid, { leader: L.id, followers: [f3.id], consent: true }), (e) => e.status === 409 && STAFF.test(e.message));
  await assert.rejects(CG.create(uid, { leader: f3.id, followers: [f2.id], consent: true }), (e) => e.status === 409 && STAFF.test(e.message));
  assert.equal((await CG.staffClear(g.id, L.id)).changed, true); assert.equal((await CG.staffClear(g.id, f2.id)).changed, true);
  const g2 = await CG.create(uid, { leader: L.id, followers: [f2.id], consent: true });
  await assert.rejects(CG.staffClear(g.id, L.id), /latest Copy Trading group is a different one/);
  await CG.end(uid, g2.id); await CG.create(uid, { leader: L.id, followers: [f2.id], consent: true });
  assert.ok(await db.one("SELECT 1 FROM audit WHERE target=$1 AND action='trade.copy.staff_clear'", ['T' + f.id]), 'audit row');
});

// a flip whose new side is refused is retried as its closing part with the SAME order type: a resting limit stays a resting limit
T2('launch switch: off or staff-only (owner not staff) skips what opens (Copying Unavailable); closes, flips\' closing part, cancels, TP/SL and price moves still copy', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  try {
    await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 2);
    await setSwitch('off'); TOASTS.length = 0; NOTES.length = 0; const aud0 = AUD.length;
    // a new opening order: skipped with copy_off, nothing placed on the follower
    await order(S.L, { side: 'buy', sz: 1 }); near(await pos(S.L.id), 2); near(await pos(f.id), 2);
    let act = await lastAction(S.L.id, 'order'); let r = (await results(act.id))[0];
    assert.equal(r.status, 'skipped'); assert.equal(r.code, 'copy_off'); assert.match(r.reason, /^Copy Trading isn't available right now, so new positions aren't copied\. Closes, cancels and TP \/ SL changes still are\. It won't be placed later\.$/);
    assert.equal(r.follower_order_id, null); assert.equal(require('../../server/trade/copyadmin').labelOf(r.status, r.reason, r.filled, r.code), 'Copying Unavailable');
    assert.ok(!AUD.slice(aud0).some((x) => x.action === 'trade.copy.skipped' && x.meta.code === 'copy_off'), 'no skip audit row per order (the switch change is audited)');
    assert.equal(TOASTS[0].text, 'Copied 0 · Skipped 1'); assert.equal(NOTES.length, 1, 'one bell says why');
    // a reduce-only close: copied (half of the leader's 2 closes half of the copied 2)
    await order(S.L, { side: 'sell', sz: 1, reduceOnly: true }); near(await pos(S.L.id), 1); near(await pos(f.id), 1);
    act = await lastAction(S.L.id, 'order'); assert.equal((await results(act.id))[0].status, 'done');
    // TP / SL on the position: copied
    await lead('tpsl', S.L, { market: 'BTC-PERP', sl: 80 }, () => E.setPositionTpSl(S.L.id, 'BTC-PERP', { sl: 80 }));
    act = await lastAction(S.L.id, 'tpsl'); assert.equal((await results(act.id))[0].status, 'done', 'TP / SL still copied');
    // a flip: only the closing part goes, the new side is not opened
    await order(S.L, { side: 'sell', sz: 3 }); near(await pos(S.L.id), -2); near(await pos(f.id), 0);
    act = await lastAction(S.L.id, 'order'); r = (await results(act.id))[0];
    assert.equal(r.status, 'partial'); assert.equal(r.code, 'close_part'); assert.match(r.reason, /^Only the closing part was copied, so this account didn't open the new side\. Copy Trading isn't available right now/);
    // staff only, owner a trader: still skipped; owner made staff: copied again
    await setSwitch('staff');
    await order(S.L, { side: 'sell', sz: 1 }); act = await lastAction(S.L.id, 'order'); assert.equal((await results(act.id))[0].code, 'copy_off'); near(await pos(f.id), 0);
    await db.q("UPDATE users SET role='admin' WHERE id=$1", [S.uid]); SW.clear();
    await order(S.L, { side: 'sell', sz: 1 }); act = await lastAction(S.L.id, 'order'); assert.equal((await results(act.id))[0].status, 'done', 'a staff owner copies in staff mode'); near(await pos(f.id), -2);
    await db.q("UPDATE users SET role='trader' WHERE id=$1", [S.uid]); await setSwitch('off');
    // a resting limit (placed while on), then off: a price move still copies, a bigger size doesn't, a smaller one does, cancel copies
    await setSwitch('all'); const body = { cid: cid(), market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 1, px: 110 };
    const lo = await lead('order', S.L, body, () => E.placeOrder(S.L.id, body)); const id = String(lo.order.id);
    const fo = (await results((await lastAction(S.L.id, 'order')).id))[0]; assert.equal(fo.status, 'resting');
    await setSwitch('off');
    await lead('modify', S.L, { orderId: id, price: 111 }, () => E.modifyOrder(S.L.id, id, { px: 111 }));
    let o = await db.one('SELECT px, sz FROM trade_orders WHERE id=$1', [fo.follower_order_id]); near(+o.px, 111); near(+o.sz, 2);
    await lead('modify', S.L, { orderId: id, size: 2 }, () => E.modifyOrder(S.L.id, id, { sz: 2 }));
    act = await lastAction(S.L.id, 'modify'); assert.equal((await results(act.id))[0].code, 'copy_off', 'a bigger copied order would add exposure');
    o = await db.one('SELECT sz FROM trade_orders WHERE id=$1', [fo.follower_order_id]); near(+o.sz, 2);
    await lead('modify', S.L, { orderId: id, size: 1 }, () => E.modifyOrder(S.L.id, id, { sz: 1 }));
    o = await db.one('SELECT sz FROM trade_orders WHERE id=$1', [fo.follower_order_id]); near(+o.sz, 2, 1e-9, 'back to the leader size x scale: allowed');
    await lead('cancel', S.L, { id }, () => E.cancel(S.L.id, id));
    assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [fo.follower_order_id])).status, 'cancelled', 'cancel still copied');
    // the group itself is untouched: still active, the follower still on
    const v = (await CG.list(S.uid)).groups.find((g) => g.id === S.g.id); assert.equal(v.status, 'active'); assert.equal(v.followers[0].on, true);
  } finally { await db.q("UPDATE users SET role='trader' WHERE id=$1", [S.uid]); await setSwitch('all'); }
});

T2('flip retry keeps the order type: a resting limit sell larger than the long -> a resting reduce-only limit at the same price', async () => {
  prices(); const S = await setup(50000, [10000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 0.2);
  await db.q('UPDATE trade_accounts SET balance=1 WHERE id=$1', [f.id]); await E.refresh(f.id);
  const body = { cid: cid(), market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 3, px: 105, tp: 90 };
  await lead('order', S.L, body, () => E.placeOrder(S.L.id, body));
  const act = await lastAction(S.L.id, 'order'); const r = (await results(act.id))[0];
  assert.equal(r.code, 'close_part', JSON.stringify(r)); assert.match(r.reason, /Only the closing part was copied/); assert.match(r.reason, /Not enough margin/);
  const o = await db.one('SELECT * FROM trade_orders WHERE acct_id=$1 AND cid=$2', [f.id, r.follower_cid + '-c']);
  assert.ok(o, 'the retry is <cid>-c'); assert.equal(o.type, 'limit'); near(+o.px, 105); near(+o.sz, 0.2); assert.equal(o.reduce_only, true); assert.equal(o.status, 'open', 'resting, not a market close');
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_orders WHERE parent_id=$1', [o.id])).n, 0, 'no TP / SL on the reduce-only retry');
  near(await pos(f.id), 0.2, 1e-9);
});

// a crash in the middle of a stop with 'close': BTC closed, ETH not yet, nothing recorded. The rerun closes ETH with its own id (never
// BTC's close answered again), reports both, and closeDone only once ETH is closed. A close that fills only in part keeps the cid.
T2('stop close after a crash: per-market close ids, the rerun closes the rest, reports both; a part-filled close is still tagged', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); const eb = { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'market', sz: 2 }; await lead('order', S.L, eb, () => E.placeOrder(S.L.id, eb));
  near(await pos(f.id), 2); near(await pos(f.id, 'ETH-PERP'), 4);
  const m = await db.one("SELECT id FROM copy_members WHERE acct_id=$1 AND left_at IS NULL", [f.id]);
  // the trader's stop, committed; the fan-out that takes it (fan3) dies while ETH's close is on its way
  await db.q("UPDATE copy_members SET left_at=now(), close_copied=true WHERE id=$1", [m.id]);
  const hang = Object.create(E); hang.placeOrder = (id, b) => (b.market === 'ETH-PERP' && b.reduceOnly ? new Promise(() => {}) : E.placeOrder(id, b));
  const fan3 = FAN.create({ db: () => db, eng: () => hang, feed: () => F, groups: () => CG, pte: () => PTE.api, pteMarket: () => PTE.market, notify: async () => {}, audit: async () => {}, staleMs: 60000, log: () => {} });
  await fan3.stopQueue({ members: [m.id] });
  for (let i = 0; i < 100 && (await pos(f.id)) !== 0; i++) await sleep(20);
  near(await pos(f.id), 0, 1e-9); near(await pos(f.id, 'ETH-PERP'), 4); await sleep(50); fan3.stop(); await sleep(100);
  const act = await db.one("SELECT * FROM copy_actions WHERE leader_cid=$1", ['stop-' + m.id]); assert.equal(act.state, 'ready'); assert.equal((await results(act.id)).length, 0);
  assert.equal((await db.one('SELECT close_done_at FROM copy_members WHERE id=$1', [m.id])).close_done_at, null);
  assert.equal(act.payload.closed.length, 1); assert.equal(act.payload.closed[0].market, 'BTC-PERP');
  // the rerun (this instance, after a restart)
  await fan.kick(act.group_id); for (let i = 0; i < 100 && !(await results(act.id)).length; i++) await sleep(30); await fan.drain();
  near(await pos(f.id, 'ETH-PERP'), 0, 1e-9);
  const r = (await results(act.id))[0]; assert.equal(r.status, 'done', JSON.stringify(r)); assert.match(r.reason, /Closed 2 copied positions at market/);
  assert.equal(act.kind, 'stop'); assert.equal(r.code, 'stop_closed'); near(+r.size, 6); assert.deepEqual((await db.one('SELECT payload FROM copy_actions WHERE id=$1', [act.id])).payload.result.closed.map((x) => [x.market, x.sz]), [['BTC-PERP', 2], ['ETH-PERP', 4]]);
  const cids = (await db.all("SELECT cid, market FROM trade_orders WHERE acct_id=$1 AND reduce_only AND cid LIKE $2 ORDER BY market", [f.id, r.follower_cid + '-%'])).map((x) => x.market);
  assert.deepEqual(cids, ['BTC-PERP', 'ETH-PERP'], 'one close id per market');
  assert.ok((await db.one('SELECT close_done_at, cancel_done_at FROM copy_members WHERE id=$1', [m.id])).close_done_at, 'closeDone after ETH closed');
  assert.equal((await db.all("SELECT * FROM copy_fills WHERE acct_id=$1 AND action_kind='stop'", [f.id])).length >= 2, true);
  // a part-filled stop close (a thin ETH book): the result keeps the base cid, so the fills are copied fills for Risk
  const S2 = await setup(50000, [100000]); const f2 = S2.F[0];
  const e2 = { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'market', sz: 2 }; await lead('order', S2.L, e2, () => E.placeOrder(S2.L.id, e2)); near(await pos(f2.id, 'ETH-PERP'), 4);
  F.setBook('ETH-PERP', ladder(49.95, 0.05, 0.1, 20, -1), ladder(50.05, 0.05, 0.1, 20, 1));
  await CG.end(S2.uid, S2.g.id, { positions: 'close' }); await sleep(30); await fan.drain();
  const r2 = await db.one("SELECT r.* FROM copy_results r JOIN copy_actions a ON a.id=r.action_id WHERE a.leader_cid LIKE 'stop-%' AND r.follower_acct=$1", [f2.id]);
  assert.ok(['partial', 'failed'].includes(r2.status), JSON.stringify(r2)); assert.match(r2.follower_cid || '', /^cp_[0-9a-f]{30}$/);
  const left = await pos(f2.id, 'ETH-PERP'); assert.ok(left > 0 && left < 4, 'part filled: ' + left);
  const cf2 = await db.all("SELECT * FROM copy_fills WHERE acct_id=$1 AND action_kind='stop'", [f2.id]); assert.ok(cf2.length >= 1, 'the part fill is a copied fill');
  prices();
});

// one drainer per group across instances: while another session holds the group's lock, nothing is copied; then it goes
T2('per-group advisory lock: a group locked by another instance waits, then drains', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  const other = await db.session('qa-copy-lock'); other.on('error', () => {});
  await other.query("SELECT pg_advisory_lock(hashtext('copy.drain'), ($1::bigint % 2147483647)::int)", [S.g.id]);
  try {
    await order(S.L, { side: 'buy', sz: 1 }); await sleep(300);
    const act = await lastAction(S.L.id, 'order'); assert.equal(act.state, 'ready', 'not drained while locked'); assert.equal((await results(act.id)).length, 0); near(await pos(f.id), 0);
    await other.query("SELECT pg_advisory_unlock(hashtext('copy.drain'), ($1::bigint % 2147483647)::int)", [S.g.id]);
    for (let i = 0; i < 100 && !(await results(act.id)).length; i++) await sleep(30); await fan.drain();
    assert.equal((await results(act.id))[0].status, 'done'); near(await pos(f.id), 2);
  } finally { await other.end().catch(() => {}); }
});

// 'keep' stop lost in a crash (committed, the hook never ran): the sweeper re-queues it from cancel_done_at and cancels the copy
T2('keep stop after a crash: the sweeper cancels the copied pending order (pendingCancels), once', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  const lim = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 90 }; await lead('order', S.L, lim, () => E.placeOrder(S.L.id, lim));
  const openCopies = async () => (await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%' AND type='limit'", [f.id])).n;
  assert.equal(await openCopies(), 1);
  const m = await db.one("SELECT id FROM copy_members WHERE acct_id=$1 AND left_at IS NULL", [f.id]);
  await db.q("UPDATE copy_members SET left_at=now(), close_copied=false WHERE id=$1", [m.id]);
  assert.ok((await CG.pendingCancels()).some((x) => x.member === +m.id));
  // a fan-out whose sweeper sees only this test's group (never other groups on the lane database)
  const mine = (L) => L.filter((x) => x.group === +S.g.id);
  const G2 = Object.assign(Object.create(CG), { pendingCloses: async () => mine(await CG.pendingCloses()), pendingCancels: async () => mine(await CG.pendingCancels()) });
  const fan4 = FAN.create({ db: () => db, eng: () => E, feed: () => F, groups: () => G2, pte: () => PTE.api, pteMarket: () => PTE.market, notify: async () => {}, audit: async () => {}, staleMs: 60000, orphanMs: 1e12, log: () => {} });
  try {
    await fan4.sweep(); await fan4.drain();
    assert.equal(await openCopies(), 0, 'the copied pending order is cancelled');
    assert.ok((await db.one('SELECT cancel_done_at FROM copy_members WHERE id=$1', [m.id])).cancel_done_at); assert.ok(!(await CG.pendingCancels()).some((x) => x.member === +m.id));
    const r = await db.one("SELECT r.* FROM copy_results r JOIN copy_actions a ON a.id=r.action_id WHERE a.leader_cid=$1", ['stop-' + m.id]); assert.equal(r.status, 'done'); assert.match(r.reason, /Copied positions kept open\. Cancelled 1 copied pending order\./);
    const sa = await db.one("SELECT * FROM copy_actions WHERE leader_cid=$1", ['stop-' + m.id]); assert.equal(sa.kind, 'stop', 'its own kind, not a close'); assert.equal(r.code, 'stop_kept');
    assert.deepEqual(sa.payload.result, { positions: 'keep', cancelled: 1, closed: [], notClosed: [] });
    const av = (await CG.activity(S.uid, String(S.g.id))).actions.find((x) => x.id === +sa.id); assert.deepEqual(av.stop, { acct: f.id, positions: 'keep', cancelled: 1, closed: [], notClosed: [] });
    const n = (await db.one('SELECT count(*)::int n FROM copy_actions WHERE group_id=$1', [S.g.id])).n; await fan4.sweep(); await fan4.drain();
    assert.equal((await db.one('SELECT count(*)::int n FROM copy_actions WHERE group_id=$1', [S.g.id])).n, n, 'never queued again');
  } finally { fan4.stop(); }
});

// Switching a follower off (the trader or staff; owner, Dec 29 2026) cancels its copied pending orders of this stay, as Remove does;
// positions, TP / SL and its own orders stay. The stop job is queued in the switch-off's transaction; a system switch-off has none.
const openLimits = async (id, copied) => (await db.one(`SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND type='limit' AND ${copied ? "cid LIKE 'cp\\_%'" : "(cid IS NULL OR cid NOT LIKE 'cp\\_%')"}`, [id])).n;
const offStops = (gid) => db.all("SELECT * FROM copy_actions WHERE group_id=$1 AND kind='stop' AND leader_cid LIKE 'off-%' ORDER BY id", [gid]);
T2('switch off (trader): copied pending orders of this stay are cancelled; positions, TP / SL and own orders stay; on again copies', async () => {
  prices(); const S = await setup(50000, [100000, 50000]); const [f1, f2] = S.F;
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f1.id), 2);
  const lim = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 90, sl: 80 }; await lead('order', S.L, lim, () => E.placeOrder(S.L.id, lim));
  await E.setPositionTpSl(f1.id, 'BTC-PERP', { sl: 70 });
  await E.placeOrder(f1.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 85 });
  assert.equal(await openLimits(f1.id, true), 1); assert.equal(await openLimits(f2.id, true), 1);
  const m = await db.one('SELECT id FROM copy_members WHERE acct_id=$1 AND left_at IS NULL', [f1.id]);
  TOASTS.length = 0; await CG.setOn(S.uid, S.g.id, f1.id, false);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE target=$1 AND action='trade.copy.off' AND meta->>'by'='trader'", ['CG' + S.g.id]), 'the switch-off is audited');
  const q = await offStops(S.g.id); assert.equal(q.length, 1, 'queued with the switch-off'); assert.equal(q[0].state, 'ready'); assert.deepEqual(q[0].payload.stop, { member: +m.id, acct: f1.id, close: false, off: true });
  fan.groupChanged({ action: 'off', group: +S.g.id, accts: [f1.id], by: 'trader' }); await sleep(30); await fan.drain();
  assert.equal(await openLimits(f1.id, true), 0, 'the copied pending entry is cancelled'); assert.equal(await openLimits(f1.id, false), 1, 'its own order stays');
  assert.equal(await openLimits(f2.id, true), 1, 'a follower still on keeps its copy'); near(await pos(f1.id), 2);
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND type='sl' AND parent_id IS NULL", [f1.id])).n, 1, 'the position stop stays');
  const r = (await results(q[0].id))[0]; assert.equal(r.status, 'done'); assert.equal(r.code, 'stop_cancelled'); assert.match(r.reason, /^Copied positions kept open\. Cancelled 1 copied pending order\.$/);
  const mm = await db.one('SELECT left_at, cancel_done_at, close_done_at, is_on FROM copy_members WHERE id=$1', [m.id]); assert.equal(mm.left_at, null); assert.equal(mm.cancel_done_at, null, 'the member row is not marked: its leaving runs its own stop'); assert.equal(mm.is_on, false);
  const av = (await CG.activity(S.uid, String(S.g.id))).actions.find((x) => x.id === +q[0].id); assert.equal(av.stop.off, true); assert.equal(av.stop.cancelled, 1);
  assert.ok(TOASTS.some((t) => t.kind === 'stop' && t.text === 'Positions kept open · Cancelled 1 pending order'));
  assert.ok(AUD.some((x) => x.action === 'trade.copy.stop' && x.target === 'T' + f1.id && x.meta.off === true && x.meta.cancelled === 1));
  // off: the leader's next order is not copied; switched on again: copies from the next order
  const l2 = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 89 }; await lead('order', S.L, l2, () => E.placeOrder(S.L.id, l2));
  assert.equal(await openLimits(f1.id, true), 0);
  await CG.setOn(S.uid, S.g.id, f1.id, true); assert.equal((await offStops(S.g.id)).length, 1, 'switching on queues nothing');
  const l3 = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 88 }; await lead('order', S.L, l3, () => E.placeOrder(S.L.id, l3));
  assert.equal(await openLimits(f1.id, true), 1);
  // the same state again: nothing queued; a system switch-off (the account can't trade) queues none
  await CG.setOn(S.uid, S.g.id, f2.id, true); assert.equal((await offStops(S.g.id)).length, 1);
  await CG.memberOff(f2.id, 'Switched off: this account breached a rule.'); assert.equal((await offStops(S.g.id)).length, 1, 'system: none');
  // removed later with keep: its own stop still runs and marks the member (cancel_done_at)
  await CG.setOn(S.uid, S.g.id, f1.id, false); fan.groupChanged({ action: 'off', group: +S.g.id }); await sleep(30); await fan.drain();
  assert.equal(await openLimits(f1.id, true), 0); assert.equal((await offStops(S.g.id)).length, 2, 'one job per switch-off');
  await CG.removeMember(S.uid, S.g.id, f1.id, { positions: 'keep' }); await sleep(30); await fan.drain();
  assert.ok((await db.one('SELECT cancel_done_at FROM copy_members WHERE id=$1', [m.id])).cancel_done_at, 'the removal stop ran');
  assert.ok(await db.one("SELECT 1 FROM copy_actions WHERE leader_cid=$1 AND state='done'", ['stop-' + m.id]));
});

T2('switch off (staff) after a crash: the sweeper finishes the queued stop job; only this stay\'s copies are cancelled', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  // an order the leader copied in an earlier stay (the follower was removed with keep, and its copy later put back open by hand here,
  // as if the old stop had missed it): not this stay's, so a switch-off never cancels it
  const old = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 87 }; await lead('order', S.L, old, () => E.placeOrder(S.L.id, old));
  const oldCopy = await db.one("SELECT id FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%' AND type='limit'", [f.id]);
  await db.q("UPDATE copy_members SET joined_at = now() + interval '1 second' WHERE acct_id=$1 AND left_at IS NULL", [f.id]); await sleep(1100);
  const now = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 86 }; await lead('order', S.L, now, () => E.placeOrder(S.L.id, now));
  assert.equal(await openLimits(f.id, true), 2);
  // staff switch it off; the process stops before the fan-out hears of it (no kick)
  await CG.setOn(null, S.g.id, f.id, false, { by: 'staff', reason: 'Switched off by FundedSky Support. Contact Support for details.' });
  const q = await offStops(S.g.id); assert.equal(q.length, 1); assert.equal(q[0].state, 'ready');
  // a fan-out after the restart, whose sweeper sees only this test's group
  const only = (rows, sql) => (/DISTINCT group_id FROM copy_actions/.test(sql) ? rows.filter((r) => +r.group_id === +S.g.id) : rows);
  const D = Object.assign(Object.create(db), { all: async (sql, v) => only(await db.all(sql, v), sql) });
  const mine = (L) => L.filter((x) => x.group === +S.g.id);
  const G2 = Object.assign(Object.create(CG), { pendingCloses: async () => mine(await CG.pendingCloses()), pendingCancels: async () => mine(await CG.pendingCancels()) });
  const fan5 = FAN.create({ db: () => D, eng: () => E, feed: () => F, groups: () => G2, pte: () => PTE.api, pteMarket: () => PTE.market, notify: async () => {}, audit: async () => {}, staleMs: 60000, orphanMs: 0, log: () => {} });
  try {
    await fan5.sweep(); await sleep(30); await fan5.drain();
    assert.equal((await db.one('SELECT state FROM copy_actions WHERE id=$1', [q[0].id])).state, 'done');
    assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [oldCopy.id])).status, 'open', 'an earlier stay\'s copy stays');
    assert.equal(await openLimits(f.id, true), 1);
    const r = (await results(q[0].id))[0]; assert.equal(r.code, 'stop_cancelled'); assert.match(r.reason, /Cancelled 1 copied pending order\./);
    await fan5.sweep(); await fan5.drain(); assert.equal((await results(q[0].id)).length, 1, 'runs once');
  } finally { fan5.stop(); }
});

// Copied TP / SL reaches only a position holding size this group copied in the follower's current stay (as closes count it): a
// position made only of size kept from an earlier group is the trader's own, so a later group never sets, moves or removes its TP / SL
T2('copied TP / SL: a position made only of kept size is left alone (noop); one with this stay\'s copies gets it', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 2);
  await CG.end(S.uid, S.g.id, { positions: 'keep' }); await sleep(30); await fan.drain();
  // the new leader already holds BTC (its own, before the group): its TP / SL on BTC is copied, but the follower's BTC is all kept size
  const L2 = await acct(S.uid, 50000); await E.placeOrder(L2.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 });
  const g2 = await CG.create(S.uid, { leader: L2.id, followers: [f.id], consent: true }); await fan.loadLeaders();
  const legs = (id, m) => db.all("SELECT type, trigger_px FROM trade_orders WHERE acct_id=$1 AND market=$2 AND type IN ('tp','sl') AND status='open' ORDER BY type", [id, m || 'BTC-PERP']);
  await lead('tpsl', L2, { market: 'BTC-PERP', tp: 130, sl: 75 }, () => E.setPositionTpSl(L2.id, 'BTC-PERP', { tp: 130, sl: 75 }));
  const r = (await results((await lastAction(L2.id, 'tpsl')).id))[0]; assert.equal(r.status, 'noop'); assert.equal(r.code, 'noop'); assert.equal(r.reason, 'No copied position on this account.');
  assert.deepEqual(await legs(f.id), [], 'no TP / SL on the kept position');
  // moving the leader's position stop: the follower's kept position is left alone too
  const sl = await db.one("SELECT id FROM trade_orders WHERE acct_id=$1 AND market='BTC-PERP' AND type='sl' AND status='open'", [L2.id]);
  await lead('modify', L2, { orderId: String(sl.id), trigger: 76 }, () => E.modifyOrder(L2.id, String(sl.id), { trigger: 76 }));
  const rm = (await results((await lastAction(L2.id, 'modify')).id))[0]; assert.equal(rm.status, 'noop', JSON.stringify(rm)); assert.deepEqual(await legs(f.id), []);
  // ETH copied in this stay: its TP / SL is copied
  const eb = { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'market', sz: 1 }; await lead('order', L2, eb, () => E.placeOrder(L2.id, eb)); near(await pos(f.id, 'ETH-PERP'), 2);
  await lead('tpsl', L2, { market: 'ETH-PERP', sl: 40 }, () => E.setPositionTpSl(L2.id, 'ETH-PERP', { sl: 40 }));
  assert.equal((await results((await lastAction(L2.id, 'tpsl')).id))[0].status, 'done'); assert.deepEqual((await legs(f.id, 'ETH-PERP')).map((l) => [l.type, +l.trigger_px]), [['sl', 40]]);
  // BTC once this stay adds to it: the TP / SL covers the whole position (wording.md 12a)
  await order(L2, { side: 'buy', sz: 0.5 }); near(await pos(f.id), 3);
  await lead('tpsl', L2, { market: 'BTC-PERP', tp: 131 }, () => E.setPositionTpSl(L2.id, 'BTC-PERP', { tp: 131 }));
  assert.equal((await results((await lastAction(L2.id, 'tpsl')).id))[0].status, 'done'); assert.deepEqual((await legs(f.id)).map((l) => [l.type, +l.trigger_px]), [['tp', 131]]);
  await CG.end(S.uid, g2.id); await sleep(30); await fan.drain();
});

// Whenever the system cancels the leader's own orders, the followers' copied pending entries of the group go too (owner, Dec 29 2026):
// staff pause, payout request, personal locks, breach. Positions and TP / SL stay; the pause bell says so.
const copiedOpen = async (id) => (await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND type='limit' AND cid LIKE 'cp\\_%'", [id])).n;
const downCancels = (gid) => db.all("SELECT * FROM copy_actions WHERE group_id=$1 AND kind='cancel_all' AND payload->>'entriesOnly' = 'true' ORDER BY id", [gid]);
async function restingCopy(S) { const b = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 90 }; await lead('order', S.L, b, () => E.placeOrder(S.L.id, b)); }
T2('leader paused by staff: copied pending entries cancelled (also when the group was already paused); positions and TP / SL stay', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0]; NOTES.length = 0;
  await order(S.L, { side: 'buy', sz: 1 }); await E.setPositionTpSl(f.id, 'BTC-PERP', { sl: 70 }); await restingCopy(S);
  assert.equal(await copiedOpen(f.id), 1);
  await E.pause(S.L.id, { reason: 'qa review' }); await fan.accountDown(S.L.id, 'paused', 'ev-qa-1'); await sleep(20); await fan.drain();
  assert.equal(await copiedOpen(f.id), 0, 'the copy of the leader\'s cancelled order is cancelled'); near(await pos(f.id), 2);
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND type='sl'", [f.id])).n, 1, 'its stop stays');
  const g = (await CG.list(S.uid)).groups[0]; assert.equal(g.status, 'paused'); assert.equal(g.pausedBy, 'system');
  const b = NOTES.find((n) => n.title === 'Copy Trading Paused'); assert.ok(b); assert.match(b.body, /was paused, so copying from it is paused\. Your follower accounts keep their positions and every TP \/ SL on them; their copied pending orders are cancelled\./);
  const r = (await results((await downCancels(S.g.id))[0].id))[0]; assert.match(r.reason, /^Cancelled 1 copied pending order because the leader stopped trading\.$/);
  // the same event again: nothing more
  await fan.accountDown(S.L.id, 'paused', 'ev-qa-1'); assert.equal((await downCancels(S.g.id)).length, 1);
  // already paused by the trader, then the leader breaches: its orders are cancelled, and the copies too; no second pause bell
  await E.unpause(S.L.id, {}); await CG.resume(S.uid, S.g.id); await CG.pause(S.uid, S.g.id); NOTES.length = 0;
  await CG.resume(S.uid, S.g.id); await restingCopy(S); assert.equal(await copiedOpen(f.id), 1); await CG.pause(S.uid, S.g.id);
  await fan.accountDown(S.L.id, 'breached', 'ev-qa-2'); await sleep(20); await fan.drain();
  assert.equal(await copiedOpen(f.id), 0, 'cancelled although the group was already paused'); assert.equal(NOTES.filter((n) => n.title === 'Copy Trading Paused').length, 0);
  assert.equal((await CG.list(S.uid)).groups[0].pausedBy, 'trader', 'the trader\'s pause stays theirs');
});

T2('payout request on the leader: the group pauses, copies cancelled once; resumes by itself when the payout is over', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0]; NOTES.length = 0;
  await restingCopy(S); assert.equal(await copiedOpen(f.id), 1);
  // what bridge.payLockSync does in the payout's transaction: the lock, and the leader's orders cancelled
  const code = 'P-QA' + crypto.randomBytes(3).toString('hex').toUpperCase();
  await db.q("UPDATE trade_orders SET status='cancelled' WHERE acct_id=$1 AND status IN ('open','waiting')", [S.L.id]); await db.q('UPDATE trade_accounts SET pay_lock=$2 WHERE id=$1', [S.L.id, code]);
  await fan.payLocks(); await sleep(20); await fan.drain();
  assert.equal(await copiedOpen(f.id), 0);
  let g = (await CG.list(S.uid)).groups[0]; assert.equal(g.status, 'paused'); assert.equal(g.pausedReason, 'Paused: the leader has a payout request.');
  const dc = await downCancels(S.g.id); assert.equal(dc.length, 1); assert.equal(dc[0].leader_cid, 'down-payout-' + code);
  assert.match((await results(dc[0].id))[0].reason, /^Cancelled 1 copied pending order because of the leader's payout request\.$/);
  assert.equal(NOTES.filter((n) => n.title === 'Copy Trading Paused').length, 1); assert.equal(NOTES.find((n) => n.title === 'Copy Trading Paused').body, `${S.L.fs_account} has a payout request, so copying from it is paused. Copying resumes by itself when the payout is paid, denied or cancelled, as long as ${S.L.fs_account} can still trade. Your follower accounts keep their positions and every TP / SL on them; their copied pending orders are cancelled.`);
  await fan.payLocks(); assert.equal((await downCancels(S.g.id)).length, 1, 'once per payout'); assert.equal(NOTES.filter((n) => n.title === 'Copy Trading Paused').length, 1);
  await assert.rejects(CG.resume(S.uid, S.g.id), /payout request/, 'the trader cannot resume while the payout is open');
  // the payout is over: the group resumes by itself, with a bell
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [S.L.id]); await fan.payLocks();
  g = (await CG.list(S.uid)).groups[0]; assert.equal(g.status, 'active'); assert.ok(NOTES.some((n) => n.title === 'Copying Resumed' && n.body === `The payout request on ${S.L.fs_account} is closed, so copying from it is on again from the next order. Pending orders cancelled for the payout aren't placed again.`));
  // a group the trader paused is never resumed by it
  await db.q('UPDATE trade_accounts SET pay_lock=$2 WHERE id=$1', [S.L.id, code + 'B']); await CG.pause(S.uid, S.g.id); await fan.payLocks();
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [S.L.id]); await fan.payLocks();
  assert.equal((await CG.list(S.uid)).groups[0].status, 'paused');
});

T2('personal locks on the leader: Lock Me Out cancels the copies without pausing; once per lock', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await restingCopy(S); assert.equal(await copiedOpen(f.id), 1);
  const until = new Date(Date.now() + 3600e3);
  await db.q("INSERT INTO trade_personal(acct_id, out_until) VALUES($1,$2) ON CONFLICT (acct_id) DO UPDATE SET out_until=EXCLUDED.out_until", [S.L.id, until]);
  fan.personalCheck(S.L.id); for (let i = 0; i < 50 && !(await downCancels(S.g.id)).length; i++) await sleep(20); await sleep(20); await fan.drain();
  assert.equal(await copiedOpen(f.id), 0); assert.equal((await CG.list(S.uid)).groups[0].status, 'active', 'not paused: its closes are still copied');
  const dc = await downCancels(S.g.id); assert.equal(dc.length, 1); assert.equal(dc[0].leader_cid, `down-plock-${S.L.id}-out-${until.toISOString()}`);
  assert.match((await results(dc[0].id))[0].reason, /because the leader's risk settings cancelled its orders\.$/);
  await sleep(1100); fan.personalCheck(S.L.id); await sleep(100); assert.equal((await downCancels(S.g.id)).length, 1, 'once per lock');
});

T2('a follower that can\'t trade any more: the bell says what happened to its positions, per status', async () => {
  prices(); const S = await setup(50000, [100000, 100000, 100000, 100000]); NOTES.length = 0;
  const kinds = ['breached', 'passed', 'closed', 'liquidated'];
  for (let i = 0; i < kinds.length; i++) await fan.accountDown(S.F[i].id, kinds[i]);
  const body = (i) => NOTES.find((n) => n.title === 'Account Stopped Copying' && n.body.startsWith(S.F[i].fs_account + ' ')).body;
  assert.equal(body(0), `${S.F[0].fs_account} breached a rule, so it no longer copies trades. Its open positions were closed by the account's rules.`);
  assert.equal(body(1), `${S.F[1].fs_account} passed its evaluation, so it no longer copies trades.`);
  assert.equal(body(2), `${S.F[2].fs_account} was closed, so it no longer copies trades. Any open positions were closed with the account.`);
  assert.equal(body(3), `${S.F[3].fs_account} was liquidated, so it no longer copies trades. Its open positions were closed by the account's rules.`);
  assert.ok(!NOTES.some((n) => /stay open/.test(n.body)), 'never "stay open" here');
});

T2('staff-locked accounts are listed as locked, not available, until staff clear them', async () => {
  const uid = await user(); const L = await acct(uid, 50000); const f = await acct(uid, 50000);
  const g = await CG.create(uid, { leader: L.id, followers: [f.id], consent: true });
  await CG.setOn(null, g.id, f.id, false, { by: 'staff', reason: 'Switched off by FundedSky Support. Contact Support for details.' }); await CG.removeMember(uid, g.id, f.id);
  let l = await CG.list(uid); assert.ok(!l.available.some((x) => x.acct === f.id)); assert.deepEqual(l.locked, [{ acct: f.id, name: f.fs_account }]);
  const c = await CG.staffClear(g.id, f.id); assert.equal(c.changed, true); assert.equal(c.name, f.fs_account); assert.equal(c.left, true);
  l = await CG.list(uid); assert.ok(l.available.some((x) => x.acct === f.id)); assert.deepEqual(l.locked, []);
  await sleep(30); await fan.drain();
});

// A group paused for the leader's payout that then breaches (or is paused by staff) takes the new cause and its bell; the payout's
// auto-resume no longer applies to it. A trader's pause is never replaced.
T2('payout pause, then the leader breaches: the pause takes the breach, with its bell; no silent auto-resume later', async () => {
  prices(); const S = await setup(50000, [100000]); NOTES.length = 0;
  const code = 'P-QA' + crypto.randomBytes(3).toString('hex').toUpperCase();
  await db.q('UPDATE trade_accounts SET pay_lock=$2 WHERE id=$1', [S.L.id, code]); await fan.payLocks(); await sleep(20); await fan.drain();
  assert.equal((await CG.list(S.uid)).groups[0].pausedReason, 'Paused: the leader has a payout request.');
  await fan.accountDown(S.L.id, 'breached', 'ev-qa-pb'); await sleep(20); await fan.drain();
  const g = (await CG.list(S.uid)).groups[0]; assert.equal(g.status, 'paused'); assert.equal(g.pausedBy, 'system'); assert.equal(g.pausedReason, 'Paused: the leader breached a rule.');
  const bells = NOTES.filter((n) => n.title === 'Copy Trading Paused'); assert.equal(bells.length, 2, 'the payout bell, then the breach bell'); assert.match(bells[1].body, /breached a rule, so copying from it is paused\./);
  const a = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.copy.pause' ORDER BY id DESC LIMIT 1", ['CG' + S.g.id]); assert.equal(a.meta.was, 'Paused: the leader has a payout request.'); assert.equal(a.meta.reason, 'Paused: the leader breached a rule.');
  // the payout ends: nothing resumes, no bell
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [S.L.id]); await fan.payLocks();
  assert.equal((await CG.list(S.uid)).groups[0].status, 'paused'); assert.ok(!NOTES.some((n) => n.title === 'Copying Resumed'));
  // the same breach again: no change, no bell
  await fan.accountDown(S.L.id, 'breached', 'ev-qa-pb2'); assert.equal(NOTES.filter((n) => n.title === 'Copy Trading Paused').length, 2);
  // a trader's pause is not replaced by a system cause
  const S2 = await setup(50000, [100000]); await CG.pause(S2.uid, S2.g.id); assert.equal((await CG.leaderDown(S2.L.id, 'Paused: the leader breached a rule.')).changed, false);
  assert.equal((await CG.list(S2.uid)).groups[0].pausedBy, 'trader');
});

// the system's cancel of the followers' copied entries (leader down) touches only this group's copies of the follower's current stay
T2('leader down cancels only the current stay\'s copies: an entry copied in an earlier stay stays', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await restingCopy(S);
  const oldCopy = await db.one("SELECT id FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%' AND type='limit'", [f.id]);
  // as if this copy came from an earlier stay: the follower's current stay starts after it
  await db.q("UPDATE copy_members SET joined_at = now() + interval '1 second' WHERE acct_id=$1 AND left_at IS NULL", [f.id]); await sleep(1100);
  await restingCopy(S); assert.equal(await copiedOpen(f.id), 2);
  await fan.accountDown(S.L.id, 'paused', 'ev-qa-stay'); await sleep(20); await fan.drain();
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [oldCopy.id])).status, 'open', 'the earlier stay\'s copy stays');
  assert.equal(await copiedOpen(f.id), 1);
  assert.match((await results((await downCancels(S.g.id))[0].id))[0].reason, /^Cancelled 1 copied pending order because the leader stopped trading\.$/);
});

// a stop that did not finish: the bell names what to check (a failed cancel is not a position left open)
T2('stop failure bells: cancel failure, read failure, a position not closed', async () => {
  prices(); const S = await setup(50000, [100000, 100000]); const [f1, f2] = S.F; NOTES.length = 0;
  await order(S.L, { side: 'buy', sz: 1 }); await restingCopy(S);
  const realCancel = E.cancel; const realPos = E.positions;
  E.cancel = async () => { throw new Error('engine down'); };
  try { await CG.removeMember(S.uid, S.g.id, f1.id, { positions: 'keep' }); await sleep(30); await fan.drain(); } finally { E.cancel = realCancel; }
  const b1 = NOTES.find((n) => n.body.startsWith(f1.fs_account + ':'));
  assert.equal(b1.title, 'Copy Trading: Copied Orders Not Cancelled');
  assert.equal(b1.body, `${f1.fs_account}: its copied pending orders may not all have been cancelled. Check it in SkyX and cancel any copied pending order you don't want.`);
  // the positions can't be read (close): read failure only, nothing else claimed
  const realDb = db.all; let failRead = true;
  db.all = async (sql, v) => { if (failRead && /SELECT market, sz FROM trade_positions WHERE acct_id=\$1$/.test(sql) && +v[0] === f2.id) throw new Error('read failed'); return realDb.call(db, sql, v); };
  try { await CG.end(S.uid, S.g.id, { positions: 'close' }); await sleep(30); await fan.drain(); } finally { failRead = false; db.all = realDb; }
  const b2 = NOTES.find((n) => n.body.startsWith(f2.fs_account + ':'));
  assert.equal(b2.title, 'Copy Trading: Copied Position Not Closed');
  assert.equal(b2.body, `${f2.fs_account}: its copied positions couldn't be checked, so they weren't closed. Check it in SkyX and close any copied position you don't want to keep.`);
  void realPos;
});

T2('follower bells on the external engine say nothing about positions they can\'t vouch for', async () => {
  const uid = await user(); const L = await acct(uid, 50000, { engine: 'pte', ext: 'qa-ext-' + crypto.randomBytes(4).toString('hex') });
  const Fs = []; for (let i = 0; i < 3; i++) Fs.push(await acct(uid, 50000, { engine: 'pte', ext: 'qa-ext-' + crypto.randomBytes(4).toString('hex') }));
  await CG.create(uid, { leader: L.id, followers: Fs.map((x) => x.id), consent: true }); NOTES.length = 0;
  const kinds = ['breached', 'closed', 'liquidated']; for (let i = 0; i < 3; i++) await fan.accountDown(Fs[i].id, kinds[i]);
  const body = (i) => NOTES.find((n) => n.body.startsWith(Fs[i].fs_account + ' ')).body;
  assert.equal(body(0), `${Fs[0].fs_account} breached a rule, so it no longer copies trades.`);
  assert.equal(body(1), `${Fs[1].fs_account} was closed, so it no longer copies trades.`);
  assert.equal(body(2), `${Fs[2].fs_account} was liquidated, so it no longer copies trades.`);
});

// The engine cancels a leader's resting order by itself at fill time (here: not enough margin): its copies must not fill without it.
// Found from the followers' open copies (sysCancels; the 'acct' event and the sweeper call it), once per leader order.
T2('engine cancels the leader\'s resting order at fill time: the copies are cancelled too, once; a trader\'s cancel is not doubled', async () => {
  prices(); const uid = await user();
  const L = await db.one("INSERT INTO trade_accounts(user_id,kind,status,start_balance,balance,engine) VALUES($1,'practice','active',50000,50000,'fs') RETURNING *", [uid]);
  const f1 = await acct(uid, 100000); const f2 = await acct(uid, 50000);
  const g = await CG.create(uid, { leader: L.id, followers: [f1.id, f2.id], consent: true }); await fan.loadLeaders(); NOTES.length = 0;
  const b = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 90 }; const r = await lead('order', L, b, () => E.placeOrder(L.id, b));
  const lo = String(r.order.id); assert.equal(await copiedOpen(f1.id), 1); assert.equal(await copiedOpen(f2.id), 1);
  // the leader can no longer afford it; the book comes down through 90: only the leader's order is tried, and the engine cancels it
  await db.q('UPDATE trade_accounts SET balance=5 WHERE id=$1', [L.id]);
  F.set('BTC-PERP', { mid: 89.85, mark: 89.85, oracle: 89.85 }); F.setBook('BTC-PERP', ladder(89.7, 0.1, 50, 30, -1), ladder(89.8, 0.1, 50, 30, 1));
  await E.execResting(lo, L.id);
  const lr = await db.one('SELECT status, reason FROM trade_orders WHERE id=$1', [lo]); assert.equal(lr.status, 'cancelled'); assert.match(lr.reason, /^Cancelled when it would fill: Not enough margin/);
  prices();
  // asked for another account (here a follower, which leads nothing): the scan is narrowed to that leader's followers and finds nothing
  assert.equal(await fan.sysCancels(f1.id), 0); assert.equal(await db.one("SELECT 1 FROM copy_actions WHERE leader_acct=$1 AND leader_cid=$2", [L.id, 'sys-' + lo]), null);
  // the leader's 'acct' event (what start() wires): the scan for that leader runs at once
  fan.personalCheck(L.id); for (let i = 0; i < 50 && !(await db.one("SELECT 1 FROM copy_actions WHERE leader_acct=$1 AND leader_cid=$2", [L.id, 'sys-' + lo])); i++) await sleep(20);
  await sleep(20); await fan.drain();
  assert.equal(await copiedOpen(f1.id), 0, 'the copy is cancelled'); assert.equal(await copiedOpen(f2.id), 0);
  const a = await db.one("SELECT * FROM copy_actions WHERE leader_acct=$1 AND leader_cid=$2", [L.id, 'sys-' + lo]); assert.equal(a.kind, 'cancel'); assert.equal(a.payload.sys, true); assert.match(a.payload.why, /Not enough margin/);
  const rs = await results(a.id); assert.equal(rs.length, 2); for (const x of rs) { assert.equal(x.status, 'done'); assert.equal(x.reason, "The leader's order was cancelled, so its copy was cancelled too."); }
  const bell = NOTES.find((n) => n.title === 'Copy Trading: Copies Cancelled'); assert.ok(bell); assert.equal(bell.body, "The leader's BTC-USD order on Practice was cancelled, so its copies were cancelled too.");
  // once per order: the sweeper's scan finds nothing more
  assert.equal(await fan.sysCancels(null).then(() => db.one("SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1 AND kind='cancel'", [L.id])).then((x) => x.n), 1);
  // the trader's own cancel is copied as it happens; the scan never adds a second one
  await db.q('UPDATE trade_accounts SET balance=50000 WHERE id=$1', [L.id]);
  const b2 = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 89 }; const r2 = await lead('order', L, b2, () => E.placeOrder(L.id, b2));
  assert.equal(await copiedOpen(f1.id), 1);
  const id2 = String(r2.order.id); const since = await maxAct(); await fan.wrap('cancel', await rowOf(L.id), { id: id2 }, () => E.cancel(L.id, id2));
  await fan.sysCancels(L.id); await settle(L, since);
  assert.equal(await copiedOpen(f1.id), 0); assert.ok(!(await db.one("SELECT 1 FROM copy_actions WHERE leader_cid=$1", ['sys-' + id2])), 'no system cancel for the trader\'s own');
  await CG.end(uid, g.id); await sleep(30); await fan.drain();
});

// System switch-off on the external engine: the switch-off stop job runs (our code relies on that engine to cancel on a breach, and a
// switched-off follower no longer gets the leader's cancels); on our engine it doesn't (the engine cancels everything itself)
T2('system switch-off: the stop job is queued on the external engine only', async () => {
  const uid = await user(); const ext = () => 'qa-ext-' + crypto.randomBytes(4).toString('hex');
  const L = await acct(uid, 50000, { engine: 'pte', ext: ext() }); const f = await acct(uid, 50000, { engine: 'pte', ext: ext() });
  const g = await CG.create(uid, { leader: L.id, followers: [f.id], consent: true });
  await CG.memberOff(f.id, 'Switched off: this account breached a rule.');
  const q = await db.all("SELECT * FROM copy_actions WHERE group_id=$1 AND kind='stop' AND leader_cid LIKE 'off-%'", [g.id]); assert.equal(q.length, 1);
  assert.equal(q[0].payload.stop.system, true); assert.equal(q[0].payload.stop.off, true); assert.equal(q[0].payload.stop.close, false);
  const L2 = await acct(uid, 50000); const f2 = await acct(uid, 50000); const g2 = await CG.create(uid, { leader: L2.id, followers: [f2.id], consent: true });
  await CG.memberOff(f2.id, 'Switched off: this account breached a rule.');
  assert.equal((await db.all("SELECT 1 FROM copy_actions WHERE group_id=$1 AND kind='stop'", [g2.id])).length, 0, 'our engine: none');
  await db.q("UPDATE copy_actions SET state='done' WHERE group_id=$1", [g.id]);
});

// The trader's own cancel is copied as it happens; when the copy is still open 10 s after the group's queue finished (that cancel
// failed), the scan cancels it once more, once per order (leader_cid 'retry-<order id>')
T2('a copied cancel that failed: the copy is cancelled once more after 10 s, once', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0]; NOTES.length = 0;
  const b = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 88 }; const r = await lead('order', S.L, b, () => E.placeOrder(S.L.id, b));
  const id = String(r.order.id); assert.equal(await copiedOpen(f.id), 1);
  // the follower's cancel fails while the leader's cancel is copied
  const real = E.cancel; E.cancel = async (acct, oid) => { if (+acct === f.id) throw new Error('engine down'); return real(acct, oid); };
  try { await lead('cancel', S.L, { id }, () => real(S.L.id, id)); } finally { E.cancel = real; }
  const ca = await lastAction(S.L.id, 'cancel'); assert.equal((await results(ca.id))[0].status, 'failed'); assert.equal(await copiedOpen(f.id), 1, 'still open');
  // within 10 s: nothing yet
  await fan.sysCancels(null); assert.ok(!(await db.one('SELECT 1 FROM copy_actions WHERE leader_cid=$1', ['retry-' + id])));
  // 10 s later (the leader's cancel moved back in time) the scan cancels the copy once more
  await db.q("UPDATE trade_orders SET updated_at = now() - interval '11 seconds' WHERE id=$1", [id]);
  await fan.sysCancels(null); await sleep(20); await fan.drain();
  assert.equal(await copiedOpen(f.id), 0, 'cancelled on the retry');
  const ra = await db.one('SELECT * FROM copy_actions WHERE leader_cid=$1', ['retry-' + id]); assert.equal(ra.payload.retry, true); assert.equal(ra.payload.sys, true);
  assert.equal((await results(ra.id))[0].reason, "The leader's order was cancelled, so its copy was cancelled too.");
  await fan.sysCancels(null); assert.equal((await db.one("SELECT count(*)::int n FROM copy_actions WHERE leader_cid LIKE 'retry-%' AND leader_acct=$1", [S.L.id])).n, 1, 'once per order');
  assert.ok(!(await db.one('SELECT 1 FROM copy_actions WHERE leader_cid=$1', ['sys-' + id])), 'never as a system cancel');
});

T2('copied TP / SL result says Set, Moved or Removed', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 });
  const tp = async (x) => { await lead('tpsl', S.L, Object.assign({ market: 'BTC-PERP' }, x), () => E.setPositionTpSl(S.L.id, 'BTC-PERP', x)); return (await results((await lastAction(S.L.id, 'tpsl')).id))[0].reason; };
  assert.equal(await tp({ tp: 120, sl: 85 }), 'Set the TP / SL on the copied position.');
  assert.equal(await tp({ tp: 121, sl: 84 }), 'Moved the TP / SL on the copied position.');
  assert.equal(await tp({ tp: null, sl: null }), 'Removed the TP / SL on the copied position.');
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND type IN ('tp','sl') AND status='open'", [f.id])).n, 0);
});

// a paused group tells SkyX whether the trader can resume it now, else the server's own reason (the same sentence resume() refuses with)
T2('paused group view: resume ok for a trader pause; the refusal for a payout or a staff pause', async () => {
  const S = await setup(50000, [100000]);
  await CG.pause(S.uid, S.g.id); let g = (await CG.list(S.uid)).groups[0]; assert.deepEqual(g.resume, { ok: true, why: null });
  await db.q("UPDATE trade_accounts SET pay_lock='P-QARES' WHERE id=$1", [S.L.id]);
  g = (await CG.list(S.uid)).groups[0]; assert.equal(g.resume.ok, false);
  await assert.rejects(CG.resume(S.uid, S.g.id), (e) => e.message === g.resume.why, 'the view shows exactly what resume answers');
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [S.L.id]); await CG.resume(S.uid, S.g.id);
  assert.equal((await CG.list(S.uid)).groups[0].resume, undefined, 'only on a paused group');
  await CG.pause(null, S.g.id, { by: 'staff', reason: 'Paused by FundedSky Support.' });
  g = (await CG.list(S.uid)).groups[0]; assert.deepEqual(g.resume, { ok: false, why: 'FundedSky Support paused copying for this group. Contact Support to resume it.' });
  await CG.end(S.uid, S.g.id); await sleep(30); await fan.drain();
});

// crash recovery of an intent on our engine: a resting order that reduces (nothing filled) is sized from the leader's position at that time
T2('resolveIntent: an unfilled resting reducing order is copied as a close, not as an opening order', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 2);
  const b = { cid: cid(), market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 1, px: 110 }; await E.placeOrder(S.L.id, b);
  await db.q("UPDATE copy_members SET joined_at = now() - interval '1 hour' WHERE group_id=$1", [S.g.id]);
  const i = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,leader_cid,payload,state,created_at) VALUES($1,$2,'order','BTC-PERP',$3,$4,'intent',now() - interval '5 minutes') RETURNING id", [S.g.id, S.L.id, b.cid, JSON.stringify(b)]);
  await fan.kick(S.g.id); await fan.drain();
  const a = await db.one('SELECT * FROM copy_actions WHERE id=$1', [i.id]); near(+a.payload.res.psz, 1);
  const r = (await results(i.id))[0]; assert.equal(r.status, 'resting', JSON.stringify(r));
  const o = await db.one('SELECT * FROM trade_orders WHERE id=$1', [r.follower_order_id]); assert.equal(o.reduce_only, true); near(+o.sz, 2); near(+o.px, 110); assert.equal(o.side, 'sell');
});

// Close Copied Positions At Market closes only what the group being stopped copied (owner, Dec 29 2026): a position kept from an
// earlier group is the trader's own now, and stays
T2('stop with close: only this group\'s copies close; a position kept from an earlier group stays', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 2);
  await CG.end(S.uid, S.g.id, { positions: 'keep' }); await sleep(30); await fan.drain(); near(await pos(f.id), 2, 1e-9);
  const L2 = await acct(S.uid, 50000); const g2 = await CG.create(S.uid, { leader: L2.id, followers: [f.id], consent: true }); await fan.loadLeaders();
  const eb = { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'market', sz: 1 }; await lead('order', L2, eb, () => E.placeOrder(L2.id, eb)); near(await pos(f.id, 'ETH-PERP'), 2);
  const lim = { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 80 }; await lead('order', L2, lim, () => E.placeOrder(L2.id, lim));
  await CG.end(S.uid, g2.id, { positions: 'close' }); await sleep(30); await fan.drain();
  near(await pos(f.id, 'ETH-PERP'), 0, 1e-9); near(await pos(f.id), 2, 1e-9);
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_orders WHERE acct_id=$1 AND status='open' AND cid LIKE 'cp\\_%'", [f.id])).n, 0, 'its copied pending order is cancelled');
  const r = await db.one("SELECT r.* FROM copy_results r JOIN copy_actions a ON a.id=r.action_id WHERE a.kind='stop' AND a.group_id=$1", [g2.id]);
  assert.equal(r.code, 'stop_closed'); assert.match(r.reason, /Closed 1 copied position at market\. Cancelled 1 copied pending order\./); near(+r.size, 2);
});

// ordinary leader closes count only the current group's copies too (owner, Dec 29 2026): size kept from an earlier group is the follower's own
T2('leader closes in a later group: partial, full and a flip close only this group\'s copies; the earlier group\'s size stays', async () => {
  prices(); const S = await setup(50000, [100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 2);
  await CG.end(S.uid, S.g.id, { positions: 'keep' }); await sleep(30); await fan.drain(); near(await pos(f.id), 2, 1e-9);
  const L2 = await acct(S.uid, 50000); await CG.create(S.uid, { leader: L2.id, followers: [f.id], consent: true }); await fan.loadLeaders();
  await order(L2, { side: 'buy', sz: 1 }); near(await pos(f.id), 4);
  await order(L2, { side: 'sell', sz: 0.5, reduceOnly: true }); near(await pos(f.id), 3, 1e-9, 'half of this group\'s 2');
  const c = cid(); await lead('close', L2, { market: 'BTC-PERP', cid: c }, () => E.closePosition(L2.id, 'BTC-PERP', c)); near(await pos(f.id), 2, 1e-9);
  const r = (await results((await lastAction(L2.id, 'close')).id))[0]; assert.equal(r.status, 'done'); near(+r.filled, 1);
  // a flip in this group: its closing part closes only this group's copy, the kept 2 are not closed
  await order(L2, { side: 'buy', sz: 1 }); await order(L2, { side: 'sell', sz: 3 }); near(await pos(L2.id), -2);
  near(await pos(f.id), -2, 1e-9, 'the flip closes this group\'s 2 and opens 4: kept 2 + 2 - 2 - 4');
});

// the CURRENT stay only: a follower removed with keep and added back to the same group owns what its earlier stay copied
T2('removed with keep and added back: leader closes and Close Copied Positions touch only the current stay\'s copies', async () => {
  prices(); const S = await setup(50000, [100000, 100000]); const f = S.F[0];
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 2);
  await CG.removeMember(S.uid, S.g.id, f.id, { positions: 'keep' }); await sleep(30); await fan.drain(); near(await pos(f.id), 2, 1e-9);
  await CG.addMember(S.uid, S.g.id, f.id, { consent: true });
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 4);
  const c = cid(); await lead('close', S.L, { market: 'BTC-PERP', cid: c }, () => E.closePosition(S.L.id, 'BTC-PERP', c));
  near(await pos(S.L.id), 0); near(await pos(f.id), 2, 1e-9); near(await pos(S.F[1].id), 0, 1e-9);
  await order(S.L, { side: 'buy', sz: 1 }); near(await pos(f.id), 4);
  await CG.removeMember(S.uid, S.g.id, f.id, { positions: 'close' }); await sleep(30); await fan.drain();
  near(await pos(f.id), 2, 1e-9);
  const r = await db.one("SELECT r.* FROM copy_results r JOIN copy_actions a ON a.id=r.action_id WHERE a.kind='stop' AND r.follower_acct=$1 ORDER BY r.id DESC LIMIT 1", [f.id]);
  assert.equal(r.code, 'stop_closed'); near(+r.size, 2);
});

// Too Small: the sentence and the stored size carry the amount it would have been (not rounded to the step), so bell, toast and history match
T2('too small: the amount in the sentence and in size is the unrounded copy size', async () => {
  prices(); const S = await setup(50000, [1000]); const f = S.F[0]; NOTES.length = 0;
  const eb = { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'market', sz: 0.2 }; await lead('order', S.L, eb, () => E.placeOrder(S.L.id, eb));
  const r = (await results((await lastAction(S.L.id, 'order')).id))[0];
  assert.equal(r.code, 'too_small'); assert.equal(r.reason, "0.004 ETH is below ETH-USD's minimum size. It won't be placed later."); near(+r.size, 0.004);
  await sleep(20); assert.ok(NOTES.some((n) => n.body.includes("0.004 ETH is below ETH-USD's minimum size.")), 'the bell says the same');
});

// a group change reaches an open SkyX on every account of the group (stream event 'copy' { kind: 'group' })
T2('group change: one stream event per account of the group', async () => {
  const S = await setup(50000, [100000, 50000]); TOASTS.length = 0;
  fan.groupChanged({ action: 'off', group: S.g.id, accts: [S.F[0].id], by: 'staff' }); await sleep(100);
  const ev = TOASTS.filter((x) => x.kind === 'group' && x.group === S.g.id);
  assert.deepEqual(ev.map((x) => x.acct).sort(), [S.L.id, ...S.F.map((x) => x.id)].sort()); assert.ok(ev.every((x) => x.action === 'off' && x.by === 'staff'));
});

// ---------- part 3: the external engine (in-process fake) ----------
const PTE = { fake: null, api: null, market: null, client: null, prio: [] };
const PINS = { 'BTC-PERP': { id: 'BTC-PERP', pteId: 'BTCUSDT-PERP', label: 'BTC-USD', step: '0.001', tick: '0.1', minQty: 0.001, maxLev: 100, mmr: 0.005 } };
T2('external engine: followers copy through tradeapi at trade priority; closes proportional; manual size stays', async () => {
  PTE.fake = await require('../dev/pte-fake/server').start({ port: 0, delayMs: 0 }); process.env.PTE_BASE = PTE.fake.url;
  const client = require('../../server/pte/client'); client.configure({ log: () => {} }); client.setCredentials(async () => ({ gatewayUrl: '', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  const spy = Object.assign(Object.create(client), { call: (m, p, o) => { if (String(p).includes('/accounts/fs-QA-CF')) PTE.prio.push((o && o.prio) || null); return client.call(m, p, o); } });
  const mark = () => PTE.fake.state.mark('BTCUSDT-PERP');
  await fetch(PTE.fake.url + '/_fake/mark', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ instrumentId: 'BTCUSDT-PERP', price: 65000 }) });
  PTE.market = { ready: async () => {}, has: (id) => !!PINS[id], instrument: (id) => PINS[id] || null, quote: () => ({ mark: mark(), mid: mark(), midAt: Date.now() }), ticker: async () => null, watch: () => () => {}, mids: () => ({}), check: () => {}, ourId: (x) => (x === 'BTCUSDT-PERP' ? 'BTC-PERP' : null) };
  PTE.api = require('../../server/pte/tradeapi').create({ client: () => spy, market: () => PTE.market,
    feed: () => ({ instrument: (id) => (id === 'BTC-PERP' ? { id, sym: 'BTC', cat: 'crypto', maxLev: 50 } : null), quote: () => ({ oi: 1e6, mark: mark() }) }),
    eng: () => ({ controls: async () => ({ markets: {} }), config: async () => ({ maxOpenOrders: 50, minNotional: 10, takerBps: 4.5, makerBps: 1.5, thinOiPct: 0 }), statusNow: () => 'open', marketMaxLev: () => 20, thinOf: () => null, marketStatus: () => ({}) }),
    db: () => db, api: () => ({ gate: () => {}, reasonOf: () => null }), audit: async () => {}, notify: async () => {}, settleMs: 400, pollMs: 10, syncWaitMs: 200, warnEveryMs: 0, cancelTtlMs: 1500 });
  const uid = await user(); const mk = async (start) => {
    const ext = 'fs-QA-CF-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    await client.call('POST', '/v1/accounts', { as: { role: 'platform', subject: 'fs-backend' }, read: false, body: { accountId: ext, traderId: 'u' + uid, initialBalance: String(start), config: { maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', phase: 'challenge-1', dailyLossRate: '0.05', maxDrawdownRate: '0.1', profitTargetRate: '0.08' } } });
    return acct(uid, start, { engine: 'pte', ext });
  };
  const L = await mk(50000); const f = await mk(100000);
  const g = await CG.create(uid, { leader: L.id, followers: [f.id], consent: true }); assert.equal(g.engine, 'pte'); await fan.loadLeaders();
  const place = async (row, b) => { const body = Object.assign({ cid: cid(), market: 'BTC-PERP', type: 'market' }, b); return lead('order', row, body, (info) => PTE.api.placeOrder(row, body, info)); };
  const qty = async (row) => { const b = await PTE.api.copyBook(row, 'BTC-PERP'); return b.pos; };
  PTE.prio.length = 0;
  // an order that only opens: no copyBook (three engine reads) per follower, the instrument list gives the size step
  const book0 = PTE.api.copyBook; let books = 0; PTE.api.copyBook = (...x) => { books++; return book0(...x); };
  await place(L, { side: 'buy', sz: 0.1 }); PTE.api.copyBook = book0; assert.equal(books, 0, 'no copyBook for an opening order');
  let act = await lastAction(L.id, 'order'); assert.equal(+act.payload.res.psz, 0, 'the position before comes back from tradeapi (info.psz)');
  let r = (await results(act.id))[0]; assert.equal(r.status, 'done', JSON.stringify(r)); near(+r.filled, 0.2); assert.match(r.follower_order_id, /^cp_/); near(await qty(f), 0.2);
  const fol = PTE.prio.slice(); assert.ok(fol.length > 0 && fol.filter((p) => p === 'trade').length >= 3, 'follower calls at trade priority: ' + fol.join(','));
  // manual on the follower, then the leader closes half and then all
  await PTE.api.placeOrder(await rowOf(f.id), { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.05 }); near(await qty(f), 0.25);
  await place(L, { side: 'sell', sz: 0.05, reduceOnly: true }); near(await qty(f), 0.15);
  const c = cid(); await lead('close', L, { market: 'BTC-PERP', cid: c }, (info) => PTE.api.closePosition(L, { market: 'BTC-PERP', cid: c }, info));
  near(await qty(L), 0); near(await qty(f), 0.05, 1e-9);
  act = await lastAction(L.id, 'close'); r = (await results(act.id))[0]; assert.equal(r.status, 'done'); near(+r.filled, 0.1);
  // leverage is fixed on this engine: never captured
  const n = (await db.one('SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1', [L.id])).n;
  await fan.wrap('leverage', L, { market: 'BTC-PERP', lev: 3 }, () => PTE.api.setLeverage(L, { market: 'BTC-PERP', lev: 3 }));
  assert.equal((await db.one('SELECT count(*)::int n FROM copy_actions WHERE leader_acct=$1', [L.id])).n, n);
});

// ---------- part 4: capture through the lane server's routes ----------
const PORT = parseInt(process.env.FS_PORT || '0', 10); const HOST = `trade.fundedsky.localhost:${PORT}`;
function req(method, path, tok, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body); const headers = { Host: HOST, Accept: 'application/json', Cookie: 'fs_sess=' + tok };
    if (method !== 'GET') { headers.Origin = 'http://' + HOST; headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data || ''); }
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => { let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; }); res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); }); });
    r.on('error', reject); r.setTimeout(20000, () => r.destroy(new Error('timeout'))); r.end(data || undefined);
  });
}
test('http: a leader order through /api/trade/order is copied by the server; a cp_ id from a browser is refused; another trader 404', async (t) => {
  if (!DB_OK || !PORT) return t.skip('no lane server (FS_PORT)');
  const up = await req('GET', '/api/trade/markets', 'none').then((r) => r.status === 200).catch(() => false); if (!up) return t.skip('lane server not up');
  const uid = await user(); const tok = 'qa-cf-' + crypto.randomBytes(16).toString('hex');
  await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok, uid]);
  const L = await acct(uid, 50000); const f = await acct(uid, 100000);
  let r = await req('POST', '/api/trade/copy/group', tok, { leader: L.id, followers: [f.id] }); assert.equal(r.status, 400, 'consent needed'); assert.match(r.json.error, /Tick the box/);
  r = await req('POST', '/api/trade/copy/group', tok, { leader: L.id, followers: [f.id], consent: true }); assert.equal(r.status, 200, JSON.stringify(r.json));
  const mk = (await req('GET', '/api/trade/markets', tok)).json.markets.find((m) => m.id === 'BTC-PERP') || (await req('GET', '/api/trade/markets', tok)).json.markets[0];
  r = await req('POST', '/api/trade/order', tok, { acct: L.id, cid: 'cp_' + crypto.randomBytes(15).toString('hex'), market: mk.id, side: 'buy', type: 'market', sz: mk.sizeStep * 10 }); assert.equal(r.status, 400, 'cp_ ids are the fan-out\'s');
  const sz = Math.max(mk.sizeStep, +(20 / mk.mid).toFixed(mk.szDec)) * 2;
  r = await req('POST', '/api/trade/order', tok, { acct: L.id, cid: cid(), market: mk.id, side: 'buy', type: 'market', sz }); assert.equal(r.status, 200, JSON.stringify(r.json));
  let res = null; for (let i = 0; i < 60 && !res; i++) { await sleep(100); res = await db.one('SELECT r.* FROM copy_results r JOIN copy_actions a ON a.id=r.action_id WHERE a.leader_acct=$1', [L.id]); }
  assert.ok(res, 'copied by the server'); assert.equal(res.status, 'done', JSON.stringify(res)); near(+res.filled, +(sz * 2).toFixed(mk.szDec), 1e-9);
  const other = await user(); const tok2 = 'qa-cf-' + crypto.randomBytes(16).toString('hex'); await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok2, other]);
  r = await req('GET', '/api/trade/copy/activity?group=' + r.json.order.id, tok2); assert.ok([400, 404].includes(r.status));
  r = await req('POST', '/api/trade/close', tok, { acct: L.id, market: mk.id, cid: cid() }); assert.equal(r.status, 200);
  for (let i = 0; i < 60; i++) { await sleep(100); if (!(await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1', [f.id]))) break; }
  assert.equal(await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1', [f.id]), null, 'the follower closed its copy');
  await db.q('DELETE FROM sessions WHERE token = ANY($1)', [[tok, tok2]]);
});
