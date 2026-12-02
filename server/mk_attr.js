// Marketing board: attribution and reports (docs/plans/marketing-board.md, sections 2.2, 2.3 and lane B).
//
// Credit: every mk_events row (signup, purchase, refund, chargeback, chargeback_won) gets one mk_credit row per touch it credits,
// under each of the five models. touch_id 0 means unattributed (no touch from that person in the lookback window).
// A refund or chargeback is credited with the weights of its purchase (same touches, same purchase time), so it comes off exactly
// the touches that earned the sale. is_new comes from the purchase's first_purchase. Signups have is_new NULL (they are people,
// not orders) and appear under every customer filter.
//
// Money in reports: revenue = purchases; refunds and chargebacks are positive amounts lost (chargebacks net of the ones won);
// netRevenue = revenue - refunds - chargebacks, i.e. the sum of the ledger amounts. Days are Eastern Time everywhere: event and
// credit days come from mk_events.day (the writer sets it in ET), and ranges are ET dates, inclusive.
// Revenue comes only from mk_events: lane A's syncLedger already leaves out test, points and mock orders.
// Spend = mk_spend (ad platforms) + affiliate commission (the amount affiliates.js records on each paid order in
// orders.meta.comm), counted as the cost of the 'affiliate' channel with the affiliate's code as its campaign. Read only.
const db = require('./db');
const { bizDate, bad } = require('./util');

const MODELS = ['first', 'last', 'linear', 'decay', 'position'];
const BY = ['platform', 'source', 'campaign', 'adset', 'ad', 'creative'];
const AD_PLATFORMS = ['meta', 'google', 'tiktok', 'x'];
const PN = { meta: 'Meta', google: 'Google', tiktok: 'TikTok', x: 'X', affiliate: 'Affiliates', email: 'Email', organic: 'Organic', referral: 'Referral', direct: 'Direct' };
const DEFAULTS = { requireTouch: true, windowDays: 28, lookbackDays: 90, halfLifeDays: 7, breakEvenRoas: 1, targetCac: null };
const DAY = 86400000;
const TZ = 'America/New_York';

// ---------- small helpers ----------
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const r4 = (x) => Math.round((Number(x) || 0) * 10000) / 10000;
const div = (a, b, f = r2) => (b ? f(a / b) : null);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(Date.parse(s + 'T00:00:00Z')).toISOString().slice(0, 10) === s;
const txt = (v, n = 120) => (v == null || typeof v === 'object' ? '' : String(v)).replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, n);
const pname = (p) => PN[p] || (p ? p.charAt(0).toUpperCase() + p.slice(1) : 'Unknown');
const fail = (msg, status = 400) => bad(msg, status);

// Runs query thunks at most n at a time, so a report never holds more than 3 of the 10 pool connections (checkout and sign-in
// share the pool)
async function upTo(n, fns) {
  const out = new Array(fns.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, fns.length) }, async () => { while (i < fns.length) { const k = i++; out[k] = await fns[k](); } }));
  return out;
}
const MAXQ = 3;

// Settings: lane A's mk_track.settings() when it exists; otherwise the section 2.1 defaults over kv mk.settings
async function settings() {
  try { const T = require('./mk_track'); if (T && typeof T.settings === 'function') return Object.assign({}, DEFAULTS, (await T.settings()) || {}); } catch (e) { /* fall back below */ }
  const row = await db.one("SELECT v FROM kv WHERE k='mk.settings'").catch(() => null);
  return Object.assign({}, DEFAULTS, (row && row.v) || {});
}

// ET date range from a query: from and to are YYYY-MM-DD, inclusive; default is the last 30 days ending today (ET)
function range(q = {}, days = 30) {
  const today = bizDate(); const to0 = txt(q.to, 10); const from0 = txt(q.from, 10);
  if (to0 && !isDay(to0)) fail('The end date must be a date like 2026-12-01.');
  if (from0 && !isDay(from0)) fail('The start date must be a date like 2026-11-01.');
  const to = to0 || today; const from = from0 || addDays(to, -(days - 1));
  if (from > to) fail('The start date must be on or before the end date.');
  if (dayDiff(from, to) > 1100) fail('Choose a range of three years or less.');
  return { from, to, tz: TZ };
}
const modelOf = (m) => { const x = txt(m, 20).toLowerCase(); if (!x) return 'last'; if (!MODELS.includes(x)) fail('Choose a model: first, last, linear, decay or position.'); return x; };

