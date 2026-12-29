/* The landscape pill (mount 'rulemeter' variant 'pill'): one number, the limit that would be hit first. Desktop and phone
   show the rules bar instead (rulesbar.js), which shares the wording and the figures here. Hidden for practice accounts and
   signed out. Figures come from the 300 ms account snapshot in the store; only the reset countdown needs its own timer.
   Loss used: quiet below 75%, warning from 75%, red from 90% with one flash (the app's own thresholds). rulewatch.js sends
   the 90% and target notices. */

import { on, setText } from '../core/dom.js';
import { usd, clock, usedPct } from '../core/format.js';
import { watchRules, WARN_PCT, ALERT_PCT, leftText } from './rulewatch.js';

export const NAMES = { daily: ['Daily Loss Left', 'Daily Left'], max: ['Max Loss Left', 'Max Left'],
  /* the trader's own Risk Settings (the rules bar) */
  plock: ['Trading', 'Trading'], ploss: ['My Loss Limit Left', 'My Loss Left'], pprofit: ['To My Profit Lock', 'To Lock'], ptrades: ['Trades Today', 'Trades'] };
/* the Risk Settings items to show: a lock first, then each control that is on */
export function pkeys(a) {
  const p = a.personal;
  if (!p || p.available === false) return [];
  if (p.locked && p.lock) return ['plock'];
  return [p.lossLimit != null && 'ploss', p.profitLock != null && 'pprofit', p.maxTrades != null && 'ptrades'].filter(Boolean);
}
export function pmodel(a, key, now) {
  const p = a.personal;
  if (key === 'plock') return { value: 'Locked', tail: 'Unlocks in ' + clock(p.lock.until - now), frac: 1, tone: 'no', tip: p.lock.title + ': ' + p.lock.msg };
  if (key === 'ptrades') { const n = p.trades || 0; const f = n / p.maxTrades; return { value: n + ' / ' + p.maxTrades, tail: '', frac: f, tone: f >= 0.9 ? 'no' : f >= 0.75 ? 'wa' : '', tip: 'Max Trades Per Day (your own setting): ' + n + ' of ' + p.maxTrades + ' used. At the limit new trades lock until 00:00 UTC.' }; }
  if (key === 'pprofit') { const up = Math.max(0, p.today || 0); return { value: p.profitLeft != null ? toGo(Math.max(0, p.profitLeft)) : '\u2013', tail: 'to go', frac: up / p.profitLock, tone: 'sk', tip: 'Daily Profit Lock (your own setting): at ' + usd(p.profitLock, { d: 0 }) + ' up today your positions close and new trades lock until 00:00 UTC.' }; }
  const used = Math.max(0, -(p.today || 0)); const f = used / p.lossLimit; const pct = usedPct(f);
  return { value: p.lossLeft != null ? leftText(Math.max(0, p.lossLeft)) : '\u2013', tail: '', frac: f, tone: pct >= ALERT_PCT ? 'no' : pct >= WARN_PCT ? 'wa' : '', tip: 'Personal Daily Loss Limit (your own setting): ' + usd(used) + ' lost today of ' + usd(p.lossLimit, { d: 0 }) + '. At the limit your positions close and new trades lock until 00:00 UTC. Reaching it does not fail the account by itself.' };
}

const toGo = (v) => usd(Math.ceil(v - 1e-6), { d: 0 });
export const isFinal = (a) => a.status === 'breached' || a.status === 'passed';

export function finalHtml(a, short) {
  const bad = a.status === 'breached';
  const funded = a.kind === 'funded';
  const pill = '<span class="pill ' + (bad ? 'no' : 'sk') + '">' + (bad ? (funded ? 'Closed By Rule' : 'Breached') : 'Passed') + '</span>';
  const text = bad ? (funded ? 'Closed By Rule' : 'Account Breached') + ' \u00b7 Read Only' : 'Account Passed \u00b7 Read Only';
  return short ? pill : pill + '<span class="ac-rmf">' + text + '</span>';
}

/* the limit that would be hit first: Max Loss when it has less room than the day's and is 75% used, else Daily Loss */
function pillKey(a) {
  const { dailyLoss: d0, maxLoss: m } = a.rules;
  /* Daily Loss still updating (today's start not in yet): the pill shows Max Loss */
  const d = d0 && !d0.stale ? d0 : null;
  const maxHot = !!m && usedPct(m.used / m.limit) >= WARN_PCT;
  const maxFirst = !!m && (!d || m.left < d.left);
  if (!d || (maxHot && maxFirst)) return m ? 'max' : null;
  return 'daily';
}

export function mountRuleMeter(el, ctx) {
  el.classList.add('ac-rm', 'ac-rm-land');
  /* no flash in the frozen preview, so screenshots stay the same */
  if (new URLSearchParams(location.search).get('freeze') === '1') el.classList.add('still');
  let key = null;
  let flashedFor = '';

  const paint = () => {
    const a = ctx.store.get().session.signedIn ? ctx.account() : null;
    const show = !!(a && a.rules);
    el.hidden = !show;
    if (!show) { key = ''; el.innerHTML = ''; return; }
    const k = isFinal(a) ? null : pillKey(a);
    const next = [a.id, a.status, k].join('|');
    if (next !== key) {
      key = next;
      el.innerHTML = '<button type="button" class="ac-rmb" aria-haspopup="dialog">' + (isFinal(a) ? finalHtml(a, true)
        : k ? '<span class="ac-rmi" data-r="' + k + '"><span class="ac-rml mu">' + NAMES[k][1] + '</span><b class="num" data-v></b><span class="ac-bar"><i></i></span></span>' : '') + '</button>';
    }
    const box = el.firstElementChild;
    if (!k) { box.setAttribute('aria-label', (a.status === 'breached' ? (a.kind === 'funded' ? 'Closed by rule, read only' : 'Account Breached, read only') : 'Account Passed, read only') + '. Open rules'); return; }
    const rule = k === 'daily' ? a.rules.dailyLoss : a.rules.maxLoss;
    const frac = rule.used / rule.limit;
    const pct = usedPct(frac);
    const tone = pct >= ALERT_PCT ? 'no' : pct >= WARN_PCT ? 'wa' : '';
    const item = box.firstElementChild;
    const value = leftText(rule.left);
    setText(item.querySelector('[data-v]'), value);
    item.dataset.tone = tone;
    const once = a.id + '|' + k + '|' + (rule.resetsAt || Math.floor(ctx.now() / 86400000));
    if (pct < ALERT_PCT) item.classList.remove('flash');
    else if (flashedFor !== once) { flashedFor = once; item.classList.add('flash'); }
    const bar = item.lastElementChild;
    bar.className = 'ac-bar ' + tone;
    bar.firstElementChild.style.width = (Math.max(0, Math.min(1, frac || 0)) * 100).toFixed(1) + '%';
    box.setAttribute('aria-label', NAMES[k][0] + ' ' + value + '. Open rules');
  };

  watchRules(ctx);
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    on(el, 'click', '.ac-rmb', () => ctx.sheet({ title: 'Rules', mount: 'rules-card', opts: { variant: 'page' } }))
  ];
  return () => { offs.forEach((f) => f()); el.innerHTML = ''; };
}
