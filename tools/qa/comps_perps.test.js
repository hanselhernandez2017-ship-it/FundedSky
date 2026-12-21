#!/usr/bin/env node
// Competitions and rewards on the Classic plan (owner, Dec 21 2026; docs/plans/perps-alignment-inventory.md areas 2 and 4):
//   1. prize labels name the plan; words and old saved prizes read as Classic
//   2. competition sizes and account prizes: only sizes Classic sells on FundedSky Trade (a retired $150K is refused, never mapped);
//      ended competitions keep their history
//   3. sendPrize: a free evaluation prize is a code for that plan and size only (meta.plan), a funded prize opens Classic
//   4. the C-08 one-time prize fix ($150K funded -> $200K Classic funded): only while unsent, idempotent, audited, winner told
//   5. the reward rename (Free $25K Classic Evaluation) and rewards carrying a plan
//   6. movePerps: a live competition's futures-era account is closed and a FundedSky Trade one opens; ranking counts one entry
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/comps_perps.test.js
//
// Local database only, with a fake price feed (no outside service; test users have *.fundedsky.test addresses, which mail.t never
// sends to). Every row it makes is removed and every kv key it touches is put back at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const CO = require('../../server/comps');
const ENG = require('../../server/trade/engine');
const PW = require('../../server/perpsw');

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
let db, core, B, CP; const USERS = []; const KV_BACK = {}; const COMP_IDS = [];
const KV_KEYS = ['content.competitions', 'store.competitions.winners', 'content.rewards', 'migr.comps.c08prize.v1', 'migr.rewards.classic.v1', 'migr.comps.perps.C-T9.v1', 'migr.comps.perps.C-T8.v1', 'settings.flags'];

async function mkUser() {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,kyc_status,status) VALUES($1,$2,'x','Comps','Test','trader',true,'verified','active') RETURNING id", ['T-CP' + tag, 'comps-' + tag + '@qa.fundedsky.test']);
  USERS.push(u.id); return u.id;
}
const kvPut = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]);
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const reset = async () => { require('../../server/content').reset(); };
const comp = (o) => Object.assign({ id: 'C-T1', n: 'Test Cup', st: 'upcoming', startAt: '2099-01-01', endAt: '2099-01-05', size: '$50K practice account', entry: 'Free', prizes: [{ type: 'funded', size: 100000 }], rule: 'Highest profit' }, o);

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge'); CP = require('../../server/compsperps');
  const F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); F.Q.set('BTC-PERP', { id: 'BTC-PERP', mid: 100, mark: 100, oracle: 100, bid: 100, ask: 100, oi: 1e9, funding: 0, halted: false, haltWhy: '' });
  const E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E); PW.setEngine(E);
  for (const k of KV_KEYS) KV_BACK[k] = (await db.one('SELECT v FROM kv WHERE k=$1', [k])) || null;
  await kvPut('settings.flags', Object.assign({}, (await kvGet('settings.flags')) || {}, { competitions: false }));
  await core.catalog(true);
});
test.after(async () => {
  if (!DB_OK) return;
  const accts = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [USERS])).map((r) => r.id);
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [accts])).map((x) => 'T' + x.id);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [accts.concat(tids, COMP_IDS)]).catch(() => {});
  await db.q("DELETE FROM audit WHERE (action='competition.prize_fix' AND target='C-08') OR (action='content.rewards.classic' AND target='content') OR (action='competition.prize' AND target='C-08')").catch(() => {});
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [accts]);
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [accts]);
  await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM comp_ranks WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  for (const [k, v] of Object.entries(KV_BACK)) { if (v) await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v.v)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]); }
  await db.end();
});

