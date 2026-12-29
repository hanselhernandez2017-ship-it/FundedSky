// Risk detectors. Scans trades, sessions, payout methods, identities and payouts, and keeps alerts in kv store.risk.alerts.
// Each alert has a stable key so a re-scan updates it instead of making a new one; status set by staff is kept.
// A detection rule's "What It Does" (act) is carried out once, when the scan raises a NEW alert (act() below):
//   hold  - the trader's payouts waiting for review go on Risk hold, and new approvals for them are refused until the alert is decided
//   pause - new trades are paused on the alert's accounts
//   close - never closes anything on its own (the owner has not approved automatic closes): hold + pause, and the alert is raised
//           as High with "Recommended: Close the Account" for staff to decide
// What the scan did is kept in kv risk.auto (by alert key, not reachable through the board store) and undone when staff decide the
// alert (release), except anything staff held or paused themselves. Mock and demo traders are never acted on.
const db = require('./db');

const DEF = {
  hedge: { on: true, th: [60, 3], sev: 'high', act: 'hold' }, copy: { on: true, th: [3, 10, 80], sev: 'high', act: 'hold' }, group: { on: true, th: [3, 5, 3], sev: 'high', act: 'hold' },
  share: { on: true, th: [2], sev: 'medium', act: 'alert' }, payment: { on: true, th: [2], sev: 'high', act: 'hold' }, hft: { on: true, th: [1, 60], sev: 'medium', act: 'alert' },
  news: { on: true, th: [2], sev: 'medium', act: 'alert' }, contracts: { on: true, th: [0], sev: 'high', act: 'alert' }, martingale: { on: true, th: [3], sev: 'medium', act: 'alert' },
  allin: { on: true, th: [80], sev: 'low', act: 'alert' }, consistency: { on: true, th: [40], sev: 'low', act: 'alert' }, vpn: { on: true, th: [1], sev: 'medium', act: 'alert' },
  multi: { on: true, th: [5, 3], sev: 'high', act: 'hold' }, weekend: { on: true, th: [0], sev: 'medium', act: 'alert' }, chargeback: { on: true, th: [3], sev: 'medium', act: 'alert' }, payoutpat: { on: false, th: [70], sev: 'medium', act: 'alert' },
  review: { on: true, th: [0], sev: 'high', act: 'alert' },
  // SkyX (perpetuals) detectors
  lev: { on: true, th: [90, 1], sev: 'medium', act: 'alert' }, oi: { on: true, th: [80], sev: 'medium', act: 'alert' },
  funding: { on: true, th: [5, 5, 3], sev: 'medium', act: 'alert' }, latency: { on: true, th: [30, 75, 20], sev: 'high', act: 'hold' },
  // Trading engine (PTE) risk flags (pte_flags, written by server/pte/ingest.js): an extra signal, always Alert Only (ALERT_ONLY)
  engine: { on: true, th: [0], sev: 'medium', act: 'alert' }
};
// Rules that never hold, pause or close, whatever the board stored for them (the plan: engine flags are an extra signal only)
const ALERT_ONLY = ['engine'];
// the actions a rule may be set to (detectorList acts: Alert Only rules offer only 'alert')
const ACTS = ['alert', 'hold', 'pause', 'close'];
// Futures-only detectors (contract limits, the CME daily close and weekend, news windows) no longer run. Their old alerts stay in the
// store and stay readable; the entries stay in DEF so old alert types, names and audit lines still resolve.
const RETIRED = ['contracts', 'weekend', 'news'];
RETIRED.forEach((k) => { DEF[k].on = false; });
// Rules are Alert Only until staff choose otherwise, except the severe ones (SEVERE: hedging, copying and group trading across
// accounts, a shared card or payout wallet, a duplicate identity, fills ahead of price moves), which hold the trader's payouts by
// default (actSevere). OLD_ACT: the defaults before Alert Only, used once by actReset to tell a default the board saved from a
// choice staff made.
const OLD_ACT = { hedge: 'hold', copy: 'hold', payment: 'hold', contracts: 'close', consistency: 'hold', multi: 'hold', weekend: 'close', payoutpat: 'hold' };
const SEVERE = ['hedge', 'copy', 'group', 'payment', 'multi', 'latency'];
// Rule versions: when a detector's logic is corrected, its older alerts that no longer fire are closed with "Closed: rule corrected"
// (weekend 2: overnight means across the daily close in New York time, weekend across the Friday close; consistency 2: the plan's
// own rule on the payout cycle; news 2: orders opened inside the plan's news window around releases on the Settings list;
// consistency 3: only accounts with a payout waiting; multi 2: identities matched on the normalised name or the document;
// hedge, copy 2: perps positions instead of futures trades)
const RV = { weekend: 2, consistency: 3, news: 2, multi: 2, hedge: 2, copy: 2 };
// Risk > Settings defaults (the board shows the same ones)
const SET0 = { closeWhen: 'instant', slack: true, email: true, sla: '24', newsList: 'CPI, NFP, FOMC, EIA Crude, GDP, PCE' };
const OPEN_ST = ['new', 'investigating', 'second'];
const OPEN_PHASES = ['active', 'review', 'passed'];
const ACTOR = 'Risk Scan';
const kv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const put = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]);
const settings = async () => Object.assign({}, SET0, (await kv('store.risk.settings')) || {});
const ET = (d) => new Date(new Date(d).toLocaleString('en-US', { timeZone: 'America/New_York' }));
const tET = (d) => new Date(d).toLocaleTimeString('en-US', { hour12: false, timeZone: 'America/New_York' });
const dET = (d) => new Date(d).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const money = (v) => (v < 0 ? '−' : '+') + '$' + Math.abs(Math.round(v)).toLocaleString('en-US');
const short = (u) => `${u.first} ${(u.last || '').charAt(0)}.`;
// Mock and demo traders (server/mock.js, seed.js): detected like anyone, never acted on
const isTest = (u) => !u || (u.settings && (u.settings.mock === true || u.settings.demo === true)) || /\.fundedsky\.test$/i.test(String(u.email || ''));

