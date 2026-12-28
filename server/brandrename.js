// One-time rename of the trading platform in text already saved in the database (owner, Dec 28 2026: "FundedSky Trade" is now
// FundedSky X). The code's defaults carry the new name; this covers what a database copied from them earlier: blog posts, Back
// Office content and email wording (kv), saved replies, search-page tags, ticket topics and one stored close reason. Only the
// name is replaced, so staff edits are otherwise kept. Legal documents, sent emails, notifications, audit rows, ticket messages
// and the stored platform key (accounts.platform, order lines, catalog) are not touched. Runs once: the claim (kv
// migr.brandfsx.v1) is written in the same transaction, and the audit row lists everything changed.
const db = require('./db');

const KEY = 'migr.brandfsx.v1';
const OLD = 'FundedSky Trade';
const NEW = 'FundedSky X';
// kv rows that hold wording people read
const KV = "(k LIKE 'content.%' OR k IN ('store.support.macros','store.emails.tpl','store.emails.state','store.emails.rules','store.emails.brand','seo.pages'))";
const BLOG = ['title', 'summary', 'body', 'seo_title', 'seo_description'];
// the old name as a name: never part of a longer word ("FundedSky Trader")
const RE = /FundedSky Trade(?![A-Za-z])/g;
const renamed = (v) => String(v).replace(RE, NEW);

async function run() {
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [KEY]); if (!claim) return null;
    const rep = { settings: [], posts: [], tickets: 0, accounts: 0 };
    for (const r of await c.all(`SELECT k, v::text t FROM kv WHERE ${KV} AND v::text LIKE '%' || $1 || '%' FOR UPDATE`, [OLD])) {
      const next = renamed(r.t); if (next === r.t) continue;
      await c.q('UPDATE kv SET v=$2::jsonb, updated_at=now() WHERE k=$1', [r.k, next]); rep.settings.push(r.k);
    }
    for (const p of await c.all('SELECT id, slug, title, summary, body, seo_title, seo_description FROM blog_posts FOR UPDATE')) {
      const set = BLOG.filter((f) => p[f] != null && renamed(p[f]) !== String(p[f]));
      if (!set.length) continue;
      await c.q('UPDATE blog_posts SET ' + set.map((f, i) => f + '=$' + (i + 2)).join(', ') + ' WHERE id=$1', [p.id].concat(set.map((f) => renamed(p[f])))); rep.posts.push(p.slug);
    }
    rep.tickets = (await c.all('UPDATE tickets SET category=$2 WHERE category=$1 RETURNING id', [OLD, NEW])).length;
    rep.accounts = (await c.all('UPDATE accounts SET breach_reason=$2 WHERE breach_reason=$1 RETURNING id', ['Moved to ' + OLD, 'Moved to ' + NEW])).length;
    const result = rep.settings.length || rep.posts.length || rep.tickets || rep.accounts ? 'changed' : 'nothing to change';
    if (result === 'changed') await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['content.brandrename', 'content', JSON.stringify(Object.assign({ migration: KEY, why: 'Owner decision Dec 28 2026: the trading platform is FundedSky X.' }, rep))]);
    await c.q("UPDATE kv SET v = v || $2::jsonb, updated_at=now() WHERE k=$1", [KEY, JSON.stringify({ state: 'done', result, report: rep })]);
    return Object.assign({ result }, rep);
  });
  if (res && res.result === 'changed') { try { require('./content').reset(); } catch (e) { /* the content cache expires within 20 seconds */ } }
  return res;
}

module.exports = { run, renamed, KEY };
