#!/usr/bin/env node
// Tests for server/hooks.js once() and busy(): each incoming webhook event is handled once, and a repeat that arrives while the
// first delivery is still being handled is asked to come back (503 + Retry-After), never told "done" (2xx) or "failed for good" (4xx).
// Also guards the HSTS header in server/index.js (see the note there before changing it).
//
//   node --test tools/qa/hooks_once.test.js                                                        static checks only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/hooks_once.test.js   also once() on the database
//   ... FS_PORT=<lane port> (with DATABASE_URL of that lane)                                          also the Resend webhook over HTTP
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>) and never with NODE_ENV=production or on
// Railway. They use their own provider names (qa-once-*) and remove their rows at the end. The HTTP test gives the lane's Resend
// integration a throwaway signing secret (Resend stays switched off; nothing is sent) and puts the old settings back afterwards.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
const PORT = /^\d{2,5}$/.test(String(process.env.FS_PORT || '')) ? Number(process.env.FS_PORT) : 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- static: HSTS ----------
test('HSTS: only for an https PUBLIC_URL, one year, no includeSubDomains or preload until every subdomain is confirmed on HTTPS', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
  const gate = /const HSTS = \/\^https:\/\.test\(process\.env\.PUBLIC_URL \|\| ''\);/;
  assert.match(src, gate, 'HSTS is decided by PUBLIC_URL being https');
  const m = /if \(HSTS\) res\.setHeader\('Strict-Transport-Security', '([^']*)'\)/.exec(src);
  assert.ok(m, 'the header is only set when HSTS is on');
  assert.match(m[1], /^max-age=31536000\b/);
  assert.doesNotMatch(m[1], /preload/i, 'no preload (owner decision)');
  assert.doesNotMatch(m[1], /includeSubDomains/i, 'includeSubDomains needs every *.fundedsky.com web name confirmed on HTTPS first (note in server/index.js)');
});

// ---------- busy(): the answer itself (no database needed for the response, the log write is ignored on failure) ----------
function fakeRes() { const r = { headers: {}, code: 0, body: null }; r.set = (k, v) => { r.headers[k.toLowerCase()] = v; return r; }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; }

