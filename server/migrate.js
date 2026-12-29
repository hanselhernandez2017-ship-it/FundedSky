const fs = require('fs'); const path = require('path');
const db = require('./db');
const { DEFAULT_CATALOG } = require('./catalog');
async function migrate() {
  await db.q(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  await db.q(fs.readFileSync(path.join(__dirname, 'mk_schema.sql'), 'utf8')); // Marketing board tables (additive, idempotent)
  await db.q(fs.readFileSync(path.join(__dirname, 'wa_schema.sql'), 'utf8')); // Web analytics tables (additive, idempotent)
  await tradeSchema(); // SkyX: simulated perps (additive, idempotent)
  await pteSchema();
  await copySchema(); // SkyX copy trading: copy groups, members, the fan-out's outbox and results (server/trade/copy.sql)
  await qtyNumeric();
  const c = await db.one('SELECT id FROM catalog WHERE id=1');
  if (!c) await db.q('INSERT INTO catalog(id,data) VALUES(1,$1)', [DEFAULT_CATALOG]);
  const seed = require('./seed');
  await seed.run();
  await require('./mig_e').run(); // stored copy that still has old wording (Nov 27 decisions: test card label, news casing, refund days, paired approval switches)
  // Tickets saved without a first message (possible before the ticket and message were saved together) get a placeholder
  { const n = await require('./support').fixEmptyTickets(); if (n) console.log(`Support: added a placeholder message to ${n} ticket${n === 1 ? '' : 's'} that had none`); }
  // The email suppression list moves from the kv list store.emails.supp to the email_suppressions table (one row per address, no cap),
  // and the Sumsub events already seen (kv hooks.seen.sumsub) to webhook_events. Each kv row is removed once moved, in the same
  // transaction, so this runs again only if an older server wrote the kv row back during a deploy (then it moves what it added).
  await db.tx(async (t) => {
    const s = await t.one("SELECT v FROM kv WHERE k='store.emails.supp' FOR UPDATE");
    if (s) { let n = 0; let skipped = 0; for (const x of Array.isArray(s.v) ? s.v : []) { const a = String((x && x.a) || '').trim(); if (!/^[^\s@]+@[^\s@]+$/.test(a) || a.length > 320) { skipped++; continue; }
        // a date that cannot be read becomes now (never a failed boot)
        let at = null; try { if (x.at) { const d = new Date(x.at); if (!isNaN(d.getTime())) at = d.toISOString(); } } catch (e) { at = null; }
        const r = await t.one("INSERT INTO email_suppressions(email,kind,why,src,d,created_at) VALUES($1,$2,$3,'kv',$4,COALESCE($5::timestamptz, now())) ON CONFLICT ((lower(email))) DO NOTHING RETURNING id", [a, String(x.k || 'Bounced').slice(0, 30), String(x.why || '').slice(0, 300), x.d ? String(x.d).slice(0, 30) : null, at]); if (r) n++; }
      await t.q("DELETE FROM kv WHERE k='store.emails.supp'"); if (n) console.log(`Emails: moved ${n} suppressed address${n === 1 ? '' : 'es'} to email_suppressions`); if (skipped) console.log(`Emails: skipped ${skipped} suppression entr${skipped === 1 ? 'y' : 'ies'} that had no valid address`); }
    const h = await t.one("SELECT v FROM kv WHERE k='hooks.seen.sumsub' FOR UPDATE");
    if (h) { for (const dg of Array.isArray(h.v) ? h.v : []) if (/^[a-f0-9]{16,64}$/.test(String(dg))) await t.q("INSERT INTO webhook_events(provider,event_id,done) VALUES('sumsub',$1,true) ON CONFLICT (provider, event_id) DO NOTHING", ['body:' + dg]);
      await t.q("DELETE FROM kv WHERE k='hooks.seen.sumsub'"); }
  });
  // One-time: every plan counts toward free packs at checkout (Instant was left out at first)
  if (!(await db.one("SELECT 1 FROM kv WHERE k='mig.packs.instant'"))) {
    await db.q("UPDATE kv SET v = jsonb_set(v, '{ladder,plans,instant}', 'true'::jsonb, true) WHERE k='packs.config' AND v ? 'ladder'");
    await db.q("INSERT INTO kv(k,v) VALUES('mig.packs.instant','true'::jsonb) ON CONFLICT (k) DO NOTHING");
  }
  // One-time: free-account card names read "Free $25K Essential" (was "Free 25K Essential"), in the settings and in what traders hold
  await require('./packs').migrateDollarNames();
  // One-time: order names read size, plan, then what was bought ("$25K Essential · Reset"), on orders saved before too
  await require('./trader').migrateOrderNames();
  // Lesson text for the built-in courses, for sites that saved their own copy of the lessons before it existed
  await require('./content').migrateLessons();
  // One-time: remember which courses each trader was already paid for, so the 100 credits can never be paid twice.
  // Paid before = finished every lesson of the course as it is now, or has a "Finished <course>" row in the credits history.
  if (!(await db.one("SELECT 1 FROM kv WHERE k='mig.courses.paid'"))) {
    const C = await require('./content').all(); const seen = new Map();
    [...(C.courses || []), ...require('./content').seed.courses].forEach((c) => { if (c && c.id && !seen.has(c.id + '|' + c.n)) seen.set(c.id + '|' + c.n, c); });
    for (const c of seen.values()) {
      await db.q(`UPDATE users u SET settings = jsonb_set(COALESCE(u.settings,'{}'::jsonb), '{coursesPaid}', COALESCE(u.settings->'coursesPaid','{}'::jsonb) || jsonb_build_object($1::text, true))
        WHERE ($2::int > 0 AND (u.settings->'courses'->>$1) ~ '^[0-9]+$' AND (u.settings->'courses'->>$1)::int >= $2::int) OR EXISTS (SELECT 1 FROM points_log p WHERE p.user_id=u.id AND p.delta > 0 AND p.label = $3)`, [c.id, parseInt(c.l, 10) || 0, 'Finished ' + c.n]);
    }
    await db.q("INSERT INTO kv(k,v) VALUES('mig.courses.paid','true'::jsonb) ON CONFLICT (k) DO NOTHING");
  }
  // One-time: help articles that quoted old numbers (Instant split 80/90, reset 55%, evaluation-only limits, news rule for everyone).
  // A stored copy is replaced only where it still has the old built-in text, so anything staff rewrote is left alone.
  if (!(await db.one("SELECT 1 FROM kv WHERE k='mig.articles.rules2'"))) {
    const row = await db.one("SELECT v FROM kv WHERE k='content.articles'"); const NEW = require('./content-seed.json').articles;
    const OLD = {"How the Max Drawdown Works": "Every account has a max loss floor. On evaluations it trails your highest end-of-day balance by the max loss for your size ($1,000 on 25K, $2,000 on 50K, $3,000 on 100K, $4,500 on 150K). It only moves at the end of the trading day, never down. On funded accounts it stops $100 above your starting balance. If your balance touches the floor at any time, the account is breached.", "The Daily Loss Limit": "If you lose more than your daily loss limit in one trading day ($500 on 25K, $1,000 on 50K, $2,000 on 100K, $3,000 on 150K), trading pauses until the next session opens at 6:00 PM ET. The account is not closed. The trading day runs from 6:00 PM to 5:00 PM ET.", "Trading Around High-Impact News": "You cannot open new orders from 2 minutes before to 2 minutes after a high-impact event on the news calendar. Positions you already hold can stay open. The calendar is on the Resources page.", "How and When You Get Paid": "Funded accounts can request a payout after 5 winning days of $100 or more in the cycle, with at least $250 available. You keep 90% (Instant: 80% for the first 3 payouts, then 90%). Each payout has a cap by size, and there is a lifetime cap per account. Requests are reviewed in 1 to 2 business days, then sent by Rise or USDC.", "Resets: What Happens to Your Account": "A reset puts your evaluation back to its starting balance with the same rules. Your trading days, best day and history start over. A reset costs 55% of the plan price. If you bought the Free Reset add-on, your first reset is free."};
    if (row && Array.isArray(row.v)) { const list = row.v.map((a) => { const n = Array.isArray(a) && OLD[a[1]] === a[2] && NEW.find((x) => x[1] === a[1]); return n ? [a[0], a[1], n[2]].concat(a.slice(3)) : a; });
      const add = NEW.find((x) => x[1] === 'Scalping, Holding Positions and Inactivity'); if (add && !list.some((a) => Array.isArray(a) && a[1] === add[1])) { const at = list.reduce((m, a, i) => (Array.isArray(a) && a[0] === 'Rules' ? i : m), -1); list.splice(at + 1, 0, add); }
      await db.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='content.articles'", [JSON.stringify(list)]); }
    // The same for the built-in lesson texts that said Instant starts at a lower split, or that the news rule applies to every account
    const lrow = await db.one("SELECT v FROM kv WHERE k='content.lessons'"); const SL = require('./content-seed.json').lessons; const sha = (x) => require('crypto').createHash('sha1').update(String(x)).digest('hex');
    const OLDL = {'c3.1': '8fde05fe217862b3ecbf86f553c8c9f529d6cfe6', 'c5.2': 'a823f655d3184284df792d250ebe43854709fb31', 'c6.0': 'ef68fd30f06abd9361e255d021099747a5f3d205', 'c6.1': 'bde5aa0f67bdfdc2119d9578735b41573bd006f9', 'c6.2': '3b8866a7942ec2504194f07ac7d1f7f9cdae9f51'}; // sha1 of each old built-in text, by course and lesson number
    if (lrow && lrow.v && typeof lrow.v === 'object') { let n = 0; for (const [k, h] of Object.entries(OLDL)) { const [c, i] = k.split('.'); const cur = (lrow.v[c] || [])[+i]; const nw = (SL[c] || [])[+i]; if (cur && nw && typeof cur === 'object' && sha(cur.x) === h) { cur.x = nw.x; n++; } }
      if (n) await db.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='content.lessons'", [JSON.stringify(lrow.v)]); }
    await db.q("INSERT INTO kv(k,v) VALUES('mig.articles.rules2','true'::jsonb) ON CONFLICT (k) DO NOTHING");
  }
  // One-time: certificate IDs became unique. Revoked certificates and view counts move from the old short numbers to the new IDs
  // (an old number shared by two certificates keeps both revoked, as it did before).
  if (!(await db.one("SELECT 1 FROM kv WHERE k='mig.certs.ids'"))) {
    const tr = require('./trader'); const map = {}; const put = (seed) => { (map[tr.certIdOld(seed)] = map[tr.certIdOld(seed)] || []).push(tr.certId(seed)); };
    (await db.all("SELECT code FROM payouts WHERE status='paid'")).forEach((p) => put('o' + p.code));
    (await db.all('SELECT id, kind, funded_at, passed_at FROM accounts WHERE funded_at IS NOT NULL OR passed_at IS NOT NULL')).forEach((a) => { if (a.kind === 'funded' && a.funded_at) put('f' + a.id); if (a.passed_at) put('p' + a.id); });
    const rev = ((await db.one("SELECT v FROM kv WHERE k='store.rewards.revoked'")) || {}).v;
    if (Array.isArray(rev) && rev.length) await db.q("UPDATE kv SET v=$1 WHERE k='store.rewards.revoked'", [JSON.stringify([...new Set(rev.flatMap((x) => map[x] || [x]))])]);
    const views = ((await db.one("SELECT v FROM kv WHERE k='certviews'")) || {}).v;
    if (views && typeof views === 'object') { const nv = {}; Object.entries(views).forEach(([k, n]) => { const to = map[k] && map[k].length === 1 ? map[k][0] : k; nv[to] = (nv[to] || 0) + Number(n || 0); }); await db.q("UPDATE kv SET v=$1 WHERE k='certviews'", [JSON.stringify(nv)]); }
    await db.q("INSERT INTO kv(k,v) VALUES('mig.certs.ids','true'::jsonb) ON CONFLICT (k) DO NOTHING");
  }
  // The blog's first articles (server/blog-seed), once, on a database whose blog has never had a post (server/blog.js seed).
  // A problem with them is logged and the app starts anyway; the blog is just empty until it is fixed.
  await require('./blog').seed().catch((e) => console.error('Blog seed skipped:', e.message));
  // Seed files added later go in once each as drafts (never published), and a deleted one never comes back (blog.js seedDrafts)
  await require('./blog').seedDrafts().catch((e) => console.error('Blog seed drafts skipped:', e.message));
  // One-time: the payouts article's 25K winning-day minimum, $150 to $100 (blog.js fixWinDay25k; kv mig.blog.winday25k)
  await require('./blog').fixWinDay25k().catch((e) => console.error('Blog 25K fix skipped:', e.message));
}
// Paper Trading Engine columns and tables (server/pte/schema.sql: additive, idempotent, its own transaction). Its first run alters
// trade_accounts, trade_fills and accounts under lock_timeout 5 s; a busy table (the old instance writing during a deploy) gives up
// with 55P03 instead of queueing writes, and is tried again PTE_SCHEMA.tries times. Still busy: the boot fails (engine.js reads
// trade_accounts.engine, so serving without it is not safe) and Railway keeps the old instance. Once applied it takes no table locks.
const PTE_SCHEMA = { tries: 3, gapMs: 2000 };
// server/trade/schema.sql the same way: its trade_orders columns (trailing stops, take profit levels) are added under lock_timeout 5 s the
// first time; a busy table (55P03) is tried again, then the boot fails and Railway keeps the old instance. Once applied it takes no lock there.
async function tradeSchema() {
  const sql = fs.readFileSync(path.join(__dirname, 'trade', 'schema.sql'), 'utf8');
  for (let i = 1; ; i++) {
    try { await db.q(sql); return; } catch (e) {
      if (!e || e.code !== '55P03' || i >= PTE_SCHEMA.tries) throw e;
      console.log(`[migrate] trade schema: trade_orders is busy (no lock in 5 s), try ${i} of ${PTE_SCHEMA.tries}`);
      await new Promise((r) => setTimeout(r, PTE_SCHEMA.gapMs));
    }
  }
}
// server/trade/copy.sql the same way: its first run creates tables with foreign keys to trade_accounts (a SHARE ROW EXCLUSIVE lock on
// it) under lock_timeout 2 s (a deadlock, 40P01, is tried again too); a busy table (55P03) is tried again, then the boot fails and Railway keeps the old instance. Once applied
// it takes no lock (indexes are made only when missing).
async function copySchema() {
  const sql = fs.readFileSync(path.join(__dirname, 'trade', 'copy.sql'), 'utf8');
  for (let i = 1; ; i++) {
    try { await db.q(sql); return; } catch (e) {
      // 55P03: no lock within lock_timeout (2 s); 40P01: a deadlock with the engine's writes (Postgres picked this one): both are tried again
      if (!e || (e.code !== '55P03' && e.code !== '40P01') || i >= PTE_SCHEMA.tries) throw e;
      console.log(`[migrate] copy trading schema: trade_accounts is busy (${e.code === '40P01' ? 'deadlock' : 'no lock in 2 s'}), try ${i} of ${PTE_SCHEMA.tries}`);
      await new Promise((r) => setTimeout(r, PTE_SCHEMA.gapMs));
    }
  }
}
async function pteSchema() {
  const sql = fs.readFileSync(path.join(__dirname, 'pte', 'schema.sql'), 'utf8');
  for (let i = 1; ; i++) {
    try { await db.q(sql); return; } catch (e) {
      if (!e || e.code !== '55P03' || i >= PTE_SCHEMA.tries) throw e;
      console.log(`[migrate] PTE schema: a table is busy (no lock in 5 s), try ${i} of ${PTE_SCHEMA.tries}`);
      await new Promise((r) => setTimeout(r, PTE_SCHEMA.gapMs));
    }
  }
}
// One-time (per table, while it lasts): qty INTEGER -> NUMERIC on trades, trades_reset and trades_void for fractional perps sizes.
// A type change rewrites the table under an ACCESS EXCLUSIVE lock, so it is not in schema.sql (one transaction with everything else):
// each table is its own transaction with SET LOCAL lock_timeout, so a busy table (the old instance still writing during a deploy)
// makes this give up after QTY.lockMs instead of queueing every query behind it. Tried QTY.tries times at boot; a table still busy is
// skipped with a log line and tried again in the background every QTY.retryMs until it is done (only the futures sim writes trades;
// perps fills are in trade_fills, so nothing waits on it). It checks the column type first, so it never repeats once done.
const QTY = { tables: ['trades', 'trades_reset', 'trades_void'], lockMs: 5000, tries: 3, gapMs: 1000, retryMs: 60000, timer: null };
async function qtyNumeric(opt) {
  const o = Object.assign({ background: true }, opt || {}); const left = [];
  for (const t of QTY.tables) {
    let done = false;
    for (let i = 1; i <= QTY.tries && !done; i++) {
      try {
        done = await db.tx(async (c) => {
          const col = await c.one("SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'qty'", [t]);
          if (!col || !['integer', 'bigint', 'smallint'].includes(col.data_type)) return true;
          await c.q(`SET LOCAL lock_timeout = '${QTY.lockMs}ms'`);
          await c.q(`ALTER TABLE ${t} ALTER COLUMN qty TYPE NUMERIC`);
          console.log(`[migrate] ${t}.qty changed from ${col.data_type} to NUMERIC`);
          return true;
        });
      } catch (e) {
        if (e && e.code !== '55P03') { console.error(`[migrate] ${t}.qty to NUMERIC failed: ${e.message}`); break; }
        console.log(`[migrate] ${t}.qty to NUMERIC: table busy (no lock in ${QTY.lockMs} ms), try ${i} of ${QTY.tries}`);
        if (i < QTY.tries) await new Promise((r) => setTimeout(r, QTY.gapMs));
      }
    }
    if (!done) left.push(t);
  }
  if (left.length && o.background && !QTY.timer) {
    console.log(`[migrate] qty to NUMERIC skipped for ${left.join(', ')}; trying again every ${QTY.retryMs / 1000} s in the background`);
    const again = () => { QTY.timer = null; qtyNumeric().then((rest) => { if (!rest.length) console.log('[migrate] qty to NUMERIC done for every table'); }).catch((e) => console.error('[migrate] qty to NUMERIC retry:', e && e.message)); };
    QTY.timer = setTimeout(again, QTY.retryMs); if (QTY.timer.unref) QTY.timer.unref();
  }
  return left;
}
// Stops the background retry (shutdown)
function stopQty() { if (QTY.timer) clearTimeout(QTY.timer); QTY.timer = null; }
// Audit log indexes, for the profile log (target), "what did this person do" (actor_id) and the newest-first feeds (created_at).
// Built CONCURRENTLY so a deploy never blocks audit writes (every sign-in and action writes one) while it builds. That cannot
// run inside schema.sql: it is sent as one multi-statement query, which Postgres runs as a single transaction, and
// CONCURRENTLY refuses to run in one. So each is its own statement here. A concurrent build that was interrupted (a restart
// mid-build) leaves an INVALID index that IF NOT EXISTS would skip forever, so an invalid one is dropped and built again.
// A failure is logged and never stops the server starting; the next start tries again. It runs after the server is listening
// (index.js), not inside migrate(): a concurrent build waits for older open transactions (the old instance during a deploy),
// and holding start-up for it could run past Railway's health check.
const AUDIT_IDX = [['audit_target_id', '(target, id DESC)'], ['audit_actor_id', '(actor_id, id DESC)'], ['audit_created', '(created_at DESC)'],
  // the daily retention (privacy.js) finds entries that still hold an address or device without reading the whole log
  ['audit_ipdev', "(created_at) WHERE meta ? 'ip' OR meta ? 'device'"]];
async function auditIndexes() {
  for (const [name, cols] of AUDIT_IDX) {
    try {
      const bad = await db.one('SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname=$1 AND NOT i.indisvalid', [name]);
      if (bad) await db.q(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
      await db.q(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON audit ${cols}`);
    } catch (e) { console.error('audit index', name, e.message); }
  }
}
module.exports = { migrate, auditIndexes, qtyNumeric, stopQty, QTY, pteSchema, copySchema, PTE_SCHEMA };
if (require.main === module) db.job(() => migrate()).then(() => { console.log('migrated'); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });
