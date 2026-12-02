// Marketing board: person-level tracking, journeys, tracking links and the ledger (docs/plans/marketing-board.md, lane A).
//
// Tracking is consent-only. Nothing about a person is kept unless the browser sends fs_consent=a1 and no Global Privacy Control
// (consentOk). Without it the beacon answers 204 and keeps nothing; the anonymous visits and pageviews counts (index.js) are
// unchanged. A browser that withdraws (fs_consent=a0, or GPC) while it holds fs_vid is forgotten: the cookie is cleared, the
// visitor gets withdrawn_at, its touches are deleted and credits rebuilt (its orders become unattributed).
// Kept per visitor: a random id (fs_vid, HttpOnly, 13 months), first and last seen, device type and country. Per touch: when,
// the channel, campaign names and ids, the ad click id, the landing path (never a query string) and the referring host.
// Never kept here: IP address, user agent, full URLs, KYC data.
// Master switch: settings().tracking (default false). While it is off the beacon keeps nothing and sets no cookie, browsers are
// not linked to traders and mk_send queues and sends nothing. Withdrawal (forget) always works. The ledger, credits and spend
// keep running: they read only our own orders.
//
// One worker (start/stop) holds kv mk.running. Every 60 s: syncLedger -> mk_attr.rebuild (new events only) -> mk_send.enqueue ->
// mk_send.drain. Every 6 h: mk_spend.pull. Daily after 03:00 ET: a full ledger pass, a full mk_attr.rebuild, mk_insights.compute, prune. Modules from other lanes are optional.
const crypto = require('crypto');
const db = require('./db');
const auth = require('./auth');
const hosts = require('./hosts');
const core = require('./core');
const { bad, clean } = require('./util');

const VID_RE = /^[a-f0-9]{32}$/;
const VID_AGE = 395 * 86400; // 13 months, as the privacy policy says
const TZ = 'America/New_York';
const PLATFORMS = ['meta', 'google', 'tiktok', 'x'];
const LINK_PLATFORMS = ['meta', 'google', 'tiktok', 'x', 'other'];

// Tracking-link macros each ad platform fills in at click time (used by buildUrl)
const MACROS = {
  meta: { campaign_id: '{{campaign.id}}', adset_id: '{{adset.id}}', ad_id: '{{ad.id}}' },
  google: { campaign_id: '{campaignid}', adset_id: '{adgroupid}', ad_id: '{creative}' },
  tiktok: { campaign_id: '__CAMPAIGN_ID__', adset_id: '__AID__', ad_id: '__CID__' },
  x: null, // X has no click-time macros: the link carries fixed ids
};

// ---------- settings shared by every marketing module ----------
// tracking: the master switch for person-level tracking (beacon, identity linking, sending to ad platforms). Off until an admin
// turns it on (Marketing › Overview) once the privacy and cookie policy update is approved. Only the boolean true turns it on.
const DEFAULTS = { tracking: false, send: { meta: { purchase: true, signup: true }, google: { purchase: true, signup: true }, tiktok: { purchase: true, signup: true }, x: { purchase: true, signup: true } }, requireTouch: true, windowDays: 28, lookbackDays: 90, halfLifeDays: 7, breakEvenRoas: 1, targetCac: null };
// kv mk.settings over the defaults (send is merged per platform). Always a fresh object.
async function settings() {
  const row = await db.one("SELECT v FROM kv WHERE k='mk.settings'"); const s = (row && row.v && typeof row.v === 'object') ? row.v : {};
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  Object.keys(out).forEach((k) => { if (k !== 'send' && s[k] !== undefined) out[k] = s[k]; });
  if (s.send && typeof s.send === 'object') Object.keys(out.send).forEach((p) => { if (s.send[p] && typeof s.send[p] === 'object') Object.assign(out.send[p], s.send[p]); });
  out.tracking = out.tracking === true;
  return out;
}
// The master switch, read fresh each time (one kv row), so turning it off stops new touches at once
const trackingOn = async () => (await settings()).tracking === true;

// Credits for one trader rebuilt after the current request has been answered, never inside it (a rebuild can take a while
// and holds pool connections). Errors are logged.
const rebuildLater = (userIds) => { const ids = [...new Set([].concat(userIds).filter(Boolean))]; if (!ids.length) return;
  setImmediate(() => { const A = optional('mk_attr'); if (!A || typeof A.rebuild !== 'function') return;
    ids.reduce((p, u) => p.then(() => A.rebuild({ userId: u })), Promise.resolve()).catch((e) => console.error('[mk] rebuild', e && e.message)); }); };
// another lane's module, or null while it is not there
const optional = (name) => { try { require.resolve('./' + name); } catch (e) { return null; } try { return require('./' + name); } catch (e) { console.error('[mk] ' + name + ' failed to load:', e.message); return null; } };

// ---------- consent ----------
const gpcOn = (req) => String((req && req.get ? req.get('sec-gpc') : req && req.headers && req.headers['sec-gpc']) || '').trim() === '1';
// Consent for person-level tracking: analytics accepted (fs_consent=a1) and no Global Privacy Control signal
function consentOk(req) {
  const c = auth.parseCookies((req && req.headers && req.headers.cookie) || '');
  return c.fs_consent === 'a1' && !gpcOn(req);
}
// withdrawn: analytics refused, or GPC (an expired or missing choice is neither: nothing is recorded, nothing is forgotten)
const withdrawn = (req) => gpcOn(req) || auth.parseCookies(req.headers.cookie || '').fs_consent === 'a0';
const secure = () => /^https:/.test(process.env.PUBLIC_URL || '');
// hosts.shareCookies adds Domain=.<base> to both, so every subdomain shares the one id
const vidCookie = (vid) => `fs_vid=${vid}; Path=/; Max-Age=${VID_AGE}; HttpOnly; SameSite=Lax${secure() ? '; Secure' : ''}`;
const vidClear = () => `fs_vid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure() ? '; Secure' : ''}`;

