/* Live rule meter: the selected account's Daily Loss left, Max Loss left and the distance to the Profit Target, always in
   view. Mount 'rulemeter'; variants: '' (desktop strip), 'phone' (one line, opens the rules), 'pill' (phone landscape).
   Hidden for practice accounts and signed out. Figures come from the 300 ms account snapshot in the store; only the reset
   countdown needs its own timer. Loss used: quiet below 75%, warning from 75%, red from 90% with one flash (the app's
   own thresholds). rulewatch.js sends the 90% and target notices. */

import { on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd, clock, usedPct } from '../core/format.js';
import { bindTips } from '../markets/tip.js';
import { ruleRows } from './parts.js';
import { watchRules, WARN_PCT, ALERT_PCT, leftText } from './rulewatch.js';
import { hasRisk, openRiskSettings } from './risk.js';

const PILL = ['pill', 'land', 'landscape'];
const NAMES = { daily: ['Daily Loss Left', 'Daily Left'], max: ['Max Loss Left', 'Max Left'], target: ['Profit Target', 'Target'],
  /* the trader's own Risk Settings (desktop strip only) */
  plock: ['Risk Settings Lock', 'Locked'], ploss: ['My Loss Limit Left', 'My Loss Left'], pprofit: ['To My Profit Lock', 'To Lock'], ptrades: ['Trades Today', 'Trades'] };
/* the Risk Settings items to show: a lock first, then each control that is on */
function pkeys(a) {
  const p = a.personal;
  if (!p || p.available === false) return [];
  if (p.locked && p.lock) return ['plock'];
  return [p.lossLimit != null && 'ploss', p.profitLock != null && 'pprofit', p.maxTrades != null && 'ptrades'].filter(Boolean);
}
function pmodel(a, key, now) {
  const p = a.personal;
  if (key === 'plock') return { value: 'Locked', tail: 'Unlocks in ' + clock(p.lock.until - now), frac: 1, tone: 'no', tip: p.lock.title + ': ' + p.lock.msg };
  if (key === 'ptrades') { const n = p.trades || 0; const f = n / p.maxTrades; return { value: n + ' / ' + p.maxTrades, tail: '', frac: f, tone: f >= 0.9 ? 'no' : f >= 0.75 ? 'wa' : '', tip: 'Max Trades Per Day (your own setting): ' + n + ' of ' + p.maxTrades + ' used. At the limit new trades lock until 00:00 UTC.' }; }
  if (key === 'pprofit') { const up = Math.max(0, p.today || 0); return { value: p.profitLeft != null ? toGo(Math.max(0, p.profitLeft)) : '\u2013', tail: 'to go', frac: up / p.profitLock, tone: 'sk', tip: 'Daily Profit Lock (your own setting): at ' + usd(p.profitLock, { d: 0 }) + ' up today your positions close and new trades lock until 00:00 UTC.' }; }
  const used = Math.max(0, -(p.today || 0)); const f = used / p.lossLimit; const pct = usedPct(f);
  return { value: p.lossLeft != null ? leftText(Math.max(0, p.lossLeft)) : '\u2013', tail: '', frac: f, tone: pct >= ALERT_PCT ? 'no' : pct >= WARN_PCT ? 'wa' : '', tip: 'Personal Daily Loss Limit (your own setting): ' + usd(used) + ' lost today of ' + usd(p.lossLimit, { d: 0 }) + '. At the limit your positions close and new trades lock until 00:00 UTC. Reaching it does not fail the account by itself.' };
}

const toGo = (v) => usd(Math.ceil(v - 1e-6), { d: 0 });
const isFinal = (a) => a.status === 'breached' || a.status === 'passed';
/* each limit flashes once a day */
const flashed = new Set();

/* Which items a variant shows. Phone: Daily Loss and the target; Max Loss takes the target's place when it is the tighter
   limit (less money left, or 75% used) or there is no target. Landscape: one number, the limit that would be hit first. */
function keys(a, mode) {
  if (!a.rules) return [];
  const { dailyLoss: d, maxLoss: m, profitTarget } = a.rules;
  const has = [d && 'daily', m && 'max', profitTarget && 'target'].filter(Boolean);
  const maxFirst = !!m && (!d || (m.left < d.left));
  const maxHot = !!m && usedPct(m.used / m.limit) >= WARN_PCT;
  if (mode === 'pill') return has.slice(0, 2).filter((k) => k === (!d || (maxHot && maxFirst) ? 'max' : 'daily'));
  if (mode === 'phone' && d && m) return ['daily', maxHot || maxFirst || !profitTarget ? 'max' : 'target'];
  return mode === 'phone' ? has.slice(0, 2) : has;
}

/* -> { value, tail, frac, tone, alert, day } for one item */
function model(a, key, now) {
  if (key === 'target') {
    const p = a.rules.profitTarget;
    const done = p.progress >= p.target;
    return { value: done ? 'Reached' : toGo(p.left), tail: done ? '' : 'to go', frac: usedPct(p.progress / p.target) / 100, tone: done ? 'ok' : 'sk' };
  }
  const rule = key === 'daily' ? a.rules.dailyLoss : a.rules.maxLoss;
  const frac = rule.used / rule.limit;
  const pct = usedPct(frac);
  const tone = pct >= ALERT_PCT ? 'no' : pct >= WARN_PCT ? 'wa' : '';
  return { value: leftText(rule.left), tail: key === 'daily' ? 'Resets in ' + clock(rule.resetsAt - now) : '', frac, tone, day: rule.resetsAt || Math.floor(now / 86400000), alert: pct >= ALERT_PCT };
}

