#!/usr/bin/env node
// This month's sales per plan (the Catalog page's Limits view) never reach the stored catalog or a draft's snapshot (lane pricing-fixes):
//   - the page keeps them in its own map (SOLD), works on copies of the live catalog's extras (pick), and saves the draft's snapshot
//     from the catalog exactly as it was loaded (LIVE_TXT). Before, a sale since the last publish made the snapshot differ from the
//     stored catalog, so the approver saw "Older Draft Set Aside" with no Approve button.
//   - publishing (PUT /api/admin/catalog) drops any x.limits.plans[*].sold that an older page still sends
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/catalog_sold.test.js
//
// Local lane database only (fs_<lane> on localhost); stop the lane server first. The catalog row, catalog.approvals and the audit rows
// this test writes are put back or removed at the end; the test admin is removed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'admin', 'pages', 'catalog.js'), 'utf8');

test('the Catalog page keeps sales out of S.limits and saves the snapshot from the catalog as loaded', () => {
  assert.doesNotMatch(SRC, /sold:\s*soldThisMonth/, 'no sold count is written into the limits');
  assert.match(SRC, /const SOLD = \{\};/);
  assert.match(SRC, /function limPlan\(pid\) \{[^\n]*delete l\.sold;[^\n]*SOLD\[pid\] = soldThisMonth\(pid\);/);
  assert.match(SRC, /const LIVE_TXT = JSON\.stringify\(BO\.catalog\);/);
  assert.match(SRC, /snap: JSON\.parse\(LIVE_TXT\)/);
  assert.doesNotMatch(SRC, /snap: LIVE[,\s}]/, 'the snapshot is never the page\'s working copy');
  assert.match(SRC, /const pick = \(k, d\) => JSON\.parse\(JSON\.stringify\(/, 'extras are copies, never the live objects');
  // the Limits view reads the map
  assert.match(SRC, /const sold = SOLD\[p\.id\] \|\| 0;/);
});

let db, core, server, base, admin; let CAT0 = null; let APPR0; const T0 = new Date();
function api(user, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const rq = http.request(base + '/api/admin' + p, { method, headers: Object.assign({ 'x-qa-user': String(user.id) }, data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
}
test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db'); core = require('../../server/core');
  CAT0 = (await db.one('SELECT data, updated_by, updated_at FROM catalog WHERE id=1'));
  APPR0 = (await db.one("SELECT v FROM kv WHERE k='catalog.approvals'")) || null;
  const tag = crypto.randomBytes(4).toString('hex').toUpperCase();
  admin = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,kyc_status,status) VALUES($1,$2,'x','QA','Sold','admin',true,'verified','active') RETURNING *", ['T-QS' + tag, 'qa-sold-' + tag.toLowerCase() + '@qa.fundedsky.test']);
  const express = require('express'); const app = express(); app.use(express.json({ limit: '5mb' }));
  app.use((req, res, next) => { db.one('SELECT * FROM users WHERE id=$1', [+req.headers['x-qa-user']]).then((u) => { req.user = u; next(); }, next); });
  const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out === undefined ? { ok: true } : out); } catch (e) { res.status(e.status && e.status < 600 ? e.status : 500).json({ error: e.status ? e.message : String(e.stack || e) }); } };
  app.use('/api/admin', require('../../server/admin').router(h));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (!DB_OK) return;
  if (server) server.close();
  if (CAT0) { await db.q('UPDATE catalog SET data=$1, updated_by=$2, updated_at=$3 WHERE id=1', [CAT0.data, CAT0.updated_by, CAT0.updated_at]); await core.catalog(true); }
  if (APPR0) await db.q("INSERT INTO kv(k,v) VALUES('catalog.approvals',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(APPR0.v)]); else await db.q("DELETE FROM kv WHERE k='catalog.approvals'");
  if (admin) { await db.q('DELETE FROM audit WHERE actor_id=$1 AND created_at >= $2', [admin.id, T0]).catch(() => {}); await db.q('DELETE FROM sessions WHERE user_id=$1', [admin.id]); await db.q('DELETE FROM users WHERE id=$1', [admin.id]); }
  await db.end();
});

T2('publishing drops sold counts an older page sends in x.limits.plans; the rest of the limits are kept', async () => {
  const cur = await core.catalog(true); const c = JSON.parse(JSON.stringify(cur));
  c.version = (cur.version || 1) + 1;
  c.x = Object.assign({}, c.x || {}); c.x.limits = Object.assign({ maxActive: 5, plans: {} }, JSON.parse(JSON.stringify((c.x && c.x.limits) || {})));
  c.x.limits.plans = Object.assign({}, c.x.limits.plans, { classic: Object.assign({}, (c.x.limits.plans || {}).classic, { perTrader: 4, cap: 0, countries: '', sold: 137 }), sprint: { perTrader: 5, cap: 0, countries: '', sold: 9 } });
  const r = await api(admin, 'PUT', '/catalog', c);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const saved = (await db.one('SELECT data FROM catalog WHERE id=1')).data;
  assert.equal(saved.version, c.version);
  const lp = saved.x.limits.plans;
  assert.equal(lp.classic.perTrader, 4); assert.equal(lp.sprint.perTrader, 5);
  assert.ok(Object.values(lp).every((l) => !('sold' in l)), 'no sold key is stored: ' + JSON.stringify(lp));
});
