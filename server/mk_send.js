// Marketing board: sending sales and sign-ups to the ad platforms (docs/plans/marketing-board.md, sections 2.4 and 2.5, lane C).
//
// Flow: mk_track's worker calls enqueue(eventIds) after syncLedger, then drain(). enqueue writes one mk_outbox row per platform
// and event (UNIQUE (platform, event_id), so a repeat does nothing). drain sends what is due, with backoff, and marks rows dead
// after the last retry or once the platform's window has passed.
//
// Privacy (section 2.5):
//   - A person's event goes to a platform only if they accepted analytics cookies (consent a1), never withdrew, and (with
//     requireTouch) arrived from that platform within windowDays before the event. Otherwise the row is 'skipped' with the reason.
//   - The payload stored in mk_outbox holds hashed identifiers, click ids and the order value only. IP address and user agent
//     are read from the user's latest sessions row at send time and never stored. Keys come from integrations.cfg() at call
//     time and are never stored, returned or logged (errors are scrubbed of key values). Payloads are purged after 30 days.
//   - Never KYC, date of birth or ID data. Test users (*.fundedsky.test), test-card and no-charge orders are never sent.
//   - Master switch (settings.tracking, mk_track): while it is off, enqueue writes nothing, drain sends nothing (rows already
//     queued wait, and go dead once past the platform's window) and Retry is refused. Events from that time are never queued.
//
// API versions and formats, from the official docs below. VERSIONS was checked against them on Dec 1 2026. A live
// Test Connection (Settings › Integrations) on each platform is still required before sending is turned on. The pages:
//   Meta Conversions API      https://developers.facebook.com/docs/marketing-api/conversions-api/parameters
//                             https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/customer-information-parameters
//                             https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/fbp-and-fbc
//                             https://developers.facebook.com/docs/graph-api/changelog (version list)
//   Google Ads API            https://developers.google.com/google-ads/api/docs/conversions/upload-clicks
//                             https://developers.google.com/google-ads/api/docs/conversions/enhanced-conversions/leads
//                             https://developers.google.com/google-ads/api/docs/conversions/upload-adjustments
//                             https://developers.google.com/google-ads/api/docs/sunset-dates (version list)
//   TikTok Events API 2.0     https://business-api.tiktok.com/portal/docs?id=1771100865818625
//   X Conversions API         https://developer.x.com/en/docs/x-ads-api/measurement/web-conversions/conversion-api
//                             https://developer.x.com/en/docs/x-ads-api/versioning
'use strict';
const crypto = require('crypto');
const db = require('./db');

// Checked Dec 1 2026 (see above). A sunset version fails every send and pull with an error on the Sync tab: move up when warned.
const VERSIONS = {
  meta: 'v26.0',     // Graph/Marketing API v26.0 released 2026-07-29 (v24.0 expired 2026-10-06). Checked 2026-12-01: developers.facebook.com/docs/graph-api/changelog/versions
  google: 'v26',     // Google Ads API v26 released 2026-10-14; each major lives about a year. Checked 2026-12-01: developers.google.com/google-ads/api/docs/release-notes
  tiktok: 'v1.3',    // TikTok Business API, /open_api/v1.3/event/track/ (checked 2026-12-01)
  x: '12',           // X Ads API v12, /12/measurement/conversions/:pixel_id (checked 2026-12-01: docs.x.com/x-ads-api/measurement/web-conversions)
};

// provider: the Settings › Integrations id. windowDays: how old an event the platform still accepts.
const PLATFORMS = {
  meta: { id: 'meta', name: 'Meta', provider: 'meta_capi', windowDays: 7, events: { purchase: 'Purchase', signup: 'CompleteRegistration' } },
  google: { id: 'google', name: 'Google Ads', provider: 'google_ads', windowDays: 90, events: { purchase: 'purchaseAction', signup: 'signupAction' } },
  tiktok: { id: 'tiktok', name: 'TikTok', provider: 'tiktok_events', windowDays: 7, events: { purchase: 'CompletePayment', signup: 'CompleteRegistration' } },
  x: { id: 'x', name: 'X', provider: 'x_conversions', windowDays: 7, events: { purchase: 'purchaseEventId', signup: 'signupEventId' } },
};
const BY_PROVIDER = Object.fromEntries(Object.values(PLATFORMS).map((p) => [p.provider, p.id]));
// Retry delays after the 1st..6th failure; the 7th failure is final (dead)
const BACKOFF_MIN = [1, 5, 30, 120, 720, 1440];
const DAY = 86400000;
const PURGE_DAYS = 30;

// §2.1 defaults, used when mk_track has no settings() yet
const DEFAULTS = {
  tracking: false,
  send: { meta: { purchase: true, signup: true }, google: { purchase: true, signup: true }, tiktok: { purchase: true, signup: true }, x: { purchase: true, signup: true } },
  requireTouch: true, windowDays: 28, lookbackDays: 90, halfLifeDays: 7, breakEvenRoas: 1, targetCac: null,
};
function merge(v) {
  const o = Object.assign({}, DEFAULTS, v || {}); const send = {};
  for (const p of Object.keys(PLATFORMS)) send[p] = Object.assign({}, DEFAULTS.send[p], ((v || {}).send || {})[p] || {});
  o.send = send; o.tracking = o.tracking === true; return o;
}
async function settings() {
  try { const t = require('./mk_track'); if (typeof t.settings === 'function') return merge(await t.settings()); } catch (e) { /* fall back to kv */ }
  const r = await db.one("SELECT v FROM kv WHERE k='mk.settings'"); return merge(r && r.v);
}

