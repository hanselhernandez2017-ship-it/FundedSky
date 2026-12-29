/* The rules bar (mount 'rulemeter', desktop and phone): always in view under the top bar (phone: the second line of the
   sticky header, scrolled sideways). Account badge, Balance, Available, Profit Target (evaluations), Drawdown Used, Daily
   Loss, the trader's own Risk Settings limits and a Stats link to the account's analytics. All figures are the engine's.
   prefs.meters.{target,drawdown,daily} (default on) hide a meter. */

import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd, countdown, lossPct, usedPct } from '../core/format.js';
import { bindTips } from '../markets/tip.js';
import { sizeText, ruleRows, lossTone, whole, acctNo, dayStale, UPDATING, statusPill } from './parts.js';
import { watchRules } from './rulewatch.js';
import { NAMES, pkeys, pmodel, isFinal, finalHtml } from './rulemeter.js';
import { hasRisk, openRiskSettings } from './risk.js';

const METER = { target: 'target', max: 'drawdown', daily: 'daily' };
const LABEL = { balance: 'Balance', available: 'Available', target: 'Profit Target', max: 'Drawdown Used', daily: 'Daily Loss' };
/* each limit flashes once a day */
const flashed = new Set();

const kindWord = (a) => (a.kind === 'practice' ? 'Practice' : a.kind === 'funded' ? 'Funded' : a.program === 'Competition' ? 'Comp' : 'Eval');
/* the end of the account number: FS-5K-2353 reads #2353 */
const shortId = (a) => '#' + String(acctNo(a)).replace(/^T(?=\d)/, '').split('-').pop();

/* Stats: the Portfolio's analytics for the account. Practice has none */
const hasStats = (a) => a.kind !== 'practice' && !!(a.fsAccount && a.fsAccount.id);
const statsHref = (a) => '#/portfolio/analytics?acct=' + encodeURIComponent(a.id);

/* which meters this account has, less the ones the trader hid */
function meterKeys(a, prefs) {
  const on1 = (prefs && prefs.meters) || {};
  const r = a.rules;
  if (!r) return [];
  return [a.kind === 'evaluation' && r.profitTarget && 'target', r.maxLoss && 'max', r.dailyLoss && 'daily'].filter((k) => k && on1[METER[k]] !== false);
}

function model(a, key, now) {
  if (key === 'balance' || key === 'available') return { value: a[key] == null ? '\u2014' : usd(a[key]), tone: '' };
  if (key === 'target') {
    const p = a.rules.profitTarget;
    const done = p.progress >= p.target;
    return { value: whole(p.progress) + ' / ' + whole(p.target), tone: done ? 'ok' : 'sk', frac: usedPct(p.progress / p.target) / 100 };
  }
  const rule = key === 'daily' ? a.rules.dailyLoss : a.rules.maxLoss;
  if (key === 'daily' && dayStale(a)) return { value: UPDATING, tone: '', frac: 0, tail: '\u00b7 Limit ' + whole(rule.limit), alert: false, day: rule.resetsAt || Math.floor(now / 86400000) };
  const frac = rule.used / rule.limit;
  const tail = key === 'daily' ? '\u00b7 Resets In ' + countdown(rule.resetsAt - now) : rule.type === 'trailing' && rule.floor != null ? '\u00b7 Floor ' + whole(rule.floor) : '';
  return { value: usd(rule.used) + ' / ' + (rule.limit != null ? whole(rule.limit) : '\u2014'), tone: lossTone(frac), frac, tail, alert: lossPct(frac) >= 90, day: rule.resetsAt || Math.floor(now / 86400000) };
}

