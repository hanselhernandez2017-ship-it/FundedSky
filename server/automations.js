// Automated emails and housekeeping. Each email goes once per account or trader (auto_sent), whether or not an email
// provider is connected: without one they are logged in the outbox (status logged) and are NOT sent later when Resend is set up.
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const mail = require('./mail');
const { money, round2 } = require('./util');
const cents = (v) => '$' + round2(v).toLocaleString('en-US', { minimumFractionDigits: round2(v) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const BASE = () => require('./auth').BASE();
async function once(key) { const r = await db.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', [key]); return !!r; }
const K = (s) => '$' + Number(s) / 1000 + 'K';
// The start of the inactivity clock: the latest of the last trade, opening, funding, a reset and a reinstatement (also read by
// dc_alerts.js for the inactivity DM, so both count the same days)
const lastActive = (a) => new Date(Math.max(...[a.last_trade_at, a.funded_at, a.created_at, (a.steps || {}).reset, a.reset_at, a.reinstated_at].filter(Boolean).map((d) => new Date(d).getTime())));
// Paused for an open payment dispute (payments.disputeOpened sets sim.paused and sim.pausedFor): the trader cannot trade, so the
// inactivity clock does not run. Closing the dispute un-pauses and sets reinstated_at (admin.js), so the clock starts again from there.
const disputePaused = (a) => !!(a.sim && a.sim.paused && a.sim.pausedFor);
// One run at a time, across app instances too: a lease in kv 'automations.running' (server/lease.js) with the start time and the
// run's id, refreshed every minute while the run works. A lease not refreshed for 10 minutes is from a run that crashed and is
// taken over. A run that finds the lease held does nothing ({ skipped: 'running' }). A run still going after 3 hours stops
// refreshing it; the account loop then stops at the next account.
let held = null;
async function run() {
  const L = await require('./lease').acquire('automations.running', { staleSec: 600, beatSec: 60, maxSec: 3 * 3600 });
  if (!L) return { skipped: 'running' };
  held = L;
  try { return await runOnce(); } finally { if (held === L) held = null; await L.release(); }
}
async function runOnce() {
  const out0 = await housekeeping();
  // competitions start and end on their dates (Eastern Time)
  const sched = await require('./comps').schedule().catch((e) => { console.error('comps schedule', e.message); return {}; });
  await require('./comps').sync().catch((e) => console.error('comps sync', e.message));
  // today's rank of every ranked entrant (Rank Over Time on the Competitions page); the same day is overwritten, never added twice
  await require('./comps').snapshot().catch((e) => console.error('comps snapshot', e.message));
  const cat = await core.catalog(); const out = out0; if (sched.started) out.compsStarted = sched.started; if (sched.ended) out.compsEnded = sched.ended; const mrules = (await mail.cfg()).rules;
  const hit = (k) => { out[k] = (out[k] || 0) + 1; };
  try { const n = await require('./support').autoClose(); if (n) out.ticketsClosed = n; } catch (e) { console.error('autoClose', e.message); }
  // one time: Support's saved replies go to the SkyX defaults unless staff edited them (server/perpsw.js macrosOnce)
  try { const m = await require('./perpsw').macrosOnce(); if (m) out.supportMacros = m; } catch (e) { console.error('support macros', e.message); }
  try { const n = await require('./mail').releaseHeld(); if (n) out.mailReleased = n; } catch (e) { console.error('releaseHeld', e.message); }
  // a Rise send claimed more than 10 minutes ago that never finished: Finance is told once per claim (flows.riseStale), nothing changes
  try { const n = await require('./flows').riseStale(); if (n.length) out.riseStale = n.length; } catch (e) { console.error('rise stale', e.message); }
  // two-step: a passed Phase 1 whose Phase 2 the outbox did not open gets it now (bridge.openMissingPhase2, idempotent)
  try { const r = await require('./trade/bridge').openMissingPhase2({ why: 'automations' }); if (r.opened.length) out.phase2Opened = r.opened.length; } catch (e) { console.error('open missing Phase 2', e.message); }
  // once a day (Eastern Time): files on tickets solved more than 6 months ago are deleted (the messages stay)
  try { if (await once('fileprune:' + new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }))) { const n = await require('./files').prune(); if (n) out.filesRemoved = n; } } catch (e) { console.error('file retention', e.message); }
  // data export files that were downloaded or expired are deleted (server/dataexport.js); the download route also refuses them
  try { const n = await require('./dataexport').cleanup(); if (n) out.exportsRemoved = n; } catch (e) { console.error('data export cleanup', e.message); }
  // Compliance > Monitoring rules (server/aml.js), and Finance's Monday 10:00 AM batch suggestion
  try { const r = await require('./aml').scan(); if (r.fresh) out.amlAlerts = r.fresh; if (r.held) out.amlHeld = r.held; } catch (e) { console.error('aml scan', e.message); }
  try { const r = await require('./aml').suggestBatch(); if (r) out.batchSuggested = r.n; } catch (e) { console.error('batch suggestion', e.message); }
  const acc = await db.all("SELECT a.*, u.email, u.first, u.status, u.kyc_status FROM accounts a JOIN users u ON u.id=a.user_id WHERE u.email NOT LIKE '%.fundedsky.test' AND a.phase IN ('active','passed','breached','review')");
  for (const a of acc) {
    if (held && held.lost) { out.stopped = 'lease lost'; return out; }
    if (a.status === 'banned') continue;
    // a passed evaluation waiting for the trader: the agreement to sign, or the activation fee to pay (it never expires)
    if (a.phase === 'passed') { try { const k = await passedReminders(a, cat); if (k) hit(k); } catch (e) { console.error('passed reminder', a.id, e.message); } }
    const url = BASE() + '/app#account?acct=' + a.id; const r = R.rulesFor(cat, a); const profit = Number(a.balance) - Number(a.start_bal);
    // Inactivity rule: no trade for the set number of days closes the account (warned 3 days before).
    // The clock runs from the latest of the last trade, opening, funding, a reset and a reinstatement (a reinstated account starts afresh).
    if (a.phase === 'active' && r.inactivity > 0 && !disputePaused(a)) { const lastAt = lastActive(a); const idle = (Date.now() - lastAt) / 864e5;
      if (idle >= r.inactivity && await require('./perpsw').tradeOf(a.id)) {
        // SkyX (perps): closed through the engine (once per idle spell: the key), which tells the trader from its outbox
        try { const c = await require('./perpsw').close(a.id, { reason: `Inactivity: no trades for ${r.inactivity} days`, key: 'inactive:' + a.id + ':' + lastAt.toISOString().slice(0, 10) });
          if (c && !c.already && !c.skipped && !c.dup) { await core.audit(null, 'rule.inactive', a.id, { reason: `Inactivity: no trades for ${r.inactivity} days`, days: r.inactivity, lastTrade: a.last_trade_at || null, trade: true }); hit('inactiveClosed'); } }
        catch (e) { console.error('inactivity close', a.id, e.message); }
        continue; }
      if (idle >= r.inactivity) { const shut = await db.one("UPDATE accounts SET phase='breached', breached_at=now(), breach_reason=$2 WHERE id=$1 AND phase='active' RETURNING id", [a.id, `Inactivity: no trades for ${r.inactivity} days`]);
        // an automatic decision: logged on the account (its History tab shows "Closed for Inactivity")
        // only the run whose UPDATE closed it logs and tells the trader (another runner, or staff, may have changed it first)
        if (shut) { await core.audit(null, 'rule.inactive', a.id, { reason: `Inactivity: no trades for ${r.inactivity} days`, days: r.inactivity, lastTrade: a.last_trade_at || null }); await core.notify(db, a.user_id, `${a.id} closed for inactivity`, `No trades for ${r.inactivity} days.`, 'account?acct=' + a.id); hit('inactiveClosed'); } continue; }
      if (idle >= r.inactivity - 3 && await once('idlewarn:' + a.id + ':' + lastAt.toISOString().slice(0, 10))) { await core.notify(db, a.user_id, `Trade on ${a.id} to keep it open`, `This account closes after ${r.inactivity} days without a trade. Place a trade within ${Math.max(1, Math.ceil(r.inactivity - idle)) === 1 ? '1 day' : Math.max(1, Math.ceil(r.inactivity - idle)) + ' days'}.`, 'account?acct=' + a.id); mail.t('inactive2', a.user_id, Object.assign({ account: a.id, url }, require('./fills').idleVars(r.inactivity, idle))); hit('idleWarned'); }
      else if (idle >= r.inactivity - 7 && idle < r.inactivity - 3 && await once('idle1:' + a.id + ':' + lastAt.toISOString().slice(0, 10))) { mail.t('inactive1', a.user_id, Object.assign({ account: a.id, url }, require('./fills').idleVars(r.inactivity, idle))); hit('idleNudged'); } }
    if (a.kind === 'evaluation' && a.phase === 'active') {
      if (profit >= r.target / 2 && profit < r.target && await once('halfway:' + a.id)) { mail.t('halfway', a.user_id, { account: a.id, size: K(a.size), profit: money(profit), target: money(r.target), profit_n: String(Math.round(profit)), target_n: String(r.target), url }); hit('halfway'); }
      if (profit >= r.target && a.days_traded < r.minDays && await once('target:' + a.id)) { mail.t('target', a.user_id, { account: a.id, size: K(a.size), days: String(r.minDays - a.days_traded), days_s: r.minDays - a.days_traded === 1 ? '' : 's', days_n: String(a.days_traded), min_days: String(r.minDays), url }); hit('target'); }
      if (!r.consOff && profit >= r.target && Number(a.best_day) > (r.consistency / 100) * profit && await once('consistency:' + a.id)) { mail.t('consistency', a.user_id, { account: a.id, size: K(a.size), what: 'pass', share_n: String(Math.round(Number(a.best_day) / profit * 100)), limit: r.consistency + '%', url }); hit('consistency'); }
      const traded = await db.one('SELECT 1 FROM trades WHERE account_id=$1 LIMIT 1', [a.id]);
      if (!traded && new Date(a.created_at) < new Date(Date.now() - 24 * 3600e3) && new Date(a.created_at) > new Date(Date.now() - 7 * 86400e3) && await once('firstday:' + a.id)) { mail.t('firstday', a.user_id, Object.assign({ account: a.id, size: K(a.size), platform: a.platform, url }, require('./fills').newsVars(cat, a.plan, a.size, a.rs))); hit('firstday'); }
    }
    if (a.kind === 'funded' && a.phase === 'active') {
      if (a.funded_at && a.parent_id && new Date(a.funded_at) < new Date(Date.now() - 86400e3) && new Date(a.funded_at) > new Date(Date.now() - 7 * 86400e3) && await once('certificate:' + a.id)) { mail.t('certificate', a.user_id, { account: a.id, size: K(a.size), url: BASE() + '/app#rewards?tab=certs' }); hit('certificate'); }
      { const cp = Number(a.balance) - Number(a.cycle_profit_start || a.start_bal); if (cp > 0 && (a.cycle_win_days || 0) >= (r.winDays || 5) && Number(a.cycle_best) > (r.consistency / 100) * cp && await once('fconsistency:' + a.id + ':' + (a.payout_count || 0))) { mail.t('consistency', a.user_id, { account: a.id, size: K(a.size), what: 'request a payout', share_n: String(Math.round(Number(a.cycle_best) / cp * 100)), limit: r.consistency + '%', url }); hit('consistency'); } }
      if (!(a.payout_count > 0)) { const pend = await db.one("SELECT 1 FROM payouts WHERE account_id=$1 AND status IN ('requested','approved')", [a.id]); await require('./trade/bridge').preload(a); const q = R.payoutQuote(cat, a, { pending: !!pend }); if (q.ok && await once('eligible:' + a.id)) { mail.t('eligible', a.user_id, { account: a.id, amount: money(q.max), split: q.split + '%', url: BASE() + '/app#payouts' }); hit('eligible');
          // Identity check (kyc), once per trader, only with a newly eligible account (never to accounts that qualified before), and only
          // when kyc_status is none (never started, or a non-final rejection asked them to try again). Payouts need a verified identity.
          if (a.kyc_status === 'none' && await once('kyc:' + a.user_id)) { mail.t('kyc', a.user_id, { url: BASE() + '/app#settings?tab=identity' }); hit('kyc'); } } }
    }
    if (a.kind === 'evaluation' && a.phase === 'breached' && a.breached_at) {
      const since = Date.now() - new Date(a.breached_at);
      // an account closed by staff (Close Account) cannot be reset, so it gets no reset offer (the 30-day winback below still applies)
      if (!(a.sim && a.sim.staffClosed) && since < 3 * 86400e3 && (since >= 86400e3 || !mrules.noMkAfterBreach) && !(await db.one("SELECT 1 FROM orders WHERE user_id=$1 AND status='paid' AND paid_at > $2", [a.user_id, a.breached_at])) && await once('resetoffer:' + a.id)) { /* the reset fee stored on the account: the one reset checkout charges */ const price = Number((core.feesOf(cat, a) || {}).reset) || 0; mail.t('resetoffer', a.user_id, { account: a.id, size: K(a.size), price: money(price), url: BASE() + '/reset?acct=' + a.id }); hit('resetoffer'); }
      if (since > 30 * 86400e3) { const after = await db.one("SELECT 1 FROM orders WHERE user_id=$1 AND status='paid' AND paid_at > $2", [a.user_id, a.breached_at]); const active = await db.one("SELECT 1 FROM accounts WHERE user_id=$1 AND phase='active'", [a.user_id]);
        if (!after && !active && await once('winback:' + a.user_id)) { mail.t('winback', a.user_id, { url: BASE() + '/checkout' }); hit('winback'); } }
    }
  }
  // payouts: certificate when paid, review ask two days after the first one
  for (const p of await db.all("SELECT p.*, a.size FROM payouts p JOIN accounts a ON a.id=p.account_id WHERE p.status='paid' AND p.paid_at > now() - interval '30 days'")) {
    if (new Date(p.paid_at) < new Date(Date.now() - 3 * 86400e3) && await once('paycert:' + p.code)) { mail.t('paycert', p.user_id, { amount: money(p.amount), code: p.code, url: BASE() + '/app#rewards?tab=certs' }); hit('paycert'); }
    const first = await db.one("SELECT code FROM payouts WHERE user_id=$1 AND status='paid' ORDER BY paid_at LIMIT 1", [p.user_id]);
    if (first && first.code === p.code && new Date(p.paid_at) < new Date(Date.now() - 5 * 86400e3) && await once('reviewask:' + p.user_id)) { mail.t('reviewask', p.user_id, { amount: money(p.amount), url: BASE() + '/app#rewards' }); hit('reviewask'); }
  }
  // affiliate statement on the 1st of each month (Eastern Time), for last month
  { const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
    if (et.getDate() === 1) { const prev = new Date(et.getFullYear(), et.getMonth() - 1, 1); const month = prev.toLocaleString('en-US', { month: 'long' }); const ym = prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');
      const A = require('./affiliates'); for (const x of (await A.list()).filter((y) => y.status === 'active' && y.user)) { if (!(await once('affstatement:' + x.user + ':' + ym))) continue; const sm = await A.summary(x.user); if (!sm) continue;
        const os = (await A.orders([x.user])).filter((o) => o.aff === x.user && o.status === 'paid' && new Date(o.paid_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).slice(0, 7) === ym);
        mail.t('affstatement', x.user, { month, orders: String(os.length), revenue: money(os.reduce((s2, o) => s2 + o.total, 0)), owed: money(sm.owed), url: BASE() + '/app#affiliates' }); hit('affstatement'); } } }
  // two days after sign-up, for people who have not bought yet: a simple guide to picking a size
  { const p0 = (cat.plans || []).find((p) => p.active !== false && p.kind === 'evaluation') || (cat.plans || [])[0]; const sz = ((p0 && p0.sizes) || []).filter((z) => z.active !== false).slice(0, 3);
    const rows = {}; sz.forEach((z, i) => { const r = R.rulesFor(cat, { plan: p0.id, size: z.size, kind: 'evaluation', addons: [] }); rows['s' + (i + 1)] = K(z.size); rows['r' + (i + 1)] = `Target ${money(r.target)} · Max loss ${money(r.maxLoss)}`; });
    for (const u of await db.all("SELECT id FROM users WHERE role='trader' AND status='active' AND email NOT LIKE '%.fundedsky.test' AND created_at < now() - interval '2 days' AND created_at > now() - interval '14 days' AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id=users.id AND o.status='paid')")) {
      if (await once('firstbuy:' + u.id)) { mail.t('firstbuy', u.id, Object.assign({ url: BASE() + '/checkout' }, rows)); hit('firstbuy'); } } }
  // abandoned checkout: a reminder with a one-time code, then a last call before it ends
  const rec = Object.assign({ on: true, delay: 2, pct: 10, expiry: 48, oneTime: true, firstOnly: true }, (cat.x || {}).recovery || {});
  if (rec.on) {
    const left = await db.all(`SELECT o.*, u.email FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status='pending' AND o.kind IN ('evaluation','instant','mixed') AND NOT (o.meta ? 'payReview')
      AND o.created_at < now() - ($1 || ' hours')::interval AND o.created_at > now() - interval '7 days' AND u.email NOT LIKE '%.fundedsky.test' AND COALESCE((u.settings->>'nMkt')::boolean, false)
      AND NOT EXISTS (SELECT 1 FROM orders p WHERE p.user_id=o.user_id AND p.status='paid' AND p.created_at > o.created_at)`, [String(+rec.delay || 2)]);
    for (const o of left) {
      if (rec.firstOnly && (await db.one("SELECT 1 FROM orders WHERE user_id=$1 AND status='paid'", [o.user_id]))) continue;
      const it = (o.items || [])[0] || {};
      if (await once('abandon1:' + o.user_id + ':' + (rec.oneTime ? 'x' : o.code))) {
        const code = 'BACK-' + Math.random().toString(36).slice(2, 7).toUpperCase();
        await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,expires_at) VALUES($1,$2,$3,$4,'discount', now() + ($5 || ' hours')::interval)", [code, o.user_id, +rec.pct || 10, `Checkout reminder: ${+rec.pct || 10}% off`, String(+rec.expiry || 48)]);
        // the price with the code, as checkout will charge it (core.priceCart, whole dollars); if it can't be priced, the same % off rounded down
        const items = (o.items || []).map((i) => ({ plan: i.plan, size: i.size, platform: i.platform, addons: i.addons, qty: i.qty })); let price = null;
        for (const promo of o.promo ? [o.promo, undefined] : [undefined]) { if (price != null) break; try { price = (await core.priceCart(items, { promo, coupon: code, userId: o.user_id })).total; } catch (e) { /* tried again without the order's promo, then estimated */ } }
        if (price == null) price = core.wDown(Number(o.total) * (1 - (+rec.pct || 10) / 100));
        mail.t('abandon1', o.user_id, { size: it.size ? K(it.size) : 'evaluation', plan: ((core.planDef(cat, it.plan) || {}).short) || '', platform: it.platform || '', price: cents(price), code, pct: (+rec.pct || 10) + '%', hours: String(+rec.expiry || 48), url: BASE() + '/checkout/payment?order=' + o.code + '&code=' + encodeURIComponent(code) }); hit('abandon1');
      } else {
        const c = await db.one("SELECT * FROM coupons WHERE user_id=$1 AND used=false AND label LIKE 'Checkout reminder%' AND expires_at > now() ORDER BY created_at DESC LIMIT 1", [o.user_id]);
        if (c && new Date(c.expires_at) - Date.now() < 12 * 3600e3 && await once('abandon2:' + c.code)) { mail.t('abandon2', o.user_id, { code: c.code, pct: Number(c.pct) + '%', full: cents(o.total), url: BASE() + '/checkout/payment?order=' + o.code + '&code=' + encodeURIComponent(c.code) }); hit('abandon2'); }
      }
    }
  }
  // Scheduled marketing campaigns that are due (server/campaigns.js): its own lock, so this run and the one-minute campaign tick never
  // send the same campaign at once; each address gets a campaign once
  try { const r = await require('./campaigns').runDue(); if (r.sent) out.campaignEmails = r.sent; if (r.held) out.campaignsHeld = r.held; } catch (e) { console.error('campaigns', e.message); }
  // Discord (server/discord.js): role changes from any path, the nightly role check, and any post the immediate triggers missed
  try { Object.assign(out, await require('./discord').tick()); } catch (e) { console.error('discord', e.message); }
  // Credits never expire: bought credits are stored value, and earned credits share the same balance.
  return out;
}
// Money and safety work that must not wait behind the emails below; each step is on its own so one failure does not stop the rest
async function housekeeping() {
  const out = {};
  const step = async (name, fn) => { try { const n = await fn(); if (n) out[name] = n; } catch (e) { console.error('automations ' + name, e.message); } };
  // paid orders a crash or restart left unfulfilled (server/payments.js)
  await step('ordersRecovered', () => require('./payments').sweepUnfulfilled());
  // crypto orders still pending: Confirmo is asked for the invoice, and a paid one is settled (a missed or refused webhook)
  await step('cryptoRechecked', () => require('./payments').recheckConfirmo());
  // emails Resend could not take (timeouts, 429, 5xx) are sent again with backoff (server/mail.js)
  await step('mailRetried', () => mail.retryFailed());
  // sessions and one-time links made before tokens were stored hashed, or by a server still on the old code during a deploy
  // (not in the first 2 minutes after start-up: during a deploy the old server may still look sessions up by the raw token)
  if (process.uptime() > 120) await step('tokensHashed', () => require('./auth').hashOld());
  await step('pruned', () => prune());
  // once a day: the retention periods the privacy policy promises (server/privacy.js), Discord's included, whether or not the bot is set up
  await step('retention', () => require('./privacy').daily());
  return out;
}
// Retention. Logs and sent-email rows are kept 180 days. Sessions are kept until 90 days after they expire, because the fraud
// checks read the addresses of the last 90 days of sign-ins (affiliates.js, riskscan.js). One-time links go 7 days after they
// expire. Rate counters go once their window is over. Deleted in batches so no table is locked for long.
const PRUNE = [
  ['error_log', "created_at < now() - interval '180 days'"], ['webhook_log', "created_at < now() - interval '180 days'"],
  ['outbox', "created_at < now() - interval '180 days'"], ['sessions', "expires_at < now() - interval '90 days'", 'token'],
  ['tokens', "expires_at < now() - interval '7 days'", 'token'], ['rate_counts', "until < now() - interval '1 day'", 'k'],
  ['webhook_events', "created_at < now() - interval '35 days'"]];
