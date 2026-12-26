// The full legal documents (server/legal/*.txt), shown at their own addresses with a table of contents.
//
// File format: "title:", "lead:" and optional "review:" lines (review: pending = the text changed in the perps conversion and the owner or
// lawyer has not signed it off yet; remove the line once reviewed; REVIEW below lists them, and nothing shows to the public), then sections that start with "## Heading". Inside a section a blank line starts a
// new paragraph, "- " is a list item ("  - " nested), "! " is a highlighted notice, **bold** and [link](/path) work.
// {company}, {support}, {addressLine} and {addressBlock} come from Back Office > Settings > Company.
// When the text changes, raise VERSION and EFFECTIVE, and record the new version in Compliance > Legal Documents so
// traders can be asked to accept it again.
const fs = require('fs');
const path = require('path');
const PO = require('./policy');

// 3.0: the perps texts. 4.0: the readiness-audit texts (2-Step, trailing funded max loss, payout limits and pause, closures,
// outages), still to be read by a lawyer. 4.2: Terms, Discounts paragraph: reward codes and pack cards count toward the total discount limit (not free-evaluation rewards or codes staff give directly); a pack card can apply alongside a code. 4.3: credits can be bought and packs opened with credits (Terms: Credits, Packs, Opening packs with credits, Payment disputes; Refund Policy: Credits, What cannot be refunded, Chargebacks, Your legal rights). A new version is recorded in Compliance > Legal Documents once at start-up
// (contentperps.legalOnce), so traders are asked to accept it again.
// DEPLOY: set EFFECTIVE to the deploy day before pushing (docs/plans/perps-conversion.md, runbook).
const EFFECTIVE = '2026-12-26';
const VERSION = '4.3';
const LEGAL_NAME = 'Funded Sky LLC';

// slug, file, address, short name for the menu, search description
const DOCS = [
  ['terms', 'terms.txt', '/terms', 'Terms of Service', 'The agreement that applies when you use FundedSky, buy an evaluation or trade a funded account.'],
  ['privacy', 'privacy.txt', '/privacy', 'Privacy Policy', 'What personal information FundedSky collects, why, who it is shared with, how long it is kept and your rights.'],
  ['refund-policy', 'refund.txt', '/refund-policy', 'Refund Policy', 'When FundedSky evaluations, accounts and credits can be refunded, how to ask and how long it takes.'],
  ['risk-disclosure', 'risk.txt', '/risk-disclosure', 'Risk Disclosure', 'The risks of perpetual futures trading and the limits of simulated trading results on FundedSky.'],
  ['funded-trader-agreement', 'funded.txt', '/funded-trader-agreement', 'Funded Trader Agreement', 'The agreement for FundedSky funded accounts: rules, payouts, identity checks, reviews and taxes.'],
  ['affiliate-terms', 'affiliate.txt', '/affiliate-terms', 'Affiliate Terms', 'The terms of the FundedSky affiliate program: commission, payouts and how to promote FundedSky.'],
  ['cookies', 'cookies.txt', '/cookies', 'Cookie Policy', 'The cookies FundedSky uses, what each one does, how long it lasts and how to control them.']
];

const cache = {};
// the documents whose text still waits for the owner or lawyer to review it
const pending = () => DOCS.filter((d) => load(d[1]).review === 'pending').map((d) => d[0]);
function load(file) {
  if (cache[file]) return cache[file];
  const raw = fs.readFileSync(path.join(__dirname, 'legal', file), 'utf8').replace(/\r/g, '');
  const head = raw.split('\n## ')[0]; const meta = {};
  head.split('\n').forEach((l) => { const m = /^(title|lead|review):\s*(.*)$/.exec(l); if (m) meta[m[1]] = m[2]; });
  const sections = raw.split('\n## ').slice(1).map((chunk) => { const lines = chunk.split('\n'); return { h: lines[0].trim(), body: lines.slice(1).join('\n').trim() }; });
  return (cache[file] = { title: meta.title, lead: meta.lead || '', review: meta.review || '', sections });
}

