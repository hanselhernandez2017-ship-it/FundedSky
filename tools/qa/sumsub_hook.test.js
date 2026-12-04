#!/usr/bin/env node
// Tests for the Sumsub web hook's age check in server/flows.js (nightly finding F8, Dec 4): a signed event with no readable time
// (createdAtMs, or the older createdAt) is refused (400, logged) instead of skipping the 7-day replay check. Nothing here reaches
// Sumsub: no App Token is set, so the event alone is used.
//
//   node --test tools/qa/sumsub_hook.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/sumsub_hook.test.js   also once() and webhook_log
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never in production or on Railway. They use a
// trader id that does not exist (fs-999999999), so no one's status changes, and remove their webhook_events and webhook_log rows.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.SUMSUB_BASE;
global.fetch = async (url) => { throw new Error('no network in this test: ' + url); };

const H = require('../../server/hooks');
const F = require('../../server/flows');
const dbm = require('../../server/db');
const SECRET = 'unit-test-webhook-secret-' + crypto.randomBytes(4).toString('hex');
H.stored = async (id) => (id === 'sumsub' ? { webhookSecret: SECRET, levelName: 'basic-kyc-level', appToken: '', secretKey: '' } : null);
const realLog = H.log; const realOnce = H.once; const logged = []; const handled = [];
const stubs = () => { H.log = async (p, e, ok, d) => { logged.push({ p, e, ok, d }); }; H.once = async (p, id, fn) => { handled.push(id); return { out: { applied: null } }; }; logged.length = 0; handled.length = 0; };

const stamp = (d) => new Date(d).toISOString().replace('T', ' ').slice(0, 23);
const ev = (o) => Object.assign({ type: 'applicantReviewed', externalUserId: 'fs-999999999', applicantId: 'app-unit-1', reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL' } }, o);
async function send(obj) {
  const raw = Buffer.from(JSON.stringify(obj)); const res = { code: 200, body: null, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; }, send(b) { res.body = b; return res; }, set() { return res; } };
  await F.sumsubHook({ body: raw, headers: { 'x-payload-digest': crypto.createHmac('sha256', SECRET).update(raw).digest('hex'), 'x-payload-digest-alg': 'HMAC_SHA256_HEX' }, ip: '127.0.0.1' }, res);
  return res;
}

test('a signed event with no time at all is refused (400) and logged, never handled', async () => {
  stubs(); const r = await send(ev({}));
  assert.equal(r.code, 400); assert.deepEqual(r.body, { ok: false, error: 'no event time' }); assert.equal(handled.length, 0);
  assert.deepEqual(logged.map((l) => [l.p, l.e, l.ok, l.d]), [['sumsub', 'no event time refused', false, 'applicantReviewed']]);
});
test('a signed event whose time cannot be read is refused too', async () => {
  for (const t of ['', 'yesterday', '2026-13-45 99:99:99.000', 0, null]) { stubs(); const r = await send(ev({ createdAtMs: t })); assert.equal(r.code, 400, JSON.stringify(t)); assert.equal(handled.length, 0); }
});
test('a fresh event (createdAtMs, or the older createdAt field) is handled', async () => {
  stubs(); let r = await send(ev({ createdAtMs: stamp(Date.now()) })); assert.equal(r.code, 200); assert.equal(handled.length, 1);
  stubs(); r = await send(ev({ createdAt: stamp(Date.now() - 60000) })); assert.equal(r.code, 200); assert.equal(handled.length, 1);
});
test('an event older than 7 days is still ignored (200, not handled)', async () => {
  stubs(); const r = await send(ev({ createdAtMs: stamp(Date.now() - 8 * 864e5) })); assert.equal(r.code, 200); assert.equal(r.body.ignored, 'old'); assert.equal(handled.length, 0);
});
test('a bad signature is still refused before the time is looked at', async () => {
  stubs(); const raw = Buffer.from(JSON.stringify(ev({}))); const res = { code: 200, status(c) { res.code = c; return res; }, send() { return res; }, json() { return res; } };
  await F.sumsubHook({ body: raw, headers: { 'x-payload-digest': 'ab'.repeat(32) }, ip: '127.0.0.1' }, res); assert.equal(res.code, 400); assert.equal(handled.length, 0);
});

test('on the database: a refused event leaves no webhook_events claim; a fresh one is claimed once', { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' }, async () => {
  H.log = realLog; H.once = realOnce; const tag = crypto.randomBytes(4).toString('hex'); const ids = [];
  const digest = (o) => 'body:' + crypto.createHash('sha256').update(Buffer.from(JSON.stringify(o))).digest('hex').slice(0, 32);
  try {
    const none = ev({ applicantId: 'app-unit-' + tag }); ids.push(digest(none));
    let r = await send(none); assert.equal(r.code, 400);
    assert.equal(await dbm.one("SELECT 1 FROM webhook_events WHERE provider='sumsub' AND event_id=$1", [digest(none)]), null);
    assert.ok(await dbm.one("SELECT 1 FROM webhook_log WHERE provider='sumsub' AND event='no event time refused' AND created_at > now() - interval '1 minute'"));
    const fresh = ev({ applicantId: 'app-unit-' + tag, createdAtMs: stamp(Date.now()) }); ids.push(digest(fresh));
    r = await send(fresh); assert.equal(r.code, 200); assert.equal(r.body.ok, true);
    r = await send(fresh); assert.equal(r.body.ignored, 'repeat');
  } finally {
    await dbm.q("DELETE FROM webhook_events WHERE provider='sumsub' AND event_id = ANY($1)", [ids]);
    await dbm.q("DELETE FROM webhook_log WHERE provider='sumsub' AND created_at > now() - interval '5 minutes' AND (event IN ('no event time refused', 'repeat ignored', 'bad signature') OR detail LIKE '%999999999%')");
    await dbm.pool.end();
  }
});
