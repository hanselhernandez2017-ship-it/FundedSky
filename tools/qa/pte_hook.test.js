#!/usr/bin/env node
// Tests for server/pte/hook.js (POST /api/hooks/pte, Paper Trading Engine webhooks, plan lane 7):
// good signature 200 + inbox row; bad, missing or old t 400; another tenant 200 ignored (not saved); no tenant saved (general items);
// event id mismatch 400; repeat 200 with no new row;
// two v1 during a secret rotation; save failure 500; the answer goes before the ingester is kicked; not set up 503.
// The secret and tenant come from a stub (conf), the ingester from a stub (kick): nothing here reaches the engine.
//
//   node --test tools/qa/pte_hook.test.js                                                            unit tests (database stubbed)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/pte_hook.test.js   also the real pte_inbox insert
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never in production or on Railway. pte_inbox comes
// from server/pte/schema.sql (lane 4); when it is missing the test creates it with the columns hook.js writes and drops it at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const express = require('express');
const P = require('../../server/pte/hook');
const H = require('../../server/hooks');
const dbm = require('../../server/db');

// Test-only values, generated per run (not real secrets)
const SECRET = 'whtest_' + crypto.randomBytes(16).toString('hex');
const OLD = 'whtest_' + crypto.randomBytes(16).toString('hex');
const TENANT = 'tenant-test';
let CONF = { secrets: [SECRET], tenantId: TENANT };
P.conf = async () => CONF;
const kicks = []; let order = [];
P.kick = async (ev) => { order.push('kick'); kicks.push(ev); };
const logged = []; const realLog = H.log; const realRefused = H.refused;
H.log = async (p, e, ok, d) => { logged.push({ p, e, ok, d }); };
H.refused = async (p, req, why) => { logged.push({ p, e: why, ok: false }); };

