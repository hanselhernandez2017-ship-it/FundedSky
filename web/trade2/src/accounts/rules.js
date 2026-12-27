/* The account section under the ticket (design A), the full rules for the phone sheet and Account tab (variant 'page':
   equity card with gauges, then each rule written out), and the phone rules strip. Values update in place, so an open
   tooltip and focus survive ticks. */

import { esc, on, setText } from '../core/dom.js';
import { usd, countdown, tone } from '../core/format.js';
import { bindTips } from '../markets/tip.js';
import { phaseLabel, statusPill, ruleRows, whole, gaugeHtml, paintGauge, WARN_AT } from './parts.js';
import { confirmReset } from './switcher.js';
import { paintEquity, hasEquity, isSample } from './equity.js';

const TONE_TEXT = { sk: 'sk', ok: 'up', wa: 'wa', no: 'dn', '': '' };
const width = (frac) => (Math.max(0, Math.min(1, frac || 0)) * 100).toFixed(1) + '%';
const daysText = (a) => (a.minTradingDays ? a.tradingDays + ' / ' + a.minTradingDays : a.tradingDays + ' \u00b7 No Minimum');

const idRow = (a) => '<div class="ac-id-row"><span class="pill sk">' + phaseLabel(a) + '</span><span class="ac-an mu">' + esc(a.label) + '</span>' + statusPill(a) + '</div>';
const eqRow = '<div class="ac-eqrow"><b data-k="eq"></b><span><span data-k="today"></span> Today</span></div>';
const practice = '<div class="ac-prac"><span>Practice \u00b7 No Rules</span><button type="button" class="btn sm" data-act="reset">Reset</button></div>';
const resetLine = '<p class="ac-reset mu">Daily Reset In <span data-k="reset"></span></p>';

/* the loss rules show the room left; the target shows progress / target */
const figure = (r) => '<b data-u></b>' + (r.key === 'target' ? ' <span class="mu">/ <span data-l></span></span>' : '');

function compact(a, graph, sampled) {
  /* takes whatever height the ticket leaves, so the column ends up full (see fitColumn) */
  const fill = graph ? '<div class="ac-fill" hidden><div class="ac-eqg" data-k="graph"></div><span class="mu">Equity' + (sampled ? ' \u00b7 Sample History' : '') + '</span></div>' : '';
  if (!a.rules) return idRow(a) + eqRow + practice + fill;
  const rows = ruleRows(a).map((r) => '<div class="ac-row" data-r="' + r.key + '" tabindex="0" data-tip=""><span>' + r.head + '</span><span class="ac-bar"><i></i></span><span class="ac-val">' + figure(r) + '</span>' + (r.key === 'target' ? '' : '<small class="ac-why-row mu" data-left></small>') + '</div>').join('');
  return idRow(a) + eqRow + rows + '<div class="ac-row ac-days"><span>Trading Days</span><span class="ac-val" data-k="days"></span></div>' + (a.rules.dailyLoss ? resetLine : '') + fill;
}

function full(a, graph, sampled) {
  const rows = ruleRows(a);
  const eqGraph = graph ? '<div class="ac-eqg" data-k="graph"></div><span class="ac-key mu"><i class="start"></i>Starting Balance' + (a.rules ? '<i class="floor"></i>Max Loss Floor' : '') + (sampled ? '<span class="pill">Sample History</span>' : '') + '</span>' : '';
  const hero = '<div class="ac-hero">' + idRow(a) + eqRow + '<span class="ac-sub mu" data-k="sub"></span>' + eqGraph + (a.rules ? '<div class="ac-gs">' + rows.map((r) => gaugeHtml(r)).join('') + '</div>' : '') + '</div>';
  if (!a.rules) return hero + practice + '<p class="ac-why" data-k="why" hidden></p>';
  const rules = rows.map((r) => '<section class="ac-rule" data-r="' + r.key + '"><div class="ac-rh"><b>' + r.head + '</b><span>' + figure(r) + '</span></div><span class="ac-bar' + (r.key === 'target' ? '' : ' marks') + '"><i></i></span><b class="ac-left' + (r.key === 'target' ? '' : ' mu') + '" data-left></b><p class="mu" data-tx></p></section>').join('');
  return hero + '<p class="ac-why" data-k="why" hidden></p>' + rules + '<section class="ac-rule"><div class="ac-rh"><span>Trading Days</span><b data-k="days"></b></div><p class="mu">Days on which you traded.</p></section>' + (a.rules.dailyLoss ? resetLine : '');
}