// ---------- classify ----------
const str = (v, n) => { const x = Array.isArray(v) ? v[0] : v; return typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n || 200) : ''; };
// an id from a link: digits, letters, dots, dashes, underscores; a macro the platform did not fill in counts as none
const idOf = (v) => { const x = str(v, 64); return /^[\w.-]{1,64}$/.test(x) && !/^__.*__$/.test(x) ? x : ''; };
const CLICK_KINDS = [['fbclid', 'meta'], ['gclid', 'google'], ['gbraid', 'google'], ['wbraid', 'google'], ['ttclid', 'tiktok'], ['twclid', 'x']];
const PAID_MED = /^(cpc|ppc|cpm|cpv|paid|paid[_ -]?(social|search|media)?|ads?|sem|display|social[_ -]?paid)$/;
const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|brave|baidu|yandex|startpage|qwant)\.[a-z.]+$/;
const SRC_PLATFORM = [[/^(facebook|fb|instagram|ig|meta|messenger|audience_network|an|threads)$/, 'meta'], [/^(google|adwords|google_ads|youtube_ads)$/, 'google'], [/^tiktok$/, 'tiktok'], [/^(x|twitter|t\.co)$/, 'x']];
const MED_DEFAULT = { meta: 'paid_social', tiktok: 'paid_social', x: 'paid_social', google: 'cpc', affiliate: 'referral', email: 'email', organic: 'organic', referral: 'referral', direct: '' };
const hostOfUrl = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };

// query: the landing page's query parameters; referrer: document.referrer; host: our base domain (fundedsky.com)
function classify({ query, referrer, host } = {}) {
  const q = query || {}; const g = (k, n) => str(q[k], n);
  const out = { platform: 'direct', source: 'direct', medium: '', campaign: g('utm_campaign'), adset: g('utm_adset'), ad: g('utm_content'), creative: g('utm_creative'), term: g('utm_term'),
    campaign_id: idOf(q.fs_c) || idOf(q.utm_id), adset_id: idOf(q.fs_as), ad_id: idOf(q.fs_ad), click_id: null, click_kind: null, aff_code: null, link_id: null };
  const lk = g('fs_l', 12); if (/^\d{1,9}$/.test(lk)) out.link_id = +lk;
  for (const [k, p] of CLICK_KINDS) { const v = g(k, 500); if (v) { out.click_id = v; out.click_kind = k; out.platform = p; break; } }
  const aff = g('ref', 40).replace(/[^\w-]/g, ''); if (aff) out.aff_code = aff;
  const us = g('utm_source', 100).toLowerCase(); const um = g('utm_medium', 100).toLowerCase();
  const rh = hostOfUrl(referrer || ''); const base = String(host || '').toLowerCase().replace(/^www\./, '');
  const internal = !!rh && !!base && (rh === base || rh.endsWith('.' + base));
  const paid = !um || PAID_MED.test(um) || !!out.campaign_id;
  if (out.platform === 'direct') {
    if (aff) out.platform = 'affiliate';
    else if (us) {
      const hit = SRC_PLATFORM.find(([re]) => re.test(us));
      if (hit && paid) out.platform = hit[1];
      else if (um === 'email' || /^(email|newsletter|mail)/.test(us)) out.platform = 'email';
      else if (um === 'affiliate') out.platform = 'affiliate';
      else if (um === 'organic' || (hit && hit[1] === 'google')) out.platform = 'organic';
      else out.platform = 'referral';
    } else if (um === 'email') out.platform = 'email';
    else if (rh && !internal) out.platform = SEARCH.test(rh) ? 'organic' : 'referral';
  }
  out.source = us || (out.platform === 'affiliate' ? 'affiliate' : rh && !internal ? rh.replace(/\.(com|org|net|co|io)(\.[a-z]{2})?$/, '') : out.platform === 'direct' ? 'direct' : out.platform);
  out.medium = um || MED_DEFAULT[out.platform] || '';
  out.ref_host = rh && !internal ? rh.slice(0, 120) : null;
  return out;
}

// ---------- the beacon ----------
const devOf = (ua) => (/ipad|tablet/i.test(ua) ? 'tablet' : /mobile|iphone|android/i.test(ua) ? 'mobile' : 'desktop');
const countryOf = (req) => String(req.get('cf-ipcountry') || req.get('x-vercel-ip-country') || req.get('x-country-code') || '').slice(0, 2).toUpperCase() || null;
const ourHost = (req, h) => { const base = hosts.BASE(); return base ? !!hosts.kindOf(h, base) : h === String(req.headers.host || '').toLowerCase().split(':')[0]; };
const CLICK_DEDUPE_MIN = 30;