// ---------- the models (pure) ----------
// touches: [{id?, at, platform}], any order. Returns one weight per touch (same order). Touches after the event or older than
// the lookback get 0. The weights of the touches that count sum to exactly 1 (6 decimals, the column's precision); no touch
// in the window gives all zeros (the event is unattributed).
function weights(touches, eventAt, model, opts = {}) {
  const t = +new Date(eventAt); const look = (opts.lookbackDays == null ? DEFAULTS.lookbackDays : Number(opts.lookbackDays)) * DAY;
  const hl = Number(opts.halfLifeDays) > 0 ? Number(opts.halfLifeDays) : DEFAULTS.halfLifeDays;
  const out = touches.map(() => 0);
  const idx = touches.map((x, i) => ({ i, at: +new Date(x.at), id: Number(x.id) || 0, direct: (x.platform || 'direct') === 'direct' }))
    .filter((x) => x.at <= t && x.at >= t - look).sort((a, b) => a.at - b.at || a.id - b.id || a.i - b.i);
  const n = idx.length; if (!n) return out;
  const raw = new Array(n).fill(0);
  if (model === 'first') raw[0] = 1;
  else if (model === 'last') { let k = n - 1; while (k >= 0 && idx[k].direct) k--; raw[k < 0 ? n - 1 : k] = 1; }
  else if (model === 'linear') raw.fill(1 / n);
  else if (model === 'decay') { const w = idx.map((x) => Math.pow(2, -((t - x.at) / DAY) / hl)); const s = w.reduce((a, b) => a + b, 0); w.forEach((x, k) => { raw[k] = x / s; }); }
  else if (model === 'position') {
    if (n === 1) raw[0] = 1; else if (n === 2) { raw[0] = 0.5; raw[1] = 0.5; } else { raw[0] = 0.4; raw[n - 1] = 0.4; for (let k = 1; k < n - 1; k++) raw[k] = 0.2 / (n - 2); }
  } else throw new Error('Unknown model ' + model);
  const units = raw.map((w) => Math.round(w * 1e6)); let big = 0; units.forEach((u, k) => { if (u > units[big]) big = k; });
  units[big] += 1e6 - units.reduce((a, b) => a + b, 0);
  idx.forEach((x, k) => { out[x.i] = units[k] / 1e6; });
  return out;
}
// Splits an amount by weights in whole cents; the rounding remainder goes to the largest share, so the parts add up exactly
function split(amount, ws) {
  const c = Math.round(Number(amount) * 100); const parts = ws.map((w) => Math.round(c * w)); let big = 0; ws.forEach((w, k) => { if (w > ws[big]) big = k; });
  if (parts.length) parts[big] += c - parts.reduce((a, b) => a + b, 0);
  return parts.map((p) => p / 100);
}

// ---------- rebuilding credit ----------
const TOUCH_COLS = 't.id, t.at, t.platform, t.source, t.campaign, t.campaign_id, t.adset_id, t.ad_id, t.creative, t.aff_code';
async function touchesOf(uids, c = db) {
  if (!uids.length) return new Map();
  // a touch belongs to a person through its own user_id, or through the visitor (browser) that person signed in on
  const rows = await c.all(`SELECT t.user_id uid, ${TOUCH_COLS} FROM mk_touches t WHERE t.user_id = ANY($1::int[])
    UNION SELECT v.user_id uid, ${TOUCH_COLS} FROM mk_visitors v JOIN mk_touches t ON t.vid = v.vid WHERE v.user_id = ANY($1::int[]) AND t.user_id IS NULL`, [uids]);
  const m = new Map(); for (const r of rows) { if (!m.has(r.uid)) m.set(r.uid, []); m.get(r.uid).push(r); }
  return m;
}
function creditRows(ev, base, touches, s) {
  // base: the purchase whose weights a refund or chargeback uses (the event itself for purchases and signups)
  const at = base.at; const day = ev.day || bizDate(ev.at);
  const isNew = ev.kind === 'signup' ? null : base.kind === 'purchase' ? !!base.first_purchase : !!ev.first_purchase;
  const out = [];
  for (const model of MODELS) {
    const ws = weights(touches, at, model, s); const keep = []; ws.forEach((w, i) => { if (w > 0) keep.push(i); });
    if (!keep.length) { out.push({ event_id: ev.id, model, touch_id: 0, weight: 1, amount: Number(ev.amount), day, platform: null, source: null, campaign: null, campaign_id: null, adset_id: null, ad_id: null, creative: null, is_new: isNew }); continue; }
    const amts = split(ev.amount, keep.map((i) => ws[i]));
    keep.forEach((i, k) => { const t = touches[i];
      out.push({ event_id: ev.id, model, touch_id: t.id, weight: ws[i], amount: amts[k], day, platform: t.platform || 'direct', source: t.source || '', campaign: t.campaign || (t.aff_code ? String(t.aff_code).toUpperCase() : ''), campaign_id: t.campaign_id || '', adset_id: t.adset_id || '', ad_id: t.ad_id || '', creative: t.creative || '', is_new: isNew }); });
  }
  return out;
}
const EV_COLS = 'id, kind, user_id, order_code, amount, at, day, first_purchase';
// Writes the credit of a batch of events. One rebuild at a time: the lock is taken first and the purchases and touches are read
// inside the same transaction, so a rebuild that started earlier cannot commit credit on a touch that was forgotten meanwhile.
// Delete and insert, so running it again gives the same rows.
async function writeBatch(events, s) {
  if (!events.length) return 0;
  return db.tx(async (c) => {
    await c.q("SELECT pg_advisory_xact_lock(hashtext('mk_attr.rebuild'))");
    const uids = [...new Set(events.map((e) => e.user_id).filter((x) => x != null))];
    const codes = [...new Set(events.filter((e) => e.kind !== 'purchase' && e.kind !== 'signup' && e.order_code).map((e) => e.order_code))];
    const buys = new Map(); if (codes.length) (await c.all(`SELECT ${EV_COLS} FROM mk_events WHERE kind='purchase' AND order_code = ANY($1)`, [codes])).forEach((p) => buys.set(p.order_code, p));
    buys.forEach((p) => { if (p.user_id != null && !uids.includes(p.user_id)) uids.push(p.user_id); });
    const T = await touchesOf(uids, c); const rows = [];
    for (const ev of events) {
      const base = (ev.kind !== 'purchase' && ev.kind !== 'signup' && buys.get(ev.order_code)) || ev;
      rows.push(...creditRows(ev, base, T.get(base.user_id) || [], s));
    }
    await c.q('DELETE FROM mk_credit WHERE event_id = ANY($1::bigint[])', [events.map((e) => e.id)]);
    for (let i = 0; i < rows.length; i += 4000) {
      await c.q(`INSERT INTO mk_credit (event_id, model, touch_id, weight, amount, day, platform, source, campaign, campaign_id, adset_id, ad_id, creative, is_new)
        SELECT event_id, model, touch_id, weight, amount, day, platform, source, campaign, campaign_id, adset_id, ad_id, creative, is_new FROM json_populate_recordset(null::mk_credit, $1)
        ON CONFLICT (event_id, model, touch_id) DO UPDATE SET weight = EXCLUDED.weight, amount = EXCLUDED.amount, day = EXCLUDED.day, platform = EXCLUDED.platform, source = EXCLUDED.source,
          campaign = EXCLUDED.campaign, campaign_id = EXCLUDED.campaign_id, adset_id = EXCLUDED.adset_id, ad_id = EXCLUDED.ad_id, creative = EXCLUDED.creative, is_new = EXCLUDED.is_new`, [JSON.stringify(rows.slice(i, i + 4000))]);
    }
    return rows.length;
  });
}
// rebuild({events:[ids]}) the given ledger rows; rebuild({userId}) everything of one person (after a sign-in links a browser, or
// a visitor is forgotten); rebuild({all:true}) everything. Returns { events, credits }.
async function rebuild(o = {}) {
  const s = await settings(); let nE = 0; let nC = 0;
  const run = async (evs) => { nE += evs.length; nC += await writeBatch(evs, s); };
  if (Array.isArray(o.events)) {
    const ids = o.events.map(Number).filter((x) => Number.isSafeInteger(x) && x > 0);
    for (let i = 0; i < ids.length; i += 2000) await run(await db.all(`SELECT ${EV_COLS} FROM mk_events WHERE id = ANY($1::bigint[]) ORDER BY id`, [ids.slice(i, i + 2000)]));
  } else if (o.userId != null) {
    const uid = Number(o.userId); if (!Number.isSafeInteger(uid)) return { events: 0, credits: 0 };
    // the person's own events, and refunds or chargebacks of their purchases (same order code)
    await run(await db.all(`SELECT ${EV_COLS} FROM mk_events WHERE user_id = $1 OR order_code IN (SELECT order_code FROM mk_events WHERE user_id = $1 AND kind='purchase') ORDER BY id`, [uid]));
  } else if (o.all) {
    const users = (await db.all('SELECT DISTINCT user_id FROM mk_events WHERE user_id IS NOT NULL ORDER BY 1')).map((r) => r.user_id);
    for (let i = 0; i < users.length; i += 400) await run(await db.all(`SELECT ${EV_COLS} FROM mk_events WHERE user_id = ANY($1::int[]) ORDER BY id`, [users.slice(i, i + 400)]));
    await run(await db.all(`SELECT ${EV_COLS} FROM mk_events WHERE user_id IS NULL ORDER BY id`));
    // credit rows whose event is gone from the ledger
    await db.q('DELETE FROM mk_credit c WHERE NOT EXISTS (SELECT 1 FROM mk_events e WHERE e.id = c.event_id)');
  }
  return { events: nE, credits: nC };
}