const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Section headings are shown in Title Case without touching the legal texts (an edit there needs a new version and re-acceptance).
// Short words stay lowercase unless first or last; a word that already has a capital (FundedSky, USDC, KYC) is kept as written.
// The #anchor ids come from the text in the file (slugify lowercases), so they do not change.
const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'nor', 'of', 'on', 'or', 'per', 'the', 'to', 'with']);
function titleCase(s) {
  const up = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  const words = String(s).split(' ');
  return words.map((w, i) => {
    const bare = w.replace(/[^A-Za-z'’-]/g, '');
    if (i > 0 && i < words.length - 1 && SMALL.has(bare)) return w;
    return w.split('-').map((p) => (/[A-Z]/.test(p) ? p : up(p))).join('-');
  }).join(' ');
}
// inline markup on text that is already escaped
function inline(t, T) {
  return t
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((\/[^)\s]*|https:\/\/[^)\s]+)\)/g, (m, a, href) => `<a href="${href}">${a}</a>`)
    .replace(/\{(company|support|addressLine|addressBlock)\}/g, (m, k) => T[k]);
}
function blocks(body, T) {
  const out = []; const e = (x) => inline(PO.esc(x), T);
  body.split(/\n\n+/).forEach((para) => {
    let list = null; let para2 = null;
    const flush = () => { if (para2) { out.push(`<p>${para2.join('<br>')}</p>`); para2 = null; } if (list) { out.push(`<ul>${list.map((it) => `<li>${it.t}${it.sub.length ? `<ul>${it.sub.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>`); list = null; } };
    para.split('\n').forEach((line) => {
      if (/^ {2}- /.test(line) && list) { list[list.length - 1].sub.push(e(line.replace(/^ {2}- /, ''))); return; }
      if (/^- /.test(line)) { if (para2) flush(); (list = list || []).push({ t: e(line.slice(2)), sub: [] }); return; }
      if (/^! /.test(line)) { flush(); out.push(`<div class="lg-note">${e(line.slice(2))}</div>`); return; }
      if (list) flush();
      if (line.trim()) (para2 = para2 || []).push(e(line));
    });
    flush();
  });
  return out.join('');
}

const CSS = `main{max-width:1080px}
.lg-meta{color:var(--mu);font-size:14px;margin:0 0 6px}.lg-lead{font-size:17px;line-height:1.6;color:var(--tx);max-width:70ch;margin:0 0 28px}
.lg-grid{display:grid;grid-template-columns:232px minmax(0,1fr);gap:48px;align-items:start}
.lg-toc{position:sticky;top:24px;font-size:13.5px;line-height:1.45;border-left:1px solid var(--ln);padding-left:16px;max-height:calc(100vh - 48px);overflow:auto}
.lg-toc b{display:block;color:var(--hd);font-size:13px;margin-bottom:8px}.lg-toc ol{margin:0;padding:0;list-style:none;counter-reset:t}.lg-toc li{counter-increment:t;margin:0}.lg-toc a{position:relative;display:flex;gap:8px;padding:5px 8px 5px 0;color:var(--mu);text-decoration:none;transition:color .15s}.lg-toc a::before{content:counter(t) '.';min-width:1.6em;text-align:right;font-variant-numeric:tabular-nums;opacity:.8}.lg-toc a::after{content:'';position:absolute;left:-17px;top:4px;bottom:4px;width:2px;border-radius:2px;background:var(--lk);transform:scaleY(0);transition:transform .2s}.lg-toc a:hover{color:var(--hd)}.lg-toc a.on{color:var(--hd);font-weight:600}.lg-toc a.on::after{transform:scaleY(1)}.lg-bar{height:3px;background:var(--ln);border-radius:2px;margin:0 0 14px;overflow:hidden}.lg-bar i{display:block;height:100%;width:0;background:var(--lk);border-radius:2px;transition:width .1s linear}.lg-toc summary{display:none}.lg-doc section h2{transition:color .2s}.lg-doc section.on h2 span{color:var(--lk)}.lg-doc h2:focus{outline:none}
.lg-doc{max-width:72ch}.lg-doc section{scroll-margin-top:20px}.lg-doc h2{font-size:20px;margin:36px 0 10px;display:flex;gap:10px}.lg-doc h2 span{color:var(--mu);font-variant-numeric:tabular-nums;min-width:1.6em}
.lg-doc p,.lg-doc li{font-size:15.5px;line-height:1.7}.lg-doc ul{padding-left:22px;margin:8px 0 14px}.lg-doc li{margin:0 0 6px}.lg-doc ul ul{margin:6px 0 4px}
.lg-note{border:1px solid var(--ln);border-left:3px solid var(--lk);background:var(--cd);border-radius:6px;padding:14px 16px;margin:14px 0;font-size:15px;line-height:1.65;color:var(--hd)}
.lg-more{margin-top:56px;padding-top:20px;border-top:1px solid var(--ln)}.lg-more b{color:var(--hd);font-size:14px}.lg-more nav{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:10px;font-size:14px}.lg-more a{text-decoration:none}.lg-more a[aria-current]{color:var(--hd);font-weight:600}
.lg-idx{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;margin-top:20px}.lg-idx a{display:block;border:1px solid var(--ln);background:var(--cd);border-radius:8px;padding:16px 18px;text-decoration:none}.lg-idx a:hover{border-color:var(--lk)}.lg-idx b{display:block;color:var(--hd);font-size:16px;margin-bottom:4px}.lg-idx span{color:var(--mu);font-size:14px;line-height:1.5}
@media (max-width:860px){.lg-toc ol a{min-height:44px;align-items:center}.lg-more nav{row-gap:0}.lg-more nav a{display:inline-flex;align-items:center;min-height:44px}.lg-grid{grid-template-columns:minmax(0,1fr);gap:8px}.lg-toc{position:sticky;top:0;z-index:5;max-height:none;border-left:0;padding:0;background:var(--bg);margin:0 -20px 8px;border-bottom:1px solid var(--ln)}.lg-toc details{padding:0 20px}.lg-toc summary{display:flex;align-items:center;justify-content:space-between;gap:12px;list-style:none;cursor:pointer;min-height:44px;box-sizing:border-box;padding:12px 0 10px;color:var(--hd);font-weight:600;font-size:14px}.lg-toc summary::-webkit-details-marker{display:none}.lg-toc summary em{font-style:normal;font-weight:400;color:var(--mu);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;text-align:right}.lg-toc summary::after{content:'▾';color:var(--mu);transition:transform .2s}.lg-toc details[open] summary::after{transform:rotate(180deg)}.lg-toc details>b{display:none}.lg-toc details ol{max-height:55vh;overflow:auto;padding-bottom:12px}.lg-toc a::after{left:-10px}.lg-bar{margin:0 -20px;border-radius:0}.lg-doc section{scroll-margin-top:64px}}@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto!important}.lg-toc a::after,.lg-bar i{transition:none}}
@media print{.tp,.lg-toc,.lg-more{display:none}.lg-grid{display:block}main{padding:0}}`;


// The contents list follows the reader: the section on screen is marked, a bar shows how far through the document they are,
// links scroll smoothly and keep the address up to date, and on phones the list folds into "Jump to Section".
const SPY = `(function(){var L=[].slice.call(document.querySelectorAll('.lg-toc a')),S=L.map(function(a){return document.getElementById(a.getAttribute('href').slice(1))}),bar=document.querySelector('.lg-bar i'),cur=document.querySelector('[data-cur]'),det=document.querySelector('.lg-toc details'),art=document.querySelector('.lg-doc'),mq=matchMedia('(max-width:860px)'),rm=matchMedia('(prefers-reduced-motion: reduce)'),last=-1;
function fold(){if(det){if(mq.matches)det.removeAttribute('open');else det.setAttribute('open','')}}fold();mq.addEventListener&&mq.addEventListener('change',fold);
function tick(){var y=innerHeight*0.3,i=0;for(var k=0;k<S.length;k++){if(S[k]&&S[k].getBoundingClientRect().top<=y)i=k}if(innerHeight+scrollY>=document.documentElement.scrollHeight-4)i=S.length-1;
if(i!==last){L.forEach(function(a,k){a.classList.toggle('on',k===i);if(k===i)a.setAttribute('aria-current','location');else a.removeAttribute('aria-current')});S.forEach(function(s,k){s&&s.classList.toggle('on',k===i)});if(cur)cur.textContent=(i+1)+'. '+L[i].textContent;
var ol=L[i].closest('ol');if(ol&&ol.scrollHeight>ol.clientHeight&&!mq.matches){var r=L[i].getBoundingClientRect(),o=ol.getBoundingClientRect();if(r.top<o.top||r.bottom>o.bottom)L[i].scrollIntoView({block:'nearest'})}last=i}
if(bar&&art){var a=art.getBoundingClientRect(),p=Math.min(1,Math.max(0,(innerHeight*0.3-a.top)/Math.max(1,a.height-innerHeight*0.4)));bar.style.width=(p*100).toFixed(1)+'%'}}
var q=0;addEventListener('scroll',function(){if(!q){q=1;requestAnimationFrame(function(){q=0;tick()})}},{passive:true});addEventListener('resize',tick);tick();
L.forEach(function(a,k){a.addEventListener('click',function(e){var t=S[k];if(!t)return;e.preventDefault();var go=function(){t.scrollIntoView({behavior:rm.matches?'auto':'smooth',block:'start'})};if(mq.matches&&det&&det.open){det.removeAttribute('open');requestAnimationFrame(go)}else go();history.replaceState(null,'','#'+t.id);var h=t.querySelector('h2');if(h){h.setAttribute('tabindex','-1');h.focus({preventScroll:true})}})})})();`;
const fmtDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
async function tokens() {
  const co = await require('./mail').company(); const e = PO.esc;
  const name = e(co.legal || LEGAL_NAME); const addr = co.address ? e(co.address) : '';
  return { company: name, support: `<a href="mailto:${e(co.support)}">${e(co.support)}</a>`, addressLine: addr ? `Our address is ${addr}. ` : '', addressBlock: addr ? `${addr.replace(/\n/g, '<br>')}<br>` : '' };
}
const more = (cur) => `<div class="lg-more"><b>Legal Documents</b><nav>${DOCS.map(([s, , url, n]) => `<a href="${url}"${s === cur ? ' aria-current="page"' : ''}>${n}</a>`).join('')}<a href="/rules">Trading Rules</a></nav></div>`;

async function render(slug, req) {
  const d = DOCS.find((x) => x[0] === slug); if (!d) return null;
  const doc = load(d[1]); const T = await tokens();
  const toc = `<nav class="lg-toc" aria-label="On This Page"><details open><summary>Jump to Section <em data-cur></em></summary><b>On This Page</b><div class="lg-bar" aria-hidden="true"><i></i></div><ol>${doc.sections.map((s) => `<li><a href="#${slugify(s.h)}">${PO.esc(titleCase(s.h))}</a></li>`).join('')}</ol></details></nav>`;
  const body = doc.sections.map((s, i) => `<section id="${slugify(s.h)}"><h2><span>${i + 1}.</span>${PO.esc(titleCase(s.h))}</h2>${blocks(s.body, T)}</section>`).join('');
  return PO.page({ req, chat: true, wide: true, css: CSS, title: doc.title,
    note: `Effective ${fmtDate(EFFECTIVE)} · Version ${VERSION}`,
    body: `<p class="lg-lead">${inline(PO.esc(doc.lead), T)}</p><div class="lg-grid">${toc}<article class="lg-doc">${body}</article></div>${more(slug)}<script>${SPY}</script>` });
}
async function index(req) {
  return PO.page({ req, chat: true, wide: true, css: CSS, title: 'Legal', note: `Effective ${fmtDate(EFFECTIVE)}`,
    body: `<p class="lg-lead">The agreements and policies that apply when you use FundedSky. Questions: ${(await tokens()).support}</p><div class="lg-idx">${DOCS.map(([, , url, n, desc]) => `<a href="${url}"><b>${n}</b><span>${PO.esc(desc)}</span></a>`).concat(`<a href="/rules"><b>Trading Rules</b><span>The live rules for every plan and account size.</span></a>`).join('')}</div>` });
}
module.exports = { DOCS, EFFECTIVE, VERSION, render, index, load, pending, titleCase, slugify };