// body: { u: the page address, r: document.referrer } from web/runtime/mk.js. Returns { vid, cookie } (cookie to set, or null), or
// null when nothing was kept. Only with consent, only for visitors and traders (staff browsing the site are not tracked).
async function record(req, body) {
  if (!consentOk(req)) return null;
  if (/bot|crawl|spider|preview/i.test(req.get('user-agent') || '')) return null;
  if (req.user && req.user.id && req.user.role !== 'trader') return null;
  if (!(await trackingOn())) return null;
  const b = body && typeof body === 'object' ? body : {};
  let page; try { page = new URL(str(b.u, 2000)); } catch (e) { return null; }
  if (!/^https?:$/.test(page.protocol) || !ourHost(req, page.hostname.toLowerCase())) return null;
  const query = {}; page.searchParams.forEach((v, k) => { if (query[k] === undefined) query[k] = v; });
  const base = hosts.BASE() || page.hostname.toLowerCase();
  const c = classify({ query, referrer: str(b.r, 1000), host: base });
  const hasParams = !!(c.click_id || c.aff_code || c.link_id || c.campaign_id || Object.keys(query).some((k) => /^utm_/.test(k)));
  const refInternal = !c.ref_host && !!hostOfUrl(str(b.r, 1000));
  const uid = req.user && req.user.role === 'trader' ? req.user.id : null;
  // the browser's id: kept while its visitor row exists and was never withdrawn; otherwise a new one
  let vid = auth.parseCookies(req.headers.cookie || '').fs_vid; let fresh = false;
  const v = VID_RE.test(vid || '') ? await db.one('SELECT vid, withdrawn_at FROM mk_visitors WHERE vid=$1', [vid]) : null;
  if (!v || v.withdrawn_at) { vid = crypto.randomBytes(16).toString('hex'); fresh = true; }
  await db.q(`INSERT INTO mk_visitors (vid, user_id, first_at, last_at, consent, dev, country) VALUES ($1, $2, now(), now(), 'a1', $3, $4)
    ON CONFLICT (vid) DO UPDATE SET last_at = now(), user_id = COALESCE(mk_visitors.user_id, EXCLUDED.user_id)`, [vid, uid, devOf(req.get('user-agent') || ''), countryOf(req)]);
  const cookie = fresh ? vidCookie(vid) : null;
  // moving between our own pages is not a new arrival (except the first page a new id sees)
  if (!hasParams && refInternal && !fresh) return { vid, cookie };
  const kind = hasParams ? 'click' : 'visit';
  const landing = page.pathname.slice(0, 200);
  const cols = [vid, uid, kind, c.platform, c.source, c.medium, c.campaign, c.adset, c.ad, c.creative, c.term, c.campaign_id, c.adset_id, c.ad_id, c.click_id, c.click_kind, c.aff_code, c.link_id, landing, c.ref_host];
  const ins = `INSERT INTO mk_touches (vid, user_id, at, day, kind, platform, source, medium, campaign, adset, ad, creative, term, campaign_id, adset_id, ad_id, click_id, click_kind, aff_code, link_id, landing, ref_host)
    SELECT $1, COALESCE($2::int, (SELECT user_id FROM mk_visitors WHERE vid=$1)), now(), (now() AT TIME ZONE '${TZ}')::date, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20`;
  if (kind === 'visit') {
    // at most one visit per browser per ET day (unique index mk_touches_visit_day)
    await db.q(ins + ` ON CONFLICT (vid, day) WHERE kind = 'visit' DO NOTHING`, cols);
  } else {
    // a reload of the same ad link is one click: same click id, or the same campaign within 30 minutes
    await db.q(ins + ` WHERE NOT EXISTS (SELECT 1 FROM mk_touches t WHERE t.vid = $1 AND t.kind = 'click' AND t.at > now() - interval '${CLICK_DEDUPE_MIN} minutes'
      AND (($15::text IS NOT NULL AND t.click_id = $15) OR ($15::text IS NULL AND t.platform = $4 AND t.source IS NOT DISTINCT FROM $5 AND t.campaign IS NOT DISTINCT FROM $7 AND t.ad_id IS NOT DISTINCT FROM $14 AND t.link_id IS NOT DISTINCT FROM $18 AND t.aff_code IS NOT DISTINCT FROM $17)))`, cols);
  }
  return { vid, cookie };
}

// ---------- identity ----------
// Links a browser to the trader signed in on it: the visitor and its touches made before sign-in get the user id, then that
// trader's credits are rebuilt. A browser later used by another trader moves to them; touches already linked stay with the first.
// Does nothing while tracking is off ({ off: true }).
async function linkUser(vid, userId) {
  if (!VID_RE.test(vid || '') || !userId) return { linked: false };
  if (!(await trackingOn())) return { linked: false, off: true };
  const v = await db.one('SELECT user_id, withdrawn_at FROM mk_visitors WHERE vid=$1', [vid]);
  if (!v || v.withdrawn_at) return { linked: false };
  const moved = v.user_id !== userId;
  if (moved) await db.q('UPDATE mk_visitors SET user_id=$2 WHERE vid=$1', [vid, userId]);
  const n = (await db.q('UPDATE mk_touches SET user_id=$2 WHERE vid=$1 AND user_id IS NULL', [vid, userId])).rowCount;
  if (moved || n) rebuildLater(userId);
  return { linked: true, touches: n };
}

