#!/usr/bin/env node
// Tests for server/crisp.js (nightly findings F6 and F7, Dec 4):
// - F6: the chat identity signature (fs_sig) carries an expiry (24 h) inside the signed text; expired, far-future, legacy (no expiry),
//   tampered or other-user signatures never link a chat to a trader.
// - F7: the web hook handles the event before answering: 200 only once it is saved, 500 (and a webhook_log line) when saving failed.
//   The key is still checked first (a wrong key is refused with 403 and nothing is handled).
// fetch is mocked: nothing here reaches Crisp. Support notifications and Slack alerts are stubbed.
//
//   node --test tools/qa/crisp.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/crisp.test.js   also the hook on the database
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never in production or on Railway. They make one
// chat ticket with a random Crisp session id and delete it (and its messages) at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const CR = require('../../server/crisp');
const I = require('../../server/integrations');
const H = require('../../server/hooks');
const support = require('../../server/support');
const dbm = require('../../server/db');

const WEBSITE = '00000000-0000-4000-8000-000000000001';
const CONF = { websiteId: WEBSITE, tokenId: 'unit-test-id', tokenKey: 'unit-test-key' };
const KEY = I.crispHookKey();
const seenAlerts = []; const notified = []; const logged = [];
I.cfg = async (id) => (id === 'crisp' ? CONF : null);
I.seen = async () => {};
I.alert = async (k, t) => { seenAlerts.push([k, t]); };
support.onTraderMessage = async (id, text, o) => { notified.push([id, o]); };
const realLog = H.log; H.log = async (p, e, ok, d) => { logged.push({ p, e, ok, d }); };

// Crisp's conversation meta, as the hook reads it (session data set by the page: fs_uid + fs_sig)
let META = {};
global.fetch = async (url) => {
  assert.ok(String(url).startsWith('https://api.crisp.chat/v1/website/' + WEBSITE + '/conversation/'), 'only the Crisp API stand-in: ' + url);
  return new Response(JSON.stringify({ error: false, data: META }), { status: 200, headers: { 'content-type': 'application/json' } });
};
async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
const sid = () => 'session_' + crypto.randomUUID();
const res = (order) => { const r = { code: null, status(c) { r.code = c; return r; }, end() { order.push('answer ' + r.code); return r; } }; return r; };
const req = (body, key = KEY) => ({ query: { key }, body: Buffer.from(JSON.stringify(body)), ip: '127.0.0.1', headers: {} });
const msg = (s, o = {}) => ({ website_id: WEBSITE, event: 'message:send', data: Object.assign({ session_id: s, type: 'text', from: 'user', content: 'Hello, I need help with my payout', fingerprint: 123456789, timestamp: Date.now() }, o) });
const macFor = (uid, exp) => I.mac('crisp-user:' + uid + '|' + exp).slice(0, 40);

// ---------- F6: the identity signature ----------
test('identity(): a signature with its expiry, about 24 hours ahead', () => {
  const id = CR.identity({ id: 42 }); assert.equal(id.id, '42'); assert.match(id.sig, /^\d{10}\.[0-9a-f]{40}$/);
  const exp = Number(id.sig.split('.')[0]); const now = Math.floor(Date.now() / 1000); assert.ok(exp > now + CR.SIG_TTL - 5 && exp <= now + CR.SIG_TTL);
  assert.equal(CR.identity(null), null);
});
test('sigOk(): accepts our own fresh signature for that trader only', () => {
  const s = CR.sigFor(42); assert.equal(CR.sigOk('42', s), true); assert.equal(CR.sigOk(42, s), true);
  assert.equal(CR.sigOk('43', s), false, 'another trader'); assert.equal(CR.sigOk('', s), false); assert.equal(CR.sigOk('42abc', s), false);
  const [e, m] = s.split('.'); assert.equal(CR.sigOk('42', e + '.' + (m[0] === 'a' ? 'b' : 'a') + m.slice(1)), false, 'tampered mac');
  assert.equal(CR.sigOk('42', (Number(e) + 1) + '.' + m), false, 'expiry moved');
});
test('sigOk(): an expired signature is refused, and so is one dated further ahead than 24 hours', () => {
  const old = CR.sigFor(42, Date.now() - (CR.SIG_TTL + 1) * 1000); assert.equal(CR.sigOk('42', old), false, 'expired');
  assert.equal(CR.sigOk('42', CR.sigFor(42, Date.now() - (CR.SIG_TTL - 60) * 1000)), true, 'a minute before expiry still works');
  const far = Math.floor(Date.now() / 1000) + 3 * 24 * 3600; assert.equal(CR.sigOk('42', far + '.' + macFor(42, far)), false, 'too far ahead');
  assert.equal(CR.sigOk('42', CR.sigFor(42), Date.now() + (CR.SIG_TTL + 1) * 1000), false, 'checked against the given clock');
});
test('sigOk(): the old never-expiring signature (mac of the id alone) and junk are refused', () => {
  assert.equal(CR.sigOk('42', I.mac('crisp-user:42').slice(0, 40)), false);
  for (const s of ['', null, undefined, 'x', '1.2', '9999999999.' + 'g'.repeat(40), {}]) assert.equal(CR.sigOk('42', s), false, String(s));
});

