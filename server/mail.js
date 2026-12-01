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
// Which header an email gets: its flow's kind, with a few emails that need a different emblem or colour
const KIND_OF_FLOW = { signup: 'welcome', orders: 'receipt', abandon: 'checkout', progress: 'evaluation', breach: 'closed', funded: 'funded', payouts: 'payouts', billing: 'billing', security: 'security', rules: 'rules', platforms: 'platforms', affiliates: 'affiliates', support: 'support', marketing: 'news', competitions: 'competitions' };
const KIND_OF_MAIL = { confirm: 'security', ready: 'evaluation', firstday: 'evaluation', payfail: 'payissue', cardfail: 'billwarn', refund: 'receipt', dailywarn: 'risk', ddwarn: 'risk', consistency: 'risk', inactive2: 'risk', resetoffer: 'evaluation', winback: 'evaluation', resetdone: 'receipt', passed: 'milestone', certificate: 'milestone', kyc: 'verify', kycok: 'verify', kycmore: 'verify', kycno: 'verify', fbreach: 'closed', paycert: 'milestone', payhold: 'payissue', paydeny: 'payissue', renewfail1: 'billwarn', renewfail2: 'billwarn', renewpause: 'billwarn', cardexp: 'billwarn', renewok: 'receipt', newlogin: 'login', review: 'risk', strategy: 'risk', suspended: 'closed', acctclosed: 'closed', banned: 'closed', news: 'risk', outage: 'risk' };
const KIND_LABEL = { security: 'Security', login: 'Security', welcome: 'Welcome', receipt: 'Receipt', billing: 'Billing', billwarn: 'Billing', checkout: 'Checkout', evaluation: 'Evaluation', risk: 'Risk Alert', closed: 'Account Closed', funded: 'Funded', milestone: 'Milestone', verify: 'Verification', payouts: 'Payouts', payissue: 'Payouts', rules: 'Rules', platforms: 'Platforms', affiliates: 'Affiliates', support: 'Support', news: 'News', competitions: 'Competitions' };
const kindOf = (e) => KIND_OF_MAIL[e.id] || KIND_OF_FLOW[e.flow] || (e.mk ? 'news' : 'welcome');
// Email layout: a light page that dark-mode mail apps switch to dark (the classes below), a header image for the kind of email,
// then the email's own parts. Everything is inline-styled tables so Gmail and Outlook draw it the same.
function render(e, vars, brand) {
  const f = (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : ''));
  const fe = (t) => esc(f(t));
  const C = { page: '#F2F4F7', card: '#FFFFFF', ink: '#101216', soft: '#2B2E34', mu: '#5E636C', ln: '#E4E7EB', panel: '#F6F7F9', acc: '#0F66BA', ok: '#0A7245' };
  const font = "font-family:'Mona Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const mono = "font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
  const base = require('./auth').BASE();
  const kind = kindOf(e); const label = KIND_LABEL[kind] || 'FundedSky';
  const rows = (e.r || []).map(([k, v]) => [f(k), f(v).trim()]).filter(([, v]) => v);
  const paras = [].concat(e.b || []).filter((p) => f(p).trim());
  const P = (html) => `<p class="x-soft" style="margin:0 0 16px;font-size:15.5px;line-height:1.65;color:${C.soft}">${html}</p>`;
  // e.ld (campaigns): only https links to fundedsky.com and its subdomains become links; any other address stays plain text
  const linkify = (s) => s.replace(/\n/g, '<br>').replace(/https?:\/\/(?:[^\s<&"]|&amp;)*[^\s<&".,)]/g, (u) => (e.ld && !/^https:\/\/([a-z0-9-]+\.)*fundedsky\.com([/?#]|$)/i.test(u) ? u : `<a href="${u}" style="color:${C.acc}">${u}</a>`));
  // an alert (warning or problem) as a callout with a round mark
  const al = e.al ? (() => { const bad = e.al[0] === 'bad'; const tone = bad ? ['#FDF0F1', '#F3C4CA', '#C02A3B'] : ['#FFF7EA', '#F2D9A9', '#C27C0E'];
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="x-${bad ? 'bad' : 'warn'}" style="margin:2px 0 18px;border-radius:12px;background:${tone[0]};border:1px solid ${tone[1]};border-collapse:separate"><tr><td width="46" valign="top" style="padding:16px 0 16px 16px"><div style="width:28px;height:28px;line-height:28px;border-radius:14px;background:${tone[2]};color:#fff;text-align:center;font-weight:700;font-size:16px">!</div></td><td class="x-ink" style="padding:16px 18px 16px 8px;font-size:14.5px;line-height:1.6;color:${C.ink}">${fe(e.al[1])}</td></tr></table>`; })() : '';
  // a short code: one box per character; anything longer stays one box
  const code = e.c ? (() => { const c = f(e.c).trim(); if (/^[A-Za-z0-9]{4,8}$/.test(c)) return `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:6px auto 8px;border-collapse:separate;border-spacing:7px 0"><tr>${c.split('').map((d) => `<td class="x-panel x-ink" width="48" height="60" align="center" style="width:48px;height:60px;border-radius:10px;background:${C.panel};border:1px solid ${C.ln};${mono};font-size:28px;font-weight:600;color:${C.ink}">${esc(d)}</td>`).join('')}</tr></table>${e.id === 'confirm' ? `<p class="x-mu" style="margin:0 0 22px;text-align:center;font-size:13px;color:${C.mu}">Expires in 30 minutes</p>` : '<div style="height:18px"></div>'}`;
    return `<div class="x-panel x-ink" style="margin:4px 0 20px;padding:18px;border-radius:12px;background:${C.panel};border:1px solid ${C.ln};text-align:center;${mono};font-size:22px;font-weight:600;letter-spacing:.08em;color:${C.ink}">${esc(c)}</div>`; })() : '';
  // progress toward a number (the profit target)
  const pg = e.pg ? (() => { const [l, v, m, cap] = e.pg; const pct = Math.max(0, Math.min(100, (+f(v) || 0) / (+f(m) || 1) * 100));
    return `<div class="x-panel" style="margin:2px 0 20px;padding:20px 22px;border-radius:14px;background:${C.panel};border:1px solid ${C.ln}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="x-mu" style="font-size:13px;color:${C.mu}">${fe(l)}</td><td align="right" class="x-acc" style="font-size:13px;font-weight:600;color:${C.acc}">${pct.toFixed(0)}%</td></tr></table>
<div class="x-ink" style="margin:8px 0 14px;font-size:26px;line-height:1.15;font-weight:600;letter-spacing:-.02em;color:${C.ink}">${fe(cap)}</div>
<div class="x-track" style="height:10px;border-radius:5px;background:${C.ln};overflow:hidden"><div style="height:10px;width:${pct.toFixed(0)}%;border-radius:5px;background:#4C9BE8;background-image:linear-gradient(90deg,#4C9BE8,#7CC4FF)"></div></div></div>`; })() : '';
  // facts: login details in a dark card, everything else as a statement with the total stressed
  const creds = rows.some(([k]) => /^(username|password|server|login)$/i.test(k));
  const facts = !rows.length ? '' : creds
    ? `<div style="margin:2px 0 22px;border-radius:14px;background:#0B0F17;padding:12px 20px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.map(([k, v]) => `<tr><td style="padding:8px 0;font-size:13.5px;color:#8C96A6">${esc(k)}</td><td align="right" style="padding:8px 0;${mono};font-size:14px;font-weight:500;color:#E6EAF0">${esc(v)}</td></tr>`).join('')}</table></div>`
    : (() => { const ti = rows.findIndex(([k]) => /^total/i.test(k));
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="x-line" style="margin:2px 0 22px;border:1px solid ${C.ln};border-radius:14px;border-collapse:separate;overflow:hidden">${rows.map(([k, v], i) => { const tot = i === ti; const bd = i < rows.length - 1 ? `border-bottom:1px solid ${C.ln};` : '';
        return `<tr><td class="x-${tot ? 'ink' : 'mu'} x-line" style="padding:${tot ? 16 : 13}px 20px;${bd}font-size:14.5px;${tot ? 'font-weight:650;' : ''}color:${tot ? C.ink : C.mu}">${esc(k)}</td><td align="right" class="x-ink x-line" style="padding:${tot ? 16 : 13}px 20px;${bd}font-size:${tot ? 19 : 14.5}px;font-weight:${tot ? 650 : 600};color:${C.ink}">${esc(v)}</td></tr>`; }).join('')}</table>`; })();
  const steps = (e.st || []).filter(([t]) => f(t).trim()); // a step whose title fills to nothing is left out (an optional step, like the activation fee)
  const stepsH = steps.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px">${steps.map(([t, d], i) => `<tr><td width="44" valign="top" style="padding:0 0 18px"><div class="x-stepn" style="width:28px;height:28px;line-height:28px;border-radius:14px;background:${C.ink};color:#fff;text-align:center;font-size:13px;font-weight:600">${i + 1}</div></td><td valign="top" style="padding:3px 0 18px"><div class="x-ink" style="font-size:15px;font-weight:600;color:${C.ink}">${fe(t)}</div><div class="x-mu" style="margin-top:3px;font-size:14px;line-height:1.55;color:${C.mu}">${fe(d)}</div></td></tr>`).join('')}</table>` : '';
  // an offer block (campaigns): a panel with a title, a line of text and the promo code, each optional
  const ob = e.ob ? (() => { const [t, d, cd] = e.ob.map((x) => f(x).trim()); if (!t && !d && !cd) return '';
    return `<div class="x-panel" style="margin:2px 0 22px;padding:20px 22px;border-radius:14px;background:${C.panel};border:1px solid ${C.ln}">${t ? `<div class="x-ink" style="font-size:19px;line-height:1.3;font-weight:650;letter-spacing:-.01em;color:${C.ink}">${esc(t)}</div>` : ''}${d ? `<div class="x-soft" style="margin-top:${t ? 6 : 0}px;font-size:14.5px;line-height:1.6;color:${C.soft}">${esc(d)}</div>` : ''}${cd ? `<div style="margin-top:${t || d ? 14 : 0}px"><span class="x-mu" style="font-size:12.5px;color:${C.mu};margin-right:8px">Code</span><span class="x-card x-ink" style="display:inline-block;padding:6px 12px;border-radius:8px;background:${C.card};border:1px dashed ${C.ln};${mono};font-size:16px;font-weight:600;letter-spacing:.06em;color:${C.ink}">${esc(cd)}</span></div>` : ''}</div>`; })() : '';
  const url = vars.url || '';
  const cta = e.cta ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 6px"><tr><td class="x-btn" style="border-radius:10px;background:${C.ink}"><a href="${esc(url)}" class="x-btnt" style="display:inline-block;padding:0 26px;line-height:50px;font-size:15px;font-weight:650;color:#FFFFFF;text-decoration:none;border-radius:10px">${fe(e.cta)}</a></td></tr></table>` : '';
  const support = brand.support && !/^\[/.test(brand.support) ? brand.support : 'support@fundedsky.com';
  const flink = (href, t) => `<a href="${esc(href)}" class="x-soft" style="color:${C.soft};text-decoration:none;font-weight:600">${t}</a>`;
  const css = `:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (prefers-color-scheme:dark){.x-page{background:#08080A!important}.x-card{background:#111113!important;border-color:#26262A!important}.x-ink{color:#F4F2F1!important}.x-soft{color:#D4CFCD!important}.x-mu{color:#9C9693!important}.x-acc{color:#7CC4FF!important}.x-panel{background:#18181A!important;border-color:#26262A!important}.x-line{border-color:#26262A!important}.x-track{background:#26262A!important}.x-warn{background:#1E1A12!important;border-color:#5C4A22!important}.x-bad{background:#211315!important;border-color:#5E2A31!important}.x-btn{background:#F4F2F1!important}.x-btnt{color:#08080A!important}.x-stepn{background:#F4F2F1!important;color:#08080A!important}.x-rule{border-color:#26262A!important}}
[data-ogsc] .x-ink{color:#F4F2F1!important}[data-ogsc] .x-soft{color:#D4CFCD!important}[data-ogsc] .x-mu{color:#9C9693!important}
@media (max-width:620px){.x-pad{padding-left:24px!important;padding-right:24px!important}.x-h1{font-size:24px!important}}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${fe(e.s)}</title><style>${css}</style></head><body class="x-page" style="margin:0;padding:0;background:${C.page};${font}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${fe(e.p)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="x-page" style="background:${C.page}"><tr><td align="center" style="padding:28px 12px 36px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td class="x-card" style="background:${C.card};border:1px solid ${C.ln};border-radius:16px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td bgcolor="#0A1426" style="background:#0A1426;border-radius:15px 15px 0 0;line-height:0;font-size:0"><img src="${esc(base)}/static/mail/mailh-${kind}.jpg" width="600" alt="FundedSky · ${esc(label)}" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:15px 15px 0 0;color:#F4F2F1;font-size:16px;line-height:1.4"></td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="x-pad" style="padding:34px 40px 8px">
<h1 class="x-ink x-h1" style="margin:0 0 14px;font-size:28px;line-height:1.18;font-weight:650;letter-spacing:-.02em;color:${C.ink}">${fe(e.h)}${e.a ? ' ' + fe(e.a) : ''}</h1>
${al}${paras.map((p) => P(linkify(fe(p)))).join('')}${code}${pg}${facts}${stepsH}${ob}${cta}
${e.n2 ? `<p class="x-mu" style="margin:18px 0 0;font-size:13px;line-height:1.55;color:${C.mu}">${fe(e.n2)}</p>` : ''}
<div class="x-rule" style="margin:30px 0 0;padding:22px 0 28px;border-top:1px solid ${C.ln}"><div class="x-soft" style="font-size:14.5px;color:${C.soft}">The FundedSky team</div><div class="x-mu" style="margin-top:4px;font-size:13.5px;line-height:1.55;color:${C.mu}">Questions? Write to <a href="mailto:${esc(support)}" class="x-acc" style="color:${C.acc};text-decoration:none;font-weight:600">${esc(support)}</a> or chat with us from your dashboard.</div></div>
</td></tr></table>
</td></tr>
<tr><td align="center" class="x-mu" style="padding:26px 12px 0;font-size:12px;line-height:1.6;color:${C.mu}">
<div style="margin-bottom:12px"><span class="x-soft" style="font-weight:700;font-size:15px;letter-spacing:-.045em;color:${C.soft}">fundedsky</span> <span style="background:#7CC4FF;color:#08080A;font-weight:650;font-size:15px;letter-spacing:-.45px;padding:1px 4px 2px;border-radius:4px;line-height:1">futures</span></div>
<div style="margin-bottom:10px">${flink(base + '/app', 'Dashboard')} &nbsp;·&nbsp; ${flink(base + '/rules', 'Rules')} &nbsp;·&nbsp; ${flink(base + '/faq', 'FAQ')} &nbsp;·&nbsp; ${flink('mailto:' + support, 'Support')}</div>
<div style="margin-bottom:6px">${e.mk ? `You're getting this because you opted in to offers. <a href="${esc(vars.unsub || '')}" class="x-mu" style="color:${C.mu}">Unsubscribe</a>${vars.prefs ? ` · <a href="${esc(vars.prefs)}" class="x-mu" style="color:${C.mu}">Email preferences</a>` : ''}` : "You're getting this because you have a FundedSky account. Account emails can't be turned off."}</div>
<div style="margin-bottom:6px">${[brand.name || 'FundedSky', brand.address].filter((x) => x && !/^\[/.test(x)).map(esc).join(' · ')}</div><div>${esc(brand.legal)}</div>
</td></tr></table>
</td></tr></table></body></html>`;
}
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
// and its links are clickable. kind picks the header (staffinvite: Security, anything else: Support).
function plainHtml(subject, body, kind, brand) {
  const parts = String(body == null ? '' : body).replace(/\r\n?/g, '\n').split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);
  const vars = { subject: String(subject == null ? '' : subject) }; parts.forEach((x, i) => { vars['p' + i] = x; });
  return render({ id: '', s: '{subject}', h: '{subject}', b: parts.map((x, i) => '{p' + i + '}'), flow: kind === 'staffinvite' ? 'security' : 'support' }, vars, brand || BRAND0);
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
module.exports = { retryFailed, deliverRaw: deliver, message, replyTo, hook, send, sendT, plainHtml, t, render, cfg, company, text, sample, tplOf, DEFS, boardDefs, AUDIENCES, ANNOUNCE, announceTo, announceVars, announceSend, unsubLink, unsubCheck, unsubSecret, releaseHeld, quietNow };