// ---------- spend ----------
// Affiliate commission recorded on paid orders that are in the ledger (so the same orders count as for revenue), by ET day and code
async function affSpend(from, to, f = {}) {
  if (f.platform && f.platform !== 'affiliate') return [];
  const rows = await db.all(`SELECT (o.paid_at AT TIME ZONE '${TZ}')::date d, upper(COALESCE(NULLIF(o.meta->'comm'->>'code',''), '')) code, (o.meta->'comm'->>'aff')::int aff, SUM((o.meta->'comm'->>'amt')::numeric)::float amt
    FROM orders o JOIN mk_events e ON e.ext_key = 'purchase:' || o.code
    WHERE o.status = 'paid' AND o.paid_at >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND o.paid_at < ($2::date + 1)::timestamp AT TIME ZONE '${TZ}'
      AND o.meta->'comm'->>'aff' IS NOT NULL AND (o.meta->'comm'->>'amt') IS NOT NULL AND COALESCE(o.meta->>'chargeback','') NOT IN ('lost','accepted')
    GROUP BY 1, 2, 3`, [from, to]);
  if (rows.some((r) => !r.code)) {
    const L = ((await db.one("SELECT v FROM kv WHERE k='list.affiliates'")) || {}).v || []; const code = new Map((Array.isArray(L) ? L : []).filter((x) => x && x.user).map((x) => [Number(x.user), String(x.code || '').toUpperCase()]));
    rows.forEach((r) => { if (!r.code) r.code = code.get(r.aff) || 'AFFILIATE-' + r.aff; });
  }
  return rows.filter((r) => !f.campaign || r.code === f.campaign).filter(() => !f.adset).map((r) => ({ d: r.d, code: r.code, amt: Number(r.amt) || 0 }));
}

