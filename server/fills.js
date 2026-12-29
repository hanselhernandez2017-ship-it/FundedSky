// Live values filled into emails and notifications, so copy follows the settings instead of hard-coded numbers:
// whether a platform connection is live, the news window, the inactivity limit and the running sale.
const db = require('./db');
const kv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k]).catch(() => null)) || {}).v;
// Trading Platforms > Settings: one "Connection Is Live" switch per platform (store.platforms.settings, key live<Platform>)
async function platLive(platform) { const s = (await kv('store.platforms.settings')) || {}; return !!s['live' + String(platform || '').replace(/\W/g, '')]; }
// The login sentence in the "ready" and "funded" emails and notifications.
// SkyX (perps): no login to send; trade_url (trade.<base>, https://trade.fundedsky.com in production), trade_cta and
// trade_acct (the FundedSky account id the trader sees, like FS-10K-6025; set only when its trade account exists, read with c
// inside the purchase's own transaction). The link keeps the trade account id (?acct=T<id>).
async function loginVars(platform, fsId, c) {
  const B = require('./trade/bridge');
  const ta = fsId ? await (c || db).one('SELECT id FROM trade_accounts WHERE fs_account=$1', [String(fsId)]).catch(() => null) : null;
  if (ta || platform === B.PLATFORM) {
    const acct = ta ? String(fsId) : ''; const pick = acct ? ` and pick account ${acct}` : '';
    return { trade_url: ta ? B.tradeUrl().replace(/\/$/, '') + '/?acct=T' + ta.id : B.tradeUrl(), trade_cta: B.TRADE_CTA, trade_acct: acct, login_how: `Open SkyX${pick}. You are already signed in with your FundedSky account.`, login_pre: 'Trade it on SkyX with your FundedSky sign-in.',
      login: '', pw: '', server: '', login_note: `Open SkyX${pick} to place your first trade.`, platform_live: true };
  }
  const live = await platLive(platform);
  return live ? { login_how: `Log in to ${platform} with the details below.`, login_pre: `Your ${platform} login is inside.`, pw: 'Set on first login', login_note: `Log in to ${platform} and place your first trade.`, platform_live: true }
    : { login_how: 'Your platform login arrives by email once your platform connection is set up.', login_pre: 'Your platform login arrives by email once your platform connection is set up.', login: '', pw: '', server: '', login_note: 'Your platform login arrives by email once your platform connection is set up.', platform_live: false };
}
const dayWord = (n) => `${n} day${n === 1 ? '' : 's'}`;
const fmtDay = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
// News window on the funded account for this plan and size (the rule only applies once funded)
function newsVars(cat, plan, size, rs) {
  const R = require('./rules'); const r = R.rulesFor(cat, { plan, size, kind: 'funded', payout_count: 0, rs: rs || null }); const w = r.news && r.news.win;
  return w ? { news_t: 'News is restricted once you are funded', news_d: `No new orders ${w} minute${w === 1 ? '' : 's'} before or after high-impact releases.` }
    : { news_t: 'News trading is allowed', news_d: 'Your plan has no news restriction on the funded account.' };
}
// Inactivity emails: the limit from the account's rules, days without a trade so far, days left and the closing date
function idleVars(limit, idle, now = new Date()) {
  const left = Math.max(1, Math.ceil(limit - idle)); const at = new Date(now.getTime() + left * 864e5);
  return { idle_limit: dayWord(limit), idle_for: dayWord(Math.floor(idle)), idle_in: dayWord(left), close_date: fmtDay(at) };
}
// The sale running now (or the next one), for the sale email: name, percent, code, end date and which plans
function salePromo(cat, now = new Date()) {
  const day = require('./util').bizDate(now);
  const L = (cat.promos || []).filter((p) => p && p.code && p.active !== false && Number(p.pct) > 0 && !(Number(p.total) === 1) && (!p.ends || p.ends >= day));
  return L.find((p) => !p.starts || p.starts <= day) || L.sort((a, b) => String(a.starts).localeCompare(String(b.starts)))[0] || null;
}
// A promo's first and last day as "Dec 18" (New York), for the sale's dates in emails; '' when the promo has no such day
const promoDay = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? fmtDay(new Date(d + 'T17:00:00Z')) : '');
const saleDates = (p) => ({ sale_from: promoDay(p && (p.starts || p.start)), sale_to: promoDay(p && (p.ends || p.end)) });
function saleVars(cat, p) {
  if (!p) return null;
  // the plans and noun follow the shared rule (web/runtime/plantext.js): "Essential and Prime evaluations"; an empty list is every plan on sale
  const PT = require('../web/runtime/plantext.js'); const what = `${PT.text(cat.plans, p.plans)} ${PT.noun(cat.plans, p.plans).toLowerCase()}`;
  const ends = p.ends ? fmtDay(new Date(p.ends + 'T17:00:00Z')) : '';
  return { sale_name: p.name || p.code, pct: Number(p.pct) + '%', code: String(p.code).toUpperCase(), sale_what: what, sale_on: `${what}, every size`, sale_until: ends ? `, through ${ends}` : '', ...saleDates(p) };
}
// The "agreement" email quotes the funded account the evaluation opens (core.agreementReady): the preview uses the same live rules
function agreementVars(cat, a) {
  const R = require('./rules'); const r = R.fundedOf(cat, a); const wd = r.daily ? 1 : (r.winDays || 5);
  // the funded account's own limits and the fee this evaluation was sold with (its snapshot and fees, never today's catalog)
  const usd = (v) => '$' + Number(v).toLocaleString('en-US'); const fee = Number(require('./core').feesOf(cat, a).activation) || 0;
  const caps = r.capFirst ? (r.capLater && r.capLater !== r.capFirst ? `${usd(r.capFirst)} on payouts 1 to 3, then ${usd(r.capLater)}` : usd(r.capFirst)) : '';
  const rule = r.mode === 'perps'
    // SkyX accounts: the first payout and later ones differ (trade/payquote.js)
    ? `First payout: ${r.winDays} profitable days of ${usd(r.winDayMin)}+. Later payouts: ${r.newDay ? '1 new profitable day' : 'no new days needed'}.${r.consOff ? '' : ` No day above ${r.consistency}% of profit.`} All positions closed.`
    : `${wd} winning ${wd === 1 ? 'day' : 'days'} of $${r.winDayMin || 100}+ for each payout`;
  return { split: R.splitText(r), payout_rule: rule, caps, per_payout: r.profitPct ? `${r.profitPct}% of your profit` : '',
    fee_due: fee ? `${usd(fee)}, paid once after you sign` : '', fee: fee ? usd(fee) : '' };
}
// The optional activation-fee step in the "You Passed" email (left out when the plan has no fee)
const passVars = (fee) => ({ fee_step: fee ? 'Pay the activation fee' : '', fee_line: fee ? `A one-time fee of $${Number(fee).toLocaleString('en-US')}, set when you bought this account. Pay it from your dashboard with Pay Activation Fee, and your funded account opens.` : '' });
// The welcome email goes to a trader who has not bought yet, so it names the best ongoing profit split any live plan offers ("up to 90%"),
// not one plan's split. The ongoing split is used (rules asked for a late payout, so a higher first-payout split is never quoted). No split in the catalog: the
// sentence is left out ({welcome_pitch} is the whole closing sentence).
function welcomeVars(cat) {
  const R = require('./rules'); let best = 0;
  for (const p of (cat && cat.plans) || []) { if (!p || p.active === false) continue; for (const z of (p.sizes || [])) { if (z.active === false) continue;
    try { const r = R.rulesFor(cat, { plan: p.id, size: z.size, kind: 'funded', payout_count: 1e6 }); const s = Number(r.split); if (s > best) best = s; } catch (e) { /* a plan without funded rules adds nothing */ } } }
  const pct = best > 0 && best <= 100 ? Math.round(best * 100) / 100 : 0;
  return { welcome_pitch: pct ? `Pass the evaluation, trade a funded account, and keep up to ${pct}% of the profit.` : 'Pass the evaluation and trade a funded account.' };
}
// Sends the welcome email with the live split filled in (sign-up confirmation and Google sign-up)
async function sendWelcome(userId) {
  let v = welcomeVars(null); try { v = welcomeVars(await require('./core').catalog()); } catch (e) { console.error('welcomeVars', e.message); }
  require('./mail').t('welcome', userId, Object.assign({ url: require('./auth').BASE() + '/checkout' }, v));
}
// The passed-account reminders (automations.js): "agreeremind" while the agreement is unsigned, "actremind" while the activation fee
// is unpaid. since: when it passed or was signed, in words ("yesterday", "3 days ago"); the terms come from agreementVars.
function remindVars(cat, a, at, planName) {
  const d = Math.max(1, Math.floor((Date.now() - new Date(at).getTime()) / 864e5)); const v = agreementVars(cat, a);
  return Object.assign({}, v, { account: a.id, size: '$' + Number(a.size) / 1000 + 'K', plan: planName || a.plan, since: d === 1 ? 'yesterday' : `${d} days ago`,
    fee_then: v.fee ? ` and pay the one-time ${v.fee} activation fee` : '' });
}
// Sample values for previews and test sends on the Emails board, from the live settings
async function samples() {
  const core = require('./core'); const R = require('./rules'); const cat = await core.catalog();
  const p0 = (cat.plans || []).find((p) => p.active !== false && p.kind === 'evaluation' && p.id !== 'instant'); if (!p0) return {};
  const z = ((p0.sizes || []).find((x) => x.size === 50000 && x.active !== false) || (p0.sizes || [])[0] || {}).size || 50000;
  const lim = R.rulesFor(cat, { plan: p0.id, size: z, kind: 'evaluation' }).inactivity || 30; const lv = await loginVars(require('./trade/bridge').PLATFORM);
  return { welcome: welcomeVars(cat), ready: lv, funded: lv, passed: passVars(core.feesOf(cat, { plan: p0.id, size: z }).activation), firstday: newsVars(cat, p0.id, z), inactive1: idleVars(lim, lim - 7), inactive2: Object.assign({ account: 'FS-50K-10432' }, idleVars(lim, lim - 3)), sale: saleVars(cat, salePromo(cat)) || {}, agreement: Object.assign({ account: 'FS-' + Math.round(z / 1000) + 'K-10432' }, agreementVars(cat, { plan: p0.id, size: z, addons: [] })),
    agreeremind: remindVars(cat, { id: 'FS-' + Math.round(z / 1000) + 'K-10432', plan: p0.id, size: z, addons: [] }, new Date(Date.now() - 864e5), p0.name),
    actremind: remindVars(cat, { id: 'FS-' + Math.round(z / 1000) + 'K-10432', plan: p0.id, size: z, addons: [] }, new Date(Date.now() - 3 * 864e5), p0.name) };
}
module.exports = { welcomeVars, sendWelcome, passVars, agreementVars, remindVars, samples, platLive, loginVars, newsVars, idleVars, salePromo, saleVars, saleDates, dayWord };