// ---------- normalising and hashing (pure) ----------
const sha = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
const US_CA = /^(us|usa|united states|united states of america|ca|canada)$/i;
// norm('email', v, platform) / norm('phone', v, platform, country). Returns '' when the value can't be normalised safely.
//   email: trimmed and lowercased; for Google only, dots removed before @gmail.com / @googlemail.com.
//   phone: E.164. Meta hashes the digits only (country code, no '+'); Google, TikTok and X hash '+' and the digits.
//          A number without a '+' gets a country code only for a 10-digit US or Canada number; otherwise it is left out.
function norm(kind, v, platform, country) {
  let s = String(v == null ? '' : v).trim();
  if (kind === 'email') {
    s = s.toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return '';
    if (platform === 'google') { const [l, d] = s.split('@'); if (d === 'gmail.com' || d === 'googlemail.com') s = l.replace(/\./g, '') + '@' + d; }
    return s;
  }
  if (kind === 'phone') {
    const plus = s.startsWith('+') || s.startsWith('00'); let d = s.replace(/\D/g, ''); if (s.startsWith('00')) d = d.slice(2);
    if (!plus) { if (d.length === 10 && US_CA.test(String(country || '').trim())) d = '1' + d; else if (!(d.length === 11 && d[0] === '1' && US_CA.test(String(country || '').trim()))) return ''; }
    if (d.length < 8 || d.length > 15 || d[0] === '0') return '';
    return platform === 'meta' ? d : '+' + d;
  }
  return s;
}
const hashEmail = (email, platform) => { const n = norm('email', email, platform); return n ? sha(n) : null; };
const hashPhone = (phone, platform, country) => { const n = norm('phone', phone, platform, country); return n ? sha(n) : null; };

// ---------- payloads (pure) ----------
// Event id = fs_<kind>_<order code | user tid>: the platform's dedupe key and mk_outbox's UNIQUE (platform, event_id)
const eventIdOf = (ev) => 'fs_' + ev.kind + '_' + (ev.kind === 'signup' ? ev.tid : ev.order_code);
const ms = (d) => new Date(d).getTime();
const gTime = (d) => new Date(d).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '+00:00');
const money = (n) => Math.round(Number(n) * 100) / 100;

// The consent rules (section 2.5 rule 4). person.visitors: [{vid, consent, withdrawn_at}], person.touches: [{vid, platform, at,
// click_id, click_kind}]. Returns { skip } or { touch } (the latest touch from that platform in the window, if any).
function consentFor(platform, ev, person, opts) {
  const vis = person.visitors || [];
  if (!vis.length) return { skip: 'No cookie consent on record for this person.' };
  if (vis.some((v) => v.withdrawn_at || v.consent !== 'a1')) return { skip: 'This person withdrew cookie consent.' };
  const okVid = new Set(vis.map((v) => v.vid));
  const at = ms(ev.at); const from = at - (opts.windowDays || 28) * DAY;
  const t = (person.touches || []).filter((x) => x.platform === platform && okVid.has(x.vid) && ms(x.at) <= at && ms(x.at) >= from)
    .sort((a, b) => ms(b.at) - ms(a.at));
  const withClick = t.find((x) => x.click_id);
  const touch = withClick || t[0] || null;
  if (!touch && opts.requireTouch !== false) return { skip: `No ${PLATFORMS[platform].name} visit in the ${opts.windowDays || 28} days before this ${ev.kind === 'signup' ? 'sign-up' : 'sale'}.` };
  return { touch };
}

// buildPayload(platform, event, person, opts) -> { eventId, kind, payload } or { eventId, kind, skip }
//   event:  { kind, id, tid, order_code, amount, at, currency, sourceUrl, purchaseAmount, netAfter }
//           (purchaseAmount and netAfter only for a Google refund or chargeback: the sale and what is left of it after this event)
//   person: { tid, email, phone, country, visitors, touches, test }
//   opts:   { now, windowDays, requireTouch }
// The payload is what mk_outbox keeps: hashed identifiers, click ids and the value. Keys, account ids, IP and user agent are
// added by finalize() at send time.
function buildPayload(platform, ev, person, opts = {}) {
  const P = PLATFORMS[platform]; if (!P) throw new Error('Unknown platform ' + platform);
  const now = opts.now != null ? ms(opts.now) : Date.now();
  const eventId = eventIdOf(ev); const out = (o) => Object.assign({ eventId, kind: ev.kind }, o);
  if (person && person.test) return out({ skip: 'Test account or test payment: not sent.' });
  if (now - ms(ev.at) > P.windowDays * DAY) return out({ skip: `Older than ${P.name}'s ${P.windowDays}-day window.` });
  // Refunds and chargebacks: Google only, as a retraction (nothing left) or a restatement (part refund). No personal data.
  if (ev.kind === 'refund' || ev.kind === 'chargeback') {
    if (platform !== 'google') return out({ skip: `Refunds and chargebacks are not sent to ${P.name}.` });
    const left = money(ev.netAfter);
    const adj = { adjustmentType: left > 0.004 ? 'RESTATEMENT' : 'RETRACTION', adjustmentDateTime: gTime(ev.at), orderId: ev.order_code };
    if (adj.adjustmentType === 'RESTATEMENT') adj.restatementValue = { adjustedValue: left, currencyCode: ev.currency || 'USD' };
    return out({ payload: { adjustment: adj } });
  }
  if (ev.kind !== 'purchase' && ev.kind !== 'signup') return out({ skip: `${ev.kind} events are not sent.` });
  const c = consentFor(platform, ev, person || {}, opts); if (c.skip) return out({ skip: c.skip });
  const t = c.touch; const em = hashEmail(person.email, platform); const ph = hashPhone(person.phone, platform, person.country);
  const ext = person.tid ? sha(String(person.tid)) : null; const buy = ev.kind === 'purchase'; const value = buy ? money(ev.amount) : undefined;
  const cur = ev.currency || 'USD';
  if (platform === 'meta') {
    const ud = {}; if (em) ud.em = [em]; if (ph) ud.ph = [ph]; if (ext) ud.external_id = [ext];
    if (t && t.click_kind === 'fbclid' && t.click_id) ud.fbc = 'fb.1.' + ms(t.at) + '.' + t.click_id;
    const e = { event_name: P.events[ev.kind], event_time: Math.floor(ms(ev.at) / 1000), event_id: eventId, action_source: 'website', event_source_url: ev.sourceUrl || undefined, user_data: ud };
    if (buy) e.custom_data = { currency: cur, value, order_id: ev.order_code };
    return out({ payload: { data: [e] } });
  }
  if (platform === 'google') {
    const cv = { conversionDateTime: gTime(ev.at), orderId: buy ? ev.order_code : eventId, consent: { adUserData: 'GRANTED' } };
    if (buy) { cv.conversionValue = value; cv.currencyCode = cur; }
    if (t && ['gclid', 'gbraid', 'wbraid'].includes(t.click_kind) && t.click_id) cv[t.click_kind] = t.click_id;
    const ids = []; if (em) ids.push({ hashedEmail: em, userIdentifierSource: 'FIRST_PARTY' }); if (ph) ids.push({ hashedPhoneNumber: ph, userIdentifierSource: 'FIRST_PARTY' });
    if (ids.length) cv.userIdentifiers = ids;
    if (!cv.gclid && !cv.gbraid && !cv.wbraid && !ids.length) return out({ skip: 'No Google click id, email or phone to match on.' });
    return out({ payload: { action: ev.kind, conversion: cv } });
  }
  if (platform === 'tiktok') {
    const user = {}; if (em) user.email = em; if (ph) user.phone = ph; if (ext) user.external_id = ext;
    if (t && t.click_kind === 'ttclid' && t.click_id) user.ttclid = t.click_id;
    const e = { event: P.events[ev.kind], event_time: Math.floor(ms(ev.at) / 1000), event_id: eventId, user, page: ev.sourceUrl ? { url: ev.sourceUrl } : undefined };
    if (buy) e.properties = { currency: cur, value, order_id: ev.order_code, content_type: 'product' };
    return out({ payload: { data: [e] } });
  }
  // x
  const identifiers = [];
  if (t && t.click_kind === 'twclid' && t.click_id) identifiers.push({ twclid: t.click_id });
  if (em) identifiers.push({ hashed_email: em }); if (ph) identifiers.push({ hashed_phone_number: ph });
  if (!identifiers.length) return out({ skip: 'No X click id, email or phone to match on.' });
  const cv = { conversion_time: new Date(ms(ev.at)).toISOString(), conversion_id: eventId, identifiers, action: ev.kind };
  if (buy) { cv.value = value; cv.price_currency = cur; cv.number_items = 1; }
  return out({ payload: { conversion: cv } });
}

