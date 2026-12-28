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
  const [tpl, state, rules, brand] = await Promise.all(['tpl', 'state', 'rules', 'brand'].map((k) => kv('store.emails.' + k)));
  const co = await company();
  // Company Details fill the footer; a value typed in the Emails board's Brand and Footer wins when it differs from the default
  const b1 = Object.assign({}, brand || {}); ['address', 'support', 'legal'].forEach((k) => { if (!b1[k] || !String(b1[k]).trim() || b1[k] === BRAND0[k]) delete b1[k]; });
  return { tpl: tpl || {}, state: state || {}, rules: Object.assign({}, RULES0, rules || {}), brand: Object.assign({}, BRAND0, { name: co.legal || co.brand, address: co.address, support: co.support }, b1) };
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
  // an email marked off in emaildefs.json (the daily summary) stays off until it is turned on on the board (state.on[key] === true)
  const sw = (st.on || {})[key]; const dflt = !(DEFS.E[key] && DEFS.E[key].off);
  e.flow = flow.id; e.on = e.req || ((sw === true || (sw !== false && dflt)) && !(st.paused || {})[flow.id]);
  return e;
}
// ---------- email design: "H · Launch" ----------
// Light only, a white page, everything centred, like a product reveal. Under the logo: a small label in the email's tone, then a huge
// two-tone Title Case headline (the first line near-black, the second in the tone: brand blue, green for milestones, amber for a
// warning, a calm grey for an account decision) and the lead sentence. Then one polished object rendered on white for the email's
// moment (HERO_OF below), up to three big figures in a row (STATS: merge values only, never made up), one quiet grey tile with the
// detail (a limit bar, steps, the code, the offer, the rows; receipts keep every row), the near-black button, sign-off and footer.
// Every email belongs to a family; the family picks the tone and the default object, and HERO_OF picks the object by topic first:
//   receipts: a receipt slip (with a blue check seal once the thing is done); updates: each one by topic in HERO_OF (support chat
//   bubbles, the identity card, the trader card for an account, a calendar for market hours, ...); milestones (green): trophy,
//   funded card, payout slip, coin stack, framed certificate; alerts by level: a blue dial for a heads-up, an amber dial for a
//   warning, a calm hourglass for a decision (no figures), unless the topic has its own object (a review, the identity check);
//   security: a smaller padlock, no figures; offers: a pearl gift card when there is an offer (the percent stays live text, never
//   in the image), else by topic (the trader card, the newspaper); competitions: a medal (gold only for 1st, silver 2nd, bronze
//   3rd, plain otherwise); staff-written messages: no object. Anything not covered gets the sealed envelope, never an unrelated object.
// The objects (web/runtime/mail/h, drawn by tools/mail/hart.py, served from /static/mail/h/) carry no numbers and sit in a white
// cell; blocked, the cell shows a light tint with the alt text and the email reads the same. Inline-styled tables, 600px wide;
// Outlook (Word) gets a fixed 600px ghost table.
const FAMILIES = {
  receipts: ['order', 'refund', 'resetdone', 'actfee', 'renewsoon', 'renewok', 'subcancel', 'cardexp', 'cardfail', 'renewfail1', 'renewfail2', 'renewpause', 'payreq', 'payok', 'payretry', 'payfail', 'risesetup', 'taxform', 'commission', 'affstatement', 'affpaid'],
  updates: ['welcome', 'ready', 'firstday', 'halfway', 'target', 'inactive1', 'agreement', 'agreeremind', 'actremind', 'kyc', 'kycmore', 'kycok', 'holiday', 'platswitch', 'maint', 'ticket', 'reply', 'closed', 'notice', 'appeal', 'appealdec', 'affapplied', 'unlocked', 'reinstated', 'dayclose', 'unpaused', 'ruleschg'],
  milestones: ['passed', 'phase2', 'funded', 'certificate', 'eligible', 'paysent', 'paycert', 'affok'],
  alerts: ['dailywarn', 'ddwarn', 'consistency', 'inactive2', 'news', 'outage', 'review', 'strategy', 'payhold', 'paydeny', 'kycno', 'breach', 'fbreach', 'acctclosed', 'suspended', 'banned', 'paused'],
  security: ['confirm', 'pwreset', 'pwchanged', 'newlogin', 'twofa', 'twofaoff', 'emailchg', 'delreq', 'export'],
  offers: ['listwelcome', 'firstbuy', 'abandon1', 'abandon2', 'resetoffer', 'winback', 'sale', 'brief', 'product', 'reviewask', 'campaign'],
  competitions: ['compwin', 'compend']
};
const FAMILY_OF = {}; Object.keys(FAMILIES).forEach((fam) => FAMILIES[fam].forEach((k) => { FAMILY_OF[k] = fam; }));
// own keys only, so a key such as constructor or __proto__ never picks up an inherited value
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const familyOf = (e) => (own(FAMILY_OF, e.id) && FAMILY_OF[e.id]) || (e.mk ? 'offers' : 'updates');
// Alerts come in three levels, so a heads-up never looks like a closed account
const ALERT_LEVEL = { news: 'info', outage: 'info', review: 'info', dailywarn: 'warn', ddwarn: 'warn', consistency: 'warn', inactive2: 'warn', strategy: 'warn', payhold: 'warn', paydeny: 'warn', paused: 'warn', kycno: 'closed', breach: 'closed', fbreach: 'closed', acctclosed: 'closed', suspended: 'closed', banned: 'closed' };
const levelOf = (e) => (own(ALERT_LEVEL, e.id) && ALERT_LEVEL[e.id]) || 'warn';
// Design-system light colours (docs/areas/design-system.md). skyTx: the blue for small text on white (#1C84DE is for fields and bars).
// Every small text colour here is 4.5:1 or better on its background; #1C84DE (3.9:1 on white) is used for large bold text only.
const ML = { tx: '#101216', t2: '#2B2E34', mu: '#5E636C', fa: '#646A73', ln: '#E1E4E9', ln2: '#ECEEF2', bg: '#F4F5F7', sky: '#1C84DE', skyL: '#7CC4FF', skyTx: '#1565AD', ok: '#0A7449', wa: '#8F5E00' };
// The tones. line: the headline's second line (large text, 3:1 or better on white); tx: small text (the label, the first figure, step
// numbers, bar captions; 4.5:1 or better); bar / track: the limit bar on the grey tile.
const TONES = {
  blue: { line: ML.sky, tx: ML.skyTx, bar: ML.sky, track: '#D6E6F6' },
  green: { line: ML.ok, tx: ML.ok, bar: ML.ok, track: '#D3E6DC' },
  amber: { line: ML.wa, tx: ML.wa, bar: '#C78A12', track: '#EADFC8' },
  calm: { line: ML.mu, tx: ML.mu, bar: '#8A9099', track: '#E1E4E9' }
};
function toneOf(e, fam) {
  if (fam === 'security' || e.ic === 'security') return 'blue';
  if (fam === 'alerts') return { info: 'blue', warn: 'amber', closed: 'calm' }[levelOf(e)];
  // a callout (a refused card, a payout that came back) moves any other email to the warning or decision tone
  if (e.al) return e.al[0] === 'bad' ? 'calm' : 'amber';
  return fam === 'milestones' ? 'green' : 'blue';
}
// The big figures per email: [value, label], both filled from the send's merge values. A figure shows only when its value holds a
// digit and is at most 12 characters (else the rows and text below still carry it); up to three in a row.
const STATS = {
  order: [['{total}', 'Total Paid'], ['{size}', '{plan}']], refund: [['{amount}', 'Refunded']], resetdone: [['{paid}', 'Paid']], actfee: [['{fee}', 'Activation Fee']], actremind: [['{fee}', 'Activation Fee']],
  cardfail: [['{amount}', 'Not Charged']], payreq: [['{amount}', 'Requested']], payok: [['{amount}', 'Approved']], payretry: [['{amount}', 'Being Sent Again']],
  payfail: [['{amount}', 'Came Back']], commission: [['{amount}', 'You Earned']], affstatement: [['{owed}', 'Owed to You']], affpaid: [['{amount}', 'On Its Way']],
  ready: [['{size}', '{acct_kind} Account']], halfway: [['{profit}', 'Profit So Far'], ['{target}', 'Profit Target']],
  target: [['{days}', 'More Day{days_s} to Trade'], ['{days_n}', 'Trading Days So Far']], inactive1: [['{idle_for}', 'Without a Trade'], ['{idle_in}', 'Before It Closes']],
  agreement: [['{split}', 'Profit Split']],
  phase2: [['{target}', 'Phase 2 Target'], ['{target_pct}', 'Of the Account']], passed: [['{size}', 'Evaluation Passed']], funded: [['{split}', 'Profit Split']], eligible: [['{amount}', 'Available'], ['{split}', 'Your Split']],
  paysent: [['{amount}', 'Sent to You']], paycert: [['{amount}', 'Payout Sent']], affok: [['{commission}', 'Commission'], ['{discount}', 'Trader Discount']],
  dailywarn: [['{left}', 'Left Before the Limit'], ['{lost}', 'Lost Today'], ['{limit}', 'Daily Loss Limit']], ddwarn: [['{left}', 'Left Before Your Floor'], ['{balance}', 'Balance'], ['{floor}', 'Your Floor']],
  consistency: [['{share_n}%', 'From Your Best Day'], ['{limit}', 'Most Allowed']], inactive2: [['{idle_in}', 'Until It Closes'], ['{close_date}', 'Closing Date']],
  payhold: [['{amount}', 'On Hold']], paydeny: [['{returned}', 'Back in Your Balance']],
  abandon1: [['{pct}', 'Off With Your Code'], ['{hours}', 'Hours to Use It']], abandon2: [['{pct}', 'Off With Your Code']], resetoffer: [['{price}', 'To Start Again']],
  compwin: [['{place}', '{competition}']], dayclose: [['{day_pnl}', 'Day Result'], ['{balance}', 'Balance']]
};
// The object per email (web/runtime/mail/h/<name>.jpg, 1200px wide for the 600px slot). None carries a number. Each object stands for
// one topic, so an email never shows something unrelated (docs/plans/email-art-audit.md):
//   card: a trading account (ready, reinstated, choosing or resetting one); chat: support tickets; envelope: a message from the team;
//   key: getting in (welcome, unlocked); idcard: the identity check; clipboard: paperwork to read, fill in or sign; target: the profit
//   target; screen: the trading platforms; link: the affiliate program; newspaper: briefs and news; magnifier: something under review;
//   rating: asking for a review; calendar, clock: market hours, maintenance.
// Every email that is not a receipt, a security email, an alert, an offer or a competition is listed here; tools/qa/mail_hero.test.js
// fails when one is not.
const HERO_OF = {
  welcome: 'key', ready: 'card', firstday: 'clipboard', halfway: 'target', target: 'target', inactive1: 'hourglass', agreement: 'clipboard', agreeremind: 'clipboard', actremind: 'clipboard',
  kyc: 'idcard', kycmore: 'idcard', kycok: 'idcard-ok', kycno: 'idcard', holiday: 'calendar', news: 'calendar', platswitch: 'screen', outage: 'screen', maint: 'clock',
  ticket: 'chat', reply: 'chat', closed: 'chat', notice: 'envelope', appeal: 'hourglass', appealdec: 'envelope', unlocked: 'key', suspended: 'padlock', reinstated: 'card',
  review: 'magnifier', payhold: 'magnifier', paydeny: 'receipt-plain', risesetup: 'clipboard', taxform: 'clipboard', affpaid: 'payslip',
  affapplied: 'link', affok: 'link', passed: 'trophy', phase2: 'trophy', funded: 'card-funded', paysent: 'payslip', paycert: 'certificate', certificate: 'certificate', eligible: 'coins',
  firstbuy: 'card', resetoffer: 'card', winback: 'target', brief: 'newspaper', product: 'newspaper', reviewask: 'rating',
  dayclose: 'calendar', paused: 'hourglass', unpaused: 'key', ruleschg: 'clipboard'
};
// receipts for something done (the slip gets the blue check seal); the rest (a fee to pay, a card that failed) show the plain slip
const RECEIPT_DONE = new Set(['order', 'refund', 'resetdone', 'renewok', 'payreq', 'payok', 'commission', 'affstatement', 'affpaid', 'subcancel']);
// Competition medals by place: gold only ever for 1st, silver 2nd, bronze 3rd; 4th and lower (or no place) a plain medal
const medalOf = (place) => ({ 1: 'medal-gold', 2: 'medal-silver', 3: 'medal-bronze' }[parseInt(place, 10)] || 'medal');
function heroOf(e, fam, vars) {
  if (e.left) return '';
  if (e.id === 'compwin') return medalOf(String(vars.place || '').trim());
  // a campaign's picture is picked by campaigns.artOf (by occasion, or the one chosen on the campaign)
  if (e.id === 'campaign' && e.art && own(HERO_ALT, e.art)) return e.art;
  if (own(HERO_OF, e.id)) return HERO_OF[e.id];
  if (fam === 'security' || e.ic === 'security') return 'padlock';
  if (fam === 'receipts') return RECEIPT_DONE.has(e.id) && !e.al ? 'receipt' : 'receipt-plain';
  if (fam === 'alerts') return { info: 'dial-blue', warn: 'dial-amber', closed: 'hourglass' }[levelOf(e)];
  // the gift card only with an offer: a campaign with a promo or an offer block, any other marketing email whose template carries a
  // code or a percent; marketing that is only news (a campaign without a promo, an email added on the board) shows the newspaper
  if (fam === 'offers') return (e.id === 'campaign' ? String(vars.pct || '').trim() || e.ob : /\{(pct|code)\}/.test(JSON.stringify(e))) ? 'gift' : 'newspaper';
  if (fam === 'competitions') return 'medal';
  // anything else (an email added on the board, a new template not yet in HERO_OF): the sealed envelope, which fits any message
  return 'envelope';
}
const HERO_ALT = { receipt: 'A paper receipt with a blue check seal', 'receipt-plain': 'A paper receipt', card: 'A blue FundedSky trader card', 'card-funded': 'A blue FundedSky trader card marked Funded', calendar: 'A desk calendar with one day marked', clock: 'A silver desk clock', trophy: 'A gold trophy', payslip: 'A payout slip with a green sent seal', coins: 'Stacks of silver coins', certificate: 'A framed certificate', 'dial-amber': 'A gauge with its needle in the amber zone', 'dial-blue': 'A blue gauge', hourglass: 'A glass hourglass', padlock: 'A blue padlock', gift: 'A pearl gift card with a blue ribbon', 'medal-gold': 'A gold medal', 'medal-silver': 'A silver medal', 'medal-bronze': 'A bronze medal', medal: 'A medal',
  chat: 'Two chat bubbles, one from the FundedSky team', envelope: 'A sealed FundedSky envelope', key: 'A key with a blue bow and a FundedSky tag', idcard: 'An identity card', 'idcard-ok': 'An identity card with a blue check seal', clipboard: 'A clipboard with a checklist and a pen', target: 'A target with a dart in the middle', screen: 'A trading screen with a candle chart', link: 'Two linked chain links', newspaper: 'A folded FundedSky newspaper', magnifier: 'A magnifying glass over a page', rating: 'A review card with five blue stars',
  // sale occasions (campaigns.artOf; tools/mail/hart_occ_*.py)
  ornament: 'A glossy blue Christmas bauble with a smaller pearl one and a sprig of fir', champagne: 'Two champagne flutes clinking, with blue and silver confetti',
  dove: 'A white dove in flight carrying an olive branch', heart: 'A glossy red heart with a smaller pearl-pink heart', rosette: 'A red, white and blue ribbon rosette with a white star',
  clover: 'A glossy green four-leaf clover', flag: 'A waving American flag on a silver pole', juneteenth: 'A round silver medallion with a white star, blue above and red below',
  fireworks: 'Red, silver and blue fireworks bursting', beachball: 'A glossy blue, white and coral beach ball with sunglasses', apple: 'A red apple with a leaf on a stack of books',
  hardhat: 'A blue hard hat with a silver wrench', compass: 'A silver and blue compass', pumpkin: 'A glossy orange pumpkin with a green stem and curly vine',
  flagfold: 'A folded American flag resting on a pearl base', bag: 'A black FundedSky shopping bag with a small pearl tag', laptop: 'A silver laptop showing a shopping cart on a blue screen',
  tag: 'A pearl FundedSky price tag with a blue string', stopwatch: 'A silver stopwatch with a blue ring',
  // monthly sales (tools/mail/hart_occ_f.py)
  jan: 'A silver FundedSky price tag with a small tag behind it', jan48: 'A silver stopwatch with a cool-grey ring',
  feb: 'A rose-pink FundedSky gift card with a bow', feb48: 'A silver stopwatch with a rose-pink ring',
  mar: 'A fresh green FundedSky trader card on a pearl card', mar48: 'A silver stopwatch with a fresh green ring',
  apr: 'A spring-green FundedSky price tag with a small tag behind it', apr48: 'A silver stopwatch with a spring-green ring',
  may: 'A lilac FundedSky gift card with a bow', may48: 'A silver stopwatch with a lilac ring',
  jun: 'A coral FundedSky trader card on a pearl card', jun48: 'A silver stopwatch with a coral ring',
  jul: 'A brand-blue FundedSky price tag with a small tag behind it', jul48: 'A silver stopwatch with a brand-blue ring',
  aug: 'A teal FundedSky gift card with a bow', aug48: 'A silver stopwatch with a teal ring',
  sep: 'A terracotta FundedSky trader card on a pearl card', sep48: 'A silver stopwatch with a terracotta ring',
  oct: 'An orange FundedSky price tag with a small tag behind it', oct48: 'A silver stopwatch with an orange ring',
  nov: 'A burgundy FundedSky gift card with a bow', nov48: 'A silver stopwatch with a burgundy ring',
  dec: 'A deep navy FundedSky trader card on a pearl card', dec48: 'A silver stopwatch with a deep navy ring' };
