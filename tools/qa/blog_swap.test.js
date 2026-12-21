#!/usr/bin/env node
// The one-time blog swap at the perps conversion (server/blog.js swapToPerps / maybeSwap).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/blog_swap.test.js
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. Without one the test skips.
// It runs the real swap on that database, then puts every blog post's status, dates and updated_by and the kv row back as they were.
// Audit rows it writes stay (action blog.publish / blog.unpublish, meta.swap = 'perps').
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { console.error('blog_swap.test: set DATABASE_URL to a local fs or fs_<lane> database. Skipping.'); process.exit(0); }

const fs = require('fs');
const db = require('../../server/db');
const B = require('../../server/blog');

const eraSlugs = (era) => B.mdFiles(B.SEED_DIR).map((f) => { try { const x = B.fromFile(fs.readFileSync(f, 'utf8')); return x.era === era ? B.slugify(x.slug && String(x.slug).trim() ? x.slug : x.title) : null; } catch (e) { return null; } }).filter(Boolean);
const OLD = eraSlugs('futures'); const NEU = eraSlugs('perps');
const statusOf = async () => Object.fromEntries((await db.all('SELECT slug, status FROM blog_posts WHERE slug = ANY($1)', [OLD.concat(NEU)])).map((r) => [r.slug, r.status]));
const kvRow = () => db.one("SELECT v, updated_at FROM kv WHERE k='blog.swap.perps'");

let saved; let kvSaved; let started;
test.before(async () => {
  started = (await db.one('SELECT now() t')).t;
  saved = await db.all('SELECT id, status, body, published_at, updated_at, updated_by FROM blog_posts');
  kvSaved = await db.one("SELECT v FROM kv WHERE k='blog.swap.perps'");
  // start from the pre-swap state: futures published, perps drafts, no kv record
  await db.q("UPDATE blog_posts SET status='published', published_at=COALESCE(published_at, now()) WHERE slug = ANY($1)", [OLD]);
  await db.q("UPDATE blog_posts SET status='draft' WHERE slug = ANY($1)", [NEU]);
  await db.q("DELETE FROM kv WHERE k='blog.swap.perps'");
});
test.after(async () => {
  for (const r of saved) await db.q('UPDATE blog_posts SET status=$2, body=$3, published_at=$4, updated_at=$5, updated_by=$6 WHERE id=$1', [r.id, r.status, r.body, r.published_at, r.updated_at, r.updated_by]);
  await db.q("DELETE FROM kv WHERE k='blog.swap.perps'");
  if (kvSaved) await db.q("INSERT INTO kv(k,v) VALUES('blog.swap.perps',$1)", [JSON.stringify(kvSaved.v)]);
  await db.end();
});

test('the seed has both eras and the lane database has their rows', async () => {
  assert.ok(OLD.length >= 1 && NEU.length >= 1, 'futures and perps seed articles');
  const s = await statusOf();
  for (const x of NEU) assert.equal(s[x], 'draft', `${x} starts as a draft`);
  assert.ok(OLD.some((x) => s[x] === 'published'), 'some futures post starts published');
});

test('dry run reports and changes nothing', async () => {
  const before = await statusOf();
  const r = await B.swapToPerps('manual', true);
  assert.deepEqual(r.failed, []); assert.deepEqual(r.publish.sort(), NEU.slice().sort());
  assert.deepEqual(await statusOf(), before); assert.equal(await kvRow(), null);
});

test('a perps draft that cannot be published: nothing changes, no kv row, maybeSwap retries later', async () => {
  const before = await statusOf();
  const victim = await db.one('SELECT id, body FROM blog_posts WHERE slug=$1', [NEU[0]]);
  await db.q('UPDATE blog_posts SET body=$2 WHERE id=$1', [victim.id, victim.body + '\n\n[CONFIRM: test note]']);
  process.env.BLOG_SWAP_PERPS = '1';
  try {
    const r = await B.maybeSwap();
    assert.equal(r.failed.length, 1); assert.match(r.failed[0], new RegExp(NEU[0])); assert.deepEqual(r.publish, []); assert.deepEqual(r.unpublish, []);
    assert.deepEqual(await statusOf(), before, 'no post changed');
    assert.equal(await kvRow(), null, 'kv not written, so the next boot tries again');
  } finally { delete process.env.BLOG_SWAP_PERPS; await db.q('UPDATE blog_posts SET body=$2 WHERE id=$1', [victim.id, victim.body]); }
});

test('maybeSwap does nothing without BLOG_SWAP_PERPS=1', async () => {
  delete process.env.BLOG_SWAP_PERPS;
  assert.equal(await B.maybeSwap(), null); assert.equal(await kvRow(), null);
});

test('boot swap (two at once): perps published, futures drafted, system actor, kv written once', async () => {
  process.env.BLOG_SWAP_PERPS = '1';
  let a; let b;
  try { [a, b] = await Promise.all([B.swapToPerps('boot'), B.swapToPerps('boot')]); } finally { delete process.env.BLOG_SWAP_PERPS; }
  const did = [a, b].filter((x) => !x.already); const skipped = [a, b].filter((x) => x.already);
  assert.equal(did.length, 1, 'exactly one run did the swap'); assert.equal(skipped.length, 1, 'the other saw it done');
  assert.deepEqual(did[0].failed, []);
  const s = await statusOf();
  for (const x of NEU) assert.equal(s[x], 'published', `${x} published`);
  for (const x of OLD) if (x in s) assert.equal(s[x], 'draft', `${x} drafted`);
  const rows = await db.all('SELECT slug, updated_by, published_at FROM blog_posts WHERE slug = ANY($1)', [NEU]);
  for (const r of rows) { assert.equal(r.updated_by, null); assert.ok(r.published_at, `${r.slug} has a publish date`); }
  const kv = await kvRow(); assert.ok(kv); assert.equal(kv.v.by, 'boot'); assert.equal(kv.v.actor, null);
  assert.deepEqual(kv.v.published.slice().sort(), NEU.slice().sort());
  const au = await db.all("SELECT action, actor_id, meta FROM audit WHERE action IN ('blog.publish','blog.unpublish') AND meta->>'swap'='perps' AND created_at >= $1", [started]);
  assert.equal(au.filter((x) => x.action === 'blog.publish').length, NEU.length);
  assert.ok(au.every((x) => x.actor_id === null && x.meta.by === 'boot'));
  // the public list shows the perps posts only
  const pub = (await db.all("SELECT slug FROM blog_posts WHERE status='published'")).map((r) => r.slug);
  for (const x of NEU) assert.ok(pub.includes(x)); for (const x of OLD) assert.ok(!pub.includes(x));
});

test('rerun is a no-op: same statuses, kv row not rewritten', async () => {
  const before = await statusOf(); const kv1 = await kvRow();
  process.env.BLOG_SWAP_PERPS = '1';
  try { assert.equal(await B.maybeSwap(), null, 'boot sees the kv row and skips'); } finally { delete process.env.BLOG_SWAP_PERPS; }
  const r = await B.swapToPerps('manual');
  assert.equal(r.already, true); assert.deepEqual(r.publish, []); assert.deepEqual(r.unpublish, []);
  assert.deepEqual(await statusOf(), before);
  const kv2 = await kvRow(); assert.equal(kv2.updated_at.getTime(), kv1.updated_at.getTime()); assert.deepEqual(kv2.v, kv1.v);
});
