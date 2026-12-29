/* The account card's parts (rules-card: under the ticket on desktop, the top of the phone Account sheet): Account Value,
   Today P&L, the Max Loss -> Start -> Target bar with equity marked, and the label / value rows. Numbers are the engine's
   (parts.js ruleRows for the rule wording); values update in place. */

import { setText } from '../core/dom.js';
import { usd, tone, lossPct, usedPct, num } from '../core/format.js';
import { ruleRows, whole, lossTone } from './parts.js';

const pos = (v, lo, hi) => (hi > lo ? Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100)) : 0);

/* the bar's ends: the max loss line, the starting balance and, on an evaluation, the target line. Without a target (funded)
   it runs to the start plus the loss limit, or further when equity is above that. null when the account has no loss line. */
export function rangeOf(a) {
  const r = a.rules;
  const line = r && (r.maxLoss || r.dailyLoss);
  if (!line || line.floor == null || !(line.floor >= 0) || !(a.startBalance > 0) || a.equity == null) return null;
  const lo = line.floor;
  const start = a.startBalance;
  const target = r.profitTarget ? start + r.profitTarget.target : null;
  const hi = target != null ? target : Math.max(start + (r.maxLoss && r.maxLoss.limit ? r.maxLoss.limit : start - lo), a.equity);
  return { lo, start, hi, target, max: !!r.maxLoss, at: pos(a.equity, lo, hi), mid: pos(start, lo, hi) };
}

export const valueHtml = () => '<div class="ac-val2"><span><span class="mu">Account Value</span><b class="num" data-k="eq"></b></span><span><span class="mu">Today P&amp;L</span><b class="num" data-k="today"></b></span></div>';

export function rangeHtml(a) {
  if (!rangeOf(a)) return '';
  return '<div class="ac-range" data-k="range" role="img"><span class="ac-rtrack"><i class="ac-rfill"></i><i class="ac-rstart"></i><i class="ac-rdot"></i></span>'
    + '<span class="ac-rends"><span class="ac-r0"><span class="mu" data-k="l0"></span> <b class="num" data-k="v0"></b></span><span class="ac-r1s"><span class="mu">Start</span> <b class="num" data-k="v1"></b></span>'
    + (a.rules.profitTarget ? '<span class="ac-r2t"><span class="mu">Target</span> <b class="num" data-k="v2"></b></span>' : '') + '</span></div>';
}

const kv = (key, label, extra = '') => '<div class="ac-kv" data-r="' + key + '"' + extra + '><span class="mu">' + label + '</span><b class="num" data-u></b></div>';
const LABEL = { target: 'Profit Target', daily: 'Daily Loss', max: 'Drawdown Used' };

/* the rule rows (Profit Target, Daily Loss, Drawdown Used), then Unrealized PnL and Margin Ratio */
export function ruleKvHtml(a) {
  const keys = ['target', 'daily', 'max'].filter((k) => ruleRows(a).some((r) => r.key === k));
  return keys.map((k) => kv(k, LABEL[k], ' tabindex="0" data-tip=""')).join('');
}
export const marginKvHtml = () => kv('upnl', 'Unrealized PnL') + kv('mratio', 'Margin Ratio', ' tabindex="0" data-tip="Maintenance margin as a share of account value. At 100% the account is closed out."');

export function marginRatio(a) {
  return a.maintenanceMargin != null && a.equity > 0 ? a.maintenanceMargin / a.equity : null;
}

export function paintValues(el, a) {
  const q = (k) => el.querySelector('[data-k="' + k + '"]');
  setText(q('eq'), usd(a.equity));
  const today = q('today');
  if (today) {
    setText(today, usd(a.todayPnl, { sign: true }));
    today.className = 'num ' + tone(a.todayPnl);
  }
  const g = rangeOf(a);
  const bar = q('range');
  if (g && bar) {
    const fill = bar.querySelector('.ac-rfill');
    fill.style.left = Math.min(g.at, g.mid).toFixed(1) + '%';
    fill.style.width = Math.abs(g.at - g.mid).toFixed(1) + '%';
    const down = a.equity < g.start;
    bar.classList.toggle('dn', down);
    bar.querySelector('.ac-rstart').style.left = g.mid.toFixed(1) + '%';
    bar.querySelector('.ac-r1s').style.left = Math.max(32, Math.min(68, g.mid)).toFixed(1) + '%';
    bar.querySelector('.ac-rdot').style.left = g.at.toFixed(1) + '%';
    setText(q('l0'), g.max ? 'Max Loss' : 'Daily Loss');
    setText(q('v0'), whole(g.lo));
    setText(q('v1'), whole(g.start));
    if (q('v2')) setText(q('v2'), whole(g.target));
    bar.setAttribute('aria-label', 'Account value ' + usd(a.equity) + ' between the loss line ' + whole(g.lo) + ' and ' + (g.target != null ? 'the target ' + whole(g.target) : 'the starting balance ' + whole(g.start)));
  }
  const upnl = el.querySelector('[data-r="upnl"] [data-u]');
  if (upnl) {
    setText(upnl, usd(a.unrealizedPnl, { sign: true }));
    upnl.className = 'num ' + tone(a.unrealizedPnl);
  }
  const mr = el.querySelector('[data-r="mratio"] [data-u]');
  if (mr) {
    const f = marginRatio(a);
    setText(mr, f == null ? '\u2014' : num(f * 100, 2) + '%');
    mr.className = 'num ' + (f == null ? '' : lossTone(f));
  }
}

/* "used / limit" for a loss rule, "progress / target" for the target; the tip keeps the rule's full wording */
export function ruleValue(a, r) {
  if (r.key === 'target') return { text: r.value + ' / ' + r.limit, tone: r.tone === 'ok' ? 'up' : '', pct: usedPct(r.frac) };
  const rule = r.key === 'daily' ? a.rules.dailyLoss : a.rules.maxLoss;
  if (r.stale) return { text: r.value, tone: '', pct: 0 };
  return { text: usd(rule.used) + ' / ' + (rule.limit != null ? whole(rule.limit) : '\u2014'), tone: r.tone === 'no' ? 'dn' : r.tone, pct: lossPct(r.frac) };
}

export function paintRuleKv(el, a) {
  for (const r of ruleRows(a)) {
    const row = el.querySelector('.ac-kv[data-r="' + r.key + '"]');
    if (!row) continue;
    const v = ruleValue(a, r);
    const u = row.querySelector('[data-u]');
    setText(u, v.text);
    u.className = 'num ' + v.tone;
    row.setAttribute('data-tip', r.stale ? 'Daily Loss: Updating. ' + r.tip : (r.key === 'target' ? 'Profit Target ' + r.value + ' of ' + r.limit + (r.closed ? ' on your closed balance' : '') : (r.key === 'daily' ? 'Daily Loss' : 'Drawdown') + ' ' + v.pct + '% used, ' + r.value + ' left') + '. ' + r.tip + ' ' + r.left + '.');
  }
}
