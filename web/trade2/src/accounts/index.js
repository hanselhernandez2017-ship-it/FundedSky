/* AREA: accounts (STARTER). Account picker, rules card, phone rules strip, rule banner and the phone portfolio summary
   (spec §3.2, §6.5, §10.2-8, §10.3, §10.5). The accounts lane finishes the look (tooltips with the floor in equity terms,
   rules detail sheet, banner dismiss rules); keep the mount names and store keys (accountId, accounts).
   All figures come from the engine Account object (ENGINE.md › Account). Rule wording goes through SUP + LEG before live. */

import { esc, on, h, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd, countdown, STATUS_LABEL, STATUS_TONE } from '../core/format.js';

const GROUPS = [['practice', 'Practice'], ['evaluation', 'Evaluations'], ['funded', 'Funded']];

export function phaseLabel(a) {
  if (a.kind === 'practice') return 'Practice';
  if (a.kind === 'funded') return 'Funded';
  return a.phase === '2-step-2' ? 'Phase 2' : 'Phase 1';
}

function statusPill(a) {
  return '<span class="pill ' + (STATUS_TONE[a.status] || '') + '">' + esc(STATUS_LABEL[a.status] || a.status) + '</span>';
}

/* Loss used: --t2 below 75%, --wa 75-89%, --no from 90%. Never green for loss used. */
function lossTone(f) {
  return f >= 0.9 ? 'no' : f >= 0.75 ? 'wa' : '';
}

function bar(frac, tone) {
  const w = Math.max(0, Math.min(1, frac || 0)) * 100;
  return '<span class="ac-bar ' + (tone || '') + '"><i style="width:' + w.toFixed(1) + '%"></i></span>';
}

function k(n) {
  return n >= 1000 && n % 100 === 0 ? '$' + (n / 1000).toFixed(n % 1000 ? 1 : 0) + 'K' : usd(n, { d: 0 });
}

/* ---------- account picker ---------- */
function listHtml(ctx) {
  const s = ctx.store.get();
  return GROUPS.map(([kind, label]) => {
    const list = s.accounts.filter((a) => a.kind === kind);
    if (!list.length) return '';
    return '<div class="ac-grp">' + label + '</div>' + list.map((a) => '<button class="ac-item" role="option" aria-selected="' + (a.id === s.accountId) + '" data-acc="' + esc(a.id) + '">'
      + '<span class="ac-il"><span><span class="pill sk">' + phaseLabel(a) + '</span> <b>' + esc(a.label) + '</b></span><span class="mu num">' + esc(a.id) + '</span></span>'
      + '<span class="ac-ir"><span class="num">' + usd(a.equity) + '</span>' + statusPill(a) + '</span></button>').join('');
  }).join('');
}

function pickSheet(ctx) {
  ctx.sheet({
    title: 'Switch Account',
    mount: (el, c, o) => {
      el.innerHTML = '<div class="ac-list" role="listbox" aria-label="Accounts">' + listHtml(ctx) + '</div>';
      return on(el, 'click', '[data-acc]', (e, b) => { ctx.store.set({ accountId: b.dataset.acc }); o.close(); });
    }
  });
}

function mountSwitcher(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  el.classList.add('ac-sw');
  let pop = null;
  const btnHtml = (a) => (a
    ? '<span class="pill sk">' + phaseLabel(a) + '</span><b class="ac-nm">' + esc(a.label) + '</b><span class="mu num ac-id">' + esc(a.id) + '</span><b class="num" data-v>' + usd(a.equity) + '</b>' + (a.status !== 'active' ? statusPill(a) : '')
    : '<b>No Account</b>') + ICON.chev;
  let lastId = null;
  const paint = () => {
    const a = ctx.account();
    if (a && lastId === a.id + a.status && el.querySelector('[data-v]')) { setText(el.querySelector('[data-v]'), usd(a.equity)); return; }
    lastId = a ? a.id + a.status : null;
    el.innerHTML = '<button class="ac-btn' + (phone ? ' ph' : '') + '" aria-haspopup="listbox" aria-expanded="false">' + btnHtml(a) + '</button>';
  };
  paint();
  const close = () => {
    if (!pop) return;
    pop.remove();
    pop = null;
    el.querySelector('.ac-btn').setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
  };
  const outside = (e) => { if (pop && !el.contains(e.target)) close(); };
  const offs = [
    on(el, 'click', '.ac-btn', () => {
      if (phone) { pickSheet(ctx); return; }
      if (pop) { close(); return; }
      pop = h('<div class="ac-pop" role="listbox" aria-label="Accounts">' + listHtml(ctx) + '</div>');
      el.appendChild(pop);
      el.querySelector('.ac-btn').setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', outside, true);
      const sel = pop.querySelector('[aria-selected=true]') || pop.querySelector('.ac-item');
      if (sel) sel.focus();
    }),
    on(el, 'click', '.ac-pop [data-acc]', (e, b) => { ctx.store.set({ accountId: b.dataset.acc }); close(); el.querySelector('.ac-btn').focus(); }),
    on(el, 'keydown', '.ac-pop', (e) => {
      if (e.key === 'Escape') { close(); el.querySelector('.ac-btn').focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = [...pop.querySelectorAll('.ac-item')];
        const i = items.indexOf(document.activeElement);
        const n = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
        if (n) n.focus();
      }
    }),
    ctx.store.watch(['accounts', 'accountId'], (s, prev) => { if (s.accountId !== prev.accountId) close(); if (!pop) paint(); })
  ];
  return () => { close(); offs.forEach((f) => f()); };
}