// ---------- F7: the web hook (database stubbed) ----------
// A stub database: records each statement; failInsert makes the message insert fail
function fakeDb(order, opt = {}) {
  const rows = { ticket: null, msgs: [] };
  return { rows, stubs: {
    one: async (sql, p) => {
      if (/FROM kv WHERE k='crisp.hookkey'/.test(sql)) return null;
      if (/^SELECT \* FROM tickets WHERE crisp_session/.test(sql)) return rows.ticket;
      if (/^SELECT id FROM users WHERE id=\$1/.test(sql)) return { id: p[0] };
      if (/^INSERT INTO tickets/.test(sql)) { order.push('ticket'); rows.ticket = { id: 900001, user_id: p[0], status: 'open' }; return rows.ticket; }
      if (/^SELECT 1 FROM ticket_msgs/.test(sql)) return null;
      if (/^INSERT INTO ticket_msgs/.test(sql)) { if (opt.failInsert) { order.push('insert failed'); throw Object.assign(new Error('connection lost'), { code: '57P01' }); } if (opt.dupInsert) return null; order.push('message'); rows.msgs.push(p); return { id: 1 }; }
      return null; },
    q: async (sql, p) => { if (/^INSERT INTO ticket_msgs/.test(sql)) { order.push('note'); rows.msgs.push(p); } else if (/^UPDATE tickets SET status/.test(sql)) order.push('status'); return { rowCount: 1 }; },
    all: async () => [] } };
}

test('hook: a wrong or missing key is refused (403) and nothing is handled', async () => {
  for (const k of ['x'.repeat(32), '', KEY.slice(0, -1) + (KEY.endsWith('0') ? '1' : '0')]) {
    const order = []; const f = fakeDb(order); const r = res(order);
    await withDb(f.stubs, () => CR.hook(req(msg(sid()), k), r)); assert.equal(r.code, 403); assert.deepEqual(order, ['answer 403']);
  }
});
test('hook: the answer (200) goes only after the message is saved', async () => {
  const order = []; const f = fakeDb(order); const r = res(order); META = {}; notified.length = 0;
  await withDb(f.stubs, () => CR.hook(req(msg(sid())), r));
  assert.equal(r.code, 200); assert.deepEqual(order.filter((x) => x !== 'note'), ['ticket', 'message', 'status', 'answer 200']); assert.equal(notified.length, 1);
});
test('hook: a failed insert answers 500 (Crisp is not told it was delivered) and is logged with ids only', async () => {
  const order = []; const f = fakeDb(order, { failInsert: true }); const r = res(order); logged.length = 0; notified.length = 0;
  await withDb(f.stubs, () => CR.hook(req(msg(sid())), r));
  assert.equal(r.code, 500); assert.equal(order[order.length - 1], 'answer 500'); assert.ok(!order.includes('answer 200'));
  assert.equal(logged.length, 1); assert.equal(logged[0].p, 'crisp'); assert.equal(logged[0].ok, false); assert.equal(logged[0].e, 'message:send');
  assert.ok(!/payout|Hello/.test(logged[0].d), 'no message text in the log: ' + logged[0].d); assert.equal(notified.length, 0);
});
test('hook: a repeat that finds its fingerprint already saved changes nothing more and answers 200', async () => {
  const order = []; const f = fakeDb(order, { dupInsert: true }); f.rows.ticket = { id: 900001, user_id: null, status: 'pending' }; const r = res(order); notified.length = 0;
  await withDb(f.stubs, () => CR.hook(req(msg(sid())), r));
  assert.equal(r.code, 200); assert.deepEqual(order, ['answer 200']); assert.equal(notified.length, 0);
});
test('hook: an event for another website, or a broken body, changes nothing', async () => {
  let order = []; let f = fakeDb(order); let r = res(order);
  await withDb(f.stubs, () => CR.hook(req(Object.assign(msg(sid()), { website_id: 'other' })), r)); assert.equal(r.code, 200); assert.deepEqual(order, ['answer 200']);
  order = []; f = fakeDb(order); r = res(order);
  await withDb(f.stubs, () => CR.hook({ query: { key: KEY }, body: Buffer.from('{not json'), ip: '127.0.0.1', headers: {} }, r)); assert.equal(r.code, 400);
});
test('hook: a fresh signature links the chat to the trader; an expired or legacy one opens a guest ticket with the staff note', async () => {
  const run = async (sig) => { const order = []; const f = fakeDb(order); META = { data: { fs_uid: '42', fs_sig: sig } }; await withDb(f.stubs, () => CR.hook(req(msg(sid())), res(order))); return { f, order }; };
  let x = await run(CR.sigFor(42)); assert.equal(x.f.rows.ticket.user_id, 42); assert.ok(!x.order.includes('note'));
  x = await run(CR.sigFor(42, Date.now() - 25 * 3600 * 1000)); assert.equal(x.f.rows.ticket.user_id, null); assert.ok(x.order.includes('note'), 'guest note');
  x = await run(I.mac('crisp-user:42').slice(0, 40)); assert.equal(x.f.rows.ticket.user_id, null);
  META = {};
});

