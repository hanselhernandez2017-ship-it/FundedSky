// Outgoing email. Every message is stored in the outbox (back office Emails board).
// Sent through Resend when it is connected in Settings > Integrations (or RESEND_API_KEY).
// Templated emails (t / send with a template key) use the designs from the Emails board, with any edits saved there.
const db = require('./db');
const I = require('./integrations');
const DEFS = require('./emaildefs.json');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const kv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k]).catch(() => null)) || {}).v;
const BRAND0 = { address: '', support: 'support@fundedsky.com', legal: 'All FundedSky accounts trade in a simulated environment. Nothing in this email is investment advice.' };
const RULES0 = { quiet: true, qFrom: '21:00', qTo: '08:00', capDay: '1', capWeek: '3', pauseMk: false, noMkAfterBreach: true, test: false, testTo: '', failover: true };

async function cfg() {
  const [tpl, state, rules, brand, supp] = await Promise.all(['tpl', 'state', 'rules', 'brand', 'supp'].map((k) => kv('store.emails.' + k)));
  const co = await company();
  // Company Details fill the footer; a value typed in the Emails board's Brand and Footer wins when it differs from the default
  const b1 = Object.assign({}, brand || {}); ['address', 'support', 'legal'].forEach((k) => { if (!b1[k] || !String(b1[k]).trim() || b1[k] === BRAND0[k]) delete b1[k]; });
  return { tpl: tpl || {}, state: state || {}, rules: Object.assign({}, RULES0, rules || {}), brand: Object.assign({}, BRAND0, { name: co.legal || co.brand, address: co.address, support: co.support }, b1), supp: supp || [] };
}
// Settings > Company Details (older saves used supportEmail / legalName)
async function company() {
  const co = (await kv('settings.company')) || {}; const t = (x) => String(x || '').trim();
  return { legal: t(co.legal || co.legalName), brand: t(co.brand) || 'FundedSky', address: t(co.address), taxId: t(co.taxId), support: t(co.support || co.supportEmail) || BRAND0.support };
}
function tplOf(C, key) {
  const st = C.state || {}; const base = DEFS.E[key] || (st.custom || {})[key]; if (!base) return null;
  const e = Object.assign({ id: key }, base, C.tpl[key] || {});
  const flow = DEFS.FLOWS.find((f) => f.lanes.some((l) => l.includes('E:' + key))) || (st.customFlow || {})[key] && { id: st.customFlow[key] } || {};
  e.flow = flow.id; e.on = e.req || ((st.on || {})[key] !== false && !(st.paused || {})[flow.id]);
  return e;
}
// ---------- email design: "C · Mood" ----------
// Every email belongs to a family, and the family picks the surface, so the kind of email is clear at a glance in the inbox:
//   Paper  (receipts, account updates, security): a light card that follows the reader's light or dark mode.
//   Signal (alerts): a light card whose top is a status panel in the level's tint (sky heads-up, amber warning, red decision),
//          with a limit meter where the send passes the numbers (dailywarn, ddwarn, consistency). No numbers, no meter.
//   Night  (milestones, offers and news, competitions, the sale and scheduled campaigns): always dark, the night sky hero.
// Built as inline-styled tables, 600px wide. Outlook (Word) gets a fixed 600px ghost table and flat colours: the Night hero is
// flat #0A1426 where gradients are ignored. Staff-written messages (plainHtml) and custom templates are Account Updates (Offers when
// marked marketing).
const FAMILIES = {
  receipts: ['order', 'refund', 'resetdone', 'actfee', 'renewsoon', 'renewok', 'subcancel', 'cardexp', 'cardfail', 'renewfail1', 'renewfail2', 'renewpause', 'payreq', 'payok', 'payretry', 'payfail', 'risesetup', 'taxform', 'commission', 'affstatement', 'affpaid'],
  updates: ['welcome', 'ready', 'firstday', 'halfway', 'target', 'inactive1', 'agreement', 'kyc', 'kycmore', 'kycok', 'holiday', 'platswitch', 'maint', 'ticket', 'reply', 'closed', 'notice', 'appeal', 'appealdec', 'affapplied', 'unlocked', 'reinstated'],
  milestones: ['passed', 'funded', 'certificate', 'eligible', 'paysent', 'paycert', 'affok'],
  alerts: ['dailywarn', 'ddwarn', 'consistency', 'inactive2', 'news', 'outage', 'review', 'strategy', 'payhold', 'paydeny', 'kycno', 'breach', 'fbreach', 'acctclosed', 'suspended', 'banned'],
  security: ['confirm', 'pwreset', 'pwchanged', 'newlogin', 'twofa', 'twofaoff', 'emailchg', 'delreq', 'export'],
  offers: ['listwelcome', 'firstbuy', 'abandon1', 'abandon2', 'resetoffer', 'winback', 'sale', 'brief', 'product', 'reviewask', 'campaign'],
  competitions: ['compwin', 'compend']
};
const FAMILY_OF = {}; Object.keys(FAMILIES).forEach((fam) => FAMILIES[fam].forEach((k) => { FAMILY_OF[k] = fam; }));
const familyOf = (e) => FAMILY_OF[e.id] || (e.mk ? 'offers' : 'updates');
// Alerts come in three levels, so a heads-up never looks like a closed account
const ALERT_LEVEL = { news: 'info', outage: 'info', review: 'info', dailywarn: 'warn', ddwarn: 'warn', consistency: 'warn', inactive2: 'warn', strategy: 'warn', payhold: 'warn', paydeny: 'warn', kycno: 'closed', breach: 'closed', fbreach: 'closed', acctclosed: 'closed', suspended: 'closed', banned: 'closed' };
const surfaceOf = (fam) => (fam === 'alerts' ? 'signal' : ['milestones', 'offers', 'competitions'].includes(fam) ? 'night' : 'paper');
// Design-system colours (docs/areas/design-system.md). skyTx: the light-theme blue for small text (#1C84DE is too faint on white).
const ML = { bg: '#F4F5F7', p1: '#FFFFFF', ln: '#E1E4E9', ln2: '#ECEEF2', tx: '#101216', t2: '#2B2E34', mu: '#5E636C', sky: '#1C84DE', skyTx: '#1565AD', ok: '#0A7449', no: '#BF2A3B', wa: '#8F5E00',
  skyt: '#E6F2FB', skytLn: '#C9E1F5', wat: '#FFF7EA', watLn: '#F2D9A9', not: '#FDF0F1', notLn: '#F3C4CA', panel: '#F7F8FA' };
const MD = { bg: '#08080A', p1: '#111113', p2: '#18181A', ln: '#26262A', tx: '#F4F2F1', t2: '#D4CFCD', mu: '#9C9693', sky: '#7CC4FF', skyTx: '#7CC4FF', ok: '#5FD39B', no: '#F2777F', wa: '#F2C46D',
  skyt: '#0E1A26', skytLn: '#1F3A55', wat: '#1E1A12', watLn: '#5C4A22', not: '#211315', notLn: '#5E2A31' };