export function mountRulesBar(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  el.classList.add('ac-rb', phone ? 'ac-rb-phone' : 'ac-rb-desk');
  /* no flash in the frozen preview, so screenshots stay the same */
  if (new URLSearchParams(location.search).get('freeze') === '1') el.classList.add('still');
  let key = null;

  const item = (k, label, meter) => {
    const tag = phone ? 'button type="button" data-open aria-haspopup="dialog"' : 'span' + (meter ? ' tabindex="0" data-tip=""' : '');
    return '<' + tag + ' class="ac-rbi" data-r="' + k + '"><span class="ac-rbl mu">' + label + ' <span class="ac-rbt" data-t></span></span><b class="num" data-v></b>' + (meter ? '<span class="ac-bar"><i></i></span>' : '') + '</' + (phone ? 'button' : 'span') + '>';
  };

  const paint = () => {
    const signedIn = ctx.store.get().session.signedIn;
    const a = signedIn ? ctx.account() : null;
    el.hidden = !a;
    if (!a) { key = null; el.innerHTML = ''; return; }
    /* an engine account not open yet: its state instead of the meters, as the dashboard shows it */
    const final = isFinal(a) || !!a.opening;
    /* a phone shows Daily Loss first: only the first meters are on screen without scrolling */
    const found = final ? [] : meterKeys(a, ctx.store.get().prefs);
    const meters = phone ? found.slice().reverse() : found;
    const mine = final ? [] : pkeys(a);
    const gear = !phone && !final && hasRisk(ctx, a);
    const next = [a.id, a.status, a.opening, meters.join(), mine.join(), gear, !!a.rules, a.label, hasStats(a)].join('|');
    if (next !== key) {
      key = next;
      const badge = '<span class="ac-rbb" title="' + esc(a.label + ' \u00b7 ' + acctNo(a)) + '"><b>' + kindWord(a) + (sizeText(a.startBalance) ? ' ' + sizeText(a.startBalance) : '') + '</b><span class="mu num">' + esc(shortId(a)) + '</span></span>';
      const money = ['balance', 'available'].map((k) => item(k, LABEL[k])).join('');
      const rules = meters.map((k) => item(k, LABEL[k], true)).join('') + mine.map((k) => item(k, NAMES[k][1], true)).join('');
      const none = !a.rules && !mine.length ? '<span class="ac-rbn mu">No Rules</span>' : '';
      /* a phone shows the limits first: the account bar above already names the account */
      const body = final ? badge + item('balance', LABEL.balance) + (a.opening ? statusPill(a) + (phone ? '' : '<span class="ac-rmf">' + esc(a.statusReason || '') + '</span>') : finalHtml(a, false)) : phone ? badge + rules + none + money : badge + money + rules + none;
      el.innerHTML = '<div class="ac-rbs" role="group" aria-label="Account rules">' + body + (phone && hasStats(a) ? '<a class="ac-rbst" data-stats>Stats ' + ICON.chevr + '</a>' : '') + '</div>'
        + (phone ? '' : '<div class="ac-rbx">' + (gear ? '<button type="button" class="ac-rmrs" data-risk title="Risk Settings">' + ICON.lock + '<span>Risk Settings</span></button>' : '') + (hasStats(a) ? '<a class="ac-rbst" data-stats title="Account Stats">Stats</a>' : '') + '</div>');
    }
    const stats = el.querySelector('[data-stats]');
    if (stats) stats.setAttribute('href', statsHref(a));
    const rows = ruleRows(a);
    for (const node of el.querySelectorAll('.ac-rbi')) {
      const k = node.dataset.r;
      const own = k.charAt(0) === 'p';
      const m = own ? pmodel(a, k, ctx.now()) : model(a, k, ctx.now());
      setText(node.querySelector('[data-v]'), m.value);
      setText(node.querySelector('[data-t]'), own ? (k === 'plock' ? '\u00b7 ' + m.tail : '') : m.tail || '');
      node.dataset.tone = m.tone || '';
      const bar = node.querySelector('.ac-bar');
      if (bar) {
        bar.className = 'ac-bar ' + (m.tone || '');
        bar.firstElementChild.style.width = (Math.max(0, Math.min(1, m.frac || 0)) * 100).toFixed(1) + '%';
      }
      const once = a.id + '|' + k + '|' + m.day;
      if (!m.alert) node.classList.remove('flash');
      else if (!flashed.has(once)) { flashed.add(once); node.classList.add('flash'); }
      if (phone || !bar) continue;
      const row = rows.find((r) => r.key === k);
      if (own) node.setAttribute('data-tip', m.tip);
      else if (row && row.stale) node.setAttribute('data-tip', 'Daily Loss: Updating. ' + row.tip);
      else if (row) node.setAttribute('data-tip', k === 'target' ? 'Profit Target ' + row.value + ' of ' + row.limit + (row.closed ? ' on your closed balance' : '') + '. ' + row.tip + ' ' + row.left + '.' : (k === 'daily' ? 'Daily Loss ' : 'Drawdown ') + lossPct(row.frac) + '% used, ' + row.value + ' left. ' + row.tip + ' ' + row.left + '.');
    }
  };

  watchRules(ctx);
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session', 'prefs'], paint),
    phone ? on(el, 'click', '[data-open]', () => ctx.sheet({ title: 'Rules', mount: 'rules-card', opts: { variant: 'page' } })) : bindTips(el),
    on(el, 'click', '[data-risk]', () => openRiskSettings(ctx))
  ];
  const t = setInterval(paint, 1000);
  return () => { clearInterval(t); offs.forEach((f) => f()); el.innerHTML = ''; };
}