/* Desktop ticket column: the account section never makes the ticket scroll if a smaller form of it would avoid that.
   0 = full (plus an equity graph in any height left over), then the same drawn tighter, 1 = three short columns, 2 = equity line only, 3 = put away, used
   only when that is what stops the ticket scrolling (a banner and TP / SL at once). */
const MIN_FILL = 48;
const MAX_FILL = 180;

function naturalHeight(box) {
  const top = box.getBoundingClientRect().top - box.scrollTop;
  let bottom = 0;
  for (const c of box.children) {
    if (!c.getClientRects().length || getComputedStyle(c).position === 'absolute') continue;
    bottom = Math.max(bottom, c.getBoundingClientRect().bottom - top);
  }
  return Math.ceil(bottom + parseFloat(getComputedStyle(box).paddingBottom));
}

/* graph: false while there is no history to draw (a flat line says nothing) */
function fitColumn(el, graph) {
  const side = el.parentElement;
  const ticket = side && side.querySelector('.t2-ticket');
  if (!ticket) return;
  const fill = el.querySelector('.ac-fill');
  if (fill) fill.hidden = true;
  el.classList.remove('snug', 'l1', 'l2', 'l3');
  /* stacked layouts let the page scroll, so there is nothing to fit */
  if (getComputedStyle(ticket).overflowY === 'visible') return;
  /* 1px spare for sub-pixel rounding */
  const room = side.clientHeight - (parseFloat(getComputedStyle(side).rowGap) || 0) - naturalHeight(ticket) - 1;
  if (el.offsetHeight > room) el.classList.add('snug');
  if (el.offsetHeight > room) el.classList.replace('snug', 'l1');
  if (el.offsetHeight > room) el.classList.replace('l1', 'l2');
  if (el.offsetHeight > room && room >= 0) el.classList.add('l3');
  const spare = room - el.offsetHeight;
  if (!graph || !fill || el.classList.contains('snug') || el.classList.contains('l1') || el.classList.contains('l2') || el.classList.contains('l3') || spare < MIN_FILL) return;
  fill.hidden = false;
  /* 26px is the caption and the space above and below the graph */
  fill.firstElementChild.style.height = Math.min(MAX_FILL, spare - 26) + 'px';
}