// Competition medals: the trophy metals of the trader app (web/src/tr_art.js CUPS; cert.js uses the same tones by place).
// Gold only ever appears here, for 1st place.
const METAL = { gold: ['#FFF4CC', '#F5C04E', '#B9780F', '#5A3A06'], silver: ['#FFFFFF', '#CDD3DE', '#8790A2', '#2E333E'], bronze: ['#FBE1C8', '#D99560', '#93522A', '#40200C'] };
const metalOf = (place) => METAL[{ 1: 'gold', 2: 'silver', 3: 'bronze' }[parseInt(place, 10)]] || null;
const FONT = "font-family:'Mona Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const MONO = "font-family:'Geist Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace";
// Title Case for a merged heading part (a merge value such as {sale_what} arrives lowercase)
const titleCase = (s) => String(s).replace(/\.$/, '').replace(/(^|[\s(\-])([a-z])(\w*)/g, (m, p, a, b) => (/^(a|an|and|of|the|to|in|on|for|or|at|by)$/.test(a + b) ? m : p + a.toUpperCase() + b)).replace(/^\w/, (c) => c.toUpperCase());
// money, codes and ids in the facts table use the mono face
const isMono = (v) => /^[−\-+]?\$[\d,.]+[KM]?$|^[A-Z]{2,}[0-9]*-[A-Z0-9-]+$|^#?\d[\d,.]*$|·\s*[−\-]\$/.test(String(v).trim());
// The logo: lowercase wordmark, then the "futures" badge at the same size, #7CC4FF with near-black text in both themes
const mailLogo = (size, ink, cls) => `<span style="white-space:nowrap"><span class="${cls}" style="${FONT};font-weight:700;font-size:${size}px;line-height:1.2;letter-spacing:-0.045em;color:${ink}">fundedsky</span><span class="x-badge" style="${FONT};display:inline-block;margin-left:6px;background:#7CC4FF;color:#08080A;font-weight:650;font-size:${size}px;line-height:1.1;letter-spacing:-0.03em;padding:.08em .28em .14em;border-radius:.26em;vertical-align:baseline">futures</span></span>`;
// A button whose cell carries the colour, so it still shows where link padding is ignored (Outlook)
const mailButton = (label, url, bg, fg, cls, tcls) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 4px"><tr><td class="${cls}" bgcolor="${bg}" style="border-radius:6px;background:${bg}"><a href="${esc(url)}" class="${tcls}" style="${FONT};display:inline-block;padding:0 24px;line-height:48px;font-size:15px;font-weight:650;color:${fg};text-decoration:none;border-radius:6px">${esc(label)}</a></td></tr></table>`;
// A meter (limit used): pct 0-100, a left caption (stressed) and a right caption, in the alert level's colour
function mailMeter(pct, left, right, LV) {
  const w = Math.max(2, Math.min(100, pct)).toFixed(0);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 0"><tr><td class="c-trk" bgcolor="#FFFFFF" style="height:10px;font-size:0;line-height:0;border-radius:5px;background:#FFFFFF;border:1px solid ${LV.ln}"><table role="presentation" width="${w}%" cellpadding="0" cellspacing="0"><tr><td class="${LV.mc}" bgcolor="${LV.fg}" style="height:10px;font-size:0;line-height:0;border-radius:5px;background:${LV.fg}">&nbsp;</td></tr></table></td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 0"><tr><td class="x-ink" style="${FONT};font-size:13px;font-weight:650;color:${ML.tx}">${esc(left)}</td><td align="right" class="x-mu" style="${FONT};font-size:13px;color:${ML.mu}">${esc(right)}</td></tr></table>`;
}
// The limit meter of an alert, only from numbers the send passed (never made up): today's loss, the drawdown room, the best-day share
function alertMeter(e, vars, pg) {
  const n = (s) => parseFloat(String(s == null ? '' : s).replace(/[^0-9.]/g, ''));
  if (e.id === 'dailywarn' && n(vars.lost) > 0 && n(vars.limit) > 0) return { pct: n(vars.lost) / n(vars.limit) * 100, left: `${vars.lost} of ${vars.limit} used`, right: vars.left ? `${vars.left} left today` : '' };
  if (e.id === 'ddwarn' && n(vars.dd_used) > 0 && n(vars.dd_limit) > 0) return { pct: n(vars.dd_used) / n(vars.dd_limit) * 100, left: `${vars.dd_used} of ${vars.dd_limit} drawdown used`, right: vars.left ? `${vars.left} left` : '' };
  if (pg && pg.has) return { pct: pg.pct, left: pg.cap, right: pg.label };
  return null;
}

// The email as HTML. e: the template (emaildefs.json, with any board edits; e.id its key), vars: the merge values, brand: the footer
// settings from cfg(). The same inputs and footer as before: sign-off, links, why they get it (Unsubscribe and Email Preferences on
// marketing), company line and address, legal line.
function render(e, vars, brand) {
  const f = (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : ''));
  const base = require('./auth').BASE();
  const fam = familyOf(e); const sf = surfaceOf(fam); const night = sf === 'night'; const K = night ? MD : ML;
  // on Night the colours are fixed; on Paper and Signal the x-* classes switch them in dark-mode mail apps
  const c = (cls) => (night ? '' : cls);
  const h = f(e.h).trim(); const a = f(e.a).trim(); const eyebrow = f(e.e).trim();
  const rows = (e.r || []).map(([k, v]) => [f(k), f(v).trim()]).filter(([, v]) => v);
  const creds = rows.some(([k]) => /^(username|password|server|login)$/i.test(k));
  const ti = rows.findIndex(([k]) => /^total/i.test(k));
  const paras = [].concat(e.b || []).map((p) => f(p).trim()).filter(Boolean);
  // a step whose title fills to nothing is left out (an optional step, like the activation fee)
  const steps = (e.st || []).map(([t, d]) => [f(t).trim(), f(d)]).filter(([t]) => t);
  const pg = e.pg ? { has: true, label: f(e.pg[0]), cap: f(e.pg[3]), pct: Math.max(0, Math.min(100, (+f(e.pg[1]) || 0) / (+f(e.pg[2]) || 1) * 100)) } : null;
  const url = vars.url || '';
  const support = brand.support && !/^\[/.test(brand.support) ? brand.support : 'support@fundedsky.com';
  // e.ld (campaigns): only https links to fundedsky.com and its subdomains become links; any other address stays plain text
  const linkify = (s) => esc(s).replace(/\n/g, '<br>').replace(/https?:\/\/(?:[^\s<&"]|&amp;)*[^\s<&".,)]/g, (u) => (e.ld && !/^https:\/\/([a-z0-9-]+\.)*fundedsky\.com([/?#]|$)/i.test(u) ? u : `<a href="${u}" class="${night ? 'c-n' : 'x-acc'}" style="color:${K.skyTx};text-decoration:underline">${u}</a>`));
  const para = (t) => `<p class="${c('x-soft')}" style="margin:0 0 16px;${FONT};font-size:15.5px;line-height:1.65;color:${K.t2}">${linkify(t)}</p>`;
  // the logo and the label share one row; the gap between them is small so the row fits 375px even where media queries are ignored
  const logoRow = (label, labCol, labCls) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="x-pad x-logo" style="padding:24px 0 0 40px">${night ? mailLogo(18, MD.tx, 'c-n') : mailLogo(18, ML.tx, 'x-ink')}</td><td class="x-pad x-lab" align="right" style="padding:24px 40px 0 12px;${FONT};font-size:13px;font-weight:600"><span class="${labCls}" style="color:${labCol}">${esc(label)}</span></td></tr></table>`;

  // ---- the top of the card ----
  let top = ''; let usedPg = false;
  if (sf === 'paper') {
    const hi = fam === 'updates' ? [ML.sky, 'x-sky'] : [ML.tx, 'x-ink'];
    top = `<tr><td>${logoRow(fam === 'security' ? 'Security' : eyebrow, ML.mu, 'x-mu')}</td></tr>
<tr><td class="x-pad" style="padding:30px 40px 0"><h1 class="x-ink c-h1" style="margin:0 0 14px;${FONT};font-size:${fam === 'security' ? 24 : 30}px;line-height:1.15;font-weight:650;letter-spacing:-0.025em;color:${ML.tx}">${esc(h)}${a ? ` <span class="${hi[1]}" style="color:${hi[0]}">${esc(a)}</span>` : ''}</h1></td></tr>`;
  } else if (sf === 'signal') {
    const lvl = ALERT_LEVEL[e.id] || 'warn';
    const LV = { info: { name: 'Heads-Up', bg: ML.skyt, ln: ML.skytLn, fg: ML.skyTx, bc: 'x-skyt', tc: 'x-acc', mc: 'c-mi' }, warn: { name: 'Warning', bg: ML.wat, ln: ML.watLn, fg: ML.wa, bc: 'x-wat', tc: 'x-wa', mc: 'c-mw' }, closed: { name: 'Account Decision', bg: ML.not, ln: ML.notLn, fg: ML.no, bc: 'x-not', tc: 'x-no', mc: 'c-mn' } }[lvl];
    const mt = alertMeter(e, vars, pg); if (mt && pg && mt.left === pg.cap) usedPg = true;
    top = `<tr><td class="${LV.bc}" bgcolor="${LV.bg}" style="background:${LV.bg};border-bottom:1px solid ${LV.ln};border-radius:15px 15px 0 0">${logoRow(eyebrow || 'Risk Alert', ML.mu, 'x-mu')}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="x-pad" style="padding:26px 40px 28px"><div class="${LV.tc}" style="${FONT};font-size:13px;font-weight:650;color:${LV.fg}"><span class="${LV.mc}" style="display:inline-block;width:8px;height:8px;border-radius:4px;background:${LV.fg};margin-right:8px;vertical-align:1px"></span>${LV.name}</div>
<h1 class="x-ink c-h1" style="margin:10px 0 0;${FONT};font-size:30px;line-height:1.15;font-weight:650;letter-spacing:-0.025em;color:${ML.tx}">${esc(h)}${a ? ' ' + esc(a) : ''}</h1>${mt ? mailMeter(mt.pct, mt.left, mt.right, LV) : ''}</td></tr></table></td></tr>`;
  } else {
    // Night: the sale layout (a big percent) when the heading leads with {pct} (the sale email) or a campaign's promo has a percent
    const bigPct = String(vars.pct || '').trim() && (e.id === 'campaign' || /^\s*\{pct\}/.test(String(e.h || ''))) ? String(vars.pct).trim() : '';
    let hero; let centered = false; let label = eyebrow;
    if (bigPct) {
      const line = e.id === 'campaign' ? h : titleCase(`${f(String(e.h || '').replace(/^\s*\{pct\}/, '')).trim()} ${a}`.trim());
      hero = `<div class="c-xl" style="${FONT};font-size:112px;line-height:.92;font-weight:650;letter-spacing:-0.055em;color:${MD.sky}">${esc(bigPct)}</div>${line ? `<div class="c-h2" style="margin-top:10px;${FONT};font-size:36px;line-height:1.08;font-weight:600;letter-spacing:-0.035em;color:${MD.tx}">${esc(line)}</div>` : ''}`;
    } else if (fam === 'competitions') {
      // the place medal only where the send passed a place (compwin); 4th and lower get a plain medal, never a metal
      const place = String(vars.place || '').trim(); const m = metalOf(place); centered = true; label = 'Competition Result';
      const medal = !place || e.id !== 'compwin' ? '' : `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto 18px"><tr><td align="center"><div style="width:92px;height:92px;line-height:92px;border-radius:46px;background:${m ? m[1] : MD.p2};border:4px solid ${m ? m[0] : MD.sky};text-align:center;${FONT};font-size:30px;font-weight:750;letter-spacing:-0.03em;color:${m ? m[3] : MD.tx}">${esc(place)}</div></td></tr></table>
<div style="margin-bottom:6px;${FONT};font-size:13px;font-weight:600;color:${MD.mu}">${esc(vars.competition || '')}</div>`;
      hero = `${medal}<div class="c-h1" style="${FONT};font-size:40px;line-height:1.06;font-weight:600;letter-spacing:-0.035em;color:${MD.tx}">${esc(h)}${a ? ` <span style="color:${MD.sky}">${esc(a)}</span>` : ''}</div>`;
    } else {
      const hiC = fam === 'milestones' ? MD.ok : MD.sky;
      hero = `<div class="c-h1" style="${FONT};font-size:${fam === 'milestones' ? 48 : 40}px;line-height:1.04;font-weight:600;letter-spacing:-0.035em;color:${MD.tx}">${esc(h)}${a ? `<br><span style="color:${hiC}">${esc(fam === 'offers' ? titleCase(a) : a)}</span>` : ''}</div>`;
    }
    top = `<tr><td bgcolor="#0A1426" style="background:#0A1426;background-image:radial-gradient(120% 90% at 50% 0%,#14284A 0%,#0A1426 45%,#08080A 100%);border-radius:15px 15px 0 0">${logoRow(label, MD.sky, 'c-n')}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="x-pad"${centered ? ' align="center"' : ''} style="padding:${bigPct ? 34 : 40}px 40px 40px;${centered ? 'text-align:center;' : ''}">${hero}</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td bgcolor="#7CC4FF" style="height:1px;font-size:0;line-height:0;background:#7CC4FF;background-image:linear-gradient(90deg,#111113 0%,#7CC4FF 50%,#111113 100%)">&nbsp;</td></tr></table></td></tr>`;
  }

  // ---- body modules ----
  // the callout (warning or problem); on an alert it is the lead statement instead, the status panel already carries the colour
  const al = !e.al ? '' : fam === 'alerts'
    ? `<p class="x-ink" style="margin:0 0 16px;${FONT};font-size:16.5px;line-height:1.6;font-weight:500;color:${ML.tx}">${esc(f(e.al[1]))}</p>`
    : (() => { const bad = e.al[0] === 'bad'; return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="${bad ? 'x-not' : 'x-wat'}" style="margin:2px 0 18px;border-radius:12px;background:${bad ? ML.not : ML.wat};border:1px solid ${bad ? ML.notLn : ML.watLn};border-collapse:separate"><tr><td class="x-ink" style="padding:16px 20px;${FONT};font-size:15px;line-height:1.6;color:${ML.tx}">${esc(f(e.al[1]))}</td></tr></table>`; })();
  const pgH = !pg || usedPg ? '' : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="${c('x-panel')}" style="margin:2px 0 20px;border-radius:12px;background:${night ? MD.p2 : ML.panel};border:1px solid ${K.ln};border-collapse:separate"><tr><td style="padding:20px 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="${c('x-mu')}" style="${FONT};font-size:13px;color:${K.mu}">${esc(pg.label)}</td><td align="right" class="${c('x-acc')}" style="${FONT};font-size:13px;font-weight:650;color:${K.skyTx}">${pg.pct.toFixed(0)}%</td></tr></table>
<div class="${c('x-ink')}" style="margin:8px 0 14px;${FONT};font-size:26px;line-height:1.15;font-weight:650;letter-spacing:-0.02em;color:${K.tx}">${esc(pg.cap)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="${c('c-trk2')}" bgcolor="${K.ln}" style="height:8px;font-size:0;line-height:0;border-radius:4px;background:${K.ln}"><table role="presentation" width="${Math.max(2, pg.pct).toFixed(0)}%" cellpadding="0" cellspacing="0"><tr><td class="${c('c-bar')}" bgcolor="${K.sky}" style="height:8px;font-size:0;line-height:0;border-radius:4px;background:${K.sky}">&nbsp;</td></tr></table></td></tr></table></td></tr></table>`;
  const rowsH = !rows.length ? '' : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 24px">${fam === 'receipts' ? `<tr><td colspan="2" class="${c('x-mu x-line')}" style="padding:0 0 10px;border-bottom:1px solid ${K.ln};${FONT};font-size:12.5px;font-weight:600;color:${K.mu}">Summary</td></tr>` : ''}${rows.map(([k, v], i) => {
    const pn = night ? MD.p2 : ML.panel; const ln = night ? MD.ln : ML.ln2;
    if (i === ti) return `<tr><td class="${c('x-ink x-panel')}" style="white-space:nowrap;padding:16px;background:${pn};border-radius:10px 0 0 10px;${FONT};font-size:15px;font-weight:650;color:${K.tx}">${esc(k)}</td><td align="right" class="${c('x-ink x-panel')}" style="padding:14px 16px;background:${pn};border-radius:0 10px 10px 0;${MONO};font-size:24px;font-weight:600;color:${K.tx}">${esc(v)}</td></tr>`;
    return `<tr><td class="${c('x-mu x-line')}" style="white-space:nowrap;padding:12px 12px 12px 0;border-bottom:1px solid ${ln};${FONT};font-size:14.5px;color:${K.mu}">${esc(k)}</td><td align="right" class="${c('x-ink x-line')}" style="padding:12px 0;border-bottom:1px solid ${ln};${isMono(v) || (creds && !/platform|server/i.test(k)) ? MONO + ';font-size:14px' : FONT + ';font-size:14.5px'};font-weight:550;color:${K.tx}">${esc(v)}</td></tr>`;
  }).join('')}</table>`;
  const stepsH = !steps.length ? '' : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px">${steps.map(([t, d], i) => `<tr><td width="44" valign="top" style="padding:0 0 18px"><div class="${night ? '' : 'c-stepn'}" style="width:28px;height:28px;line-height:28px;border-radius:14px;background:${night ? (fam === 'milestones' ? MD.ok : MD.sky) : ML.tx};color:${night ? MD.bg : '#FFFFFF'};text-align:center;${FONT};font-size:13px;font-weight:700">${fam === 'milestones' ? '&#10003;' : i + 1}</div></td><td valign="top" style="padding:3px 0 18px"><div class="${c('x-ink')}" style="${FONT};font-size:15.5px;font-weight:650;color:${K.tx}">${esc(t)}</div><div class="${c('x-mu')}" style="margin-top:3px;${FONT};font-size:14px;line-height:1.55;color:${K.mu}">${esc(d)}</div></td></tr>`).join('')}</table>`;
  const cd = e.c ? f(e.c).trim() : '';
  const codeH = !cd ? '' : night
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 20px;border-collapse:separate"><tr><td style="padding:16px 24px;border-radius:12px;background:#0E1A26;border:1px dashed ${MD.sky};${MONO};font-size:26px;font-weight:600;letter-spacing:.06em;color:${MD.tx}">${esc(cd)}</td></tr></table>`
    : `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 20px;border-collapse:separate"><tr><td class="x-panel x-ink" style="padding:16px 24px;border-radius:12px;background:${ML.panel};border:1px solid ${ML.ln};${MONO};font-size:30px;font-weight:600;letter-spacing:.3em;color:${ML.tx}">${esc(cd)}</td></tr></table>${e.id === 'confirm' ? `<p class="x-mu" style="margin:-8px 0 20px;${FONT};font-size:13px;color:${ML.mu}">Expires in 30 minutes</p>` : ''}`;
  // the coupon: the sale email's code, or a campaign's offer block (title, text, code; each optional), with the sale's dates
  let coupon = '';
  { const ob = e.ob ? e.ob.map((x) => f(x).trim()) : null; const isSale = e.id === 'sale';
    const t = ob ? ob[0] : ''; const d = ob ? ob[1] : ''; const code = ob ? ob[2] : isSale ? String(vars.code || '').trim() : '';
    const fr = String(vars.sale_from || '').trim(); const to = String(vars.sale_to || '').trim();
    const when = fr && to ? ['Sale Runs', `${fr} – ${to}`] : to ? ['Ends', to] : fr ? ['Starts', fr] : null;
    if (t || d || (code && (isSale || ob))) {
      const head = t || d ? `<tr><td colspan="2" style="padding:0 0 ${code ? 14 : 0}px">${t ? `<div style="${FONT};font-size:19px;line-height:1.3;font-weight:650;letter-spacing:-0.01em;color:${MD.tx}">${esc(t)}</div>` : ''}${d ? `<div style="margin-top:${t ? 6 : 0}px;${FONT};font-size:14.5px;line-height:1.6;color:${MD.t2}">${esc(d)}</div>` : ''}</td></tr>` : '';
      const line = !code ? '' : `<tr><td class="x-stack" valign="bottom" style="${FONT};font-size:13px;color:${MD.mu}">Code<div style="margin-top:2px;${MONO};font-size:24px;font-weight:600;letter-spacing:.04em;color:${MD.tx}">${esc(code)}</div></td>${when ? `<td class="x-stack" align="right" valign="bottom" style="padding-left:12px;${FONT};font-size:13px;color:${MD.mu}">${when[0]}<div style="margin-top:2px;${FONT};font-size:22px;font-weight:650;letter-spacing:-0.02em;color:${MD.tx}">${esc(when[1])}</div></td>` : ''}</tr>`;
      coupon = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;border-collapse:separate"><tr><td bgcolor="#0E1A26" style="padding:18px 20px;border:1px dashed ${MD.sky};border-radius:12px;background:#0E1A26"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${head}${line}</table></td></tr></table>`;
    } }
  const cta = !e.cta ? '' : night ? mailButton(f(e.cta), url, '#F4F2F1', '#08080A', '', '') : mailButton(f(e.cta), url, ML.tx, '#FFFFFF', 'x-btn', 'x-btnt');
  const n2 = e.n2 ? `<p class="${c('x-mu')}" style="margin:18px 0 0;${FONT};font-size:13px;line-height:1.55;color:${K.mu}">${esc(f(e.n2))}</p>` : '';
  const sign = `<div class="${c('x-line')}" style="margin:30px 0 0;padding:22px 0 28px;border-top:1px solid ${K.ln}"><div class="${c('x-soft')}" style="${FONT};font-size:14.5px;color:${K.t2}">The FundedSky team</div><div class="${c('x-mu')}" style="margin-top:4px;${FONT};font-size:13.5px;line-height:1.55;color:${K.mu}">Questions? Write to <a href="mailto:${esc(support)}" class="${night ? 'c-n' : 'x-acc'}" style="color:${K.skyTx};font-weight:600;text-decoration:none">${esc(support)}</a> or chat with us from your dashboard.</div></div>`;
  const body = `<tr><td class="x-pad" style="padding:${sf === 'paper' ? 0 : 30}px 40px 8px">${al}${paras.map(para).join('')}${coupon}${codeH}${pgH}${rowsH}${stepsH}${cta}${n2}${sign}</td></tr>`;

  // ---- the footer (the same content on every surface) ----
  const fc = night ? { logo: MD.t2, logoCls: 'c-n', link: MD.t2, linkCls: 'c-n', mu: MD.mu, muCls: 'c-n' } : { logo: ML.t2, logoCls: 'x-soft', link: ML.t2, linkCls: 'x-soft', mu: ML.mu, muCls: 'x-mu' };
  const fl = (href, t, w) => `<a href="${esc(href)}" class="${w ? fc.linkCls : fc.muCls}" style="color:${w ? fc.link : fc.mu};text-decoration:${w ? 'none;font-weight:600' : 'underline'}">${t}</a>`;
  const foot = `<div style="margin-bottom:12px">${mailLogo(15, fc.logo, fc.logoCls)}</div>
<div style="margin-bottom:10px">${fl(base + '/app', 'Dashboard', 1)} &nbsp;·&nbsp; ${fl(base + '/rules', 'Rules', 1)} &nbsp;·&nbsp; ${fl(base + '/faq', 'FAQ', 1)} &nbsp;·&nbsp; ${fl('mailto:' + support, 'Support', 1)}</div>
<div style="margin-bottom:6px">${e.mk ? `You're getting this because you opted in to offers. ${fl(vars.unsub || '', 'Unsubscribe')}${vars.prefs ? ` · ${fl(vars.prefs, 'Email Preferences')}` : ''}` : "You're getting this because you have a FundedSky account. Account emails can't be turned off."}</div>
<div style="margin-bottom:6px">${[brand.name || 'FundedSky', brand.address].filter((x) => x && !/^\[/.test(x)).map(esc).join(' · ')}</div><div>${esc(brand.legal)}</div>`;

  const pageBg = night ? MD.bg : ML.bg; const cardBg = night ? MD.p1 : ML.p1; const scheme = night ? 'dark' : 'light dark';
  const css = `:root{color-scheme:${scheme};supported-color-schemes:${scheme}}
body{margin:0;padding:0;-webkit-text-size-adjust:100%;text-size-adjust:100%}table{border-collapse:separate;mso-table-lspace:0;mso-table-rspace:0}img{border:0;outline:none}a{text-decoration:none}td,h1,p,div{overflow-wrap:break-word;word-wrap:break-word}
@media (prefers-color-scheme:dark){.x-page{background:${MD.bg}!important}.x-card{background:${MD.p1}!important;border-color:${MD.ln}!important}.x-panel{background:${MD.p2}!important;border-color:${MD.ln}!important}.x-ink{color:${MD.tx}!important}.x-soft{color:${MD.t2}!important}.x-mu{color:${MD.mu}!important}.x-acc{color:${MD.sky}!important}.x-sky{color:${MD.sky}!important}.x-wa{color:${MD.wa}!important}.x-no{color:${MD.no}!important}.x-line{border-color:${MD.ln}!important}.x-btn{background:${MD.tx}!important}.x-btnt{color:${MD.bg}!important}.x-skyt{background:${MD.skyt}!important;border-color:${MD.skytLn}!important}.x-wat{background:${MD.wat}!important;border-color:${MD.watLn}!important}.x-not{background:${MD.not}!important;border-color:${MD.notLn}!important}.x-badge{background:#7CC4FF!important;color:#08080A!important}.c-bar{background:${MD.sky}!important}.c-trk2{background:${MD.ln}!important}.c-trk{background:${MD.p1}!important;border-color:${MD.ln}!important}.c-mw{background:${MD.wa}!important}.c-mn{background:${MD.no}!important}.c-mi{background:${MD.sky}!important}.c-stepn{background:${MD.tx}!important;color:${MD.bg}!important}}
[data-ogsc] .x-ink{color:${MD.tx}!important}[data-ogsc] .x-soft{color:${MD.t2}!important}[data-ogsc] .x-mu{color:${MD.mu}!important}[data-ogsc] .x-acc{color:${MD.sky}!important}[data-ogsc] .x-badge{color:#08080A!important}
@media (max-width:620px){.x-pad{padding-left:24px!important;padding-right:24px!important}.x-outer{padding:0!important}.x-card,.c-ncard{border-radius:0!important;border-left:0!important;border-right:0!important}.x-stack{display:block!important;width:100%!important;text-align:left!important;padding-top:10px!important;padding-left:0!important}.x-lab{font-size:12px!important;padding-left:8px!important}.x-logo{padding-right:0!important}.c-h1{font-size:30px!important}.c-h2{font-size:28px!important}.c-xl{font-size:88px!important}}`;
  return `<!doctype html><html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="${scheme}"><meta name="supported-color-schemes" content="${scheme}"><title>${esc(f(e.s).replace(/\s+/g, ' ').trim())}</title><!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]--><style>${css}</style></head><body class="${c('x-page')}" style="margin:0;padding:0;background:${pageBg};${FONT}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(f(e.p))}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="${c('x-page')}" bgcolor="${pageBg}" style="background:${pageBg}"><tr><td align="center" class="x-outer" style="padding:28px 12px 36px">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td class="${night ? 'c-ncard' : 'x-card'}" bgcolor="${cardBg}" style="background:${cardBg};border:1px solid ${K.ln};border-radius:16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${top}${body}</table></td></tr>
<tr><td align="center" class="${c('x-mu')} x-pad" style="padding:26px 24px 0;${FONT};font-size:12px;line-height:1.6;color:${K.mu}">${foot}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}
// Staff preview of a light email as a dark-mode mail app shows it (Apple Mail, iOS Mail, Outlook for Mac): the dark-mode rules always on.
// Night emails are already dark. Only for the Emails board preview; never sent.
const asDark = (html) => String(html).replace(/@media \(prefers-color-scheme:dark\)/g, '@media all');
function text(e, vars) {
  const f = (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : ''));
  const rows = (e.r || []).map(([k, v]) => [f(k), f(v).trim()]).filter(([, v]) => v);
  return [f(e.h) + (e.a ? ' ' + f(e.a) : ''), e.pg ? `${f(e.pg[0])}: ${f(e.pg[3])}` : '', e.al ? f(e.al[1]) : '', ...[].concat(e.b || []).map(f), e.c ? f(e.c) : '', rows.map(([k, v]) => `${k}: ${v}`).join('\n'), e.ob ? e.ob.map((x, i) => (i === 2 && f(x).trim() ? 'Code: ' : '') + f(x).trim()).filter((x) => x && x !== 'Code: ').join('\n') : '', (e.st || []).filter(([t]) => f(t).trim()).map(([t, d], i) => `${i + 1}. ${f(t)}: ${f(d)}`).join('\n'), e.cta && vars.url ? `${f(e.cta)}: ${vars.url}` : '', e.n2 ? f(e.n2) : ''].filter(Boolean).join('\n\n');
}
// Realistic sample values for previews and test sends: the shared sample, the template's own overrides, and live plan rules where a template lists them
async function sample(key, user) {
  const v = Object.assign({}, DEFS.SAMPLE, (DEFS.SAMPLE_FOR || {})[key] || {});
  if (user && user.first) { v.first_name = user.first; v.snippet = String(v.snippet).replace(/^Hi \w+/, 'Hi ' + user.first); v.message = String(v.message).replace(/Hi \w+/, 'Hi ' + user.first); }
  try { const core = require('./core'); const R = require('./rules'); const cat = await core.catalog(); const p0 = (cat.plans || []).find((p) => p.active !== false && p.kind === 'evaluation');
    if (p0) { v.plan = p0.name || v.plan; (p0.sizes || []).filter((z) => z.active !== false).slice(0, 3).forEach((z, i) => { const r = R.rulesFor(cat, { plan: p0.id, size: z.size, kind: 'evaluation', addons: [] }); v['s' + (i + 1)] = '$' + z.size / 1000 + 'K'; v['r' + (i + 1)] = `Target $${Math.round(r.target).toLocaleString('en-US')} · Max loss $${Math.round(r.maxLoss).toLocaleString('en-US')}`; }); } } catch (e) { /* keep the static sample */ }
  if (key) try { Object.assign(v, (await require('./fills').samples())[key] || {}); } catch (e) { /* keep the static sample */ }
  return v;
}
// Replies to any email go to the support inbox: Settings > Company > Support Email, else the support@ sender
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
async function replyTo() { const a = String((await company().catch(() => ({}))).support || '').trim(); return EMAIL_RE.test(a) ? a : DEFS.SENDERS.support[1]; }
// The message as it is posted to Resend (c: the Resend settings, for the From domain)
async function message({ to, subject, body, html, template, from, unsub }, c) {
  const base = (c && c.from) || process.env.MAIL_FROM || 'FundedSky <hello@fundedsky.com>';
  let fromH = base; if (from) { const dom = (base.match(/@([^>\s]+)/) || [])[1]; if (dom) fromH = `${from[0]} <${from[1].split('@')[0]}@${dom}>`; }
  // tag values may only hold letters, numbers, _ and - (a test send's template is test:key)
  return { from: fromH, to: [to], reply_to: await replyTo(), subject, text: body, html: html || plainHtml(subject, body, template, (await cfg().catch(() => null) || {}).brand), tags: template ? [{ name: 'template', value: String(template).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256) }] : undefined, headers: unsub ? { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined };
}
async function deliver({ to, subject, body, html, template, from, status, uid, unsub }) {
  const c = await I.cfg('resend').catch(() => null);
  const key = (c && c.apiKey) || process.env.RESEND_API_KEY;
  // demo and mock traders (*.fundedsky.test) never get real email: the message is logged as suppressed
  if (/\.fundedsky\.test$/i.test(String(to || ''))) status = status || 'suppressed';
  const row = await db.one('INSERT INTO outbox(to_email,subject,body,template,status,user_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [to, subject, body, template || '', status || (key ? 'queued' : 'logged'), uid || null]);
  if (status || !key) { if (!key) console.log(`[mail] ${to} · ${subject}`); return row.id; }
  let msg = null;
  try {
    msg = await message({ to, subject, body, html, template, from, unsub }, c);
    const r = await resendPost(key, msg, row.id);
    const j = await r.json().catch(() => ({}));
    await db.q('UPDATE outbox SET status=$2, ext_id=$3 WHERE id=$1', [row.id, r.ok ? 'sent' : 'failed', j.id || null]);
    // Each send records whether Resend took it (Health, Settings and the Emails board show a failing provider as failing), and a refusal keeps Resend's reason
    if (!r.ok) { console.error('resend', j.message || r.status); const why = `Resend refused the message (${String(j.message || j.name || r.status).slice(0, 200)})`; await db.q("UPDATE outbox SET events = events || jsonb_build_array(jsonb_build_object('type','send_failed','at',now(),'reason',$2::text)) WHERE id=$1", [row.id, why]).catch(() => {}); I.seen('resend', false, why); if (retryable(r.status)) await keepForRetry(row.id, msg, template); } else I.seen('resend', true);
  } catch (e) { const why = reachWhy(e); await db.q("UPDATE outbox SET status='failed', events = events || jsonb_build_array(jsonb_build_object('type','send_failed','at',now(),'reason',$2::text)) WHERE id=$1", [row.id, why]); I.seen('resend', false, why); if (msg) await keepForRetry(row.id, msg, template).catch(() => {}); }
  return row.id;
}
// One post to Resend: 15 seconds at most, and the outbox id as the Idempotency-Key, so a retry of a send that Resend took but did
// not answer in time is not delivered twice (Resend keeps keys for 24 hours)
const resendPost = (key, msg, id) => fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': 'fs-outbox-' + id }, body: JSON.stringify(msg), signal: AbortSignal.timeout(15000) });
const reachWhy = (e) => `Could not reach Resend (${(e && e.cause && e.cause.code) || (e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timed out' : (e && e.message) || 'no answer')})`;
// Worth trying again: Resend was busy (429) or failing (5xx). A 4xx refusal (bad address, bad key) would fail the same way again.
const retryable = (st) => st === 429 || st >= 500;
const RETRY_MIN = [5, 30, 120];
// Never retried: emails with a code or link that expires within hours, or that only make sense at once (a sign-in alert, a "code
// ends soon" reminder), and test sends. A late copy would confuse; the person asks for a new one instead.
const NO_RETRY = ['pwreset', 'confirm', 'newlogin', 'twofa', 'staffinvite', 'emailchg', 'abandon2'];
const noRetry = (template) => NO_RETRY.includes(String(template || '')) || /^test:/.test(String(template || ''));
const keepForRetry = (id, msg, template) => (noRetry(template) ? Promise.resolve() : db.q("UPDATE outbox SET retry=$2, retry_at=now() + ($3 || ' minutes')::interval WHERE id=$1", [id, JSON.stringify(msg), String(RETRY_MIN[0])]));
// Failed sends kept by deliver go again from automations: up to 3 more tries, 5 minutes, 30 minutes and 2 hours apart. Rows are
// claimed with SKIP LOCKED and their next time pushed ahead first, so two runs never send the same row. The saved message is
// cleared once it is sent or out of tries (the outbox keeps the text and the failure reasons). A row is dropped instead when its
// template is never retried (NO_RETRY, also for rows saved before that list), or when the same email to the same address went
// out again later (staff pressed Resend on the Emails board, or the app sent it again).
async function retryFailed() {
  const c = await I.cfg('resend').catch(() => null); const key = (c && c.apiKey) || process.env.RESEND_API_KEY; if (!key) return 0;
  await db.q(`UPDATE outbox o SET retry=NULL, retry_at=NULL WHERE o.retry_at IS NOT NULL AND (o.template = ANY($1) OR o.template LIKE 'test:%'
    OR EXISTS (SELECT 1 FROM outbox n WHERE n.id > o.id AND lower(n.to_email)=lower(o.to_email) AND n.subject=o.subject AND n.status IN ('sent','queued','logged','delivered','opened','clicked','bounced','complaint')))`, [NO_RETRY]);
  const rows = await db.all("UPDATE outbox SET retry_at = now() + interval '20 minutes' WHERE id IN (SELECT id FROM outbox WHERE retry_at <= now() AND status='failed' AND retry IS NOT NULL ORDER BY retry_at LIMIT 50 FOR UPDATE SKIP LOCKED) RETURNING id, retry, tries");
  let sent = 0;
  for (const x of rows) {
    const tries = (x.tries || 0) + 1; let why = '', again = true;
    try { const r = await resendPost(key, x.retry, x.id); const j = await r.json().catch(() => ({}));
      if (r.ok) { await db.q("UPDATE outbox SET status='sent', ext_id=$2, tries=$3, retry=NULL, retry_at=NULL WHERE id=$1", [x.id, j.id || null, tries]); I.seen('resend', true); sent++; continue; }
      why = `Resend refused the message (${String(j.message || j.name || r.status).slice(0, 200)})`; again = retryable(r.status); } catch (e) { why = reachWhy(e); }
    const more = again && tries < 3;
    await db.q("UPDATE outbox SET tries=$2, retry_at=CASE WHEN $3::boolean THEN now() + ($4 || ' minutes')::interval END, retry=CASE WHEN $3::boolean THEN retry END, events = events || jsonb_build_array(jsonb_build_object('type','send_failed','at',now(),'reason',$5::text,'retry',$2::int)) WHERE id=$1", [x.id, tries, more, String(RETRY_MIN[Math.min(tries, 2)]), why]);
    I.seen('resend', false, why);
  }
  return sent;
}
// A staff-written message (Send Email, Resend, the staff invite) in the same layout as the templates. The subject and body are
// passed as merge values, never as template text, so a "{word}" a person typed stays as typed; each blank-line block is a paragraph
// and its links are clickable. It uses the Account Updates layout (Paper); kind picks the label (staffinvite: Security, else Support).
function plainHtml(subject, body, kind, brand) {
  const parts = String(body == null ? '' : body).replace(/\r\n?/g, '\n').split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);
  const vars = { subject: String(subject == null ? '' : subject) }; parts.forEach((x, i) => { vars['p' + i] = x; });
  return render({ id: '', s: '{subject}', e: kind === 'staffinvite' ? 'Security' : 'Support', h: '{subject}', b: parts.map((x, i) => '{p' + i + '}') }, vars, brand || BRAND0);
}
// One-click unsubscribe links are signed so nobody can unsubscribe someone else
const crypto = require('crypto');
async function unsubSecret() { let r = await kv('secret.unsub'); if (!r) { r = crypto.randomBytes(24).toString('hex'); await db.q("INSERT INTO kv(k,v) VALUES('secret.unsub',$1) ON CONFLICT (k) DO NOTHING", [JSON.stringify(r)]); r = await kv('secret.unsub'); } return r; }
async function unsubLink(uid) { const sig = crypto.createHmac('sha256', await unsubSecret()).update(String(uid)).digest('hex').slice(0, 32); return `${require('./auth').BASE()}/unsubscribe?u=${uid}&t=${sig}`; }
async function unsubCheck(uid, t) { const sig = crypto.createHmac('sha256', await unsubSecret()).update(String(uid)).digest('hex').slice(0, 32); return typeof t === 'string' && /^[a-f0-9]{32}$/.test(t) && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(t)); } // hex only: any other 32 characters can be a different number of bytes, which timingSafeEqual refuses by throwing
// Rough time zone from country, for quiet hours
const TZ = { 'United States': 'America/New_York', Canada: 'America/Toronto', Mexico: 'America/Mexico_City', Brazil: 'America/Sao_Paulo', Argentina: 'America/Argentina/Buenos_Aires', Colombia: 'America/Bogota', Chile: 'America/Santiago', Peru: 'America/Lima', 'United Kingdom': 'Europe/London', Ireland: 'Europe/Dublin', Portugal: 'Europe/Lisbon', Germany: 'Europe/Berlin', France: 'Europe/Paris', Spain: 'Europe/Madrid', Italy: 'Europe/Rome', Netherlands: 'Europe/Amsterdam', Poland: 'Europe/Warsaw', Sweden: 'Europe/Stockholm', Norway: 'Europe/Oslo', Switzerland: 'Europe/Zurich', Czechia: 'Europe/Prague', Romania: 'Europe/Bucharest', Ukraine: 'Europe/Kyiv', Turkey: 'Europe/Istanbul', Cyprus: 'Asia/Nicosia', Israel: 'Asia/Jerusalem', UAE: 'Asia/Dubai', 'Saudi Arabia': 'Asia/Riyadh', Egypt: 'Africa/Cairo', Nigeria: 'Africa/Lagos', Ghana: 'Africa/Accra', Kenya: 'Africa/Nairobi', 'South Africa': 'Africa/Johannesburg', Morocco: 'Africa/Casablanca', India: 'Asia/Kolkata', Pakistan: 'Asia/Karachi', Thailand: 'Asia/Bangkok', Vietnam: 'Asia/Ho_Chi_Minh', Malaysia: 'Asia/Kuala_Lumpur', Singapore: 'Asia/Singapore', Indonesia: 'Asia/Jakarta', Philippines: 'Asia/Manila', 'Hong Kong': 'Asia/Hong_Kong', China: 'Asia/Shanghai', 'South Korea': 'Asia/Seoul', Japan: 'Asia/Tokyo', Australia: 'Australia/Sydney', 'New Zealand': 'Pacific/Auckland' };
const mins = (s) => { const [h, m] = String(s || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
function quietNow(rules, country, d = new Date()) { if (!rules.quiet) return false; const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ[country] || 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  const n = (+p.hour) * 60 + (+p.minute), a = mins(rules.qFrom), b = mins(rules.qTo); return a > b ? n >= a || n < b : n >= a && n < b; }
const MK = Object.keys(DEFS.E).filter((k) => DEFS.E[k].mk);
// Emails that prove who someone is or warn them about their account (the Security flow, the sign-up code and payout requests)
const SECURE = new Set(['confirm', 'pwreset', 'pwchanged', 'newlogin', 'twofa', 'twofaoff', 'emailchg', 'delreq', 'export', 'payreq', 'staffinvite']);
// Whether a trader's own switches, the caps and quiet hours let this email go now: 'send', 'skip' or 'hold'
async function gate(e, key, u, C) {
  if (e.req || !u) return 'send';
  const st = u.settings || {};
  if (e.mk) {
    if (st.nMkt !== true) return 'skip';
    if (C.rules.noMkAfterBreach && (await db.one("SELECT 1 FROM accounts WHERE user_id=$1 AND breached_at > now() - interval '24 hours' LIMIT 1", [u.id]))) return 'skip';
    const n = await db.one("SELECT count(*) FILTER (WHERE created_at > now() - interval '1 day')::int d, count(*)::int w FROM outbox WHERE user_id=$1 AND template = ANY($2) AND created_at > now() - interval '7 days' AND status NOT IN ('suppressed','test')", [u.id, MK]);
    if (n.d >= (parseInt(C.rules.capDay, 10) || 1) || n.w >= (parseInt(C.rules.capWeek, 10) || 3)) return 'skip';
    if (quietNow(C.rules, u.country)) return 'hold';
    return 'send';
  }
  if (key === 'news') return st.nNews === false ? 'skip' : 'send';
  return st.nEmail === false ? 'skip' : 'send';
}
// Marketing held for quiet hours goes out when automations run after quiet hours end.
// The held list (kv mail.held) is only changed in single statements, so holds and releases running at once never lose an email.
// A hold appends in one UPDATE. A release never empties the list first, so a crash part way loses nothing:
// 1. it claims the items in one locked UPDATE (marks them sending, with its own claim id), so a second release at the same time skips them;
// 2. right before each send it takes the item again, in one statement that only works while the claim is still its own (and refreshes
//    the sending time); if another release has claimed it since, it skips it;
// 3. the email is queued to the outbox, and only then removed from the list;
// 4. one still in quiet hours, or that failed to send, is unclaimed and stays for the next run.
// Steps 2 to 4 only touch an item whose claim id is still this release's.
// A claim older than CLAIM_MIN minutes is from a release that crashed: it is claimed again, and if the outbox already has that email
// (the crash came after it was queued, before it was removed) it is removed without sending it twice.
const CLAIM_MIN = 6 * 60;
const HOLD_SQL = "INSERT INTO kv(k,v) VALUES('mail.held',$1::jsonb) ON CONFLICT (k) DO UPDATE SET v = (CASE WHEN jsonb_typeof(kv.v)='array' THEN kv.v ELSE '[]'::jsonb END) || $1::jsonb, updated_at=now()";
const hold = (items) => (items.length ? db.q(HOLD_SQL, [JSON.stringify(items.map((h) => Object.assign({ hid: crypto.randomBytes(8).toString('hex') }, h)))]) : null);
const CLAIM_SQL = `UPDATE kv SET v = (SELECT COALESCE(jsonb_agg(CASE WHEN x->>'sending' IS NULL OR (x->>'sending')::timestamptz < now() - make_interval(mins => $2)
    THEN x || jsonb_build_object('hid', COALESCE(x->>'hid', md5(x::text || t.o::text)), 'sending', now()::text, 'by', $1::text, 'prev', x->'sending') ELSE x END ORDER BY t.o), '[]'::jsonb)
  FROM jsonb_array_elements(kv.v) WITH ORDINALITY t(x, o)), updated_at=now() WHERE k='mail.held' AND jsonb_typeof(v)='array' AND jsonb_array_length(v) > 0 RETURNING v`;
// One item (hid) changed only while its claim is ours (by): take (refresh sending), unclaim, or remove. Returns whether it was ours.
const MINE = "x->>'hid' = $1 AND x->>'by' = $2";
const HELD_EDIT = {
  take: `CASE WHEN ${MINE} THEN x || jsonb_build_object('sending', now()::text) ELSE x END`,
  unclaim: `CASE WHEN ${MINE} THEN x - 'sending' - 'by' - 'prev' ELSE x END`
};
async function heldEdit(hid, by, how) {
  const agg = how === 'remove' ? `SELECT jsonb_agg(x ORDER BY t.o) FROM jsonb_array_elements(kv.v) WITH ORDINALITY t(x, o) WHERE NOT (${MINE})` : `SELECT jsonb_agg(${HELD_EDIT[how]} ORDER BY t.o) FROM jsonb_array_elements(kv.v) WITH ORDINALITY t(x, o)`;
  return !!(await db.one(`UPDATE kv SET v = COALESCE((${agg}), '[]'::jsonb), updated_at=now() WHERE k='mail.held' AND jsonb_typeof(v)='array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(kv.v) x WHERE ${MINE}) RETURNING 1`, [hid, by]));
}
async function releaseHeld() {
  const by = crypto.randomBytes(8).toString('hex');
  const r = await db.one(CLAIM_SQL, [by, CLAIM_MIN]);
  const list = ((r && r.v) || []).filter((h) => h && h.by === by); if (!list.length) return 0; const C = await cfg(); let n = 0;
  for (const h of list) {
    try {
      const u = await db.one('SELECT id, country FROM users WHERE id=$1', [h.uid]);
      if (u && quietNow(C.rules, u.country) && new Date(h.at) > new Date(Date.now() - 864e5)) { await heldEdit(h.hid, by, 'unclaim'); continue; }
      // another release claimed it since (ours went stale): it is theirs now
      if (!(await heldEdit(h.hid, by, 'take'))) continue;
      // a release that crashed after queuing this email: it is already in the outbox
      const done = u && h.prev && (await db.one('SELECT 1 FROM outbox WHERE user_id=$1 AND template=$2 AND created_at >= $3::timestamptz LIMIT 1', [u.id, h.key, h.prev]));
      if (u && !done) { await sendT(h.key, h.to, h.vars, Object.assign({}, h.opt, { released: true })); n++; }
      await heldEdit(h.hid, by, 'remove');
    } catch (e) { console.error('releaseHeld', h.key, e.message); await heldEdit(h.hid, by, 'unclaim').catch(() => {}); }
  }
  return n; }
// Templated send. vars: merge fields ({first_name}, {account}, ...) and url for the button (else the template's ln path, else /app).
async function sendT(key, to, vars = {}, opt = {}) {
  const C = await cfg(); const e = tplOf(C, key);
  if (!e) return;
  if (!e.on && !opt.force) return;
  const u = opt.uid ? await db.one('SELECT id, country, settings FROM users WHERE id=$1', [opt.uid]) : await db.one('SELECT id, country, settings FROM users WHERE lower(email)=lower($1)', [String(to)]);
  if (!opt.force) { const g = await gate(e, key, u, C); if (g === 'skip') return; if (g === 'hold' && !opt.released) { await hold([{ key, to, vars, opt: { uid: u.id }, uid: u.id, at: new Date().toISOString() }]); return; } }
  if (e.mk && u) { vars = Object.assign({ unsub: await unsubLink(u.id), prefs: require('./auth').BASE() + '/app#settings?tab=notif' }, vars); }
  const addr = String(to).toLowerCase(); const sup = C.supp.find((x) => String(x.a).toLowerCase() === addr);
  let status = null;
  // A bounced address gets nothing. A spam complaint (or an unsubscribe on the list) stops marketing only: account notices and
  // required emails still go. Security emails skip the list too: Support can edit it, and must not be able to silence a trader's alerts.
  if (sup && (sup.k === 'Bounced' || e.mk) && !SECURE.has(key)) status = 'suppressed';
  if (e.mk && C.rules.pauseMk && !opt.force) return;
  // Test mode sends email to the test address instead of the trader. Security emails never go there: a code, a reset link or a
  // sign-in alert belongs to the account's owner only, so they always go to the real address (or are only logged).
  let dest = to; if (C.rules.test && !opt.force && !SECURE.has(key)) { if (C.rules.testTo && /@/.test(C.rules.testTo) && !/\[/.test(C.rules.testTo)) dest = C.rules.testTo; else status = status || 'test'; }
  const base = require('./auth').BASE(); const V = Object.assign({ url: base + (e.ln || '/app') }, vars);
  // a name typed by whoever signed up is shown only as a plain name (no links, at most 40 characters): util.safeName
  if (V.first_name != null) V.first_name = require('./util').safeName(V.first_name) || 'there';
  const f = (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (V[k] != null ? V[k] : ''));
  return deliver({ to: dest, subject: f(e.s).replace(/\s+/g, ' ').trim(), body: text(e, V), html: render(e, V, C.brand), template: key, from: DEFS.SENDERS[e.fr] || DEFS.SENDERS.hello, status, uid: opt.uid || (u && u.id), unsub: e.mk ? V.unsub : undefined });
}
// The Emails board's designs, without the ones marked hide (templates for features that don't exist yet, like monthly renewals).
// A hidden email is kept in emaildefs.json and still renders; it is only left off the board, with any lane that has no other email.
function boardDefs() {
  const hid = new Set(Object.keys(DEFS.E).filter((k) => DEFS.E[k].hide)); const isHid = (s) => s.startsWith('E:') && hid.has(s.slice(2));
  const E = {}; Object.keys(DEFS.E).forEach((k) => { if (!hid.has(k)) E[k] = DEFS.E[k]; });
  const FLOWS = DEFS.FLOWS.map((f) => Object.assign({}, f, { lanes: f.lanes.filter((l) => l.some((s) => s.startsWith('E:') && !isHid(s))).map((l) => l.filter((s) => !isHid(s))) })).filter((f) => f.lanes.length);
  return Object.assign({}, DEFS, { E, FLOWS });
}
// Announcements staff send from the Emails board (Send to Traders). They are account notices, not marketing: each one goes through
// sendT, so it follows the trader's Progress Emails switch (settings.nEmail), the board's on/off, test mode and the suppression list.
// plat: the platform field, which also limits the audience to accounts on it (filter). f: what staff fill in, the merge values;
// pair: a field that must be filled in together with this one (a holiday row's day and hours).
// all: every active trader who confirmed their email address (users.verified)
const AUDIENCES = { open: 'Traders With a Live Account', funded: 'Traders With a Live Funded Account', all: 'All Traders With a Confirmed Email' };
const ANNOUNCE = {
  outage: { aud: ['open', 'funded', 'all'], plat: { k: 'platform', label: 'Platform With the Issue', filter: true }, link: '/status', f: [
    { k: 'message', label: 'What Is Happening', type: 'textarea', max: 600, req: true, hint: 'Shown in a warning box. Say what is affected and whether any account will be closed because of it.' }] },
  holiday: { aud: ['all', 'open', 'funded'], plat: null, link: '/app', f: [
    { k: 'holiday', label: 'Holiday', max: 60, req: true, ph: 'Thanksgiving' },
    { k: 'day1', label: 'First Day', max: 40, req: true, ph: 'Thu, Nov 26' }, { k: 'hours1', label: 'Hours on the First Day', max: 60, req: true, ph: 'Closed' },
    { k: 'day2', label: 'Second Day', max: 40, ph: 'Fri, Nov 27', pair: 'hours2' }, { k: 'hours2', label: 'Hours on the Second Day', max: 60, ph: 'Early close, 1:00 PM ET', pair: 'day2' },
    { k: 'day3', label: 'Third Day', max: 40, pair: 'hours3' }, { k: 'hours3', label: 'Hours on the Third Day', max: 60, pair: 'day3' },
    { k: 'note', label: 'Extra Note', type: 'textarea', max: 400, hint: 'Optional. A line about trading days is always included.' }] },
  platswitch: { aud: ['open', 'funded'], plat: { k: 'old_platform', label: 'Moving From', filter: true }, link: '/app', f: [
    { k: 'platform', label: 'Moving To', type: 'platform', req: true },
    { k: 'when', label: 'When', max: 80, req: true, ph: 'Mon, Dec 7 before the open' },
    { k: 'message', label: 'What Traders Need to Do', type: 'textarea', max: 600, hint: 'Optional. For example, where to find their new login.' }] }
};
// Who an announcement goes to: active traders (never demo traders), with the live accounts that put them in the audience
async function announceTo(key, aud, plat) {
  const A = ANNOUNCE[key]; const p = []; let acc = "a.user_id=u.id AND a.phase IN ('active','review')" + (aud === 'funded' ? " AND a.kind='funded'" : '');
  if (A.plat && A.plat.filter && plat) { p.push(plat); acc += ` AND a.platform=$${p.length}`; }
  return db.all(`SELECT u.id, u.email, u.first, COALESCE(u.settings->>'nEmail','true') = 'false' AS off, ARRAY(SELECT a.id FROM accounts a WHERE ${acc} ORDER BY a.id) AS accts
    FROM users u WHERE u.role='trader' AND u.status='active' AND lower(u.email) NOT LIKE '%.fundedsky.test'${aud === 'all' ? ' AND u.verified = true' : ` AND EXISTS (SELECT 1 FROM accounts a WHERE ${acc})`} ORDER BY u.id`, p);
}
// The merge values for one trader. v: the checked values from staff.
function announceVars(key, v, u) {
  const base = require('./auth').BASE(); const out = Object.assign({ first_name: u.first, url: base + ANNOUNCE[key].link }, v);
  if (key === 'outage') { const m = String(v.message || '').replace(/\s+/g, ' ').trim(); out.preview = m.length > 90 ? m.slice(0, 90).replace(/\s+\S*$/, '') + '…' : m; }
  if (key === 'platswitch') { const a = u.accts || []; out.account = a.join(', '); out.acct_label = a.length === 1 ? 'Account' : 'Accounts'; out.acct_subj = a.length === 1 ? a[0] + ' is' : a.length + ' of your accounts are'; out.acct_head = a.length === 1 ? 'Your account is moving' : 'Your accounts are moving'; }
  return out;
}
// Sends to everyone in the list, one at a time. Returns how many were queued to the outbox and how many their settings skipped.
async function announceSend(key, v, list) {
  let queued = 0, skipped = 0, failed = 0;
  for (const u of list) {
    try { const id = await sendT(key, u.email, announceVars(key, v, u), { uid: u.id }); if (id) queued++; else skipped++; } catch (e) { failed++; console.error('announce', key, u.id, e.message); }
  }
  return { queued, skipped, failed };
}
// Fire-and-forget templated email to a user by id.
function t(key, userId, vars = {}, opt) {
  setImmediate(async () => {
    try { const u = await db.one('SELECT email, first FROM users WHERE id=$1', [userId]); if (!u || /\.fundedsky\.test$/i.test(u.email)) return; await sendT(key, u.email, Object.assign({ first_name: u.first }, vars), Object.assign({ uid: userId }, opt || {})); } catch (e) { console.error('mail.t', key, e.message); }
  });
}
// Plain send (kept for staff-written messages). Pass a template key to use a design instead.
async function send(to, subject, body, template = '') { return deliver({ to, subject, body, template }); }
// Resend webhook (Svix-signed): delivered, opened, clicked, bounced, complained. Bounces and spam reports go on the suppression list.
async function hook(req, res) {
  const c = await I.cfg('resend').catch(() => null); const secret = c && c.webhookSecret; const body = req.body.toString('utf8');
  const id = req.get('svix-id'), ts = req.get('svix-timestamp'), sig = req.get('svix-signature') || '';
  if (!secret) { res.status(400).json({ error: 'Add the webhook signing secret in Settings > Integrations > Resend.' }); return; }
  const want = require('crypto').createHmac('sha256', Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64')).update(`${id}.${ts}.${body}`).digest('base64');
  if (!sig.split(' ').some((x) => x.split(',')[1] === want) || Math.abs(Date.now() / 1000 - +ts) > 600) { res.status(401).end(); return; }
  const ev = JSON.parse(body); const kind = String(ev.type || '').replace('email.', ''); const d = ev.data || {};
  await db.q('INSERT INTO webhook_log(provider,event,ok,detail) VALUES($1,$2,$3,$4)', ['resend', ev.type, true, JSON.stringify({ email_id: d.email_id })]).catch(() => {});
  const map = { delivered: 'delivered', opened: 'opened', clicked: 'clicked', bounced: 'bounced', complained: 'complaint', delivery_delayed: null, sent: null };
  const st = map[kind];
  if (d.email_id) {
    const row = await db.one('SELECT id, status, to_email FROM outbox WHERE ext_id=$1', [d.email_id]);
    if (row) {
      const rank = { queued: 0, logged: 0, sent: 1, delivered: 2, opened: 3, clicked: 4, bounced: 5, complaint: 5, failed: 5 };
      const next = st && (rank[st] || 0) >= (rank[row.status] || 0) ? st : row.status;
      await db.q("UPDATE outbox SET status=$2, events = events || $3::jsonb WHERE id=$1", [row.id, next, JSON.stringify([{ k: kind, at: ev.created_at || new Date().toISOString(), link: d.click && d.click.link, why: d.bounce && d.bounce.message }])]);
      if (kind === 'bounced' || kind === 'complained') {
        const cur = (await kv('store.emails.supp')) || [];
        if (!cur.some((x) => String(x.a).toLowerCase() === row.to_email.toLowerCase())) { cur.unshift({ a: row.to_email, k: kind === 'bounced' ? 'Bounced' : 'Complained', why: kind === 'bounced' ? ((d.bounce && d.bounce.message) || 'Bounced') : 'Marked as spam', at: new Date().toISOString() }); await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', ['store.emails.supp', JSON.stringify(cur.slice(0, 5000))]); }
      }
    }
  }
  res.json({ ok: true });
}
module.exports = { retryFailed, deliverRaw: deliver, message, replyTo, hook, send, sendT, plainHtml, t, render, asDark, familyOf, cfg, company, text, sample, tplOf, DEFS, boardDefs, AUDIENCES, ANNOUNCE, announceTo, announceVars, announceSend, unsubLink, unsubCheck, unsubSecret, releaseHeld, quietNow };