// ---------- report ----------
// Group columns per breakdown. ck = the campaign key: the platform's campaign id, else the campaign name, else (touches) the
// affiliate code, which is what credit rows store as the campaign of an affiliate touch.
function groupCols(by, a, touch) {
  const p = `COALESCE(${a}platform,'')`;
  const ck = touch ? `COALESCE(NULLIF(${a}campaign_id,''), NULLIF(${a}campaign,''), upper(NULLIF(${a}aff_code,'')), '')` : `COALESCE(NULLIF(${a}campaign_id,''), NULLIF(${a}campaign,''), '')`;
  const as = `COALESCE(${a}adset_id,'')`;
  return { platform: [p], source: [p, `COALESCE(${a}source,'')`], campaign: [p, ck], adset: [p, ck, as], ad: [p, ck, as, `COALESCE(${a}ad_id,'')`], creative: [p, `COALESCE(${a}creative,'')`] }[by];
}
function filterSql(f, a, touch, args) {
  const g = groupCols('ad', a, touch); const w = [];
  if (f.platform) { args.push(f.platform); w.push(`${g[0]} = $${args.length}`); }
  if (f.campaign) { args.push(f.campaign); w.push(`${g[1]} = $${args.length}`); }
  if (f.adset) { args.push(f.adset); w.push(`${g[2]} = $${args.length}`); }
  return w.length ? ' AND ' + w.join(' AND ') : '';
}
function filtersOf(q) {
  const f = { platform: txt(q.platform, 40).toLowerCase(), campaign: txt(q.campaign_id != null ? q.campaign_id : q.campaign, 200), adset: txt(q.adset_id != null ? q.adset_id : q.adset, 200) };
  return f;
}
const custSql = (cust) => (cust === 'new' ? ' AND (cr.is_new IS NULL OR cr.is_new)' : cust === 'returning' ? ' AND (cr.is_new IS NULL OR NOT cr.is_new)' : '');
// Customer-level value: each new customer's net revenue in the 90 days from their first purchase
const LTV_CTE = `lt AS (SELECT f.user_id, SUM(x.amount)::float v FROM mk_events f JOIN mk_events x ON x.user_id = f.user_id AND x.kind <> 'signup' AND x.at >= f.at AND x.at < f.at + interval '90 days'
  WHERE f.kind = 'purchase' AND f.first_purchase AND f.day BETWEEN $2 AND $3 GROUP BY f.user_id)`;

async function creditAgg(by, model, r, cust, f) {
  const g = groupCols(by, 'cr.', false); const args = [model, r.from, r.to]; const fs = filterSql(f, 'cr.', false, args);
  const gs = g.map((x, i) => `${x} g${i}`).join(', '); const gn = g.map((x, i) => 'g' + i).join(', ');
  return db.all(`WITH ${LTV_CTE},
    c AS (SELECT ${gs}, cr.campaign cname, e.kind, e.user_id, cr.weight::float w, cr.amount::float a, cr.is_new, lt.v ltv
      FROM mk_credit cr JOIN mk_events e ON e.id = cr.event_id LEFT JOIN lt ON lt.user_id = e.user_id AND e.kind = 'purchase' AND cr.is_new
      WHERE cr.model = $1 AND cr.day BETWEEN $2 AND $3 AND cr.touch_id <> 0${custSql(cust)}${fs}),
    u AS (SELECT ${gn}, max(cname) cname, user_id,
      SUM(w) FILTER (WHERE kind = 'signup') signups, SUM(w) FILTER (WHERE kind = 'purchase') orders, SUM(a) FILTER (WHERE kind = 'purchase') revenue,
      -SUM(a) FILTER (WHERE kind = 'refund') refunds, -SUM(a) FILTER (WHERE kind IN ('chargeback','chargeback_won')) chargebacks,
      SUM(w) FILTER (WHERE kind = 'purchase' AND is_new) newc, MAX(w) FILTER (WHERE kind = 'purchase' AND NOT is_new) retc, SUM(w * ltv) FILTER (WHERE kind = 'purchase' AND is_new) ltvsum
      FROM c GROUP BY ${gn}, user_id)
    SELECT ${gn}, max(cname) cname, SUM(signups) signups, SUM(orders) orders, SUM(revenue) revenue, SUM(refunds) refunds, SUM(chargebacks) chargebacks,
      SUM(newc) newc, SUM(retc) retc, SUM(ltvsum) ltvsum FROM u GROUP BY ${gn}`, args);
}
async function spendAgg(by, r, f) {
  const g = groupCols(by === 'source' ? 'platform' : by, '', false); const args = [r.from, r.to]; const fs = filterSql(f, '', false, args);
  return db.all(`SELECT ${g.map((x, i) => `${x} g${i}`).join(', ')}, max(campaign) cname, max(adset) aname, max(ad) adname, SUM(spend)::float spend, SUM(clicks)::float clicks
    FROM mk_spend WHERE day BETWEEN $1 AND $2${fs} GROUP BY ${g.map((x, i) => i + 1).join(', ')}`, args);
}
async function touchAgg(by, r, f) {
  const g = groupCols(by, '', true); const args = [r.from, r.to]; const fs = filterSql(f, '', true, args);
  return db.all(`SELECT ${g.map((x, i) => `${x} g${i}`).join(', ')}, max(campaign) cname, max(adset) aname, max(ad) adname, count(*)::int visits, (count(*) FILTER (WHERE kind = 'click'))::int clicks
    FROM mk_touches WHERE day BETWEEN $1 AND $2${fs} GROUP BY ${g.map((x, i) => i + 1).join(', ')}`, args);
}
function finish(x) {
  const net = r2(x.revenue - x.refunds - x.chargebacks);
  const o = { spend: r2(x.spend), clicks: Math.round(x.clicks), visits: Math.round(x.visits), signups: r2(x.signups), orders: r2(x.orders), revenue: r2(x.revenue), refunds: r2(x.refunds), chargebacks: r2(x.chargebacks), netRevenue: net,
    roas: div(net, x.spend), cac: x.newc ? r2(x.spend / x.newc) : null, ltv: x.newc ? r2(x.ltvsum / x.newc) : null, newCustomers: r2(x.newc), returningCustomers: r2(x.retc) };
  return o;
}
const ZERO = () => ({ spend: 0, clicks: 0, spendClicks: 0, touchClicks: 0, visits: 0, signups: 0, orders: 0, revenue: 0, refunds: 0, chargebacks: 0, newc: 0, retc: 0, ltvsum: 0 });