// shown height at 600 wide (the padlock is the smaller security object)
const HERO_H = { padlock: 240 };
// System fonts only (no font links)
const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono','Courier New',monospace";
// Title Case for a merged heading part (a merge value such as {sale_what} arrives lowercase)
// A figure's label once filled: "{acct_kind} Account" reads "Classic 2-Step Evaluation" for a named 2-Step evaluation and "Instant Account"
// for an Instant one (never "... Evaluation Account" or "Account Account"); a plain evaluation stays "Evaluation Account"
const figLabel = (l) => String(l).replace(/^(.*\S) Evaluation Account$/, '$1 Evaluation').replace(/ Account Account$/, ' Account');
const titleCase = (s) => String(s).replace(/\.$/, '').replace(/(^|[\s(\-])([a-z])(\w*)/g, (m, p, a, b) => (/^(a|an|and|of|the|to|in|on|for|or|at|by)$/.test(a + b) ? m : p + a.toUpperCase() + b)).replace(/^\w/, (c) => c.toUpperCase());
// money, codes and ids in the rows use the mono face
const isMono = (v) => /^[−\-+]?\$[\d,.]+[KM]?$|^[A-Z]{2,}[0-9]*-[A-Z0-9-]+$|^#?\d[\d,.]*$|·\s*[−\-]\$/.test(String(v).trim());
// Sizing the headline and figures so they never run past the edge: widths in em of Arial Bold, with about 15% to spare for the wider
// system faces in the stack (Segoe UI, SF, Inter).
const AW = {}; [[" .,;:'’!|ijlI", 0.28], ['ft-()[]/', 0.34], ['r', 0.39], ['z', 0.5], ['0123456789$#acekqsvxyJ?', 0.556], ['+−=<>', 0.584], ['bdghnopquFLTZ', 0.611], ['EPSVXY', 0.667], ['ABCDHKNRU&', 0.722], ['GOQw', 0.778], ['M', 0.833], ['m%', 0.889], ['W', 0.944]].forEach(([cs, w]) => { for (const c of cs) AW[c] = w; });
const emW = (s) => { let n = 0; for (const c of String(s)) n += AW[c] || 0.62; return n || 1; };
// The content is 552px wide on desktop (the headline 520px) and 335px on a 375px phone
const COLW = 520, ROWW = 552, PHONEW = 335;
// The headline: on desktop as large as fits its longest line on one row (but not below 36px, where a line may wrap); on a phone each
// line may wrap once. Never larger than its longest word allows. Returns [desktop, phone] sizes.
function headSize(lines, dMax, pMax) {
  const L = Math.max(...lines.map(emW)); const Wd = Math.max(...lines.join(' ').split(/\s+/).filter(Boolean).map(emW), 1);
  const fit = (w, rows, max, min) => Math.max(20, Math.min(max, Math.floor(w * 0.86 / Wd), Math.max(min, Math.floor(w * rows * 0.85 / L))));
  return [fit(COLW, 1, dMax, 36), fit(PHONEW, 2, pMax, 28)];
}
// A big figure: as large as fits its cell in Arial Bold, and never wider than a phone's column, so it fits where media queries are ignored
const numSize = (v, w, max) => Math.max(22, Math.min(max, Math.floor(Math.min(w, PHONEW) * 0.8 / emW(v))));
// The logo: lowercase wordmark, then the "perps" badge at the same size, #7CC4FF with near-black text
const mailLogo = (size, ink) => `<span style="white-space:nowrap"><span style="${FONT};font-weight:700;font-size:${size}px;line-height:1.2;letter-spacing:-0.045em;color:${ink}">fundedsky</span><span class="e-badge" style="${FONT};display:inline-block;margin-left:${(size * 0.2).toFixed(1)}px;background:#7CC4FF;color:#08080A;font-weight:650;font-size:${size}px;line-height:.94;letter-spacing:-0.03em;padding:.04em .31em .34em .25em;border-radius:.26em;vertical-align:.1em">perps</span></span>`;
// The button: near-black, centred; the cell carries the colour so it still shows where link padding is ignored (Outlook)
const mailButton = (label, url) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto"><tr><td bgcolor="${ML.tx}" style="border-radius:6px;background:${ML.tx}"><a href="${esc(url)}" style="${FONT};display:inline-block;padding:0 28px;line-height:48px;font-size:15px;font-weight:650;color:#FFFFFF;text-decoration:none;border-radius:6px">${esc(label)}</a></td></tr></table>`;
// A limit bar (pct 0-100) with its caption under it (T: the tone)
function mailMeter(pct, cap, T) {
  const w = Math.round(Math.max(2, Math.min(100, pct))); const cell = (c, x, r) => `<td${x}bgcolor="${c}" style="background:${c};height:10px;font-size:0;line-height:0;border-radius:${r}">&nbsp;</td>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate"><tr>${cell(T.bar, w < 100 ? ` width="${w}%" ` : ' ', w < 100 ? '10px 0 0 10px' : '10px')}${w < 100 ? cell(T.track, ' ', '0 10px 10px 0') : ''}</tr></table>
<div style="margin-top:10px;${FONT};font-size:14px;line-height:1.5;font-weight:600;color:${T.tx}">${esc(cap)}</div>`;
}
// The limit bar of an alert, only from numbers the send passed (never made up): today's loss, the drawdown room
function alertMeter(e, vars) {
  const n = (s) => parseFloat(String(s == null ? '' : s).replace(/[^0-9.]/g, ''));
  if (e.id === 'dailywarn' && n(vars.lost) > 0 && n(vars.limit) > 0) return { pct: n(vars.lost) / n(vars.limit) * 100, cap: `${vars.lost} of ${vars.limit} used${vars.left ? ` · ${vars.left} left today` : ''}` };
  if (e.id === 'ddwarn' && n(vars.dd_used) > 0 && n(vars.dd_limit) > 0) return { pct: n(vars.dd_used) / n(vars.dd_limit) * 100, cap: `${vars.dd_used} of ${vars.dd_limit} max loss used${vars.left ? ` · ${vars.left} left` : ''}` };
  return null;
}
// The sale's dates (sale_from, sale_to: fills.saleDates) as one line; '' when the send has none
function saleWhen(vars, long) {
  const fr = String(vars.sale_from || '').trim(); const to = String(vars.sale_to || '').trim();
  return fr && to ? `${long ? 'Sale runs ' : ''}${fr} – ${to}` : to ? `Ends ${to}` : fr ? `Starts ${fr}` : '';
}

// The email as HTML. e: the template (emaildefs.json, with any board edits; e.id its key), vars: the merge values, brand: the footer
// settings from cfg(). The footer is the same on every email: sign-off, links, why they get it (Unsubscribe and Email Preferences on
// marketing), company line and address, legal line.
function render(e, vars, brand) {
  const f = (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : ''));
  const base = require('./auth').BASE();
  const fam = familyOf(e); const tk = toneOf(e, fam); const T = TONES[tk];
  // staff-written messages (plainHtml): the headline and their text, no object or figures
  const staff = !!e.left; const plainHead = fam === 'security' || e.ic === 'security';
  // a heading's merge values in Title Case like the heading around them ("in 3 days" becomes "in 3 Days"); a name stays as typed, and
  // headings staff write (campaigns, staff messages) stay exactly as written. A value glued to the end of a word (the plural "s" of
  // "Day{days_s}") is left as it is, so the heading reads "2 More Days", not "2 More DayS".
  const fh = e.ld || e.left ? f : (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k, at, all) => (vars[k] == null ? '' : (k === 'first_name' || k === 'title' || k === 'competition' || k === 'name' || /\w/.test(all[at - 1] || '')) ? vars[k] : String(vars[k]).replace(/(^|[\s(\-])([a-z])(\w*)/g, (x, p, c, r) => (/^(a|an|and|of|the|to|in|on|for|or|at|by)$/.test(c + r) ? x : p + c.toUpperCase() + r))));
  const h = fh(e.h).trim(); const a = fh(e.a).trim(); const tag = f(e.e).trim();
  const rows = (e.r || []).map(([k, v]) => [f(k), f(v).trim()]).filter(([, v]) => v);
  const creds = rows.some(([k]) => /^(username|password|server|login)$/i.test(k));
  const ti = rows.findIndex(([k]) => /^total/i.test(k));
  const paras = [].concat(e.b || []).map((p) => f(p).trim()).filter(Boolean);
  // a step whose title fills to nothing is left out (an optional step, like the activation fee)
  const steps = (e.st || []).map(([t, d]) => [f(t).trim(), f(d).trim()]).filter(([t]) => t);
  const pg = e.pg ? { label: f(e.pg[0]), cap: f(e.pg[3]), pct: Math.max(0, Math.min(100, (+f(e.pg[1]) || 0) / (+f(e.pg[2]) || 1) * 100)) } : null;
  const url = (e.go && vars[e.go]) || vars.url || '';
  const support = brand.support && !/^\[/.test(brand.support) ? brand.support : 'support@fundedsky.com';
  // e.ld (campaigns): only https links to fundedsky.com and its subdomains become links; any other address stays plain text
  const linkify = (s) => esc(s).replace(/\n/g, '<br>').replace(/https?:\/\/(?:[^\s<&"]|&amp;)*[^\s<&".,)]/g, (u) => (e.ld && !/^https:\/\/([a-z0-9-]+\.)*fundedsky\.com([/?#]|$)/i.test(u) ? u : `<a href="${u}" style="color:${ML.skyTx};font-weight:600;text-decoration:underline">${u}</a>`));
  // phone sizes, one class per size used
  const phone = new Map(); const pc = (n) => { phone.set('h-p' + n, n); return 'h-p' + n; };
  const row = (inner, pad) => `<tr><td class="h-pad" align="center" style="padding:${pad};text-align:center">${inner}</td></tr>`;

  // ---- the label and the two-tone headline ----
  // the sale layout ("35% Off" over what is on sale) when the heading leads with {pct} (the sale, the list welcome) or a campaign's promo has a percent
  const pct = String(vars.pct || '').trim(); const lead = String(e.h || '').match(/^\s*\{pct\}(%?\s*Off\b)?/i);
  const bigPct = !pct || staff ? '' : e.id === 'campaign' ? `${pct} Off` : lead ? f(lead[0]).trim().replace(/^(.*?)(\s*Off)?$/i, '$1 Off') : '';
  const l1 = bigPct || h; const l2 = bigPct ? (e.id === 'campaign' ? h : titleCase(`${f(String(e.h || '').slice(lead[0].length)).trim()} ${a}`.trim())) : a;
  let head = '';
  if (l1 || l2) {
    // a long second line (over 44 characters) is set smaller under a short first line, so it never runs to four rows
    const long2 = l1 && l2.length > 44;
    const [d, p] = headSize([l1, long2 ? '' : l2].filter(Boolean), staff ? 40 : 54, staff ? 30 : 36);
    const [d2, p2] = long2 ? headSize([l2], Math.max(22, Math.round(d * 0.46)), Math.max(20, Math.round(p * 0.6))) : [d, p];
    const s2 = !l2 ? '' : `<span${long2 ? ` class="${pc(p2)}" style="font-size:${d2}px;line-height:1.15;letter-spacing:-0.03em;color:${T.line}"` : ` style="color:${T.line}"`}>${esc(l2)}</span>`;
    head = `<h1 class="${pc(p)}" style="margin:${tag ? 12 : 0}px 0 0;${FONT};font-size:${d}px;font-weight:700;line-height:1.05;letter-spacing:-0.04em;color:${l1 ? ML.tx : T.line}">${esc(l1)}${l1 && l2 ? '<br>' : ''}${s2}</h1>`;
  }
  const tagH = !tag ? '' : `<div style="${FONT};font-size:14px;font-weight:600;line-height:1.4;color:${T.tx}">${esc(tag)}</div>`;
  // the lead sentence under the headline: the callout (what happened, or what is at stake), else the first paragraph when it is short
  const al = e.al ? f(e.al[1]).trim() : '';
  const ledeP = staff ? '' : al || (paras[0] && paras[0].length <= 320 ? paras[0] : '');
  const rest = staff ? paras : al ? paras : ledeP ? paras.slice(1) : paras;
  const lede = !ledeP ? '' : `<p class="h-lede" style="margin:20px auto 0;max-width:460px;${FONT};font-size:18px;line-height:1.55;font-weight:${al ? 500 : 400};color:${al ? ML.tx : ML.t2}">${al ? esc(al) : linkify(ledeP)}</p>`;

  // ---- the object, on white ----
  const hk = heroOf(e, fam, vars); const hh = HERO_H[hk] || 330;
  const hero = !hk ? '' : `<tr><td align="center" bgcolor="#FFFFFF" style="padding:28px 0 0;background:#FFFFFF;line-height:0;font-size:0"><img src="${esc(base)}/static/mail/h/${hk}.jpg" width="600" height="${hh}" alt="${HERO_ALT[hk]}" style="display:block;width:100%;max-width:600px;height:auto;border:0;background:#F2F6FB;${FONT};font-size:14px;font-weight:600;line-height:1.4;color:${ML.mu};text-align:center"></td></tr>`;

  // ---- the figures, from the merge values only ----
  let stats = [];
  // the sale's percent is already the headline, so its figures are the code and the date only
  if (bigPct) stats = [[String(vars.code || '').trim(), 'Code'], String(vars.sale_to || '').trim() ? [String(vars.sale_to).trim(), 'Last Day'] : [String(vars.sale_from || '').trim(), 'First Day']].filter(([v]) => v && v.length <= 12 && !/[{}]/.test(v));
  else if (!staff && !plainHead && tk !== 'calm') stats = (own(STATS, e.id) ? STATS[e.id] : []).map(([v, l]) => [f(v).trim(), figLabel(titleCase(f(l).trim()))]).filter(([v]) => /\d/.test(v) && v.length <= 12).map(([v, l]) => [/[a-z]/.test(v) ? titleCase(v) : v, l]);
  stats = stats.slice(0, 3);
  let figs = '';
  if (stats.length) {
    const cw = Math.floor(ROWW / stats.length); const n = Math.min(...stats.map(([v]) => numSize(v, cw - 12, [56, 44, 38][stats.length - 1])));
    const cell = ([v, l], i) => `<div style="display:inline-block;vertical-align:top;width:100%;max-width:${cw}px"><div style="padding:10px 6px;text-align:center"><div style="${FONT};font-size:${n}px;font-weight:700;line-height:1.15;letter-spacing:-0.03em;color:${i ? ML.tx : T.tx};white-space:nowrap">${esc(v)}</div>${l ? `<div style="margin-top:4px;${FONT};font-size:13.5px;font-weight:500;line-height:1.4;color:${ML.mu}">${esc(l)}</div>` : ''}</div></div>`;
    figs = `<tr><td class="h-pad" align="center" style="padding:8px 24px 0;text-align:center;font-size:0;line-height:0"><!--[if mso]><table role="presentation" width="${ROWW}" cellpadding="0" cellspacing="0"><tr><td width="${cw}" valign="top"><![endif]-->${stats.map(cell).join(`<!--[if mso]></td><td width="${cw}" valign="top"><![endif]-->`)}<!--[if mso]></td></tr></table><![endif]--></td></tr>`;
  }

  // ---- the grey detail tile ----
  const blocks = [];
  const para = (t, i, all) => `<p style="margin:0 0 ${i < all.length - 1 ? 14 : 0}px;${FONT};font-size:15.5px;line-height:1.6;color:${ML.t2}">${linkify(t)}</p>`;
  const mt = fam === 'alerts' ? alertMeter(e, vars) : null;
  if (mt) blocks.push(mailMeter(mt.pct, mt.cap, T));
  if (rest.length && !staff) blocks.push(rest.map(para).join(''));
  if (pg) blocks.push(mailMeter(pg.pct, `${pg.label} · ${pg.cap}${/%/.test(pg.cap) ? '' : ` · ${pg.pct.toFixed(0)}%`}`, T));
  const cd = e.c ? f(e.c).trim() : '';
  if (cd) blocks.push(`<div style="text-align:center"><div style="${MONO};font-size:34px;line-height:1.2;font-weight:700;letter-spacing:.3em;color:${ML.tx};padding-left:.3em">${esc(cd)}</div>${e.id === 'confirm' ? `<div style="margin-top:8px;${FONT};font-size:14px;font-weight:500;color:${ML.mu}">Expires in 30 minutes</div>` : ''}</div>`);
  // the offer: a campaign's offer block (title, text, code; each optional) or the sale email's code, with the sale's dates
  { const ob = e.ob ? e.ob.map((x) => f(x).trim()) : null; const isSale = e.id === 'sale';
    const t = ob ? ob[0] : ''; const d = ob ? ob[1] : ''; const code = ob ? ob[2] : isSale ? String(vars.code || '').trim() : '';
    const when = code ? saleWhen(vars) : '';
    const top = (t ? `<div style="${FONT};font-size:19px;line-height:1.3;font-weight:650;letter-spacing:-0.01em;color:${ML.tx}">${esc(t)}</div>` : '') + (d ? `<div style="margin:${t ? 6 : 0}px 0 0;${FONT};font-size:15.5px;line-height:1.6;color:${ML.t2}">${esc(d)}</div>` : '');
    const cdH = !code ? '' : `<div style="${FONT};font-size:13px;font-weight:500;color:${ML.mu}">Your Code</div><div style="margin-top:4px;${MONO};font-size:28px;line-height:1.25;font-weight:700;letter-spacing:.12em;color:${ML.tx}">${esc(code)}</div>${when ? `<div style="margin-top:6px;${FONT};font-size:14px;font-weight:500;color:${ML.mu}">${esc(when)}</div>` : ''}`;
    if (top || cdH) blocks.push(`<div style="text-align:center">${top}${top && cdH ? '<div style="height:18px;line-height:18px;font-size:0">&nbsp;</div>' : ''}${cdH}</div>`); }
  if (steps.length) blocks.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${steps.map(([t, d], i) => { const bt = i ? `border-top:1px solid ${ML.ln};` : '';
    return `<tr><td width="36" valign="top" style="width:36px;padding:${i ? 14 : 0}px 0 ${i < steps.length - 1 ? 14 : 0}px;${bt}${FONT};font-size:20px;font-weight:600;line-height:1.2;color:${T.tx}">${i + 1}</td><td valign="top" style="padding:${i ? 14 : 0}px 0 ${i < steps.length - 1 ? 14 : 0}px;${bt}"><div style="${FONT};font-size:15.5px;line-height:1.4;font-weight:650;color:${ML.tx}">${esc(t)}</div>${d ? `<div style="margin-top:3px;${FONT};font-size:14.5px;line-height:1.5;color:${ML.mu}">${esc(d)}</div>` : ''}</td></tr>`; }).join('')}</table>`);
  if (rows.length) blocks.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${rows.map(([k, v], i) => { const tot = i === ti; const mono = isMono(v) || (creds && !/platform|server/i.test(k)); const bt = !i ? '' : `border-top:${tot ? `1px solid ${ML.tx}` : `1px solid ${ML.ln}`};`;
    return `<tr><td align="left" valign="top" style="padding:${i ? 11 : 0}px 12px 11px 0;${bt}white-space:nowrap;text-align:left;${FONT};font-size:14.5px;line-height:1.5;font-weight:${tot ? 650 : 400};color:${tot ? ML.tx : ML.mu}">${esc(k)}</td><td align="right" valign="top" style="padding:${i ? 11 : 0}px 0 11px;${bt}text-align:right;${mono ? MONO : FONT};font-size:${tot ? 19 : 14.5}px;line-height:1.5;font-weight:${tot ? 700 : 500};color:${ML.tx}">${esc(v)}</td></tr>`; }).join('')}</table>`);
  const gap = '<div style="height:24px;line-height:24px;font-size:0">&nbsp;</div>';
  const tile = !blocks.length ? '' : `<tr><td class="h-pad" style="padding:${stats.length ? 28 : 32}px 24px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate"><tr><td class="h-tile" bgcolor="${ML.bg}" style="background:${ML.bg};border-radius:20px;padding:28px 32px;text-align:left">${blocks.join(gap)}</td></tr></table></td></tr>`;
  // a staff-written message: its paragraphs as plain text under the headline
  const staffBody = staff && paras.length ? `<tr><td class="h-pad" style="padding:28px 40px 0;text-align:left">${paras.map((t, i, all) => `<p style="margin:0 0 ${i < all.length - 1 ? 16 : 0}px;${FONT};font-size:16.5px;line-height:1.6;color:${ML.t2}">${linkify(t)}</p>`).join('')}</td></tr>` : '';
  const btn = e.cta ? row(mailButton(f(e.cta), url), '32px 24px 0') : '';
  const n2 = e.n2 ? row(`<p style="margin:0 auto;max-width:460px;${FONT};font-size:13px;line-height:1.55;color:${ML.mu}">${esc(f(e.n2))}</p>`, '20px 40px 0') : '';

  // ---- the sign-off and the footer ----
  const sign = row(`<div style="${FONT};font-size:14.5px;font-weight:600;color:${ML.tx}">The FundedSky team</div><div style="margin-top:4px;${FONT};font-size:13.5px;line-height:1.55;color:${ML.mu}">Questions? Write to <a href="mailto:${esc(support)}" style="color:${ML.skyTx};font-weight:600;text-decoration:none">${esc(support)}</a> or chat with us from your dashboard.</div>`, '36px 24px 0');
  const fl = (href, t, strong) => `<a href="${esc(href)}" style="color:${strong ? ML.t2 : ML.mu};text-decoration:${strong ? 'none;font-weight:600' : 'underline'}">${t}</a>`;
  const foot = `<div style="margin-bottom:12px">${mailLogo(15, ML.t2)}</div>
<div style="margin-bottom:10px">${fl(base + '/app', 'Dashboard', 1)} &nbsp;·&nbsp; ${fl(base + '/rules', 'Rules', 1)} &nbsp;·&nbsp; ${fl('https://help.fundedsky.com/en/', 'Help Center', 1)} &nbsp;·&nbsp; ${fl('mailto:' + support, 'Support', 1)}</div>
<div style="margin-bottom:6px">${e.mk ? `You're getting this because you opted in to offers. ${fl(vars.unsub || '', 'Unsubscribe')}${vars.prefs ? ` · ${fl(vars.prefs, 'Email Preferences')}` : ''}` : (e.req ? "You're getting this because you have a FundedSky account. Account emails can't be turned off." : `You're getting this because you have a FundedSky account. ${fl(base + '/app#settings?tab=notif', 'Turn these off in Email Preferences')}.`)}</div>
<div style="margin-bottom:6px">${[brand.name || 'FundedSky', brand.address].filter((x) => x && !/^\[/.test(x)).map(esc).join(' · ')}</div><div>${esc(brand.legal)}</div>`;

  const css = `body{margin:0;padding:0;-webkit-text-size-adjust:100%;text-size-adjust:100%}table{border-collapse:separate;mso-table-lspace:0;mso-table-rspace:0}img{border:0;outline:none;-ms-interpolation-mode:bicubic}a{text-decoration:none}td,h1,p,div{overflow-wrap:break-word;word-wrap:break-word}
@media (max-width:620px){.h-pad{padding-left:20px!important;padding-right:20px!important}.h-tile{padding:24px 20px!important}.h-lede{font-size:17px!important}${[...phone].map(([c, n]) => `.${c}{font-size:${n}px!important}`).join('')}}`;
  return `<!doctype html><html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name="color-scheme" content="only light"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:only light}[data-ogsc] .e-badge{color:#08080A!important}[data-ogsb] .e-badge{background:#7CC4FF!important}</style><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>${esc(f(e.s).replace(/\s+/g, ' ').trim())}</title><!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]--><style>${css}</style></head><body style="margin:0;padding:0;background:#FFFFFF;${FONT}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(f(e.p))}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#FFFFFF" style="background:#FFFFFF"><tr><td align="center" style="padding:0 0 40px">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
${row(mailLogo(17, ML.tx), '32px 24px 0')}
${row(tagH + head + lede, '44px 40px 0')}
${hero}${figs}${tile}${staffBody}${btn}${n2}${sign}
<tr><td class="h-pad" style="padding:32px 24px 0"><div style="border-top:1px solid ${ML.ln2};font-size:0;line-height:0">&nbsp;</div></td></tr>
<tr><td class="h-pad" style="padding:22px 24px 0;${FONT};font-size:12px;line-height:1.6;color:${ML.mu};text-align:center">${foot}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}
function text(e, vars) {
  const f = (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : ''));
  const rows = (e.r || []).map(([k, v]) => [f(k), f(v).trim()]).filter(([, v]) => v);
  // the big figures (STATS) as "Label: value" lines, so a text-only reader still gets them (e.g. the amount back in the balance); a value already in a row is not repeated
  const figs = (own(STATS, e.id) ? STATS[e.id] : []).map(([v, l]) => [figLabel(titleCase(f(l).trim())), f(v).trim()]).filter(([, v]) => v && /\d/.test(v) && !rows.some(([, rv]) => rv === v));
  return [f(e.h) + (e.a ? ' ' + f(e.a) : ''), e.pg ? `${f(e.pg[0])}: ${f(e.pg[3])}` : '', e.al ? f(e.al[1]) : '', ...[].concat(e.b || []).map(f), e.c ? f(e.c) : '', figs.concat(rows).map(([k, v]) => `${k}: ${v}`).join('\n'), e.ob ? e.ob.map((x, i) => (i === 2 && f(x).trim() ? 'Code: ' : '') + f(x).trim()).filter((x) => x && x !== 'Code: ').join('\n') : '', (e.id === 'sale' && String(vars.code || '').trim()) || (e.ob && f(e.ob[2]).trim()) ? saleWhen(vars, 1) : '', familyOf(e) === 'alerts' && alertMeter(e, vars) ? alertMeter(e, vars).cap : '', (e.st || []).filter(([t]) => f(t).trim()).map(([t, d], i) => `${i + 1}. ${f(t)}: ${f(d)}`).join('\n'), e.cta && ((e.go && vars[e.go]) || vars.url) ? `${f(e.cta)}: ${(e.go && vars[e.go]) || vars.url}` : '', e.n2 ? f(e.n2) : '', e.mk && vars.unsub ? `You're getting this because you opted in to offers. Unsubscribe: ${vars.unsub}${vars.prefs ? `\nEmail Preferences: ${vars.prefs}` : ''}` : ''].filter(Boolean).join('\n\n');
}
// ---------- merge values filled in by the server (perps, FundedSky X) ----------
// The FundedSky X login emails (ready, funded, unpaused) take trade_url, trade_cta and trade_acct from the send (the bridge fills
// them from fills.loginVars). A send without them still works: the link is trade.<base> (https://trade.fundedsky.com in production),
// the button reads Open FundedSky X, and the Trading Account row is left out.
const TRADE_CTA = 'Open FundedSky X';
function tradeUrl() { try { const H = require('./hosts'); if (H.BASE()) return H.urlFor('trade', ''); } catch (e) { /* the production address below */ } return 'https://trade.fundedsky.com'; }
// Dollars from a number or a money string ("$1,840.00"); NaN when it is not one
const usdN = (v) => { if (typeof v === 'number') return v; const t = String(v == null ? '' : v).replace(/[$,\s]/g, ''); return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN; };
const usd2 = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Payout emails: fee_refund (the Fee Back refund, paid on top of the first payout, never from the account) as a number or a money
// string. Above zero it fills fee_refund, pay_total (amount plus refund) and refund_line; otherwise all three are empty and their rows go.
const PAY_KEYS = new Set(['eligible', 'payreq', 'payok', 'paysent', 'payfail', 'payretry']);
function fillVars(key, V) {
  for (const k of ['platform', 'old_platform']) if (V[k]) V[k] = require('./util').platformName(V[k]);
  const u = String(V.trade_url == null ? '' : V.trade_url).trim(); V.trade_url = /^https?:\/\/[^\s"<>]+$/.test(u) ? u : tradeUrl();
  const c = String(V.trade_cta == null ? '' : V.trade_cta).trim(); V.trade_cta = c && c.length <= 40 ? c : TRADE_CTA;
  V.trade_acct = String(V.trade_acct == null ? '' : V.trade_acct).trim();
  if (PAY_KEYS.has(key)) {
    const fee = usdN(V.fee_refund); const amt = usdN(V.amount);
    if (fee > 0) { V.fee_refund = usd2(fee); V.pay_total = amt > 0 ? usd2(amt + fee) : ''; V.refund_line = `Your Fee Back refund of ${V.fee_refund} is paid on top of your first payout. It is not taken from your account.`; } else { V.fee_refund = ''; V.pay_total = ''; V.refund_line = ''; }
  }
  // a 2-Step final pass says so only when the send passes two_step; a one-step pass keeps its wording
  if (key === 'passed' && !V.phases_line && V.two_step) V.phases_line = 'You passed both phases of the evaluation.';
  // Phase 2 target: dollars, and the percent of the account size when both are money
  if (key === 'phase2' && !V.target_line) { const t = usdN(V.target); const sz = String(V.size || '').match(/^\$?([\d.]+)\s*K$/i); const base = sz ? Number(sz[1]) * 1000 : usdN(V.size); const pct = t > 0 && base > 0 ? Math.round(t / base * 1000) / 10 : 0; V.target_pct = pct ? pct + '%' : ''; V.target_line = t > 0 ? `${V.target}${pct ? ` (${V.target_pct} of the account)` : ''}` : ''; V.target_sent = V.target_line ? `Your Phase 2 profit target is ${V.target_line}.` : ''; }
  // Phase 2 loss limits: Phase 2's own (dll, max_loss from core.openPhase2), never assumed to be Phase 1's
  if (key === 'phase2' && !V.limits_line) { const dl = usdN(V.dll) > 0 ? String(V.dll) : ''; const ml = usdN(V.max_loss) > 0 ? String(V.max_loss) : ''; V.limits_line = dl && ml ? `Your daily loss limit is ${dl} and your max loss is ${ml}.` : ml ? `Your max loss is ${ml}. There is no daily loss limit.` : dl ? `Your daily loss limit is ${dl}.` : ''; }
  // a closure the trader caused by asking for their money back (a refund or a chargeback) has nothing to look at again
  if (key === 'acctclosed' && !V.appeal_line) V.appeal_line = /refund|charge ?back/i.test(String(V.reason || '')) ? 'Questions about this? Reply to this email and we will help.' : "If you did not expect this, reply to this email within 7 days and we'll look at it again.";
  if ((key === 'passed' || key === 'funded') && !V.feeback_line && V.fee_back) V.feeback_line = 'You added Fee Back: your evaluation fee comes back with your first payout, paid on top.';
  // the breach emails explain the rule: the daily loss from the day's start equity at 00:00 UTC, or max loss from the starting balance
  if ((key === 'breach' || key === 'fbreach') && !V.rule_line) {
    const daily = V.rule_kind === 'daily' || (V.rule_kind !== 'max' && /daily/i.test(String(V.rule || '')));
    const max = V.rule_kind === 'max' || (!daily && /max(imum)?\s+loss/i.test(String(V.rule || '')));
    V.rule_line = daily ? `The daily loss limit is measured from your equity at 00:00 UTC${V.day_start ? ` (${V.day_start})` : ''}, the higher of your balance and equity at that moment.` : max ? (/trailing/i.test(String(V.rule || '')) ? 'On this funded account the max loss line trails your highest closed balance by the max loss amount, never moves down, and locks at your starting balance.' : 'Max loss is set from your starting balance and never moves.') : '';
  }
  return V;
}
// Emails about resets and activation fees, which perps accounts don't have: they go only for an older (futures) account, never for a
// perps account (one with a FundedSky X account, or perps rules). A send without an account, or whose account can't be read, is not sent.
const OLD_ONLY = new Set(['resetoffer', 'resetdone', 'actfee', 'actremind']);
async function oldAccount(id) {
  if (!id) return false;
  try { const a = await db.one('SELECT a.*, EXISTS (SELECT 1 FROM trade_accounts t WHERE t.fs_account = a.id) AS traded FROM accounts a WHERE a.id=$1', [String(id)]);
    return !!a && !a.traded && !require('./rules').isPerps(await require('./core').catalog(), a); } catch (e) { console.error('mail oldAccount', e.message); return false; }
}
// Realistic sample values for previews and test sends: the shared sample, the template's own overrides, and live plan rules where a template lists them
async function sample(key, user) {
  const v = Object.assign({}, DEFS.SAMPLE, (DEFS.SAMPLE_FOR || {})[key] || {});
  if (user && user.first) { v.first_name = user.first; v.snippet = String(v.snippet).replace(/^Hi \w+/, 'Hi ' + user.first); v.message = String(v.message).replace(/Hi \w+/, 'Hi ' + user.first); }
  try { const core = require('./core'); const R = require('./rules'); const cat = await core.catalog(); const p0 = (cat.plans || []).find((p) => p.active !== false && p.kind === 'evaluation');
    if (p0) { v.plan = p0.name || v.plan; (p0.sizes || []).filter((z) => z.active !== false).slice(0, 3).forEach((z, i) => { const r = R.rulesFor(cat, { plan: p0.id, size: z.size, kind: 'evaluation', addons: [] }); v['s' + (i + 1)] = '$' + z.size / 1000 + 'K'; v['r' + (i + 1)] = `Target $${Math.round(r.target).toLocaleString('en-US')} · Max loss $${Math.round(r.maxLoss).toLocaleString('en-US')}`; }); } } catch (e) { /* keep the static sample */ }
  if (key) try { Object.assign(v, (await require('./fills').samples())[key] || {}); } catch (e) { /* keep the static sample */ }
  return fillVars(key, v);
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
// report (optional object): given the status the outbox row ends with ('sent', 'failed', 'logged' with no Resend key, or the
// status passed in: 'suppressed', 'test'), reason 'demo' when a *.fundedsky.test address suppressed it here, and retry true when a
// failed send was kept to go again (Resend busy or down: see retryFailed). The return value is the outbox id either way.
// One-time links and codes are never stored. For the security emails (SECURE) the outbox keeps the text with the value of any
// token= or code= in a link, and the codes passed in secrets (the sign-up code), replaced by [hidden]; what goes to Resend is unchanged.
const HIDDEN = '[hidden]';
function maskStored(s, template, secrets) {
  let t = String(s == null ? '' : s); if (!SECURE.has(String(template || ''))) return t;
  t = t.replace(/([?&](?:token|code)=)[^&\s"'<>)\]]+/gi, '$1' + HIDDEN);
  for (const x of secrets || []) if (x != null && String(x).length >= 4) t = t.split(String(x)).join(HIDDEN);
  return t;
}
async function deliver({ to, subject, body, html, template, from, status, uid, unsub, report, secrets }) {
  const rep = (st) => { if (report && typeof report === 'object') report.status = st; };
  const kept = () => { if (report && typeof report === 'object') report.retry = true; };
  const c = await I.cfg('resend').catch(() => null);
  const key = (c && c.apiKey) || process.env.RESEND_API_KEY;
  // demo and mock traders (*.fundedsky.test) never get real email: the message is logged as suppressed
  if (/\.fundedsky\.test$/i.test(String(to || '')) && !status) { status = 'suppressed'; if (report && typeof report === 'object') report.reason = 'demo'; }
  const row = await db.one('INSERT INTO outbox(to_email,subject,body,template,status,user_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [to, maskStored(subject, template, secrets), maskStored(body, template, secrets), template || '', status || (key ? 'queued' : 'logged'), uid || null]);
  rep(status || (key ? 'queued' : 'logged'));
  if (status || !key) { if (!key) console.log(`[mail] ${require('./util').maskEmail(to)} · ${template || 'message'} · outbox ${row.id}`); return row.id; }
  let msg = null;
  try {
    msg = await message({ to, subject, body, html, template, from, unsub }, c);
    const r = await resendPost(key, msg, row.id);
    const j = await r.json().catch(() => ({}));
    await db.q('UPDATE outbox SET status=$2, ext_id=$3 WHERE id=$1', [row.id, r.ok ? 'sent' : 'failed', j.id || null]); rep(r.ok ? 'sent' : 'failed');
    // Each send records whether Resend took it (Health, Settings and the Emails board show a failing provider as failing), and a refusal keeps Resend's reason
    if (!r.ok) { console.error('resend', j.message || r.status); const why = `Resend refused the message (${String(j.message || j.name || r.status).slice(0, 200)})`; await db.q("UPDATE outbox SET events = events || jsonb_build_array(jsonb_build_object('type','send_failed','at',now(),'reason',$2::text)) WHERE id=$1", [row.id, why]).catch(() => {}); I.seen('resend', false, why); if (retryable(r.status) && await keepForRetry(row.id, msg, template)) kept(); } else I.seen('resend', true);
  } catch (e) { rep('failed'); if (msg && !notReached(e) && report && typeof report === 'object') report.unsure = true; const why = reachWhy(e); await db.q("UPDATE outbox SET status='failed', events = events || jsonb_build_array(jsonb_build_object('type','send_failed','at',now(),'reason',$2::text)) WHERE id=$1", [row.id, why]); I.seen('resend', false, why); if (msg && await keepForRetry(row.id, msg, template).catch(() => false)) kept(); }
  return row.id;
}
// One post to Resend: 15 seconds at most, and the outbox id as the Idempotency-Key, so a retry of a send that Resend took but did
// not answer in time is not delivered twice (Resend keeps keys for 24 hours)
const resendPost = (key, msg, id) => fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': 'fs-outbox-' + id }, body: JSON.stringify(msg), signal: AbortSignal.timeout(15000) });
// A send that threw after the message was built: Resend may still have taken it (a time-out, a cut connection, a failed write after
// the post), so report.unsure is set; only a connection that was never made (refused, no such host, no route) surely sent nothing.
const NOT_REACHED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const notReached = (e) => NOT_REACHED.has(String((e && e.cause && e.cause.code) || (e && e.code) || ''));
const reachWhy = (e) => `Could not reach Resend (${(e && e.cause && e.cause.code) || (e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timed out' : (e && e.message) || 'no answer')})`;
// Worth trying again: Resend was busy (429) or failing (5xx). A 4xx refusal (bad address, bad key) would fail the same way again.
const retryable = (st) => st === 429 || st >= 500;
const RETRY_MIN = [5, 30, 120];
// Never retried: emails with a code or link that expires within hours, or that only make sense at once (a sign-in alert, a "code
// ends soon" reminder), and test sends. A late copy would confuse; the person asks for a new one instead.
const NO_RETRY = ['pwreset', 'confirm', 'newlogin', 'twofa', 'staffinvite', 'emailchg', 'abandon2'];
const noRetry = (template) => NO_RETRY.includes(String(template || '')) || /^test:/.test(String(template || ''));
// resolves true when the row was kept for another try, false when its template is never retried
const keepForRetry = (id, msg, template) => (noRetry(template) ? Promise.resolve(false) : db.q("UPDATE outbox SET retry=$2, retry_at=now() + ($3 || ' minutes')::interval WHERE id=$1", [id, JSON.stringify(msg), String(RETRY_MIN[0])]).then(() => true));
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
// and its links are clickable. It uses the Account Updates layout with the headline and text only (no object, figures or tile); kind
// picks the label (staffinvite: Security; else Support).
function plainHtml(subject, body, kind, brand) {
  const parts = String(body == null ? '' : body).replace(/\r\n?/g, '\n').split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);
  const vars = { subject: String(subject == null ? '' : subject) }; parts.forEach((x, i) => { vars['p' + i] = x; });
  return render({ id: '', ic: kind === 'staffinvite' ? 'security' : 'support', left: 1, s: '{subject}', e: kind === 'staffinvite' ? 'Security' : 'Support', h: '{subject}', b: parts.map((x, i) => '{p' + i + '}') }, vars, brand || BRAND0);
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
// Returns the outbox id, or nothing when nothing was queued. opt.report (an object): told what happened, in report.status:
// - nothing queued: 'off' (template or marketing switched off), 'skipped' (the trader's switches or caps) or 'held' (quiet hours;
//   it goes out when they end);
// - queued (the outbox row's final status, see deliver): 'sent', 'failed', 'logged' (no Resend key), 'test' (test mode without a
//   test address) or 'suppressed' (report.reason: the suppression list's kind, such as 'bounced', or 'demo' for *.fundedsky.test);
// - report.retry is true when a failed send was kept to go again by itself;
// - report.unsure is true when a failed send may still have reached Resend (it timed out or was cut off after the post started);
// - report.testTo is true when test mode sent it to the test address instead of the trader.
async function sendT(key, to, vars = {}, opt = {}) {
  const C = await cfg(); const e = tplOf(C, key); const why = (st) => { if (opt.report && typeof opt.report === 'object') opt.report.status = st; };
  if (!e) return why('off');
  if (!e.on && !opt.force) return why('off');
  if (OLD_ONLY.has(key) && !(await oldAccount(vars.account))) { if (opt.report && typeof opt.report === 'object') opt.report.reason = 'perps'; return why('off'); }
  const u = opt.uid ? await db.one('SELECT id, country, settings FROM users WHERE id=$1', [opt.uid]) : await db.one('SELECT id, country, settings FROM users WHERE lower(email)=lower($1)', [String(to)]);
  if (!opt.force) { const g = await gate(e, key, u, C); if (g === 'skip') return why('skipped'); if (g === 'hold' && !opt.released) { await hold([{ key, to, vars, opt: { uid: u.id }, uid: u.id, at: new Date().toISOString() }]); return why('held'); } }
  if (e.mk && u) { vars = Object.assign({ unsub: await unsubLink(u.id), prefs: require('./auth').BASE() + '/app#settings?tab=notif' }, vars); }
  const sup = await suppOf(to);
  let status = null;
  // A bounced address gets nothing. A spam complaint (or an unsubscribe on the list) stops marketing only: account notices and
  // required emails still go. Security emails skip the list too: Support can edit it, and must not be able to silence a trader's alerts.
  if (sup && (sup.k === 'Bounced' || e.mk) && !SECURE.has(key)) { status = 'suppressed'; if (opt.report && typeof opt.report === 'object') opt.report.reason = String(sup.k || 'list').toLowerCase(); }
  if (e.mk && C.rules.pauseMk && !opt.force) return why('off');
  // Test mode sends email to the test address instead of the trader. Security emails never go there: a code, a reset link or a
  // sign-in alert belongs to the account's owner only, so they always go to the real address (or are only logged).
  let dest = to; if (C.rules.test && !opt.force && !SECURE.has(key)) { if (C.rules.testTo && /@/.test(C.rules.testTo) && !/\[/.test(C.rules.testTo)) { dest = C.rules.testTo; if (opt.report && typeof opt.report === 'object') opt.report.testTo = true; } else status = status || 'test'; }
  const base = require('./auth').BASE(); const V = Object.assign({ url: base + (e.ln || '/app') }, vars);
  // a name typed by whoever signed up is shown only as a plain name (no links, at most 40 characters): util.safeName
  if (V.first_name != null) V.first_name = require('./util').safeName(V.first_name) || 'there';
  fillVars(key, V);
  const f = (t) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (V[k] != null ? V[k] : ''));
  return deliver({ to: dest, subject: f(e.s).replace(/\s+/g, ' ').trim(), body: text(e, V), html: render(e, V, C.brand), template: key, from: DEFS.SENDERS[e.fr] || DEFS.SENDERS.hello, status, uid: opt.uid || (u && u.id), unsub: e.mk ? V.unsub : undefined, report: opt.report, secrets: V.code != null ? [V.code] : undefined });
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
// plat: the platform field, which also limits the audience to accounts on it (filter); none now, every account trades on FundedSky X. f: what staff fill in, the merge values;
// pair: a field that must be filled in together with this one (a holiday row's day and hours).
// all: every active trader who confirmed their email address (users.verified)
const AUDIENCES = { open: 'Traders With a Live Account', funded: 'Traders With a Live Funded Account', all: 'All Traders With a Confirmed Email' };
const ANNOUNCE = {
  outage: { aud: ['open', 'funded', 'all'], plat: null, link: '/status', f: [
    { k: 'message', label: 'What Is Happening', type: 'textarea', max: 600, req: true, hint: 'Shown in a warning box. Say what is affected and whether any account will be closed because of it.' }] },
  holiday: { aud: ['all', 'open', 'funded'], plat: null, link: '/app', f: [
    { k: 'holiday', label: 'Holiday', max: 60, req: true, ph: 'Thanksgiving' },
    { k: 'day1', label: 'First Day', max: 40, req: true, ph: 'Thu, Nov 26' }, { k: 'hours1', label: 'Hours on the First Day', max: 60, req: true, ph: 'US stock and index markets paused' },
    { k: 'day2', label: 'Second Day', max: 40, ph: 'Fri, Nov 27', pair: 'hours2' }, { k: 'hours2', label: 'Hours on the Second Day', max: 60, ph: 'US stock and index markets close early', pair: 'day2' },
    { k: 'day3', label: 'Third Day', max: 40, pair: 'hours3' }, { k: 'hours3', label: 'Hours on the Third Day', max: 60, pair: 'day3' },
    { k: 'note', label: 'Extra Note', type: 'textarea', max: 400, hint: 'Optional. A line saying crypto markets trade every day is always included.' }] }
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
  // Discord (server/discord.js onMail): the plugins see the email too (DM alerts). Never throws and never delays the email.
  // they get the same server-filled values as the email (fillVars: the breach rule line, FundedSky X defaults)
  try { require('./discord').onMail(key, userId, fillVars(key, Object.assign({}, vars))); } catch (e) { console.error('mail.t discord', e.message); }
  // A database that is out of connections or restarting (53300 "too many clients", a dropped connection) loses no email: the send is
  // tried again (T_RETRY_MS, about 3 minutes in all) as long as no outbox row was written yet (report.status unset). Once the row
  // exists the outbox owns the email (deliver, retryFailed), so it is never sent twice.
  const go = async (n) => {
    const report = (opt && opt.report && typeof opt.report === 'object') ? opt.report : {};
    try { const u = await db.one('SELECT email, first FROM users WHERE id=$1', [userId]); if (!u || /\.fundedsky\.test$/i.test(u.email)) return; await sendT(key, u.email, Object.assign({ first_name: u.first }, vars), Object.assign({ uid: userId }, opt || {}, { report })); } catch (e) {
      if (!report.status && dbDown(e) && n < T_RETRY_MS.length) { console.error(`mail.t ${key}: ${e.message}; trying again in ${Math.round(T_RETRY_MS[n] / 1000)} s`); const tm = setTimeout(() => go(n + 1), T_RETRY_MS[n]); if (tm.unref) tm.unref(); return; }
      console.error(`mail.t ${key}${report.status ? '' : ' NOT SENT'} (user ${userId}): ${e.message}`);
    }
  };
  setImmediate(() => go(0));
}
const T_RETRY_MS = [2000, 5000, 15000, 45000, 120000];
// the database could not be reached or refused a connection (nothing was decided): worth trying again
const DB_DOWN = new Set(['53300', '53400', '57P01', '57P02', '57P03', '08000', '08001', '08003', '08004', '08006', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE']);
function dbDown(e) { return !!e && (DB_DOWN.has(String(e.code || '')) || /too many clients|connection terminated|timeout exceeded when trying to connect|Connection refused|the database system is (starting up|shutting down)/i.test(String(e.message || ''))); }
// Plain send (kept for staff-written messages). Pass a template key to use a design instead.
async function send(to, subject, body, template = '') { return deliver({ to, subject, body, template }); }
// ---------- Suppression list (table email_suppressions, one row per address in any letter case) ----------
// Bounced: nothing is sent except security emails. Complained or Unsubscribed: marketing only. Shown and edited on the Emails board.
const SUPP_RE = /^[^\s@]+@[^\s@]+$/;
async function suppOf(to) { const a = String(to || '').trim(); if (!a) return null; return db.one('SELECT kind AS k FROM email_suppressions WHERE lower(email)=lower($1)', [a]); }
async function suppList() { return (await db.all('SELECT email, kind, why, d, created_at FROM email_suppressions ORDER BY created_at DESC, id DESC')).map((r) => ({ a: r.email, k: r.kind, why: r.why, at: new Date(r.created_at).toISOString(), d: r.d || undefined })); }
// One address added, never a second row; an address already on the list keeps its entry. Returns true when it was added.
async function suppAdd(email, kind, why, src) { const a = String(email || '').trim(); if (!SUPP_RE.test(a) || a.length > 320) return false;
  return !!(await db.one('INSERT INTO email_suppressions(email,kind,why,src) VALUES($1,$2,$3,$4) ON CONFLICT ((lower(email))) DO NOTHING RETURNING id', [a, String(kind || 'Bounced').slice(0, 30), String(why || '').slice(0, 300), String(src || 'staff').slice(0, 20)])); }
// The Emails board saves the whole list (PUT /store/emails.supp). Addresses in it are added or updated, addresses left out are
// removed, except a bounce or complaint Resend reported in the last 15 minutes: the board was probably loaded before it arrived, and
// a save from that older copy must not quietly take it off. Returns what changed, for the audit log.
async function suppSet(list) {
  if (!Array.isArray(list)) require('./util').bad('Send the suppression list as a list of addresses.');
  const rows = new Map(); for (const x of list) { const a = String((x && x.a) || '').trim(); if (!SUPP_RE.test(a) || a.length > 320) continue; if (!rows.has(a.toLowerCase())) rows.set(a.toLowerCase(), { a, k: String(x.k || 'Unsubscribed').slice(0, 30), why: String(x.why || '').slice(0, 300), d: x.d ? String(x.d).slice(0, 30) : null }); }
  return db.tx(async (t) => {
    const added = []; const changed = [];
    for (const r of rows.values()) {
      const o = await t.one(`INSERT INTO email_suppressions(email,kind,why,src,d) VALUES($1,$2,$3,'staff',$4) ON CONFLICT ((lower(email))) DO UPDATE SET kind=EXCLUDED.kind, why=EXCLUDED.why
        WHERE email_suppressions.kind IS DISTINCT FROM EXCLUDED.kind OR email_suppressions.why IS DISTINCT FROM EXCLUDED.why RETURNING (xmax = 0) AS ins`, [r.a, r.k, r.why, r.d]);
      if (o) (o.ins ? added : changed).push(r.a); }
    const removed = (await t.all(`DELETE FROM email_suppressions WHERE NOT (lower(email) = ANY($1::text[])) AND NOT (src='resend' AND created_at > now() - interval '15 minutes') RETURNING email`, [[...rows.keys()]])).map((r) => r.email);
    return { added: added.slice(0, 50), changed: changed.slice(0, 50), removed: removed.slice(0, 50), counts: { added: added.length, changed: changed.length, removed: removed.length } };
  });
}

// Resend webhook (Svix-signed): delivered, opened, clicked, bounced, complained. Bounces and spam reports go on the suppression list.
// Checked with the saved signing secret even while Resend is switched off; the signature is compared in constant time, the timestamp
// must be a number within 10 minutes, and each svix-id is handled once (server/hooks.js).
async function hook(req, res) {
  const H = require('./hooks');
  const c = await H.stored('resend'); const secret = c && c.webhookSecret; const body = req.body.toString('utf8');
  const id = String(req.get('svix-id') || ''), ts = req.get('svix-timestamp'), sig = String(req.get('svix-signature') || '');
  if (!secret) { await H.refused('resend', req, 'not configured'); res.status(400).json({ error: 'Add the webhook signing secret in Settings > Integrations > Resend.' }); return; }
  const want = H.hmac('sha256', Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64'), `${id}.${ts}.${body}`, 'base64');
  const okSig = !!id && id.length <= 200 && sig.split(' ').some((x) => { const [v, s1] = x.split(','); return v === 'v1' && H.same(s1, want); });
  if (!okSig || !H.fresh(ts, 600)) { await H.refused('resend', req, okSig ? 'old or missing timestamp' : 'bad signature'); res.status(401).end(); return; }
  let ev; try { ev = JSON.parse(body); } catch (e) { res.status(400).end(); return; }
  const kind = String((ev && ev.type) || '').replace('email.', ''); const d = (ev && ev.data) || {};
  const r = await H.once('resend', id, () => resendEvent(ev, kind, d));
  if (r.busy) return H.busy(res, 'resend', id);
  await H.log('resend', r.repeat ? 'repeat ignored' : ev.type, true, JSON.stringify({ email_id: d.email_id || null, svix: id.slice(0, 60) }));
  res.json({ ok: true });
}
async function resendEvent(ev, kind, d) {
  const map = { delivered: 'delivered', opened: 'opened', clicked: 'clicked', bounced: 'bounced', complained: 'complaint', delivery_delayed: null, sent: null };
  const st = map[kind];
  if (!d.email_id) return;
  const row = await db.one('SELECT id, status, to_email, template FROM outbox WHERE ext_id=$1', [d.email_id]);
  if (!row) return;
  // a clicked reset, invite or sign-up link is stored like the email itself: its token or code hidden (maskStored)
  const link = d.click && d.click.link ? maskStored(d.click.link, row.template) : undefined;
  const rank = { queued: 0, logged: 0, sent: 1, delivered: 2, opened: 3, clicked: 4, bounced: 5, complaint: 5, failed: 5 };
  const next = st && (rank[st] || 0) >= (rank[row.status] || 0) ? st : row.status;
  await db.q("UPDATE outbox SET status=$2, events = events || $3::jsonb WHERE id=$1", [row.id, next, JSON.stringify([{ k: kind, at: ev.created_at || new Date().toISOString(), link, why: d.bounce && d.bounce.message }])]);
  if (kind === 'bounced' || kind === 'complained') await suppAdd(row.to_email, kind === 'bounced' ? 'Bounced' : 'Complained', kind === 'bounced' ? ((d.bounce && d.bounce.message) || 'Bounced') : 'Marked as spam', 'resend');
}
module.exports = { fillVars, tradeUrl, OLD_ONLY, maskStored, HIDDEN, _resendEvent: resendEvent, suppOf, suppList, suppAdd, suppSet, heroOf, toneOf, HERO_OF, HERO_ALT, FAMILY_OF, retryFailed, deliverRaw: deliver, message, replyTo, hook, send, sendT, plainHtml, t, _dbDown: dbDown, _tRetryMs: T_RETRY_MS, render, familyOf, cfg, company, text, sample, tplOf, DEFS, boardDefs, AUDIENCES, ANNOUNCE, announceTo, announceVars, announceSend, unsubLink, unsubCheck, unsubSecret, releaseHeld, quietNow };