/* ---------- rules card (under the ticket; Account screen and rules sheet on phone) ---------- */
function mountRulesCard(el, ctx, opts) {
  el.classList.add('ac-card');
  const page = opts.variant === 'page';
  let last = '';
  const paint = () => {
    const a = ctx.account();
    let html;
    if (!ctx.store.get().session.signedIn) html = '<div class="ac-out"><b>Practice Account</b><span class="mu">Start with $50,000 simulated. Sign in to trade.</span></div>';
    else if (!a) html = '<div class="empty"><b>No Account</b>Get an account to start trading.</div>';
    else {
      const r = a.rules;
      const row = (label, used, limit, tone, frac, tip) => '<div class="ac-row" title="' + esc(tip) + '"><span>' + label + '</span>' + bar(frac, tone) + '<b class="num ' + (tone === 'sk' ? 'sk' : tone === 'ok' ? 'up' : '') + '">' + used + ' <span class="mu">/ ' + limit + '</span></b></div>';
      html = '<div class="ac-ch"><b>Rules</b>' + statusPill(a) + (r ? '<span class="mu ac-reset">Daily Reset In ' + countdown(r.dailyLoss.resetsAt - ctx.now()) + '</span>' : '') + '</div>'
        + (r
          ? row('Daily Loss', usd(r.dailyLoss.used, { d: 0 }), usd(r.dailyLoss.limit, { d: 0 }), lossTone(r.dailyLoss.used / r.dailyLoss.limit), r.dailyLoss.used / r.dailyLoss.limit, 'Breached if equity falls below ' + usd(r.dailyLoss.floor) + ' before 00:00 UTC.')
            + row('Max Loss', usd(r.maxLoss.used, { d: 0 }), usd(r.maxLoss.limit, { d: 0 }), lossTone(r.maxLoss.used / r.maxLoss.limit), r.maxLoss.used / r.maxLoss.limit, 'Breached if equity falls below ' + usd(r.maxLoss.floor) + '.')
            + (r.profitTarget ? row('Profit Target', usd(Math.max(0, r.profitTarget.progress), { d: 0 }), usd(r.profitTarget.target, { d: 0 }), r.profitTarget.progress >= r.profitTarget.target ? 'ok' : 'sk', r.profitTarget.progress / r.profitTarget.target, 'Passed when your closed balance reaches ' + usd(a.startBalance + r.profitTarget.target) + ' with no open positions.') : '')
            + (a.kind !== 'practice' ? '<div class="ac-row"><span>Trading Days</span><span></span><b class="num">' + a.tradingDays + (a.minTradingDays ? ' <span class="mu">/ ' + a.minTradingDays + ' Min</span>' : '') + '</b></div>' : '')
          : '<div class="ac-row"><span>Practice · No Rules</span><span></span><button class="btn sm" data-act="reset">Reset</button></div>')
        + (page ? '<div class="ac-big"><span class="mu">Account Value</span><b class="num">' + usd(a.equity) + '</b><span class="mu">Balance ' + usd(a.balance) + ' · Available ' + usd(a.available) + '</span></div>' : '')
        + (a.status !== 'active' && a.statusReason ? '<p class="ac-why">' + esc(a.statusReason) + '</p>' : '');
    }
    if (html !== last) { el.innerHTML = html; last = html; }
  };
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    on(el, 'click', '[data-act="reset"]', () => ctx.confirm({
      title: 'Reset Practice Account', body: 'Close everything and start again with $50,000 simulated?', yes: 'Reset',
      onYes: async () => { const r = await ctx.engine.resetPractice({ accountId: ctx.store.get().accountId }); if (!r.ok) ctx.toast({ title: 'Could Not Reset', body: r.message, tone: 'no' }); }
    }))
  ];
  const t = setInterval(paint, 1000);
  return () => { clearInterval(t); offs.forEach((f) => f()); };
}