async function report(q = {}) {
  const r = range(q); const model = modelOf(q.model);
  const by = txt(q.by, 20) || 'platform'; if (!BY.includes(by)) fail('Choose a breakdown: platform, source, campaign, adset, ad or creative.');
  const cust = txt(q.cust, 20) || 'all'; if (!['all', 'new', 'returning'].includes(cust)) fail('Choose customers: all, new or returning.');
  const f = filtersOf(q); const filtered = !!(f.platform || f.campaign || f.adset);
  const unArgs = [model, r.from, r.to];
  const [cr, sp, tc, af, un, ret] = await upTo(MAXQ, [() => creditAgg(by, model, r, cust, f), () => spendAgg(by, r, f), () => touchAgg(by, r, f), () => affSpend(r.from, r.to, f),
    () => filtered ? null : db.one(`WITH ${LTV_CTE} SELECT (count(*) FILTER (WHERE e.kind = 'purchase'))::int orders, COALESCE(SUM(cr.amount) FILTER (WHERE e.kind = 'purchase'), 0)::float revenue,
      COALESCE(-SUM(cr.amount) FILTER (WHERE e.kind = 'refund'), 0)::float refunds, COALESCE(-SUM(cr.amount) FILTER (WHERE e.kind IN ('chargeback','chargeback_won')), 0)::float chargebacks,
      COALESCE(SUM(cr.weight) FILTER (WHERE e.kind = 'purchase' AND cr.is_new), 0)::float newc, COALESCE(SUM(cr.weight * lt.v) FILTER (WHERE e.kind = 'purchase' AND cr.is_new), 0)::float ltvsum
      FROM mk_credit cr JOIN mk_events e ON e.id = cr.event_id LEFT JOIN lt ON lt.user_id = e.user_id
      WHERE cr.model = $1 AND cr.day BETWEEN $2 AND $3 AND cr.touch_id = 0${custSql(cust)}`, unArgs),
    // returning customers in the totals: people, counted once, the same under every model and as in /summary
    () => filtered || cust === 'new' ? null : db.one("SELECT (count(DISTINCT user_id) FILTER (WHERE kind = 'purchase' AND NOT first_purchase))::int n FROM mk_events WHERE day BETWEEN $1 AND $2", [r.from, r.to])]);
  const rows = new Map(); const n = groupCols(by, '', false).length;
  const keyOf = (x) => { const k = []; for (let i = 0; i < n; i++) k.push(x['g' + i] == null ? '' : String(x['g' + i])); return k; };
  const get = (k) => { const s = k.join('|'); if (!rows.has(s)) rows.set(s, Object.assign(ZERO(), { k, names: {} })); return rows.get(s); };
  const name = (row, x) => { ['cname', 'aname', 'adname'].forEach((c) => { if (x[c] && !row.names[c]) row.names[c] = x[c]; }); };
  for (const x of cr) { const row = get(keyOf(x)); name(row, x); ['signups', 'orders', 'revenue', 'refunds', 'chargebacks', 'newc', 'retc', 'ltvsum'].forEach((c) => { row[c] += Number(x[c]) || 0; }); }
  for (const x of tc) { const row = get(keyOf(x)); name(row, x); row.visits += x.visits; row.touchClicks += x.clicks; }
  if (by === 'source') {
    // spend has no source: a platform's spend is shared among its sources by their share of its tracked clicks
    const clicks = new Map(); for (const x of tc) { if (!AD_PLATFORMS.includes(x.g0)) continue; clicks.set(x.g0, (clicks.get(x.g0) || []).concat([[x.g1, x.clicks]])); }
    for (const x of sp) {
      const list = (clicks.get(x.g0) || []).filter((c) => c[1] > 0); const tot = list.reduce((a, c) => a + c[1], 0);
      if (!tot) { const row = get([x.g0, x.g0]); row.spend += x.spend; row.spendClicks += x.clicks; continue; }
      list.forEach(([src, c]) => { const row = get([x.g0, src]); row.spend += x.spend * c / tot; row.spendClicks += x.clicks * c / tot; });
    }
  } else for (const x of sp) { const row = get(keyOf(x)); name(row, x); row.spend += x.spend; row.spendClicks += x.clicks; }
  for (const x of af) {
    const k = { platform: ['affiliate'], source: ['affiliate', 'affiliate'], campaign: ['affiliate', x.code], adset: ['affiliate', x.code, ''], ad: ['affiliate', x.code, '', ''], creative: ['affiliate', ''] }[by];
    get(k).spend += x.amt;
  }
  // names of ad sets and ads with credit but no spend or visit in the range
  const need = [...rows.values()].filter((x) => (by === 'adset' && !x.names.aname && x.k[2]) || (by === 'ad' && !x.names.adname && x.k[3]) || ((by === 'campaign' || by === 'adset' || by === 'ad') && !x.names.cname && x.k[1]));
  if (need.length) {
    const ids = [...new Set(need.flatMap((x) => x.k.slice(1)).filter(Boolean))];
    const nm = await db.all(`SELECT DISTINCT ON (k) k, n FROM (SELECT campaign_id k, campaign n, updated_at t FROM mk_spend WHERE campaign_id = ANY($1) UNION ALL SELECT adset_id, adset, updated_at FROM mk_spend WHERE adset_id = ANY($1) UNION ALL SELECT ad_id, ad, updated_at FROM mk_spend WHERE ad_id = ANY($1)) s WHERE n <> '' ORDER BY k, t DESC`, [ids]);
    const m = new Map(nm.map((x) => [x.k, x.n]));
    need.forEach((x) => { if (!x.names.cname && m.get(x.k[1])) x.names.cname = m.get(x.k[1]); if (!x.names.aname && m.get(x.k[2])) x.names.aname = m.get(x.k[2]); if (!x.names.adname && m.get(x.k[3])) x.names.adname = m.get(x.k[3]); });
  }
  const out = []; const T = ZERO();
  for (const x of rows.values()) {
    const p = x.k[0]; const isAd = AD_PLATFORMS.includes(p); x.clicks = isAd ? x.spendClicks : x.touchClicks;
    Object.keys(T).forEach((c) => { T[c] += x[c] || 0; });
    const campLabel = x.names.cname || x.k[1] || pname(p) + ' (No Campaign)'; const adsetLabel = x.names.aname || x.k[2] || 'No Ad Set';
    const label = by === 'platform' ? pname(p) : by === 'source' ? (x.k[1] || pname(p)) + (x.k[1] && x.k[1] !== p ? ' · ' + pname(p) : '') : by === 'campaign' ? campLabel : by === 'adset' ? adsetLabel : by === 'ad' ? (x.names.adname || x.k[3] || 'No Ad') : (x.k[1] || pname(p) + ' (No Creative)');
    const row = Object.assign({ key: x.k.join('|'), label, platform: p, ids: { campaign: by === 'campaign' || by === 'adset' || by === 'ad' ? x.k[1] : null, adset: by === 'adset' || by === 'ad' ? x.k[2] : null, ad: by === 'ad' ? x.k[3] : null } }, finish(x));
    if (by === 'source') row.source = x.k[1];
    if (by === 'creative') row.creative = x.k[1];
    if (by === 'adset' || by === 'ad') row.labels = { campaign: campLabel, adset: adsetLabel };
    out.push(row);
  }
  out.sort((a, b) => b.netRevenue - a.netRevenue || b.spend - a.spend || a.label.localeCompare(b.label));
  const U = un ? { orders: un.orders, revenue: r2(un.revenue), netRevenue: r2(un.revenue - un.refunds - un.chargebacks) } : { orders: 0, revenue: 0, netRevenue: 0 };
  // totals: every row plus the unattributed sales, so they are the same under every model
  if (un) { T.orders += un.orders; T.revenue += un.revenue; T.refunds += un.refunds; T.chargebacks += un.chargebacks; T.newc += un.newc; T.ltvsum += un.ltvsum; T.retc = ret ? ret.n : 0; }
  T.clicks = out.reduce((a, x) => a + x.clicks, 0);
  return { range: r, model, by, cust, filters: { platform: f.platform || null, campaign_id: f.campaign || null, adset_id: f.adset || null }, rows: out, totals: finish(T), unattributed: U };
}