function itemHtml(key, mode) {
  const [long, short] = NAMES[key];
  const tail = mode === '' || key === 'daily' ? '<span class="ac-rmt mu" data-t></span>' : '';
  return '<span class="ac-rmi" data-r="' + key + '"' + (mode === '' ? ' tabindex="0" data-tip=""' : '') + '>'
    + '<span class="ac-rml mu">' + (mode === '' ? '<span class="long">' + long + '</span><span class="short">' + short + '</span>' : short) + '</span>'
    + '<b class="num" data-v></b>' + tail + '<span class="ac-bar"><i></i></span></span>';
}

function finalHtml(a, mode) {
  const bad = a.status === 'breached';
  const funded = a.kind === 'funded';
  const pill = '<span class="pill ' + (bad ? 'no' : 'sk') + '">' + (bad ? (funded ? 'Closed By Rule' : 'Breached') : 'Passed') + '</span>';
  const text = bad ? (funded ? 'Closed By Rule' : 'Account Breached') + ' \u00b7 Read Only' : 'Account Passed \u00b7 Read Only';
  return mode === 'pill' ? pill : pill + '<span class="ac-rmf">' + text + '</span>';
}

export function mountRuleMeter(el, ctx, opts) {
  const mode = opts.variant === 'phone' ? 'phone' : PILL.includes(opts.variant) ? 'pill' : '';
  const tap = mode !== '';
  el.classList.add('ac-rm', 'ac-rm-' + (mode === 'pill' ? 'land' : mode || 'bar'));
  /* no flash in the frozen preview, so screenshots stay the same */
  if (new URLSearchParams(location.search).get('freeze') === '1') el.classList.add('still');
  let key = null;

  const paint = () => {
    const a = ctx.store.get().session.signedIn ? ctx.account() : null;
    /* desktop: also on Practice when a Risk Settings control is on */
    const mine = a && mode === '' ? pkeys(a) : [];
    const show = !!(a && (a.rules || mine.length));
    el.hidden = !show;
    if (!show) { if (key !== '') { key = ''; el.innerHTML = ''; } return; }
    const list = isFinal(a) ? [] : keys(a, mode).concat(mine);
    const gear = mode === '' && !isFinal(a) && hasRisk(ctx, a);
    const next = [a.id, a.status, list.join(), gear].join('|');
    /* with Risk Settings items too, the strip uses short labels and drops the tails so nothing overlaps */
    el.classList.toggle('ac-rm-many', mode === '' && list.length + (gear ? 1 : 0) > 4);
    if (next !== key) {
      key = next;
      const body = isFinal(a) ? finalHtml(a, mode) : list.map((k) => itemHtml(k, mode)).join('');
      el.innerHTML = tap
        ? '<button type="button" class="ac-rmb" aria-haspopup="dialog">' + body + (mode === 'phone' ? ICON.chevr : '') + '</button>'
        : '<div class="ac-rmb" role="group" aria-label="Rule limits">' + body + (gear ? '<button type="button" class="ac-rmrs" data-risk title="Risk Settings">' + ICON.lock + '<span>Risk Settings</span></button>' : '') + '</div>';
    }
    const box = el.firstElementChild;
    const said = [];
    const rows = ruleRows(a);
    for (const k of list) {
      const item = box.querySelector('[data-r="' + k + '"]');
      const m = NAMES[k] && k.charAt(0) === 'p' ? pmodel(a, k, ctx.now()) : model(a, k, ctx.now());
      setText(item.querySelector('[data-v]'), m.value);
      const t = item.querySelector('[data-t]');
      if (t) setText(t, m.tail);
      item.dataset.tone = m.tone;
      const once = a.id + '|' + k + '|' + m.day;
      if (!m.alert) item.classList.remove('flash');
      else if (!flashed.has(once)) { flashed.add(once); item.classList.add('flash'); }
      const bar = item.lastElementChild;
      bar.className = 'ac-bar ' + m.tone;
      bar.firstElementChild.style.width = (Math.max(0, Math.min(1, m.frac || 0)) * 100).toFixed(1) + '%';
      said.push(NAMES[k][0] + ' ' + m.value);
      const row = rows.find((r) => r.key === k);
      if (!tap && m.tip) item.setAttribute('data-tip', m.tip);
      if (!tap && row) item.setAttribute('data-tip', k === 'target' ? row.label + ' ' + row.value + ' of ' + row.limit + '. ' + row.tip : row.head + ' ' + row.value + '. ' + row.left + '. ' + row.tip);
    }
    if (isFinal(a)) {
      box.title = a.statusReason || '';
      said.push(a.status === 'breached' ? (a.kind === 'funded' ? 'Closed by rule, read only' : 'Account Breached, read only') : 'Account Passed, read only');
    }
    if (tap) box.setAttribute('aria-label', said.join(', ') + '. Open rules');
  };

  watchRules(ctx);
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    tap ? on(el, 'click', '.ac-rmb', () => ctx.sheet({ title: 'Rules', mount: 'rules-card', opts: { variant: 'page' } })) : bindTips(el),
    on(el, 'click', '[data-risk]', () => openRiskSettings(ctx))
  ];
  const t = setInterval(paint, 1000);
  return () => { clearInterval(t); offs.forEach((f) => f()); el.innerHTML = ''; };
}
