// One-time rename of the trading platform in text already saved in the database (owner, Dec 28 2026: the platform is SkyX,
// replacing both "FundedSky Trade" and the never-deployed "FundedSky X"). The code's defaults carry the new name; this covers what a
// database copied from them earlier: blog posts, Back Office content and email wording (kv), saved replies, Help article stats and
// votes, search-page tags, ticket topics and one stored close reason. Only the name is replaced, so staff edits are otherwise kept.
// Legal text is never rewritten (it changes only with a new version): the built-in documents, staff-published legal pages
// (content.pages entries for legaldocs.DOCS) and the email footer's legal line (store.emails.brand.legal); what still says an old
// name there is listed in the audit row for LEG. Sent emails, notifications, audit rows, ticket messages and the stored platform
// key (accounts.platform, order lines, catalog: 'FundedSky Trade') are not touched. Runs once: the claim (kv migr.brandskyx.v1, a
// new key so databases that ran the earlier FundedSky X rename, migr.brandfsx.v1, run this one too) is written in the same
// transaction, and the audit row lists everything changed.
const db = require('./db');

const KEY = 'migr.brandskyx.v1';
const OLDS = ['FundedSky Trade', 'FundedSky X'];
const NEW = 'SkyX';
// kv rows that hold wording people read
const KV = "((k LIKE 'content.%' AND k <> 'content.pages') OR k IN ('store.support.macros','store.support.articlestats','store.emails.tpl','store.emails.state','store.emails.rules','seo.pages'))";
// rows that hold legal text beside other wording: renamed entry by entry, the legal entries left as they are
const PARTS = [['content.pages', () => require('./legaldocs').DOCS.map((d) => d[0])], ['store.emails.brand', () => ['legal']]];
const BLOG = ['title', 'summary', 'body', 'seo_title', 'seo_description'];
// an old name as a name: never part of a longer word ("FundedSky Trader")
const RE = /FundedSky (?:Trade|X)(?![A-Za-z])/g;
const has = (col) => `(${col} LIKE '%FundedSky Trade%' OR ${col} LIKE '%FundedSky X%')`;
const renamed = (v) => String(v).replace(RE, NEW);

async function run() {
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [KEY]); if (!claim) return null;
    const rep = { settings: [], posts: [], tickets: 0, votes: 0, accounts: 0, skippedLegal: [] };
    for (const r of await c.all(`SELECT k, v::text t FROM kv WHERE ${KV} AND ${has('v::text')} FOR UPDATE`)) {
      const next = renamed(r.t); if (next === r.t) continue;
      await c.q('UPDATE kv SET v=$2::jsonb, updated_at=now() WHERE k=$1', [r.k, next]); rep.settings.push(r.k);
    }
    for (const [k, legal] of PARTS) {
      const r = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [k]);
      if (!r || !r.v || typeof r.v !== 'object' || Array.isArray(r.v)) continue;
      const keep = new Set(legal()); let changed = false; const next = {};
      for (const [name, v] of Object.entries(r.v)) {
        const before = JSON.stringify(v); const after = renamed(before);
        if (after !== before && keep.has(name)) rep.skippedLegal.push(k + '.' + name);
        next[name] = after !== before && !keep.has(name) ? JSON.parse(after) : v;
        if (next[name] !== v) changed = true;
      }
      if (changed) { await c.q('UPDATE kv SET v=$2::jsonb, updated_at=now() WHERE k=$1', [k, JSON.stringify(next)]); rep.settings.push(k); }
    }
    for (const p of await c.all('SELECT id, slug, title, summary, body, seo_title, seo_description FROM blog_posts FOR UPDATE')) {
      const set = BLOG.filter((f) => p[f] != null && renamed(p[f]) !== String(p[f]));
      if (!set.length) continue;
      await c.q('UPDATE blog_posts SET ' + set.map((f, i) => f + '=$' + (i + 2)).join(', ') + ' WHERE id=$1', [p.id].concat(set.map((f) => renamed(p[f])))); rep.posts.push(p.slug);
    }
    rep.tickets = (await c.all('UPDATE tickets SET category=$2 WHERE category = ANY($1) RETURNING id', [OLDS, NEW])).length;
    // Help article votes are keyed by the article's title; a vote already on the new title is kept, else the newest old one moves
    for (const v of await c.all(`SELECT user_id, title FROM article_votes WHERE ${has('title')} ORDER BY user_id, updated_at DESC FOR UPDATE`)) {
      const next = renamed(v.title); if (next === v.title) continue;
      const moved = await c.one('UPDATE article_votes SET title=$3 WHERE user_id=$1 AND title=$2 AND NOT EXISTS (SELECT 1 FROM article_votes n WHERE n.user_id=$1 AND n.title=$3) RETURNING user_id', [v.user_id, v.title, next]);
      if (moved) rep.votes++;
    }
    rep.accounts = (await c.all('UPDATE accounts SET breach_reason=$2 WHERE breach_reason = ANY($1) RETURNING id', [OLDS.map((n) => 'Moved to ' + n), 'Moved to ' + NEW])).length;
    const result = rep.settings.length || rep.posts.length || rep.tickets || rep.votes || rep.accounts ? 'changed' : 'nothing to change';
    if (result === 'changed' || rep.skippedLegal.length) await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['content.brandrename', 'content', JSON.stringify(Object.assign({ migration: KEY, why: 'Owner decision Dec 28 2026: the trading platform is SkyX.' }, rep))]);
    await c.q("UPDATE kv SET v = v || $2::jsonb, updated_at=now() WHERE k=$1", [KEY, JSON.stringify({ state: 'done', result, report: rep })]);
    return Object.assign({ result }, rep);
  });
  if (res && res.result === 'changed') { try { require('./content').reset(); } catch (e) { /* the content cache expires within 20 seconds */ } }
  return res;
}

module.exports = { run, renamed, KEY };