export function mountRulesCard(el, ctx, opts) {
  el.classList.add('ac-card');
  const page = opts.variant === 'page';
  el.classList.add(page ? 'page' : 'ac-acct');
  let key = null;

  const paint = () => {
    const signedIn = ctx.store.get().session.signedIn;
    const a = signedIn ? ctx.account() : null;
    const next = !signedIn ? 'out' : !a ? 'none' : [a.id, a.status, ruleRows(a).length].join('|');
    if (next !== key) {
      key = next;
      if (!signedIn) el.innerHTML = '<div class="ac-out"><b>Practice Account</b><span class="mu">Start with $50,000 simulated. Sign in to trade.</span></div>';
      else if (!a) el.innerHTML = '<div class="empty"><b>No Account</b>Get an account to start trading.</div>';
      else el.innerHTML = page ? full(a, hasEquity(ctx), isSample(ctx)) : compact(a, hasEquity(ctx), isSample(ctx));
    }
    if (!a) { queueFit(); return; }
    const q = (k) => el.querySelector('[data-k="' + k + '"]');
    setText(q('eq'), usd(a.equity));
    const today = q('today');
    setText(today, usd(a.todayPnl, { sign: true }));
    today.className = tone(a.todayPnl);
    setText(q('sub'), 'Balance ' + usd(a.balance) + ' \u00b7 Available ' + usd(a.available));
    if (a.rules && a.rules.dailyLoss) setText(q('reset'), countdown(a.rules.dailyLoss.resetsAt - ctx.now()));
    for (const r of ruleRows(a)) {
      paintGauge(el.querySelector('[data-g="' + r.key + '"]'), r);
      const row = el.querySelector('[data-r="' + r.key + '"]');
      if (!row) continue;
      const u = row.querySelector('[data-u]');
      setText(u, r.value);
      u.className = r.tone === 'sk' ? '' : TONE_TEXT[r.tone] || '';
      const lim = row.querySelector('[data-l]');
      if (lim) setText(lim, r.limit);
      const bar = row.querySelector('.ac-bar');
      bar.classList.remove('sk', 'ok', 'wa', 'no');
      if (r.tone) bar.classList.add(r.tone);
      bar.firstElementChild.style.width = width(r.frac);
      if (!page) {
        const why = row.querySelector('[data-left]');
        if (why) setText(why, r.left);
        row.setAttribute('data-tip', (r.key === 'target' ? r.label + ' ' + r.value + ' of ' + r.limit : r.head + ' ' + r.value) + '. ' + r.tip + ' ' + r.left + '.');
        continue;
      }
      setText(row.querySelector('[data-left]'), r.left);
      setText(row.querySelector('[data-tx]'), r.tip);
    }
    if (a.rules) setText(q('days'), daysText(a));
    const why = q('why');
    if (why) {
      why.hidden = a.status === 'active' || !a.statusReason;
      setText(why, why.hidden ? '' : a.statusReason);
    }
    if (page) { paintEquity(ctx, q('graph'), a, { w: 320, h: 88, floor: true }); return; }
    queueFit();
  };
  let queued = 0;
  function queueFit() {
    if (page || queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      const a = ctx.store.get().session.signedIn ? ctx.account() : null;
      fitColumn(el, !!a && (a.tradingDays > 0 || a.equity !== a.startBalance));
      const graph = el.querySelector('.ac-fill:not([hidden]) [data-k="graph"]');
      if (a && graph) paintEquity(ctx, graph, a, { w: 288, h: graph.clientHeight });
    });
  }
  /* the ticket grows and shrinks on its own (TP / SL, order type, errors), and the column with the window */
  const watched = [];
  const side = !page && el.parentElement;
  const ticket = side && side.querySelector('.t2-ticket');
  if (ticket) {
    const mo = new MutationObserver(queueFit);
    mo.observe(ticket, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    const ro = new ResizeObserver(queueFit);
    ro.observe(side);
    watched.push(mo, ro);
  }
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    on(el, 'click', '[data-act="reset"]', () => confirmReset(ctx, ctx.store.get().accountId)),
    bindTips(el)
  ];
  const t = setInterval(paint, 1000);
  return () => { clearInterval(t); cancelAnimationFrame(queued); watched.forEach((w) => w.disconnect()); offs.forEach((f) => f()); };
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
        const of = r.key === 'target' ? ' <span class="mu">/ ' + whole(a.rules.profitTarget.target) + '</span>' : '';
        return '<span class="ac-sc"><span>' + (r.key === 'target' ? 'Target' : r.label + ' Left') + '</span><b><span class="' + (TONE_TEXT[r.tone] || '') + '">' + used + '</span>' + of + '</b><span class="ac-bar ' + r.tone + '"><i style="width:' + width(r.frac) + '"></i></span></span>';
      };
      html = '<button type="button" class="ac-sb' + (warn ? ' warn' : '') + '" style="grid-template-columns:repeat(' + rows.length + ',minmax(0,1fr))" aria-haspopup="dialog" aria-label="Rules: ' + esc(rows.map((r) => r.head + ' ' + r.value + (r.key === 'target' ? ' of ' + r.limit : '')).join(', ')) + '">' + rows.map(col).join('') + '</button>';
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
