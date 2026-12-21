#!/usr/bin/env node
// Tests for MOCK_DATA=wipe and wipe-dry (server/mock.js) and the guards that stop mock affiliates earning from real buyers.
// Runs on a SCRATCH COPY of a local database (never the one you point it at): <db>_mwt, made with pg_dump and dropped at the end
// (KEEP_DB=1 keeps it). The source should hold the mock data (MOCK_DATA=seed); if it doesn't, the copy is seeded first.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/mock_wipe.test.js
//
// Covers: the guards (mock affiliate codes refused at checkout and sign-up, no commission or referral credits for a mock referrer),
// a wipe that hits a real row pointing at mock data fails and changes nothing, the dry run reports and changes nothing, the wipe
// removes every mock row (FK tables and the tables with no FK), real rows stay apart from the documented safe changes (referrals
// cleared, mock-affiliate commission voided, competitions re-ranked, sent prizes kept and flagged), and a second wipe is a no-op.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execSync } = require('child_process');
const crypto = require('crypto');

// The database is read the way pg reads it (tools/dev/local-db.js: ?host=, ?hostaddr= and PGHOST count), so only a local one passes
const LOCALDB = require('../dev/local-db');
const SRC = process.env.DATABASE_URL || '';
const where = LOCALDB.check(SRC); const cs = where.ok ? require('pg-connection-string').parse(SRC) : {};
const OK = where.ok && /^fs(_[a-z0-9_]+)?$/.test(where.database) && /^[a-z0-9_]*$/.test(cs.user || '') && /^[0-9]*$/.test(String(cs.port || ''));
if (!OK) { console.error(`mock_wipe.test: set DATABASE_URL to a local fs or fs_<lane> database (${where.why || 'not an fs database'}). Skipping.`); process.exit(0); }
const SRC_DB = where.database; const SCRATCH = SRC_DB + '_mwt'; const PORT = cs.port || 5432; const USER = cs.user || 'postgres';
const HOST = where.host.startsWith('/') || where.host === 'localhost' ? '/tmp' : where.host;
const PG = `-h ${where.host.startsWith('/') ? where.host : HOST} -p ${PORT} -U ${USER}`;
const sh = (cmd) => execSync(cmd, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).toString();
sh(`dropdb ${PG} --if-exists --force ${SCRATCH}`);
sh(`createdb ${PG} ${SCRATCH}`);
sh(`pg_dump ${PG} --no-owner --no-privileges ${SRC_DB} | psql ${PG} -q -v ON_ERROR_STOP=1 ${SCRATCH} > /dev/null`);
process.env.DATABASE_URL = where.host.startsWith('/') ? `postgresql://${USER}@/${SCRATCH}?host=${encodeURIComponent(where.host)}&port=${PORT}` : `postgres://${USER}@${where.host === '::1' ? '[::1]' : where.host}:${PORT}/${SCRATCH}`;

const db = require('../../server/db');
const mock = require('../../server/mock');
const core = require('../../server/core');
const AFF = require('../../server/affiliates');
const comps = require('../../server/comps');
const LIKE = mock.LIKE; const MW = mock.MOCK_WHERE; // users aliased u, $1 = LIKE
const kv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const putKv = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]);
const quiet = () => {};

test.after(async () => {
  await db.pool.end().catch(() => {});
  if (process.env.KEEP_DB !== '1') sh(`dropdb ${PG} --if-exists --force ${SCRATCH}`);
});