const now = () => Math.floor(Date.now() / 1000);
const sign = (secret, t, body) => crypto.createHmac('sha256', secret).update(t + '.').update(body).digest('hex');
let n = 0;
const event = (o = {}) => Object.assign({ eventId: 'evt_' + process.pid + '_' + (++n) + '_' + crypto.randomBytes(4).toString('hex'), tenantId: TENANT, accountId: 'acc_1', sequence: 7, tsUs: Date.now() * 1000, type: 'PHASE_PASSED', data: {} }, o);
function delivery(ev, o = {}) {
  const body = Buffer.from(typeof ev === 'string' ? ev : JSON.stringify(ev)); const t = o.t != null ? o.t : now();
  const sig = o.sig != null ? o.sig : 't=' + t + ',v1=' + sign(o.secret || SECRET, t, body);
  const headers = {}; if (sig !== false) headers['x-pte-signature'] = sig;
  const id = o.id !== undefined ? o.id : (ev && ev.eventId); if (id != null) headers['x-pte-event-id'] = id;
  return { body, headers, ip: '127.0.0.1' };
}
const res = () => { const r = { code: null, json(b) { r.body = b; order.push('answer ' + r.code); return r; }, status(c) { r.code = c; return r; }, end() { order.push('answer ' + r.code); return r; } }; return r; };
// A stub database: inbox rows by event id; fail makes the insert throw
function fakeDb(opt = {}) {
  const rows = new Map();
  return { rows, stubs: { one: async (sql, p) => {
    assert.match(sql, /^INSERT INTO pte_inbox\(event_id, type, account_id, seq, body\)/);
    if (opt.fail) throw Object.assign(new Error('connection lost'), { code: '57P01' });
    if (rows.has(p[0])) return null; rows.set(p[0], p); order.push('saved'); return { id: rows.size };
  } } };
}
async function withDb(stubs, fn) { const keep = { one: dbm.one }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
async function run(d, stubs) { const r = res(); await withDb(stubs, () => P.hook(d, r)); await new Promise((ok) => setImmediate(ok)); return r; }
test.beforeEach(() => { order = []; kicks.length = 0; logged.length = 0; CONF = { secrets: [SECRET], tenantId: TENANT }; });

// ---------- verify() ----------
test('verify(): the guide scheme on the exact bytes', () => {
  const b = Buffer.from('{"a":1}'); const t = now();
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(SECRET, t, b), b), '');
  assert.equal(P.verify([SECRET], ' t=' + t + ' , v1=' + sign(SECRET, t, b) + ' ', b), '', 'spaces around parts');
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(SECRET, t, b), Buffer.from('{"a": 1}')), 'bad signature', 'one byte different');
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(SECRET, t, b).toUpperCase(), b), 'bad signature', 'hex is compared as sent');
  assert.equal(P.verify([SECRET], 't=' + t, b), 'no signature');
  assert.equal(P.verify([SECRET], 'v1=' + sign(SECRET, t, b), b), 'bad timestamp');
  assert.equal(P.verify([SECRET], 't=' + t + ',t=' + t + ',v1=' + sign(SECRET, t, b), b), 'bad timestamp', 'two t');
  assert.equal(P.verify([SECRET], 't=-' + t + ',v1=x', b), 'bad timestamp');
  assert.equal(P.verify([SECRET], 't=1234567890123,v1=x', b), 'bad timestamp', 'more than 12 digits');
  assert.equal(P.verify([SECRET], 't=' + (t - 301) + ',v1=' + sign(SECRET, t - 301, b), b), 'old timestamp');
  assert.equal(P.verify([SECRET], 't=' + (t + 301) + ',v1=' + sign(SECRET, t + 301, b), b), 'old timestamp', 'too far ahead');
  assert.equal(P.verify([SECRET], 't=' + (t - 290) + ',v1=' + sign(SECRET, t - 290, b), b), '', 'inside five minutes');
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(SECRET, t, b) + 'é', b), 'no signature', 'not ascii');
  assert.equal(P.verify([], 't=' + t + ',v1=' + sign(SECRET, t, b), b), 'not configured');
  assert.equal(P.verify([SECRET], '', b), 'no signature'); assert.equal(P.verify([SECRET], undefined, b), 'no signature');
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=', b), 'bad signature', 'empty v1 never matches');
});
test('verify(): during a rotation either of two v1 values passes, the timestamp still counts', () => {
  const b = Buffer.from('{"x":true}'); const t = now();
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(OLD, t, b) + ',v1=' + sign(SECRET, t, b), b), '', 'new secret second');
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(SECRET, t, b) + ',v1=' + sign(OLD, t, b), b), '', 'new secret first');
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(OLD, t, b), b), 'bad signature', 'only the old secret');
  assert.equal(P.verify([SECRET], 't=' + t + ',v1=' + sign(OLD, t, b) + ',v1=' + sign(SECRET, t + 1, b), b), 'bad signature', 'signed for another t');
});