// ---------- transport ----------
// Production (NODE_ENV=production or on Railway): real fetch to the platform, always. MK_TRANSPORT and MK_STUB_BASE are ignored.
// Anywhere else nothing reaches an ad platform: MK_STUB_BASE=http://127.0.0.1:<port> sends every call to a local stand-in
// (path /<platform host>/<path>); otherwise MK_TRANSPORT=mock (the default) answers success and mock-fail answers an error.
const isProd = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const transport = {
  mode() { if (isProd()) return 'live'; if (process.env.MK_STUB_BASE) return 'stub'; return process.env.MK_TRANSPORT === 'mock-fail' ? 'mock-fail' : 'mock'; },
  // req: { platform, op: 'send'|'token'|'test'|'spend', method, url, headers, body (string) } -> { status, json }
  async request(req) {
    const mode = transport.mode();
    if (mode === 'mock') return { status: 200, json: mockAnswer(req) };
    if (mode === 'mock-fail') return { status: 500, json: { error: { message: 'Mock failure (MK_TRANSPORT=mock-fail)' } } };
    let url = req.url;
    if (mode === 'stub') { const u = new URL(req.url); url = String(process.env.MK_STUB_BASE).replace(/\/$/, '') + '/' + u.host + u.pathname + u.search; }
    const r = await fetch(url, { method: req.method || 'GET', headers: req.headers, body: req.body, signal: AbortSignal.timeout(20000) });
    const text = await r.text(); let json = {}; try { json = text ? JSON.parse(text) : {}; } catch (e) { json = { raw: text.slice(0, 200) }; }
    return { status: r.status, json };
  },
};
function mockAnswer(req) {
  if (req.op === 'token') return { access_token: 'mock', expires_in: 3600 };
  if (req.op === 'spend') return require('./mk_spend').mockSpend(req);
  if (req.platform === 'meta') return { events_received: 1, id: 'mock', name: 'Mock pixel' };
  if (req.platform === 'google') return { results: [{}] };
  if (req.platform === 'tiktok') return { code: 0, message: 'OK', data: { pixels: [{}] } };
  return { data: { conversions_processed: 1, id: 'mock' }, request: {} };
}

// Removes every key value of the integration from a message before it is stored or shown
function scrub(msg, cfg) {
  let s = String(msg || '').slice(0, 1000);
  for (const v of Object.values(cfg || {})) if (v && String(v).length >= 6) s = s.split(String(v)).join('•••');
  return s.slice(0, 300);
}