// ---------- forget and prune ----------
// The visitor withdrew consent: mark it, delete its touches, drop the credits that pointed at them, skip that trader's
// conversions still waiting to go to an ad platform, and rebuild the trader's credits after the request (rebuildLater).
// Its orders stay in the ledger, unattributed. Safe to repeat.
async function forget(vid) {
  if (!VID_RE.test(vid || '')) return { forgotten: false };
  const v = await db.one("UPDATE mk_visitors SET withdrawn_at = COALESCE(withdrawn_at, now()), consent = 'a0' WHERE vid=$1 RETURNING user_id", [vid]);
  if (!v) return { forgotten: false };
  const gone = (await db.all('DELETE FROM mk_touches WHERE vid=$1 RETURNING id, user_id', [vid]));
  if (gone.length) await db.q('DELETE FROM mk_credit WHERE touch_id = ANY($1::bigint[])', [gone.map((t) => t.id)]);
  const users = [...new Set([v.user_id].concat(gone.map((t) => t.user_id)).filter(Boolean))];
  if (users.length) await db.q(`UPDATE mk_outbox SET status = 'skipped', payload = NULL, last_error = 'This person withdrew cookie consent.'
    WHERE status IN ('queued', 'failed') AND mk_event_id IN (SELECT id FROM mk_events WHERE user_id = ANY($1::int[]))`, [users]);
  rebuildLater(users);
  if (gone.length) await core.audit(null, 'mk.forget', 'visitor', { touches: gone.length, user: v.user_id || null });
  return { forgotten: true, touches: gone.length };
}
// Retention: touches after 13 months, visitors not seen for 13 months and never linked to a trader, and the payloads of
// conversions sent (or given up) more than 30 days ago. Credits keep their copied dimensions, so old reports still add up.
async function prune() {
  let touches = 0; let n;
  do { n = (await db.q(`DELETE FROM mk_touches WHERE id IN (SELECT id FROM mk_touches WHERE day < ((now() AT TIME ZONE '${TZ}')::date - interval '13 months')::date LIMIT 5000)`)).rowCount; touches += n; } while (n === 5000);
  const visitors = (await db.q("DELETE FROM mk_visitors WHERE user_id IS NULL AND last_at < now() - interval '13 months'")).rowCount;
  const payloads = (await db.q("UPDATE mk_outbox SET payload = NULL WHERE payload IS NOT NULL AND status IN ('sent','dead','skipped') AND created_at < now() - interval '30 days'")).rowCount;
  return { touches, visitors, payloads };
}

// ---------- ledger ----------
// Orders, refunds, chargebacks and sign-ups copied into mk_events, once each (ext_key). Left out: mock orders, points orders,
// free orders and anything by test users (*.test, example.com, staff). Fixture traders (@mkfixture.local) count: the fixture
// only ever exists on local databases. Test-payment orders are kept with meta.test = true so reports can leave them out.
// Refund and chargeback rows carry the order code. Money goes back once: a refund on an order already charged back (only a
// processor-side refund can get past refundPreview) carries 0, and a chargeback after a refund carries 0 (afterRefund).
// Refunds are copied 2 minutes after refunded_at, so a part refund's meta.refundAmount (packs.js) is written first.
// The cursor (kv mk.cursor) holds where the last run got to; each run looks back an hour from there, and the daily step does a
// full pass, so a row that committed late is still caught.
const USER_OK = "u.role = 'trader' AND lower(u.email) NOT LIKE '%.test' AND lower(u.email) NOT LIKE '%@example.com'";
const ORDER_OK = "o.provider NOT IN ('mock', 'points') AND o.total > 0 AND o.paid_at IS NOT NULL AND o.status IN ('paid', 'refunded')";
async function syncLedger({ full } = {}) {
  const cur = ((await db.one("SELECT v FROM kv WHERE k='mk.cursor'")) || {}).v || {};
  const since = (t) => (full || !t ? '1970-01-01T00:00:00Z' : new Date(Date.parse(t) - 3600e3).toISOString());
  const added = [];
  const take = (rows) => rows.forEach((r) => added.push(r.id));
  take(await db.all(`INSERT INTO mk_events (kind, user_id, amount, at, day, ext_key, meta)
    SELECT 'signup', u.id, 0, u.created_at, (u.created_at AT TIME ZONE '${TZ}')::date, 'signup:' || u.id, '{}'::jsonb FROM users u
    WHERE u.id > $1 AND ${USER_OK} ORDER BY u.id ON CONFLICT (ext_key) DO NOTHING RETURNING id`, [full ? 0 : Math.max(0, (Number(cur.uid) || 0) - 50)]));
  take(await db.all(`INSERT INTO mk_events (kind, user_id, order_code, amount, at, day, first_purchase, ext_key, meta)
    SELECT 'purchase', o.user_id, o.code, o.total, o.paid_at, (o.paid_at AT TIME ZONE '${TZ}')::date,
      NOT EXISTS (SELECT 1 FROM orders p WHERE p.user_id = o.user_id AND p.id <> o.id AND (p.paid_at, p.id) < (o.paid_at, o.id) AND p.provider NOT IN ('mock', 'points') AND p.total > 0 AND p.paid_at IS NOT NULL AND p.status IN ('paid', 'refunded')),
      'purchase:' || o.code, jsonb_build_object('provider', o.provider, 'kind', o.kind, 'test', o.provider = 'test')
    FROM orders o JOIN users u ON u.id = o.user_id WHERE o.paid_at > $1 AND ${ORDER_OK} AND ${USER_OK} ORDER BY o.paid_at ON CONFLICT (ext_key) DO NOTHING RETURNING id`, [since(cur.paid)]));
  take(await db.all(`INSERT INTO mk_events (kind, user_id, order_code, amount, at, day, ext_key, meta)
    SELECT 'refund', o.user_id, o.code, CASE WHEN o.meta->>'chargeback' IN ('open', 'lost', 'accepted') THEN 0 ELSE -COALESCE((o.meta->>'refundAmount')::numeric, o.total) END, o.refunded_at, (o.refunded_at AT TIME ZONE '${TZ}')::date,
      'refund:' || o.code, jsonb_build_object('provider', o.provider, 'test', o.provider = 'test', 'part', o.meta ? 'refundAmount', 'afterChargeback', COALESCE(o.meta->>'chargeback', '') IN ('open', 'lost', 'accepted'))
    FROM orders o JOIN users u ON u.id = o.user_id WHERE o.status = 'refunded' AND o.refunded_at > $1 AND o.refunded_at < now() - interval '2 minutes' AND ${ORDER_OK} AND ${USER_OK} ORDER BY o.refunded_at ON CONFLICT (ext_key) DO NOTHING RETURNING id`, [since(cur.refunded)]));
  // chargebacks: one row when the dispute is opened, and one back when it is won. A chargeback on money already refunded
  // carries 0, as in the Ledger (the refund already took it off).
  const ds = await db.all(`SELECT k.v, k.updated_at, o.code, o.user_id, o.total, o.provider FROM kv k JOIN orders o ON o.code = k.v->>'order' JOIN users u ON u.id = o.user_id
    WHERE k.k LIKE 'dispute.%' AND ${ORDER_OK} AND ${USER_OK}`);
  for (const d of ds) {
    const v = d.v || {}; const id = clean(String(v.id || ''), 80); if (!id) continue;
    const amt = v.afterRefund ? 0 : Math.abs(Number(v.amount != null ? v.amount : d.total) || 0);
    const opened = Date.parse(v.opened) ? new Date(v.opened) : d.updated_at; const meta = { provider: d.provider, test: d.provider === 'test', status: v.status || 'open', afterRefund: !!v.afterRefund };
    const ins = (kind, key, amount, at) => db.all(`INSERT INTO mk_events (kind, user_id, order_code, amount, at, day, ext_key, meta) VALUES ($1, $2, $3, $4, $5, ($5::timestamptz AT TIME ZONE '${TZ}')::date, $6, $7)
      ON CONFLICT (ext_key) DO NOTHING RETURNING id`, [kind, d.user_id, d.code, amount, at, key, meta]);
    take(await ins('chargeback', 'cb:' + id, -amt, opened));
    if (v.status === 'won') take(await ins('chargeback_won', 'cbwon:' + id, amt, Date.parse(v.closed) ? new Date(v.closed) : d.updated_at));
  }
  const mx = await db.one(`SELECT (SELECT max(id) FROM users) uid, (SELECT max(paid_at) FROM orders) paid, (SELECT max(refunded_at) FROM orders) refunded`);
  const next = Object.assign({}, cur, { uid: mx.uid || cur.uid || 0, paid: mx.paid ? new Date(mx.paid).toISOString() : cur.paid || null, refunded: mx.refunded ? new Date(mx.refunded).toISOString() : cur.refunded || null, ledgerAt: new Date().toISOString() });
  await putCursor(next);
  return { added };
}
const putCursor = (v) => db.q("INSERT INTO kv (k, v) VALUES ('mk.cursor', $1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()", [JSON.stringify(v)]);