// ---------- on the database ----------
test('hook on the database: one ticket, one message per fingerprint, linked by a fresh signature', { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' }, async () => {
  const realOne = dbm.one; dbm.one = async (sql, p) => (/FROM kv WHERE k='crisp.hookkey'/.test(sql) ? null : realOne(sql, p));
  const s = sid(); const u = await realOne("SELECT id FROM users WHERE role='trader' ORDER BY id LIMIT 1"); assert.ok(u, 'a trader in the lane database');
  try {
    META = { data: { fs_uid: String(u.id), fs_sig: CR.sigFor(u.id) } }; notified.length = 0;
    const order = []; const r1 = res(order); await CR.hook(req(msg(s)), r1); assert.equal(r1.code, 200);
    const r2 = res(order); await CR.hook(req(msg(s)), r2); assert.equal(r2.code, 200, 'the same delivery again');
    const r3 = res(order); await CR.hook(req(msg(s, { content: 'Second message', fingerprint: 987654321 })), r3); assert.equal(r3.code, 200);
    const t = await realOne('SELECT * FROM tickets WHERE crisp_session=$1', [s]); assert.equal(t.user_id, u.id); assert.equal(t.channel, 'Chat');
    const n = await realOne('SELECT count(*)::int n FROM ticket_msgs WHERE ticket_id=$1 AND NOT internal', [t.id]); assert.equal(n.n, 2);
    assert.equal(notified.length, 2, 'support told once per new message');
    // the database refuses the insert (a message on a ticket id that does not exist): 500, and the event is logged in webhook_log
    H.log = realLog; const s2 = sid(); dbm.one = async (sql, p) => (/FROM kv WHERE k='crisp.hookkey'/.test(sql) ? null : /^SELECT \* FROM tickets WHERE crisp_session/.test(sql) ? { id: -1, status: 'open' } : realOne(sql, p));
    const r4 = res(order); await CR.hook(req(msg(s2)), r4); assert.equal(r4.code, 500);
    assert.ok(await realOne("SELECT 1 FROM webhook_log WHERE provider='crisp' AND event='message:send' AND NOT ok AND created_at > now() - interval '1 minute'"));
  } finally {
    dbm.one = realOne; H.log = async (p, e, ok, d) => { logged.push({ p, e, ok, d }); }; META = {};
    await dbm.q('DELETE FROM ticket_msgs WHERE ticket_id IN (SELECT id FROM tickets WHERE crisp_session=$1)', [s]); await dbm.q('DELETE FROM tickets WHERE crisp_session=$1', [s]);
    await dbm.q("DELETE FROM webhook_log WHERE provider='crisp' AND event='message:send' AND NOT ok AND created_at > now() - interval '5 minutes'");
    await dbm.pool.end();
  }
});
