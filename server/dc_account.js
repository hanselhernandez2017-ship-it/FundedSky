// Discord bot plugin (dc_account): trader slash commands /account, /rules, /promo, /refer and /faq. Every answer is private
// (ephemeral) and deferred. Built in lane dc-trader; the plugin interface and the shared helpers are at the top of server/discord.js.
//
// Who is asking: the Discord user id in the signed interaction, matched to users.discord_id (ctx.trader()). Nothing here takes a
// FundedSky id from the member: an account option is looked up only among the asker's own accounts (user_id = theirs), so one
// trader can never see another's data, and an account that is not theirs reads the same as one that does not exist.
// Not linked: "Link your FundedSky account first", with a button to Settings › Profile. Banned or deleted profiles get nothing.
// Mock and test traders are not filtered: they see their own data like anyone else.
//
// The numbers are the dashboard's own (never computed again here):
// - trader.acctView builds each account exactly as the dashboard and the back office account view do.
// - Payout eligibility comes from finconn.summary (payoutState): rules.payoutQuote plus the request-time checks of
//   core.requestPayout (payouts paused, email, identity, tax form, payout method), in the same order.
// - The Rules answer is the account page's Rules tab, row for row, from the same acctView fields (its own purchase snapshot).
// Money is formatted like the dashboard (whole dollars, a true minus sign); times are Discord <t:…> stamps (each member sees their
// own time zone).
//
// /promo: the code of the newest campaign that went out with a promo (the same campaigns the Deals channel posts) while that code
// still works (campaigns.promoLive, used up counts as over). Only catalog promos tied to a campaign: never a trader's own coupon.
// /refer: an active affiliate's link (affiliates.byUser); everyone else a short line on how to apply.
// /faq: helpcenter.search (every word in the article), ranked by how many words are in the title, top 3.
const db = require('./db');
const { money, tradeDate } = require('./util');

const DC = () => require('./discord');
const OPEN = ['active', 'review', 'passed'];
const OK_STATUS = ['active', 'suspended'];
// The dashboard's signed amount: +$1,234, −$56, $0
const signed = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(Math.round(Number(v) || 0)).toLocaleString('en-US');
const ctr = (n) => n + (n === 1 ? ' contract' : ' contracts');
const cut = (s, n) => DC().cut(s, n);
const field = (name, value, inline) => ({ name: cut(name, 256), value: cut(value, 1024) || '—', inline: !!inline });