// ---------- summary ----------
async function summary(q = {}) {
  const r = range(q); const model = modelOf(q.model); const args = [r.from, r.to]; const st = await settings();
  const [ev, days, spend, af, ltv, cons, anon, matched] = await upTo(MAXQ, [
    () => db.one(`SELECT COALESCE(SUM(amount) FILTER (WHERE kind = 'purchase'), 0)::float revenue, COALESCE(-SUM(amount) FILTER (WHERE kind = 'refund'), 0)::float refunds,
      COALESCE(-SUM(amount) FILTER (WHERE kind IN ('chargeback','chargeback_won')), 0)::float chargebacks, (count(*) FILTER (WHERE kind = 'purchase'))::int orders,
      (count(*) FILTER (WHERE kind = 'purchase' AND first_purchase))::int newc, (count(DISTINCT user_id) FILTER (WHERE kind = 'purchase' AND NOT first_purchase))::int retc
      FROM mk_events WHERE day BETWEEN $1 AND $2`, args),
    () => db.all(`SELECT day d, COALESCE(SUM(amount) FILTER (WHERE kind = 'purchase'), 0)::float revenue, COALESCE(SUM(amount) FILTER (WHERE kind <> 'signup'), 0)::float net, (count(*) FILTER (WHERE kind = 'purchase'))::int orders
      FROM mk_events WHERE day BETWEEN $1 AND $2 GROUP BY day`, args),
    () => db.all('SELECT day d, SUM(spend)::float spend FROM mk_spend WHERE day BETWEEN $1 AND $2 GROUP BY day', args),
    () => affSpend(r.from, r.to),
    () => db.one(`WITH ${LTV_CTE.replace(/\$2/g, '$1').replace(/\$3/g, '$2')} SELECT count(*)::int n, COALESCE(AVG(v), 0)::float v FROM lt`, args),
    () => db.one('SELECT count(DISTINCT vid)::int n FROM mk_touches WHERE day BETWEEN $1 AND $2', args),
    () => db.one('SELECT COALESCE(SUM(n), 0)::int n FROM visits WHERE day BETWEEN $1 AND $2', args),
    () => db.one(`SELECT (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM mk_credit c WHERE c.event_id = e.id AND c.model = $3 AND c.touch_id <> 0)))::int n FROM mk_events e WHERE e.kind = 'purchase' AND e.day BETWEEN $1 AND $2`, [r.from, r.to, model]),
  ]);
  const byD = new Map(); const at = (d) => { if (!byD.has(d)) byD.set(d, { d, spend: 0, revenue: 0, netRevenue: 0, orders: 0 }); return byD.get(d); };
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) at(d);
  days.forEach((x) => { const o = at(x.d); o.revenue = x.revenue; o.netRevenue = x.net; o.orders = x.orders; });
  spend.forEach((x) => { at(x.d).spend += x.spend; }); af.forEach((x) => { at(x.d).spend += x.amt; });
  const byDay = [...byD.values()].sort((a, b) => (a.d < b.d ? -1 : 1)).map((x) => ({ d: x.d, spend: r2(x.spend), revenue: r2(x.revenue), netRevenue: r2(x.netRevenue), orders: x.orders }));
  const totSpend = r2(byDay.reduce((a, x) => a + x.spend, 0)); const net = r2(ev.revenue - ev.refunds - ev.chargebacks);
  return { range: r, model,
    totals: { spend: totSpend, revenue: r2(ev.revenue), refunds: r2(ev.refunds), chargebacks: r2(ev.chargebacks), netRevenue: net, orders: ev.orders, newCustomers: ev.newc, returningCustomers: ev.retc,
      roas: div(net, totSpend), cac: div(totSpend, ev.newc), ltv90: ltv.n ? r2(ltv.v) : null },
    byDay,
    tracking: { enabled: st.tracking === true, consentedVisitors: cons.n, anonVisits: anon.n, matchRate: ev.orders ? r4(matched.n / ev.orders) : null, unattributedOrders: ev.orders - matched.n } };
}

