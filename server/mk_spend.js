// Marketing board: daily ad spend by ad (docs/plans/marketing-board.md, sections 2.1 and 2.3, lane C).
//
// pull(platform?) imports spend for the last few ET days from each connected ad platform into mk_spend (src 'api');
// importCsv(actor, platform, csv) imports a CSV the owner exported (src 'csv'). Both upsert on the primary key
// (day, platform, campaign_id, adset_id, ad_id), so running them again updates the same rows.
// The last result per platform is kept in kv mk.spend.last ({ meta: { at, ok, error, rows }, ... }).
//
// Sources (official docs):
//   Meta Insights API      https://developers.facebook.com/docs/marketing-api/insights   (level=ad, time_increment=1)
//   Google Ads GAQL        https://developers.google.com/google-ads/api/fields/latest/ad_group_ad   (metrics.cost_micros by segments.date)
//                          https://developers.google.com/google-ads/api/rest/reference/rest/latest/customers.googleAds/search
//   TikTok reporting       https://business-api.tiktok.com/portal/docs?id=1740302848100353   (report/integrated/get, AUCTION_AD)
//   X Ads stats            https://developer.x.com/en/docs/x-ads-api/analytics   (not pulled yet: import X spend by CSV)
// Days are the ad account's own reporting day. Set the ad accounts to Eastern Time, or daily spend is shifted by a few hours.
//
// CSV format (Marketing › Spend › Import):
//   Header row required. Columns: date, campaign, adset, ad, spend, impressions, clicks.
//   Optional columns: campaign_id, adset_id, ad_id, currency (USD only; blank means USD).
//   date is YYYY-MM-DD in Eastern Time; spend is a number of dollars (a $ sign and thousands commas are fine);
//   impressions and clicks are whole numbers (blank = 0). Values with commas go in double quotes.
//   Without ids, the names stand in for them, so each campaign, ad set and ad still gets its own row.
//   A leading = + - @ is stripped from names and ids (spreadsheet formula injection).
'use strict';
const db = require('./db');
const S = () => require('./mk_send');

const PULL_DAYS = 3;
const MAX_CSV = 2 * 1024 * 1024;
const MAX_LINES = 20000;
const CSV_COLS = 'date, campaign, adset, ad, spend, impressions, clicks (optional: campaign_id, adset_id, ad_id, currency: USD only)';

const etDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d || new Date());
const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const validDay = (s) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false; const d = new Date(s + 'T12:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };

// Upsert one row. Returns 'added' or 'updated'.
async function upsert(r) {
  const x = await db.one(`INSERT INTO mk_spend(day, platform, account_id, campaign_id, adset_id, ad_id, campaign, adset, ad, creative, spend, impressions, clicks, currency, src, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now())
    ON CONFLICT (day, platform, campaign_id, adset_id, ad_id) DO UPDATE SET account_id=EXCLUDED.account_id, campaign=EXCLUDED.campaign, adset=EXCLUDED.adset, ad=EXCLUDED.ad,
      creative=COALESCE(EXCLUDED.creative, mk_spend.creative), spend=EXCLUDED.spend, impressions=EXCLUDED.impressions, clicks=EXCLUDED.clicks, currency=EXCLUDED.currency, src=EXCLUDED.src, updated_at=now()
    RETURNING (xmax = 0) AS inserted`,
  [r.day, r.platform, r.account_id || null, r.campaign_id || '', r.adset_id || '', r.ad_id || '', r.campaign || null, r.adset || null, r.ad || null, r.creative || null,
    Math.round(Number(r.spend || 0) * 100) / 100, Math.round(Number(r.impressions) || 0), Math.round(Number(r.clicks) || 0), r.currency || 'USD', r.src]);
  return x.inserted ? 'added' : 'updated';
}

// ---------- API pulls ----------
const req = (platform, o) => S().transport.request(Object.assign({ platform, op: 'spend', method: 'GET' }, o));
const fail = (platform, r, m) => { throw Object.assign(new Error(m || `${S().PLATFORMS[platform].name} answered ${r.status}.`), { status: r.status }); };

async function pullMeta(c, from, to) {
  if (!c.adAccountId) throw new Error('Add the Ad Account ID in Settings › Integrations › Meta.');
  const acct = 'act_' + String(c.adAccountId).replace(/^act_/, '').replace(/\D/g, '');
  const qs = new URLSearchParams({ level: 'ad', time_increment: '1', time_range: JSON.stringify({ since: from, until: to }), limit: '500',
    fields: 'date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,account_currency' });
  let url = `https://graph.facebook.com/${S().VERSIONS.meta}/${acct}/insights?${qs}`; const rows = [];
  for (let i = 0; url && i < 200; i++) {
    const r = await req('meta', { url, headers: { Authorization: 'Bearer ' + c.accessToken } });
    if (r.status !== 200 || r.json.error) fail('meta', r, r.json.error && r.json.error.message);
    for (const x of r.json.data || []) rows.push({ day: x.date_start, account_id: acct, campaign_id: x.campaign_id, adset_id: x.adset_id, ad_id: x.ad_id, campaign: x.campaign_name, adset: x.adset_name, ad: x.ad_name, spend: x.spend, impressions: x.impressions, clicks: x.clicks, currency: x.account_currency });
    // Follow the next page only on Meta's own host (the bearer token goes with it)
    const next = r.json.paging && r.json.paging.next; url = null;
    if (next) { let h = ''; try { const u = new URL(next); h = u.protocol === 'https:' ? u.host : ''; } catch (e) { h = ''; } if (h === 'graph.facebook.com') url = next; else if (h || next) throw new Error('Meta sent a next-page address on another host, so the pull stopped.'); }
  }
  return rows;
}
async function pullGoogle(c, from, to) {
  const cid = String(c.customerId || '').replace(/\D/g, ''); if (!cid) throw new Error('Add the Customer ID in Settings › Integrations › Google Ads.');
  const query = `SELECT segments.date, campaign.id, campaign.name, ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, metrics.cost_micros, metrics.impressions, metrics.clicks, customer.currency_code
    FROM ad_group_ad WHERE segments.date BETWEEN '${from}' AND '${to}' AND metrics.impressions > 0`;
  const headers = await S().googleHeaders(c); const rows = []; let pageToken = '';
  for (let i = 0; i < 200; i++) {
    const r = await req('google', { method: 'POST', url: `https://googleads.googleapis.com/${S().VERSIONS.google}/customers/${cid}/googleAds:search`, headers, body: JSON.stringify(pageToken ? { query, pageToken } : { query }) });
    if (r.status !== 200 || r.json.error) fail('google', r, r.json.error && r.json.error.message);
    for (const x of r.json.results || []) {
      const ad = (x.adGroupAd || {}).ad || {};
      rows.push({ day: (x.segments || {}).date, account_id: cid, campaign_id: String((x.campaign || {}).id || ''), adset_id: String((x.adGroup || {}).id || ''), ad_id: String(ad.id || ''), campaign: (x.campaign || {}).name, adset: (x.adGroup || {}).name, ad: ad.name || null,
        spend: Number((x.metrics || {}).costMicros || 0) / 1e6, impressions: (x.metrics || {}).impressions, clicks: (x.metrics || {}).clicks, currency: (x.customer || {}).currencyCode });
    }
    pageToken = r.json.nextPageToken; if (!pageToken) break;
  }
  return rows;
}
async function pullTiktok(c, from, to) {
  if (!c.advertiserId) throw new Error('Add the Advertiser ID in Settings › Integrations › TikTok.');
  const rows = [];
  for (let page = 1, total = 1; page <= total && page <= 200; page++) {
    const qs = new URLSearchParams({ advertiser_id: c.advertiserId, report_type: 'BASIC', data_level: 'AUCTION_AD', dimensions: JSON.stringify(['ad_id', 'stat_time_day']),
      metrics: JSON.stringify(['spend', 'impressions', 'clicks', 'campaign_id', 'campaign_name', 'adgroup_id', 'adgroup_name', 'ad_name', 'currency']), start_date: from, end_date: to, page: String(page), page_size: '1000' });
    const r = await req('tiktok', { url: `https://business-api.tiktok.com/open_api/${S().VERSIONS.tiktok}/report/integrated/get/?${qs}`, headers: { 'Access-Token': c.accessToken } });
    if (r.status !== 200 || r.json.code !== 0) fail('tiktok', r, r.json.message);
    const d = r.json.data || {}; total = Number((d.page_info || {}).total_page) || 1;
    for (const x of d.list || []) {
      const dm = x.dimensions || {}; const m = x.metrics || {};
      rows.push({ day: String(dm.stat_time_day || '').slice(0, 10), account_id: c.advertiserId, campaign_id: m.campaign_id, adset_id: m.adgroup_id, ad_id: dm.ad_id, campaign: m.campaign_name, adset: m.adgroup_name, ad: m.ad_name, spend: m.spend, impressions: m.impressions, clicks: m.clicks, currency: m.currency });
    }
  }
  return rows;
}
const PULL = { meta: pullMeta, google: pullGoogle, tiktok: pullTiktok };

// Canned answers for MK_TRANSPORT=mock (never in production). account ids start with mkf- so the fixture's --wipe removes them.
function mockSpend(r) {
  const day = etDay(new Date(Date.now() - 86400000));
  if (r.platform === 'meta') return { data: [{ date_start: day, campaign_id: 'mkf-mock-c1', campaign_name: 'Mock Campaign', adset_id: 'mkf-mock-s1', adset_name: 'Mock Ad Set', ad_id: 'mkf-mock-a1', ad_name: 'Mock Ad', spend: '12.34', impressions: '1000', clicks: '20', account_currency: 'USD' }] };
  if (r.platform === 'google') return { results: [{ segments: { date: day }, campaign: { id: 'mkf-mock-c1', name: 'Mock Campaign' }, adGroup: { id: 'mkf-mock-s1', name: 'Mock Ad Group' }, adGroupAd: { ad: { id: 'mkf-mock-a1', name: 'Mock Ad' } }, metrics: { costMicros: '23450000', impressions: '900', clicks: '30' }, customer: { currencyCode: 'USD' } }] };
  if (r.platform === 'tiktok') return { code: 0, message: 'OK', data: { page_info: { page: 1, total_page: 1 }, list: [{ dimensions: { ad_id: 'mkf-mock-a1', stat_time_day: day + ' 00:00:00' }, metrics: { spend: '5.67', impressions: '800', clicks: '9', campaign_id: 'mkf-mock-c1', campaign_name: 'Mock Campaign', adgroup_id: 'mkf-mock-s1', adgroup_name: 'Mock Ad Group', ad_name: 'Mock Ad', currency: 'USD' } }] } };
  return {};
}

async function saveLast(platform, v) {
  await db.q(`INSERT INTO kv(k, v, updated_at) VALUES('mk.spend.last', jsonb_build_object($1::text, $2::jsonb), now())
    ON CONFLICT (k) DO UPDATE SET v = kv.v || jsonb_build_object($1::text, $2::jsonb), updated_at=now()`, [platform, JSON.stringify(v)]);
}

// pull(platform?, {days}): every connected platform, or one. Returns { <platform>: { ok, rows, added, updated, error } }.
async function pull(platform, { days = PULL_DAYS } = {}) {
  const send = S(); const list = platform ? [platform] : Object.keys(send.PLATFORMS); const out = {};
  const n = Math.max(1, Math.min(30, Number(days) || PULL_DAYS)); const to = etDay(); const from = addDays(to, -(n - 1));
  for (const p of list) {
    const P = send.PLATFORMS[p]; if (!P) continue;
    let c = null; try { c = await require('./integrations').cfg(P.provider); } catch (e) { c = null; }
    if (!c) { if (platform) out[p] = { ok: false, error: `${P.name} is not connected. Add its keys in Settings › Integrations.` }; continue; }
    if (!PULL[p]) { out[p] = { ok: false, error: `${P.name} spend is not pulled automatically yet. Import it as a CSV.` }; await saveLast(p, { at: new Date(), ok: false, error: out[p].error }); continue; }
    try {
      const mock = send.transport.mode().startsWith('mock');
      const got = (await PULL[p](c, from, to)).filter((r) => validDay(r.day));
      // The board counts dollars only: rows in another currency are left out and reported
      const rows = got.filter((r) => !r.currency || String(r.currency).toUpperCase() === 'USD'); const nonUsd = got.length - rows.length;
      let added = 0, updated = 0;
      for (const r of rows) { const k = await upsert(Object.assign(r, { platform: p, src: 'api', account_id: mock ? 'mkf-mock' : r.account_id })); if (k === 'added') added++; else updated++; }
      const note = nonUsd ? `${nonUsd} rows were not in USD and were left out. Set the ad account currency to USD.` : '';
      out[p] = { ok: true, rows: rows.length, added, updated, from, to, error: note };
      await saveLast(p, { at: new Date(), ok: true, error: note, rows: rows.length });
    } catch (e) {
      const msg = send.scrub(e.message, c); out[p] = { ok: false, error: msg };
      console.error(`[mk_spend] ${p} pull failed: ${msg}`);
      await saveLast(p, { at: new Date(), ok: false, error: msg });
    }
  }
  return out;
}

// ---------- CSV import ----------
// RFC 4180-style parser: quoted fields, "" inside quotes, CRLF or LF. Returns [{ line, cells }] with 1-based line numbers.
function parseCsv(text) {
  const out = []; let row = [], cell = '', q = false, line = 1, start = 1;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else { if (ch === '\n') line++; cell += ch; } continue; }
    if (ch === '"' && cell === '') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); out.push({ line: start, cells: row }); row = []; cell = ''; line++; start = line; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push({ line: start, cells: row }); }
  return out.filter((r) => r.cells.some((c) => String(c).trim() !== ''));
}
const ALIAS = { day: 'date', ad_set: 'adset', 'ad set': 'adset', adgroup: 'adset', ad_group: 'adset', adset_name: 'adset', campaign_name: 'campaign', ad_name: 'ad', ad_group_id: 'adset_id', adgroup_id: 'adset_id', cost: 'spend', amount: 'spend' };
const COLS = ['date', 'campaign', 'adset', 'ad', 'spend', 'impressions', 'clicks', 'campaign_id', 'adset_id', 'ad_id', 'currency'];
const num = (v) => { const s = String(v == null ? '' : v).trim().replace(/^\$/, '').replace(/,/g, ''); if (s === '') return 0; return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN; };