// ---------- pure ----------
test('prize labels name the Classic plan; words and plan-less saved prizes read as Classic', () => {
  assert.equal(CO.prizeLabel({ type: 'funded', size: 200000 }), '$200K Classic Funded Account');
  assert.equal(CO.prizeLabel({ type: 'eval', size: 25000, plan: 'classic' }), 'Free $25K Classic Evaluation');
  assert.equal(CO.prizeLabel({ type: 'credits', amount: 5000 }), '5,000 Credits');
  assert.deepEqual(CO.prizeFromText('$50K Funded Account'), { type: 'funded', size: 50000, plan: 'classic' });
  assert.deepEqual(CO.prizeFromText('$200K Classic Funded Account'), { type: 'funded', size: 200000, plan: 'classic' });
  assert.deepEqual(CO.prizeFromText('Free $25K Classic Evaluation'), { type: 'eval', size: 25000, plan: 'classic' });
  assert.deepEqual(CO.cleanPrize({ type: 'eval', size: 25000 }, 0), { type: 'eval', size: 25000, plan: 'classic' });
  assert.equal(CO.prizeText([{ type: 'funded', size: 50000 }, { type: 'funded', size: 50000 }]), '2 × $50K Classic Funded Accounts');
});
test('prize words: display names new and old map to plan ids; "Starter" is never the retired futures id', () => {
  const plan = (t) => (CO.prizeFromText(t) || {}).plan;
  assert.equal(plan('$50K Starter Funded Account'), 'sprint'); assert.equal(plan('Free $25K starter Evaluation'), 'sprint');
  assert.equal(plan('$50K Sprint Funded Account'), 'sprint');
  assert.equal(plan('$50K Classic Funded Account'), 'classic'); assert.equal(plan('Free $10K CLASSIC Evaluation'), 'classic');
  assert.equal(plan('$100K Pro Funded Account'), 'wide'); assert.equal(plan('Free $5K Wide Evaluation'), 'wide');
  assert.equal(plan('$50K classic Funded Account'), 'classic'); assert.equal(plan('$50K wide Funded Account'), 'wide');
  for (const t of ['$50K Starter Funded Account', 'Free $25K Starter Evaluation']) assert.notEqual(plan(t), 'starter');
});
test('rules text says FundedSky Trade, Classic, closed profit, mark-price close at the end, a breach ends the entry, UTC', () => {
  const t = CO.RULES_TEXT.join(' ');
  for (const re of [/FundedSky Trade/, /Classic/, /closed profit/, /mark price/, /ends the entry/, /UTC/]) assert.match(t, re);
  assert.doesNotMatch(t, /Eastern|futures|contract/i);
});

// ---------- database ----------
T2('validate: sizes Classic sells only, a retired $150K is refused (account and prizes); ended competitions keep their history', async () => {
  const cat = await core.catalog();
  assert.deepEqual(CO.compSizes(cat), [5000, 10000, 25000, 50000, 100000, 200000]);
  const ok = await CO.validate([comp({ size: '$200K practice account', prizes: [{ type: 'funded', size: 200000 }, { type: 'eval', size: 5000 }] })]);
  assert.equal(ok[0].size, '$200K Classic practice account'); assert.equal(ok[0].prizes[1].plan, 'classic'); assert.equal(ok[0].prize, '$200K Classic Funded Account + 1 more');
  await assert.rejects(CO.validate([comp({ size: '$150K practice account' })]), /no \$150K Classic account on FundedSky Trade/);
  await assert.rejects(CO.validate([comp({ prizes: [{ type: 'funded', size: 150000 }] })]), /prize 1: there is no \$150K Classic account on sale/);
  await assert.rejects(CO.validate([comp({ prizes: [{ type: 'eval', size: 25000, plan: 'prime' }] })]), /account prizes are Classic accounts/);
  await assert.rejects(CO.validate([comp({ st: 'live', startAt: '2026-12-01', size: '$150K practice account' })]), /\$150K/);
  const ended = await CO.validate([comp({ st: 'ended', startAt: '2026-11-01', endAt: '2026-11-05', size: '$150K practice account', prizes: [{ type: 'funded', size: 150000 }] })]);
  assert.equal(ended[0].prizes[0].size, 150000, 'history is kept as saved');
  // prize words with the new display names (no prizes list): read, not refused as an unknown plan
  for (const [w, id] of [['Starter', 'sprint'], ['Classic', 'classic'], ['Pro', 'wide']]) {
    const v = await CO.validate([comp({ prizes: undefined, prize: `$50K ${w} Funded Account` })]); assert.equal(v[0].prizes[0].plan, id, w);
  }
});