// ---------- cohorts ----------
// Customers grouped by the ET week (Monday) or month of their first purchase, and by the channel credited with it under the model.
// ltv.dN = average net revenue per customer within N days of the first purchase (d0 = the first purchase's ET day);
// roas.dN = that revenue over the cohort's spend in its week or month. A figure is null until every customer in the cohort has
// had N days (N days after the period's last day, or the range's end if sooner).
async function cohorts(q = {}) {
  const r = range(q, 180); const model = modelOf(q.model);
  const per = txt(q.by, 10) || 'week'; if (!['week', 'month'].includes(per)) fail('Choose cohorts by week or month.');
  const dim = txt(q.dim, 20) || 'platform'; if (!['platform', 'source', 'campaign'].includes(dim)) fail('Choose a breakdown: platform, source or campaign.');
  const g = groupCols(dim, 'cr.', false); const gs = g.map((x, i) => `${x} g${i}`).join(', '); const gn = g.map((x, i) => 'g' + i).join(', ');
  const fmt = per === 'week' ? 'YYYY-MM-DD' : 'YYYY-MM';
  const N = [0, 7, 30, 60, 90];
  const rows = await db.all(`WITH f AS (SELECT e.user_id, e.at, e.day, to_char(date_trunc('${per}', e.day::timestamp), '${fmt}') cohort, cr.touch_id = 0 un, ${gs}, cr.campaign cname, cr.weight::float w
      FROM mk_credit cr JOIN mk_events e ON e.id = cr.event_id WHERE cr.model = $1 AND e.kind = 'purchase' AND e.first_purchase AND cr.day BETWEEN $2 AND $3),
    p AS (SELECT DISTINCT user_id, at, day FROM f),
    v AS (SELECT p.user_id, ${N.map((n) => (n === 0 ? 'COALESCE(SUM(x.amount) FILTER (WHERE x.day = p.day), 0)::float v0' : `COALESCE(SUM(x.amount) FILTER (WHERE x.at < p.at + interval '${n} days'), 0)::float v${n}`)).join(', ')}
      FROM p JOIN mk_events x ON x.user_id = p.user_id AND x.kind <> 'signup' AND x.at >= p.at GROUP BY p.user_id)
    SELECT cohort, bool_or(un) un, ${gn}, max(cname) cname, SUM(w) customers, ${N.map((n) => `SUM(w * v.v${n}) s${n}`).join(', ')}
    FROM f JOIN v ON v.user_id = f.user_id GROUP BY cohort, un, ${gn}`, [model, r.from, r.to]);
  // spend per period and channel (spend inside the range only)
  const sg = groupCols(dim === 'source' ? 'platform' : dim, '', false);
  const [sp, cl, af] = await upTo(MAXQ, [
    () => db.all(`SELECT to_char(date_trunc('${per}', day::timestamp), '${fmt}') cohort, ${sg.map((x, i) => `${x} g${i}`).join(', ')}, SUM(spend)::float spend FROM mk_spend WHERE day BETWEEN $1 AND $2 GROUP BY 1, ${sg.map((x, i) => i + 2).join(', ')}`, [r.from, r.to]),
    () => dim === 'source' ? db.all(`SELECT to_char(date_trunc('${per}', day::timestamp), '${fmt}') cohort, platform g0, COALESCE(source,'') g1, count(*)::int n FROM mk_touches WHERE kind = 'click' AND day BETWEEN $1 AND $2 GROUP BY 1, 2, 3`, [r.from, r.to]) : [],
    () => affSpend(r.from, r.to)]);
  const cost = new Map(); const add = (c, k, v) => { const s = c + '|' + k.join('|'); cost.set(s, (cost.get(s) || 0) + v); };
  const periodOf = (d) => (per === 'month' ? d.slice(0, 7) : addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7)));
  if (dim === 'source') {
    for (const x of sp) { const list = cl.filter((c) => c.cohort === x.cohort && c.g0 === x.g0 && c.n > 0); const tot = list.reduce((a, c) => a + c.n, 0);
      if (!tot) add(x.cohort, [x.g0, x.g0], x.spend); else list.forEach((c) => add(x.cohort, [x.g0, c.g1], x.spend * c.n / tot)); }
  } else sp.forEach((x) => add(x.cohort, dim === 'platform' ? [x.g0] : [x.g0, x.g1], x.spend));
  af.forEach((x) => add(periodOf(x.d), dim === 'platform' ? ['affiliate'] : dim === 'source' ? ['affiliate', 'affiliate'] : ['affiliate', x.code], x.amt));
  const today = bizDate(); const n = g.length;
  const out = rows.map((x) => {
    const k = []; for (let i = 0; i < n; i++) k.push(x['g' + i] || '');
    // the last day a customer of this period could have first bought (the period's end, or the range's end if sooner)
    const start = per === 'month' ? x.cohort + '-01' : x.cohort; const pend = per === 'month' ? addDays(addDays(start, 32).slice(0, 7) + '-01', -1) : addDays(start, 6); const end = pend < r.to ? pend : r.to; const c = x.un ? 0 : r2(cost.get(x.cohort + '|' + k.join('|')) || 0);
    const label = x.un ? 'Unattributed' : dim === 'platform' ? pname(k[0]) : dim === 'source' ? (k[1] || pname(k[0])) + (k[1] && k[1] !== k[0] ? ' · ' + pname(k[0]) : '') : (x.cname || k[1] || pname(k[0]) + ' (No Campaign)');
    const ltv = {}; const roas = {};
    N.forEach((d) => { const ready = dayDiff(end, today) >= d; ltv['d' + d] = ready && x.customers ? r2(x['s' + d] / x.customers) : null; roas['d' + d] = ready && c ? r2(x['s' + d] / c) : null; });
    return { cohort: x.cohort, dim: label, key: x.un ? '' : k.join('|'), platform: x.un ? null : k[0], customers: r2(x.customers), cost: c, ltv, roas };
  });
  out.sort((a, b) => (a.cohort < b.cohort ? 1 : a.cohort > b.cohort ? -1 : b.customers - a.customers));
  return { range: r, model, by: per, dimension: dim, cohorts: out };
}