async function prune() {
  let n = 0;
  for (const [t, where, key = 'id'] of PRUNE) for (let i = 0; i < 20; i++) { const r = await db.q(`DELETE FROM ${t} WHERE ${key} IN (SELECT ${key} FROM ${t} WHERE ${where} LIMIT 5000)`); n += r.rowCount; if (r.rowCount < 5000) break; }
  return n;
}
// The timers and the run in progress, so a shutdown (index.js) can stop new runs and wait for the current one
let timers = []; let current = null;
function tick() { if (stopped) return; current = run().catch((e) => console.error('automations', e.message)).finally(() => { current = null; }); }
let stopped = false;
// The Discord bot's 1-minute clock (server/discord.js) starts and stops with these, and so does the Trading Engine check
// (server/pte/reconcile.js: every 5 minutes stuck rows and ingest lag, nightly report after 03:00 UTC; idle without PTE accounts)
// (server/pte/opening.js: every minute, the trader's bell when an engine account opening failed or is late, and when it opens)
function start() { timers = [setTimeout(tick, 20000), setInterval(tick, 15 * 60 * 1000)]; timers.forEach((t) => t.unref()); require('./campaigns').start(); require('./discord').startClock(); require('./pte/reconcile').start(); require('./pte/opening').start(); }
function stop() { stopped = true; timers.forEach((t) => clearTimeout(t)); timers = []; return Promise.all([current || Promise.resolve(), require('./campaigns').stop(), require('./discord').stopClock(), require('./pte/reconcile').stop(), require('./pte/opening').stop()]); }
// Reminders for a passed evaluation that is waiting on the trader. A passed account never expires; these only remind.
//  - agreement not signed: 1 day and 3 days after passing (email "agreeremind" and the bell)
//  - activation fee not paid: 1, 3 and 7 days after signing (email "actremind" and the bell); none once a payment for it has
//    arrived (paid, or held for review) or the funded account is open
// Each stage goes once (auto_sent "agreeremind:<account>:<stage>"). Only the latest stage that is due is sent, so an account found
// late (passed a week ago) gets one reminder, not three. The emails are not required ones: they follow the trader's Progress Emails
// switch (mail gate), and the bell follows In-App Notifications (core.notify). Returns the reminder key sent, or ''.
const SIGN_DAYS = [1, 3]; const PAY_DAYS = [1, 3, 7];
async function passedReminders(a, cat, now = Date.now()) {
  if (a.phase !== 'passed' || a.comp) return '';
  // Phase 1 of a two-step has no agreement or fee: its pass opens Phase 2 (core.openPhase2)
  if (core.isPhase1(cat, a)) return '';
  const st = a.steps || {}; const ago = (t) => (now - new Date(t).getTime()) / 864e5;
  const top = (days, at) => { const d = days.filter((x) => ago(at) >= x); return d.length ? d[d.length - 1] : null; };
  const go = 'account?acct=' + a.id; const url = BASE() + '/app#' + go;
  const fills = require('./fills'); const pn = ((cat.plans || []).find((p) => p.id === a.plan) || {}).name || a.plan;
  if (!st.agreement) {
    const at = a.passed_at || st.passed; if (!at) return ''; const d = top(SIGN_DAYS, at); if (d == null) return '';
    if (!(await once(`agreeremind:${a.id}:${d}d`))) return '';
    const v = fills.remindVars(cat, a, at, pn);
    mail.t('agreeremind', a.user_id, Object.assign({}, v, { url }));
    await core.notify(db, a.user_id, `Sign your funded agreement for ${a.id}`, `You passed ${v.since}. Sign the funded agreement${v.fee_then} to open your funded account.`, go);
    return 'agreeremind';
  }
  const ord = a.order_id ? await db.one('SELECT items FROM orders WHERE id=$1', [a.order_id]) : null; const fee = Number(core.feesOf(cat, a, ord).activation) || 0; if (!fee) return '';
  if (await db.one("SELECT 1 FROM orders WHERE kind='activation' AND meta->>'account'=$1 AND (status='paid' OR (status='pending' AND meta ? 'payReview')) LIMIT 1", [a.id])) return '';
  if (await db.one('SELECT 1 FROM accounts WHERE parent_id=$1', [a.id])) return '';
  const d = top(PAY_DAYS, st.agreement); if (d == null) return '';
  if (!(await once(`actremind:${a.id}:${d}d`))) return '';
  const v = fills.remindVars(cat, a, st.agreement, pn);
  mail.t('actremind', a.user_id, Object.assign({}, v, { fee: money(fee), url }));
  await core.notify(db, a.user_id, `Pay the activation fee for ${a.id}`, `Pay the ${money(fee)} activation fee to open your funded account.`, go);
  return 'actremind';
}
module.exports = { run, start, stop, prune, once, lastActive, disputePaused, passedReminders, SIGN_DAYS, PAY_DAYS };