// importCsv(actor, platform, csv) -> { added, updated, skipped, errors: [{ line, msg }] }. Good lines are imported; each bad line is
// reported and skipped. The whole file is refused only when it can't be read at all (no header, missing columns, too big).
async function importCsv(actor, platform, csv) {
  const { bad, clean } = require('./util'); const P = S().PLATFORMS[platform];
  if (!P) bad('Choose Meta, Google Ads, TikTok or X.');
  const text = String(csv || ''); if (!text.trim()) bad('The CSV is empty. Columns: ' + CSV_COLS + '.');
  if (text.length > MAX_CSV) bad('The CSV is over 2 MB. Split it by date range and import each part.');
  const all = parseCsv(text); if (all.length > MAX_LINES + 1) bad(`The CSV has more than ${MAX_LINES.toLocaleString('en-US')} rows. Split it by date range.`);
  const head = (all.shift() || { cells: [] }).cells.map((h) => { const k = String(h).trim().toLowerCase().replace(/\s+/g, ' '); return ALIAS[k] || ALIAS[k.replace(/ /g, '_')] || k.replace(/ /g, '_'); });
  const missing = ['date', 'campaign', 'adset', 'ad', 'spend', 'impressions', 'clicks'].filter((k) => !head.includes(k));
  if (missing.length) bad(`The first row must be the column names. Missing: ${missing.join(', ')}. Columns: ${CSV_COLS}. Dates as YYYY-MM-DD in Eastern Time.`);
  const idx = Object.fromEntries(COLS.map((k) => [k, head.indexOf(k)]));
  const errors = []; const seen = new Map(); const good = []; let skipped = 0;
  const err = (line, msg) => { errors.push({ line, msg }); skipped++; };
  for (const { line, cells } of all) {
    const g = (k) => (idx[k] >= 0 ? clean(cells[idx[k]], 300) : '');
    const date = g('date');
    if (!validDay(date)) { err(line, `Date "${date.slice(0, 20)}" is not a date as YYYY-MM-DD (Eastern Time).`); continue; }
    if (date > etDay()) { err(line, `Date ${date} is in the future.`); continue; }
    const spend = num(g('spend')); if (!Number.isFinite(spend) || spend < 0) { err(line, `Spend "${g('spend').slice(0, 20)}" is not a number of dollars (0 or more).`); continue; }
    if (spend > 10000000) { err(line, 'Spend is over $10,000,000 for one ad on one day. Check the number.'); continue; }
    const imp = num(g('impressions')); const clk = num(g('clicks'));
    if (!Number.isInteger(imp) || imp < 0) { err(line, `Impressions "${g('impressions').slice(0, 20)}" is not a whole number.`); continue; }
    if (!Number.isInteger(clk) || clk < 0) { err(line, `Clicks "${g('clicks').slice(0, 20)}" is not a whole number.`); continue; }
    // A leading = + - @ would run as a formula when the data is opened in a spreadsheet later: strip it
    const safe = (v) => String(v).replace(/^[=+\-@\s]+/, '').trim();
    const campaign = safe(g('campaign')), adset = safe(g('adset')), ad = safe(g('ad'));
    const campaign_id = safe(g('campaign_id')) || campaign, adset_id = safe(g('adset_id')) || adset, ad_id = safe(g('ad_id')) || ad;
    if (!campaign_id) { err(line, 'Campaign is empty. Each row needs a campaign name or campaign_id.'); continue; }
    const cur = (g('currency') || 'USD').toUpperCase(); if (cur !== 'USD') { err(line, `Currency "${cur.slice(0, 10)}" is not USD. Only spend in US dollars can be imported: convert it first.`); continue; }
    const key = [date, campaign_id, adset_id, ad_id].join('\u0001');
    if (seen.has(key)) { err(line, `Same date, campaign, ad set and ad as line ${seen.get(key)}. Combine them into one row.`); continue; }
    seen.set(key, line);
    good.push({ day: date, platform, account_id: 'csv', campaign_id, adset_id, ad_id, campaign: campaign || null, adset: adset || null, ad: ad || null, spend, impressions: imp, clicks: clk, currency: cur, src: 'csv' });
  }
  let added = 0, updated = 0;
  for (const r of good) { if ((await upsert(r)) === 'added') added++; else updated++; }
  await saveLast(platform, { at: new Date(), ok: true, error: '', rows: good.length, src: 'csv' }).catch(() => {});
  return { added, updated, skipped, errors: errors.slice(0, 500) };
}

