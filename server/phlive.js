// Live visitors and today's traffic, read back from PostHog for the Analytics board.
// Needs the PostHog personal API key (query:read) and project ID from Settings > Integrations > PostHog.
// PostHog limits the query API per key, so results are cached and shared by everyone looking:
// the live part for 15 seconds, today's totals for 5 minutes.
const I = require('./integrations');

const apiHost = (h) => String(h || 'https://us.i.posthog.com').replace(/\/$/, '').replace('.i.posthog.com', '.posthog.com');
async function conf() { const c = await I.cfg('posthog'); return c && c.personalKey && /^\d+$/.test(String(c.projectId || '').trim()) ? c : null; }

// Errors go back to the board as a clear message with 502 (PostHog unreachable or refusing) or 429 (rate limited), never a generic 500,
// and every real call records whether PostHog answered, so Health, Settings and the top-bar badge show it failing (I.seen)
const { HttpError } = require('./util');
async function hogql(c, query) {
  let r;
  try { r = await fetch(`${apiHost(c.host)}/api/projects/${String(c.projectId).trim()}/query/`, { method: 'POST', headers: { Authorization: 'Bearer ' + c.personalKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: { kind: 'HogQLQuery', query }, name: 'fundedsky-backoffice' }), signal: AbortSignal.timeout(20000) }); }
  catch (e) { const why = (e && e.cause && e.cause.code) || (e && e.name === 'TimeoutError' ? 'timed out' : (e && e.message) || 'no answer'); I.seen('posthog', false, `Could not reach PostHog (${why})`); throw new HttpError(502, "Can't reach PostHog right now, so live numbers are unavailable. They come back by themselves once PostHog answers."); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const msg = r.status === 401 || r.status === 403 ? 'PostHog rejected the personal API key. It needs the Query Read permission for this project.' : r.status === 429 ? 'PostHog is limiting requests right now. Live data comes back in a minute.' : (j.detail || 'PostHog query failed (' + r.status + ')'); if (r.status !== 429) I.seen('posthog', false, msg); throw new HttpError(r.status === 429 ? 429 : 502, msg); }
  I.seen('posthog', true); return j.results || [];
}