// ---------- Eastern Time moments ----------
// The moment a New York wall-clock time happens on a YYYY-MM-DD day (daylight saving handled by trying both offsets)
function etAt(day, hh, mm) {
  const [y, m, d] = String(day).split('-').map(Number); const want = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  for (const off of [4, 5]) { const t = new Date(Date.UTC(y, m - 1, d, hh + off, mm)); const p = DC().etParts(t); if (p.day === day && p.hm === want) return t; }
  return new Date(Date.UTC(y, m - 1, d, hh + 5, mm));
}
// The daily loss limit resets when the trading day ends: 00:00 UTC after the current trading date (util.tradeDate)
const resetAt = (now = new Date()) => new Date(Date.parse(tradeDate(now) + 'T00:00:00Z') + 86400000);
// A promo's last day (YYYY-MM-DD, New York) ends at midnight ET after it
const dayAfter = (day) => new Date(new Date(day + 'T12:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
const promoEnd = (ends) => (/^\d{4}-\d{2}-\d{2}$/.test(String(ends || '')) ? etAt(dayAfter(ends), 0, 0) : null);

// ---------- limits ----------
// Per Discord member, in memory: 12 commands a minute is far more than anyone types; past it the answer is immediate and costs
// nothing (no database, no follow-up call to Discord)
const LIMIT = 12; const hits = new Map();
function tooFast(uid) {
  const now = Date.now(); const h = (hits.get(uid) || []).filter((t) => now - t < 60000);
  if (h.length >= LIMIT) { hits.set(uid, h); return true; }
  h.push(now); hits.set(uid, h); if (hits.size > 20000) hits.clear(); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (!h.some((t) => now - t < 60000)) hits.delete(k); }, 300000).unref();

// ---------- who is asking ----------
const linkPrompt = () => ({ content: 'Link your FundedSky account first. In your dashboard, open Settings › Profile and click **Link Discord**.', components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Open Settings', url: DC().settingsUrl() }] }] });
const BLOCKED = 'This FundedSky account can\'t use the bot. Contact support@fundedsky.com if you think this is a mistake.';
// The asker's full users row, or an answer to send instead ({ answer })
async function asker(ctx) {
  const t = await ctx.trader(); if (!t) return { answer: linkPrompt() };
  const u = await db.one('SELECT * FROM users WHERE id=$1', [t.id]);
  if (!u || !OK_STATUS.includes(u.status || 'active')) return { answer: BLOCKED };
  return { u };
}
// A command's run: the limit, then a deferred private answer
const cmd = (what, fn) => async (ctx) => (tooFast(String(ctx.uid || '')) ? { now: ctx.reply('You\'re going a bit fast. Try again in a minute.') } : ctx.deferred(() => fn(ctx), what));

// ---------- accounts ----------
// The account option as typed or picked: FS-50K-1234 style ids only
const acctArg = (v) => { const s = String(v == null ? '' : v).trim().toUpperCase(); return /^[A-Z0-9][A-Z0-9-]{1,39}$/.test(s) ? s : ''; };
// Everything acctView needs for one trader (the same reads as the dashboard's boot and finconn.summary)
async function load(u) {
  const core = require('./core'); const cat = await core.catalog(); const uid = u.id;
  const [accts, pays, orders] = await Promise.all([
    db.all("SELECT * FROM accounts WHERE user_id=$1 ORDER BY (phase='breached'), (phase='closed'), created_at DESC", [uid]),
    db.all('SELECT * FROM payouts WHERE user_id=$1 ORDER BY requested_at DESC', [uid]),
    db.all("SELECT * FROM orders WHERE user_id=$1 AND status<>'canceled' ORDER BY created_at DESC", [uid])
  ]);
  const compsAll = ((await require('./content').all()).competitions || []); await require('./trade/bridge').preload(accts);
  return { cat, accts, pays, compsAll, ordById: Object.fromEntries(orders.map((o) => [o.id, o])), cbOrders: orders.filter((o) => o.meta && o.meta.chargeback), today: tradeDate(), open: accts.filter((a) => OPEN.includes(a.phase)) };
}
const view = (L, a, trs) => require('./trader').acctView(L.cat, a, { pays: L.pays, ordById: L.ordById, cbOrders: L.cbOrders, accts: L.accts, compsAll: L.compsAll, today: L.today, dd: [], trs: trs || [] });
// The accounts to answer about: the one asked for (only if it is the asker's own), or the newest open ones
function pick(L, arg, max) {
  if (arg) { const a = L.accts.find((x) => String(x.id).toUpperCase() === arg); if (!a) return { msg: `You have no account ${arg}. Pick one from the list as you type, or leave the option empty to see your open accounts.` }; if (!OPEN.includes(a.phase)) return { msg: `${a.id} is ${a.phase === 'breached' ? 'breached' : 'closed'}, so it has no live numbers. Your account history is in the dashboard.` }; return { list: [a] }; }
  if (!L.open.length) return { msg: 'You have no open accounts right now.' };
  return { list: L.open.slice(0, max), more: Math.max(0, L.open.length - max) };
}
const titleOf = (x, a) => `$${x.size} ${x.plan} · ${a.id}`;
const roomOf = (x) => x.bal + (x.held || 0) - x.floor;
const isFunded = (x) => x.kind === 'funded' || x.base === 'funded';
// Payout eligibility in words. pay: finconn's payoutState for this account (funded accounts only). u: the asker's users row
// (a suspended profile can't request a payout at all: the suspended guard in index.js refuses it)
function eligibility(a, x, pay, u) {
  if (a.comp) return 'Competition accounts don\'t pay out. Prizes follow the competition rules.';
  if (u && u.status === 'suspended') return 'Payout requests are blocked while your account is suspended. Contact support.';
  if (a.kind === 'evaluation') return a.phase === 'passed' ? 'Passed. Sign the funded agreement in your dashboard to open your funded account; payouts are made from it.' : 'Not yet. Payouts are made from a funded account, after you pass this evaluation.';
  if (a.phase === 'review') return 'Not now. This account is in review, and our risk team will contact you about next steps.';
  if (!pay) return 'Open Payouts in your dashboard to check.';
  if (pay.canRequestNow) return `Eligible. ${money(pay.availableNow.usd)} is ready to request at your ${x.split}% split.`;
  const rs = pay.reasons.slice(0, 3).map((r) => '• ' + String(r).replace(/\.\s*$/, ''));
  return 'Not yet:\n' + rs.join('\n') + (pay.reasons.length > 3 ? `\n• and ${pay.reasons.length - 3} more (see Payouts in your dashboard)` : '');
}
// One account's embed: the dashboard's overview numbers. cm: the competition, for a competition account; u: the asker
function accountEmbed(a, x, pay, now, cm, u) {
  const prof = x.bal - x.start; const F = []; const reset = DC().tstamp(resetAt(now), 't');
  F.push(field('Balance', `${money(x.bal)} (${signed(prof)} since start)`, true));
  F.push(field('Drawdown Left', `${money(Math.max(0, roomOf(x)))} of ${money(x.ddAmt)}\nFloor ${money(x.floor)}`, true));
  if (x.dllOff) F.push(field('Daily Loss Left', 'No daily loss limit', true));
  else F.push(field('Daily Loss Left', x.dllUsed >= x.dll ? `None. Limit of ${money(x.dll)} reached; trading is paused until ${reset}` : `${money(x.dll - x.dllUsed)} of ${money(x.dll)}\nResets ${reset}`, true));
  if (a.comp) F.push(field('Days Traded', `${x.days}`, true));
  else if (isFunded(x)) F.push(field('Days Traded', `${x.days} in all\nWinning days this cycle: ${Math.min(x.winDays, x.needWin)} of ${x.needWin}`, true));
  else F.push(field('Days Traded', x.minDays > 0 ? (x.days >= x.minDays ? `${x.days} (minimum of ${x.minDays} met)` : `${x.days} of ${x.minDays} minimum`) : `${x.days} (no minimum)`, true));
  if (a.comp) F.push(field('Profit Target', 'None. Ranked on ' + String((cm && cm.rule) || 'best return').toLowerCase(), true));
  else if (!isFunded(x)) { const tgt = x.target - x.start; F.push(field('Profit Target', `${signed(prof)} of ${money(tgt)}\n${prof >= tgt ? 'Reached' : money(tgt - prof) + ' to go'}`, true)); }
  else if (x.instant && !x.payouts && x.goal) { const gp = prof + (x.held || 0); const met = gp >= x.goal || x.held > 0; F.push(field('Profit Goal Before First Payout', `${signed(gp)} of ${money(x.goal)}\n${met ? 'Reached' : money(x.goal - Math.max(0, gp)) + ' to go'}`, true)); }
  else F.push(field('Withdrawable Now', `${money(x.avail)} at your ${x.split}% split\nMinimum ${money(x.payoutMin)}`, true));
  if (x.keep && isFunded(x)) F.push(field('Keep 100%', x.keep.left > 0 ? `${x.keep.left} of ${x.keep.of} payouts left at 100%` : `All ${x.keep.of} used, ${x.keep.then}% from now on`, true));
  F.push(field('Payout Eligibility', eligibility(a, x, pay, u), false));
  return DC().embed({ title: titleOf(x, a), description: `**${x.status}**`, url: DC().appUrl('/account?acct=' + encodeURIComponent(a.id)), fields: F });
}
async function accountRun(ctx) {
  const who = await asker(ctx); if (who.answer) return who.answer; const u = who.u;
  const arg = acctArg(ctx.opts.account); if (ctx.opts.account != null && String(ctx.opts.account).trim() && !arg) return 'That is not an account number. Pick one from the list as you type.';
  const L = await load(u); const p = pick(L, arg, 5); if (p.msg) return p.msg;
  const fin = p.list.some((a) => a.kind === 'funded' && !a.comp) ? await require('./finconn').summary(u) : null;
  const payOf = (id) => (fin ? fin.payouts.byFundedAccount.find((y) => y.account === id) || null : null);
  const now = new Date();
  const embeds = p.list.map((a) => accountEmbed(a, view(L, a), payOf(a.id), now, a.comp ? L.compsAll.find((c) => c.id === a.comp) : null, u));
  const head = arg ? '' : p.list.length === 1 ? 'Your open account:' : `Your ${p.list.length} newest open accounts${p.more ? ` (${p.more} more not shown; pick one with the account option)` : ''}:`;
  return { content: head, embeds };
}

// ---------- /rules: the account page's Rules tab ----------
// rows: [rule, limit, where you are, status]. The same rows and status words as tr_pages1.js (pAccount, ruleRows).
function ruleRows(a, x, cm) {
  const wdMn = x.payoutMin; const wdMx = Math.max(x.avail || 0, x.maxAvail || 0); const room = roomOf(x); const prof = x.bal - x.start;
  const pendL = x.pendAll || (x.pending ? [x.pending] : []);
  const rows = a.comp ? [['Ranking', (cm && cm.rule) || 'Best return', '—', 'OK'], ['Competition Ends', cm && cm.endAt ? DC().tstamp(etAt(dayAfter(cm.endAt), 0, 0), 'f') : (cm && cm.end) || '—', '—', 'OK']]
    : x.kind === 'funded' || x.quote ? [
      ...(pendL.length && x.kind === 'funded' ? [['Payout in Review', pendL.map((y) => y.code).join(', '), `${money(x.held || 0)} on hold until ${pendL.length > 1 ? 'these are' : 'it is'} paid or returned`, pendL.some((y) => y.st === 'failed') ? 'Not Sent' : 'In Review']] : []),
      ['Minimum Payout', money(wdMn), x.pending ? `${money(x.avail || 0)} available now` : money(wdMx) + ' available', (x.pending ? (x.avail || 0) >= wdMn : wdMx >= wdMn) ? 'OK' : 'In Progress'],
      ['Winning Days per Cycle', `${x.needWin} of ${money(x.winDayMin)}+`, `${Math.min(x.winDays, x.needWin)} so far`, x.winDays >= x.needWin ? 'OK' : 'In Progress'],
      ['Consistency (Payouts)', x.consOff ? 'None' : x.cons + '% of cycle profit', x.consOff ? '—' : x.consNow + '%', x.consOff || x.consNow <= x.cons ? 'OK' : 'Over'],
      ...(x.instant && !x.payouts && x.goal ? [((gp, met) => ['Profit Goal Before First Payout', money(x.goal), met ? 'Reached' : signed(gp) + ' so far, ' + money(x.goal - gp) + ' to go', met ? 'OK' : 'In Progress'])(prof + (x.held || 0), prof + (x.held || 0) >= x.goal || x.held > 0)] : []),
      ...(x.buffer ? [['Buffer', money(x.buffer) + ' stays in the account', prof > x.buffer ? money(prof - x.buffer) + ' above the buffer' : money(x.buffer - prof) + ' to reach the buffer', prof > x.buffer ? 'OK' : 'In Progress']] : []),
      ['Profit Split', x.split + '% to you', x.keep ? x.keep.txt : 'Applies to each payout', 'OK'],
      ['Payout Cap', money(x.cap) + ' this payout' + (x.capFirst && x.capLater && x.capFirst !== x.capLater ? ` (${money(x.capFirst)} on payouts 1 to 3, then ${money(x.capLater)})` : ''), money(x.paid) + ' paid of ' + (isFinite(x.lifetime) && x.lifetime != null ? money(x.lifetime) + ' lifetime' : 'no lifetime limit'), 'OK'],
      ...(x.profitPct && x.quote ? [['Most per Payout', x.profitPct + '% of your profit', money(x.quote.profitMax || 0) + ' allowed now', 'OK']] : [])]
      : [['Profit Target', money(x.target - x.start), signed(prof), x.bal >= x.target ? 'OK' : 'In Progress'],
        ['Minimum Trading Days', x.minDays > 0 ? String(x.minDays) : 'No Minimum', x.days + ' traded', x.days >= x.minDays ? 'OK' : 'In Progress'],
        ['Consistency (to Pass)', x.consOff ? 'None' : x.cons + '% of profit', x.consOff ? '—' : x.consNow + '%', x.consOff || x.consNow <= x.cons ? 'OK' : 'Over'],
        // the same after-passing rows as the dashboard's Rules tab: the activation fee and the funded payout limits
        ['Activation Fee', x.activation ? money(x.activation) + ' when you pass' : 'None', x.activation ? 'Paid once, before the funded account opens' : '—', 'OK'],
        ...(x.fCaps && x.fCaps.first ? [['Funded Payout Caps', x.fCaps.later && x.fCaps.later !== x.fCaps.first ? `${money(x.fCaps.first)} on payouts 1 to 3, then ${money(x.fCaps.later)}` : money(x.fCaps.first), x.fCaps.profitPct ? `Up to ${x.fCaps.profitPct}% of your profit per payout` : '—', 'OK']] : []),
        ...(x.keepEval ? [['Keep 100%', `100% on your first ${x.keepEval.of} payouts`, `Then ${x.keepEval.then}%, once funded`, 'OK']] : [])];
  rows.push(['Daily Loss Limit', x.dllOff ? 'No Limit' : money(x.dll) + (x.dllMode === 'breach' ? ' (fails the account)' : ''), money(x.dllUsed) + ' used today', x.dllOff || x.dllUsed < x.dll ? 'OK' : 'Reached']);
  rows.push([x.ddLabel || 'Max Loss (Trailing, End of Day)', money(x.ddAmt), money(Math.max(0, room)) + ' room left', room > 0 ? 'OK' : 'In Progress']);
  rows.push(['News Rule', x.newsTxt || 'See Resources', x.newsTxt === 'Allowed' ? 'You may trade news' : 'High-impact events only', 'OK']);
  rows.push(['Max Position Size', ctr(x.ct) + (x.scaling && x.ctMax > x.ct ? ` (scales to ${x.ctMax})` : ''), 'Peak ' + (x.maxQty || 0) + (x.posViol ? ` · ${x.posViol} ${x.posViol === 1 ? 'trade' : 'trades'} above the limit` : ''), x.posViol ? 'Violation' : (x.maxQty || 0) <= x.ct ? 'OK' : 'Over']);
  if (x.holdTxt && x.holdTxt !== 'Allowed') rows.push(['Holding Positions', x.holdTxt, '—', 'OK']);
  if (x.scalpTxt && x.scalpTxt !== 'Allowed') rows.push(['Scalping', x.scalpTxt, '—', 'OK']);
  if (x.idleDays) rows.push(['Inactivity', `Trade at least every ${x.idleDays} days`, '—', 'OK']);
  return rows;
}
async function rulesRun(ctx) {
  const who = await asker(ctx); if (who.answer) return who.answer; const u = who.u;
  const arg = acctArg(ctx.opts.account); if (ctx.opts.account != null && String(ctx.opts.account).trim() && !arg) return 'That is not an account number. Pick one from the list as you type.';
  const L = await load(u); const p = pick(L, arg, 1); if (p.msg) return p.msg; const a = p.list[0];
  // the trades only feed the position-size row (the peak size and any trade above the limit), as on the dashboard
  const trs = await db.all("SELECT qty, over_limit FROM trades WHERE account_id=$1 AND day > (now() - interval '730 days')::date", [a.id]);
  const x = view(L, a, trs); const cm = a.comp ? L.compsAll.find((c) => c.id === a.comp) : null;
  const F = ruleRows(a, x, cm).slice(0, 24).map(([n, l, w, st]) => field(n, `${l}\n${w === '—' ? '' : w + ' · '}**${st}**`, true));
  const e = DC().embed({ title: 'Rules for This Account', description: `${titleOf(x, a)}\nRules only change for new accounts. Every plan and size: Resources in your dashboard.`, url: DC().appUrl('/account?acct=' + encodeURIComponent(a.id) + '&tab=rules'), fields: F });
  return { content: !arg && L.open.length > 1 ? `Your newest open account. You have ${L.open.length}; pick another with the account option.` : '', embeds: [e] };
}

// ---------- account autocomplete (/account and /rules) ----------
async function accountChoices(ctx) {
  const t = await ctx.trader(); if (!t || !OK_STATUS.includes(t.status || 'active')) return [];
  const q = String((ctx.focused && ctx.focused.value) || '').trim().toLowerCase();
  const cat = await require('./core').catalog();
  const rows = await db.all("SELECT id, kind, plan, size, phase, comp FROM accounts WHERE user_id=$1 AND phase IN ('active','review','passed') ORDER BY created_at DESC LIMIT 200", [t.id]);
  const plan = (id) => ((cat.plans || []).find((p) => p.id === id) || {}).name || id;
  return rows.map((a) => ({ name: cut(`${a.id} · $${Number(a.size) / 1000}K ${a.comp ? 'Competition' : plan(a.plan)}${a.kind === 'funded' ? ' · Funded' : a.phase === 'passed' ? ' · Passed' : ''}`, 100), value: a.id }))
    .filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 25);
}

// ---------- /promo ----------
// The newest campaign that went out with a promo whose code still works, as the Deals channel shows it. The catalog is read fresh
// once per call (cat); campaigns.promoLive then finds it in core's cache, so the loop never reads it again. A fully used code
// counts as over (the same count promoLive makes with { used: true }).
async function currentPromo(now = new Date()) {
  const CA = require('./campaigns'); const cat = await require('./core').catalog(true);
  for (const cp of await db.all("SELECT id, name, subject, body, promo, send_at FROM campaigns WHERE promo IS NOT NULL AND status IN ('sending','sent') AND send_at <= $1 ORDER BY send_at DESC, id DESC LIMIT 20", [now])) {
    const live = await CA.promoLive(cp.promo, now).catch(() => ({ ok: false })); if (!live.ok) continue;
    if (Number(live.p.total) > 0 && (await db.one("SELECT count(*)::int n FROM orders WHERE upper(promo)=$1 AND status='paid'", [String(live.p.code).toUpperCase()])).n >= Number(live.p.total)) continue;
    return { cp, p: live.p, cat };
  }
  return null;
}
function discountOf(p, cat) {
  const v = p.value != null ? Number(p.value) : Number(p.pct || 0); const t = p.vtype || 'percent';
  if (t === 'percent' && v > 0) return Math.min(v, (cat && cat.maxPromoPct) || 100) + '% Off';
  if (t === 'fixed' && v > 0) return money(v) + ' Off';
  return '';
}
// The campaign's own placeholders, filled the way discord.campaignMessage fills them for the Deals post
function fillOf(code, p) {
  const pctN = (p.vtype || 'percent') === 'percent' && (p.value != null || p.pct != null) ? String(p.value != null ? p.value : p.pct) + '%' : '';
  return (t) => String(t || '').replace(/\{code\}/g, code).replace(/\{pct\}/g, pctN).replace(/\{first_name\}/g, 'there').replace(/\{\w+\}/g, '').replace(/\s{2,}/g, ' ').trim();
}
// Who the code is for, when the promo limits it (the checks core.priceCart makes)
function limitsOf(p, cat) {
  const out = []; const plan = (id) => ((cat.plans || []).find((x) => x.id === id) || {}).name || id;
  if (p.first) out.push('First purchase only');
  if (Array.isArray(p.plans) && p.plans.length) out.push('Plans: ' + p.plans.map(plan).join(', '));
  if (Array.isArray(p.sizes) && p.sizes.length) out.push('Sizes: ' + p.sizes.map((z) => '$' + Number(z) / 1000 + 'K').join(', '));
  const cs = String(p.countries || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean); if (cs.length) out.push('Countries: ' + cs.join(', '));
  if (Number(p.minCart) > 0) out.push('Minimum cart: ' + money(p.minCart));
  if (Number(p.perTrader) === 1 || (p.perTrader == null && p.once)) out.push('One use per trader');
  return out;
}
async function promoRun() {
  const x = await currentPromo(); if (!x) return 'No promo right now.';
  const { cp, p, cat } = x; const b = cp.body || {};
  const code = String(cp.promo).toUpperCase(); const fill = fillOf(code, p); const end = promoEnd(p.ends || p.end); const off = discountOf(p, cat); const lim = limitsOf(p, cat);
  const H = require('./hosts'); const url = H.BASE() ? H.urlFor('checkout', '/?code=' + encodeURIComponent(code)) : DC().siteUrl('/checkout?code=' + encodeURIComponent(code));
  const fields = [field('Code', '`' + code + '`', true)].concat(off ? [field('Discount', off, true)] : [], [field('Ends', end ? `${DC().tstamp(end, 'f')} (${DC().tstamp(end, 'R')})` : 'No end date set', true)], lim.length ? [field('Limits', lim.map((l) => '• ' + l).join('\n'), false)] : []);
  return { embeds: [DC().embed({ title: cut(fill(b.headline || cp.subject || p.name) || 'Current Promo', 256), description: cut(fill(p.desc || ''), 400) || undefined, url, fields })] };
}

// ---------- /refer ----------
const applyLine = (flags) => (flags.affiliates === false ? { content: 'The affiliate program isn\'t taking applications right now.' }
  : { content: 'You\'re not a FundedSky affiliate yet. Apply in your dashboard under **Affiliates**; once you\'re approved, `/refer` gives you your link.', components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Apply Now', url: DC().appUrl('/affiliates') }, { type: 2, style: 5, label: 'About the Program', url: DC().siteUrl('/affiliates') }] }] });
async function referRun(ctx) {
  const flags = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {};
  const who = await asker(ctx);
  if (who.answer) { if (typeof who.answer === 'string') return who.answer; return Object.assign({}, who.answer, { content: who.answer.content + (flags.affiliates === false ? '' : ` Not an affiliate yet? Read about the program: ${DC().siteUrl('/affiliates')}`) }); }
  const u = who.u; const AFF = require('./affiliates'); const me = await AFF.any(u.id);
  // the tier earned from the last 90 days of sales, as the dashboard shows it (affiliates.summary)
  if (me && me.status === 'active') { const code = AFF.up(me.code); const link = DC().siteUrl('/?ref=' + encodeURIComponent(code)); const t = await AFF.tierOf(me);
    return { embeds: [DC().embed({ title: 'Your Affiliate Link', description: `${link}\n\nShare it anywhere. Clicks and sales show in your dashboard under Affiliates.`, url: DC().appUrl('/affiliates'), fields: [field('Code', '`' + code + '`', true)].concat(t && t.name ? [field('Tier', `${t.name} · ${t.rate}% commission`, true)] : []) })] }; }
  if (me && me.status === 'paused') return 'Your affiliate account is paused, so your link isn\'t earning commission right now. Contact support@fundedsky.com if you have questions.';
  // the same order and wait as affiliates.apply: an application in review first, then 30 days after a decline (the declined
  // entry's own date, kept in the full list, or the date on the profile)
  const s = u.settings || {}; if (s.affApplied) return 'Your application is in review. Our partner team replies within 3 business days.';
  const raw = ((await db.one("SELECT v FROM kv WHERE k='list.affiliates'")) || {}).v; const mine = (Array.isArray(raw) ? raw : []).find((y) => y && y.user === u.id);
  const decl = (mine && mine.at) || s.affDeclined; const again = decl ? new Date(new Date(decl).getTime() + AFF.REAPPLY_DAYS * 86400000) : null;
  if (again && again > new Date()) return `Your last application wasn't approved. You can apply again from ${DC().tstamp(again, 'D')}.`;
  return applyLine(flags);
}

// ---------- /faq ----------
// Words that say nothing about the topic: left out of the search (every word must be in the article)
const STOP = new Set('a an and are as at be can do does for from get how i if in is it me my of on or the to what when where which who why will with you your'.split(' '));
const words = (q) => String(q || '').toLowerCase().replace(/[^\p{L}\p{N}$%\s-]/gu, ' ').split(/\s+/).filter(Boolean);
async function faqMatches(q) {
  const HC = require('./helpcenter'); const all = words(q); const key = all.filter((w) => !STOP.has(w)); const use = (key.length ? key : all).slice(0, 8).join(' ');
  if (!use) return [];
  const ids = await HC.search(use); if (!ids.length) return [];
  const d = await HC.load(); const by = new Map(((d && d.articles) || []).map((a) => [a.id, a])); const qq = String(q || '').trim().toLowerCase();
  const score = (a) => (a.title.toLowerCase() === qq ? 100 : 0) + key.filter((w) => a.title.toLowerCase().includes(w)).length * 2 + key.filter((w) => String(a.description || '').toLowerCase().includes(w)).length;
  return ids.map((id, i) => ({ a: by.get(id), i })).filter((x) => x.a).sort((x, y) => score(y.a) - score(x.a) || x.i - y.i).slice(0, 3).map((x) => x.a);
}
async function faqRun(ctx) {
  const q = String(ctx.opts.question || '').trim().slice(0, 200); const HC = require('./helpcenter');
  if (!q) return `Ask a question, for example \`/faq question: payout rules\`. Every article: ${HC.HOME}`;
  const list = await faqMatches(q);
  if (!list.length) return `No Help Center articles match that. Try fewer or different words, or browse every article: ${HC.HOME}`;
  const link = (a) => (/^https:\/\//.test(String(a.url || '')) ? a.url : HC.HOME);
  const fields = list.map((a) => field(a.title, `${cut(a.description || a.text || '', 180)}\n[Read the Article](${link(a)})`, false));
  return { embeds: [DC().embed({ title: 'Help Center', description: `Top ${list.length === 1 ? 'match' : list.length + ' matches'} for “${cut(q, 100)}”`, url: HC.HOME, fields })] };
}
async function faqChoices(ctx) {
  const d = await require('./helpcenter').load(); if (!d) return [];
  const q = words((ctx.focused && ctx.focused.value) || '').filter((w) => !STOP.has(w));
  return d.articles.filter((a) => q.every((w) => a.title.toLowerCase().includes(w))).slice(0, 25).map((a) => ({ name: cut(a.title, 100), value: cut(a.title, 100) }));
}

const ACCT_OPT = { type: 3, name: 'account', description: 'One of your open accounts (leave empty for all)', required: false, autocomplete: true, max_length: 40 };
module.exports = {
  commands: {
    account: { def: { description: 'Your account numbers: balance, drawdown, daily loss, days and payout eligibility', options: [ACCT_OPT] }, run: cmd('/account', accountRun) },
    rules: { def: { description: 'The trading rules of one of your accounts', options: [Object.assign({}, ACCT_OPT, { description: 'One of your open accounts (leave empty for the newest)' })] }, run: cmd('/rules', rulesRun) },
    promo: { def: { description: 'The current FundedSky promo code' }, run: cmd('/promo', promoRun) },
    refer: { def: { description: 'Your affiliate link, or how to become an affiliate' }, run: cmd('/refer', referRun) },
    faq: { def: { description: 'Search the Help Center', options: [{ type: 3, name: 'question', description: 'What do you want to know?', required: true, autocomplete: true, max_length: 200 }] }, run: cmd('/faq', faqRun) }
  },
  autocomplete: { account: accountChoices, rules: accountChoices, faq: faqChoices },
  // tests only
  _t: { etAt, resetAt, promoEnd, acctArg, signed, currentPromo, faqMatches, ruleRows, fillOf, limitsOf, eligibility, hits }
};
