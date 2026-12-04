// Web analytics collector: cookieless page views, sessions, time on page and custom events (docs/plans/web-analytics.md, §1-3).
//
// Privacy: no cookie or browser storage is set and none is needed. A visitor is vid = sha256(daily salt | site | IP | user
// agent), cut to 24 hex characters. The salt is random, kept in memory and in kv wa.salt ({ day, salt }), and replaced at ET
// midnight (the old one is overwritten, so yesterday's vids can never be rebuilt). The IP is used for that hash and for the
// offline place lookup (server/wa_geo.js), then dropped; the user agent is reduced to device, browser and OS names.
// "Returning" is read from the existing first-party fs_src cookie (set by index.js on public pages and by POST /api/attr, only after analytics consent) when its day is before today.
// Not counted: bots (user-agent list, and everything without JavaScript except 404 page loads from a real browser), signed-in
// staff, the admin host and /admin pages, prefetches, and on live any page that is not on our own hosts.
// The anonymous visits and pageviews counts in index.js are separate: a visit is counted once per entry (not for same-site referers).
//
// Browser side: web/runtime/wa.js posts { n, u, r, t, w, l, d, p } to POST /api/wa/e (always 204).
//   n 'pageview'  a page was shown (on load and on each in-app route change)
//   n 'ping'      every 15 s while the page is visible (30 minutes at most), d = visible ms on the page so far
//   n 'leave'     the page was hidden or left, d = visible ms on the page
//   n <event>     a custom event (signup_start, checkout_start, purchase, outbound, ...) with small props p
// A visit (session) ends after 30 minutes without a page view, ping, leave or event. Bounce: one page and under 10 seconds.
//
// Worker (start/stop) holding kv wa.running: every minute it makes sure today's salt is in place (so the old one is gone soon
// after midnight); after 03:00 ET it rolls up finished days into wa_daily and prunes (raw rows after 90 days, rollups after 25 months).
const crypto = require('crypto');
const db = require('./db');
const auth = require('./auth');
const hosts = require('./hosts');
const geo = require('./wa_geo');

const TZ = 'America/New_York';
const IDLE_MIN = 30;
const PING_MAX_MS = 30 * 60 * 1000;
const RAW_DAYS = 90;
const ROLLUP_MONTHS = 25;
const NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;
const ONCE_PER_VISIT = new Set(['signup_start', 'checkout_start']);

// ---------- time ----------
const etParts = (d) => { const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d || new Date()); const g = (t) => (p.find((x) => x.type === t) || {}).value; return { day: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) }; };
const etDay = (d) => etParts(d).day;