T2('sendPrize: an evaluation prize is a code for the Classic plan and size only; a funded prize opens a passed Classic account', async () => {
  const uid = await mkUser(); const id = 'C-T2'; COMP_IDS.push(id);
  await kvPut('content.competitions', [comp({ id, st: 'ended', startAt: '2026-11-01', endAt: '2026-11-05', prizes: [{ type: 'eval', size: 25000 }, { type: 'funded', size: 50000 }] })]); await reset();
  await kvPut('store.competitions.winners', { [id]: [{ place: '1st', pos: 1, rank: 1, prize: 'Free $25K Classic Evaluation', type: 'eval', size: 25000, uid, pnl: 10, status: 'Waiting' }, { place: '2nd', pos: 2, rank: 2, prize: '$50K Classic Funded Account', type: 'funded', size: 50000, uid, pnl: 5, status: 'Waiting' }] });
  const w = await CO.sendPrize(id, 1, null);
  const cp = await db.one('SELECT * FROM coupons WHERE code=$1', [w.code]); assert.equal(cp.kind, 'free_eval'); assert.equal(cp.meta.plan, 'classic'); assert.equal(cp.size, 25000);
  const wide = await core.priceCart([{ plan: 'wide', size: 25000, qty: 1 }], { coupon: w.code, userId: uid }).then(() => null, (e) => e);
  assert.ok(wide && /Free \$25K Classic Evaluation/.test(wide.message), 'the code is refused on Wide: ' + (wide && wide.message));
  const cls = await core.priceCart([{ plan: 'classic', size: 25000, qty: 1 }], { coupon: w.code, userId: uid });
  assert.equal(Number(cls.total), 0);
  const f = await CO.sendPrize(id, 2, null); const a = await db.one('SELECT * FROM accounts WHERE id=$1', [f.account]);
  assert.equal(a.plan, 'classic'); assert.equal(Number(a.size), 50000); assert.equal(a.phase, 'passed');
});

T2('C-08 fix: $150K funded 1st prize becomes $200K Classic funded once, winner record follows, audited and told; never when sent', async () => {
  const uid = await mkUser();
  const C08 = comp({ id: 'C-08', n: 'Black Friday Sprint', st: 'ended', startAt: '2026-11-27', endAt: '2026-11-30', size: '$25K practice account', prizes: [{ type: 'funded', size: 150000 }, { type: 'funded', size: 100000 }, { type: 'eval', size: 25000 }] });
  // sent: nothing changes
  await kvPut('content.competitions', [C08]); await reset(); await db.q("DELETE FROM kv WHERE k='migr.comps.c08prize.v1'");
  await kvPut('store.competitions.winners', { 'C-08': [{ place: '1st', pos: 1, rank: 1, prize: '$150K Funded Account', type: 'funded', size: 150000, uid, pnl: 900, status: 'Sent' }] });
  assert.equal((await CP.prizeFix()).result, 'skipped');
  assert.equal((await kvGet('content.competitions'))[0].prizes[0].size, 150000);
  // unsent: changed once
  await db.q("DELETE FROM kv WHERE k='migr.comps.c08prize.v1'");
  await kvPut('store.competitions.winners', { 'C-08': [{ place: '1st', pos: 1, rank: 1, prize: '$150K Funded Account', type: 'funded', size: 150000, uid, pnl: 900, status: 'Waiting' }] });
  const r = await CP.prizeFix(); assert.equal(r.result, 'changed'); assert.equal(r.to, '$200K Classic Funded Account'); assert.equal(r.winner, uid);
  const L = await kvGet('content.competitions'); assert.deepEqual(L[0].prizes[0], { type: 'funded', size: 200000, plan: 'classic' }); assert.match(L[0].prize, /^\$200K Classic Funded Account \+ 2 more$/);
  const W = (await kvGet('store.competitions.winners'))['C-08'][0]; assert.equal(W.size, 200000); assert.equal(W.plan, 'classic'); assert.equal(W.prize, '$200K Classic Funded Account'); assert.equal(W.was, '$150K Funded Account');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='competition.prize_fix' AND target='C-08'"));
  assert.ok(await db.one("SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE '%$200K Classic Funded Account%'", [uid]));
  assert.equal(await CP.prizeFix(), null, 'a second run does nothing');
  // and the prize can now be sent: a passed $200K Classic account
  const sent = await CO.sendPrize('C-08', 1, null); const a = await db.one('SELECT plan, size FROM accounts WHERE id=$1', [sent.account]);
  assert.equal(a.plan, 'classic'); assert.equal(Number(a.size), 200000);
});