// ---------- hook() ----------
test('hook: a good delivery is saved, answered 200, and only then the ingester is kicked', async () => {
  const f = fakeDb(); const ev = event(); const r = await run(delivery(ev), f.stubs);
  assert.equal(r.code, 200); assert.deepEqual(r.body, { ok: true });
  assert.deepEqual(order, ['saved', 'answer 200', 'kick'], 'save, answer, then process');
  const row = f.rows.get(ev.eventId); assert.deepEqual(row.slice(0, 4), [ev.eventId, 'PHASE_PASSED', 'acc_1', 7]); assert.deepEqual(JSON.parse(row[4]), ev);
  assert.deepEqual(kicks, [{ accountId: 'acc_1', eventId: ev.eventId, type: 'PHASE_PASSED', sequence: 7 }]);
  assert.ok(logged.every((l) => !/whtest_/.test(String(l.d || ''))), 'no secret in the log');
});
test('hook: the answer does not wait for the ingester, and an ingester failure does not change it', async () => {
  let release; P.kick = () => new Promise((ok, no) => { order.push('kick'); release = () => no(new Error('ingester down')); });
  try { const f = fakeDb(); const r = await run(delivery(event()), f.stubs); assert.equal(r.code, 200); assert.deepEqual(order, ['saved', 'answer 200', 'kick']); release(); await new Promise((ok) => setImmediate(ok)); }
  finally { P.kick = async (ev) => { order.push('kick'); kicks.push(ev); }; }
  P.kick = () => { throw new Error('sync throw'); };
  try { const f = fakeDb(); const r = await run(delivery(event()), f.stubs); assert.equal(r.code, 200); }
  finally { P.kick = async (ev) => { order.push('kick'); kicks.push(ev); }; }
});
test('hook: bad, missing or old signatures are refused (400) and nothing is saved', async () => {
  const f = fakeDb(); const ev = event();
  for (const d of [delivery(ev, { secret: OLD }), delivery(ev, { sig: false }), delivery(ev, { sig: 'v1=abc' }), delivery(ev, { t: now() - 600 }), delivery(ev, { t: 'abc' })]) {
    const r = await run(d, f.stubs); assert.equal(r.code, 400);
  }
  assert.equal(f.rows.size, 0); assert.equal(kicks.length, 0); assert.ok(logged.length >= 5 && logged.every((l) => l.ok === false));
});
test('hook: a body changed after signing is refused', async () => {
  const f = fakeDb(); const ev = event(); const d = delivery(ev); d.body = Buffer.from(JSON.stringify(Object.assign({}, ev, { accountId: 'acc_2' })));
  const r = await run(d, f.stubs); assert.equal(r.code, 400); assert.equal(f.rows.size, 0);
});
test('hook: another tenant, correctly signed, is answered 200 ignored: nothing saved, nothing kicked, the shape logged without the value', async () => {
  const f = fakeDb(); P._notes['tenant ignored'] = undefined;
  for (const tenantId of ['tenant-other', 'tenant-test-2', 5, { id: TENANT }, [TENANT]]) {
    const r = await run(delivery(event({ tenantId })), f.stubs);
    assert.equal(r.code, 200, JSON.stringify(tenantId)); assert.deepEqual(r.body, { ok: true, ignored: 'tenant' });
  }
  assert.equal(f.rows.size, 0); assert.equal(kicks.length, 0);
  const l = logged.filter((x) => x.e === 'tenant ignored');
  assert.equal(l.length, 1, 'once a minute'); assert.equal(l[0].ok, false);
  assert.match(l[0].d, /^tenantId present, 12 chars, mismatch \(ours 11\); type PHASE_PASSED, seq 7, account set; event evt_/);
  assert.ok(!/tenant-other/.test(l[0].d), 'never the value');
  P._notes['tenant ignored'] = undefined;
  await run(delivery(event({ tenantId: { id: 'x' } })), f.stubs);
  assert.match(logged[logged.length - 1].d, /^tenantId non-string \(object\);/);
});
test('hook: no tenant (missing, null, blank) with a valid signature is saved (general items), 200, and the shape logged', async () => {
  const f = fakeDb(); P._notes['tenant missing, saved'] = undefined;
  const g = event({ accountId: '', sequence: 0, type: 'TRADING_MODE_SET', data: { mode: 'TRADING_CLOSE_ONLY', instrumentId: 'BTCUSDT-PERP', automatic: true } }); delete g.tenantId;
  const r = await run(delivery(g), f.stubs);
  assert.equal(r.code, 200); assert.deepEqual(r.body, { ok: true });
  assert.deepEqual(f.rows.get(g.eventId).slice(1, 4), ['TRADING_MODE_SET', '', 0]); assert.deepEqual(JSON.parse(f.rows.get(g.eventId)[4]), g);
  assert.deepEqual(kicks, [{ accountId: '', eventId: g.eventId, type: 'TRADING_MODE_SET', sequence: 0 }]);
  const l = logged.find((x) => x.e === 'tenant missing, saved'); assert.ok(l); assert.equal(l.ok, true);
  assert.equal(l.d, 'tenantId missing; type TRADING_MODE_SET, seq 0, account empty');
  for (const tenantId of [null, '', '   ']) { const ev = event({ tenantId, accountId: '', sequence: 0, type: 'TRADING_MODE_SET' }); assert.equal((await run(delivery(ev), f.stubs)).code, 200); assert.ok(f.rows.has(ev.eventId), JSON.stringify(tenantId)); }
  // still signed: a missing tenant never lets an unsigned or wrongly signed body in
  const bad = event({ accountId: '', sequence: 0, type: 'TRADING_MODE_SET' }); delete bad.tenantId;
  assert.equal((await run(delivery(bad, { secret: OLD }), f.stubs)).code, 400); assert.equal((await run(delivery(bad, { sig: false }), f.stubs)).code, 400);
  assert.ok(!f.rows.has(bad.eventId));
});
test('tenantOf(): trims and ignores case; tenant_id or tenant only when tenantId is absent; shapes never hold the value', () => {
  assert.deepEqual(P.tenantOf({ tenantId: TENANT }, TENANT), { use: 'ours', shape: '11 chars' });
  assert.equal(P.tenantOf({ tenantId: ' ' + TENANT + '\n' }, TENANT).use, 'ours');
  assert.match(P.tenantOf({ tenantId: ' ' + TENANT }, TENANT).shape, /spaces trimmed/);
  assert.match(P.tenantOf({ tenantId: TENANT.toUpperCase() }, TENANT).shape, /case differs/);
  assert.equal(P.tenantOf({ tenant_id: TENANT }, TENANT).use, 'ours'); assert.equal(P.tenantOf({ tenant: 'x' }, TENANT).shape, 'tenant present, 1 chars, mismatch (ours 11)');
  assert.equal(P.tenantOf({ tenantId: null, tenant_id: TENANT }, TENANT).use, 'none', 'tenantId wins when present');
  assert.deepEqual(P.tenantOf({}, TENANT), { use: 'none', shape: 'missing' });
  assert.deepEqual(P.tenantOf({ tenantId: 42 }, '42'), { use: 'ours', shape: 'number' });
  assert.equal(P.tenantOf({ tenantId: true }, TENANT).use, 'other');
});
test('hook: X-PTE-Event-Id must match the signed eventId', async () => {
  const f = fakeDb(); const ev = event();
  for (const id of [null, '', 'evt_other', ev.eventId + ' ']) { const r = await run(delivery(ev, { id }), f.stubs); assert.equal(r.code, 400, String(id)); }
  const noId = event({ eventId: undefined }); delete noId.eventId; assert.equal((await run(delivery(noId, { id: '' }), f.stubs)).code, 400);
  const long = event({ eventId: 'e'.repeat(201) }); assert.equal((await run(delivery(long), f.stubs)).code, 400, 'over 200 characters');
  assert.equal(f.rows.size, 0);
});
test('hook: a signed body that is not a JSON object is refused', async () => {
  const f = fakeDb();
  for (const b of ['not json', '[1,2]', 'null', '"x"']) { const r = await run(delivery(b, { id: 'x' }), f.stubs); assert.equal(r.code, 400, b); }
  assert.equal(f.rows.size, 0);
});
test('hook: a repeat is answered 200, adds no row and does not kick again', async () => {
  const f = fakeDb(); const ev = event();
  assert.equal((await run(delivery(ev), f.stubs)).code, 200);
  order = []; const r = await run(delivery(ev, { t: now() - 5 }), f.stubs);
  assert.equal(r.code, 200); assert.deepEqual(r.body, { ok: true, repeat: true }); assert.equal(f.rows.size, 1); assert.equal(kicks.length, 1); assert.deepEqual(order, ['answer 200']);
});
test('hook: a failed save answers 500 (the engine retries), logs ids only, kicks nothing', async () => {
  const f = fakeDb({ fail: true }); const ev = event({ data: { note: 'private words' } }); const r = await run(delivery(ev), f.stubs);
  assert.equal(r.code, 500); assert.equal(kicks.length, 0);
  const l = logged.find((x) => x.ok === false && /not saved/.test(x.d)); assert.ok(l, 'logged'); assert.ok(!/private words/.test(l.d));
});
test('hook: not set up (no secret, or no tenant id) is 503 and nothing is saved', async () => {
  const f = fakeDb(); const ev = event();
  CONF = { secrets: [], tenantId: TENANT }; assert.equal((await run(delivery(ev), f.stubs)).code, 503);
  CONF = { secrets: [SECRET], tenantId: '' }; assert.equal((await run(delivery(ev), f.stubs)).code, 503);
  assert.equal(f.rows.size, 0);
});
test('hook: a general restriction (sequence 0, empty accountId) and an unknown type are saved as sent', async () => {
  const f = fakeDb();
  const g = event({ accountId: '', sequence: 0, type: 'TRADING_MODE_SET' }); assert.equal((await run(delivery(g), f.stubs)).code, 200);
  assert.deepEqual(f.rows.get(g.eventId).slice(1, 4), ['TRADING_MODE_SET', '', 0]);
  const u = event({ type: 'SOMETHING_NEW', sequence: 'x' }); assert.equal((await run(delivery(u), f.stubs)).code, 200);
  assert.deepEqual(f.rows.get(u.eventId).slice(1, 4), ['SOMETHING_NEW', 'acc_1', null]);
});