// ---------- daily salt ----------
const SALT = { day: null, salt: null, p: null };
async function loadSalt(day) {
  const s = await db.tx(async (c) => {
    await c.q("SELECT pg_advisory_xact_lock(hashtext('wa.salt'))");
    const r = await c.one("SELECT v FROM kv WHERE k='wa.salt'");
    if (r && r.v && r.v.day === day && /^[a-f0-9]{64}$/.test(r.v.salt || '')) return r.v.salt;
    // a new day: a fresh salt replaces the old one (the only copy), so the previous day's ids cannot be made again
    const fresh = crypto.randomBytes(32).toString('hex');
    await c.q("INSERT INTO kv (k, v) VALUES ('wa.salt', $1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()", [JSON.stringify({ day, salt: fresh })]);
    return fresh;
  });
  SALT.day = day; SALT.salt = s; return s;
}
// Today's salt (memory first; the database when the day changed or another server made it)
async function salt() {
  const day = etDay();
  if (SALT.day === day && SALT.salt) return { day, salt: SALT.salt };
  if (SALT.day !== day) { SALT.salt = null; SALT.day = null; }
  if (!SALT.p) SALT.p = loadSalt(day).finally(() => { SALT.p = null; });
  return { day, salt: await SALT.p };
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const vidOf = (s, site, ip, ua) => sha(s + '|' + site + '|' + ip + '|' + ua).slice(0, 24);

// ---------- the browser ----------
const BOT = /bot\b|bot\/|crawl|spider|slurp|preview|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|phantom|puppeteer|playwright|selenium|webdriver|cypress|scrapy|curl\/|wget|python|httpclient|http-client|okhttp|axios|node-fetch|undici|go-http|java\/|libwww|perl|ruby|php\/|facebookexternalhit|facebot|embedly|whatsapp|telegram|slack|discord|skype|linkedinbot|vkshare|quora link|pinterest\/|bitly|tumblr|outbrain|ahrefs|semrush|mj12|dotbot|petal|bytespider|gptbot|chatgpt-user|oai-searchbot|claude|anthropic|perplexity|ccbot|amazonbot|applebot|yandex|baidu|duckduck|sogou|exabot|seznam|qwant|mediapartners|adsbot|google-|feedfetcher|validator|archive\.org|ia_archiver/i;
const isBot = (ua) => !ua || ua.length < 20 || !/^Mozilla\//.test(ua) || BOT.test(ua);
const deviceOf = (ua) => (/iPad|Tablet|PlayBook|Silk|Kindle|Android(?!.*Mobile)/i.test(ua) ? 'tablet' : /Mobi|iPhone|iPod|Android|Windows Phone|BlackBerry|Opera Mini/i.test(ua) ? 'mobile' : 'desktop');
const browserOf = (ua) => (/Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /SamsungBrowser\//.test(ua) ? 'Samsung Internet' : /YaBrowser\//.test(ua) ? 'Yandex' : /Vivaldi\//.test(ua) ? 'Vivaldi' : /Brave\//.test(ua) ? 'Brave'
  : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox' : /CriOS\/|Chrome\/|Chromium\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) && /Version\//.test(ua) ? 'Safari' : 'Other');
const osOf = (ua) => (/Windows/.test(ua) ? 'Windows' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /CrOS/.test(ua) ? 'ChromeOS' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other');
const screenOf = (w) => { const n = parseInt(w, 10); if (!(n > 0 && n < 20000)) return null; return n < 576 ? '390' : n < 1024 ? '768' : n < 1440 ? '1280' : '1440+'; };
const langOf = (l) => { const m = /^([a-zA-Z]{2,3})(?:[-_]([a-zA-Z]{2}|\d{3}))?/.exec(String(l || '').trim()); return m ? (m[1] + (m[2] ? '-' + m[2] : '')).toLowerCase() : null; };
const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n) : '');

// ---------- channels ----------
// The Marketing board's rules (mk_track.classify: utm_*, click ids, search engines, affiliate ref) plus AI assistants and social.
const AI_HOST = /(^|\.)(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|you\.com|phind\.com|poe\.com|meta\.ai|chat\.deepseek\.com|deepseek\.com|grok\.com|chat\.mistral\.ai|mistral\.ai)$/;
const AI_SRC = /^(chatgpt(\.com)?|openai|perplexity(\.ai)?|claude(\.ai)?|gemini|copilot|you\.com|phind|poe|deepseek|grok|meta\.ai|mistral)$/;
const SOCIAL_HOST = /(^|\.)(facebook\.com|fb\.com|fb\.me|instagram\.com|t\.co|twitter\.com|x\.com|reddit\.com|linkedin\.com|lnkd\.in|youtube\.com|youtu\.be|tiktok\.com|discord\.com|discord\.gg|threads\.net|threads\.com|pinterest\.[a-z.]+|quora\.com|t\.me|telegram\.org|snapchat\.com|tumblr\.com|vk\.com|stocktwits\.com)$/;
const SOCIAL_SRC = /^(facebook|fb|instagram|ig|twitter|x|t\.co|reddit|linkedin|youtube|yt|tiktok|discord|threads|pinterest|telegram|snapchat|stocktwits)$/;
const PAID_MED = /^(cpc|ppc|cpm|cpv|cpa|paid|paid[_ -]?(social|search|media)|paidsearch|paidsocial|ads?|sem|display|banner|social[_ -]?paid)$/;
let MK = null;
const mk = () => MK || (MK = require('./mk_track'));
// query: the page's query parameters; referrer: document.referrer (only its host is used); site: our base domain
function channelOf({ query, referrer, site }) {
  const q = query || {}; const m = mk().classify({ query: q, referrer, host: site });
  const us = str(q.utm_source, 100).toLowerCase(); const um = str(q.utm_medium, 100).toLowerCase(); const rh = m.ref_host || '';
  let channel;
  if (m.platform === 'affiliate') channel = 'affiliate';
  else if (m.click_id || str(q.msclkid, 10) || ['meta', 'google', 'tiktok', 'x'].includes(m.platform) || PAID_MED.test(um)) channel = 'paid';
  else if (AI_HOST.test(rh) || AI_SRC.test(us)) channel = 'ai';
  else if (m.platform === 'email') channel = 'email';
  else if (m.platform === 'organic') channel = 'organic';
  else if (SOCIAL_HOST.test(rh) || SOCIAL_SRC.test(us) || /^(social|social[_ -]?(network|media)|sm)$/.test(um)) channel = 'social';
  else if (m.platform === 'referral') channel = 'referral';
  else channel = 'direct';
  const source = (channel === 'paid' && str(q.msclkid, 10) && !us ? 'bing' : m.source) || channel;
  return { channel, source: source.slice(0, 100), medium: (m.medium || (channel === 'direct' ? '' : channel)).slice(0, 100) || null, campaign: m.campaign || null, term: m.term || null, content: m.ad || null, ref_host: rh || null };
}

// ---------- which requests count ----------
const isProd = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const prefetch = (req) => /prefetch|prerender/i.test(String(req.get('sec-purpose') || req.get('purpose') || req.get('x-purpose') || req.get('x-moz') || ''));
// Why a request is not counted, or '' when it counts
function skipReason(req) {
  const ua = String(req.get('user-agent') || '');
  if (isBot(ua)) return 'bot';
  if (req.user && auth.STAFF.includes(req.user.role)) return 'staff';
  if (prefetch(req)) return 'prefetch';
  return '';
}
// The page a hit is about: { kind: root|app|checkout, path (the path the routes know), query, site } or null when it does not count
function pageOf(req, href) {
  let u; try { u = new URL(str(href, 2000)); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase(); const base = hosts.BASE();
  let kind = base ? hosts.kindOf(h, base) : null;
  if (base && !kind) return null;
  // no BASE_DOMAIN (a Railway address, or a bare local run): only the host the request came to, never localhost on live
  if (!base) { const reqHost = String(req.headers.host || '').toLowerCase().split(':')[0]; if (h !== reqHost) return null; if (isProd() && /^(localhost|127\.|\[?::1\]?$)|\.localhost$/.test(h)) return null; kind = 'root'; }
  if (kind === 'admin') return null;
  if (kind === 'www') kind = 'root';
  let p = '/'; try { p = decodeURIComponent(u.pathname); } catch (e) { p = u.pathname; }
  p = (base ? hosts.internal(kind, p) : p).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 300) || '/';
  if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
  if (p === '/admin' || p.startsWith('/admin/') || p === '/admin-2fa') return null;
  const area = hosts.canonical(p)[0]; if (area === 'admin') return null;
  const query = {}; u.searchParams.forEach((v, k) => { if (query[k] === undefined) query[k] = v; });
  return { kind: area, path: p, query, site: base || h.replace(/^(www|app|checkout|admin)\./, '') };
}
// The returning flag from fs_src ({ s, c, at: 'YYYY-MM-DD' }, set by index.js on public pages)
function returningOf(req, today) {
  try { const v = JSON.parse(auth.parseCookies(req.headers.cookie || '').fs_src || 'null'); return !!(v && typeof v.at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.at) && v.at < today); } catch (e) { return false; }
}

