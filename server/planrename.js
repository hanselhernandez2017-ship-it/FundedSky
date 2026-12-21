// One-time plan rename in saved text (owner, Dec 21 2026): Sprint is now Starter and Wide is Pro (ids sprint, wide never change).
// Texts seeded by earlier one-time migrations or shipped seeds are changed only where they are still the exact old default; anything
// staff edited stays as it is and is listed in the audit row. Claims its kv key in the same transaction as its changes (kv migr.planrename.v1).
const db = require('./db');

const KEY = 'migr.planrename.v1';
const PACK_CARDS = {
  csprint: { name: ['10% Off a Sprint Evaluation', '10% Off a Starter Evaluation'], desc: ['10% off Sprint evaluations in your next order, up to $100.', '10% off Starter evaluations in your next order, up to $100.'] },
  rwide: { name: ['20% Off a Wide Evaluation', '20% Off a Pro Evaluation'], desc: ['20% off Wide evaluations in your next order, up to $200.', '20% off Pro evaluations in your next order, up to $200.'] }
};
// The two blog articles shipped with the old names: exact old text -> new text, per field (a field staff edited keeps its edits)
const BLOG = [["Sprint, Classic or Wide: The FundedSky Perps Rules Explained", "Starter, Classic or Pro: The FundedSky Perps Rules Explained"], ["FundedSky Perps Rules: Sprint, Classic and Wide", "FundedSky Perps Rules: Starter, Classic and Pro"], ["The profit target, daily loss and max loss of the Sprint, Classic and Wide evaluations on FundedSky Trade, plus what is not in the rules.", "The profit target, daily loss and max loss of the Starter, Classic and Pro evaluations on FundedSky Trade, plus what is not in the rules."], ["| Sprint | 9% | 3% | 4% |", "| Starter | 9% | 3% | 4% |"], ["| Wide | 10% | 4% | 8% |", "| Pro | 10% | 4% | 8% |"], ["Example, a 50K account: Sprint targets $4,500 with a $1,500 daily loss and a $2,000 max loss. Classic targets $5,000 with a $1,500 daily loss and a $3,000 max loss. Wide targets $5,000 with a $2,000 daily loss and a $4,000 max loss. These are worked examples from the rules, not results from any trader.", "Example, a 50K account: Starter targets $4,500 with a $1,500 daily loss and a $2,000 max loss. Classic targets $5,000 with a $1,500 daily loss and a $3,000 max loss. Pro targets $5,000 with a $2,000 daily loss and a $4,000 max loss. These are worked examples from the rules, not results from any trader."], ["Sprint has the lowest price and the highest target-to-risk ratio for its size, but the least room: a 4% max loss is tight on a volatile market. Classic is the balanced choice and the one we recommend for most traders. Wide gives you the most room to be wrong before the account closes, at a higher price and with a larger daily loss to manage.", "Starter has the lowest price and the highest target-to-risk ratio for its size, but the least room: a 4% max loss is tight on a volatile market. Classic is the balanced choice and the one we recommend for most traders. Pro gives you the most room to be wrong before the account closes, at a higher price and with a larger daily loss to manage."], ["At 00:00 UTC the account records its **day start equity**: the higher of your balance and your equity at that moment. The daily loss line for that day is the day start equity minus your daily loss limit (a percentage of the starting balance: 3% on Sprint and Classic, 4% on Wide).", "At 00:00 UTC the account records its **day start equity**: the higher of your balance and your equity at that moment. The daily loss line for that day is the day start equity minus your daily loss limit (a percentage of the starting balance: 3% on Starter and Classic, 4% on Pro)."]];
const BLOG_SLUGS = ['perps-rules-sprint-classic-wide-explained', 'daily-loss-limit-day-start-equity-00-00-utc'];

async function run() {
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [KEY]); if (!claim) return null;
    const rep = { cards: [], keptCards: [], posts: [], keptPosts: [] };
    const row = await c.one("SELECT v FROM kv WHERE k='packs.config' FOR UPDATE");
    if (row && row.v && Array.isArray(row.v.cards)) {
      const v = row.v; let changed = false;
      v.cards = v.cards.map((x) => { const d = x && PACK_CARDS[x.id]; if (!d) return x; const o = Object.assign({}, x);
        for (const f of ['name', 'desc']) { if (o[f] === d[f][0]) { o[f] = d[f][1]; changed = true; if (!rep.cards.includes(x.id)) rep.cards.push(x.id); } else if (o[f] !== d[f][1]) rep.keptCards.push(x.id + '.' + f); }
        return o; });
      if (changed) await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='packs.config'", [JSON.stringify(v)]);
    }
    const posts = await c.all('SELECT id, slug, title, summary, body, seo_title, seo_description FROM blog_posts WHERE slug = ANY($1) FOR UPDATE', [BLOG_SLUGS]);
    for (const p of posts) {
      const set = {}; let left = false;
      for (const f of ['title', 'summary', 'body', 'seo_title', 'seo_description']) {
        const cur = String(p[f] == null ? '' : p[f]); let next = cur;
        for (const [a, b] of BLOG) next = next.split(a).join(b);
        if (next !== cur) set[f] = next;
        if (/\b(Sprint|Wide)\b/.test(next)) left = true;
      }
      const ks = Object.keys(set);
      if (ks.length) { await c.q('UPDATE blog_posts SET ' + ks.map((k, i) => k + '=$' + (i + 2)).join(', ') + ' WHERE id=$1', [p.id].concat(ks.map((k) => set[k]))); rep.posts.push(p.slug); }
      if (left) rep.keptPosts.push(p.slug);
    }
    const result = (rep.cards.length || rep.posts.length) ? 'changed' : 'nothing to change';
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['content.planrename', 'content', JSON.stringify(Object.assign({ migration: KEY, why: 'Owner decision Dec 21 2026: plan names are Starter (sprint), Classic, Pro (wide).' }, rep, { result }))]);
    await c.q("UPDATE kv SET v = v || $2::jsonb, updated_at=now() WHERE k=$1", [KEY, JSON.stringify({ state: 'done', result, report: rep })]);
    return Object.assign({ result }, rep);
  });
  if (res) { try { await require('./packs').config(true); } catch (e) { /* the packs cache expires within 5 seconds */ } }
  return res;
}
module.exports = { run, KEY };