// ---------- through express with hooks.raw (the exact bytes reach the check) ----------
test('route: hooks.raw keeps the exact bytes, whatever the content type', async () => {
  const f = fakeDb(); const app = express(); app.post('/api/hooks/pte', H.raw('pte'), (req, r) => withDb(f.stubs, () => P.hook(req, r)));
  const srv = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  try {
    const post = (d, type) => new Promise((ok, no) => { const rq = http.request({ host: '127.0.0.1', port: srv.address().port, method: 'POST', path: '/api/hooks/pte', headers: Object.assign({ 'Content-Type': type, 'Content-Length': d.body.length }, d.headers) }, (rs) => { rs.resume(); rs.on('end', () => ok(rs.statusCode)); }); rq.on('error', no); rq.end(d.body); });
    const ev = event(); const spaced = Buffer.from(JSON.stringify(ev, null, 2)); const t = now();
    const d = { body: spaced, headers: { 'x-pte-signature': 't=' + t + ',v1=' + sign(SECRET, t, spaced), 'x-pte-event-id': ev.eventId } };
    assert.equal(await post(d, 'application/json'), 200); assert.ok(f.rows.has(ev.eventId));
    assert.equal(await post(delivery(event(), { secret: OLD }), 'text/plain'), 400);
  } finally { srv.close(); }
});

