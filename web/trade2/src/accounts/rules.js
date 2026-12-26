/* Rules card under the ticket (spec §6.5), the same rules written out in full for the phone sheet and Account tab
   (variant 'page'), and the phone rules strip (§10.2-8). Values update in place, so an open tooltip and focus survive ticks. */

import { esc, on, setText } from '../core/dom.js';
import { usd, countdown } from '../core/format.js';
import { bindTips } from '../markets/tip.js';
import { statusPill, ruleRows, short, whole, gaugeHtml, paintGauge, WARN_AT } from './parts.js';
import { confirmReset } from './switcher.js';
import { paintEquity, hasEquity, isSample } from './equity.js';

const TONE_TEXT = { sk: 'sk', ok: 'up', wa: 'wa', no: 'dn', '': '' };
const width = (frac) => (Math.max(0, Math.min(1, frac || 0)) * 100).toFixed(1) + '%';

function shell(a, page, graph, sampled) {
  const rows = ruleRows(a);
  const head = page
    ? '<div class="ac-big"><span class="ac-bh"><span class="pill sk" data-k="label"></span>' + statusPill(a) + '</span><b class="num" data-k="eq"></b><span class="mu" data-k="sub"></span>'
      + (graph ? '<div class="ac-eqg" data-k="graph"></div><span class="ac-key mu"><i class="start"></i>Starting Balance' + (a.rules ? '<i class="floor"></i>Max Loss Floor' : '') + (sampled ? '<span class="pill">Sample History</span>' : '') + '</span>' : '') + '</div>'
    : '';
  const title = '<div class="ac-ch"><b>Rules</b>' + (page ? '' : statusPill(a)) + (a.rules ? '<span class="mu ac-reset">Daily Reset In <span class="num" data-k="reset"></span></span>' : '') + '</div>';
  let body;
  if (!a.rules) {
    body = '<div class="ac-prac"><span>Practice · No Rules</span><button type="button" class="btn sm" data-act="reset">Reset</button></div>';
  } else {
    body = '<div class="ac-gs">' + rows.map((r) => (page
      ? gaugeHtml(r)
      : gaugeHtml(r, 'tabindex="0" data-tip=""').replace(/<\/div>$/, '<span class="ac-gv num"><b data-u></b><span class="mu" data-l></span></span></div>'))).join('') + '</div>';
    if (page) body += rows.map((r) => '<section class="ac-rule" data-r="' + r.key + '"><div class="ac-rh"><b>' + r.label + '</b><span class="num"><b data-u></b> <span class="mu">/ <span data-l></span></span></span></div><span class="ac-bar' + (r.key === 'target' ? '' : ' marks') + '"><i></i></span><b class="ac-left num" data-left></b><p class="mu" data-tx></p></section>').join('');
    const days = '<span>Trading Days</span><b class="num" data-k="days"></b>';
    body += page ? '<section class="ac-rule"><div class="ac-rh">' + days + '</div><p class="mu">Days on which you traded.</p></section>' : '<div class="ac-row ac-days">' + days + '</div>';
  }
  return head + title + body + '<p class="ac-why" data-k="why" hidden></p>';
}