// ---------- journeys ----------
const PAGE = 50;
const touchOut = (t) => (t ? { platform: t.platform, source: t.source, campaign: t.campaign, at: t.at } : null);
// People the ledger knows (sign-ups and buyers), latest activity first. q: email, name, trader id or user id.
async function journeys({ q, page } = {}) {
  const pg = Math.max(0, Math.min(10000, parseInt(page, 10) || 0)); const s = clean(q, 120);
  const args = [PAGE + 1, pg * PAGE]; let where = '';
  if (s) { args.push('%' + s.replace(/[\\%_]/g, (m) => '\\' + m) + '%'); where = `AND (u.email ILIKE $3 OR u.tid ILIKE $3 OR (u.first || ' ' || u.last) ILIKE $3${/^\d{1,9}$/.test(s) ? ' OR u.id = ' + Number(s) : ''})`; }
  const rows = await db.all(`WITH p AS (SELECT user_id, max(at) last_at, count(*) FILTER (WHERE kind = 'purchase') orders, COALESCE(sum(amount), 0) net,
      count(*) FILTER (WHERE kind = 'refund') refunds, count(*) FILTER (WHERE kind = 'chargeback') cbs, count(*) FILTER (WHERE kind = 'chargeback_won') cbwon
      FROM mk_events WHERE user_id IS NOT NULL GROUP BY user_id)
    SELECT p.*, u.id, u.tid, u.first, u.last, u.email FROM p JOIN users u ON u.id = p.user_id WHERE true ${where} ORDER BY p.last_at DESC, u.id DESC LIMIT $1 OFFSET $2`, args);
  const more = rows.length > PAGE; const list = rows.slice(0, PAGE); const ids = list.map((r) => r.id);
  const firsts = ids.length ? await db.all('SELECT DISTINCT ON (user_id) user_id, platform, source, campaign, at FROM mk_touches WHERE user_id = ANY($1) ORDER BY user_id, at ASC', [ids]) : [];
  const lasts = ids.length ? await db.all('SELECT DISTINCT ON (user_id) user_id, platform, source, campaign, at FROM mk_touches WHERE user_id = ANY($1) ORDER BY user_id, at DESC', [ids]) : [];
  const counts = ids.length ? await db.all('SELECT user_id, count(*)::int n FROM mk_touches WHERE user_id = ANY($1) GROUP BY user_id', [ids]) : [];
  const by = (arr) => new Map(arr.map((x) => [x.user_id, x]));
  const F = by(firsts); const L = by(lasts); const C = by(counts);
  return { rows: list.map((r) => ({ userId: r.id, tid: r.tid, name: (r.first + ' ' + r.last).trim(), email: r.email, firstTouch: touchOut(F.get(r.id)), lastTouch: touchOut(L.get(r.id)), touches: (C.get(r.id) || {}).n || 0, orders: Number(r.orders) || 0, netRevenue: Math.round(Number(r.net) * 100) / 100,
    status: r.cbs > r.cbwon ? 'chargeback' : r.refunds > 0 ? 'refunded' : r.orders > 0 ? 'customer' : 'lead' })), page: pg, more };
}
// One person's timeline: touches and ledger events, oldest first. A touch's credit is the share (0 to 1) of the purchase it led
// to (the first purchase at or after it that credits it), per model, from mk_credit; {} until credits are built.
async function journey(userId, actor) {
  const id = parseInt(userId, 10); if (!(id > 0) || id > 2147483647) bad('That person was not found.', 404);
  const u = await db.one('SELECT id, tid, first, last, email, created_at FROM users WHERE id=$1', [id]); if (!u) bad('That person was not found.', 404);
  const vs = await db.all('SELECT vid, first_at, consent, withdrawn_at FROM mk_visitors WHERE user_id=$1', [id]);
  const ts = await db.all('SELECT * FROM mk_touches WHERE user_id=$1 ORDER BY at, id', [id]);
  const ev = await db.all('SELECT id, kind, order_code, amount, at FROM mk_events WHERE user_id=$1 ORDER BY at, id', [id]);
  const pIds = ev.filter((e) => e.kind === 'purchase').map((e) => e.id);
  const cr = pIds.length ? await db.all('SELECT event_id, model, touch_id, weight FROM mk_credit WHERE event_id = ANY($1::bigint[]) AND touch_id <> 0', [pIds]) : [];
  const share = new Map(); cr.forEach((c) => { const k = c.event_id + ':' + c.touch_id; const o = share.get(k) || {}; o[c.model] = Math.round(Number(c.weight) * 1e6) / 1e6; share.set(k, o); });
  const purchases = ev.filter((e) => e.kind === 'purchase');
  const creditOf = (t) => { for (const p of purchases) { if (p.at < t.at) continue; const s = share.get(p.id + ':' + t.id); if (s) return s; } return {}; };
  const timeline = ts.map((t) => ({ at: t.at, type: 'touch', platform: t.platform, source: t.source, medium: t.medium, campaign: t.campaign, adset: t.adset, ad: t.ad, creative: t.creative, landing: t.landing, clickKind: t.click_kind, amount: null, orderCode: null, credit: creditOf(t) }))
    .concat(ev.map((e) => ({ at: e.at, type: e.kind, platform: null, source: null, medium: null, campaign: null, adset: null, ad: null, creative: null, landing: null, clickKind: null, amount: Number(e.amount), orderCode: e.order_code, credit: null })))
    .sort((a, b) => new Date(a.at) - new Date(b.at) || (a.type === 'touch' ? -1 : 1));
  const live = vs.filter((v) => !v.withdrawn_at);
  const firstSeen = [u.created_at].concat(vs.map((v) => v.first_at)).filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0];
  if (actor) await core.audit(actor.id, 'mk.journey.view', String(id), { tid: u.tid });
  return { person: { userId: u.id, tid: u.tid, name: (u.first + ' ' + u.last).trim(), email: u.email, firstSeen, visitors: vs.length, consent: !vs.length ? 'none' : live.length ? 'a1' : 'a0' }, timeline };
}

