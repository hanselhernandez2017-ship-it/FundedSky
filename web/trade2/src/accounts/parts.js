/* Shared account wording and small pieces. All figures come from the engine Account object (ENGINE.md › Account).
   Rule wording goes through SUP + LEG before it goes live. */

import { esc } from '../core/dom.js';
import { usd, usedPct, lossPct, STATUS_LABEL, STATUS_TONE, OPENING_NAME, openingName } from '../core/format.js';

export const WARN_AT = 0.75;
export const DANGER_AT = 0.9;

export function phaseLabel(a) {
  if (a.kind === 'practice') return 'Practice';
  if (a.kind === 'funded') return 'Funded';
  /* a competition has no phases */
  if (a.program === 'Competition') return 'Competition';
  if (a.phase === '2-step-2') return 'Phase 2';
  return 'Phase 1';
}

/* " · Phase 2" after the name, unless the name already says it ("Practice Account", "Funded 50K", a label with the phase) */
export function phaseSuffix(a) {
  const ph = phaseLabel(a);
  return String(a.label || '').toLowerCase().includes(ph.toLowerCase()) ? '' : ph;
}

export function sizeText(v) {
  if (!(v > 0)) return '';
  if (v >= 1e6) return +(v / 1e6).toFixed(2) + 'M';
  return v >= 1000 ? +(v / 1000).toFixed(1) + 'K' : String(v);
}

/* The label split around the account size, so the size always shows and only the words around it are cut short. A label
   without its size ("Practice") gets it after the name. short: drop a trailing word the phase pill beside it already says. */
export function nameParts(a, short = false) {
  const label = String(a.label || '');
  const size = sizeText(a.startBalance);
  if (!size) return { head: label, size: '', tail: '' };
  const full = Math.round(a.startBalance).toLocaleString('en-US');
  const re = new RegExp('(^|\\s)(\\$?(?:' + size.replace('.', '\\.') + '|' + full + '))(?=$|\\s)', 'i');
  const m = re.exec(label);
  if (!m) return { head: label, size, tail: '' };
  const tail = label.slice(m.index + m[0].length).trim();
  return { head: label.slice(0, m.index).trim(), size, tail: short && tail.toLowerCase() === phaseLabel(a).toLowerCase() ? '' : tail };
}

export function nameText(a) {
  const p = nameParts(a);
  return [p.head, p.size, p.tail].filter(Boolean).join(' ');
}

export function nameHtml(a, short = false) {
  const p = nameParts(a, short);
  return '<span class="ac-name">' + (p.head ? '<span class="ac-nm">' + esc(p.head) + '</span>' : '') + (p.size ? '<span class="ac-sz">' + esc(p.size) + '</span>' : '') + (p.tail ? '<span class="ac-nm ac-tl">' + esc(p.tail) + '</span>' : '') + '</span>';
}

/* the number the dashboard shows for the account (FS-50K-6715); Practice has none there, so it shows its trading id */
export const acctNo = (a) => String((a.fsAccount && a.fsAccount.id) || a.id);

/* the closed balance; equity stays on the rules card and in the portfolio */
export const balanceText = (a) => (a.balance == null ? '\u2014' : usd(a.balance));

/* an engine account not open yet (a.opening): the dashboard's words, Opening or Setup Problem (core/format.js) */
export { OPENING_NAME, openingName };

export function statusPill(a) {
  if (a.opening) return '<span class="pill ' + (a.opening === 'setup' ? 'no' : 'wa') + '">' + esc(openingName(a)) + '</span>';
  /* only an engine full pause (a.stop 'pause') reads Paused; an engine halt, a closed or liquidated account keep Halted */
  const k = a.status === 'halted' && a.stop === 'pause' ? 'paused' : a.status;
  return '<span class="pill ' + (STATUS_TONE[k] || '') + '">' + esc(STATUS_LABEL[k] || k) + '</span>';
}

/* Daily Loss while today's 00:00 UTC start has not come from the trading engine (rules.dailyLoss.stale): no room or level is shown
   from yesterday's base, the same as the dashboard */
export const UPDATING = 'Updating';
export const UPDATING_WHY = 'Today\u2019s 00:00 UTC start is on its way';
export const dayStale = (a) => !!(a && a.rules && a.rules.dailyLoss && a.rules.dailyLoss.stale);

export const readOnly = (a) => a.status === 'breached' || a.status === 'passed';

/* Loss used: --t2 below 75%, --wa 75-89%, --no from 90%. Never green for loss used. */
export function lossTone(f) {
  return f >= DANGER_AT ? 'no' : f >= WARN_AT ? 'wa' : '';
}

/* the shared percent helper, so every screen shows the same whole number */
export { usedPct };

export const whole = (n) => usd(n, { d: 0 });

/* money left is rounded down, so the room is never overstated */
export const leftText = (v) => usd(Math.floor(v + 1e-6), { d: 0 });

/* The room before a loss floor, and the line that explains it. The gain or loss in the line is the shown figure minus the
   limit, so the two always add up. 'daily' counts from the day's starting equity, a static Max Loss from the starting
   balance, a trailing one from the highest closed balance until its floor reaches the starting balance.
   -> { left, why } */