// Midnight Eastern Time today, as the UTC time PostHog stores
function etMidnightUtc() { const now = new Date(); const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' })); const off = now - et; const m = new Date(et); m.setHours(0, 0, 0, 0); return new Date(m.getTime() + off).toISOString().replace('T', ' ').slice(0, 19); }
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
// Where a visitor came from. A click from one of our own pages to another is not a source, so then the visitor's first-ever source is used.
const own = (d) => /(^|\.)fundedsky\.com$/i.test(String(d || '')) || /\.railway\.app$/i.test(String(d || ''));
const source = (ref, utm, iref, iutm) => { if (utm) return utm; if (ref && ref !== '$direct' && !own(ref)) return ref.replace(/^www\./, ''); if (iutm) return iutm; if (iref && iref !== '$direct' && !own(iref)) return iref.replace(/^www\./, ''); return 'Direct'; };

let liveC = null, liveAt = 0, liveP = null, dayC = null, dayAt = 0, dayP = null;

async function liveNow(c) {
  const [rows, mins, feed] = await Promise.all([
    // everyone with an event in the last 5 minutes: where they are now and where they came from
    hogql(c, `SELECT distinct_id, max(timestamp) AS last, min(timestamp) AS first, argMax(properties.$pathname, timestamp) AS path, argMax(properties.$host, timestamp) AS host,
      argMin(properties.$referring_domain, timestamp) AS ref, argMin(properties.utm_source, timestamp) AS utm, argMax(properties.$geoip_country_name, timestamp) AS country, argMax(properties.$geoip_country_code, timestamp) AS cc,
      argMax(properties.$geoip_city_name, timestamp) AS city, argMax(properties.$device_type, timestamp) AS device, argMax(properties.$browser, timestamp) AS browser, countIf(event = '$pageview') AS views, count() AS events,
      argMax(person.properties.email, timestamp) AS email, argMax(person.properties.$initial_referring_domain, timestamp) AS iref, argMax(person.properties.$initial_utm_source, timestamp) AS iutm
      FROM events WHERE timestamp > now() - INTERVAL 5 MINUTE AND event NOT IN ('$feature_flag_called', '$web_vitals') GROUP BY distinct_id ORDER BY last DESC LIMIT 60`),
    // visitors per minute, last 30 minutes
    hogql(c, `SELECT toStartOfMinute(timestamp) AS m, count(DISTINCT distinct_id) FROM events WHERE timestamp > now() - INTERVAL 30 MINUTE GROUP BY m ORDER BY m`),
    // what people are doing: page views, clicks and our own events, newest first
    hogql(c, `SELECT event, timestamp, distinct_id, properties.$pathname, properties.$geoip_country_code, properties.$el_text, properties.$event_type
      FROM events WHERE timestamp > now() - INTERVAL 30 MINUTE AND event NOT IN ('$feature_flag_called', '$web_vitals', '$pageleave', '$set', '$identify', '$groupidentify')
      ORDER BY timestamp DESC LIMIT 40`).catch(() => [])
  ]);
  const visitors = rows.map((r) => ({ id: String(r[0]).slice(0, 12), last: r[1], first: r[2], path: r[3] || '/', site: r[4] || '', source: source(r[5], r[6], r[15], r[16]), country: r[7] || '', cc: r[8] || '', city: r[9] || '', device: r[10] || '', browser: r[11] || '', views: r[12], events: r[13], email: r[14] || '' }));
  return { at: new Date().toISOString(), online: visitors.length, visitors,
    minutes: mins.map((r) => ({ m: r[0], n: r[1] })),
    feed: feed.map((r) => ({ ev: r[0], at: r[1], id: String(r[2]).slice(0, 12), path: r[3] || '', cc: r[4] || '', text: r[5] ? String(r[5]).slice(0, 60) : '', kind: r[6] || '' })) };
}

async function today(c) {
  const since = etMidnightUtc(); const W = `timestamp >= toDateTime('${since}') AND event = '$pageview'`;
  const [tot, pages, srcs, countries, devices, hours] = await Promise.all([
    hogql(c, `SELECT count(DISTINCT distinct_id), count(), count(DISTINCT properties.$session_id) FROM events WHERE ${W}`),
    hogql(c, `SELECT properties.$pathname AS p, count() AS n, count(DISTINCT distinct_id) FROM events WHERE ${W} GROUP BY p ORDER BY n DESC LIMIT 10`),
    hogql(c, `SELECT coalesce(nullIf(properties.utm_source, ''), nullIf(properties.$referring_domain, '$direct'), 'Direct') AS s, count(DISTINCT distinct_id) AS n FROM events WHERE ${W} GROUP BY s ORDER BY n DESC LIMIT 8`),
    hogql(c, `SELECT properties.$geoip_country_name AS c, count(DISTINCT distinct_id) AS n FROM events WHERE ${W} GROUP BY c ORDER BY n DESC LIMIT 8`),
    hogql(c, `SELECT properties.$device_type AS d, count(DISTINCT distinct_id) AS n FROM events WHERE ${W} GROUP BY d ORDER BY n DESC LIMIT 4`),
    hogql(c, `SELECT toHour(toTimeZone(timestamp, 'America/New_York')) AS h, count(DISTINCT distinct_id) FROM events WHERE ${W} GROUP BY h ORDER BY h`)
  ]);
  const t = tot[0] || [0, 0, 0];
  return { at: new Date().toISOString(), visitors: t[0], pageviews: t[1], sessions: t[2],
    pages: pages.map((r) => ({ path: r[0] || '/', views: r[1], visitors: r[2] })), sources: srcs.map((r) => ({ name: String(r[0]).replace(/^www\./, ''), n: r[1] })),
    countries: countries.map((r) => ({ name: r[0] || 'Unknown', n: r[1] })), devices: devices.map((r) => ({ name: r[0] || 'Unknown', n: r[1] })), hours: hours.map((r) => ({ h: r[0], n: r[1] })) };
}

// One shared, cached answer; a request that arrives while PostHog is being asked waits for that answer
async function get() {
  const c = await conf(); if (!c) return { ready: false };
  const now = Date.now();
  if (!liveC || now - liveAt > 15000) { liveP = liveP || liveNow(c).then((x) => { liveC = x; liveAt = Date.now(); return x; }).finally(() => { liveP = null; }); if (!liveC) await liveP; else liveP.catch(() => {}); }
  if (!dayC || now - dayAt > 300000) { dayP = dayP || today(c).then((x) => { dayC = x; dayAt = Date.now(); return x; }).finally(() => { dayP = null; }); if (!dayC) await dayP; else dayP.catch(() => {}); }
  return { ready: true, live: liveC, today: dayC };
}
async function test(c) { await hogql(c, 'SELECT count() FROM events WHERE timestamp > now() - INTERVAL 1 DAY'); }

module.exports = { get, test, apiHost, host };