if (!DB_OK) test('once() on the database (skipped: set DATABASE_URL to a local fs or fs_<lane> database)', { skip: true }, () => {});
else {
  const H = require(path.join(ROOT, 'server', 'hooks.js'));
  const db = require(path.join(ROOT, 'server', 'db.js'));
  const P = 'qa-once-' + crypto.randomBytes(3).toString('hex');
  test.after(async () => { await db.q("DELETE FROM webhook_events WHERE provider LIKE 'qa-once-%'"); await db.q("DELETE FROM webhook_log WHERE provider LIKE 'qa-once-%'"); await db.pool.end(); });

  test('busy(): 503 with Retry-After, retryable body', async () => {
    const r = fakeRes(); await H.busy(r, P, 'x');
    assert.equal(r.code, 503); assert.equal(r.headers['retry-after'], String(H.RETRY_AFTER)); assert.equal(r.body.retry, true);
    assert.ok(Number(r.headers['retry-after']) > 0);
  });

  test('two deliveries at once: one handles it, the other is told busy; afterwards a repeat is "already done"', async () => {
    let calls = 0; let let_go; const gate = new Promise((ok) => { let_go = ok; });
    const fn = async () => { calls++; await gate; return 'handled'; };
    const a = H.once(P, 'evt-1', fn);
    await wait(50);
    const b = await H.once(P, 'evt-1', fn);
    assert.deepEqual(b, { busy: true }, 'second delivery while the first is running');
    let_go(); const ra = await a;
    assert.equal(ra.out, 'handled'); assert.equal(calls, 1);
    assert.deepEqual(await H.once(P, 'evt-1', fn), { repeat: true }, 'repeat after it finished');
    assert.equal(calls, 1);
  });

  test('ten at once: exactly one runs, the rest are busy', async () => {
    let calls = 0; const fn = async () => { calls++; await wait(200); return 1; };
    const rs = await Promise.all(Array.from({ length: 10 }, () => H.once(P, 'evt-10', fn)));
    assert.equal(calls, 1); assert.equal(rs.filter((r) => r.out === 1).length, 1); assert.equal(rs.filter((r) => r.busy).length, 9);
  });

  test('a failure gives the claim back: the retry is handled', async () => {
    await assert.rejects(H.once(P, 'evt-fail', async () => { throw new Error('crash'); }), /crash/);
    assert.equal(await db.one('SELECT 1 FROM webhook_events WHERE provider=$1 AND event_id=$2', [P, 'evt-fail']), null);
    const r = await H.once(P, 'evt-fail', async () => 'second try'); assert.equal(r.out, 'second try');
  });

  test('a claim left by a stopped server: busy for 10 minutes, then taken over', async () => {
    await db.q("INSERT INTO webhook_events(provider,event_id,created_at) VALUES($1,'evt-young',now()-interval '9 minutes'),($1,'evt-stale',now()-interval '11 minutes')", [P]);
    let calls = 0; const fn = async () => { calls++; return 'ok'; };
    assert.deepEqual(await H.once(P, 'evt-young', fn), { busy: true });
    assert.equal((await H.once(P, 'evt-stale', fn)).out, 'ok');
    assert.equal(calls, 1);
    assert.equal((await db.one('SELECT done FROM webhook_events WHERE provider=$1 AND event_id=$2', [P, 'evt-stale'])).done, true);
    // a finished event is never taken over, however old
    await db.q("UPDATE webhook_events SET created_at=now()-interval '1 day' WHERE provider=$1 AND event_id='evt-stale'", [P]);
    assert.deepEqual(await H.once(P, 'evt-stale', fn), { repeat: true }); assert.equal(calls, 1);
  });

  test('no event id: handled every time (nothing to match repeats by)', async () => {
    let calls = 0; const fn = async () => ++calls;
    assert.equal((await H.once(P, '', fn)).out, 1); assert.equal((await H.once(P, null, fn)).out, 2);
  });

  // ---------- over HTTP: the Resend webhook on a running lane ----------
  if (!PORT) test('Resend webhook over HTTP (skipped: set FS_PORT to the lane port)', { skip: true }, () => {});
  else test('Resend webhook: a repeat during handling gets 503 + Retry-After, the event is applied once, then a repeat gets 200', async () => {
    const before = await db.one("SELECT config, enabled FROM integrations WHERE id='resend'");
    const secret = crypto.randomBytes(24).toString('base64');
    const extId = 'qa-hooks-' + crypto.randomBytes(4).toString('hex');
    const ob = await db.one("INSERT INTO outbox(to_email,subject,body,template,status,ext_id) VALUES('hooks-qa@fundedsky.test','QA webhook test','x','qa','sent',$1) RETURNING id", [extId]);
    // a throwaway signing secret, stored as plain text (dec() passes it through); Resend itself stays off
    if (before) await db.q("UPDATE integrations SET config = config || jsonb_build_object('webhookSecret', $1::text) WHERE id='resend'", [secret]);
    else await db.q("INSERT INTO integrations(id,config,enabled) VALUES('resend',jsonb_build_object('webhookSecret',$1::text),false)", [secret]);
    const svixId = 'msg_qa_' + crypto.randomBytes(6).toString('hex');
    const send = (id) => new Promise((resolve, reject) => {
      const body = Buffer.from(JSON.stringify({ type: 'email.delivered', created_at: new Date().toISOString(), data: { email_id: extId } }));
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = 'v1,' + crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(`${id}.${ts}.${body}`).digest('base64');
      const req = http.request({ host: '127.0.0.1', port: PORT, method: 'POST', path: '/api/hooks/resend', headers: { Host: 'fundedsky.localhost:' + PORT, 'Content-Type': 'application/json', 'Content-Length': body.length, 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': sig } }, (res) => {
        const ch = []; res.on('data', (c) => ch.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(ch).toString('utf8') }));
      });
      req.on('error', reject); req.end(body);
    });
    // hold the outbox row so the first delivery waits inside its handler
    const lock = await db.pool.connect();
    try {
      await lock.query('BEGIN'); await lock.query('SELECT 1 FROM outbox WHERE id=$1 FOR UPDATE', [ob.id]);
      const first = send(svixId);
      let claimed = false; for (let i = 0; i < 50 && !claimed; i++) { await wait(100); claimed = !!(await db.one('SELECT 1 FROM webhook_events WHERE provider=$1 AND event_id=$2 AND NOT done', ['resend', svixId])); }
      assert.ok(claimed, 'first delivery claimed the event and is waiting');
      const dup = await send(svixId);
      assert.equal(dup.status, 503, 'in-progress repeat is retryable: ' + dup.text); assert.equal(dup.headers['retry-after'], String(H.RETRY_AFTER));
      await lock.query('COMMIT');
      const r1 = await first; assert.equal(r1.status, 200, r1.text);
      const row = await db.one('SELECT status, events FROM outbox WHERE id=$1', [ob.id]);
      assert.equal(row.status, 'delivered'); assert.equal(row.events.length, 1, 'applied once');
      const again = await send(svixId); assert.equal(again.status, 200); assert.equal(again.headers['retry-after'], undefined);
      assert.equal((await db.one('SELECT events FROM outbox WHERE id=$1', [ob.id])).events.length, 1, 'repeat after done changes nothing');
      assert.ok(await db.one("SELECT 1 FROM webhook_log WHERE provider='resend' AND event='in progress, retry asked' AND detail LIKE $1", ['%' + svixId + '%']), 'logged');
    } finally {
      await lock.query('ROLLBACK').catch(() => {}); lock.release();
      await db.q('DELETE FROM outbox WHERE id=$1', [ob.id]);
      await db.q("DELETE FROM webhook_events WHERE provider='resend' AND event_id=$1", [svixId]);
      if (before) await db.q("UPDATE integrations SET config=$1, enabled=$2 WHERE id='resend'", [before.config, before.enabled]); else await db.q("DELETE FROM integrations WHERE id='resend'");
    }
  });
}