// ---------- writing ----------
const LIVE = `last_at > now() - interval '${IDLE_MIN} minutes'`;
// The visitor's open visit, locked for this transaction (one writer per visitor, so two quick page views never open two visits)
async function openVisit(c, vid) {
  await c.q('SELECT pg_advisory_xact_lock(hashtext($1))', [vid]);
  return c.one(`SELECT * FROM wa_sessions WHERE vid=$1 AND ${LIVE} ORDER BY last_at DESC LIMIT 1`, [vid]);
}
// Page titles that can hold a person's name or details are replaced: a certificate's title is the trader's name, and the
// dashboard, reset checkout and account pages are about one signed-in person. Any title that looks like it holds an email is dropped.
const TITLE_FIXED = [[/^\/cert(\/|$)/, 'Certificate'], [/^\/app(\/|$)/, 'Dashboard'], [/^\/reset$/, 'Reset Checkout'], [/^\/checkout\/confirmed$/, 'Order Confirmed'],
  [/^\/(unsubscribe|staff-invite|verify-email|reset-password|finish-signup)$/, 'Account Page']];
function titleOf(path, t) {
  const fixed = TITLE_FIXED.find(([re]) => re.test(path)); if (fixed) return fixed[1];
  const s = str(t, 200); return s && !/[^\s@]+@[^\s@]+\.[^\s@]+/.test(s) ? s : null;
}
// who: { vid, day, place, ua, lang, screen, returning }; pg: pageOf(); extra: { referrer, title, status }
async function pageview(who, pg, extra) {
  const ch = channelOf({ query: pg.query, referrer: extra.referrer, site: pg.site });
  const g = who.place || {};
  const row = { host: pg.kind, path: pg.path, title: titleOf(pg.path, extra.title), status: extra.status === 404 ? 404 : 200 };
  return db.tx(async (c) => {
    const s = await openVisit(c, who.vid);
    const hitCols = [who.day, who.vid, null, row.host, row.path, row.title, ch.ref_host, ch.channel, ch.source, ch.medium, ch.campaign, ch.term, ch.content, g.country || null, g.region || null, g.city || null, who.lang, who.device, who.browser, who.os, who.screen, null, row.status];
    const insHit = (sid, entry) => { hitCols[2] = sid; hitCols[21] = entry; return c.q(`INSERT INTO wa_hits (day, vid, sid, host, path, title, ref_host, channel, source, medium, campaign, term, content, country, region, city, lang, device, browser, os, screen, entry, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`, hitCols); };
    if (s) {
      // the page before this one gets its time from the clock when neither a ping nor a leave reached us
      await c.q(`UPDATE wa_hits SET dur_ms = LEAST(${PING_MAX_MS}, GREATEST(0, (EXTRACT(EPOCH FROM (now() - at)) * 1000)::int))
        WHERE id = (SELECT id FROM wa_hits WHERE sid=$1 ORDER BY at DESC, id DESC LIMIT 1) AND dur_ms IS NULL`, [s.sid]);
      await insHit(s.sid, false);
      await c.q(`UPDATE wa_sessions SET last_at = now(), exit_path = $2, pages = pages + 1, bounce = false,
        dur_s = GREATEST(dur_s, EXTRACT(EPOCH FROM (now() - started_at))::int) WHERE sid=$1`, [s.sid, row.path]);
      return { sid: s.sid, entry: false };
    }
    const sid = sha(who.vid + '|' + Date.now() + '|' + crypto.randomBytes(8).toString('hex')).slice(0, 24);
    await c.q(`INSERT INTO wa_sessions (sid, vid, day, entry_path, exit_path, pages, dur_s, bounce, is_returning, host, ref_host, channel, source, medium, campaign, term, content, country, region, city, lang, device, browser, os, screen)
      VALUES ($1, $2, $3, $4, $4, 1, 0, true, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
    [sid, who.vid, who.day, row.path, !!who.returning, row.host, ch.ref_host, ch.channel, ch.source, ch.medium, ch.campaign, ch.term, ch.content, g.country || null, g.region || null, g.city || null, who.lang, who.device, who.browser, who.os, who.screen]);
    await insHit(sid, true);
    return { sid, entry: true };
  });
}
// ping and leave: time on the page (the visit's latest view of that path), and the visit's length and bounce
async function engaged(who, pg, ms) {
  const d = Math.max(0, Math.min(PING_MAX_MS, Math.round(Number(ms) || 0)));
  return db.tx(async (c) => {
    const s = await openVisit(c, who.vid); if (!s) return false;
    const hit = await c.one('SELECT id, at FROM wa_hits WHERE sid=$1 AND path=$2 ORDER BY at DESC, id DESC LIMIT 1', [s.sid, pg.path]);
    if (!hit) return false;
    await c.q('UPDATE wa_hits SET dur_ms = GREATEST(COALESCE(dur_ms, 0), $2) WHERE id=$1', [hit.id, d]);
    await c.q(`UPDATE wa_sessions SET last_at = now(), dur_s = GREATEST(dur_s, CEIL(EXTRACT(EPOCH FROM ($2::timestamptz - started_at)) + $3::numeric / 1000)::int),
      bounce = (pages <= 1 AND GREATEST(dur_s, CEIL(EXTRACT(EPOCH FROM ($2::timestamptz - started_at)) + $3::numeric / 1000)::int) < 10) WHERE sid=$1`, [s.sid, hit.at, d]);
    return true;
  });
}
// props: at most 8 short plain values; anything that looks like an email address is dropped
function cleanProps(p) {
  const out = {}; if (!p || typeof p !== 'object' || Array.isArray(p)) return out;
  for (const k of Object.keys(p).slice(0, 8)) {
    if (!/^[a-zA-Z][\w-]{0,29}$/.test(k)) continue; const v = p[k];
    if (typeof v === 'number' && isFinite(v)) out[k] = Math.round(v * 100) / 100;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') { const s = str(v, 100); if (s && !/[^\s@]+@[^\s@]+\.[^\s@]+/.test(s)) out[k] = s; }
  }
  return out;
}
async function event(who, pg, name, props, saltNow) {
  const p = cleanProps(props);
  // purchase: the order code is replaced by a hash with today's salt (it only stops a reload counting twice)
  if (name === 'purchase') { const o = str(props && props.o, 40); delete p.o; if (o) p.k = sha(saltNow + '|order|' + o).slice(0, 12); }
  if (name === 'outbound' && typeof p.host === 'string') p.host = p.host.toLowerCase().replace(/^www\./, '').slice(0, 100);
  return db.tx(async (c) => {
    const s = await openVisit(c, who.vid); const sid = s ? s.sid : null;
    if (sid && ONCE_PER_VISIT.has(name) && await c.one('SELECT 1 FROM wa_events WHERE sid=$1 AND name=$2 LIMIT 1', [sid, name])) return false;
    if (name === 'purchase' && p.k && await c.one("SELECT 1 FROM wa_events WHERE vid=$1 AND day=$3 AND name='purchase' AND props->>'k' = $2 LIMIT 1", [who.vid, p.k, who.day])) return false;
    await c.q('INSERT INTO wa_events (day, sid, vid, name, path, props) VALUES ($1, $2, $3, $4, $5, $6)', [who.day, sid, who.vid, name, pg.path, JSON.stringify(p)]);
    if (sid) await c.q('UPDATE wa_sessions SET last_at = now() WHERE sid=$1', [sid]);
    return true;
  });
}

// The visitor of one request: everything about the browser that is kept, and the id. The IP and user agent stop here.
async function whoOf(req, pg, b) {
  const { day, salt: s } = await salt();
  const ua = String(req.get('user-agent') || '').slice(0, 500); const ip = String(req.ip || req.socket.remoteAddress || '');
  return { day, salt: s, vid: vidOf(s, pg.site, ip, ua), place: geo.lookup(ip), device: deviceOf(ua), browser: browserOf(ua), os: osOf(ua),
    lang: langOf(b.l || String(req.get('accept-language') || '').split(',')[0]), screen: screenOf(b.w), returning: returningOf(req, day) };
}

// body from wa.js. Returns what was done (for tests), never throws for bad input.
async function collect(req, body) {
  if (skipReason(req)) return { skip: skipReason(req) };
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const n = str(b.n, 40);
  const pg = pageOf(req, b.u); if (!pg) return { skip: 'page' };
  if (n === 'pageview') { const who = await whoOf(req, pg, b); return pageview(who, pg, { referrer: str(b.r, 1000), title: b.t }); }
  if (n === 'ping' || n === 'leave') { const who = await whoOf(req, pg, b); return { ok: await engaged(who, pg, b.d) }; }
  if (NAME_RE.test(n)) { const who = await whoOf(req, pg, b); return { ok: await event(who, pg, n, b.p, who.salt) }; }
  return { skip: 'name' };
}

// The 404 hook: a page not found, asked for by a real browser (it sends Sec-Fetch-Dest: document, which scanners rarely do)
async function notFound(req) {
  if (skipReason(req)) return;
  if (String(req.get('sec-fetch-dest') || '') !== 'document') return;
  const proto = req.protocol || 'http';
  const pg = pageOf(req, proto + '://' + String(req.headers.host || '') + (req.originalUrl || req.url)); if (!pg) return;
  const who = await whoOf(req, pg, {});
  await pageview(who, pg, { referrer: String(req.get('referer') || '').slice(0, 1000), title: 'Page Not Found', status: 404 });
}

// ---------- rate limit (silent: the answer is 204 either way) ----------
const RL = new Map(); let rlMin = 0;
function allowed(req) {
  if (process.env.QA_NO_LIMIT === '1' && !isProd()) return true;
  const m = Math.floor(Date.now() / 60000); if (m !== rlMin) { RL.clear(); rlMin = m; }
  const k = String(req.ip || ''); const n = (RL.get(k) || 0) + 1; RL.set(k, n); return n <= 120;
}

// A small counting gate: run(fn) waits for one of n slots, handed straight to the next in line. With more than max waiting
// it answers gate.FULL at once without running fn.
function gate(n, max) {
  const g = { busy: 0, wait: [], dropped: 0 };
  g.run = (fn) => new Promise((ok, no) => {
    const go = () => { Promise.resolve().then(fn).then(ok, no).finally(() => { const nx = g.wait.shift(); if (nx) nx(); else g.busy--; }); };
    if (g.busy < n) { g.busy++; go(); } else if (g.wait.length >= max) { g.dropped++; ok(gate.FULL); } else g.wait.push(go);
  });
  return g;
}
gate.FULL = Symbol('full');
// At most 2 hits written at once (the pool has 10 connections), 400 waiting: a flood of beacons never takes the database from
// checkout and sign-in. Beyond that, hits are dropped (Q.dropped counts them).
const Q = gate(2, 400);
const queued = (fn) => Q.run(fn);

// ---------- rollup and prune ----------
// Session dims kept in wa_daily, with the wa_sessions expression (alias s) each one reads
const SESSION_DIMS = { channel: 's.channel', source: 's.source', medium: 's.medium', campaign: 's.campaign', referrer: 's.ref_host', term: 's.term', country: 's.country', region: 's.region', city: 's.city', lang: 's.lang', device: 's.device', browser: 's.browser', os: 's.os', screen: 's.screen', host: 's.host', entry: 's.entry_path', exit: 's.exit_path', newret: "CASE WHEN s.is_returning THEN 'returning' ELSE 'new' END" };
const UPSERT = 'ON CONFLICT (day, dim, key) DO UPDATE SET visitors = EXCLUDED.visitors, sessions = EXCLUDED.sessions, pageviews = EXCLUDED.pageviews, bounces = EXCLUDED.bounces, dur_s = EXCLUDED.dur_s, signups = EXCLUDED.signups, checkouts = EXCLUDED.checkouts, purchases = EXCLUDED.purchases';
// One day into wa_daily (safe to repeat). Region and city keys carry their country: 'US|California'.
async function rollupDay(day) {
  await db.tx(async (c) => {
    await c.q('DELETE FROM wa_daily WHERE day=$1', [day]);
    const conv = `LEFT JOIN (SELECT sid, count(*) FILTER (WHERE name='signup_start') su, count(*) FILTER (WHERE name='checkout_start') co, count(*) FILTER (WHERE name='purchase') pu FROM wa_events WHERE day=$1 AND sid IS NOT NULL GROUP BY sid) e ON e.sid = s.sid`;
    const agg = `count(DISTINCT s.vid), count(*), COALESCE(sum(s.pages), 0), count(*) FILTER (WHERE s.bounce), COALESCE(sum(s.dur_s), 0), COALESCE(sum(e.su), 0), COALESCE(sum(e.co), 0), COALESCE(sum(e.pu), 0)`;
    await c.q(`INSERT INTO wa_daily (day, dim, key, visitors, sessions, pageviews, bounces, dur_s, signups, checkouts, purchases) SELECT $1::date, '', '', ${agg} FROM wa_sessions s ${conv} WHERE s.day=$1 ${UPSERT}`, [day]);
    for (const [dim, col] of Object.entries(SESSION_DIMS)) {
      const key = dim === 'region' || dim === 'city' ? `COALESCE(s.country, '') || '|' || COALESCE(${col}, '')` : `COALESCE((${col})::text, '')`;
      await c.q(`INSERT INTO wa_daily (day, dim, key, visitors, sessions, pageviews, bounces, dur_s, signups, checkouts, purchases) SELECT $1::date, '${dim}', ${key}, ${agg} FROM wa_sessions s ${conv} WHERE s.day=$1 GROUP BY 3 ${UPSERT}`, [day]);
    }
    // pages: visitors, visits, views and time on page (seconds); pages not found: views
    await c.q(`INSERT INTO wa_daily (day, dim, key, visitors, sessions, pageviews, bounces, dur_s) SELECT $1::date, 'page', path, count(DISTINCT vid), count(DISTINCT sid), count(*), count(dur_ms), COALESCE(sum(dur_ms), 0) / 1000 FROM wa_hits WHERE day=$1 AND status=200 GROUP BY path ${UPSERT}`, [day]);
    await c.q(`INSERT INTO wa_daily (day, dim, key, visitors, sessions, pageviews) SELECT $1::date, 'notfound', path, count(DISTINCT vid), count(DISTINCT sid), count(*) FROM wa_hits WHERE day=$1 AND status=404 GROUP BY path ${UPSERT}`, [day]);
    await c.q(`INSERT INTO wa_daily (day, dim, key, visitors, sessions, pageviews) SELECT $1::date, 'event', name, count(DISTINCT vid), count(DISTINCT sid), count(*) FROM wa_events WHERE day=$1 GROUP BY name ${UPSERT}`, [day]);
  });
}
// Every finished day with raw rows and no rollup yet, oldest first, 40 at a time until none is left.
// still(): false stops early (the worker lost its lock or the server is stopping); the next run carries on.
async function rollup(still) {
  const today = etDay(); const done = [];
  for (;;) {
    const days = (await db.all(`SELECT d::text AS day FROM (SELECT DISTINCT day d FROM wa_sessions WHERE day < $1) x
      WHERE NOT EXISTS (SELECT 1 FROM wa_daily w WHERE w.day = x.d AND w.dim = '' AND w.key = '') ORDER BY d LIMIT 40`, [today])).map((r) => r.day);
    for (const d of days) { if (still && !(await still())) return { days: done, partial: true }; await rollupDay(d); done.push(d); }
    if (days.length < 40) return { days: done };
  }
}
// Raw rows after 90 days (only days already rolled up), rollups after 25 months
async function prune() {
  const out = { hits: 0, sessions: 0, events: 0, daily: 0 };
  const cut = `($1::date - ${RAW_DAYS})`; const today = etDay();
  const rolled = (t) => `day < ${cut} AND EXISTS (SELECT 1 FROM wa_daily w WHERE w.day = ${t}.day AND w.dim = '' AND w.key = '')`;
  let n;
  do { n = (await db.q(`DELETE FROM wa_hits WHERE id IN (SELECT id FROM wa_hits h WHERE ${rolled('h')} LIMIT 10000)`, [today])).rowCount; out.hits += n; } while (n === 10000);
  do { n = (await db.q(`DELETE FROM wa_events WHERE id IN (SELECT id FROM wa_events v WHERE ${rolled('v')} LIMIT 10000)`, [today])).rowCount; out.events += n; } while (n === 10000);
  do { n = (await db.q(`DELETE FROM wa_sessions WHERE sid IN (SELECT sid FROM wa_sessions s WHERE ${rolled('s')} LIMIT 10000)`, [today])).rowCount; out.sessions += n; } while (n === 10000);
  out.daily = (await db.q(`DELETE FROM wa_daily WHERE day < ($1::date - interval '${ROLLUP_MONTHS} months')::date`, [today])).rowCount;
  return out;
}

// ---------- worker ----------
const W = { timer: null, run: null, stopped: false, id: crypto.randomBytes(6).toString('hex') };
async function lock() {
  const r = await db.one(`INSERT INTO kv (k, v) VALUES ('wa.running', $1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()
    WHERE kv.v->>'id' = $2 OR kv.updated_at < now() - interval '10 minutes' RETURNING k`, [JSON.stringify({ id: W.id, at: new Date().toISOString(), pid: process.pid }), W.id]);
  return !!r;
}
const unlock = () => db.q("DELETE FROM kv WHERE k='wa.running' AND v->>'id' = $1", [W.id]).catch(() => {});
async function step(name, fn) { try { return await fn(); } catch (e) { console.error('[wa] ' + name + ':', e && e.message); db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', ['wa.' + name, String((e && e.message) || e).slice(0, 500)]).catch(() => {}); return null; } }
async function tick() {
  if (W.stopped || !(await lock())) return;
  try {
    // today's salt replaces yesterday's within a minute of ET midnight, even with no visitors
    await step('salt', () => salt());
    const now = etParts(); const st = ((await db.one("SELECT v FROM kv WHERE k='wa.nightly'")) || {}).v || {};
    if (now.hour >= 3 && st.day !== now.day) {
      const r = await step('rollup', () => rollup(async () => !W.stopped && (await lock()))); if (W.stopped || !(await lock())) return;
      const p = r && !r.partial ? await step('prune', () => prune()) : null;
      if (r && p) await db.q("INSERT INTO kv (k, v) VALUES ('wa.nightly', $1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()", [JSON.stringify({ day: now.day, at: new Date().toISOString(), rolled: r.days.length, pruned: p })]);
    }
  } finally { await unlock(); }
}
// WA_WORKER=off keeps the worker from running (tests that call the steps by hand)
function start() {
  if (W.timer || process.env.WA_WORKER === 'off') return; W.stopped = false;
  setTimeout(() => { geo.warm().catch(() => {}); }, 5000).unref();
  const go = () => { if (W.run || W.stopped) return; W.run = tick().catch((e) => console.error('[wa] worker', e && e.message)).finally(() => { W.run = null; }); };
  W.timer = setInterval(go, 60000); W.timer.unref(); setTimeout(go, 25000).unref();
}
async function stop() { W.stopped = true; if (W.timer) clearInterval(W.timer); W.timer = null; if (W.run) await W.run; await unlock(); }

// ---------- mounting ----------
// Pages that are not 200 carry <meta name="fs-wa" content="off"> so wa.js does not count them as views (the 404 hook does).
const OFF = '<meta name="fs-wa" content="off">';
function pageHook(req, res, next) {
  if (req.method !== 'GET' || /^\/(api|static|v)\//.test(req.path)) return next();
  const send = res.send;
  res.send = function (body) { if (res.statusCode !== 200 && typeof body === 'string' && /^\s*<!doctype html/i.test(body) && !body.includes(OFF)) body = body.replace(/<head([^>]*)>/i, (h) => h + OFF); return send.call(this, body); };
  res.on('finish', () => {
    if (res.statusCode !== 404 || !/text\/html/i.test(String(res.getHeader('content-type') || ''))) return;
    if (!allowed(req)) return;
    queued(() => notFound(req)).catch((e) => console.error('[wa] 404', e && e.message));
  });
  next();
}

// app: the Express app. Must run after sign-in is read (staff are not counted) and before index.js mounts the trader router at
// /api (which signs in every /api path) and the /api/admin router. The body parser is set up in index.js before the global one.
function mount(app, { h }) {
  app.use(pageHook);
  app.post('/api/wa/e', (req, res) => {
    res.status(204).end();
    if (!allowed(req)) return;
    const body = req.body; queued(() => collect(req, body)).catch((e) => console.error('[wa] collect', e && e.message));
  });
  app.use('/api/admin/wa', auth.needStaff, require('./wa').router(h));
}

module.exports = { Q, gate, mount, start, stop, collect, notFound, salt, channelOf, pageOf, isBot, deviceOf, browserOf, osOf, screenOf, langOf, rollup, rollupDay, prune, tick, SESSION_DIMS, RAW_DAYS, etDay };