// ---------- tracking links ----------
const LINK_UTM = { meta: ['meta', 'paid_social'], google: ['google', 'cpc'], tiktok: ['tiktok', 'paid_social'], x: ['x', 'paid_social'], other: ['other', 'referral'] };
const OWN_PARAMS = /^(utm_[a-z]+|fs_c|fs_as|fs_ad|fs_l)$/;
// The landing address must be one of our public hosts (fundedsky.com, www, app or checkout; never admin), https on live.
function baseUrl(b) {
  const base = hosts.BASE(); const raw = str(b, 500) || (base ? hosts.urlFor('root', '/', base) : '');
  let u; try { u = new URL(raw); } catch (e) { bad('Enter the full landing page address, starting with https://.'); }
  const kind = base ? hosts.kindOf(u.hostname.toLowerCase(), base) : null;
  if (!kind || kind === 'admin') bad(`The landing page must be on ${base || 'the FundedSky site'} (the main site, app or checkout).`);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && !secure())) bad('The landing page address must start with https://.');
  if (u.username || u.password) bad('The landing page address cannot hold a user name or password.');
  [...u.searchParams.keys()].forEach((k) => { if (OWN_PARAMS.test(k)) u.searchParams.delete(k); });
  u.hash = ''; return u;
}
// opts: { platform, base, campaign, adset, ad, creative, linkId, source (other only), campaignId, adsetId, adId (X: fixed ids) }
function buildUrl(opts) {
  const o = opts || {}; const platform = LINK_PLATFORMS.includes(o.platform) ? o.platform : bad('Choose the platform: Meta, Google, TikTok, X or Other.');
  const u = baseUrl(o.base); const [src, med] = LINK_UTM[platform];
  const enc = (v) => encodeURIComponent(v).replace(/%20/g, '+');
  const parts = [];
  const add = (k, v, raw) => { if (v) parts.push(k + '=' + (raw ? v : enc(v))); };
  add('utm_source', platform === 'other' ? (str(o.source, 60).toLowerCase().replace(/[^\w.-]/g, '') || src) : src); add('utm_medium', med);
  add('utm_campaign', str(o.campaign, 120)); add('utm_adset', str(o.adset, 120)); add('utm_content', str(o.ad, 120)); add('utm_creative', str(o.creative, 120));
  const m = MACROS[platform];
  if (m) { add('fs_c', m.campaign_id, true); add('fs_as', m.adset_id, true); add('fs_ad', m.ad_id, true); }
  else { add('fs_c', idOf(o.campaignId)); add('fs_as', idOf(o.adsetId)); add('fs_ad', idOf(o.adId)); }
  if (o.linkId) add('fs_l', String(parseInt(o.linkId, 10)));
  const q = u.search ? u.search.slice(1) + '&' : '';
  return u.origin + u.pathname + '?' + q + parts.join('&');
}
// clicks: touches through the link. orders and netRevenue: purchases (and their refunds and chargebacks) whose last-click credit
// went to a touch through the link (0 until lane B builds credits).
async function listLinks() {
  const rows = await db.all(`SELECT l.*, u.first || ' ' || u.last AS by_name,
      (SELECT count(*) FROM mk_touches t WHERE t.link_id = l.id)::int AS clicks,
      (SELECT count(DISTINCT c.event_id) FROM mk_credit c JOIN mk_touches t ON t.id = c.touch_id JOIN mk_events e ON e.id = c.event_id WHERE c.model = 'last' AND t.link_id = l.id AND e.kind = 'purchase')::int AS orders,
      (SELECT COALESCE(sum(c.amount), 0) FROM mk_credit c JOIN mk_touches t ON t.id = c.touch_id WHERE c.model = 'last' AND t.link_id = l.id) AS net
    FROM mk_links l LEFT JOIN users u ON u.id = l.created_by WHERE l.deleted_at IS NULL ORDER BY l.created_at DESC, l.id DESC LIMIT 500`);
  return { rows: rows.map((r) => ({ id: r.id, name: r.name, platform: r.platform, url: r.url, utm: r.utm, createdBy: r.created_by ? (r.by_name || '').trim() : null, createdAt: r.created_at, clicks: r.clicks, orders: r.orders, netRevenue: Math.round(Number(r.net) * 100) / 100 })) };
}
async function createLink(actor, b) {
  const x = b || {}; const name = clean(x.name, 80); if (!name) bad('Give the link a name.');
  const platform = clean(x.platform, 10); if (!LINK_PLATFORMS.includes(platform)) bad('Choose the platform: Meta, Google, TikTok, X or Other.');
  const opts = { platform, base: x.base, campaign: clean(x.campaign, 120), adset: clean(x.adset, 120), ad: clean(x.ad, 120), creative: clean(x.creative, 120), source: clean(x.source, 60), campaignId: x.campaignId, adsetId: x.adsetId, adId: x.adId };
  if (!opts.campaign) bad('Enter the campaign name.');
  const base = baseUrl(opts.base).toString(); buildUrl(opts);
  const link = await db.tx(async (c) => {
    const r = await c.one('INSERT INTO mk_links (name, platform, base, url, utm, created_by) VALUES ($1, $2, $3, \'\', \'{}\'::jsonb, $4) RETURNING id, created_at', [name, platform, base, actor.id]);
    const url = buildUrl(Object.assign({}, opts, { linkId: r.id })); const utm = {}; new URL(url.replace(/[{}]/g, (m) => encodeURIComponent(m))).searchParams.forEach((v, k) => { if (/^utm_/.test(k)) utm[k] = v; });
    await c.q('UPDATE mk_links SET url=$2, utm=$3 WHERE id=$1', [r.id, url, utm]);
    return { id: r.id, name, platform, url, utm, createdBy: ((actor.first || '') + ' ' + (actor.last || '')).trim(), createdAt: r.created_at, clicks: 0, orders: 0, netRevenue: 0 };
  });
  await core.audit(actor.id, 'mk.link.create', String(link.id), { name, platform, url: link.url });
  return { link };
}
async function deleteLink(actor, id) {
  const n = parseInt(id, 10); if (!(n > 0) || n > 2147483647) bad('That link was not found.', 404);
  const r = await db.one('UPDATE mk_links SET deleted_at = now() WHERE id=$1 AND deleted_at IS NULL RETURNING name', [n]); if (!r) bad('That link was not found, or it was already deleted.', 404);
  await core.audit(actor.id, 'mk.link.delete', String(n), { name: r.name });
  return { ok: true };
}

