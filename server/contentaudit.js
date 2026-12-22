// One-time update of saved public copy after the readiness copy audit (Dec 2026). Only text that is still exactly the old built-in
// text changes (server/contentaudit-old.json); anything staff edited is kept and listed.
// articles(): saved help articles (kv content.articles) get the new built-in text from content-seed.json (kv migr.contentaudit.v1).
// blog(): published posts that still carry futures rules go back to draft, and the perps posts with old payout or max loss wording
//   get the new text (kv migr.blogaudit.v1). It no longer waits for the futures to perps swap (kv blog.swap.perps).
// futuresDown(): every published post whose seed is a futures-era article (era: futures) goes back to draft, edited or not (its
//   text stays; staff can publish it again), so no futures post stays public whether or not the swap ran or succeeded
//   (kv migr.blogfutures.v1). Boot order (blog.seed): seed drafts, maybeSwap, blog(), futuresDown().
// Each claim is written in the same transaction as the change, so a failed run is tried again on the next start.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');

const KEY = 'migr.contentaudit.v1';
const BLOG_KEY = 'migr.blogaudit.v1';
const hash = (p) => crypto.createHash('sha1').update(JSON.stringify([p.title, String(p.summary || '').replace(/\s+/g, ' ').trim(), String(p.body || '').trim()])).digest('hex');
const claim = (c, k) => c.one('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k', [k, JSON.stringify({ at: new Date().toISOString() })]);
const record = async (c, k, action, rec) => {
  await c.q('UPDATE kv SET v=$2 WHERE k=$1', [k, JSON.stringify(rec)]);
  await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [action, 'content', JSON.stringify(rec)]);
};

async function articles() {
  const OLD = require('./contentaudit-old.json').articles; const NEW = require('./content-seed.json').articles;
  const got = await db.tx(async (c) => {
    if (!(await claim(c, KEY))) return null;
    const row = await c.one("SELECT v FROM kv WHERE k='content.articles' FOR UPDATE");
    const rec = { at: new Date().toISOString(), replaced: [], kept: [] };
    if (row && Array.isArray(row.v)) {
      const p = require('./contenttrail').plan(row.v, OLD, NEW); Object.assign(rec, p.rep);
      if (p.rep.replaced.length) await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='content.articles'", [JSON.stringify(p.value)]);
    }
    await record(c, KEY, 'content.copyaudit', rec);
    return rec;
  });
  if (got && got.replaced.length) { try { require('./content').reset(); } catch (e) { /* the content cache refreshes on its own */ } }
  return got;
}

async function blog() {
  const B = require('./blog'); const OLD = require('./contentaudit-old.json');
  const file = (slug) => B.fromFile(fs.readFileSync(path.join(B.SEED_DIR, slug + '.md'), 'utf8'));
  const got = await db.tx(async (c) => {
    if (!(await claim(c, BLOG_KEY))) return null;
    const rec = { at: new Date().toISOString(), unpublished: [], updated: [], kept: [] };
    const rows = await c.all('SELECT id, slug, title, summary, body, status, updated_by FROM blog_posts WHERE slug = ANY($1) ORDER BY id FOR UPDATE', [OLD.down.concat(OLD.up)]);
    for (const x of rows) {
      const untouched = hash(x) === OLD.posts[x.slug];
      if (OLD.down.includes(x.slug)) {
        if (x.status !== 'published') continue;
        if (!untouched || x.updated_by != null) { rec.kept.push(x.slug); continue; }
        await c.q("UPDATE blog_posts SET status='draft', updated_at=now() WHERE id=$1", [x.id]); rec.unpublished.push(x.slug);
      } else {
        const n = file(x.slug); if (hash(x) === hash(n)) continue;
        if (!untouched) { rec.kept.push(x.slug); continue; }
        await c.q('UPDATE blog_posts SET summary=$2, body=$3, updated_at=now() WHERE id=$1', [x.id, n.summary, n.body.trim()]); rec.updated.push(x.slug);
      }
    }
    await record(c, BLOG_KEY, 'blog.copyaudit', rec);
    return rec;
  });
  if (got && (got.unpublished.length || got.updated.length)) B.clear();
  return got;
}
const FUT_KEY = 'migr.blogfutures.v1';
async function futuresDown() {
  const B = require('./blog'); const OLD = require('./contentaudit-old.json'); const slugs = [...new Set(B.eraSlugs('futures').concat(OLD.down))];
  const got = await db.tx(async (c) => {
    if (!(await claim(c, FUT_KEY))) return null;
    const rec = { at: new Date().toISOString(), unpublished: [], edited: [] };
    const rows = slugs.length ? await c.all("SELECT id, slug, title, summary, body, updated_by FROM blog_posts WHERE slug = ANY($1) AND status='published' ORDER BY id FOR UPDATE", [slugs]) : [];
    for (const x of rows) {
      await c.q("UPDATE blog_posts SET status='draft', updated_at=now() WHERE id=$1", [x.id]); rec.unpublished.push(x.slug);
      if (x.updated_by != null || (OLD.posts[x.slug] && hash(x) !== OLD.posts[x.slug])) rec.edited.push(x.slug);
    }
    await record(c, FUT_KEY, 'blog.futuresdown', rec);
    return rec;
  });
  if (got && got.unpublished.length) B.clear();
  return got;
}
module.exports = { articles, blog, futuresDown, hash, KEY, BLOG_KEY, FUT_KEY };