T2('rewards: the free evaluation reward is renamed once to name Classic, carries plan classic, and its codes work on Classic only', async () => {
  await db.q("DELETE FROM kv WHERE k='migr.rewards.classic.v1'");
  await kvPut('content.rewards', [{ id: 'r4', n: 'Free $25K Evaluation', d: 'Any plan, $25K size.', pts: 6000, type: 'free_eval', value: 25000 }, { id: 'rx', n: 'My Own Free 10K', d: '', pts: 3000, type: 'free_eval', value: 10000 }]); await reset();
  const r = await CP.rewardsClassic(); assert.deepEqual(r.renamed, ['r4']); assert.deepEqual(r.kept, ['rx My Own Free 10K']);
  const L = await kvGet('content.rewards'); assert.equal(L[0].n, 'Free $25K Classic Evaluation'); assert.equal(L[0].d, 'Classic plan, $25K size.'); assert.equal(L[0].plan, 'classic');
  assert.equal(await CP.rewardsClassic(), null);
  await reset(); const R = await require('../../server/content').rewards(); assert.equal(R.find((x) => x.id === 'rx').plan, 'classic', 'a free evaluation reward defaults to Classic');
});

T2('movePerps: a live competition\'s futures account closes (Moved), a FundedSky Trade comp account opens, one entry on the board; only once', async () => {
  const uid = await mkUser(); const id = 'C-T9'; COMP_IDS.push(id);
  const today = CO.todayUTC();
  await kvPut('content.competitions', [comp({ id, n: 'December Test', st: 'live', startAt: '2026-12-01', endAt: '2099-12-31', size: '$100K practice account', prizes: [{ type: 'funded', size: 50000 }] })]); await reset();
  await db.q("UPDATE users SET settings = settings || jsonb_build_object('comps', jsonb_build_object($2::text, true)) WHERE id=$1", [uid, id]);
  const old = 'FS-QCP' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform,comp) VALUES($1,$2,'essential',100000,'evaluation','active',100000,101250,101250,97000,'Tradovate',$3)", [old, uid, id]);
  await db.q("DELETE FROM kv WHERE k='migr.comps.perps.C-T9.v1'");
  const r = await CP.movePerps(id); assert.equal(r.result, 'moved'); assert.equal(r.moved.length, 1); assert.equal(r.moved[0].pnl, 1250);
  const o = await db.one('SELECT phase, breach_reason, comp FROM accounts WHERE id=$1', [old]); assert.equal(o.phase, 'closed'); assert.equal(o.breach_reason, CP.MOVED);
  const n = await db.one('SELECT a.*, t.kind tkind FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.id=$1', [r.moved[0].to]);
  assert.equal(n.plan, 'classic'); assert.equal(Number(n.size), 100000); assert.equal(n.comp, id); assert.equal(n.tkind, 'comp'); assert.equal(n.platform, 'FundedSky Trade');
  const Bd = await CO.board(id); const mine = Bd.rows.filter((x) => x.uid === uid); assert.equal(mine.length, 1); assert.equal(mine[0].acct, n.id);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='competition.move_perps' AND target=$1", [id]));
  assert.deepEqual(await CO.sync().then((m) => m.filter(Boolean)), [], 'sync opens nothing more for the trader');
  assert.equal(await CP.movePerps(id), null, 'a second run does nothing');
  assert.ok(today);
});

T2('movePerps refuses quietly: not listed, not live, or the size is not on sale', async () => {
  assert.deepEqual(await CP.run({}).then((x) => Object.keys(x).filter((k) => k.startsWith('move:'))), []);
  const id = 'C-T8'; COMP_IDS.push(id);
  await kvPut('content.competitions', [comp({ id, st: 'ended', startAt: '2026-11-01', endAt: '2026-11-02' })]); await reset();
  await db.q("DELETE FROM kv WHERE k='migr.comps.perps.C-T8.v1'");
  assert.equal((await CP.movePerps(id)).result, 'skipped');
});
