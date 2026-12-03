// Google Search Console in Back Office > Analytics > SEO: what people search to find the site, clicks, impressions,
// click rate and average position, by query, page, country and device, plus the sitemap status.
// Signs in as a Google service account (its JSON key is saved in Settings > Integrations > Google Search Console);
// that account must be added as a user of the Search Console property.
const crypto = require('crypto');
const I = require('./integrations');

const SCOPE = 'https://www.googleapis.com/auth/webmasters';
const b64u = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
// Errors reach the board with their own message and status (HttpError), never a generic 500
const err = (m, status) => new (require('./util').HttpError)(status || 502, m);
// fetch that turns "no answer" (no network, DNS, timeout) into a clear message and records Search Console as failing
const reach = async (url, opt) => { try { return await fetch(url, opt); } catch (e) { const why = (e && e.cause && e.cause.code) || (e && e.name === 'TimeoutError' ? 'timed out' : (e && e.message) || 'no answer'); I.seen('searchconsole', false, `Could not reach Google (${why})`); const x = err("Can't reach Google Search Console right now. Search numbers come back by themselves once Google answers.", 502); x.unreachable = true; throw x; } };

function keyOf(c) {
  let k; try { k = JSON.parse(String(c.serviceKey || '').trim()); } catch (e) { throw err('The service account key is not valid JSON. Paste the whole contents of the .json key file.', 400); }
  if (!k.client_email || !k.private_key) throw err('The key file is missing client_email or private_key. Download a new JSON key for the service account.', 400);
  return k;
}
let tok = null;
async function token(c) {
  const k = keyOf(c); if (tok && tok.who === k.client_email && tok.until > Date.now() + 60000) return tok.t;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({ iss: k.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  let sig; try { sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(k.private_key); } catch (e) { throw err('The private key in the service account file could not be read. Download a new JSON key.', 400); }
  const r = await reach('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64u(sig) }).toString(), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw err('Google did not accept the service account key (' + (j.error_description || j.error || r.status) + ').');
  tok = { who: k.client_email, t: j.access_token, until: Date.now() + (j.expires_in || 3600) * 1000 }; return tok.t;
}
const site = (c) => String(c.property || '').trim() || 'sc-domain:fundedsky.com';
async function call(c, method, path, body) {
  const r = await reach('https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(site(c)) + path, { method, headers: { Authorization: 'Bearer ' + (await token(c)), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = (j.error && j.error.message) || 'Search Console error ' + r.status;
    if (r.status === 403) throw err(`The service account can't see ${site(c)}. In Search Console, open Settings > Users and permissions and add ${(keyOf(c)).client_email} as a user.`, 403);
    if (r.status === 404) throw err(`Search Console has no property named ${site(c)}. Use the name exactly as Search Console shows it (sc-domain:fundedsky.com for a domain property).`, 404);
    throw err(m);
  }
  return j;
}
const day = (d) => new Date(d).toISOString().slice(0, 10);
const query = (c, a, b, dims, limit) => call(c, 'POST', '/searchAnalytics/query', { startDate: a, endDate: b, dimensions: dims, rowLimit: limit || 1000, dataState: 'all' }).then((j) => j.rows || []);
const sum = (rows) => { const cl = rows.reduce((x, r) => x + r.clicks, 0), im = rows.reduce((x, r) => x + r.impressions, 0); const pos = im ? rows.reduce((x, r) => x + r.position * r.impressions, 0) / im : null; return { clicks: cl, impressions: im, ctr: im ? cl / im : 0, position: pos }; };

let cache = null, at = 0, key = '';
async function report(days) {
  const c = await I.cfg('searchconsole'); if (!c || !c.serviceKey) return { ready: false };
  days = [7, 28, 90].includes(+days) ? +days : 28;
  const k = days + '|' + site(c); if (cache && key === k && Date.now() - at < 30 * 60000) return cache;
  const end = new Date(Date.now() - 864e5), start = new Date(end - (days - 1) * 864e5), pend = new Date(start - 864e5), pstart = new Date(pend - (days - 1) * 864e5);
  const [byDay, prev, queries, pages, countries, devices, maps] = await Promise.all([
    query(c, day(start), day(end), ['date']), query(c, day(pstart), day(pend), ['date']),
    query(c, day(start), day(end), ['query'], 50), query(c, day(start), day(end), ['page'], 25),
    query(c, day(start), day(end), ['country'], 10), query(c, day(start), day(end), ['device'], 5),
    call(c, 'GET', '/sitemaps').then((j) => j.sitemap || []).catch(() => [])
  ]).catch((e) => { if (e && e.unreachable) return [e]; if (e && e.status !== 502) I.seen('searchconsole', false, e.message); throw e; });
  // Google did not answer (no network, DNS, timeout): a known state, not a failed request, so the board gets 200 with failed + the message
  if (byDay instanceof Error) return { ready: true, failed: true, unreachable: true, msg: byDay.message };
  const row = (r) => ({ key: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });
  cache = { ready: true, at: new Date().toISOString(), property: site(c), days, from: day(start), to: day(end), total: sum(byDay), prev: sum(prev),
    byDay: byDay.map((r) => ({ d: r.keys[0], clicks: r.clicks, impressions: r.impressions })), queries: queries.map(row), pages: pages.map(row), countries: countries.map(row), devices: devices.map(row),
    sitemaps: maps.map((m) => ({ path: m.path, submitted: m.lastSubmitted, downloaded: m.lastDownloaded, pending: !!m.isPending, errors: +m.errors || 0, warnings: +m.warnings || 0, urls: ((m.contents || [])[0] || {}).submitted })) };
  at = Date.now(); key = k; I.seen('searchconsole', true); return cache;
}
// Tell Google about the sitemap (needs the service account to have Full permission in Search Console)
async function submitSitemap(origin) {
  const c = await I.cfg('searchconsole'); if (!c || !c.serviceKey) throw err('Connect Google Search Console first.', 400);
  const url = origin.replace(/^http:/, 'https:').replace(/\/$/, '') + '/sitemap.xml';
  await call(c, 'PUT', '/sitemaps/' + encodeURIComponent(url)); cache = null; return url;
}
async function test(c) { tok = null; const k = keyOf(c); await call(c, 'GET', ''); return `Connected to ${site(c)} as ${k.client_email}`; }

module.exports = { report, submitSitemap, test };
