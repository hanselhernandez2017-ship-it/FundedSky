/* The prop-rule figures of a position: Breach Price (accounts with loss rules) and Pass Price (evaluations with a target).
   The maths is core/breach.js. Table columns for desktop, label / value pairs for the phone cards. */

import { breachPrice, passPrice, targetLine } from '../core/breach.js';
import { price } from '../core/format.js';
import { esc } from '../core/dom.js';

export const BREACH_TIP = 'Estimate: the mark price at which this position alone would take you to your Daily Loss or Max Loss line, with today\u2019s equity and your other positions held as they are. Slippage and fees are not counted. \u2014 means it can\u2019t be reached.';
export const PASS_TIP = 'Estimate: closing this position at this price would bring your equity to the Profit Target, after the taker fee, with other positions at their current marks. Slippage is not counted. The target is measured on your closed balance: you pass once every position is closed.';
/* the Daily Loss line is not known yet today (rules.dailyLoss.stale): the Breach Price is for the Max Loss line only */
const STALE_TITLE = 'Max Loss line only: today\u2019s Daily Loss line is updating';
const RULE_NAME = { daily: 'Daily Loss', max: 'Max Loss' };
const DASH = '<span class="fa" title="Not reachable">\u2014</span>';

const hasBreach = (a) => !!(a && a.rules && (a.rules.dailyLoss || a.rules.maxLoss));
const hasPass = (a) => !!(a && a.kind === 'evaluation' && a.rules && a.rules.profitTarget);

const breachOf = (a, r) => breachPrice({ side: r.side, size: r.size, mark: r.markPrice, equity: a.equity, rules: a.rules });
const passOf = (ctx, a, r) => {
  const m = ctx.market(r.market);
  return passPrice({ side: r.side, size: r.size, mark: r.markPrice, equity: a.equity, line: targetLine(a), fee: m && m.takerFee });
};

function breachHtml(a, r, m) {
  const b = breachOf(a, r);
  if (!b) return DASH;
  const near = Math.abs(r.markPrice - b.price) / r.markPrice <= 0.05;
  const stale = !!(a.rules.dailyLoss && a.rules.dailyLoss.stale);
  return '<span class="num wa' + (near ? ' tb-near' : '') + '" title="' + (stale ? STALE_TITLE : RULE_NAME[b.rule] + ' line') + '">' + price(b.price, m) + (stale ? '<sup class="fa" aria-hidden="true">*</sup>' : '') + '</span>';
}
function passHtml(ctx, a, r, m) {
  const p = passOf(ctx, a, r);
  return p == null ? DASH : '<span class="num">' + price(p, m) + '</span>';
}

const head = (label, tip, id) => '<button class="tb-th tb-tip" data-sort="' + id + '" data-tip="' + esc(tip) + '">' + label + '</button>';

/* stacked: one column with Breach over Pass, for a narrow panel. Returns [] when the account has neither. */
export function ruleCols(ctx, M, stacked) {
  const a = ctx.account();
  const out = [];
  const br = hasBreach(a);
  const ps = hasPass(a);
  const bSort = (r) => { const b = br && breachOf(ctx.account(), r); return b ? b.price : 0; };
  if (stacked && br && ps) {
    return [{ id: 'breach', head: 'Breach / Pass', headHtml: head('Breach / Pass', BREACH_TIP + ' ' + PASS_TIP, 'breach'), sort: bSort, html: (r) => '<span class="tb-two">' + breachHtml(ctx.account(), r, M(r)) + passHtml(ctx, ctx.account(), r, M(r)) + '</span>' }];
  }
  if (br) out.push({ id: 'breach', head: 'Breach Price', headHtml: head('Breach Price', BREACH_TIP, 'breach'), sort: bSort, html: (r) => breachHtml(ctx.account(), r, M(r)) });
  if (ps) out.push({ id: 'pass', head: 'Pass Price', headHtml: head('Pass Price', PASS_TIP, 'pass'), sort: (r) => passOf(ctx, ctx.account(), r) || 0, html: (r) => passHtml(ctx, ctx.account(), r, M(r)) });
  return out;
}

/* phone cards: [[label, html]] to add to the grid */
export function ruleKv(ctx, r, m) {
  const a = ctx.account();
  const out = [];
  if (hasBreach(a)) out.push(['Breach Price', breachHtml(a, r, m)]);
  if (hasPass(a)) out.push(['Pass Price', passHtml(ctx, a, r, m)]);
  return out;
}