// ---------- worker ----------
const W = { timer: null, run: null, stopped: false, id: crypto.randomBytes(6).toString('hex') };
const LOCK_STALE_MIN = 10;
async function lock() {
  const r = await db.one(`INSERT INTO kv (k, v) VALUES ('mk.running', $1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()
    WHERE kv.v->>'id' = $2 OR kv.updated_at < now() - interval '${LOCK_STALE_MIN} minutes' RETURNING k`, [JSON.stringify({ id: W.id, at: new Date().toISOString(), pid: process.pid }), W.id]);
  return !!r;
}
const unlock = () => db.q("DELETE FROM kv WHERE k='mk.running' AND v->>'id' = $1", [W.id]).catch(() => {});
const etNow = () => { const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()); const g = (t) => (p.find((x) => x.type === t) || {}).value; return { day: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) }; };
async function step(name, fn) { try { return await fn(); } catch (e) { console.error('[mk] ' + name + ':', e && e.message); db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', ['mk.' + name, String((e && e.message) || e).slice(0, 500)]).catch(() => {}); return null; } }
async function tick() {
  if (W.stopped || !(await lock())) return;
  try {
    const now = etNow(); const cur = ((await db.one("SELECT v FROM kv WHERE k='mk.cursor'")) || {}).v || {};
    const daily = now.hour >= 3 && cur.daily !== now.day;
    // still: refreshes the lock between steps, and stops the run if it was lost (or the server is stopping)
    const still = async () => !W.stopped && (await lock());
    const led = await step('syncLedger', () => syncLedger({ full: daily })); const events = (led && led.added) || [];
    const A = optional('mk_attr'); const S = optional('mk_send'); const P = optional('mk_spend'); const I = optional('mk_insights');
    if (events.length && A && typeof A.rebuild === 'function') { if (!(await still())) return; await step('rebuild', () => A.rebuild({ events })); }
    if (events.length && S && typeof S.enqueue === 'function') { if (!(await still())) return; await step('enqueue', () => S.enqueue(events)); }
    if (S && typeof S.drain === 'function') { if (!(await still())) return; await step('drain', () => S.drain({})); }
    const marks = {};
    if (P && typeof P.pull === 'function' && !(Date.parse(cur.spendAt) > Date.now() - 6 * 3600e3)) { if (!(await still())) return; await step('spend', () => P.pull()); marks.spendAt = new Date().toISOString(); }
    // the daily pass counts as done only when its full ledger pass worked
    if (daily && led) { if (!(await still())) return; if (A && typeof A.rebuild === 'function') await step('rebuildAll', () => A.rebuild({ all: true })); if (!(await still())) return; if (I && typeof I.compute === 'function') await step('insights', () => I.compute()); await step('prune', () => prune()); marks.daily = now.day; }
    if (Object.keys(marks).length) await db.q("UPDATE kv SET v = v || $1::jsonb, updated_at = now() WHERE k='mk.cursor'", [JSON.stringify(marks)]);
  } finally { await unlock(); }
}
// MK_WORKER=off keeps the worker from running (tests that call the steps by hand)
function start() {
  if (W.timer || process.env.MK_WORKER === 'off') return; W.stopped = false;
  const go = () => { if (W.run || W.stopped) return; W.run = tick().catch((e) => console.error('[mk] worker', e && e.message)).finally(() => { W.run = null; }); };
  W.timer = setInterval(go, 60000); W.timer.unref(); setTimeout(go, 20000).unref();
}
async function stop() { W.stopped = true; if (W.timer) clearInterval(W.timer); W.timer = null; if (W.run) await W.run; await unlock(); }

// ---------- mounting ----------
const LINKED = new Set(); const FORGOT = new Set();
// Runs on every request after sign-in is read.
// A withdrawn browser (a0 or GPC) is forgotten first; its cookie is cleared only once that worked, so a failure keeps the cookie
// and the next request tries again. FORGOT remembers ids already forgotten by this process.
// A consented browser with a signed-in trader is linked to them in the background (once per process per pair; while tracking
// is off the pair is not remembered, so it links once tracking is turned on). Withdrawal works whether tracking is on or off.
function identity(req, res, next) {
  let vid = ''; let out = false;
  try { vid = auth.parseCookies(req.headers.cookie || '').fs_vid || ''; out = !!vid && withdrawn(req); } catch (e) { vid = ''; }
  if (!vid) return next();
  if (!VID_RE.test(vid)) { res.append('Set-Cookie', vidClear()); return next(); }
  if (out) {
    const done = FORGOT.has(vid) ? Promise.resolve() : forget(vid).then(() => { if (FORGOT.size > 50000) FORGOT.clear(); FORGOT.add(vid); });
    done.then(() => { res.append('Set-Cookie', vidClear()); }, (e) => { FORGOT.delete(vid); console.error('[mk] forget', e && e.message); })
      .then(() => next(), () => next());
    return;
  }
  try {
    if (consentOk(req) && req.user && req.user.id && req.user.role === 'trader') {
      const k = req.user.id + ':' + vid;
      if (!LINKED.has(k)) { if (LINKED.size > 50000) LINKED.clear(); LINKED.add(k); linkUser(vid, req.user.id).then((x) => { if (x && x.off) LINKED.delete(k); }, (e) => { LINKED.delete(k); console.error('[mk] link', e.message); }); }
    }
  } catch (e) { console.error('[mk] identity', e && e.message); }
  next();
}

// app: the Express app. h: the route wrapper from index.js. limit(n, ms, name): its per-address rate limit.
// Must run before index.js mounts the trader router at /api (which signs in every /api path) and the /api/admin router.
function mount(app, { h, limit }) {
  app.use(identity);
  // Browser beacon (web/runtime/mk.js): always 204, whether or not anything was kept, so it tells a page nothing
  app.post('/api/mk/t', limit(60, 60000, 'mk-beacon'), async (req, res) => {
    try { const r = await record(req, req.body); if (r && r.cookie) res.append('Set-Cookie', r.cookie); } catch (e) { console.error('[mk] beacon', e.message); }
    res.status(204).end();
  });
  // Back office marketing API. Changes share the back office's write cap; reads are not limited (as for /api/admin).
  const writeCap = limit(240, 60000, 'admin-write');
  app.use('/api/admin/mk', (req, res, next) => (req.method === 'GET' ? next() : writeCap(req, res, next)), auth.needStaff, require('./mk_admin').router(h));
}

// /api/admin/mk routes owned here: journeys and tracking links, admin only
function routes(r, { h, need }) {
  const J = { msg: 'Only admins can see marketing journeys.' }; const L = { msg: 'Only admins can manage tracking links.' };
  r.get('/journeys', h(async (req) => { need(req.user, J); return journeys({ q: req.query.q, page: req.query.page }); }));
  r.get('/journeys/:userId', h(async (req) => { need(req.user, J); return journey(req.params.userId, req.user); }));
  r.get('/links', h(async (req) => { need(req.user, L); return listLinks(); }));
  r.post('/links', h(async (req) => { need(req.user, L); return createLink(req.user, req.body || {}); }));
  r.post('/links/:id/delete', h(async (req) => { need(req.user, L); return deleteLink(req.user, req.params.id); }));
}

module.exports = { mount, settings, trackingOn, DEFAULTS, consentOk, classify, record, linkUser, syncLedger, journeys, journey, MACROS, buildUrl, listLinks, createLink, deleteLink, forget, prune, start, stop, routes };
