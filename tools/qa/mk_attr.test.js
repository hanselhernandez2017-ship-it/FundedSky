#!/usr/bin/env node
// Tests for server/mk_attr.js and server/mk_insights.js (docs/plans/marketing-board.md, section 5 B).
//
//   node --test tools/qa/mk_attr.test.js                                                             model tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/mk_attr.test.js   also the database tests
//
// The database tests run only against a local database (localhost or a /tmp socket, never in production). They write rows
// dated January 2025 (outside the fixture's 120 days): three users @mkattrtest.local, codes MKATTRTEST-…, vids mkattrtest… and one
// order for the affiliate commission check, and remove all of it before and after.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const url = process.env.DATABASE_URL || '';
const LOCAL = !!url && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k)) && /^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/fs(_[a-z0-9_]+)?$/.test(url);
// anything but a local database: point the modules at an address that cannot connect, so only the model tests run
if (!LOCAL) process.env.DATABASE_URL = 'postgres://nobody@localhost:1/none';
const A = require('../../server/mk_attr');
const I = require('../../server/mk_insights');

const DAY = 86400000;
const T = (iso, platform = 'meta', id) => ({ id, at: iso, platform });
const sum = (a) => Math.round(a.reduce((x, y) => x + y, 0) * 1e6) / 1e6;

// ---------- the models (pure) ----------
test('weights sum to 1 under every model', () => {
  const ev = '2026-11-20T12:00:00Z';
  const ts = [T('2026-11-01T10:00:00Z', 'meta', 1), T('2026-11-03T10:00:00Z', 'google', 2), T('2026-11-10T10:00:00Z', 'direct', 3), T('2026-11-12T10:00:00Z', 'email', 4), T('2026-11-19T22:00:00Z', 'tiktok', 5), T('2026-11-15T10:00:00Z', 'x', 6), T('2026-11-15T10:00:00Z', 'organic', 7)];
  for (const m of A.MODELS) for (let n = 1; n <= ts.length; n++) {
    const w = A.weights(ts.slice(0, n), ev, m); assert.equal(sum(w), 1, `${m} with ${n} touches`);
    w.forEach((x) => assert.ok(x >= 0 && Number.isInteger(Math.round(x * 1e6)) && Math.abs(x * 1e6 - Math.round(x * 1e6)) < 1e-6, 'six decimals'));
  }
});
test('one touch gets all the credit', () => { for (const m of A.MODELS) assert.deepEqual(A.weights([T('2026-11-01T00:00:00Z', 'direct')], '2026-11-02T00:00:00Z', m), [1]); });
test('position-based is 40/20/40, and 50/50 with two touches', () => {
  const ev = '2026-11-20T00:00:00Z';
  assert.deepEqual(A.weights([T('2026-11-01T00:00:00Z'), T('2026-11-02T00:00:00Z')], ev, 'position'), [0.5, 0.5]);
  assert.deepEqual(A.weights([T('2026-11-01T00:00:00Z'), T('2026-11-02T00:00:00Z'), T('2026-11-03T00:00:00Z')], ev, 'position'), [0.4, 0.2, 0.4]);
  assert.deepEqual(A.weights([T('2026-11-01T00:00:00Z'), T('2026-11-02T00:00:00Z'), T('2026-11-03T00:00:00Z'), T('2026-11-04T00:00:00Z')], ev, 'position'), [0.4, 0.1, 0.1, 0.4]);
  // input order does not matter: weights come back in the caller's order
  assert.deepEqual(A.weights([T('2026-11-03T00:00:00Z'), T('2026-11-01T00:00:00Z'), T('2026-11-02T00:00:00Z')], ev, 'position'), [0.4, 0.4, 0.2]);
});
test('time decay halves every half-life', () => {
  const ev = Date.parse('2026-11-20T00:00:00Z');
  const w = A.weights([T(new Date(ev - 7 * DAY).toISOString()), T(new Date(ev).toISOString())], ev, 'decay', { halfLifeDays: 7 });
  assert.ok(Math.abs(w[1] / w[0] - 2) < 1e-4, 'a touch one half-life older gets half'); assert.ok(Math.abs(w[0] - 1 / 3) < 1e-6);
  const w2 = A.weights([T(new Date(ev - 14 * DAY).toISOString()), T(new Date(ev - 7 * DAY).toISOString()), T(new Date(ev).toISOString())], ev, 'decay', { halfLifeDays: 7 });
  assert.ok(Math.abs(w2[2] / w2[0] - 4) < 1e-3 && Math.abs(w2[1] / w2[0] - 2) < 1e-3);
  const w3 = A.weights([T(new Date(ev - 3 * DAY).toISOString()), T(new Date(ev).toISOString())], ev, 'decay', { halfLifeDays: 3 });
  assert.ok(Math.abs(w3[1] / w3[0] - 2) < 1e-4, 'uses the half-life setting');
});
test('first, last (last non-direct) and linear', () => {
  const ev = '2026-11-20T00:00:00Z'; const ts = [T('2026-11-01T00:00:00Z', 'meta'), T('2026-11-05T00:00:00Z', 'google'), T('2026-11-10T00:00:00Z', 'direct')];
  assert.deepEqual(A.weights(ts, ev, 'first'), [1, 0, 0]);
  assert.deepEqual(A.weights(ts, ev, 'last'), [0, 1, 0], 'a direct visit does not take last-click credit');
  assert.deepEqual(A.weights([T('2026-11-01T00:00:00Z', 'direct'), T('2026-11-05T00:00:00Z', 'direct')], ev, 'last'), [0, 1], 'all direct: the last one');
  assert.deepEqual(A.weights(ts, ev, 'linear'), [0.333334, 0.333333, 0.333333]);
});
test('touches after the event or older than the 90-day lookback get nothing', () => {
  const ev = '2026-11-20T00:00:00Z'; const ts = [T('2026-08-01T00:00:00Z', 'meta'), T('2026-11-01T00:00:00Z', 'google'), T('2026-11-21T00:00:00Z', 'tiktok')];
  for (const m of A.MODELS) assert.deepEqual(A.weights(ts, ev, m), [0, 1, 0], m);
  assert.deepEqual(A.weights([T('2026-08-01T00:00:00Z')], ev, 'last'), [0], 'nothing in the window: unattributed');
  assert.deepEqual(A.weights([], ev, 'linear'), []);
});
test('amounts split in whole cents that add up exactly', () => {
  for (const amt of [100, -40, 0.01, 239, 54469.3]) for (const ws of [[1], [0.5, 0.5], [0.333334, 0.333333, 0.333333], [0.4, 0.1, 0.1, 0.4]]) {
    const p = A.split(amt, ws); assert.equal(Math.round(p.reduce((a, b) => a + b, 0) * 100), Math.round(amt * 100)); p.forEach((x) => assert.ok(Math.abs(Math.round(x * 100) - x * 100) < 1e-6, 'whole cents'));
  }
});
test('insight ranges are sensible', () => {
  const [lo, hi] = I.poisson(10); assert.ok(lo > 4.7 && lo < 4.9 && hi > 18.2 && hi < 18.5, 'Poisson 95% for 10 is about 4.8 to 18.4');
  assert.ok(Math.abs(I.poisson(0)[1] - 3.69) < 0.05);
  const [a, b] = I.wilson(5, 50); assert.ok(a > 0.04 && a < 0.05 && b > 0.21 && b < 0.22, 'Wilson 5 of 50');
  const [rl, rh] = I.roasRange(2, 10); assert.ok(rl < 2 && rh > 2);
  const [nl, nh] = I.roasRange(-0.5, 6); assert.ok(nl <= nh && nl < -0.5 && nh > -0.5, 'a negative ROAS keeps low below high');
  const [pl, ph] = I.poissonRange(10); assert.ok(pl === 4 && ph === 17, 'Poisson 95% count range for a mean of 10 is 4 to 17');
  assert.deepEqual(I.poissonRange(0), [0, 0]);
});