export function mountRulesCard(el, ctx, opts) {
  el.classList.add('ac-card');
  const page = opts.variant === 'page';
  if (page) el.classList.add('page');
  let key = null;

  const paint = () => {
    const signedIn = ctx.store.get().session.signedIn;
    const a = signedIn ? ctx.account() : null;
    const next = !signedIn ? 'out' : !a ? 'none' : [a.id, a.status, ruleRows(a).length].join('|');
    if (next !== key) {
      key = next;
      if (!signedIn) el.innerHTML = '<div class="ac-out"><b>Practice Account</b><span class="mu">Start with $50,000 simulated. Sign in to trade.</span></div>';
      else if (!a) el.innerHTML = '<div class="empty"><b>No Account</b>Get an account to start trading.</div>';
      else el.innerHTML = shell(a, page, hasEquity(ctx), isSample(ctx));
    }
    if (!a) return;
    const q = (k) => el.querySelector('[data-k="' + k + '"]');
    if (page) {
      setText(q('label'), a.label);
      setText(q('eq'), usd(a.equity));
      setText(q('sub'), 'Balance ' + usd(a.balance) + ' · Available ' + usd(a.available));
    }
    if (a.rules) setText(q('reset'), countdown(a.rules.dailyLoss.resetsAt - ctx.now()));
    if (page) paintEquity(ctx, q('graph'), a, { w: 320, h: 88, floor: true });
    for (const r of ruleRows(a)) {
      const g = el.querySelector('[data-g="' + r.key + '"]');
      paintGauge(g, r);
      const row = page ? el.querySelector('[data-r="' + r.key + '"]') : g;
      if (!row) continue;
      const u = row.querySelector('[data-u]');
      setText(u, r.value);
      u.className = TONE_TEXT[r.tone] || '';
      if (!page) {
        setText(row.querySelector('[data-l]'), '/ ' + short(a.rules[r.key === 'daily' ? 'dailyLoss' : r.key === 'max' ? 'maxLoss' : 'profitTarget'][r.key === 'target' ? 'target' : 'limit']));
        row.setAttribute('data-tip', r.label + ' ' + r.value + ' of ' + r.limit + '. ' + r.tip + ' ' + r.left + '.');
        continue;
      }
      const bar = row.querySelector('.ac-bar');
      bar.classList.remove('sk', 'ok', 'wa', 'no');
      if (r.tone) bar.classList.add(r.tone);
      bar.firstElementChild.style.width = width(r.frac);
      setText(row.querySelector('[data-l]'), r.limit);
      setText(row.querySelector('[data-left]'), r.left);
      setText(row.querySelector('[data-tx]'), r.tip);
    }
    if (a.rules) setText(q('days'), a.tradingDays + (a.minTradingDays ? ' / ' + a.minTradingDays + ' Min' : ''));
    const why = q('why');
    why.hidden = !page || a.status === 'active' || !a.statusReason;
    setText(why, why.hidden ? '' : a.statusReason);
  };
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    on(el, 'click', '[data-act="reset"]', () => confirmReset(ctx, ctx.store.get().accountId)),
    bindTips(el)
  ];
  const t = setInterval(paint, 1000);
  return () => { clearInterval(t); offs.forEach((f) => f()); };
}

/* Phone, under the chart / book: three mini columns. Tap opens the rules in full. */
export function mountRulesStrip(el, ctx) {
  el.classList.add('ac-strip');
  let last = '';
  const paint = () => {
    const a = ctx.store.get().session.signedIn ? ctx.account() : null;
    let html = '';
    if (a && !a.rules) {
      html = '<div class="ac-sp"><span><b>Practice</b> <span class="mu">No Rules</span></span><button type="button" class="btn sm" data-act="reset">Reset</button></div>';
    } else if (a) {
      const rows = ruleRows(a);
      const warn = rows.some((r) => r.key !== 'target' && r.frac >= WARN_AT);
      const col = (r) => {
        const used = r.key === 'target' ? whole(a.rules.profitTarget.progress) : r.value;
        const limit = r.key === 'target' ? a.rules.profitTarget.target : r.key === 'daily' ? a.rules.dailyLoss.limit : a.rules.maxLoss.limit;
        return '<span class="ac-sc"><span>' + (r.key === 'target' ? 'Target' : r.label) + '</span><b class="num"><span class="' + (TONE_TEXT[r.tone] || '') + '">' + used + '</span> <span class="mu">/ ' + short(limit) + '</span></b><span class="ac-bar ' + r.tone + '"><i style="width:' + width(r.frac) + '"></i></span></span>';
      };
      html = '<button type="button" class="ac-sb' + (warn ? ' warn' : '') + '" style="grid-template-columns:repeat(' + rows.length + ',minmax(0,1fr))" aria-haspopup="dialog" aria-label="Rules: ' + esc(rows.map((r) => r.label + ' ' + r.value + ' of ' + r.limit).join(', ')) + '">' + rows.map(col).join('') + '</button>';
    }
    el.hidden = !html;
    if (html !== last) { el.innerHTML = html; last = html; }
  };
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    on(el, 'click', '.ac-sb', () => ctx.sheet({ title: 'Rules', mount: 'rules-card', opts: { variant: 'page' } })),
    on(el, 'click', '[data-act="reset"]', () => confirmReset(ctx, ctx.store.get().accountId))
  ];
  return () => offs.forEach((f) => f());
}
