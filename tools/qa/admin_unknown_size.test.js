#!/usr/bin/env node
// Back Office lists survive an account whose rules can't be worked out (a plan size the catalogue doesn't list, e.g. classic 30000):
// that account comes back as a basic row (rulesError, rule figures null, balances as stored) with one log line an hour, and the rest of
// the list comes back as usual (server/admin.js acctRows, rulesRow). Lane database only; everything it makes is removed.
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/admin_unknown_size.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

test('an account with a size missing from the catalogue comes back as a basic row marked rulesError; the others as usual', { skip: !DB_OK }, async () => {
  const db = require('../../server/db'); const core = require('../../server/core'); const admin = require('../../server/admin');
  const tag = crypto.randomBytes(5).toString('hex'); const ids = ['QA-SZ-' + tag + '-A', 'QA-SZ-' + tag + '-B'];
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role) VALUES($1,$2,'x','QA','Size','trader') RETURNING id", ['QA-SZ-' + tag, `qa-sz-${tag}@example.test`]);
  const logs = []; const err = console.error; console.error = (...a) => { logs.push(a.join(' ')); };
  try {
    await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',50000,'evaluation','active',50000,50000,50000,45000)", [ids[0], u.id]);
    await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',30000,'evaluation','active',30000,30000,30000,27000)", [ids[1], u.id]);
    const cat = await core.catalog();
    const rows = await db.all('SELECT a.*, u.email, u.first, u.last, u.tid FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id = ANY($1::text[]) ORDER BY a.id', [ids]);
    const out = await admin._acctRows(cat, rows);
    assert.deepEqual(out.map((r) => r.id), ids, 'both accounts come back: the unknown size is not hidden');
    const [good, odd] = out;
    assert.ok(!good.rulesError, 'a normal row has no rulesError'); assert.ok(good.maxLoss > 0, 'a normal row has its rules');
    assert.equal(odd.rulesError, true);
    for (const k of ['maxLoss', 'dll', 'target', 'minDays', 'split', 'cycle', 'stop']) assert.equal(odd[k], null, k + ' is null on the basic row');
    assert.equal(odd.avail, 0, 'nothing available to pay'); assert.equal(odd.ready, false);
    assert.equal(odd.user, u.id); assert.equal(odd.email, `qa-sz-${tag}@example.test`); assert.equal(Number(odd.size), 30000); assert.equal(odd.phase, 'active'); assert.equal(odd.kind, 'evaluation');
    assert.equal(odd.bal, 30000); assert.equal(odd.start, 30000); assert.equal(odd.floor, 27000); assert.ok(odd.planName, 'a plan name');
    assert.ok(logs.some((l) => l.includes(ids[1]) && /size 30000/.test(l)), 'one log line names the account and its size');
    await admin._acctRows(cat, rows); assert.equal(logs.filter((l) => l.includes(ids[1])).length, 1, 'not logged again within the hour');
  } finally {
    console.error = err;
    await db.q('DELETE FROM accounts WHERE id = ANY($1::text[])', [ids]); await db.q('DELETE FROM users WHERE id=$1', [u.id]); await db.end().catch(() => {});
  }
});