// ---- the fixture: real traders, orders and competitions that touch mock rows ----
const F = {};
async function realUser(tag, extra) {
  const n = (await db.one("SELECT nextval('seq_tid') n")).n;
  return db.one(`INSERT INTO users(tid,email,pass_hash,first,last,country,role,verified,kyc_status,ref_code,referred_by,settings)
    VALUES($1,$2,'x','Real',$3,'United States','trader',true,'verified',$4,$5,'{}'::jsonb) RETURNING id, tid`, ['T-' + n, `mwt-${tag}-${n}@example.com`, tag, 'mwt' + n, extra && extra.referredBy || null]);
}
async function entrant(uid, comp, pnl, phase) {
  const cat = await core.catalog(); const p = comps.planFor(cat, 25000);
  const id = await core.createAccount(db, { userId: uid, plan: p.plan, size: p.size, platform: p.platform, addons: [], kind: 'evaluation' });
  await db.q("UPDATE accounts SET comp=$2, balance=start_bal+$3, phase=$4, breach_reason=CASE WHEN $4='closed' THEN 'Competition ended' END WHERE id=$1", [id, comp, pnl, phase || 'active']);
  await db.q("INSERT INTO trades(account_id,ts,day,instrument,side,qty,pnl,hold_min) VALUES($1, now() - interval '1 day', (now() - interval '1 day')::date, 'ES', 'Buy', 1, $2, 5)", [id, pnl]);
  // a FundedSky Trade account is ranked on its own fills (comps.board counts trade_fills from the trader's orders): one filled order
  const ta = await db.one('SELECT id FROM trade_accounts WHERE fs_account=$1', [id]);
  if (ta) { const o = await db.one("INSERT INTO trade_orders(acct_id,cid,market,side,type,sz,filled_sz,avg_px,lev,status,created_at) VALUES($1,$2,'BTC-PERP','buy','market',1,1,100,1,'filled',now() - interval '1 day') RETURNING id", [ta.id, 'mwt-' + id]);
    await db.q("INSERT INTO trade_fills(acct_id,order_id,market,side,px,sz,realized,created_at) VALUES($1,$2,'BTC-PERP','buy',100,1,$3,now() - interval '1 day')", [ta.id, o.id, pnl]); }
  return id;
}
// rows of real traders that must come out of the wipe exactly as they went in (md5 per table)
async function realHash() {
  const H = {};
  const qs = {
    users: `SELECT md5(string_agg(row(u.id,u.tid,u.email,u.first,u.last,u.points,u.settings,u.status,u.kyc_status)::text, '|' ORDER BY u.id)) h FROM users u WHERE NOT (${MW})`,
    orders: `SELECT md5(string_agg(row(o.id,o.code,o.user_id,o.total,o.status,o.paid_at,o.meta - 'comm')::text, '|' ORDER BY o.id)) h FROM orders o JOIN users u ON u.id=o.user_id WHERE NOT (${MW})`,
    accounts: `SELECT md5(string_agg(row(a.id,a.user_id,a.balance,a.phase,a.comp,a.parent_id)::text, '|' ORDER BY a.id)) h FROM accounts a JOIN users u ON u.id=a.user_id WHERE NOT (${MW})`,
    payouts: `SELECT md5(string_agg(row(p.code,p.amount,p.status)::text, '|' ORDER BY p.code)) h FROM payouts p JOIN users u ON u.id=p.user_id WHERE NOT (${MW})`,
    points_log: `SELECT md5(string_agg(row(p.id,p.user_id,p.delta)::text, '|' ORDER BY p.id)) h FROM points_log p JOIN users u ON u.id=p.user_id WHERE NOT (${MW})`,
    trades: `SELECT count(*)::text h FROM trades t JOIN accounts a ON a.id=t.account_id JOIN users u ON u.id=a.user_id WHERE NOT (${MW})`,
    trade_accounts: `SELECT md5(string_agg(row(t.id,t.user_id,t.kind,t.status,t.balance)::text, '|' ORDER BY t.id)) h FROM trade_accounts t JOIN users u ON u.id=t.user_id WHERE NOT (${MW})`,
    trade_rows: `SELECT (SELECT count(*) FROM trade_fills f JOIN trade_accounts t ON t.id=f.acct_id JOIN users u ON u.id=t.user_id WHERE NOT (${MW})) || '/' || (SELECT count(*) FROM trade_days f JOIN trade_accounts t ON t.id=f.acct_id JOIN users u ON u.id=t.user_id WHERE NOT (${MW})) || '/' || (SELECT count(*) FROM trade_events f JOIN trade_accounts t ON t.id=f.acct_id JOIN users u ON u.id=t.user_id WHERE NOT (${MW})) h`,
    notifications: `SELECT count(*)::text h FROM notifications n JOIN users u ON u.id=n.user_id WHERE NOT (${MW})`,
    audit: `SELECT count(*)::text h FROM audit WHERE action NOT LIKE 'mock.wipe%' AND action <> 'order.commission.void' AND (actor_id IS NULL OR actor_id IN (SELECT u.id FROM users u WHERE NOT (${MW}))) AND target IN ($2, $3)`
  };
  for (const [k, sql] of Object.entries(qs)) H[k] = (await db.one(sql, k === 'audit' ? [LIKE, F.r1.tid, 'REAL-AUDIT'] : [LIKE])).h;
  return H;
}