/* ---------- phone rules strip (tap: rules detail sheet) ---------- */
function mountRulesStrip(el, ctx) {
  el.classList.add('ac-strip');
  let last = '';
  const paint = () => {
    const a = ctx.account();
    if (!a || !a.rules || !ctx.store.get().session.signedIn) { el.innerHTML = ''; last = ''; el.hidden = true; return; }
    el.hidden = false;
    const r = a.rules;
    const df = r.dailyLoss.used / r.dailyLoss.limit;
    const col = (label, used, limit, tone, frac) => '<span class="ac-sc"><span>' + label + '</span><b class="num ' + (tone === 'sk' ? 'sk' : tone || '') + '">' + used + ' <span class="mu">/ ' + limit + '</span></b>' + bar(frac, tone) + '</span>';
    const html = '<button class="ac-sb' + (df >= 0.75 ? ' warn' : '') + '" aria-label="Rules detail">'
      + col('Daily Loss', usd(r.dailyLoss.used, { d: 0 }), k(r.dailyLoss.limit), lossTone(df), df)
      + col('Max Loss', usd(r.maxLoss.used, { d: 0 }), k(r.maxLoss.limit), lossTone(r.maxLoss.used / r.maxLoss.limit), r.maxLoss.used / r.maxLoss.limit)
      + (r.profitTarget ? col('Target', usd(Math.max(0, r.profitTarget.progress), { d: 0 }), k(r.profitTarget.target), 'sk', r.profitTarget.progress / r.profitTarget.target) : '')
      + '</button>';
    if (html !== last) { el.innerHTML = html; last = html; }
  };
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    on(el, 'click', '.ac-sb', () => ctx.sheet({ title: 'Rules', mount: 'rules-card', opts: { variant: 'page' } }))
  ];
  return () => offs.forEach((f) => f());
}

/* ---------- rule banner: Daily Loss >= 75% (red from 90%), or a status that limits trading ---------- */
function mountBanner(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  let last = null;
  const paint = () => {
    const a = ctx.account();
    let html = '';
    if (a && ctx.store.get().session.signedIn) {
      if (a.status !== 'active') {
        const paused = a.status === 'halted' && a.haltedUntil;
        const tone = a.status === 'breached' || paused ? 'no' : a.status === 'passed' ? 'sk' : a.status === 'halted' ? 'wa' : 'mu';
        const lead = paused ? 'Daily Loss Limit Reached.' : (STATUS_LABEL[a.status] || a.status) + '.';
        html = '<div class="ac-banner ' + tone + '" role="status">' + (a.status === 'payout-review' ? ICON.lock : ICON.info) + '<span><b>' + esc(lead) + '</b> ' + esc(a.statusReason || '') + '</span></div>';
      } else if (a.rules && a.rules.dailyLoss.used / a.rules.dailyLoss.limit >= 0.75) {
        const d = a.rules.dailyLoss;
        const f = d.used / d.limit;
        html = '<div class="ac-banner ' + (f >= 0.9 ? 'no' : 'wa') + '" role="status">' + ICON.warn + '<span><b>Daily Loss ' + Math.floor(f * 100) + '% Used.</b> ' + usd(d.left) + ' left today. If equity falls to ' + usd(d.floor) + ' before 00:00 UTC (in ' + countdown(d.resetsAt - ctx.now()) + '), the account is breached.</span></div>';
      }
    }
    if (html !== last) { el.innerHTML = html; last = html; el.hidden = !html; }
  };
  el.classList.add('ac-bslot');
  if (phone) el.classList.add('ph');
  paint();
  return ctx.store.watch(['accounts', 'accountId', 'session'], paint);
}

/* ---------- phone portfolio summary ---------- */
function mountSummary(el, ctx) {
  el.classList.add('ac-sum');
  const paint = () => {
    const a = ctx.account();
    if (!a) { el.innerHTML = ''; return; }
    if (!el.firstChild) el.innerHTML = '<span><span class="mu">Unrealized PnL</span><b class="num" data-u></b></span><span><span class="mu">Margin Used</span><b class="num" data-m></b></span><button class="btn sm tb-red" data-act="closeall">Close All</button>';
    const u = el.querySelector('[data-u]');
    setText(u, usd(a.unrealizedPnl, { sign: true }));
    u.className = 'num ' + ctx.fmt.tone(a.unrealizedPnl);
    setText(el.querySelector('[data-m]'), usd(a.marginUsed));
    el.querySelector('[data-act]').hidden = !a.positionsCount || !a.canClose;
  };
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId'], paint),
    on(el, 'click', '[data-act="closeall"]', () => {
      const a = ctx.account();
      ctx.confirm({ title: 'Close All Positions', body: 'Close ' + a.positionsCount + (a.positionsCount === 1 ? ' position' : ' positions') + ' at market price now? Est. total PnL ' + usd(a.unrealizedPnl, { sign: true }) + '. Waiting TP / SL orders on them are cancelled.', yes: 'Close All At Market', tone: 'no',
        onYes: async () => { const r = await ctx.engine.closeAll({ accountId: a.id }); if (!r.ok) ctx.toast({ title: 'Order Rejected', body: (r.results || []).filter((x) => !x.ok).map((x) => x.message).join(' ') || r.message, tone: 'no' }); } });
    })
  ];
  return () => offs.forEach((f) => f());
}

export const MOUNTS = {
  'account-switcher': mountSwitcher,
  'rules-card': mountRulesCard,
  'rules-strip': mountRulesStrip,
  'rule-banner': mountBanner,
  'portfolio-summary': mountSummary
};