// ---------- the real pte_inbox ----------
test('hook on the database: one row per event id, a repeat adds none', { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' }, async () => {
  const had = await dbm.one("SELECT to_regclass('public.pte_inbox') AS t");
  if (!had.t) await dbm.q('CREATE TABLE pte_inbox (id BIGSERIAL PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, type TEXT, account_id TEXT, seq BIGINT, body JSONB NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT now(), done_at TIMESTAMPTZ, tries INT NOT NULL DEFAULT 0, error TEXT)');
  const ev = event({ eventId: 'evt_test_' + crypto.randomUUID() });
  try {
    const r1 = res(); await P.hook(delivery(ev), r1); assert.equal(r1.code, 200);
    const r2 = res(); await P.hook(delivery(ev), r2); assert.equal(r2.code, 200); assert.equal(r2.body.repeat, true);
    const rows = await dbm.all('SELECT type, account_id, seq, body FROM pte_inbox WHERE event_id=$1', [ev.eventId]);
    assert.equal(rows.length, 1); assert.equal(rows[0].type, 'PHASE_PASSED'); assert.equal(Number(rows[0].seq), 7); assert.deepEqual(rows[0].body, ev);
  } finally {
    await dbm.q('DELETE FROM pte_inbox WHERE event_id=$1', [ev.eventId]);
    if (!had.t) await dbm.q('DROP TABLE pte_inbox');
  }
});

test.after(async () => { H.log = realLog; H.refused = realRefused; try { await dbm.end(); } catch (e) { /* no pool */ } });