// X: OAuth 1.0a (HMAC-SHA1) header. A JSON body is not part of the signature, only the query string.
const pct = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
function oauth1(method, url, c) {
  const u = new URL(url); const o = { oauth_consumer_key: c.consumerKey, oauth_nonce: crypto.randomBytes(16).toString('hex'), oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_token: c.accessToken, oauth_version: '1.0' };
  const all = [...Object.entries(o), ...u.searchParams.entries()].map(([k, v]) => [pct(k), pct(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  const base = [method.toUpperCase(), pct(u.origin + u.pathname), pct(all.map(([k, v]) => k + '=' + v).join('&'))].join('&');
  o.oauth_signature = crypto.createHmac('sha1', pct(c.consumerSecret || '') + '&' + pct(c.accessSecret || '')).update(base).digest('base64');
  return 'OAuth ' + Object.entries(o).map(([k, v]) => pct(k) + '="' + pct(v) + '"').join(', ');
}

// Google: an access token from the refresh token, kept in memory until a minute before it runs out
let gTok = null;
async function googleToken(c) {
  const key = sha(c.clientId + '|' + c.refreshToken);
  if (gTok && gTok.key === key && gTok.until > Date.now() + 60000) return gTok.t;
  const r = await transport.request({ platform: 'google', op: 'token', method: 'POST', url: 'https://oauth2.googleapis.com/token', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }).toString() });
  if (r.status !== 200 || !r.json.access_token) throw Object.assign(new Error(r.json.error === 'invalid_grant' ? 'Google refused the refresh token. Create a new one and save it in Settings › Integrations.' : 'Google sign-in failed (' + (r.json.error || r.status) + ').'), { status: r.status });
  gTok = { key, t: r.json.access_token, until: Date.now() + (Number(r.json.expires_in) || 3600) * 1000 }; return gTok.t;
}
const digits = (s) => String(s || '').replace(/\D/g, '');
const gAction = (c, id) => (/^customers\//.test(String(id || '')) ? String(id) : 'customers/' + digits(c.customerId) + '/conversionActions/' + digits(id));
async function googleHeaders(c) {
  const h = { Authorization: 'Bearer ' + (await googleToken(c)), 'developer-token': c.developerToken, 'Content-Type': 'application/json' };
  if (digits(c.loginCustomerId)) h['login-customer-id'] = digits(c.loginCustomerId); return h;
}

// finalize(platform, row payload, cfg, net) -> request. Adds account ids, event ids from Settings, and IP / user agent (net),
// which exist only in this request.
async function finalize(platform, payload, c, net, opts = {}) {
  const n = net || {};
  if (platform === 'meta') {
    const data = payload.data.map((e) => { const x = JSON.parse(JSON.stringify(e)); if (n.ip) x.user_data.client_ip_address = n.ip; if (n.ua) x.user_data.client_user_agent = n.ua; return x; });
    const body = { data }; if (opts.testEventCode) body.test_event_code = opts.testEventCode;
    return { method: 'POST', url: `https://graph.facebook.com/${VERSIONS.meta}/${encodeURIComponent(c.pixelId)}/events`, headers: { Authorization: 'Bearer ' + c.accessToken, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  }
  if (platform === 'google') {
    const cid = digits(c.customerId); const headers = await googleHeaders(c);
    if (payload.adjustment) {
      const adj = Object.assign({ conversionAction: gAction(c, c.purchaseAction) }, payload.adjustment);
      return { method: 'POST', url: `https://googleads.googleapis.com/${VERSIONS.google}/customers/${cid}:uploadConversionAdjustments`, headers, body: JSON.stringify({ conversionAdjustments: [adj], partialFailure: true, validateOnly: !!opts.validateOnly }) };
    }
    const action = payload.action === 'signup' ? c.signupAction : c.purchaseAction;
    if (!action) throw new Error(`Add the ${payload.action === 'signup' ? 'Sign-Up' : 'Purchase'} Conversion Action in Settings › Integrations › Google Ads.`);
    const cv = Object.assign({ conversionAction: gAction(c, action) }, payload.conversion);
    return { method: 'POST', url: `https://googleads.googleapis.com/${VERSIONS.google}/customers/${cid}:uploadClickConversions`, headers, body: JSON.stringify({ conversions: [cv], partialFailure: true, validateOnly: !!opts.validateOnly }) };
  }
  if (platform === 'tiktok') {
    const data = payload.data.map((e) => { const x = JSON.parse(JSON.stringify(e)); if (n.ip) x.user.ip = n.ip; if (n.ua) x.user.user_agent = n.ua; return x; });
    const body = { event_source: 'web', event_source_id: c.pixelCode, data }; if (opts.testEventCode) body.test_event_code = opts.testEventCode;
    return { method: 'POST', url: `https://business-api.tiktok.com/open_api/${VERSIONS.tiktok}/event/track/`, headers: { 'Access-Token': c.accessToken, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  }
  const cv = JSON.parse(JSON.stringify(payload.conversion)); const kind = cv.action; delete cv.action;
  cv.event_id = kind === 'signup' ? c.signupEventId : c.purchaseEventId;
  if (!cv.event_id) throw new Error(`Add the ${kind === 'signup' ? 'Sign-Up' : 'Purchase'} Event ID in Settings › Integrations › X.`);
  if (n.ip && n.ua) cv.identifiers.push({ ip_address: n.ip, user_agent: n.ua });
  const url = `https://ads-api.x.com/${VERSIONS.x}/measurement/conversions/${encodeURIComponent(c.pixelId)}`;
  return { method: 'POST', url, headers: { Authorization: oauth1('POST', url, c), 'Content-Type': 'application/json' }, body: JSON.stringify({ conversions: [cv] }) };
}

// Reads the platform's answer: { ok, code, error }
function verdict(platform, r) {
  const j = r.json || {}; const code = r.status;
  const err = (m) => ({ ok: false, code, error: m || `${PLATFORMS[platform].name} answered ${code}.` });
  if (platform === 'meta') return code === 200 && !j.error ? { ok: true, code } : err(j.error && j.error.message);
  if (platform === 'google') {
    if (code !== 200 || j.error) return err(j.error && (j.error.message || (j.error.details && JSON.stringify(j.error.details).slice(0, 200))));
    if (j.partialFailureError && j.partialFailureError.code) return err(j.partialFailureError.message);
    return { ok: true, code };
  }
  if (platform === 'tiktok') return code === 200 && j.code === 0 ? { ok: true, code } : err(j.message);
  return code >= 200 && code < 300 && !(j.errors && j.errors.length) ? { ok: true, code } : err(j.errors && j.errors[0] && j.errors[0].message);
}
async function send(platform, req) {
  try { const r = await transport.request(Object.assign({ platform, op: 'send' }, req)); return verdict(platform, r); }
  catch (e) { return { ok: false, code: e.status || 0, error: e.name === 'TimeoutError' ? `${PLATFORMS[platform].name} did not answer in time.` : e.message }; }
}

// ---------- queue ----------
const platformOf = (x) => PLATFORMS[x] ? x : BY_PROVIDER[x] || null;
const I = () => require('./integrations');
async function cfgOf(platform) { try { return await I().cfg(PLATFORMS[platform].provider); } catch (e) { return null; } }
function sourceUrl(kind) {
  try { const hosts = require('./hosts'); return kind === 'signup' ? hosts.urlFor('app', '/signup') : hosts.urlFor('checkout', '/'); } catch (e) { return undefined; }
}
const isTestPay = (pm, provider) => /^test card|^no charge/i.test(String(pm || '')) || ['test', 'none', 'mock'].includes(String(provider || '').toLowerCase());

// enqueue(events): mk_events ids (or rows with an id). Adds one outbox row per connected platform; a row that exists is left
// as it is (UNIQUE (platform, event_id)). Returns { added, skipped }.
async function enqueue(events, { only } = {}) {
  const ids = [...new Set((events || []).map((e) => Number(e && typeof e === 'object' ? e.id : e)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return { added: 0, skipped: 0 };
  const st = await settings(); const active = []; const cfgs = {};
  if (!st.tracking) return { added: 0, skipped: 0, off: true };
  for (const p of Object.keys(PLATFORMS)) if ((!only || only.includes(p)) && (cfgs[p] = await cfgOf(p))) active.push(p);
  // Sign-ups need their own conversion on Google and X (optional fields): without one, sign-ups are skipped, not retried
  const noSignup = { google: !String((cfgs.google || {}).signupAction || '').trim(), x: !String((cfgs.x || {}).signupEventId || '').trim() };
  if (!active.length) return { added: 0, skipped: 0 };
  const rows = await db.all(`SELECT e.id, e.kind, e.user_id, e.order_code, e.amount, e.at, u.tid, u.email, u.phone, u.country, o.pay_method, o.provider, o.total
    FROM mk_events e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN orders o ON o.code=e.order_code WHERE e.id = ANY($1::bigint[]) ORDER BY e.id`, [ids]);
  let added = 0, skipped = 0; const now = Date.now();
  for (const e of rows) {
    if (e.kind === 'chargeback_won') continue;
    const money = e.kind === 'refund' || e.kind === 'chargeback';
    // Events already past a platform's window (history on the first run) get no row at all
    const targets = active.filter((p) => (money ? p === 'google' && st.send.google.purchase !== false : (st.send[p] || {})[e.kind] !== false) && now - ms(e.at) <= PLATFORMS[p].windowDays * DAY);
    if (!targets.length) continue;
    const test = !e.user_id || /\.fundedsky\.test$/i.test(String(e.email || '')) || (e.kind === 'purchase' && (isTestPay(e.pay_method, e.provider) || !(Number(e.amount) > 0)));
    const ev = { id: e.id, kind: e.kind, tid: e.tid, order_code: e.order_code, amount: e.amount, at: e.at, currency: 'USD', sourceUrl: sourceUrl(e.kind) };
    let person = { tid: e.tid, email: e.email, phone: e.phone, country: e.country, test, visitors: [], touches: [] };
    if (!money && !test && now - ms(e.at) <= 90 * DAY) {
      person.visitors = await db.all('SELECT vid, consent, withdrawn_at FROM mk_visitors WHERE user_id=$1', [e.user_id]);
      if (person.visitors.length) person.touches = await db.all(`SELECT vid, platform, at, click_id, click_kind FROM mk_touches WHERE vid = ANY($1::text[]) AND platform = ANY($2::text[])
        AND at <= $3 AND at >= $3::timestamptz - make_interval(days => $4) ORDER BY at DESC LIMIT 500`, [person.visitors.map((v) => v.vid), targets, e.at, st.windowDays]);
    }
    if (money) {
      const p = await db.one(`SELECT (SELECT amount FROM mk_events WHERE ext_key='purchase:'||$1) AS bought,
        (SELECT COALESCE(sum(amount),0) FROM mk_events WHERE order_code=$1 AND kind IN ('refund','chargeback') AND id <= $2) AS taken,
        (SELECT COALESCE(sum(amount),0) FROM mk_events WHERE order_code=$1 AND kind IN ('refund','chargeback') AND id < $2) AS before,
        (SELECT status FROM mk_outbox WHERE platform='google' AND event_id='fs_purchase_'||$1) AS sale`, [e.order_code, e.id]);
      ev.purchaseAmount = p && p.bought; ev.netAfter = money && p ? Number(p.bought || 0) + Number(p.taken || 0) : 0;
      if (!p || !p.sale || p.sale === 'skipped' || p.sale === 'dead') ev.noSale = true;
      // Google takes no adjustment after a retraction
      else if (Number(p.bought || 0) + Number(p.before || 0) <= 0.004) ev.retracted = true;
    }
    for (const plat of targets) {
      let b = buildPayload(plat, ev, person, { now, windowDays: st.windowDays, requireTouch: st.requireTouch });
      if (ev.noSale && !b.skip) b = { eventId: b.eventId, kind: b.kind, skip: 'The sale was not sent to Google, so there is nothing to adjust.' };
      if (ev.retracted && !b.skip) b = { eventId: b.eventId, kind: b.kind, skip: 'The sale was already retracted in Google.' };
      if (e.kind === 'signup' && noSignup[plat] && !b.skip) b = { eventId: b.eventId, kind: b.kind, skip: `No sign-up conversion is set for ${PLATFORMS[plat].name} in Settings › Integrations.` };
      const r = await db.one(`INSERT INTO mk_outbox(platform, event_kind, event_id, mk_event_id, payload, status, last_error, next_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT (platform, event_id) DO NOTHING RETURNING id`,
      [plat, e.kind, b.eventId, e.id, b.skip ? null : b.payload, b.skip ? 'skipped' : 'queued', b.skip || null]);
      if (r) { if (b.skip) skipped++; else added++; }
    }
  }
  return { added, skipped };
}

// Consent again at send time (it can be withdrawn after the row was queued): every visitor of the user must still be a1
const WITHDRAWN = 'This person withdrew cookie consent.';
async function consentNow(userId) {
  if (!userId) return false;
  const v = await db.all('SELECT consent, withdrawn_at FROM mk_visitors WHERE user_id=$1', [userId]);
  return v.length > 0 && v.every((x) => !x.withdrawn_at && x.consent === 'a1');
}

// The user's latest session: IP and user agent for this request only
async function netOf(userId) {
  if (!userId) return {};
  const s = await db.one('SELECT ip, ua FROM sessions WHERE user_id=$1 ORDER BY seen_at DESC LIMIT 1', [userId]);
  if (!s) return {};
  const ip = String(s.ip || '').split(',')[0].trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1');
  return { ip: ip || undefined, ua: s.ua || undefined };
}

let purgedAt = 0;
async function purge() {
  const r = await db.q(`UPDATE mk_outbox SET payload=NULL WHERE payload IS NOT NULL AND created_at < now() - make_interval(days => $1)`, [PURGE_DAYS]);
  purgedAt = Date.now(); return { purged: r.rowCount };
}

// drain({limit}): sends the rows that are due. A row is claimed (next_at pushed 10 minutes) before it is sent, so two runs
// never send it twice. Returns { sent, failed, dead, waiting, skipped }.
async function drain({ limit = 50 } = {}) {
  if (Date.now() - purgedAt > 3600000) await purge().catch((e) => console.error('[mk_send] purge', e.message));
  if (!(await settings()).tracking) return { sent: 0, failed: 0, dead: 0, waiting: 0, skipped: 0, off: true };
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  const rows = await db.all(`UPDATE mk_outbox SET next_at = now() + interval '10 minutes' WHERE id IN (SELECT id FROM mk_outbox WHERE status IN ('queued','failed') AND next_at <= now() ORDER BY next_at, id LIMIT $1 FOR UPDATE SKIP LOCKED)
    RETURNING id, platform, event_kind, event_id, mk_event_id, payload, attempts`, [lim]);
  const out = { sent: 0, failed: 0, dead: 0, waiting: 0, skipped: 0 }; const cfgs = {};
  const set = (id, f, v) => db.q(`UPDATE mk_outbox SET ${f} WHERE id=$1`, [id].concat(v || []));
  for (const row of rows) {
    const P = PLATFORMS[row.platform]; if (!P) { await set(row.id, "status='dead', last_error='Unknown platform'"); out.dead++; continue; }
    const ev = await db.one('SELECT at, user_id, order_code FROM mk_events WHERE id=$1', [row.mk_event_id]);
    if (!ev) { await set(row.id, "status='dead', last_error='The event is gone.'"); out.dead++; continue; }
    if (Date.now() - ms(ev.at) > P.windowDays * DAY) { await set(row.id, "status='dead', last_error=$2", [`Past ${P.name}'s ${P.windowDays}-day window.`]); out.dead++; continue; }
    if (!row.payload) { await set(row.id, "status='dead', last_error='Payload removed after 30 days.'"); out.dead++; continue; }
    if (!(row.platform in cfgs)) cfgs[row.platform] = await cfgOf(row.platform);
    const c = cfgs[row.platform];
    if (!c) { await set(row.id, "next_at=now()+interval '1 hour', last_error=$2", [`${P.name} is off in Settings › Integrations.`]); out.waiting++; continue; }
    if (row.payload.adjustment) {
      const sale = await db.one("SELECT status FROM mk_outbox WHERE platform='google' AND event_id=$1", ['fs_purchase_' + ev.order_code]);
      if (!sale || sale.status === 'skipped' || sale.status === 'dead') { await set(row.id, "status='skipped', last_error='The sale was not sent to Google, so there is nothing to adjust.', payload=NULL"); continue; }
      if (sale.status !== 'sent') { await set(row.id, "next_at=now()+interval '5 minutes', last_error='Waiting for the sale to reach Google first.'"); out.waiting++; continue; }
    }
    let net = {};
    if (!row.payload.adjustment) {
      if (!(await consentNow(ev.user_id))) { await set(row.id, "status='skipped', payload=NULL, last_error=$2", [WITHDRAWN]); out.skipped++; continue; }
      net = await netOf(ev.user_id);
      // Meta needs the browser's user agent for a website event; without a session row it would be refused on every retry
      if (row.platform === 'meta' && !net.ua) { await set(row.id, "status='skipped', payload=NULL, last_error=$2", ['No browser details on record for this person (Meta needs the user agent), so it was not sent.']); out.skipped++; continue; }
    }
    let res;
    try { const req = await finalize(row.platform, row.payload, c, net); res = await send(row.platform, req); }
    catch (e) { res = { ok: false, code: e.status || 0, error: e.message }; }
    if (res.ok) { await set(row.id, "status='sent', sent_at=now(), attempts=attempts+1, response_code=$2, last_error=NULL", [res.code || 200]); out.sent++; continue; }
    const n = (row.attempts || 0) + 1; const msg = scrub(res.error, c);
    if (n > BACKOFF_MIN.length) { await set(row.id, "status='dead', attempts=$2, response_code=$3, last_error=$4", [n, res.code || null, msg]); out.dead++; }
    else { await set(row.id, "status='failed', attempts=$2, response_code=$3, last_error=$4, next_at=now()+make_interval(mins => $5)", [n, res.code || null, msg, BACKOFF_MIN[n - 1]]); out.failed++; }
    console.error(`[mk_send] ${row.platform} row ${row.id} attempt ${n} failed: ${msg}`);
  }
  return out;
}

// retry(id): sends a failed or dead row again now, with a fresh set of retries
async function retry(id) {
  const row = await db.one('SELECT o.*, e.at, e.user_id FROM mk_outbox o LEFT JOIN mk_events e ON e.id=o.mk_event_id WHERE o.id=$1', [id]);
  const { bad } = require('./util');
  if (!row) bad('That send was not found.', 404);
  const P = PLATFORMS[row.platform] || { name: row.platform, windowDays: 0 };
  if (row.status === 'sent') bad('This was already sent.');
  if (row.status === 'skipped') bad('This was skipped and is not sent: ' + (row.last_error || 'no consent or matching visit.'));
  if (row.status === 'queued') bad('This is already waiting to be sent.');
  if (!row.payload) bad('The details of this send were removed after 30 days, so it cannot be sent again.');
  if (!(await settings()).tracking) bad('Tracking is off, so nothing is sent to ad platforms. Turn tracking on first.');
  if (!row.payload.adjustment && !(await consentNow(row.user_id))) {
    await db.q("UPDATE mk_outbox SET status='skipped', payload=NULL, last_error=$2 WHERE id=$1", [id, WITHDRAWN]);
    bad(WITHDRAWN);
  }
  if (!row.at || Date.now() - ms(row.at) > P.windowDays * DAY) bad(`This is past ${P.name}'s ${P.windowDays}-day window, so ${P.name} would not accept it.`);
  await db.q("UPDATE mk_outbox SET status='queued', attempts=0, next_at=now(), last_error=NULL WHERE id=$1", [id]);
  return { ok: true, from: row.status, platform: row.platform, eventId: row.event_id };
}

// ---------- connection test (Settings › Integrations › Test Connection) ----------
// Meta and TikTok: a test event with the Test Event Code (shows in Events Manager › Test Events and is not counted), or, without
// a code, a read of the pixel. Google: a validateOnly upload (checked, never recorded). X has no test mode, so a test conversion
// would count as a real one: X reads the ads account instead. Locally (mock) nothing leaves the server.
const REQUIRED = { meta: ['pixelId'], google: ['customerId', 'clientId', 'purchaseAction'], tiktok: ['pixelCode'], x: ['adsAccountId', 'pixelId', 'purchaseEventId', 'consumerKey'] };
const LABEL = { pixelId: 'Pixel ID', customerId: 'Customer ID', clientId: 'Client ID', purchaseAction: 'Purchase Conversion Action', pixelCode: 'Pixel Code', adsAccountId: 'Ads Account ID', purchaseEventId: 'Purchase Event ID', consumerKey: 'Consumer Key' };
async function test(id, c) {
  const platform = platformOf(id); if (!platform) throw new Error('Unknown ad platform.');
  const P = PLATFORMS[platform]; c = c || {};
  const miss = REQUIRED[platform].filter((k) => !String(c[k] || '').trim()); if (miss.length) throw new Error('Add the ' + miss.map((k) => LABEL[k]).join(', ') + '.');
  const mode = transport.mode();
  if (mode === 'mock' || mode === 'mock-fail') {
    if (mode === 'mock-fail') throw new Error('Mock failure (MK_TRANSPORT=mock-fail). Nothing was sent.');
    return `Local test (mock): the ${P.name} settings are complete. Nothing was sent to ${P.name}`;
  }
  const testEv = { kind: 'purchase', tid: 'fs-connection-test', order_code: 'FS-TEST-' + Date.now(), amount: 1, at: new Date(), currency: 'USD', sourceUrl: sourceUrl('purchase') };
  const person = { tid: 'fs-connection-test', email: 'connection-test@fundedsky.com', visitors: [{ vid: 't', consent: 'a1' }], touches: [{ vid: 't', platform, at: new Date() }] };
  const net = { ip: '203.0.113.10', ua: 'FundedSky Connection Test' };
  let r;
  try {
    if (platform === 'meta') {
      if (c.testEventCode) {
        const v = verdict('meta', await transport.request(Object.assign({ platform, op: 'test' }, await finalize('meta', buildPayload('meta', testEv, person).payload, c, net, { testEventCode: c.testEventCode }))));
        if (!v.ok) throw new Error(v.error); return 'Meta accepted a test event. See it in Events Manager › Test Events';
      }
      r = await transport.request({ platform, op: 'test', method: 'GET', url: `https://graph.facebook.com/${VERSIONS.meta}/${encodeURIComponent(c.pixelId)}?fields=id,name`, headers: { Authorization: 'Bearer ' + c.accessToken } });
      if (r.status !== 200 || r.json.error) throw new Error((r.json.error && r.json.error.message) || 'Meta answered ' + r.status);
      return 'Meta accepted the token for pixel ' + (r.json.name || c.pixelId) + '. Add a Test Event Code to send a test event';
    }
    if (platform === 'google') {
      const v = verdict('google', await transport.request(Object.assign({ platform, op: 'test' }, await finalize('google', buildPayload('google', testEv, person).payload, c, {}, { validateOnly: true }))));
      if (!v.ok) throw new Error(v.error); return 'Google Ads checked a test conversion (validate only, nothing recorded)';
    }
    if (platform === 'tiktok') {
      if (c.testEventCode) {
        const v = verdict('tiktok', await transport.request(Object.assign({ platform, op: 'test' }, await finalize('tiktok', buildPayload('tiktok', testEv, person).payload, c, net, { testEventCode: c.testEventCode }))));
        if (!v.ok) throw new Error(v.error); return 'TikTok accepted a test event. See it in Events Manager › Test Events';
      }
      if (!c.advertiserId) throw new Error('Add a Test Event Code, or the Advertiser ID so the pixel can be checked.');
      r = await transport.request({ platform, op: 'test', method: 'GET', url: `https://business-api.tiktok.com/open_api/${VERSIONS.tiktok}/pixel/list/?advertiser_id=${encodeURIComponent(c.advertiserId)}&code=${encodeURIComponent(c.pixelCode)}`, headers: { 'Access-Token': c.accessToken } });
      if (r.status !== 200 || r.json.code !== 0) throw new Error(r.json.message || 'TikTok answered ' + r.status);
      if (!((r.json.data || {}).pixels || []).length) throw new Error('TikTok accepted the token, but this advertiser has no pixel ' + c.pixelCode + '.');
      return 'TikTok accepted the token and found the pixel. Add a Test Event Code to send a test event';
    }
    const url = `https://ads-api.x.com/${VERSIONS.x}/accounts/${encodeURIComponent(c.adsAccountId)}`;
    r = await transport.request({ platform, op: 'test', method: 'GET', url, headers: { Authorization: oauth1('GET', url, c) } });
    if (r.status !== 200) throw new Error((r.json.errors && r.json.errors[0] && r.json.errors[0].message) || 'X answered ' + r.status);
    return 'X accepted the keys for ads account ' + ((r.json.data && r.json.data.name) || c.adsAccountId) + '. X has no test mode, so no test conversion was sent';
  } catch (e) { throw new Error(scrub(e.message, c)); }
}

// ---------- routes (/api/admin/mk/sync*) ----------
const MSG = { msg: 'Only admins can see and change sending to ad platforms.' };
const PAGE = 50;
async function platformsView(st) {
  let list = []; try { list = await I().list(); } catch (e) { /* integrations table missing */ }
  const stats = await db.all(`SELECT platform, max(sent_at) AS last_sent,
      count(*) FILTER (WHERE status='sent' AND sent_at > now()-interval '24 hours')::int AS sent24h,
      count(*) FILTER (WHERE status IN ('failed','dead') AND created_at > now()-interval '24 hours')::int AS failed24h,
      count(*) FILTER (WHERE status IN ('queued','failed'))::int AS queued
    FROM mk_outbox GROUP BY platform`);
  const by = Object.fromEntries(stats.map((s) => [s.platform, s]));
  return Object.values(PLATFORMS).map((P) => {
    const it = list.find((x) => x.id === P.provider) || { fields: [] }; const s = by[P.id] || {};
    const keys = (it.fields || []).some((f) => f.type === 'secret' && f.set);
    // not_connected: no keys saved; off: keys saved but switched off; failing: on, and the test or recent sends failed
    const status = !keys ? 'not_connected' : !it.enabled ? 'off' : it.status === 'error' || (s.failed24h > 0 && !(s.sent24h > 0)) ? 'failing' : 'working';
    return { id: P.id, name: P.name, enabled: !!it.enabled, status, send: st.send[P.id], lastSent: s.last_sent || null, sent24h: s.sent24h || 0, failed24h: s.failed24h || 0, queued: s.queued || 0 };
  });
}
function routes(r, ctx) {
  const { h, need, bad, audit } = ctx;
  // Platforms and the send queue. ?platform=meta|google|tiktok|x &status=queued|sent|failed|dead|skipped &page (0-based)
  r.get('/sync', h(async (req) => {
    need(req.user, MSG);
    const q = req.query || {}; const where = []; const args = [];
    if (q.platform) { if (!PLATFORMS[q.platform]) bad('Unknown platform.'); args.push(q.platform); where.push('o.platform=$' + args.length); }
    if (q.status) { if (!['queued', 'sent', 'failed', 'dead', 'skipped'].includes(q.status)) bad('Unknown status.'); args.push(q.status); where.push('o.status=$' + args.length); }
    const page = Math.max(0, Math.min(10000, parseInt(q.page, 10) || 0));
    const rows = await db.all(`SELECT o.id, o.platform, o.event_kind, o.event_id, o.status, o.attempts, o.last_error, o.next_at, o.sent_at, o.created_at, e.order_code
      FROM mk_outbox o LEFT JOIN mk_events e ON e.id=o.mk_event_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.id DESC LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`, args);
    const st = await settings();
    return {
      settings: { send: st.send, requireTouch: st.requireTouch, windowDays: st.windowDays, tracking: st.tracking },
      platforms: await platformsView(st),
      rows: rows.slice(0, PAGE).map((x) => ({ id: x.id, platform: x.platform, event: x.event_kind, eventId: x.event_id, orderCode: x.order_code || null, status: x.status, attempts: x.attempts, lastError: x.last_error || '', nextAt: ['queued', 'failed'].includes(x.status) ? x.next_at : null, sentAt: x.sent_at, createdAt: x.created_at })),
      page, more: rows.length > PAGE,
    };
  }));
  r.post('/sync/:id/retry', h(async (req) => {
    need(req.user, MSG);
    const id = parseInt(req.params.id, 10); if (!(id > 0)) bad('That send was not found.', 404);
    const out = await retry(id);
    await audit(req.user.id, 'mk.sync.retry', 'mk_outbox:' + id, { platform: out.platform, eventId: out.eventId, from: out.from });
    return { ok: true };
  }));
  // { send: { meta: { purchase, signup }, ... }, requireTouch, windowDays, tracking } (each optional). tracking is the master
  // switch for person-level tracking; each change is audited as mk.tracking.on or mk.tracking.off.
  r.post('/sync/settings', h(async (req) => {
    need(req.user, MSG);
    const b = req.body || {}; const cur = await settings(); const next = JSON.parse(JSON.stringify(cur));
    if (b.send !== undefined) {
      if (!b.send || typeof b.send !== 'object') bad('Send settings are not valid.');
      for (const [p, v] of Object.entries(b.send)) {
        if (!PLATFORMS[p]) bad('Unknown platform: ' + ctx.clean(p, 20) + '.');
        if (!v || typeof v !== 'object') bad('Send settings are not valid.');
        for (const k of ['purchase', 'signup']) if (v[k] !== undefined) { if (typeof v[k] !== 'boolean') bad('Choose on or off for each event.'); next.send[p][k] = v[k]; }
      }
    }
    if (b.requireTouch !== undefined) { if (typeof b.requireTouch !== 'boolean') bad('Choose on or off for "Only with a visit from that platform".'); next.requireTouch = b.requireTouch; }
    if (b.windowDays !== undefined) { const w = Number(b.windowDays); if (!Number.isInteger(w) || w < 1 || w > 90) bad('The window must be a whole number of days from 1 to 90.'); next.windowDays = w; }
    if (b.tracking !== undefined) { if (typeof b.tracking !== 'boolean') bad('Choose on or off for tracking.'); next.tracking = b.tracking; }
    const row = await db.one("SELECT v FROM kv WHERE k='mk.settings'"); const stored = Object.assign({}, (row && row.v) || {}, { send: next.send, requireTouch: next.requireTouch, windowDays: next.windowDays, tracking: next.tracking === true });
    await db.q("INSERT INTO kv(k, v, updated_at) VALUES('mk.settings', $1, now()) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [stored]);
    if (b.send !== undefined || b.requireTouch !== undefined || b.windowDays !== undefined) await audit(req.user.id, 'mk.sync.settings', 'mk.settings', { before: { send: cur.send, requireTouch: cur.requireTouch, windowDays: cur.windowDays }, after: { send: next.send, requireTouch: next.requireTouch, windowDays: next.windowDays } });
    if (next.tracking !== cur.tracking) await audit(req.user.id, next.tracking ? 'mk.tracking.on' : 'mk.tracking.off', 'mk.settings', { before: cur.tracking, after: next.tracking });
    const s = await settings();
    return { settings: { send: s.send, requireTouch: s.requireTouch, windowDays: s.windowDays, tracking: s.tracking } };
  }));
}

module.exports = { PLATFORMS, VERSIONS, BACKOFF_MIN, DEFAULTS, norm, hashEmail, hashPhone, sha, buildPayload, consentFor, finalize, verdict, enqueue, drain, retry, purge, test, transport, settings, scrub, oauth1, routes, platformOf, googleHeaders, isProd };
