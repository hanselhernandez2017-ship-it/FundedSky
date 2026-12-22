#!/usr/bin/env node
// The one-time copy audit update of saved help articles and blog posts (server/contentaudit.js).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/copy_audit.test.js
//
// The database must be local (localhost, named fs or fs_<lane>). Without one the test skips. Posts, articles and kv rows are put back.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
if (!OK || process.env.NODE_ENV === 'production') { console.error('copy_audit.test: set DATABASE_URL to a local fs or fs_<lane> database. Skipping.'); process.exit(0); }

const fs = require('fs');
const path = require('path');
const db = require('../../server/db');
const B = require('../../server/blog');
const CA = require('../../server/contentaudit');
const OLD = require('../../server/contentaudit-old.json');
const SEED = require('../../server/content-seed.json');

const KEYS = [CA.KEY, CA.BLOG_KEY, CA.FUT_KEY, 'content.articles', 'blog.swap.perps'];
const file = (s) => B.fromFile(fs.readFileSync(path.join(B.SEED_DIR, s + '.md'), 'utf8'));
let posts; let kv;
test.before(async () => {
  posts = await db.all('SELECT id, slug, title, summary, body, status, updated_at, updated_by FROM blog_posts WHERE slug = ANY($1)', [OLD.down.concat(OLD.up, B.eraSlugs('futures'))]);
  kv = await db.all('SELECT k, v FROM kv WHERE k = ANY($1)', [KEYS]);
});
test.after(async () => {
  for (const r of posts) await db.q('UPDATE blog_posts SET title=$2, summary=$3, body=$4, status=$5, updated_at=$6, updated_by=$7 WHERE id=$1', [r.id, r.title, r.summary, r.body, r.status, r.updated_at, r.updated_by]);
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
  for (const r of kv) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
  await db.end();
});

test('help articles: untouched ones get the new text, edited ones are kept, runs once', async () => {
  const changed = OLD.articles.filter((o) => !SEED.articles.some((n) => JSON.stringify(n) === JSON.stringify(o)));
  assert.ok(changed.length >= 2, 'the audit changed some articles');
  const edited = [changed[1][0], changed[1][1], changed[1][2] + ' Staff note.'];
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [[CA.KEY, 'content.articles']]);
  await db.q("INSERT INTO kv(k,v) VALUES('content.articles',$1)", [JSON.stringify([changed[0], edited])]);
  const r = await CA.articles();
  assert.deepEqual(r.replaced, [changed[0][1]]); assert.deepEqual(r.kept, [edited[1]]);
  const v = (await db.one("SELECT v FROM kv WHERE k='content.articles'")).v;
  assert.deepEqual(v[0], SEED.articles.find((a) => a[1] === changed[0][1])); assert.deepEqual(v[1], edited);
  assert.equal(await CA.articles(), null);
});

test('blog: runs without the swap, drafts untouched futures posts, keeps edited ones (their takedown is futuresDown)', async () => {
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [[CA.BLOG_KEY, 'blog.swap.perps']]);
  const have = posts.map((p) => p.slug); const [down, mine] = OLD.down.filter((s) => have.includes(s));
  assert.ok(down && mine, 'the lane database has the posts');
  // the stored text as it was seeded before the audit: the current file (only the front matter changed for these posts)
  for (const s of [down, mine]) { const f = file(s); await db.q("UPDATE blog_posts SET title=$2, summary=$3, body=$4, status='published', updated_by=NULL WHERE slug=$1", [s, f.title, f.summary, f.body.trim()]); }
  await db.q('UPDATE blog_posts SET body=body || $2 WHERE slug=$1', [mine, '\n\nStaff note.']);
  // no blog.swap.perps row: it no longer waits for the swap
  const r = await CA.blog();
  assert.ok(r.unpublished.includes(down)); assert.ok(r.kept.includes(mine));
  assert.equal((await db.one('SELECT status FROM blog_posts WHERE slug=$1', [down])).status, 'draft');
  assert.equal((await db.one('SELECT status FROM blog_posts WHERE slug=$1', [mine])).status, 'published');
  assert.equal(await CA.blog(), null);
});

test('futuresDown: with or without the swap, no futures-era post stays published, edited ones included (text kept); once', async () => {
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [[CA.FUT_KEY, 'blog.swap.perps']]);
  const fut = B.eraSlugs('futures'); const have = posts.filter((p) => fut.includes(p.slug)).map((p) => p.slug);
  assert.ok(have.length >= 2, 'the lane database has futures posts');
  await db.q("UPDATE blog_posts SET status='published' WHERE slug = ANY($1)", [have]);
  // a staff edit (updated_by set): still taken down, listed as edited
  await db.q("UPDATE blog_posts SET body=body || $2, updated_by=(SELECT id FROM users WHERE role<>'trader' ORDER BY id LIMIT 1) WHERE slug=$1", [have[0], '\n\nStaff note.']);
  const before = (await db.one('SELECT body FROM blog_posts WHERE slug=$1', [have[0]])).body;
  const r = await CA.futuresDown();
  assert.deepEqual(r.unpublished.slice().sort(), have.slice().sort()); assert.ok(r.edited.includes(have[0]));
  const left = await db.all("SELECT slug FROM blog_posts WHERE slug = ANY($1) AND status='published'", [fut]); assert.deepEqual(left, []);
  assert.equal((await db.one('SELECT body FROM blog_posts WHERE slug=$1', [have[0]])).body, before, 'the text is kept');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='blog.futuresdown' ORDER BY id DESC LIMIT 1"));
  assert.equal(await CA.futuresDown(), null, 'once');
});