// ---------- the database ----------
const dbt = LOCAL ? test : test.skip;
let U1 = null; let U2 = null; const VID = 'mkattrtest0000000000000000000001';
const et = (local) => new Date(local + '-05:00').toISOString(); // January: EST
async function clean(db) {
  const us = (await db.all("SELECT id FROM users WHERE email LIKE '%@mkattrtest.local'")).map((r) => r.id);
  const ev = (await db.all("SELECT id FROM mk_events WHERE ext_key LIKE '%MKATTRTEST%' OR user_id = ANY($1::int[])", [us])).map((r) => r.id);
  await db.q('DELETE FROM mk_credit WHERE event_id = ANY($1::bigint[])', [ev]);
  await db.q('DELETE FROM mk_events WHERE id = ANY($1::bigint[])', [ev]);
  await db.q("DELETE FROM mk_touches WHERE vid LIKE 'mkattrtest%' OR user_id = ANY($1::int[])", [us]);
  await db.q("DELETE FROM mk_visitors WHERE vid LIKE 'mkattrtest%' OR user_id = ANY($1::int[])", [us]);
  await db.q("DELETE FROM orders WHERE code LIKE 'MKATTRTEST-%'");
  await db.q("DELETE FROM users WHERE email LIKE '%@mkattrtest.local'");
}
async function ev(db, kind, uid, code, amount, at, first, key, withDay = true) {
  return (await db.one(`INSERT INTO mk_events (kind, user_id, order_code, amount, at, day, first_purchase, ext_key) VALUES ($1,$2,$3,$4,$5::timestamptz, CASE WHEN $8 THEN ($5::timestamptz AT TIME ZONE 'America/New_York')::date END,$6,$7) RETURNING id`,
    [kind, uid, code, amount, at, first, key, withDay])).id;
}
async function touch(db, o) {
  return (await db.one(`INSERT INTO mk_touches (vid, user_id, at, day, kind, platform, source, campaign, campaign_id, adset_id, ad_id, creative, aff_code)
    VALUES ($1,$2,$3::timestamptz,($3::timestamptz AT TIME ZONE 'America/New_York')::date,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [o.vid || VID, o.user === undefined ? null : o.user, o.at, o.kind || 'click', o.platform, o.source || o.platform, o.campaign || '', o.cid || '', o.asid || '', o.adid || '', o.creative || '', o.aff || null])).id;
}

dbt('credit in the database', async (t) => {
  const db = require('../../server/db');
  t.after(async () => { await clean(db); await db.pool.end(); });
  await clean(db);
  const mkUser = async (n) => (await db.one("INSERT INTO users (tid, email, pass_hash, first, last) VALUES ($1, $2, '!no-login', 'Test', 'Person') RETURNING id", ['MKATTRTEST-U' + n, 'person' + n + '@mkattrtest.local'])).id;
  U1 = await mkUser(1); U2 = await mkUser(2);
  // person 1 browses on a visitor linked to them (touches without user_id), then buys, gets a part refund, and buys again
  await db.q("INSERT INTO mk_visitors (vid, user_id, first_at, last_at) VALUES ($1, NULL, now(), now())", [VID]);
  const tOld = await touch(db, { at: et('2024-10-01T10:00:00'), platform: 'meta', cid: 'C0' });
  const t1 = await touch(db, { at: et('2025-01-01T10:00:00'), platform: 'meta', source: 'facebook', campaign: 'Camp A', cid: 'C1', asid: 'S1', adid: 'A1', creative: 'cr1' });
  const t2 = await touch(db, { at: et('2025-01-05T10:00:00'), platform: 'google', campaign: 'Brand', cid: 'G1', asid: 'GS1', adid: 'GA1' });
  const t3 = await touch(db, { at: et('2025-01-10T10:00:00'), platform: 'direct', kind: 'visit' });
  const t5 = await touch(db, { at: et('2025-01-17T10:00:00'), platform: 'tiktok', cid: 'TT1' });
  const t4 = await touch(db, { at: et('2025-01-24T10:00:00'), platform: 'email', source: 'newsletter', campaign: 'Recap' });
  await db.q('UPDATE mk_visitors SET user_id = $1 WHERE vid = $2', [U1, VID]);
  // 23:30 ET on Jan 15 is 04:30 UTC on Jan 16
  const P1 = await ev(db, 'purchase', U1, 'MKATTRTEST-P1', 100, et('2025-01-15T23:30:00'), true, 'purchase:MKATTRTEST-P1');
  const R1 = await ev(db, 'refund', U1, 'MKATTRTEST-P1', -40, et('2025-01-20T12:00:00'), null, 'refund:MKATTRTEST-P1');
  const P2 = await ev(db, 'purchase', U1, 'MKATTRTEST-P2', 50, et('2025-01-25T09:00:00'), false, 'purchase:MKATTRTEST-P2');
  const S1 = await ev(db, 'signup', U1, null, 0, et('2025-01-12T10:00:00'), null, 'signup:MKATTRTEST-1');
  // person 2 never accepted cookies
  const P3 = await ev(db, 'purchase', U2, 'MKATTRTEST-P3', 75, et('2025-01-15T12:00:00'), true, 'purchase:MKATTRTEST-P3');
  // a ledger row without its day: the credit works the ET day out from the time
  const S2 = await ev(db, 'signup', U2, null, 0, et('2025-01-03T23:30:00'), null, 'signup:MKATTRTEST-2', false);
  // an affiliate order (commission is the affiliate channel's cost)
  const uid = await mkUser(3);
  await db.q("INSERT INTO orders (code, user_id, kind, total, status, provider, meta, paid_at) VALUES ('MKATTRTEST-O1', $1, 'evaluation', 125, 'paid', 'stripe', $2, $3)", [uid, JSON.stringify({ comm: { aff: uid, amt: 12.5, code: 'TESTAFF' } }), et('2025-01-15T23:30:00')]);
  await ev(db, 'purchase', uid, 'MKATTRTEST-O1', 125, et('2025-01-15T23:30:00'), true, 'purchase:MKATTRTEST-O1');

  await A.rebuild({ userId: U1 }); await A.rebuild({ userId: U2 }); await A.rebuild({ userId: uid });
  const cr = async (id, model) => db.all('SELECT touch_id, weight::float w, amount::float a, day, platform, is_new FROM mk_credit WHERE event_id = $1 AND model = $2 ORDER BY touch_id', [id, model]);

  await t.test('a 23:30 ET order lands on that ET day', async () => {
    for (const m of A.MODELS) (await cr(P1, m)).forEach((x) => assert.equal(x.day, '2025-01-15'));
    for (const m of A.MODELS) (await cr(S2, m)).forEach((x) => assert.equal(x.day, '2025-01-03'));
    const s = await A.summary({ from: '2025-01-15', to: '2025-01-15' });
    assert.equal(s.byDay.length, 1); assert.equal(s.byDay[0].d, '2025-01-15');
    const r = await A.report({ from: '2025-01-15', to: '2025-01-15', model: 'last' });
    assert.equal(r.rows.find((x) => x.platform === 'google').revenue, 100);
    assert.equal((await A.report({ from: '2025-01-16', to: '2025-01-16', model: 'last' })).rows.filter((x) => x.revenue).length, 0);
  });
  await t.test('models credit the right touches, never the expired or later ones', async () => {
    assert.deepEqual((await cr(P1, 'last')).map((x) => [x.touch_id, x.w, x.a]), [[t2, 1, 100]]);
    assert.deepEqual((await cr(P1, 'first')).map((x) => [x.touch_id, x.a]), [[t1, 100]]);
    assert.deepEqual((await cr(P1, 'position')).map((x) => x.a), [40, 20, 40]);
    for (const m of A.MODELS) (await cr(P1, m)).forEach((x) => assert.ok(![tOld, t4, t5].includes(x.touch_id)));
  });
  await t.test('a refund comes off the purchase\'s touches with its weights', async () => {
    for (const m of A.MODELS) {
      const p = await cr(P1, m); const r = await cr(R1, m);
      assert.deepEqual(r.map((x) => x.touch_id), p.map((x) => x.touch_id), m + ': same touches (not the TikTok touch between sale and refund)');
      assert.deepEqual(r.map((x) => x.w), p.map((x) => x.w), m + ': same weights');
      assert.equal(Math.round(r.reduce((a, x) => a + x.a, 0) * 100), -4000);
    }
    assert.deepEqual((await cr(R1, 'linear')).map((x) => x.a).sort(), [-13.34, -13.33, -13.33].sort());
    assert.ok(!(await cr(R1, 'last')).some((x) => x.touch_id === t5));
  });
  await t.test('new and returning customers', async () => {
    (await cr(P1, 'last')).forEach((x) => assert.equal(x.is_new, true)); (await cr(R1, 'last')).forEach((x) => assert.equal(x.is_new, true, 'refund of a first order is new'));
    (await cr(P2, 'linear')).forEach((x) => assert.equal(x.is_new, false)); (await cr(S1, 'last')).forEach((x) => assert.equal(x.is_new, null));
    const q = { from: '2025-01-01', to: '2025-01-31', model: 'last' };
    const nw = await A.report(Object.assign({ cust: 'new' }, q)); const rt = await A.report(Object.assign({ cust: 'returning' }, q));
    assert.equal(nw.totals.orders, 3); assert.equal(nw.totals.newCustomers, 3); assert.equal(rt.totals.orders, 1); assert.equal(rt.totals.revenue, 50);
    assert.equal(rt.rows.find((x) => x.platform === 'email').returningCustomers, 1);
    const s = await A.summary(q); assert.equal(s.totals.newCustomers, 3); assert.equal(s.totals.returningCustomers, 1);
    // the totals count people once, the same under every model and as /summary
    for (const m of A.MODELS) { const r = await A.report({ from: q.from, to: q.to, model: m, by: 'ad' }); assert.equal(r.totals.returningCustomers, s.totals.returningCustomers, m); assert.equal(r.totals.newCustomers, s.totals.newCustomers, m); }
    assert.equal((await A.report(Object.assign({ cust: 'new' }, q))).totals.returningCustomers, 0);
  });
  await t.test('no touch: unattributed, and match rate is a fraction', async () => {
    for (const m of A.MODELS) assert.deepEqual((await cr(P3, m)).map((x) => [x.touch_id, x.w, x.a]), [[0, 1, 75]]);
    const r = await A.report({ from: '2025-01-15', to: '2025-01-15' }); assert.equal(r.unattributed.orders, 2); assert.equal(r.unattributed.revenue, 200);
    const s = await A.summary({ from: '2025-01-15', to: '2025-01-15' }); assert.equal(s.tracking.unattributedOrders, 2); assert.equal(s.tracking.matchRate, 0.3333);
  });
  await t.test('total credited revenue is the same under every model', async () => {
    const q = { from: '2025-01-01', to: '2025-01-31' }; const tot = [];
    for (const m of A.MODELS) { const r = await A.report(Object.assign({ model: m }, q)); tot.push(JSON.stringify([r.totals.revenue, r.totals.refunds, r.totals.chargebacks, r.totals.netRevenue, r.totals.orders])); }
    assert.equal(new Set(tot).size, 1); assert.deepEqual(JSON.parse(tot[0]), [350, 40, 0, 310, 4]);
    const sums = await db.all("SELECT model, SUM(c.amount)::float a FROM mk_credit c JOIN mk_events e ON e.id = c.event_id WHERE e.ext_key LIKE '%MKATTRTEST%' GROUP BY model");
    assert.equal(sums.length, 5); sums.forEach((x) => assert.equal(x.a, 310));
  });
  await t.test('refunds and chargebacks are positive and net revenue takes them off', async () => {
    const r = await A.report({ from: '2025-01-01', to: '2025-01-31', model: 'last' }); const g = r.rows.find((x) => x.platform === 'google');
    assert.equal(g.revenue, 100); assert.equal(g.refunds, 40); assert.equal(g.netRevenue, 60);
  });
  await t.test('affiliate commission is the affiliate channel\'s spend, on its ET day', async () => {
    assert.deepEqual(await A.affSpend('2025-01-15', '2025-01-15'), [{ d: '2025-01-15', code: 'TESTAFF', amt: 12.5 }]);
    assert.deepEqual(await A.affSpend('2025-01-16', '2025-01-16'), []);
    const r = await A.report({ from: '2025-01-15', to: '2025-01-15', by: 'campaign' }); const a = r.rows.find((x) => x.platform === 'affiliate');
    assert.equal(a.spend, 12.5); assert.equal(a.ids.campaign, 'TESTAFF');
    assert.equal((await A.summary({ from: '2025-01-15', to: '2025-01-15' })).totals.spend, 12.5);
  });
  await t.test('drill-down filters and labels', async () => {
    const r = await A.report({ from: '2025-01-01', to: '2025-01-31', model: 'first', by: 'ad', platform: 'meta', campaign_id: 'C1' });
    assert.equal(r.rows.length, 1); assert.deepEqual(r.rows[0].ids, { campaign: 'C1', adset: 'S1', ad: 'A1' }); assert.deepEqual(r.rows[0].labels, { campaign: 'Camp A', adset: 'S1' });
    assert.equal(r.unattributed.orders, 0);
    await assert.rejects(A.report({ by: 'country' }), /breakdown/); await assert.rejects(A.report({ model: 'magic' }), /model/); await assert.rejects(A.summary({ from: '2025-02-30' }), /date/);
  });
  await t.test('cohort figures wait until every customer in the period has had N days', async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const ok = (c, per, rTo) => { const start = per === 'month' ? c.cohort + '-01' : c.cohort; let end = per === 'month' ? new Date(Date.UTC(+start.slice(0, 4), +start.slice(5, 7), 0)).toISOString().slice(0, 10) : new Date(Date.parse(start + 'T00:00:00Z') + 6 * DAY).toISOString().slice(0, 10); if (end > rTo) end = rTo;
      const age = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(end + 'T00:00:00Z')) / DAY); for (const d of [0, 7, 30, 60, 90]) assert.equal(c.ltv['d' + d] !== null || c.customers === 0, age >= d, `${per} ${c.cohort} d${d}`); };
    for (const per of ['week', 'month']) { const r = await A.cohorts({ by: per, dim: 'platform', from: '2025-01-01' }); assert.ok(r.cohorts.length > 0); r.cohorts.forEach((c) => ok(c, per, r.range.to)); }
    const old = (await A.cohorts({ by: 'month', from: '2025-01-01', to: '2025-01-31' })).cohorts; assert.ok(old.length && old.every((c) => c.ltv.d90 !== null), 'January 2025 is fully grown');
  });
  await t.test('rebuild is idempotent', async () => {
    const snap = async () => JSON.stringify(await db.all("SELECT c.* FROM mk_credit c JOIN mk_events e ON e.id = c.event_id WHERE e.ext_key LIKE '%MKATTRTEST%' ORDER BY event_id, model, touch_id"));
    const a = await snap(); await A.rebuild({ userId: U1 }); await A.rebuild({ events: [P1, R1, P2, S1, P3] }); await A.rebuild({ userId: U1 }); const b = await snap();
    assert.equal(a, b);
    // a touch that is forgotten (consent withdrawn) moves the credit on the next rebuild
    await db.q('DELETE FROM mk_touches WHERE id = $1', [t2]); await A.rebuild({ userId: U1 });
    assert.deepEqual((await cr(P1, 'last')).map((x) => x.touch_id), [t1]); assert.deepEqual((await cr(R1, 'last')).map((x) => x.touch_id), [t1]);
  });
});