// ---------- by source, customer level (for Insights) ----------
// For each source: the credited purchases placed in the range, how many of them were later refunded or charged back (and not
// won back), and each new customer's credited share with their 90-day net revenue.
async function sourceStats(r, model) {
  const rows = await db.all(`WITH ${LTV_CTE},
    lost AS (SELECT order_code FROM mk_events WHERE kind IN ('refund','chargeback','chargeback_won') AND order_code IS NOT NULL GROUP BY order_code
      HAVING bool_or(kind = 'refund') OR (bool_or(kind = 'chargeback') AND NOT bool_or(kind = 'chargeback_won')))
    SELECT COALESCE(cr.platform,'') p, COALESCE(cr.source,'') s, cr.weight::float w, cr.is_new, lt.v, lost.order_code IS NOT NULL bad
      FROM mk_credit cr JOIN mk_events e ON e.id = cr.event_id LEFT JOIN lt ON lt.user_id = e.user_id AND cr.is_new LEFT JOIN lost ON lost.order_code = e.order_code
      WHERE cr.model = $1 AND cr.day BETWEEN $2 AND $3 AND cr.touch_id <> 0 AND e.kind = 'purchase'`, [model, r.from, r.to]);
  const m = new Map();
  for (const x of rows) {
    const k = x.p + '|' + x.s; if (!m.has(k)) m.set(k, { key: k, platform: x.p, source: x.s, label: (x.s || pname(x.p)) + (x.s && x.s !== x.p ? ' · ' + pname(x.p) : ''), orders: 0, refunded: 0, values: [] });
    const o = m.get(k); o.orders += x.w; if (x.bad) o.refunded += x.w; if (x.is_new && x.v != null) o.values.push({ w: x.w, v: x.v });
  }
  return [...m.values()];
}

// ---------- routes ----------
const MSG = { msg: 'Only admins and finance can see marketing reports.' };
function routes(r, ctx) {
  const { h, need } = ctx;
  r.get('/summary', h(async (req) => { need(req.user, 'finance', MSG); return summary(req.query); }));
  r.get('/report', h(async (req) => { need(req.user, 'finance', MSG); return report(req.query); }));
  r.get('/cohorts', h(async (req) => { need(req.user, 'finance', MSG); return cohorts(req.query); }));
}

module.exports = { MODELS, BY, AD_PLATFORMS, DEFAULTS, weights, split, rebuild, summary, report, cohorts, sourceStats, settings, range, routes, affSpend, _: { addDays, dayDiff, pname, r2 } };