// ---------- routes (/api/admin/mk/spend*) ----------
const MSG = { msg: 'Only admins can see and change ad spend.' };
let running = false;
function routes(r, ctx) {
  const { h, need, bad, audit } = ctx;
  // ?from&to (ET YYYY-MM-DD, inclusive; default the last 30 days) &platform
  r.get('/spend', h(async (req) => {
    need(req.user, MSG);
    const q = req.query || {}; const to = q.to || etDay(); const from = q.from || addDays(to, -29);
    if (!validDay(from) || !validDay(to)) bad('Dates must be YYYY-MM-DD.'); if (from > to) bad('The start date is after the end date.');
    if (addDays(from, 400) < to) bad('Choose a range of 400 days or less.');
    const args = [from, to]; let w = '';
    if (q.platform) { if (!S().PLATFORMS[q.platform]) bad('Unknown platform.'); args.push(q.platform); w = ' AND platform=$3'; }
    const rows = await db.all(`SELECT day AS d, platform, campaign, adset, ad, campaign_id, adset_id, ad_id, spend, impressions, clicks, currency, src FROM mk_spend WHERE day BETWEEN $1 AND $2${w} ORDER BY day DESC, platform, spend DESC LIMIT 5001`, args);
    const last = ((await db.one("SELECT v FROM kv WHERE k='mk.spend.last'")) || {}).v || {};
    return { rows: rows.slice(0, 5000), more: rows.length > 5000, last };
  }));
  r.post('/spend/import', h(async (req) => {
    need(req.user, MSG);
    const b = req.body || {}; const platform = ctx.clean(b.platform, 20);
    if (typeof b.csv !== 'string') bad('Paste or choose a CSV. Columns: ' + CSV_COLS + '.');
    const out = await importCsv(req.user.id, platform, b.csv);
    await audit(req.user.id, 'mk.spend.import', 'mk_spend:' + platform, { added: out.added, updated: out.updated, skipped: out.skipped, errors: out.errors.length });
    return out;
  }));
  r.post('/spend/sync', h(async (req) => {
    need(req.user, MSG);
    const platform = ctx.clean((req.body || {}).platform, 20);
    const send = S(); if (platform && !send.PLATFORMS[platform]) bad('Unknown platform.');
    if (platform && !(await require('./integrations').cfg(send.PLATFORMS[platform].provider))) bad(`${send.PLATFORMS[platform].name} is not connected. Add its keys in Settings › Integrations.`);
    if (running) bad('A spend sync is already running. Try again in a minute.', 409);
    await audit(req.user.id, 'mk.spend.sync', 'mk_spend:' + (platform || 'all'), {});
    running = true;
    pull(platform || undefined).catch((e) => console.error('[mk_spend] sync', e.message)).finally(() => { running = false; });
    return { queued: true };
  }));
}

module.exports = { pull, importCsv, parseCsv, mockSpend, routes, CSV_COLS, etDay };