export function lossRoom(a, key) {
  const daily = key === 'daily';
  const rule = daily ? a.rules.dailyLoss : a.rules.maxLoss;
  const raw = rule.left;
  if (daily && (rule.stale || raw == null)) return { left: UPDATING, why: UPDATING_WHY };
  const left = leftText(raw);
  const limit = whole(rule.limit);
  if (raw <= 0) return { left, why: (daily ? 'Today\u2019s loss' : 'Loss') + ' reached the ' + limit + ' limit' };
  const trailing = !daily && rule.type === 'trailing';
  if (trailing && rule.floor >= a.startBalance - 1e-6) return { left, why: 'Trailing stopped at ' + whole(a.startBalance) };
  const diff = Math.floor(raw + 1e-6) - Math.round(rule.limit);
  const head = (trailing ? 'Trailing limit ' : 'Limit ') + limit;
  if (!diff) return { left, why: head };
  const amount = whole(Math.abs(diff));
  const what = trailing ? amount + (diff > 0 ? ' above' : ' below') + ' peak balance'
    : (daily ? 'today\u2019s ' : 'total ') + (diff > 0 ? 'gain ' : 'loss ') + amount;
  return { left, why: head + (diff > 0 ? ' + ' : ' \u2212 ') + what };
}

/* The rules of one account as rows: { key, label, head, value, limit, frac, tone, left, tip }. For the loss rules value is
   the room left (frac is still the share used, for the bar) and left is the line that explains it. */
export function ruleRows(a) {
  const r = a.rules;
  if (!r) return [];
  const out = [];
  if (r.dailyLoss && dayStale(a)) {
    out.push({ key: 'daily', label: 'Daily Loss', head: 'Daily Loss Left', value: UPDATING, limit: whole(r.dailyLoss.limit), frac: 0, tone: '', left: UPDATING_WHY, stale: true,
      tip: 'Today\u2019s 00:00 UTC starting equity is still on its way from the trading platform, so Daily Loss Left and its level show again once it arrives. Your ' + whole(r.dailyLoss.limit) + ' limit still applies.' });
  } else if (r.dailyLoss) {
    const df = r.dailyLoss.used / r.dailyLoss.limit;
    /* an evaluation fails ("Breached"); a funded account is closed (Terms 4.3) */
    const ends = a.kind === 'funded' ? 'Closes the account' : 'Breached';
    const room = lossRoom(a, 'daily');
    out.push({ key: 'daily', label: 'Daily Loss', head: 'Daily Loss Left', value: room.left, limit: whole(r.dailyLoss.limit), frac: df, tone: lossTone(df), left: room.why,
      tip: ends + ' if equity falls to ' + usd(r.dailyLoss.floor) + ' before 00:00 UTC. Measured from the day\u2019s starting equity: the higher of your balance and your equity at 00:00 UTC. It resets then.' });
  }
  if (r.maxLoss) {
    const mf = r.maxLoss.used / r.maxLoss.limit;
    const room = lossRoom(a, 'max');
    out.push({ key: 'max', label: 'Max Loss', head: 'Max Loss Left', value: room.left, limit: whole(r.maxLoss.limit), frac: mf, tone: lossTone(mf), left: room.why,
      tip: r.maxLoss.type === 'trailing'
        ? 'Closes the account if equity falls to ' + usd(r.maxLoss.floor) + ' at any time. This line follows your highest closed balance and stops at your starting balance of ' + usd(a.startBalance) + '.'
        : (a.kind === 'funded' ? 'Closes the account' : 'Breached') + ' if equity falls to ' + usd(r.maxLoss.floor) + ' at any time. Measured from your starting balance of ' + usd(a.startBalance) + '.' });
  }
  if (r.profitTarget) {
    const p = r.profitTarget;
    const done = p.progress >= p.target;
    /* basis 'closed' (engine accounts): the figure is the closed balance, as the engine passes on; open positions count once closed.
       What is left at today's prices is added to the tip when it differs. */
    const closed = p.basis === 'closed';
    const open = closed && a.positionsCount > 0;
    const atPrices = open && p.equityLeft != null && Math.round(p.equityLeft) !== Math.round(p.left) ? ' At today\u2019s prices, with your open positions: ' + (p.equityLeft > 0 ? usd(p.equityLeft) + ' to go.' : 'reached.') : '';
    out.push({ key: 'target', label: 'Profit Target', head: 'Profit Target', value: whole(p.progress), limit: whole(p.target), frac: p.progress / p.target, tone: done ? 'ok' : 'sk',
      left: done ? (open ? 'Reached On Closed Balance' : 'Target Reached') : usd(p.left) + ' to go' + (closed ? ' on closed balance' : ''), closed,
      tip: 'Reached when your closed balance is ' + usd(a.startBalance + p.target) + ' or more with no open positions.' + (closed ? ' Progress is on your closed balance; open positions count once closed.' : '') + atPrices });
  }
  return out;
}