// New York wall-clock parts of an instant, and the instant of a New York wall-clock time (daylight saving included)
const EFMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
const etParts = (t) => { const p = {}; EFMT.formatToParts(new Date(t)).forEach((x) => { p[x.type] = x.value; }); return { y: +p.year, mo: +p.month - 1, d: +p.day, h: +p.hour % 24, mi: +p.minute, wd: p.weekday }; };
function etInstant(y, mo, d, h, mi) {
  const want = Date.UTC(y, mo, d, h, mi); let t = want;
  for (let i = 0; i < 3; i++) { const p = etParts(t); const diff = want - Date.UTC(p.y, p.mo, p.d, p.h, p.mi); if (!diff) break; t += diff; }
  return t;
}
// The daily closes (closeAt, New York time, Monday to Friday) a position open from start to end was held across: [{ at, wd, day }].
// Closing during the close minute itself (16:55:xx) counts as flat at the close; grace adds minutes after it (detector threshold).
function closesCrossed(start, end, closeAt, grace) {
  const [ch, cm] = String(closeAt || '16:55').split(':').map(Number); const s = +new Date(start), e = +new Date(end); const out = [];
  if (!(e > s)) return out;
  const p0 = etParts(s), p1 = etParts(e); let day = Date.UTC(p0.y, p0.mo, p0.d); const last = Date.UTC(p1.y, p1.mo, p1.d);
  for (let i = 0; day <= last && i < 400; i++, day += 864e5) {
    const dd = new Date(day); const wd = dd.getUTCDay(); if (wd === 0 || wd === 6) continue;
    const at = etInstant(dd.getUTCFullYear(), dd.getUTCMonth(), dd.getUTCDate(), ch, cm || 0);
    if (s < at && e >= at + 60000 * (1 + (Number(grace) || 0))) out.push({ at, wd, day });
  }
  return out;
}
// Held across the Friday close into the weekend: a Friday close was crossed and the position was still open after that Friday
function overWeekend(crossed, end) { const p1 = etParts(end); const endDay = Date.UTC(p1.y, p1.mo, p1.d); return crossed.some((c) => c.wd === 5 && endDay > c.day); }
// News releases that count for the News Window detector: those named on Risk > Settings > High-Impact News (common short names
// match their calendar names); with the list empty, every release marked High in the News Calendar
const NEWS_ALIAS = { nfp: /non-?farm|payrolls|employment situation/i, 'eia crude': /crude/i, cpi: /\bCPI\b|consumer price/i, ppi: /\bPPI\b|producer price/i, fomc: /\bFOMC\b|fed(eral)? (funds|rate|interest)/i };
function newsCounts(name, impact, list) {
  if (!list.length) return /high/i.test(impact || '');
  return list.some((w) => { const al = NEWS_ALIAS[w.toLowerCase()]; return (al && al.test(name)) || new RegExp('(^|\\W)' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|\\W)', 'i').test(name); });
}

// One time (kv risk.act_reset): the board saves every rule's settings whenever one rule is changed, so the old defaults (hold,
// close) were stored for rules nobody chose an action for. A stored action other than Alert Only is kept only when the audit log
// shows staff picking it for that rule (the What It Does list, or a Thresholds save that changed it from the old default);
// everything else goes back to Alert Only.
const LABEL = { alert: ['Alert Only'], hold: ['Hold Payouts'], pause: ['Pause Trading'], close: ['Close the Account', 'Recommend Closing (Holds and Pauses Until Staff Decide)'] };
const NAMES = { weekend: ['Held Over the Weekend', 'Held Past the Close or Over the Weekend'], multi: ['Over the Account Limit', 'Duplicate Identity or Over the Account Limit'] };
async function actReset() {
  if (!(await db.one("INSERT INTO kv(k,v) VALUES('risk.act_reset', jsonb_build_object('at', now())) ON CONFLICT (k) DO NOTHING RETURNING k"))) return null;
  const stored = await kv('store.risk.detectors'); const reset = [], kept = [];
  if (stored && typeof stored === 'object') {
    const rows = await db.all("SELECT target FROM audit WHERE action='ui.risk.detection_rule_changed' ORDER BY id");
    const chosen = {};
    for (const { target } of rows) { const parts = String(target || '').split(' · '); const name = parts[0]; const lab = parts[parts.length - 1];
      const id = Object.keys(DEF).find((k) => (NAMES[k] || [NAME[k]]).includes(name)); const act = Object.keys(LABEL).find((k) => LABEL[k].includes(lab)); if (!id || !act) continue;
      // the What It Does list (Name · Label) is always a choice; a Thresholds save (Name · old → new · Label) only when it differs from the old default
      if (parts.length === 2 || act !== (OLD_ACT[id] || 'alert')) chosen[id] = act; else if (chosen[id] === undefined) chosen[id] = null; }
    const next = Object.assign({}, stored);
    Object.keys(next).forEach((id) => { const c = next[id]; if (!c || typeof c !== 'object' || !c.act || c.act === 'alert') return;
      if (chosen[id] && chosen[id] === c.act) kept.push(id); else { next[id] = Object.assign({}, c, { act: 'alert' }); reset.push(id); } });
    if (reset.length) await put('store.risk.detectors', next);
  }
  await put('risk.act_reset', { at: new Date().toISOString(), reset, kept });
  await require('./core').audit(null, 'risk.act_reset', reset.join(',') || 'none', { actor: ACTOR, reset, kept, note: 'Rules without a staff choice set to Alert Only' });
  return { reset, kept };
}
// One time (kv risk.act_severe), after actReset: the severe rules (SEVERE) now hold payouts by default. The board stores every rule's
// settings when one is saved, so a stored Alert Only on a severe rule is kept only when the audit log shows staff choosing Alert Only
// for that rule in the What It Does list; otherwise it becomes Hold Payouts. Any other stored action (pause, close) stays.
async function actSevere() {
  if (!(await db.one("INSERT INTO kv(k,v) VALUES('risk.act_severe', jsonb_build_object('at', now())) ON CONFLICT (k) DO NOTHING RETURNING k"))) return null;
  const stored = await kv('store.risk.detectors'); const set = [], kept = [];
  if (stored && typeof stored === 'object') {
    const rows = await db.all("SELECT target FROM audit WHERE action='ui.risk.detection_rule_changed' ORDER BY id"); const last = {};
    for (const { target } of rows) { const parts = String(target || '').split(' · '); if (parts.length !== 2) continue; const id = Object.keys(DEF).find((k) => (NAMES[k] || [NAME[k]]).includes(parts[0])); const act = Object.keys(LABEL).find((k) => LABEL[k].includes(parts[1])); if (id && act) last[id] = act; }
    const next = Object.assign({}, stored);
    SEVERE.forEach((id) => { const c = next[id]; if (!c || typeof c !== 'object' || (c.act && c.act !== 'alert')) return; if (last[id] === 'alert') { kept.push(id); return; } next[id] = Object.assign({}, c, { act: 'hold' }); set.push(id); });
    if (set.length) await put('store.risk.detectors', next);
  }
  await put('risk.act_severe', { at: new Date().toISOString(), set, kept });
  await require('./core').audit(null, 'risk.act_severe', set.join(',') || 'none', { actor: ACTOR, set, kept, note: 'Severe rules (hedging, copying, group trading, shared card or wallet, duplicate identity, fills ahead of price moves) set to Hold Payouts unless staff chose Alert Only' });
  return { set, kept };
}

// ---- SkyX (perps) detectors ----
const PERPS = () => require('./rules');
const H1 = 3600e3;
// Round trips from fills (oldest first): flat to flat, or flat to a side flip, on one market of one trade account (same split as journal_perps.roundTrips). { acct, market, open, close, sec, realized, fills }
function roundTrips(fills) {
  const by = {}; (fills || []).forEach((f) => { (by[f.acct_id + '|' + f.market] = by[f.acct_id + '|' + f.market] || []).push(f); });
  const out = [];
  Object.values(by).forEach((list) => {
    list.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    let net = 0, open = null, real = 0, n = 0;
    list.forEach((f) => {
      const sz = Number(f.sz) || 0, d = f.side === 'buy' ? sz : -sz, ts = +new Date(f.created_at);
      if (Math.abs(net) < 1e-9) { net = 0; open = ts; real = 0; n = 0; }
      const next = net + d; real += Number(f.realized) || 0; n++;
      // A fill that crosses zero (Reverse, or any over-close) ends this trip at its fill time and opens the next one with
      // the excess at the same time; its realized P&L belongs to the closing part, so the new trip starts at 0.
      const flat = Math.abs(next) < 1e-9, flipped = !flat && net !== 0 && Math.sign(next) !== Math.sign(net);
      if ((flat || flipped) && open != null) { out.push({ acct: f.acct_id, market: f.market, open, close: ts, sec: (ts - open) / 1000, realized: real, fills: n }); open = flat ? null : ts; real = 0; n = flat ? 0 : 1; }
      net = flat ? 0 : next;
    });
  });
  return out;
}
// th: { lev: [% of cap, positions], oi: [% of cap], funding: [min before, min after, hits], latency: [max seconds held, % won, round trips] }
// positions: [{ acct_id, market, sz, lev, rules }]; oiOf(market) -> { oi (coins), mark } or null; funding: [{ acct_id, market, hour, amount }]
function perpsDetect(o) {
  const th = o.th || {}; const on = o.on || {}; const out = []; const R = PERPS(); const nowIso = o.now || new Date().toISOString();
  const T = (k) => (Array.isArray(th[k]) ? th[k].map(Number) : DEF[k].th);
  if (on.lev !== false) { const [pc, minN] = T('lev'); const by = {};
    (o.positions || []).forEach((p) => { const cap = R.levCap(p.rules || {}, p.market); if (!(cap > 0) || !(Number(p.lev) >= cap * pc / 100)) return; (by[p.acct_id] = by[p.acct_id] || []).push([p, cap]); });
    Object.entries(by).filter(([, v]) => v.length >= minN).forEach(([acct, v]) => out.push({ type: 'lev', acct, when: nowIso,
      sum: `${v.length} open position${v.length === 1 ? '' : 's'} at ${pc}% or more of the leverage cap.`,
      ev: { h: ['Market', 'Leverage', 'Cap', 'Size'], rows: v.slice(0, 8).map(([p, cap]) => [p.market, p.lev + 'x', cap + 'x', String(Number(p.sz))]) },
      rec: 'Check whether the trader sizes every position to the limit. Near-cap leverage on several markets raises the chance of a breach.' })); }
  if (on.oi !== false && o.oiOf) { const [pc] = T('oi'); const by = {};
    (o.positions || []).forEach((p) => { let q = null; try { q = o.oiOf(p.market); } catch (e) { q = null; } if (!q || !(Number(q.oi) > 0)) return; const cap = Number((p.rules || {}).oiPct) > 0 ? Number(p.rules.oiPct) : 1; const share = Math.abs(Number(p.sz)) / Number(q.oi) * 100;
      if (share >= cap * pc / 100) (by[p.acct_id] = by[p.acct_id] || []).push([p, share, cap, q]); });
    Object.entries(by).forEach(([acct, v]) => out.push({ type: 'oi', acct, when: nowIso,
      sum: `${v.length} position${v.length === 1 ? '' : 's'} at ${pc}% or more of the open interest cap.`,
      ev: { h: ['Market', 'Size', 'Share of Open Interest', 'Cap'], rows: v.slice(0, 8).map(([p, sh, cap]) => [p.market, String(Math.abs(Number(p.sz))), sh.toFixed(3) + '%', cap + '%']) },
      rec: 'A position this large would move a real market. Check that the account is not relying on size the simulator could not fill.' })); }
  const trips = roundTrips(o.fills);
  if (on.funding !== false) { const [bef, aft, minN] = T('funding'); const by = {}; const fund = {};
    (o.funding || []).forEach((f) => { fund[f.acct_id + '|' + f.market + '|' + +new Date(f.hour)] = Number(f.amount); });
    trips.forEach((t) => { const h = Math.ceil(t.open / H1) * H1; if (h <= t.open) return;
      if (h - t.open > bef * 60000 || t.close < h || t.close - h > aft * 60000) return;
      const amt = fund[t.acct + '|' + t.market + '|' + h]; if (amt !== undefined && !(amt > 0)) return;
      (by[t.acct] = by[t.acct] || []).push([t, h, amt]); });
    Object.entries(by).filter(([, v]) => v.length >= minN).forEach(([acct, v]) => out.push({ type: 'funding', acct, when: nowIso,
      sum: `${v.length} positions opened within ${bef} minutes before funding and closed within ${aft} minutes after it.`,
      ev: { h: ['Market', 'Opened', 'Funding Hour', 'Closed'], rows: v.slice(0, 8).map(([t, h]) => [t.market, new Date(t.open).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', new Date(h).toISOString().slice(11, 16) + ' UTC', new Date(t.close).toISOString().slice(11, 16) + ' UTC']) },
      rec: 'Check whether the trader is collecting funding payments rather than trading a view.' })); }
  if (on.latency !== false) { const [maxSec, pcWin, minN] = T('latency'); const by = {};
    trips.forEach((t) => { (by[t.acct] = by[t.acct] || []).push(t); });
    Object.entries(by).forEach(([acct, ts]) => { const quick = ts.filter((t) => t.sec <= maxSec); if (quick.length < minN) return; const won = quick.filter((t) => t.realized > 0); const sh = won.length / quick.length * 100; if (sh < pcWin) return;
      out.push({ type: 'latency', acct, when: nowIso, sum: `${Math.round(sh)}% of ${quick.length} round trips closed within ${maxSec} seconds were winners.`,
        ev: { h: ['Round Trips', 'Held Up To', 'Winners', 'Realized'], rows: [[String(quick.length), maxSec + ' sec', Math.round(sh) + '%', money(quick.reduce((s2, t) => s2 + t.realized, 0))]] },
        rec: 'Check whether fills land just before price moves, which can mean the trader is using stale prices or a faster feed.' }); }); }
  return out;
}
// What the perps detectors read: prop accounts only (both engines: trade accounts on the trading engine, engine 'pte', have their
// fills mirrored into trade_fills by server/pte/ingest.js in journal order, a fill that crosses zero included, so roundTrips and
// riskperps split a Reverse the same way; their positions and funding hours are not mirrored, so the leverage, open-interest and
// funding-hour inputs only cover our own engine's accounts. No detector here needs market prices: latency reads fill times and
// realized P&L only). Prop accounts only (practice accounts have no FundedSky account to alert on). fills: since `since`;
// allFills: from LOOKBACK earlier, so positions opened a little before the window are known (riskperps.positions). accts: the prop
// trade accounts { [id]: { uid, fs, start, rules } }.
const LOOKBACK = 2 * 864e5;
// Trading engine fills of a stock, index or commodity mirrored before Dec 28 2026 carry the old id (AAPL-PERP); read as the current
// one (XYZ-AAPL-PERP, server/pte/instruments.js canon), so a position that spans the change is one round trip in one class.
// Only rows of engine accounts (f.engine 'pte'; our own engine's fills are never touched), and never an id that is a crypto market
// listed as it is (the engine's list, or our feed's main dex: SPX-PERP is the SPX6900 coin, not the S&P 500).
function canonFills(rows) {
  const PI = require('./pte/instruments'); let M = null; let F = null;
  try { M = require('./pte/market'); } catch (e) { M = null; }
  try { const feed = require('./trade/feed'); if (feed.enabled()) F = feed.get(); } catch (e) { F = null; }
  const listed = (id) => {
    try { const i = M && M.instrument(id); if (i && i.id === id) return true; } catch (e) { /* list not loaded */ }
    try { const i = F && F.instrument(id); return !!(i && i.cat === 'crypto'); } catch (e) { return false; }
  };
  const seen = new Map();
  for (const f of rows) {
    if (!f || f.engine !== 'pte') continue;
    if (!seen.has(f.market)) { const c = PI.canon(f.market); seen.set(f.market, c !== f.market && !listed(f.market) ? c : f.market); }
    f.market = seen.get(f.market);
  }
  return rows;
}
// Copy Trading between a trader's own accounts (owner, Dec 29 2026; tables in server/trade/copy.sql): which fills a copy order made,
// which leader fills a copied action came from, and each account's stays in a copy group (with the times it was switched off or the
// group was paused), for the hedge exemption inside one group (riskperps crossDetect) and the copied / manual tag in the evidence.
//   - copied fills, exact: the view copy_fills (copy.sql), the one definition the fan-out and Risk share. A fill's order cid (our engine,
//     through order_id) or its own cid (the trading engine, trade_fills.cid) is 'cp_' + 30 hex with any suffix ('-c', '-1'..., '~tp',
//     '~sl', '~tpN', ':tp', ':sl') cut at the first '-', '~' or ':', and a copy result of that account holds that base. Any status counts
//     (a resting copied limit that fills later is the same order); the browser may not send a 'cp_' id (server/trade/api.js ownCid).
//   - trading engine fills with no cid (mirrored before trade_fills.cid): by account and market, from COPY_PTE_WIN before the copy
//     order was sent (the result's time less its latency) to COPY_PTE_WIN after the result last changed. Only those fills.
//   - the leader's own fill that a copied action came from (copy_actions kind 'order'): its order id or cid (leader_order_id, leader_cid),
//     or for an engine fill with no cid the same account and market around the action. f.lead = { group, action }: the leader's
//     position and its followers' copies are one unit in the hedge count. It is never a copy tag (the leader placed it).
// Sets f.copy = { group, action, leader } and f.lead; returns { members: [{ group, acct, role, joined, left, off: [[from, to]] }] }
// (off: switched off, or the group paused, from the audit rows trade.copy.off / on / pause / resume; to null while still off). Only
// accounts that were in a group while the fills were made are looked at; with no copy tables (or no groups) nothing is a copy.
const COPY_PTE_WIN = 5000;
async function copyTags(fills) {
  const none = { members: [] }; if (!fills || !fills.length) return none;
  try {
    let lo = Infinity, hi = -Infinity; fills.forEach((f) => { const t = +new Date(f.created_at); if (t < lo) lo = t; if (t > hi) hi = t; });
    const M = await db.all('SELECT id, group_id, acct_id, role, is_on, joined_at, left_at, updated_at FROM copy_members WHERE acct_id = ANY($1::bigint[]) AND joined_at <= $3 AND (left_at IS NULL OR left_at >= $2)', [[...new Set(fills.map((f) => String(f.acct_id)))], new Date(lo), new Date(hi)]);
    if (!M.length) return none;
    const inG = new Set(M.map((m) => String(m.acct_id))); const mine = fills.filter((f) => inG.has(String(f.acct_id)));
    const leaders = [...new Set(M.filter((m) => m.role === 'leader').map((m) => String(m.acct_id)))]; const gids = [...new Set(M.map((m) => String(m.group_id)))];
    const fids = [...new Set(mine.filter((f) => f.id != null).map((f) => String(f.id)))];
    // each fill's cid as the database has it (whatever columns the caller read), and the exact copy link
    const [C, X, G, AU] = await Promise.all([
      fids.length ? db.all('SELECT f.id, COALESCE(o.cid, f.cid) cid FROM trade_fills f LEFT JOIN trade_orders o ON o.id = f.order_id WHERE f.id = ANY($1::bigint[])', [fids]) : [],
      fids.length ? db.all('SELECT fill_id, group_id, action_id, leader_acct FROM copy_fills WHERE fill_id = ANY($1::bigint[])', [fids]) : [],
      db.all('SELECT id, status, updated_at FROM copy_groups WHERE id = ANY($1::bigint[])', [gids]),
      db.all("SELECT action, target, meta->>'acct' acct, created_at FROM audit WHERE target = ANY($1::text[]) AND action IN ('trade.copy.off', 'trade.copy.on', 'trade.copy.pause', 'trade.copy.resume') ORDER BY id", [gids.map((g) => 'CG' + g)])]);
    const cidOf = Object.fromEntries(C.map((r) => [String(r.id), r.cid])); const exact = Object.fromEntries(X.map((r) => [String(r.fill_id), r]));
    const hasCid = (f) => { const c = f.id != null && cidOf[String(f.id)] !== undefined ? cidOf[String(f.id)] : f.cid; return typeof c === 'string' && c !== ''; };
    const PI = require('./pte/instruments'); const canon = (m) => { try { return PI.canon(m); } catch (e) { return m; } };
    const sameMk = (x, f) => !x.market || x.market === f.market || canon(x.market) === f.market;
    // engine fills with no cid, the only ones matched by time
    const blind = mine.filter((f) => f.engine === 'pte' && !hasCid(f) && !exact[String(f.id)]);
    const blindF = [...new Set(blind.map((f) => String(f.acct_id)))]; const blindL = blindF.filter((a) => leaders.includes(a));
    const lead = mine.filter((f) => leaders.includes(String(f.acct_id)));
    const lkeys = [...new Set(lead.flatMap((f) => [f.engine !== 'pte' && f.order_id != null ? String(f.order_id) : null, cidOf[String(f.id)] || null]).filter(Boolean))];
    const [R, LA] = await Promise.all([
      blindF.length ? db.all(`SELECT r.follower_acct, r.group_id, r.action_id, r.created_at, r.updated_at, COALESCE(r.latency_ms, 0)::int latency_ms, a.market, a.leader_acct
        FROM copy_results r JOIN copy_actions a ON a.id = r.action_id
        WHERE r.follower_acct = ANY($1::bigint[]) AND (r.status IN ('done', 'partial') OR r.filled > 0) AND r.updated_at >= $2 AND r.created_at <= $3`, [blindF, new Date(lo - 60000), new Date(hi + 60000)]) : [],
      lead.length ? db.all(`SELECT id, group_id, leader_acct, market, leader_cid, leader_order_id, created_at, COALESCE(ready_at, created_at) ready_at FROM copy_actions
        WHERE kind = 'order' AND leader_acct = ANY($1::bigint[]) AND (leader_order_id = ANY($2::text[]) OR leader_cid = ANY($2::text[])
          OR (leader_acct = ANY($3::bigint[]) AND ready_at >= $4 AND created_at <= $5))`, [leaders, lkeys, blindL, new Date(lo - 60000), new Date(hi + 60000)]) : []]);
    const byL = {}; LA.forEach((x) => { const a = String(x.leader_acct); [x.leader_order_id, x.leader_cid].forEach((k) => { if (k) byL[a + '|' + k] = x; }); });
    const near = (list, f, from, to) => { const t = +new Date(f.created_at); return (list || []).find((x) => sameMk(x, f) && t >= from(x) - COPY_PTE_WIN && t <= to(x) + COPY_PTE_WIN) || null; };
    const pte = {}; R.forEach((r) => { (pte[String(r.follower_acct)] = pte[String(r.follower_acct)] || []).push(r); });
    const ltime = {}; LA.forEach((x) => { (ltime[String(x.leader_acct)] = ltime[String(x.leader_acct)] || []).push(x); });
    const isBlind = new Set(blind);
    mine.forEach((f) => { const a = String(f.acct_id); const x = exact[String(f.id)];
      if (x) f.copy = { group: String(x.group_id), action: String(x.action_id), leader: String(x.leader_acct) };
      else if (isBlind.has(f)) { const r = near(pte[a], f, (y) => +new Date(y.created_at) - y.latency_ms, (y) => +new Date(y.updated_at)); if (r) f.copy = { group: String(r.group_id), action: String(r.action_id), leader: String(r.leader_acct) }; }
      if (f.copy || !leaders.includes(a)) return;
      const c = cidOf[String(f.id)]; let l = (f.engine !== 'pte' && f.order_id != null && byL[a + '|' + f.order_id]) || (c && byL[a + '|' + c]) || null;
      if (!l && isBlind.has(f)) l = near(ltime[a], f, (y) => +new Date(y.created_at), (y) => +new Date(y.ready_at));
      if (l) f.lead = { group: String(l.group_id), action: String(l.id) }; });
    // off times: per group (paused) and per group and account (switched off), from the audit rows; a state with no row behind it
    // (older data) counts from the row's last change
    const paused = {}, off = {}; const openAt = {};
    AU.forEach((r) => { const g = String(r.target).slice(2); const t = +new Date(r.created_at); const grp = r.action === 'trade.copy.pause' || r.action === 'trade.copy.resume'; if (!grp && !r.acct) return;
      const k = grp ? 'g' + g : 'm' + g + '|' + r.acct; const L = grp ? (paused[g] = paused[g] || []) : (off[g + '|' + r.acct] = off[g + '|' + r.acct] || []);
      if (r.action === 'trade.copy.pause' || r.action === 'trade.copy.off') { if (openAt[k] == null) openAt[k] = t; }
      else if (openAt[k] != null) { L.push([openAt[k], t]); openAt[k] = null; } });
    Object.entries(openAt).forEach(([k, t]) => { if (t == null) return; if (k[0] === 'g') (paused[k.slice(1)] = paused[k.slice(1)] || []).push([t, null]); else (off[k.slice(1)] = off[k.slice(1)] || []).push([t, null]); });
    G.forEach((g) => { const id = String(g.id); if (g.status === 'paused' && !(paused[id] || []).some((x) => x[1] == null)) (paused[id] = paused[id] || []).push([+new Date(g.updated_at), null]); });
    M.forEach((m) => { const k = m.group_id + '|' + m.acct_id; if (!m.is_on && !(off[k] || []).some((x) => x[1] == null)) (off[k] = off[k] || []).push([+new Date(m.updated_at), null]); });
    const iso = (t) => (t == null ? null : new Date(t).toISOString());
    return { members: M.map((m) => ({ group: String(m.group_id), acct: String(m.acct_id), role: m.role, joined: m.joined_at, left: m.left_at,
      off: (paused[String(m.group_id)] || []).concat(off[m.group_id + '|' + m.acct_id] || []).map(([x, y]) => [iso(x), iso(y)]) })) };
  } catch (e) { console.error('[risk] copy tags', e.message); return none; }
}
async function perpsData(since) {
  const none = { fills: [], allFills: [], positions: [], funding: [], copy: { members: [] }, fsOf: {}, accts: {}, oiOf: null };
  try {
    const [allFills, positions, funding, tas] = await Promise.all([
      db.all("SELECT f.id, f.acct_id, f.order_id, f.cid, f.market, f.side, f.sz::float sz, f.px::float px, f.realized::float realized, f.kind, f.epoch, f.created_at, ta.engine FROM trade_fills f JOIN trade_accounts ta ON ta.id=f.acct_id WHERE ta.kind <> 'practice' AND ta.fs_account IS NOT NULL AND f.created_at > $1 ORDER BY f.id", [new Date(+new Date(since) - LOOKBACK)]),
      db.all("SELECT p.acct_id, p.market, p.sz::float sz, p.lev, ta.rules FROM trade_positions p JOIN trade_accounts ta ON ta.id=p.acct_id WHERE ta.kind <> 'practice' AND ta.fs_account IS NOT NULL AND ta.status = 'active'"),
      db.all("SELECT fu.acct_id, fu.market, fu.hour, fu.amount::float amount FROM trade_funding fu JOIN trade_accounts ta ON ta.id=fu.acct_id WHERE ta.kind <> 'practice' AND ta.fs_account IS NOT NULL AND fu.hour > $1", [since]),
      db.all("SELECT ta.id, ta.user_id, ta.kind, ta.fs_account, ta.start_balance::float start_balance, ta.rules, (SELECT f.comp FROM accounts f WHERE f.id = ta.fs_account) comp FROM trade_accounts ta WHERE ta.kind <> 'practice' AND ta.fs_account IS NOT NULL")]);
    canonFills(allFills); const copy = await copyTags(allFills);
    const t0 = +new Date(since); const fills = allFills.filter((f) => +new Date(f.created_at) > t0);
    let oiOf = null; try { const feed = require('./trade/feed'); if (feed.enabled()) { const F = feed.get(); oiOf = (m) => { try { const q = F.quote(m); return q && q.oi > 0 ? { oi: q.oi, mark: q.mark } : null; } catch (e) { return null; } }; } } catch (e) { oiOf = null; }
    return { fills, allFills, positions, funding, copy, fsOf: Object.fromEntries(tas.map((t) => [t.id, t.fs_account])), accts: Object.fromEntries(tas.map((t) => [t.id, { uid: t.user_id, fs: t.fs_account, start: t.start_balance, rules: t.rules || {}, kind: t.kind, comp: t.comp || null }])), oiOf };
  } catch (e) { return none; }
}
// Open trading engine flags: [{ flagId, label, score, at, accts: [FundedSky ids], uids }]. A flag names engine account ids
// (data.accounts, else the account it was stored on); each is mapped to our trade account on engine 'pte'. [] when the table is missing.
const flagLabel = (k) => String(k || 'Risk Flag').replace(/[_:.-]+/g, ' ').trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 60) || 'Risk Flag';
async function engineFlags() {
  let rows; try { rows = await db.all("SELECT flag_id, kind, data, ext_acct, acct_id, created_at FROM pte_flags WHERE status='open' ORDER BY created_at DESC LIMIT 500"); } catch (e) { return []; }
  if (!rows.length) return [];
  const extOf = (r) => { const d = r.data || {}; const l = (Array.isArray(d.accounts) ? d.accounts : []).filter((x) => typeof x === 'string' && x).slice(0, 20); return l.length ? l : r.ext_acct ? [r.ext_acct] : []; };
  const exts = [...new Set(rows.flatMap(extOf))]; const tids = [...new Set(rows.map((r) => r.acct_id).filter(Boolean))];
  const tas = await db.all("SELECT id, ext_id, fs_account, user_id FROM trade_accounts WHERE engine='pte' AND fs_account IS NOT NULL AND (ext_id = ANY($1::text[]) OR id = ANY($2::bigint[]))", [exts, tids]);
  const byExt = Object.fromEntries(tas.filter((t) => t.ext_id).map((t) => [t.ext_id, t])); const byId = Object.fromEntries(tas.map((t) => [t.id, t]));
  return rows.map((r) => { const d = r.data || {}; const list = extOf(r).map((x) => byExt[x]).concat(r.acct_id && byId[r.acct_id] ? [byId[r.acct_id]] : []).filter(Boolean);
    const sc = d.score != null && (typeof d.score === 'string' || typeof d.score === 'number') ? String(d.score).slice(0, 12) : '';
    return { flagId: String(r.flag_id).slice(0, 64), label: flagLabel(r.kind || d.detector), score: sc, at: new Date(r.created_at).toISOString(), accts: [...new Set(list.map((t) => t.fs_account))], uids: [...new Set(list.map((t) => t.user_id))] }; });
}
// The detector list for the Risk and Settings boards: [{ id, label, desc, on }] (+ retired, th, sev, act). Stored settings
// (kv store.risk.detectors) decide on, th, sev and act; retired detectors are always off. Unknown ids are simply not listed.
const DESC = {
  lev: 'Open positions using leverage at or near the cap for their market class (set in the rules).',
  oi: "A position that is large against the market's open interest cap (a percent of open interest, set in the rules).",
  funding: 'Positions opened just before an hourly funding payment and closed just after it, again and again.',
  latency: 'Quick trades that keep winning, which can mean fills right before a price move or stale-price arbitrage.',
  engine: 'A risk flag raised by the trading engine on its own accounts (copy trading, hedging, short profitable bursts, martingale). Alert Only: review it here and on the Trading Engine page.',
  hedge: 'Opposite positions in the same market, opened close together and held at the same time, on accounts of one person: the same login, identity, device, sign-in address, card or payout wallet.',
  copy: 'Different traders opening the same market and side within seconds of each other, sized alike for their accounts, again and again.',
  group: 'Three or more traders opening the same position in the same few seconds, again and again (a signal group or one person behind several sign-ups).',
  share: 'Two traders signing in on the same device or from the same home IP address.',
  payment: 'The same card or payout wallet used by different traders.',
  hft: 'Most positions held under a minute, which can exploit price delays on the simulator.',
  martingale: 'Position size doubled after each losing position, several times in a row.',
  allin: 'Nearly every position at the largest size the leverage cap allows, a sign of gambling rather than a strategy.',
  consistency: "On a funded account with a payout waiting, the cycle's best day is over the plan's consistency limit and this share of the cycle's profit.",
  multi: 'Several sign-ups with one identity (legal name and date of birth, or the same document), or one person over the account limits.',
  payoutpat: 'A payout requested soon after funding, with most of the profit from one position.',
  contracts: 'Retired. Futures only: more contracts than the account allowed.', weekend: 'Retired. Futures only: held past the daily close or over the weekend.', news: 'Retired. Futures only: orders inside a news window.'
};
const ORDER = ['lev', 'oi', 'funding', 'latency', 'engine', 'hedge', 'copy', 'group', 'share', 'payment', 'hft', 'martingale', 'allin', 'consistency', 'vpn', 'multi', 'chargeback', 'payoutpat', 'review', 'contracts', 'weekend', 'news'];
async function detectorList() {
  const st = (await kv('store.risk.detectors')) || {};
  return ORDER.filter((id) => DEF[id]).map((id) => { const c = Object.assign({}, DEF[id], st[id] || {}); const ret = RETIRED.includes(id);
    return { id, label: NAME[id] || id, desc: DESC[id] || '', on: ret ? false : c.on !== false, retired: ret, th: c.th, sev: c.sev, act: ALERT_ONLY.includes(id) ? 'alert' : c.act, acts: ALERT_ONLY.includes(id) ? ['alert'] : ACTS }; });
}

// opts.dryRun: run the detectors over the last opts.days days (default 7) and return what they would raise, without storing,
// acting on or announcing anything (no actReset, no holds or pauses, no Slack, no daily summary).
// opts.only + opts.th: try one detector with other thresholds. opts.key: also say whether that alert key would be raised (hit).
async function scan(opts) {
  opts = opts || {};
  if (!opts.dryRun) { await actReset(); await actSevere(); }
  const cfg = Object.assign({}, DEF, (await kv('store.risk.detectors')) || {});
  Object.keys(DEF).forEach((k) => { cfg[k] = Object.assign({}, DEF[k], cfg[k] || {}); });
  ALERT_ONLY.forEach((k) => { cfg[k].act = 'alert'; });
  if (opts.only && DEF[opts.only] && Array.isArray(opts.th)) cfg[opts.only] = Object.assign({}, cfg[opts.only], { on: true, th: opts.th.map((v, i) => (Number.isFinite(Number(v)) ? Number(v) : cfg[opts.only].th[i])) });
  const SET = await settings();
  const since = new Date(Date.now() - (opts.dryRun ? Math.max(1, Math.min(90, Number(opts.days) || 7)) : 7) * 864e5);
  const [trades, accts, users, sess, methods, payouts, orders, content, heldRows] = await Promise.all([
    db.all('SELECT t.account_id, t.ts, t.instrument, t.side, t.qty, t.pnl::float pnl, t.hold_min, a.user_id, a.size, a.plan, a.kind FROM trades t JOIN accounts a ON a.id=t.account_id WHERE t.ts > $1 ORDER BY t.ts', [since]),
    db.all('SELECT id, user_id, plan, size, kind, phase, start_bal::float start_bal, balance::float balance, funded_at, created_at, payout_count, rs, ovr, perks, addons, cycle_best::float cycle_best, cycle_profit_start::float cycle_profit_start, last_payout_at, today_pnl::float today_pnl, today_date FROM accounts'),
    db.all("SELECT id, first, last, email, country, kyc, kyc_status, role, settings FROM users WHERE role='trader'"),
    db.all("SELECT s.user_id, s.ip, s.ua, s.created_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.role='trader'"),
    db.all('SELECT user_id, label, dest_hash FROM payout_methods'),
    db.all("SELECT p.code, p.user_id, p.account_id, p.amount::float amount, p.requested_at, p.status FROM payouts p WHERE p.status IN ('requested','approved')"),
    db.all("SELECT user_id, status, created_at FROM orders WHERE created_at > now() - interval '30 days'"),
    db.all("SELECT k, v FROM kv WHERE k IN ('content.news')"),
    db.all("SELECT account_id, COALESCE(sum(gross),0)::float n FROM payouts WHERE status IN ('requested','approved','failed') GROUP BY 1")
  ]);
  // device ids (affiliates.seenDevice: kv did.<user>) and card fingerprints (orders.meta.cardFp), for the links between traders
  const [didRows, cardRows] = await Promise.all([
    db.all("SELECT substr(k, 5)::int user_id, v FROM kv WHERE k ~ '^did\\.[0-9]+$' AND jsonb_typeof(v) = 'array'"),
    db.all("SELECT DISTINCT user_id, meta->>'cardFp' fp FROM orders WHERE meta ? 'cardFp' AND status IN ('paid','refunded','pending')")]);
  const U = Object.fromEntries(users.map((u) => [u.id, u])); const A = Object.fromEntries(accts.map((a) => [a.id, a]));
  const HELD = Object.fromEntries(heldRows.map((r) => [r.account_id, r.n]));
  // Links between traders: one verified identity (server/identity.js), a device, a sign-in address, a card, a payout wallet
  const IDC = require('./identity').clusters(users);
  const LK = {}; const tok = (uid, t) => { (LK[uid] = LK[uid] || new Set()).add(t); };
  Object.entries(IDC.of).forEach(([uid, c]) => tok(uid, 'id:' + c));
  didRows.forEach((r) => (r.v || []).forEach((d) => tok(r.user_id, 'did:' + d)));
  sess.forEach((x) => { if (x.ip && !/^(127\.|::1|::ffff:127)/.test(x.ip)) tok(x.user_id, 'ip:' + x.ip); });
  cardRows.forEach((r) => { if (r.fp) tok(r.user_id, 'card:' + r.fp); });
  methods.forEach((m) => { if (m.dest_hash) tok(m.user_id, 'wal:' + m.dest_hash); });
  const LKW = { id: 'Same identity', did: 'Same device', ip: 'Same internet address', card: 'Same card', wal: 'Same payout wallet' };
  const linkMemo = {}; const link = (a, b) => { if (a == null || b == null || a === b) return []; const k = a < b ? a + '-' + b : b + '-' + a; if (linkMemo[k]) return linkMemo[k];
    const sa = LK[a], sb = LK[b]; const out = new Set(); if (sa && sb) sa.forEach((t) => { if (sb.has(t)) out.add(LKW[t.slice(0, t.indexOf(':'))]); }); return (linkMemo[k] = [...out]); };
  const samePerson = (a, b) => IDC.of[a] != null && IDC.of[a] === IDC.of[b];
  const cat = await require('./core').catalog();
  const rules = (a) => { try { return require('./rules').rulesFor(cat, a); } catch (e) { return {}; } };
  const out = [];
  // A rule set to close never closes on its own: the alert is High and recommends closing for staff to decide
  const add = (key, type, accIds, uids, sum, ev, rec, when) => { if (!cfg[type] || cfg[type].on === false || RETIRED.includes(type)) return; const cl = cfg[type].act === 'close'; out.push({ key, type, sev: cl ? 'high' : cfg[type].sev, accts: [...new Set(accIds)], uids: [...new Set(uids)], traders: [...new Set(uids)].map((i) => (U[i] ? short(U[i]) : '?')), sum, ev, rec: cl ? 'Recommended: Close the Account. Needs staff confirmation. ' + rec : rec, when: when || new Date().toISOString() }); };

  // copy trading, hedging and group trading are read from SkyX fills (riskperps.js, below)
  // shared IP
  { const by = {}; sess.forEach((s) => { if (!s.ip || /^(127\.|::1|::ffff:127)/.test(s.ip)) return; (by[s.ip] = by[s.ip] || new Set()).add(s.user_id); });
    Object.entries(by).filter(([, v]) => v.size >= cfg.share.th[0]).forEach(([ip, v]) => { const ids = [...v]; add('share:' + ip, 'share', accts.filter((a) => v.has(a.user_id) && ['active', 'passed', 'review'].includes(a.phase)).map((a) => a.id), ids, `${ids.length} traders logged in from the same IP address.`, { h: ['Trader', 'IP', 'Device'], rows: sess.filter((s) => s.ip === ip).slice(0, 10).map((s) => [U[s.user_id] ? short(U[s.user_id]) : '?', ip.replace(/\.\d+\.\d+$/, '.x.x'), (s.ua || '').slice(0, 40)]) }, 'Could be a household or an office. Check identities and trades before acting.'); }); }
  // shared payout method
  // matched on the full destination (keyed hash); methods saved before full addresses were kept fall back to the label
  { const by = {}; const labOf = {}; methods.forEach((m) => { const k = m.dest_hash || 'label:' + m.label; labOf[k] = m.label; (by[k] = by[k] || new Set()).add(m.user_id); });
    Object.entries(by).filter(([, v]) => v.size >= cfg.payment.th[0]).forEach(([key, v]) => { const lab = labOf[key]; add('payment:' + (key.startsWith('label:') ? lab : key.slice(0, 16)), 'payment', accts.filter((a) => v.has(a.user_id) && a.kind === 'funded').map((a) => a.id), [...v], `The same payout method is saved by ${v.size} different traders.`, { h: ['Signal', ...[...v].map((i) => (U[i] ? short(U[i]) : '?'))], rows: [['Payout method', ...[...v].map(() => lab)]] }, 'Two traders paid to one wallet or account is a strong sign of one person. Hold payouts.'); }); }
  // shared device: the same browser (fs_did cookie, kept per trader by affiliates.seenDevice) signed in to two or more traders
  { const by = {}; didRows.forEach((r) => (r.v || []).forEach((d) => { (by[d] = by[d] || new Set()).add(r.user_id); }));
    Object.entries(by).filter(([, v]) => v.size >= cfg.share.th[0]).forEach(([d, v]) => { const ids = [...v].filter((i) => U[i]); if (ids.length < cfg.share.th[0]) return; add('share:did:' + d.slice(0, 16), 'share', accts.filter((a) => v.has(a.user_id) && ['active', 'passed', 'review'].includes(a.phase)).map((a) => a.id), ids, `${ids.length} traders signed in on the same device.`, { h: ['Trader', 'Device', 'Linked By'], rows: ids.slice(0, 10).map((i) => [short(U[i]), 'Device ' + d.slice(0, 6), link(ids[0], i === ids[0] ? ids[1] : i).join(', ') || 'Same device']) }, 'One browser used by several traders: often one person. Check identities and trades before acting.'); }); }
  // shared card: the same card (processor fingerprint, kept hashed on the order) paid for two or more traders' orders
  { const by = {}; cardRows.forEach((r) => { if (r.fp) (by[r.fp] = by[r.fp] || new Set()).add(r.user_id); });
    Object.entries(by).filter(([, v]) => v.size >= cfg.payment.th[0]).forEach(([fp, v]) => { const ids = [...v].filter((i) => U[i]); if (ids.length < cfg.payment.th[0]) return; add('payment:card:' + fp.slice(0, 16), 'payment', accts.filter((a) => v.has(a.user_id) && ['active', 'passed', 'review'].includes(a.phase)).map((a) => a.id), ids, `The same card paid for orders of ${ids.length} different traders.`, { h: ['Signal', ...ids.map((i) => short(U[i]))], rows: [['Card', ...ids.map(() => 'Card ' + fp.slice(0, 6))]] }, 'One card paying for several traders is a strong sign of one person. Hold payouts.'); }); }
  // over max contracts (retired, futures trades only; very short holds, max size and doubling after losses read perps fills below)
  { const by = {}; trades.forEach((t) => { (by[t.account_id] = by[t.account_id] || []).push(t); });
    Object.entries(by).forEach(([id, ts]) => { const a = A[id]; if (!a) return; const rr = rules(a); const mx = rr.fullContracts && rr.scaling ? rr.fullContracts : rr.contracts; if (!mx) return; const over = ts.filter((t) => t.qty > mx); if (over.length) add('contracts:' + id, 'contracts', [id], [a.user_id], `${over.length} trades above the max of ${mx} contracts.`, { h: ['Time ET', 'Trade', 'Contracts', 'Max'], rows: over.slice(0, 8).map((t) => [tET(t.ts), `${t.side} ${t.instrument}`, String(t.qty), String(mx)]) }, 'Trading above the contract limit breaks the rules.', over[over.length - 1].ts); }); }
  // news windows: an order opened (the trade's close time less its hold) within the account's own news window (rules.js news.win,
  // set on each plan) of a release on the Settings list. Accounts whose plan allows news trading are skipped.
  { const list = String(SET.newsList == null ? SET0.newsList : SET.newsList).split(',').map((s) => s.trim()).filter(Boolean);
    const news = ((content.find((c) => c.k === 'content.news') || {}).v || require('./content').seed.news || []).filter((n) => /\d/.test(n[1]) && newsCounts(String(n[2] || ''), n[3], list)); const yr = new Date().getFullYear();
    const etDate = (str) => { const d = new Date(str + ' UTC'); if (isNaN(d)) return null; const off = ET(d).getTime() - new Date(d.toLocaleString('en-US', { timeZone: 'UTC' })).getTime(); return new Date(d.getTime() - off); };
    const evs = news.map((n) => { const at = etDate(`${String(n[0]).replace(/^\w+\s/, '')} ${yr} ${n[1]}`); return at ? { at, n: n[2] } : null; }).filter(Boolean);
    const hits = {}, winOf = {}; trades.forEach((t) => { const a = A[t.account_id]; const r = a ? rules(a) : {}; if (a && r.kind && !r.news) return; const wm = r.news && r.news.win ? r.news.win : cfg.news.th[0]; const w = wm * 60000; const opened = new Date(t.ts) - (Number(t.hold_min) || 0) * 60000; const e = evs.find((x) => Math.abs(opened - x.at) <= w); if (e) { (hits[t.account_id] = hits[t.account_id] || []).push([t, e, opened]); winOf[t.account_id] = wm; } });
    Object.entries(hits).forEach(([id, v]) => add('news:' + id + ':' + v[0][1].n, 'news', [id], [v[0][0].user_id], `${v.length} order${v.length === 1 ? '' : 's'} opened within ${winOf[id]} minute${winOf[id] === 1 ? '' : 's'} of ${v[0][1].n}, inside this plan's news window.`, { h: ['Opened ET', 'Event', 'Trade'], rows: v.slice(0, 8).map(([t, e, op]) => [tET(op), e.n, `${t.side} ${t.qty} ${t.instrument}`]) }, 'Check the news rule for this plan. Stops that fill on their own are allowed.', v[0][0].ts)); }
  // positions held across the daily close (overnight) or across the Friday close into the weekend, when the account's rules say flat
  // by the close. Times are New York time; a position opened and closed between two closes (even past midnight) is not overnight.
  { const hold = {}, wk = {}; trades.forEach((t) => { const a = A[t.account_id]; if (!a) return; const r = rules(a); if (!r.kind || (r.overnight !== false && r.weekend !== false)) return;
      const end = new Date(t.ts), start = new Date(end - (Number(t.hold_min) || 0) * 60000); const crossed = closesCrossed(start, end, r.closeAt, cfg.weekend.th[0]); if (!crossed.length) return;
      if (r.weekend === false && overWeekend(crossed, end)) (wk[t.account_id] = wk[t.account_id] || []).push([t, start]); else if (r.overnight === false) (hold[t.account_id] = hold[t.account_id] || []).push([t, start]); });
    const rows = (v) => v.slice(0, 8).map(([t, s]) => [dET(s), dET(t.ts), `${t.side} ${t.qty} ${t.instrument}`, `${t.hold_min} min`]);
    Object.entries(hold).forEach(([id, v]) => add('overnight:' + id, 'weekend', [id], [A[id].user_id], `${v.length} trade${v.length > 1 ? 's' : ''} held past the ${rules(A[id]).closeAt || '16:55'} ET daily close.`, { h: ['Opened ET', 'Closed ET', 'Trade', 'Held'], rows: rows(v) }, 'Positions must be flat by the daily close on this plan.', v[v.length - 1][0].ts));
    Object.entries(wk).forEach(([id, v]) => add('weekend:' + id, 'weekend', [id], [A[id].user_id], `${v.length} trade${v.length > 1 ? 's' : ''} held across the Friday ${rules(A[id]).closeAt || '16:55'} ET close into the weekend.`, { h: ['Opened ET', 'Closed ET', 'Trade', 'Held'], rows: rows(v) }, 'Positions must be flat before the weekend on this plan.', v[v.length - 1][0].ts)); }
  // one day carries the profit: only on funded accounts whose plan has a consistency rule for payouts (not switched off by a card perk
  // or override, not on Daily Payouts), measured as the payout quote does it (rules.payoutQuote): the cycle's best day against the
  // cycle's profit (money held for open payouts counted back in), over the plan's limit and the detector's own share.
  // Only accounts with a payout waiting (requested, approved or failed): without one the payout quote already holds payouts back
  // until other days catch up, so an alert for every such account (hundreds on a normal book) only buried the ones a person must check.
  { const days = await db.all("SELECT d.account_id, d.day, d.pnl::float pnl FROM days d JOIN accounts a ON a.id=d.account_id WHERE a.kind='funded' AND a.phase IN ('active','review') AND d.day > COALESCE((a.last_payout_at AT TIME ZONE 'America/New_York')::date, '1900-01-01'::date) ORDER BY d.day");
    const by = {}; days.forEach((d) => { (by[d.account_id] = by[d.account_id] || []).push(d); });
    // the day still open counts as a day of the cycle, and in the best day (rules.cycleBest), as the payout quote counts it
    accts.forEach((a) => { if (a.kind === 'funded' && ['active', 'review'].includes(a.phase) && Number(a.today_pnl) > 0) (by[a.id] = by[a.id] || []).push({ account_id: a.id, day: String(a.today_date || '').slice(0, 10) + ' (open)', pnl: Number(a.today_pnl) }); });
    Object.entries(by).forEach(([id, ds]) => { const a = A[id]; if (!a) return; const r = rules(a); if (r.kind !== 'funded' || r.consOff || !(r.consistency > 0 && r.consistency < 100) || (a.addons || []).includes('daily')) return;
      if (!(HELD[id] > 0)) return; const cp = a.balance + (HELD[id] || 0) - (a.cycle_profit_start || a.start_bal); const best = require('./rules').cycleBest(a); if (!(cp > 0 && best > 0)) return;
      const pos = ds.filter((d) => d.pnl > 0); const sh = best / cp * 100; const lim = Math.max(r.consistency, Number(cfg.consistency.th[0]) || 0);
      if (sh > lim && pos.length >= 2) add('consistency:' + id, 'consistency', [id], [a.user_id], `Best day is ${Math.round(sh)}% of this payout cycle's profit on a funded account. The plan allows ${r.consistency}%.`, { h: ['Day', 'Profit', 'Share of Cycle'], rows: pos.sort((x, y) => y.pnl - x.pnl).slice(0, 5).map((d) => [/open/.test(String(d.day)) ? String(d.day) : String(d.day).slice(0, 10), money(d.pnl), Math.round(d.pnl / cp * 100) + '%']) }, 'The consistency rule keeps payouts back until other days catch up. Check what made the big day.'); }); }
  // country mismatch
  users.forEach((u) => { if (u.kyc && u.kyc.country && u.country && u.kyc.country !== u.country) add('vpn:' + u.id, 'vpn', accts.filter((a) => a.user_id === u.id && ['active', 'passed', 'review'].includes(a.phase)).map((a) => a.id), [u.id], `Signed up from ${u.country}, identity document from ${u.kyc.country}.`, { h: ['Signal', 'Country'], rows: [['Sign-up', u.country], ['Identity document', u.kyc.country]] }, 'Ask where they live and trade from.'); });
  // one person: sign-ups that share a verified (or submitted) identity (identity.js: the normalised legal name and date of birth, or
  // the document's last 4, date of birth and country), and one identity over the account limits
  { Object.values(IDC.members).forEach((ids) => { ids = ids.filter((i) => U[i]).sort((x, y) => x - y); if (!ids.length) return; const ac = accts.filter((a) => ids.includes(a.user_id) && ['active', 'review'].includes(a.phase)); const ev = ac.filter((a) => a.kind === 'evaluation').length, fu = ac.filter((a) => a.kind === 'funded').length;
      if (!(ev > cfg.multi.th[0] || fu > cfg.multi.th[1] || (ids.length > 1 && ac.length > 0))) return;
      const k0 = U[ids[0]].kyc || {}; const k = k0.name && k0.dob ? String(k0.name).toLowerCase() + '|' + k0.dob : 'id:' + ids[0];
      add('multi:' + k, 'multi', ac.map((a) => a.id), ids, `${ids.length > 1 ? ids.length + ' sign-ups with the same identity hold' : 'Holds'} ${ev} evaluations and ${fu} funded accounts.`, { h: ['Sign-Up', 'Email', 'Open Accounts', 'Matched On'], rows: ids.map((i) => [short(U[i]), U[i].email.replace(/^(.).*(@.*)$/, '$1***$2'), String(ac.filter((a) => a.user_id === i).length), i === ids[0] ? 'First sign-up' : (IDC.reason(ids[0], i).join(', ') || 'Through another sign-up')]) }, ids.length > 1 ? 'One person with several sign-ups: their accounts count together against the caps. Hold payouts until it is clear who trades them.' : 'One person may hold a limited number of accounts.'); }); }
  // payment trouble before buying
  { const by = {}; orders.forEach((o) => { if (o.status === 'pending' && new Date(o.created_at) < new Date(Date.now() - 1800000)) by[o.user_id] = (by[o.user_id] || 0) + 1; });
    Object.entries(by).filter(([, n]) => n >= cfg.chargeback.th[0]).forEach(([uid, n]) => add('chargeback:' + uid, 'chargeback', accts.filter((a) => a.user_id === +uid && a.phase === 'active').map((a) => a.id), [+uid], `${n} checkouts started and not paid in 30 days.`, { h: ['Signal', 'Count'], rows: [['Unpaid checkouts', String(n)]] }, 'Several failed payments often end in a chargeback.')); }
  // orders that need a person: paid while the order changed (payments.js settle), or refunded or charged back after what the order's
  // free packs gave was already used (packs.js onRefund). They stay listed while the order is in that state.
  { const rows = await db.all("SELECT o.code, o.user_id, o.status, o.meta->'payReview' pr, o.meta->'refundFlags' rf, COALESCE(o.refunded_at, o.created_at) at FROM orders o WHERE (o.status='pending' AND o.meta ? 'payReview') OR o.meta ? 'refundFlags'");
    rows.forEach((o) => { if (o.pr) add('review:pay:' + o.code, 'review', [], [o.user_id], `Order ${o.code} was paid but held: ${o.pr.why}`, { h: ['Order', 'Processor', 'Charged'], rows: [[o.code, String(o.pr.provider || ''), o.pr.charged ? `${(Number(o.pr.charged.amount) / 100).toFixed(2)} ${String(o.pr.charged.currency || '').toUpperCase()}` : 'Unknown']] }, `Approve it as it is (POST /api/admin/orders/${o.code}/review {"action":"approve"}) or refund it ({"action":"refund"}).`, o.pr.at);
      if (o.rf && (o.rf.items || []).length) add('review:refund:' + o.code, 'review', o.rf.accounts || [], [o.user_id], `Order ${o.code} was ${o.rf.chargeback ? 'charged back' : 'refunded'} after cards from its free packs were used. ${o.rf.items.length} ${o.rf.items.length === 1 ? 'thing' : 'things'} could not be taken back automatically.`, { h: ['Card', 'Used On', 'What Happened'], rows: o.rf.items.slice(0, 12).map((x) => [String(x.card || ''), String(x.on || ''), String(x.what || '')]) }, 'Check what the trader kept and close or adjust it by hand if needed.', o.at); }); }

  // SkyX (perps): leverage near the class cap, position size against open interest, positions opened just before funding,
  // and fills that keep landing right before a move. Pure detectors (perpsDetect) over what the trade tables hold.
  { const pd = await perpsData(since);
    const hits = perpsDetect({ fills: pd.fills, positions: pd.positions, funding: pd.funding, th: { lev: cfg.lev.th, oi: cfg.oi.th, funding: cfg.funding.th, latency: cfg.latency.th }, oiOf: pd.oiOf, on: { lev: cfg.lev.on !== false, oi: cfg.oi.on !== false, funding: cfg.funding.on !== false, latency: cfg.latency.on !== false } });
    hits.forEach((x) => { const acc = pd.fsOf[x.acct]; const a = acc && A[acc]; if (!a) return; add(x.type + ':' + acc, x.type, [acc], [a.user_id], x.sum, x.ev, x.rec, x.when); });
    // positions rebuilt from the fills: hedging across linked accounts, copying between traders, group trading, very short holds,
    // doubling after losses, max size on every trade, and a payout right after funding (riskperps.js)
    const RP = require('./riskperps'); const pos = RP.positions(pd.allFills); const T = (k) => cfg[k].th; const ON = (k) => cfg[k].on !== false && !RETIRED.includes(k);
    const cross = RP.crossDetect({ pos, accts: pd.accts, copy: pd.copy, link, same: samePerson, since, th: { hedge: T('hedge'), copy: T('copy'), group: T('group') }, on: { hedge: ON('hedge'), copy: ON('copy'), group: ON('group') } });
    const own = RP.acctDetect({ pos, accts: pd.accts, since, levCap: require('./rules').levCap, th: { hft: T('hft'), martingale: T('martingale'), allin: T('allin') }, on: { hft: ON('hft'), martingale: ON('martingale'), allin: ON('allin') } });
    const fsPos = {}; pos.forEach((x) => { const fs = (pd.accts[x.acct] || {}).fs; if (fs) (fsPos[fs] = fsPos[fs] || []).push(x); });
    const pat = ON('payoutpat') ? RP.payoutPattern(payouts.map((p) => ({ code: p.code, uid: p.user_id, fs: p.account_id, amount: p.amount, requested_at: p.requested_at, funded_at: (A[p.account_id] || {}).funded_at })), fsPos, T('payoutpat')) : [];
    cross.concat(own, pat).forEach((x) => { const ids = x.accts.filter((id) => A[id]); if (!x.uids.every((u) => U[u])) return; add(x.key, x.type, ids, x.uids, x.sum, x.ev, x.rec, x.when); }); }
  // Trading engine risk flags still open (pte_flags), one alert per engine flag, on every account of ours the flag names
  if (cfg.engine.on !== false) for (const f of await engineFlags()) { const ids = f.accts.filter((id) => A[id]); const uids = f.uids.filter((u) => U[u]); if (!ids.length || !uids.length) continue;
    add('engine:' + f.flagId, 'engine', ids, uids, `The trading engine flagged ${f.label.toLowerCase()} on ${ids.length === 1 ? ids[0] : ids.length + ' accounts'}.`,
      { h: ['Engine Flag', 'Detector', 'Accounts', 'Score'], rows: [[f.flagId, f.label, ids.join(', '), f.score || '—']] },
      'A signal from the trading engine for review only: it holds and pauses nothing. Check the trades, then decide the flag on the Trading Engine page as well as this alert.', f.at); }
  if (opts.dryRun) { const mine = opts.only ? out.filter((x) => x.type === opts.only) : out; return { dryRun: true, days: Math.round((Date.now() - since) / 864e5), alerts: mine.length, keys: mine.slice(0, 20).map((x) => x.key), ...(opts.key ? { hit: mine.some((x) => x.key === String(opts.key)) } : {}) }; }
  // Only one scan merges, acts and stores at a time (the automation and Scan Now can overlap). The second waits here for the first
  // to finish, then reads the alerts the first stored, so an alert the first raised is not new again and is never acted on twice.
  // The lock is a transaction advisory lock held on its own connection while the work below runs on the pool as before.
  // A scan that waited 2 minutes gives up with a plain message (409): Scan Now shows it, the timer only logs it.
  return actLocked(storeAndAct);
  async function storeAndAct() {
    // merge with stored alerts, keep staff decisions
    const old = (await kv('store.risk.alerts')) || []; const byKey = Object.fromEntries(old.map((a) => [a.key, a])); let n = old.reduce((m, a) => Math.max(m, +String(a.id).replace(/\D/g, '') || 0), 1000);
    const nowIso = new Date().toISOString();
    const merged = out.map((x) => { const o = byKey[x.key]; if (o) return Object.assign({}, o, { sum: x.sum, ev: x.ev, rec: x.rec, accts: x.accts, uids: x.uids, traders: x.traders, sev: x.sev, last: x.when, gone: undefined }, RV[x.type] ? { rv: RV[x.type] } : {}); n++; return Object.assign(x, { id: 'RK-' + n, st: 'new', ag: null, first: x.when, last: x.when, raised: nowIso }, RV[x.type] ? { rv: RV[x.type] } : {}); });
    // A corrected rule: its older alerts that no longer fire and that nobody has decided are closed with a note
    const corrected = [];
    old.filter((a) => !out.some((x) => x.key === a.key)).forEach((a) => { const fix = RV[a.type] && (a.rv || 1) < RV[a.type] && ['new', 'investigating'].includes(a.st);
      if (fix) corrected.push(a.id);
      merged.push(Object.assign({}, a, { gone: true }, fix ? { st: 'dismissed', rv: RV[a.type], closed: { by: ACTOR, at: nowIso, note: 'Closed: rule corrected' } } : {})); });
    merged.sort((a, b) => String(b.first).localeCompare(String(a.first)));
    // Alerts still firing and alerts a person has decided are always kept; only alerts that cleared on their own without anyone
    // looking are trimmed (newest 300 kept). A hard cap of 5,000 protects the stored list.
    // What the rule says to do, for alerts raised just now (each alert is acted on once; see act). The alert keeps a short note of it.
    const fresh = merged.filter((a) => a.st === 'new' && !byKey[a.key]);
    let acted = 0; for (const a of fresh) { const what = (cfg[a.type] || {}).act; if (['hold', 'pause', 'close'].includes(what)) { try { const r = await act(a, what, U); if (r) { acted++; a.auto = { act: what, held: r.held, paused: r.paused, at: r.at }; } } catch (e) { console.error('risk act', a.id, e.message); } } }
    const kept = merged.filter((a) => !a.gone || a.st !== 'new').concat(merged.filter((a) => a.gone && a.st === 'new').slice(0, 300));
    kept.sort((a, b) => String(b.first).localeCompare(String(a.first)));
    await put('store.risk.alerts', kept.slice(0, 5000));
    if (corrected.length) { await require('./core').audit(null, 'risk.alerts_corrected', String(corrected.length), { actor: ACTOR, note: 'Closed: rule corrected', ids: corrected.slice(0, 200), count: corrected.length });
      for (const a of old.filter((x) => corrected.includes(x.id))) await release(a.key, ACTOR, 'Closed: rule corrected'); }
    // High alerts go to the Slack connection (Settings > Integrations) when Risk > Settings > High Alerts to Slack is on
    const high = fresh.filter((a) => a.sev === 'high'); if (high.length && SET.slack !== false) require('./integrations').alert('risk', `:mag: ${high.length} new high risk ${high.length === 1 ? 'alert' : 'alerts'}: ${high.slice(0, 3).map((a) => `${a.id} ${a.type}`).join(', ')}`);
    await pruneAuto();
    return { alerts: merged.length, fresh: fresh.length, acted, corrected: corrected.length };
  }
}

// ---- What the scan does on its own, and undoing it ----
// kv risk.auto: { [alert key]: { key, ids, type, act, at, uids, held: [payout codes it held], paused: [accounts it paused],
//   covers: [accounts it wanted paused], block: payouts held for these traders while open, released: [codes staff released], open } }
const AUTO = 'risk.auto';
const HOLDK = 'store.risk.payhold';
const autoAll = async () => (await kv(AUTO)) || {};
const autoPut = (key, rec) => db.q("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object($2::text, $3::jsonb)) ON CONFLICT (k) DO UPDATE SET v = kv.v || jsonb_build_object($2::text, $3::jsonb), updated_at=now()", [AUTO, key, JSON.stringify(rec)]);
// A payout put on hold only if nothing holds it yet (atomic on the stored map). Returns true when this call put it on hold.
async function holdIfFree(code, entry) {
  await db.q("INSERT INTO kv(k,v) VALUES($1,'{}'::jsonb) ON CONFLICT (k) DO NOTHING", [HOLDK]);
  return !!(await db.one('UPDATE kv SET v = v || jsonb_build_object($2::text, $3::jsonb), updated_at=now() WHERE k=$1 AND NOT (v ? $2) RETURNING 1', [HOLDK, code, JSON.stringify(entry)]));
}
const autoEntry = (rec) => ({ by: ACTOR, note: `Held by the risk scan for ${rec.ids[rec.ids.length - 1]}`, at: new Date().toISOString(), auto: rec.key, alert: rec.ids[rec.ids.length - 1] });
const NAME = { hedge: 'Hedging Across Accounts', copy: 'Copy Trading Between Traders', group: 'Group Trading', share: 'Shared Device or IP', payment: 'Shared Card or Payout Wallet', hft: 'Very Short Holds', news: 'News Window Trade', contracts: 'Over Max Contracts', martingale: 'Doubling After Losses', allin: 'Max Size on Every Trade', consistency: 'One Day Carries the Profit', vpn: 'Country Mismatch', multi: 'Duplicate Identity or Over the Account Limit', weekend: 'Held Past the Close or Over the Weekend', chargeback: 'Chargeback Risk', payoutpat: 'Payout Right After Passing', review: 'Order Needs Review', lev: 'Leverage Near the Cap', oi: 'Position Large Against Open Interest', funding: 'Funding Farming', latency: 'Fills Ahead of Price Moves', engine: 'Engine Risk Flag' };
const PAY_BELL = ['A payout on your account is being reviewed', 'Our team is taking a closer look before it is approved. You do not need to do anything. Support will contact you if we need more.'];
const PAUSE_BELL = (ids) => ['New trades are paused while we review your account', `You cannot open new trades on ${ids.join(', ')} for now. Support will contact you if we need anything.`];

// SkyX accounts: the reason the trader sees on an automatic pause (never the rule or the alert), and the engine key
// for the pause, once per alert record (an alert key raised again later gets a new record time, so a new key)
const PW = require('./perpsw');
const RISK_REASON = 'Under review';
const pauseKey = (rec, id) => 'risk:' + rec.key + ':' + id + ':' + Date.parse(rec.at);

// Trading engine (PTE) accounts: our engine never pauses them (engine.withFs refuses them). The scan sets the engine account to
// CLOSE_ONLY (new exposure refused, closing allowed) the way Back Office does (server/pte/adminapi.js POST /pte/account/:id/trading):
// PUT /v1/accounts/{ext}/trading as the platform, a neutral reason for the engine, never retried, and one audit row
// pte.account.trading (or .failed) with our reason, which server/pte/ingest.js shows the trader when TRADING_MODE_SET arrives (the
// 'paused' outbox row then sends the bell and email). riskKey marks the row as this alert's, so release() only reopens what it set.
const PTE_REASON = 'FundedSky risk review';
const pteMeta = (e) => ({ code: e && e.code, status: e && e.status, uncertain: !!(e && e.uncertain) });
async function pteTrading(ta, mode, reason, extra) {
  const core = require('./core'); const C = require('./pte/client'); const ids = require('./pte/ids');
  const meta = Object.assign({ mode, reason, public: reason, ext: ta.ext_id, user: ta.user_id, status: ta.status, actor: ACTOR }, extra);
  try {
    const out = await C.call('PUT', '/v1/accounts/' + ta.ext_id + '/trading', { as: { role: 'platform', subject: ids.PLATFORM }, body: { mode, reason: PTE_REASON } });
    await core.audit(null, 'pte.account.trading', ta.fs_account, Object.assign(meta, out && out.pending ? { pending: true, commandId: out.commandId } : {}));
    return { ok: true, pending: !!(out && out.pending) };
  } catch (e) {
    if (!(e instanceof C.HttpError)) throw e;
    await core.audit(null, 'pte.account.trading.failed', ta.fs_account, Object.assign(meta, pteMeta(e)));
    return { ok: false, uncertain: !!e.uncertain, error: e.message, code: e.code };
  }
}
// Pause: only an active engine account with its engine id and no payout lock (a payout's own close-only is the payout's to lift).
// An uncertain answer (timeout, 5xx) keeps the claim: the engine may have acted, so release() must be able to reopen it.
async function ptePause(ta, rec, alert) {
  if (ta.status !== 'active' || !ta.ext_id || !require('./pte/ids').valid(ta.ext_id) || ta.pay_lock) return null;
  const r = await pteTrading(ta, 'CLOSE_ONLY', RISK_REASON, { alert: alert.id, rule: alert.type, riskKey: rec.key });
  if (r.ok) return { pte: true, pending: r.pending, status: 'paused' };
  if (r.uncertain) { require('./integrations').alert('risk', `:warning: ${ta.fs_account} (trading engine) may not have been paused for alert ${alert.id}: the engine did not answer clearly. Check it on the Trading Engine page.`).catch(() => {}); return { pte: true, uncertain: true, status: 'unknown' }; }
  return null;
}
// Reopen: only while the newest mode change we recorded on the account is this alert's CLOSE_ONLY (staff or a payout changed it
// since: theirs), the account can still trade, and no payout lock holds it (the Back Office refuses OPEN then too).
async function pteResume(ta, rec, key) {
  const last = await db.one("SELECT action, meta FROM audit WHERE action IN ('pte.account.trading', 'pte.account.trading.failed') AND target=$1 ORDER BY id DESC LIMIT 1", [ta.fs_account]);
  const m = (last && last.meta) || {};
  // ours: this alert's CLOSE_ONLY, sent (or sent with an uncertain answer: the engine may have acted)
  if (m.riskKey !== key || m.mode !== 'CLOSE_ONLY' || (last.action !== 'pte.account.trading' && !m.uncertain)) return { skipped: 'changed since' };
  if (['closed', 'breached', 'liquidated', 'passed'].includes(ta.status)) return { skipped: ta.status };
  if (ta.pay_lock) return { failed: 'A payout lock holds the account' };
  const r = await pteTrading(ta, 'OPEN', 'Review finished', { alert: rec.ids[rec.ids.length - 1], rule: rec.type, riskKey: key });
  return r.ok ? { status: 'active', pending: r.pending } : { failed: r.error || 'refused' };
}
async function act(alert, what, U) {
  const core = require('./core');
  if (ALERT_ONLY.includes(alert.type)) return false;
  const cur = (await autoAll())[alert.key]; if (cur && cur.open) { if (!cur.ids.includes(alert.id)) { cur.ids.push(alert.id); await autoPut(alert.key, cur); } return false; }
  const uids = (alert.uids || []).filter((i) => U[i] && !isTest(U[i])); if (!uids.length) return false;
  const rec = { key: alert.key, ids: [alert.id], type: alert.type, act: what, at: new Date().toISOString(), uids, held: [], paused: [], covers: [], block: what !== 'pause', released: [], open: true };
  // saved first, so a payout requested while this runs is caught by onRequest, and a crash part way never acts twice
  await autoPut(rec.key, rec);
  const meta = { actor: ACTOR, alert: alert.id, rule: alert.type, ruleName: NAME[alert.type] || alert.type };
  const heldBy = {}, pausedBy = {};
  if (rec.block) for (const p of await db.all("SELECT code, user_id, account_id FROM payouts WHERE user_id = ANY($1) AND status='requested' ORDER BY id", [uids])) {
    if (!(await holdIfFree(p.code, autoEntry(rec)))) continue;
    rec.held.push(p.code); (heldBy[p.user_id] = heldBy[p.user_id] || []).push(p.code);
    await core.audit(null, 'payout.autohold', p.code, Object.assign({ user: p.user_id, account: p.account_id }, meta)); }
  if (what === 'pause' || what === 'close') for (const id of alert.accts || []) {
    const a = await db.one('SELECT id, user_id, phase FROM accounts WHERE id=$1', [id]); if (!a || !uids.includes(a.user_id) || !OPEN_PHASES.includes(a.phase)) continue;
    rec.covers.push(id);
    // only an account nobody has paused: a staff pause or a dispute pause stays theirs
    const r = await db.one("UPDATE accounts SET sim = COALESCE(sim,'{}'::jsonb) || jsonb_build_object('paused', true, 'riskPause', $2::text) WHERE id=$1 AND phase = ANY($3) AND (sim->>'paused') IS NULL RETURNING id", [id, rec.key, OPEN_PHASES]);
    if (!r) continue;
    // SkyX (perps): paused in the engine too (new exposure refused, closing allowed), once per alert (key). The outbox
    // tells the trader (bell and email, neutral reason), so the scan's own bell leaves this account out. A trade account the engine
    // does not pause (not active, or no live price) gives the claim back: nothing is paused that the trader could still trade on.
    let trade = null; const ta = await PW.tradeOf(id);
    if (ta) {
      try { const p = ta.engine === 'pte' ? await ptePause(ta, rec, alert) : await PW.pause(id, { reason: RISK_REASON, key: pauseKey(rec, id) }); if (p && !p.skipped && !p.already) trade = p; }
      catch (e) { console.error('risk autopause', id, e.message); }
      if (!trade) { await db.q("UPDATE accounts SET sim = sim - 'paused' - 'riskPause' WHERE id=$1 AND sim->>'riskPause' = $2", [id, rec.key]); continue; }
    }
    rec.paused.push(id); if (!trade) (pausedBy[a.user_id] = pausedBy[a.user_id] || []).push(id);
    await core.audit(null, 'account.autopause', id, Object.assign({ user: a.user_id }, meta, trade ? (trade.pte ? { trade: true, engine: 'pte', uncertain: trade.uncertain || undefined } : { trade: true, key: 'paused:' + pauseKey(rec, id) }) : {})); }
  await autoPut(rec.key, rec);
  for (const uid of Object.keys(heldBy)) await core.notify(null, +uid, PAY_BELL[0], PAY_BELL[1], 'payouts');
  for (const [uid, ids] of Object.entries(pausedBy)) { const b = PAUSE_BELL(ids); await core.notify(null, +uid, b[0], b[1], 'accounts'); }
  return rec;
}

// Undo what the scan did for an alert key, once staff decide the alert (dismiss it, or confirm it with their own action).
// A payout or account that staff held or paused themselves since is left alone; one another open alert also wants held or paused
// is handed to that alert instead of being let go.
async function release(key, by, why) {
  const core = require('./core'); const all = await autoAll(); const rec = all[key]; if (!rec || !rec.open) return null;
  rec.open = false; rec.closedAt = new Date().toISOString(); rec.closedBy = by || ''; rec.why = why || '';
  await autoPut(key, rec);
  const others = Object.values(all).filter((o) => o.open && o.key !== key);
  const meta = { actor: ACTOR, alert: rec.ids[rec.ids.length - 1], rule: rec.type, by: by || '', reason: why || '' };
  const freedPay = {}, freedAcc = {};
  const holds = (await kv(HOLDK)) || {};
  for (const code of rec.held) { const e = holds[code]; if (!e || e.auto !== key) continue;
    const p = await db.one('SELECT code, user_id, account_id, status FROM payouts WHERE code=$1', [code]);
    const heir = p && p.status === 'requested' && others.find((o) => o.block && o.uids.includes(p.user_id));
    if (heir) { await db.q("UPDATE kv SET v = jsonb_set(v, ARRAY[$2::text], $3::jsonb), updated_at=now() WHERE k=$1 AND v->$2->>'auto' = $4", [HOLDK, code, JSON.stringify(autoEntry(heir)), key]); heir.held.push(code); await autoPut(heir.key, heir); continue; }
    const gone = await db.one("UPDATE kv SET v = v - $2::text, updated_at=now() WHERE k=$1 AND v->$2->>'auto' = $3 RETURNING 1", [HOLDK, code, key]);
    if (!gone) continue;
    await core.audit(null, 'payout.autorelease', code, meta);
    if (p && p.status === 'requested') (freedPay[p.user_id] = freedPay[p.user_id] || []).push(code); }
  for (const id of rec.paused) { const heir = others.find((o) => o.covers.includes(id));
    if (heir) { const moved = await db.one("UPDATE accounts SET sim = jsonb_set(sim, '{riskPause}', to_jsonb($2::text)) WHERE id=$1 AND sim->>'riskPause' = $3 RETURNING id", [id, heir.key, key]); if (moved) { heir.paused.push(id); await autoPut(heir.key, heir); } continue; }
    const a = await db.one("UPDATE accounts SET sim = sim - 'paused' - 'riskPause' WHERE id=$1 AND sim->>'riskPause' = $2 RETURNING id, user_id, phase", [id, key]);
    if (!a) continue;
    // SkyX (perps): unpaused in the engine (once per release: the key), only while the pause there is still the scan's;
    // the outbox tells the trader, so the scan's own bell leaves this account out
    const ta = await PW.tradeOf(id); let trade = null;
    if (ta && ta.engine === 'pte') { try { trade = await pteResume(ta, rec, key); } catch (e) { trade = { failed: e.message }; }
      if (trade.failed) { require('./integrations').alert('risk', `:warning: ${id} (trading engine) could not be reopened after alert ${key} was decided (${trade.failed}). Set it to Open on the Trading Engine page.`).catch(() => {}); trade = null; } }
    else if (ta) { if (ta.status === 'paused' && ta.closed_reason === RISK_REASON) { try { trade = await PW.unpause(id, { reason: 'Review finished', key: pauseKey(rec, id) + ':end:' + Date.parse(rec.closedAt) }); } catch (e) { console.error('risk autoresume', id, e.message); require('./integrations').alert('risk', `:warning: ${id} (SkyX) could not be unpaused after alert ${key} was decided (${e.message}). Resume it by hand.`).catch(() => {}); } } }
    await core.audit(null, 'account.autoresume', id, Object.assign({}, meta, !ta ? {} : ta.engine === 'pte' ? { trade: true, engine: 'pte', tradeStatus: (trade && trade.status) || ta.status, skipped: (trade && trade.skipped) || undefined } : { trade: true, tradeStatus: trade ? trade.status : ta.status }));
    if (!ta && OPEN_PHASES.includes(a.phase)) (freedAcc[a.user_id] = freedAcc[a.user_id] || []).push(id); }
  for (const [uid, codes] of Object.entries(freedPay)) await core.notify(null, +uid, codes.length === 1 ? `Payout ${codes[0]} is back in review` : 'Your payouts are back in review', 'Our check is done. Your payout continues through the usual review.', 'payouts');
  for (const [uid, ids] of Object.entries(freedAcc)) await core.notify(null, +uid, `Trading is open again on ${ids.join(', ')}`, 'You can open new trades again.', 'accounts');
  return rec;
}
// The open scan hold that covers this trader's payouts, if any (approval is refused while it lasts, unless staff released this one)
async function blockFor(userId, code) { return Object.values(await autoAll()).find((o) => o.open && o.block && o.uids.includes(+userId) && !(o.released || []).includes(code)) || null; }
// Staff released one payout by hand: it stays approvable while the alert is still open
async function staffReleased(userId, code) { for (const o of Object.values(await autoAll())) if (o.open && o.block && o.uids.includes(+userId) && !(o.released || []).includes(code)) { o.released = (o.released || []).concat([code]); await autoPut(o.key, o); } }
// A payout requested while a scan hold covers the trader goes straight on hold (the trader gets the same neutral bell)
async function onRequest(code, userId) {
  soon();
  try { const o = await blockFor(userId, code); if (!o) return;
    if (!(await holdIfFree(code, autoEntry(o)))) return;
    o.held.push(code); await autoPut(o.key, o);
    const p = await db.one('SELECT account_id FROM payouts WHERE code=$1', [code]);
    await require('./core').audit(null, 'payout.autohold', code, { actor: ACTOR, alert: o.ids[o.ids.length - 1], rule: o.type, ruleName: NAME[o.type] || o.type, user: +userId, account: p && p.account_id });
    await require('./core').notify(null, +userId, PAY_BELL[0], PAY_BELL[1], 'payouts');
  } catch (e) { console.error('risk onRequest', e.message); }
}
// Closed records are kept 90 days for the record
async function pruneAuto() { const all = await autoAll(); const cut = Date.now() - 90 * 864e5; const old = Object.values(all).filter((o) => !o.open && new Date(o.closedAt || o.at) < cut).map((o) => o.key); if (old.length) await db.q('UPDATE kv SET v = v - $2::text[], updated_at=now() WHERE k=$1', [AUTO, old]); }

// Staff save the alerts list from the Risk board (PUT /store/risk.alerts). The board sends the list it loaded, so: alerts the scan
// added since are kept, an alert is never put back to New (no staff action does that, so it is a stale copy), and alerts that moved
// from open to decided are returned so what the scan did for them can be released.
async function staffSave(list) {
  if (!Array.isArray(list)) { const e = new Error('Send the alerts as a list.'); e.status = 400; throw e; }
  const old = (await kv('store.risk.alerts')) || []; const byId = Object.fromEntries(old.map((a) => [a.id, a])); const seen = new Set();
  const decided = [];
  const value = list.filter((x) => x && typeof x === 'object' && x.id).map((x) => { seen.add(x.id); const o = byId[x.id]; if (!o) return x;
    if (x.st === 'new' && o.st !== 'new') return Object.assign({}, x, { st: o.st, closed: o.closed, rv: o.rv, auto: o.auto });
    if (o.auto && !x.auto) x = Object.assign({}, x, { auto: o.auto });
    if (OPEN_ST.includes(o.st) && ['dismissed', 'confirmed'].includes(x.st)) decided.push(x);
    return x; });
  old.forEach((a) => { if (!seen.has(a.id)) value.push(a); });
  value.sort((a, b) => String(b.first).localeCompare(String(a.first)));
  return { value: value.slice(0, 5000), decided };
}
async function afterStaffSave(value, decided, by) {
  for (const x of decided) { if (value.some((y) => y.key === x.key && OPEN_ST.includes(y.st))) continue; await release(x.key, by, x.st === 'dismissed' ? 'Alert dismissed' : 'Alert decided'); }
}

// ---- Evidence for one payout (Risk › Payout Reviews drawer): who the trader is linked to, and what the cross-account detectors
// find on their perps fills over the last `days` days, worked out now (nothing stored, nothing acted on). Hedge and copy list every
// match, also below the rule's count (reach says whether the rule fires); group, latency use the rule's own thresholds.
const EV_TYPES = ['hedge', 'copy', 'group', 'latency', 'multi', 'payment', 'share', 'hft', 'payoutpat', 'vpn'];
async function evidence(code, days) {
  const p = await db.one('SELECT id, code, user_id, account_id, requested_at, status, amount FROM payouts WHERE code=$1', [String(code || '')]); if (!p) require('./util').bad('Payout not found', 404);
  days = Math.max(7, Math.min(90, Number(days) || 30)); const since = new Date(Date.now() - days * 864e5); const uid = p.user_id;
  const cfg = Object.assign({}, DEF, (await kv('store.risk.detectors')) || {}); Object.keys(DEF).forEach((k) => { cfg[k] = Object.assign({}, DEF[k], cfg[k] || {}); });
  const I = require('./identity'); const RP = require('./riskperps');
  const links = await I.linksOf(uid); const ids = [uid].concat(links.map((l) => l.id)); const LW = Object.fromEntries(links.map((l) => [l.id, l.why]));
  const idWhy = Object.values(I.WHY);
  const [accts, tas] = await Promise.all([
    db.all("SELECT id, user_id, kind, phase, size::float size FROM accounts WHERE user_id = ANY($1::int[]) ORDER BY user_id, created_at DESC", [ids]),
    db.all("SELECT ta.id, ta.user_id, ta.kind, ta.fs_account, ta.start_balance::float start_balance, ta.rules, (SELECT f.comp FROM accounts f WHERE f.id = ta.fs_account) comp FROM trade_accounts ta WHERE ta.user_id = ANY($1::int[]) AND ta.kind <> 'practice' AND ta.fs_account IS NOT NULL", [ids])]);
  const mineIds = tas.map((t) => t.id); const T = (k) => cfg[k].th.map(Number);
  const win = Math.max(T('copy')[0] || 0, T('group')[1] || 0, 1);
  const [own, near] = mineIds.length ? await Promise.all([
    db.all('SELECT f.id, f.acct_id, f.order_id, f.cid, f.market, f.side, f.sz::float sz, f.px::float px, f.realized::float realized, f.kind, f.epoch, f.created_at, ta.engine FROM trade_fills f JOIN trade_accounts ta ON ta.id=f.acct_id WHERE f.acct_id = ANY($1::bigint[]) AND f.created_at > $2 ORDER BY f.id', [mineIds, new Date(+since - LOOKBACK)]),
    // other traders' opening fills on the same market within the copy / group window of one of this person's opening fills. The
    // market is matched under its old and current id too (AAPL-PERP / XYZ-AAPL-PERP): a wider read only, canonFills decides the
    // market each fill is on and crossDetect pairs by that
    db.all(`SELECT DISTINCT f2.id, f2.acct_id, f2.order_id, f2.cid, f2.market, f2.side, f2.sz::float sz, f2.px::float px, f2.realized::float realized, f2.kind, f2.epoch, f2.created_at, t2.engine FROM trade_fills f1
      JOIN trade_fills f2 ON f2.market = ANY(ARRAY[f1.market, 'XYZ-' || f1.market, regexp_replace(f1.market, '^XYZ-', '')]) AND f2.created_at BETWEEN f1.created_at - make_interval(secs => $3) AND f1.created_at + make_interval(secs => $3) AND f2.acct_id <> ALL($1::bigint[])
      JOIN trade_accounts t2 ON t2.id = f2.acct_id AND t2.kind <> 'practice' AND t2.fs_account IS NOT NULL
      WHERE f1.acct_id = ANY($1::bigint[]) AND f1.created_at > $2 AND f1.kind = 'trade' AND f1.realized = 0 AND f2.kind = 'trade' AND f2.realized = 0 LIMIT 20000`, [mineIds, since, win])]) : [[], []];
  const others = near.length ? await db.all('SELECT ta.id, ta.user_id, ta.kind, ta.fs_account, ta.start_balance::float start_balance, ta.rules, (SELECT f.comp FROM accounts f WHERE f.id = ta.fs_account) comp FROM trade_accounts ta WHERE ta.id = ANY($1::bigint[])', [[...new Set(near.map((f) => f.acct_id))]]) : [];
  const A = Object.fromEntries(tas.concat(others).map((t) => [t.id, { uid: t.user_id, fs: t.fs_account, start: t.start_balance, rules: t.rules || {}, kind: t.kind, comp: t.comp || null }]));
  // links as seen from this trader (a link between two other sign-ups that does not involve them is not shown here)
  const link = (a, b) => (a === uid ? LW[b] || [] : b === uid ? LW[a] || [] : (LW[a] && LW[b] ? ['Both linked to this trader'] : []));
  const same = (a, b) => { const o = a === uid ? b : b === uid ? a : null; return o != null && (LW[o] || []).some((w) => idWhy.includes(w)); };
  const evFills = canonFills(own.concat(near)); const copy = await copyTags(evFills);
  const pos = RP.positions(evFills);
  const every = RP.crossDetect({ pos, accts: A, copy, link, same, since, th: { hedge: [T('hedge')[0], 1], copy: [T('copy')[0], 1, T('copy')[2]], group: T('group') } }).filter((x) => x.uids.includes(uid));
  const reach = (x) => (x.type === 'hedge' ? T('hedge')[1] : x.type === 'copy' ? T('copy')[1] : 0);
  const matches = every.map((x) => ({ type: x.type, label: NAME[x.type], key: x.key, sum: x.sum, ev: x.ev, count: x.n, exempt: x.exempt || 0, need: reach(x) || null, fires: x.type === 'group' || x.n >= reach(x), uids: x.uids, link: x.link || [] }));
  // quick round trips on this trader's own accounts, against the latency rule
  const mine = own.filter((f) => +new Date(f.created_at) > +since && (A[f.acct_id] || {}).uid === uid); const trips = roundTrips(mine); const [lsec, lpct, lmin] = T('latency');
  const quick = trips.filter((t) => t.sec <= lsec); const won = quick.filter((t) => t.realized > 0).length;
  const latency = { trips: trips.length, quick: quick.length, maxSec: lsec, winPct: quick.length ? Math.round(won / quick.length * 100) : 0, realized: Math.round(quick.reduce((s, t) => s + t.realized, 0) * 100) / 100, needPct: lpct, needN: lmin, fires: quick.length >= lmin && quick.length && won / quick.length * 100 >= lpct };
  const al = ((await kv('store.risk.alerts')) || []).filter((a) => (a.uids || []).includes(uid) && EV_TYPES.includes(a.type) && (OPEN_ST.includes(a.st) || Date.now() - new Date(a.last || a.first) < 90 * 864e5))
    .slice(0, 30).map((a) => ({ id: a.id, type: a.type, label: NAME[a.type] || a.type, st: a.st, sev: a.sev, sum: a.sum, first: a.first, gone: !!a.gone }));
  const U = Object.fromEntries((await db.all('SELECT id, tid, first, last FROM users WHERE id = ANY($1::int[])', [[...new Set(matches.flatMap((m) => m.uids).concat(ids))]])).map((u) => [u.id, u]));
  const who = (i) => (U[i] ? { id: i, tid: U[i].tid, name: `${U[i].first} ${(U[i].last || '').charAt(0)}.` } : { id: i });
  // the monthly payout limit for this payout's UTC month, counted per person (core.monthPay): what this login and its linked
  // sign-ups requested before it. over: this payout goes past the limit; byLinks: only because of the linked sign-ups
  // a failure here leaves the rest of the panel as it is: { error } in place of the figures
  let month;
  try {
    const mp = await require('./core').monthPay(db, uid, { at: p.requested_at, before: p });
    const MU = mp.links.length ? Object.fromEntries((await db.all('SELECT id, tid, first, last FROM users WHERE id = ANY($1::int[])', [mp.links.map((x) => x.id)])).map((u) => [u.id, u])) : {};
    const amt = Number(p.amount) || 0; const r2 = (n) => Math.round(n * 100) / 100;
    month = { cap: mp.cap || null, month: new Date(p.requested_at).toISOString().slice(0, 7), own: mp.own, linked: mp.linked, amount: amt,
      links: mp.links.map((x) => Object.assign({ amount: x.amount }, MU[x.id] ? { id: x.id, tid: MU[x.id].tid, name: `${MU[x.id].first} ${(MU[x.id].last || '').charAt(0)}.` } : { id: x.id })),
      over: mp.cap > 0 && r2(mp.paid + amt) > mp.cap, byLinks: mp.cap > 0 && r2(mp.paid + amt) > mp.cap && r2(mp.own + amt) <= mp.cap };
  } catch (e) { console.error('[evidence] monthly limit', p.code, e.message); month = { error: 'Could not check the monthly payout limit. Use Check Again.' }; }
  return { code: p.code, trader: who(uid), days, at: new Date().toISOString(), month,
    links: links.map((l) => Object.assign(who(l.id), { why: l.why, accounts: accts.filter((a) => a.user_id === l.id).map((a) => ({ id: a.id, kind: a.kind, phase: a.phase, size: a.size })) })),
    accounts: accts.filter((a) => a.user_id === uid).map((a) => ({ id: a.id, kind: a.kind, phase: a.phase, size: a.size })),
    matches: matches.map((m) => Object.assign({}, m, { traders: m.uids.map(who) })), latency, alerts: al };
}

// ---- Daily summary by email (Risk > Settings > Daily Summary by Email at 6:00 PM ET), to active admin and risk staff ----
async function dailySummary(force) {
  const SET = await settings(); if (SET.email === false && !force) return 0;
  const p = etParts(Date.now()); if (p.h < 18 && !force) return 0;
  const day = `${p.y}-${String(p.mo + 1).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  if (!force && !(await db.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', ['risksum:' + day]))) return 0;
  const al = (await kv('store.risk.alerts')) || []; const open = al.filter((a) => OPEN_ST.includes(a.st)); const sla = Number(SET.sla) || 24;
  const overdue = open.filter((a) => Date.now() - new Date(a.raised || a.first) > sla * 3600e3).length;
  const today = al.filter((a) => a.raised && Date.now() - new Date(a.raised) < 864e5).length;
  const auto = (await db.one("SELECT count(*) FILTER (WHERE action='payout.autohold')::int h, count(*) FILTER (WHERE action='account.autopause')::int p FROM audit WHERE action IN ('payout.autohold','account.autopause') AND created_at > now() - interval '24 hours'"));
  const holds = Object.keys((await kv(HOLDK)) || {}).length;
  const pays = (await db.one("SELECT count(*)::int n FROM payouts WHERE status='requested'")).n;
  const closed = (await db.one("SELECT count(*)::int n FROM accounts WHERE breached_at > now() - interval '24 hours'")).n;
  const sev = (s) => open.filter((a) => a.sev === s).length;
  const url = require('./hosts').urlFor('admin', '/risk#alerts');
  const body = `Risk summary for ${new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' })}\n\n` +
    `Open alerts: ${open.length} (${sev('high')} high, ${sev('medium')} medium, ${sev('low')} low)\nOverdue (open longer than ${sla} hours): ${overdue}\nNew alerts in the last 24 hours: ${today}\n` +
    `Done by the risk scan in the last 24 hours: ${auto.h} payout${auto.h === 1 ? '' : 's'} held, ${auto.p} account${auto.p === 1 ? '' : 's'} paused\nPayouts on hold: ${holds}\nPayouts waiting for review: ${pays}\nAccounts closed in the last 24 hours: ${closed}\n\nOpen the Risk desk: ${url}`;
  const staff = await db.all("SELECT email FROM users WHERE role IN ('admin','risk') AND status='active' AND email LIKE '%@%'");
  const M = require('./mail'); for (const s of staff) await M.send(s.email, `Risk summary: ${open.length} open alert${open.length === 1 ? '' : 's'}${overdue ? `, ${overdue} overdue` : ''}`, body, 'risksum');
  return staff.length;
}

// The act lock (see scan). Waiting for it holds no connection: each try is a short transaction with pg_try_advisory_xact_lock,
// and a lock held by another scan is tried again every 2 seconds, for 2 minutes at most. The transaction that got it stays open,
// idle, while fn runs on other connections, so it may stay idle for up to 15 minutes (SET LOCAL below raises the idle limit to 15 minutes for this transaction).
const ACT_KEY = 'fundedsky.riskscan.act'; const BUSY = Symbol('busy');
async function actLocked(fn, waitMs = 120000) {
  const until = Date.now() + waitMs;
  for (;;) {
    const r = await db.tx(async (c) => { await c.q("SET LOCAL idle_in_transaction_session_timeout = '15min'"); const got = await c.one('SELECT pg_try_advisory_xact_lock(hashtext($1)) ok', [ACT_KEY]); return got && got.ok ? fn() : BUSY; });
    if (r !== BUSY) return r;
    if (Date.now() >= until) require('./util').bad('A scan is already running. Try again in a minute.', 409);
    await new Promise((ok) => setTimeout(ok, Math.min(2000, Math.max(0, until - Date.now()))));
  }
}

let timer = null;
let first = null;
// The 10-minute timer never starts a scan while the last one from this server is still going (it skips that turn)
let running = null;
const run = () => { if (running) return running; running = scan().catch((e) => console.error('risk scan', e.message)).then(() => dailySummary().catch((e) => console.error('risk summary', e.message))).finally(() => { running = null; }); return running; };
function start() { if (timer) return; timer = setInterval(run, 10 * 60000); first = setTimeout(run, 20000); }
// A payout request runs the scan soon (once per minute at most), so hedging, copying or a duplicate identity behind it is raised and
// acted on (a severe rule holds the payout) before staff review it, rather than at the next 10-minute turn. Only while the timer runs.
let soonT = null;
function soon() { if (!timer || soonT) return; soonT = setTimeout(() => { run(); setTimeout(() => { soonT = null; }, 60000).unref(); }, 3000); soonT.unref(); }
function stop() { clearInterval(timer); clearTimeout(first); clearTimeout(soonT); timer = null; first = null; soonT = null; }
module.exports = { canonFills, copyTags, act, actSevere, SEVERE, evidence, RISK_REASON, RETIRED, roundTrips, perpsDetect, detectorList, scan, start, stop, actLocked, DEF, actReset, SET0, release, blockFor, staffReleased, onRequest, staffSave, afterStaffSave, dailySummary, closesCrossed, overWeekend, newsCounts, isTest };