test.before(async () => {
  if (!(await kv('mock.state'))) { console.log('seeding the scratch copy (takes a minute)'); await mock.seed(); await mock.repair(); }
  const M = (await db.all(`SELECT u.id, u.tid, u.ref_code FROM users u WHERE ${MW} ORDER BY u.id`, [LIKE]));
  assert.ok(M.length > 1000, 'the scratch copy holds the mock data');
  const L = await kv('list.affiliates'); const A = L.find((x) => x.mock && x.status === 'active'); assert.ok(A, 'a seeded mock affiliate');
  F.aff = A; F.mockTrader = M.find((m) => !L.some((x) => x.user === m.id)); F.mockIds = [M[5].id, M[6].id, M[7].id, M[8].id, M[9].id];
  F.mockAcc = (await db.one('SELECT id FROM accounts WHERE user_id=$1 LIMIT 1', [M[5].id])).id;
  F.mockPayout = (await db.one(`SELECT p.code FROM payouts p JOIN users u ON u.id=p.user_id WHERE ${MW} LIMIT 1`, [LIKE])).code;
  // real traders: referred by a mock affiliate, a legacy order whose commission went to it, referred by a mock trader
  F.r1 = await realUser('r1', { referredBy: A.user });
  F.r2 = await realUser('r2');
  F.r3 = await realUser('r3', { referredBy: F.mockTrader.id });
  F.r4 = await realUser('r4');
  F.order = (await db.one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,paid_at,meta)
    VALUES('ORD-MWT-1',$1,'evaluation','[]','[]',200,0,200,'paid','Card','stripe',now(),$2) RETURNING id`, [F.r2.id, JSON.stringify({ comm: { aff: A.user, rate: 10, amt: 20, code: A.code }, fulfilled: true })])).id;
  F.orderOk = (await db.one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,paid_at,meta)
    VALUES('ORD-MWT-2',$1,'evaluation','[]','[]',100,0,100,'paid','Card','stripe',now(),'{"comm":{"aff":null},"fulfilled":true}') RETURNING id`, [F.r4.id])).id;
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'user.update',$1,'{}'), (NULL,'real.thing','REAL-AUDIT','{}')", [F.r1.tid]);

  // competitions. T1 ended, nothing sent: 3 mock traders above 2 real ones. T2 ended, prizes already sent. T3 live.
  const C = (await kv('content.competitions')) || [];
  const mk = (id, st, prizes) => ({ id, n: 'MWT ' + id, st, start: 'Nov 20', end: st === 'live' ? 'Dec 31' : 'Nov 25', startAt: '2026-11-20', endAt: st === 'live' ? '2026-12-31' : '2026-11-25', size: '$25K practice account', entry: 'Free', players: 0, prizes, rule: 'Highest profit' });
  const P = [{ size: 50000, type: 'funded' }, { size: 25000, type: 'eval' }, { size: 25000, type: 'eval' }, { size: 25000, type: 'eval' }];
  await putKv('content.competitions', C.concat([mk('C-91', 'ended', P), mk('C-92', 'ended', P), mk('C-93', 'live', P)]));
  require('../../server/content').reset();
  for (const [cid, phase] of [['C-91', 'closed'], ['C-92', 'closed'], ['C-93', 'active']]) {
    for (let i = 0; i < 3; i++) await entrant(F.mockIds[i], cid, 900 - i * 100, phase);
    await entrant(F.r1.id, cid, 500, phase); await entrant(F.r2.id, cid, 100, phase); await entrant(F.r4.id, cid, -50, phase);
  }
  const cs = await comps.list(); const W = (await kv('store.competitions.winners')) || {}; const TR = (await kv('store.competitions.tiers')) || {};
  for (const cid of ['C-91', 'C-92']) { const c = cs.find((x) => x.id === cid); const B = await comps.board(cid); W[cid] = comps.pickWinners(c, B); TR[cid] = await comps.tierResults(c, B); }
  assert.deepEqual(W['C-91'].map((w) => w.uid), [F.mockIds[0], F.mockIds[1], F.mockIds[2], F.r1.id], 'mock traders hold places 1-3 before the wipe');
  W['C-92'][0].status = 'Sent'; W['C-92'][3].status = 'Sent'; W['C-92'][3].sent = '2026-11-26T00:00:00.000Z';
  F.sentReal = JSON.parse(JSON.stringify(W['C-92'][3]));
  await putKv('store.competitions.winners', W); await putKv('store.competitions.tiers', TR);
  for (const cid of ['C-91', 'C-93']) for (const day of ['2026-11-21', '2026-11-22']) {
    const B = await comps.board(cid); const R = B.rows.filter((x) => x.state === 'ranked');
    for (const x of R) await db.q('INSERT INTO comp_ranks(comp,user_id,day,rk,n,pnl) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [cid, x.uid, day, x.rank, R.length, x.pnl]);
  }

  // tables with no foreign key that hold mock rows, next to real ones that must stay
  const m0 = F.mockIds[0];
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES($1,'auth.login',$2,'{}'), (NULL,'rule.breach',$3,'{}'), (NULL,'payout.approve',$4,'{}'), (NULL,'user.view',$5,'{}')", [m0, String(m0), F.mockAcc, F.mockPayout, String(m0)]);
  await db.q("INSERT INTO outbox(user_id,to_email,template,status,subject,body) VALUES($1,'x@mock.fundedsky.test','firstbuy','suppressed','s','b'), ($2,'r@example.com','firstbuy','sent','s','b')", [m0, F.r1.id]);
  await db.q("INSERT INTO campaign_sends(campaign_id,user_id,email) VALUES(1,$1,'x@mock.fundedsky.test'), (1,$2,'r@example.com')", [m0, F.r1.id]);
  await db.q("INSERT INTO article_votes(user_id,title,vote) VALUES($1,'MWT','up'), ($2,'MWT','up')", [m0, F.r1.id]);
  await db.q("INSERT INTO mk_events(user_id,kind,day,at) VALUES($1,'signup',current_date,now()), ($2,'signup',current_date,now())", [m0, F.r1.id]);
  await db.q("INSERT INTO mk_touches(user_id,vid,kind,day,at,source) VALUES($1,'mwt-v1','visit',current_date,now(),'x'), ($2,'mwt-v2','visit',current_date,now(),'x')", [m0, F.r1.id]);
  await db.q("INSERT INTO newsletter(email,user_id) VALUES('mwt@mock.fundedsky.test',$1), ('mwt-real@example.com',$2)", [m0, F.r1.id]);
  await db.q('INSERT INTO auto_sent(key) VALUES($1),($2),($3),($4),($5) ON CONFLICT DO NOTHING', ['halfway:' + F.mockAcc, 'firstbuy:' + m0, 'paycert:' + F.mockPayout, 'firstbuy:' + F.r1.id, 'fileprune:2099-01-01']);
  for (const id of [m0, F.r1.id]) { await putKv('devices.' + id, [{ os: 'x' }]); await putKv('did.' + id, ['abcdef0123456789']); }
  // a real person who signed up at @mock.fundedsky.test before sign-up refused it (no settings.mock): must survive the wipe
  const hn = (await db.one("SELECT nextval('seq_tid') n")).n;
  F.half = await db.one(`INSERT INTO users(tid,email,pass_hash,first,last,country,role,verified,kyc_status,ref_code,settings)
    VALUES($1,$2,'x','Half','Marked','United States','trader',true,'verified',$3,'{}'::jsonb) RETURNING id, tid`, ['T-' + hn, `half-${hn}@mock.fundedsky.test`, 'mwt' + hn]);
  await db.q(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,provider_ref,paid_at,meta)
    VALUES('ORD-MWT-HALF',$1,'evaluation','[]','[]',99,0,99,'paid','Card','stripe','pi_mwt_half',now(),'{}')`, [F.half.id]);
  // money on mock traders that someone acted on: a real-provider order, a reviewed payout, a batched payout
  const mp = (await db.all(`SELECT p.code FROM payouts p JOIN users u ON u.id=p.user_id WHERE ${MW} ORDER BY p.id LIMIT 3`, [LIKE])).map((r) => r.code);
  await db.q('UPDATE payouts SET reviewed_by=$2 WHERE code=$1', [mp[1], F.r4.id]); await db.q("UPDATE payouts SET batch='PB-MWT' WHERE code=$1", [mp[2]]);
  F.flagPayouts = [mp[1], mp[2]];
  F.mockStripe = (await db.one(`UPDATE orders SET provider='stripe', provider_ref='pi_mwt_mock' WHERE id=(SELECT o.id FROM orders o JOIN users u ON u.id=o.user_id WHERE ${MW} AND o.paid_at IS NOT NULL ORDER BY o.id LIMIT 1) RETURNING code`, [LIKE])).code;
  await db.q("DELETE FROM kv WHERE k='sim.feed'");
  F.alerts = [{ id: 'RK-M', uids: [m0], accts: [F.mockAcc] }, { id: 'RK-MIX', uids: [m0, F.r1.id], accts: [] }, { id: 'RK-R', uids: [F.r1.id], accts: [] }];
  await putKv('store.risk.alerts', ((await kv('store.risk.alerts')) || []).concat(F.alerts));
});

test('guards: a mock affiliate code or link is refused, and a mock referrer earns nothing', async () => {
  assert.equal(await AFF.byCode(F.aff.code), null, 'byCode refuses a mock affiliate');
  const real = (await AFF.list()).find((x) => x.status === 'active' && !x.mock);
  if (real && !(await AFF.isMockUser(real.user))) assert.ok(await AFF.byCode(real.code), 'a real affiliate code still works');
  const cat = await core.catalog(); const p = cat.plans.find((x) => x.kind !== 'funded' && x.id !== 'instant');
  const item = [{ plan: p.id, size: p.sizes[0].size, platform: p.platforms[0], addons: [], qty: 1 }];
  await assert.rejects(core.priceCart(item, { promo: F.aff.code, userId: F.r4.id }), /not valid/, 'checkout refuses the mock code');
  // sign-up with a mock trader's personal link or the mock affiliate's code: no referrer
  const auth = require('../../server/auth');
  for (const ref of [F.mockTrader.ref_code, F.aff.code]) {
    const u = await auth.createAccount({ headers: {} }, { email: `mwt-signup-${crypto.randomBytes(3).toString('hex')}@example.com`, passHash: 'x', first: 'A', last: 'B', country: 'United States', ph: { iso: 'US', phone: '' }, ref });
    assert.equal(u.referred_by, null, 'no referral to mock data from ' + ref);
    await db.q('DELETE FROM users WHERE id=$1', [u.id]);
  }
  // a guest's referral link (auth.refOf, the guest cart's friend or affiliate discount): never a mock trader or mock affiliate
  assert.equal(await auth.refOf(F.mockTrader.ref_code), null); assert.equal(await auth.refOf(F.aff.code), null);
  const r1code = (await db.one('SELECT ref_code FROM users WHERE id=$1', [F.r1.id])).ref_code; assert.equal(await auth.refOf(r1code), F.r1.id, 'a real trader link still works');
  // a paid order typed with the mock affiliate (or from a buyer it referred): commission skipped as 'mock', nothing owed
  const o = await db.one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,paid_at,meta)
    VALUES('ORD-MWT-G',$1,'evaluation','[]','[]',150,0,150,'paid','Card','test',now(),$2) RETURNING *`, [F.r4.id, JSON.stringify({ affiliate: F.aff.user })]);
  await db.tx((c) => AFF.onPaid(c, o, core));
  const m = (await db.one('SELECT meta FROM orders WHERE id=$1', [o.id])).meta;
  assert.equal(m.comm.aff, null); assert.equal(m.comm.skip, 'mock');
  assert.equal((await db.one('SELECT referred_by FROM users WHERE id=$1', [F.r4.id])).referred_by, null, 'the typed mock code did not attach a referrer');
  const r3o = await db.one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,paid_at,meta)
    VALUES('ORD-MWT-H',$1,'evaluation','[]','[]',150,0,150,'paid','Card','test',now(),'{}') RETURNING *`, [F.r3.id]);
  const before = (await db.one('SELECT points FROM users WHERE id=$1', [F.mockTrader.id])).points;
  await db.tx((c) => AFF.onPaid(c, r3o, core));
  assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [F.mockTrader.id])).points, before, 'no referral credits to a mock trader');
  assert.ok(!(await db.one('SELECT meta FROM orders WHERE id=$1', [r3o.id])).meta.refReward);
  await db.q("DELETE FROM orders WHERE code IN ('ORD-MWT-G','ORD-MWT-H')");
});

test('sign-up and email changes refuse *.fundedsky.test addresses', async () => {
  const U = require('../../server/util'); const auth = require('../../server/auth');
  for (const e of ['a@mock.fundedsky.test', 'B@Demo.FundedSky.Test', 'c@fundedsky.test']) assert.ok(U.reservedEmail(e), e);
  for (const e of ['a@fundedsky.com', 'a@example.com', 'a@fundedsky.testing.com']) assert.ok(!U.reservedEmail(e), e);
  await assert.rejects(auth.signup({ body: { email: 'new@mock.fundedsky.test', password: 'Passw0rdOk', first: 'A', last: 'B', country: 'United States', consent: true } }, {}), /can't be used/);
  const n = (await db.one("SELECT nextval('seq_tid') n")).n;
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,ref_code,settings) VALUES($1,$2,'x','A','B','trader',false,$3,'{}') RETURNING id", ['T-' + n, `mwt-unv-${n}@example.com`, 'mwt' + n]);
  await assert.rejects(auth.changeEmail({ user: { id: u.id }, body: { email: 'swap@mock.fundedsky.test' }, ip: '127.0.0.1', get: () => '' }), /can't be used/);
  assert.equal((await db.one('SELECT email FROM users WHERE id=$1', [u.id])).email, `mwt-unv-${n}@example.com`);
  await db.q('DELETE FROM users WHERE id=$1', [u.id]);
});

test('dev tools refuse a remote database, including the ?host= and ?hostaddr= tricks', async () => {
  const no = ['postgres://postgres@localhost:5433/fs_x?host=db.example.com', 'postgres://postgres@localhost/fs?hostaddr=10.1.2.3', 'postgres://u@db.example.com:5432/fs',
    'postgres://postgres@localhost/fs?host=localhost,db.example.com', 'postgres://p@127.0.0.1/fs?hostaddr=8.8.8.8', ''];
  for (const u of no) assert.equal(LOCALDB.check(u, {}).ok, false, u);
  assert.equal(LOCALDB.check('postgres:///fs', { PGHOST: 'db.example.com' }).ok, false, 'PGHOST');
  assert.equal(LOCALDB.check('postgres://p@localhost/fs', { RAILWAY_ENVIRONMENT: 'production' }).ok, false, 'Railway');
  for (const u of ['postgres://postgres@localhost:5433/fs_x', 'postgres://p@127.0.0.1/fs', 'postgresql://p@/fs?host=/tmp', 'postgres://p@[::1]:5433/fs']) assert.equal(LOCALDB.check(u, {}).ok, true, u);
  const r = require('child_process').spawnSync(process.execPath, [require('path').join(__dirname, '../dev/mock-wipe-dry.js')], { env: Object.assign({}, process.env, { DATABASE_URL: 'postgres://postgres@localhost:5433/fs_x?host=db.example.com' }), encoding: 'utf8' });
  assert.equal(r.status, 2); assert.match(r.stderr, /refusing \(host db\.example\.com is not local\)/);
});

test('the wipe waits for the simulated feed and holds its lease while it runs', async () => {
  const held = await require('../../server/lease').acquire('sim.feed', { staleSec: 55, beatSec: 5 });
  assert.ok(held, 'took the feed lease as the feed would');
  let done = false; const p = mock.wipe({ dry: true, log: quiet }).then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 4000)); assert.equal(done, false, 'the wipe waits while a feed tick holds the lease');
  await held.release(); await p; assert.equal(done, true);
  assert.equal(await kv('sim.feed'), undefined, 'the wipe gave the lease back');
});

test('a real row that points at mock data stops the wipe, and nothing changes', async () => {
  const mockOrder = await db.one(`SELECT o.id FROM orders o JOIN users u ON u.id=o.user_id WHERE ${MW} LIMIT 1`, [LIKE]);
  // a real trader's pack bought on a mock order (user_packs.order_id has no ON DELETE): the wipe must stop, not delete or orphan it
  const pack = await db.one("INSERT INTO user_packs(user_id, order_id, pack) VALUES($1, $2, 'starter') RETURNING id", [F.r4.id, mockOrder.id]);
  const n0 = (await db.one(`SELECT count(*)::int n FROM users u WHERE ${MW}`, [LIKE])).n; const h0 = await realHash();
  await assert.rejects(mock.wipe({ log: quiet }), /foreign key|violates/i);
  assert.equal((await db.one(`SELECT count(*)::int n FROM users u WHERE ${MW}`, [LIKE])).n, n0, 'no mock user was deleted');
  assert.equal((await db.one('SELECT referred_by FROM users WHERE id=$1', [F.r1.id])).referred_by, F.aff.user, 'no real row was changed');
  assert.deepEqual(await realHash(), h0);
  assert.ok(await kv('mock.state'), 'mock.state is still there');
  await db.q('DELETE FROM user_packs WHERE id=$1', [pack.id]);
});

let DRY;
test('dry run: reports what would happen and changes nothing', async () => {
  const n0 = (await db.one(`SELECT count(*)::int n FROM users u WHERE ${MW}`, [LIKE])).n; const h0 = await realHash();
  const rep0 = await kv('mock.wipe.report'); const aud0 = (await db.one("SELECT count(*)::int n FROM audit WHERE action LIKE 'mock.wipe%'")).n;
  const lines = []; DRY = await mock.wipe({ dry: true, log: (s) => lines.push(s) });
  console.log(lines.join('\n'));
  assert.equal(DRY.mode, 'dry-run'); assert.equal(DRY.mock.traders, n0); assert.equal(DRY.deleted.users, n0);
  assert.ok(DRY.deleted.trades > 0 && DRY.deleted.accounts > 0 && DRY.deleted.orders > 0);
  for (const t of ['trade_accounts', 'trade_fills', 'trade_days', 'trade_events', 'trade_positions']) assert.ok(DRY.deleted[t] > 0, t + ' is in the wipe');
  assert.equal(DRY.mock.tradeAccounts, DRY.deleted.trade_accounts, 'every trade account of a mock trader is counted');
  for (const t of ['audit', 'outbox', 'campaign_sends', 'article_votes', 'mk_events', 'mk_touches', 'newsletter', 'auto_sent']) assert.ok(DRY.deleted[t] > 0, t + ' is in the wipe');
  assert.deepEqual(DRY.real.referrals.map((r) => r.user).sort(), [F.r1.id, F.r3.id].sort());
  assert.deepEqual(DRY.real.commission.map((o) => o.order), ['ORD-MWT-1']); assert.equal(DRY.real.commission[0].amount, 20);
  assert.ok(['C-91', 'C-92', 'C-93'].every((id) => DRY.real.competitions.some((x) => x.id === id)));
  assert.ok(DRY.flags.some((f) => /C-92/.test(f.text) && /already sent/.test(f.text)), 'the sent prizes are flagged');
  assert.ok(DRY.flags.some((f) => /1 user\(s\) have an @mock\.fundedsky\.test address but are not marked/.test(f.text)), 'the unmarked person is flagged, not deleted');
  assert.deepEqual(DRY.archive.orders.map((o) => o.code), [F.mockStripe]);
  assert.deepEqual(Object.keys(DRY.archive.orders[0]).sort(), ['code', 'created_at', 'paid_at', 'provider', 'provider_ref', 'refunded_at', 'status', 'total', 'user_id'], 'only the fields Finance needs');
  assert.deepEqual(DRY.archive.payouts.map((p) => p.code).sort(), F.flagPayouts.slice().sort(), 'reviewed and batched payouts are flagged');
  // nothing changed
  assert.equal((await db.one(`SELECT count(*)::int n FROM users u WHERE ${MW}`, [LIKE])).n, n0);
  assert.equal((await db.one('SELECT referred_by FROM users WHERE id=$1', [F.r1.id])).referred_by, F.aff.user);
  assert.equal((await db.one('SELECT meta FROM orders WHERE id=$1', [F.order])).meta.comm.aff, F.aff.user);
  assert.deepEqual(await realHash(), h0);
  assert.deepEqual(await kv('mock.wipe.report'), rep0, 'no report written'); assert.ok(await kv('mock.state'));
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action LIKE 'mock.wipe%'")).n, aud0, 'no audit written');
});

test('wipe: every mock row goes, real rows stay apart from the documented changes', async () => {
  const h0 = await realHash(); const mockAccs = (await db.all(`SELECT a.id FROM accounts a JOIN users u ON u.id=a.user_id WHERE ${MW}`, [LIKE])).map((r) => r.id);
  const mockTids = (await db.all(`SELECT t.id FROM trade_accounts t JOIN users u ON u.id=t.user_id WHERE ${MW}`, [LIKE])).map((r) => r.id);
  assert.ok(mockTids.length > 1000, 'the seed made trade accounts');
  const R = await mock.wipe({ log: quiet });
  assert.equal(R.mode, 'wipe'); assert.deepEqual(R.deleted, DRY.deleted, 'the wipe did what the dry run said');
  // mock rows: gone
  const zero = async (sql, p, what) => assert.equal((await db.one(sql, p)).n, 0, what);
  await zero(`SELECT count(*)::int n FROM users u WHERE ${MW}`, [LIKE], 'mock users');
  await zero('SELECT count(*)::int n FROM accounts WHERE id = ANY($1)', [mockAccs], 'mock accounts');
  await zero("SELECT count(*)::int n FROM orders WHERE provider='mock'", [], 'mock orders');
  await zero('SELECT count(*)::int n FROM trades WHERE account_id = ANY($1)', [mockAccs], 'mock trades');
  await zero(`SELECT count(*)::int n FROM trade_accounts t JOIN users u ON u.id=t.user_id WHERE ${MW}`, [LIKE], 'mock trade accounts');
  await zero('SELECT count(*)::int n FROM trade_accounts WHERE id = ANY($1::bigint[]) OR fs_account = ANY($2)', [mockTids, mockAccs], 'trade accounts by id');
  for (const t of ['trade_fills', 'trade_days', 'trade_events', 'trade_positions', 'trade_orders', 'trade_funding']) await zero(`SELECT count(*)::int n FROM ${t} WHERE acct_id = ANY($1::bigint[])`, [mockTids], t);
  await zero("SELECT count(*)::int n FROM audit WHERE target = ANY($1) OR (target = ANY($2) AND meta->>'sample' = 'true')", [mockTids.map((x) => 'T' + x), mockAccs], 'trade audit');
  await zero('SELECT count(*)::int n FROM days WHERE account_id = ANY($1)', [mockAccs], 'mock days');
  await zero('SELECT count(*)::int n FROM payouts WHERE account_id = ANY($1)', [mockAccs], 'mock payouts');
  await zero('SELECT count(*)::int n FROM audit WHERE actor_id = ANY($1) OR target = ANY($2)', [F.mockIds, [F.mockAcc, F.mockPayout, String(F.mockIds[0])]], 'audit');
  await zero('SELECT count(*)::int n FROM outbox WHERE to_email LIKE $1 OR user_id = ANY($2)', [LIKE, F.mockIds], 'outbox');
  await zero('SELECT count(*)::int n FROM campaign_sends WHERE email LIKE $1', [LIKE], 'campaign_sends');
  await zero('SELECT count(*)::int n FROM article_votes WHERE user_id = ANY($1)', [F.mockIds], 'article_votes');
  await zero('SELECT count(*)::int n FROM mk_events WHERE user_id = ANY($1)', [F.mockIds], 'mk_events');
  await zero('SELECT count(*)::int n FROM mk_touches WHERE user_id = ANY($1)', [F.mockIds], 'mk_touches');
  await zero('SELECT count(*)::int n FROM newsletter WHERE email LIKE $1', [LIKE], 'newsletter');
  await zero('SELECT count(*)::int n FROM auto_sent WHERE key = ANY($1)', [['halfway:' + F.mockAcc, 'firstbuy:' + F.mockIds[0], 'paycert:' + F.mockPayout]], 'auto_sent');
  await zero('SELECT count(*)::int n FROM kv WHERE k = ANY($1)', [['devices.' + F.mockIds[0], 'did.' + F.mockIds[0], 'mock.state']], 'kv');
  await zero('SELECT count(*)::int n FROM comp_ranks WHERE user_id = ANY($1)', [F.mockIds], 'comp_ranks');
  assert.ok(!(await kv('list.affiliates')).some((x) => x.mock || x.user === F.aff.user), 'mock affiliates');
  assert.ok(!(await kv('store.affiliate.payments')).some((x) => x.mock), 'seeded affiliate payments');
  assert.ok(!(await kv('content.competitions')).some((x) => /^M-\d+$/.test(x.id)), 'mock competitions');
  const W = await kv('store.competitions.winners'); assert.ok(!Object.keys(W).some((k) => /^M-/.test(k)));
  assert.ok(!(await kv('certs.featured')).some((x) => String(x).startsWith('mock:')));
  const RA = await kv('store.risk.alerts'); assert.ok(!RA.some((a) => a.id === 'RK-M')); assert.deepEqual(RA.find((a) => a.id === 'RK-MIX').uids, [F.r1.id]); assert.ok(RA.some((a) => a.id === 'RK-R'));
  // real rows: the same, apart from the documented changes
  const after = await realHash(); assert.deepEqual(after, h0, 'real users, orders (apart from meta.comm), accounts, payouts, points and trades are untouched');
  for (const [sql, p, what] of [['SELECT count(*)::int n FROM outbox WHERE user_id=$1', [F.r1.id], 'outbox'], ['SELECT count(*)::int n FROM campaign_sends WHERE user_id=$1', [F.r1.id], 'campaign_sends'],
    ['SELECT count(*)::int n FROM article_votes WHERE user_id=$1', [F.r1.id], 'article_votes'], ['SELECT count(*)::int n FROM mk_events WHERE user_id=$1', [F.r1.id], 'mk_events'],
    ['SELECT count(*)::int n FROM newsletter WHERE user_id=$1', [F.r1.id], 'newsletter'], ['SELECT count(*)::int n FROM auto_sent WHERE key = ANY($1)', [['firstbuy:' + F.r1.id, 'fileprune:2099-01-01']], 'auto_sent'],
    ['SELECT count(*)::int n FROM kv WHERE k = ANY($1)', [['devices.' + F.r1.id, 'did.' + F.r1.id]], 'kv']]) assert.ok((await db.one(sql, p)).n > 0, 'real ' + what + ' kept');
  // the real person at @mock.fundedsky.test without the mock mark: still there, with their paid order
  assert.ok(await db.one('SELECT 1 FROM users WHERE id=$1', [F.half.id])); assert.ok(await db.one("SELECT 1 FROM orders WHERE code='ORD-MWT-HALF' AND status='paid'"));
  assert.ok(R.archive.orders.some((o) => o.code === F.mockStripe));
  // referrals cleared, with an audit note
  for (const u of [F.r1, F.r3]) {
    assert.equal((await db.one('SELECT referred_by FROM users WHERE id=$1', [u.id])).referred_by, null);
    assert.ok(await db.one("SELECT 1 FROM audit WHERE action='mock.wipe.referral' AND target=$1", [String(u.id)]));
  }
  // commission voided, the old value kept, audit for Finance; the other real order untouched
  const m = (await db.one('SELECT meta FROM orders WHERE id=$1', [F.order])).meta;
  assert.equal(m.comm.aff, null); assert.equal(m.comm.skip, 'mock'); assert.equal(m.comm.void.amt, 20); assert.equal(m.comm.of, F.aff.user);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='order.commission.void' AND target='ORD-MWT-1' AND (meta->>'amount')::numeric = 20"));
  assert.deepEqual((await db.one('SELECT meta FROM orders WHERE id=$1', [F.orderOk])).meta.comm, { aff: null });
  assert.equal((await AFF.orders([F.aff.user])).length, 0, 'no commission counts for the deleted affiliate');
  // C-91 (ended, nothing sent): winners recomputed from the real ranking; rank history re-ranked
  assert.deepEqual(W['C-91'].map((w) => [w.pos, w.uid]), [[1, F.r1.id], [2, F.r2.id]]);
  assert.ok(W['C-91'].every((w) => w.status === 'Waiting'));
  const rk = await db.all("SELECT user_id, rk, n FROM comp_ranks WHERE comp='C-91' ORDER BY day, rk");
  const day = [[F.r1.id, 1, 3], [F.r2.id, 2, 3], [F.r4.id, 3, 3]];
  assert.deepEqual(rk.map((r) => [r.user_id, r.rk, r.n]), day.concat(day), 'real entrants ranked 1, 2, 3 of 3 on each day');
  assert.ok(R.flags.some((f) => /C-91/.test(f.text) && /now hold a prize place/.test(f.text)));
  // C-92 (ended, prizes sent): the real sent prize is exactly as it was, mock places removed, flagged with the proposed standings
  assert.deepEqual(W['C-92'].find((w) => w.uid === F.r1.id), F.sentReal);
  assert.ok(!W['C-92'].some((w) => F.mockIds.includes(w.uid)));
  const fl = R.flags.find((f) => /C-92/.test(f.text)); assert.ok(fl && fl.data.proposed[0].uid === F.r1.id);
  // C-93 (live): only the real traders on the board
  const B = await comps.board('C-93'); assert.deepEqual(B.rows.filter((x) => x.state === 'ranked').map((x) => [x.uid, x.rank]), [[F.r1.id, 1], [F.r2.id, 2], [F.r4.id, 3]]);
  // the record
  const rep = await kv('mock.wipe.report'); assert.equal(rep.mode, 'wipe'); assert.equal(rep.real.commission.length, 1);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='mock.wipe' AND target='wipe'"));
});

test('a second wipe finds nothing and changes nothing', async () => {
  const h0 = await realHash(); const R = await mock.wipe({ log: quiet });
  assert.equal(R.mock.traders, 0); assert.deepEqual(R.real.commission, []); assert.deepEqual(R.real.referrals, []);
  assert.deepEqual(Object.keys(R.deleted), [], 'nothing deleted: ' + JSON.stringify(R.deleted));
  assert.deepEqual(await realHash(), h0);
});
