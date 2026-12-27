/* Rule notices for the selected account: Daily / Max Loss at 75% and at 90% used (once per level and UTC day each; the shell
   does not show the engine's own warning, so this is the one source, keys rule-daily-<id> / rule-max-<id>), and the
   Profit Target reached while positions are still open (once per account; the pass itself is the engine's event). Started once by the first rule meter or banner and kept for the life of the
   app, so it works on screens that show neither. What was sent is remembered in "fs.t2.ruleSeen". */

import { createStore } from '../core/store.js';
import { notify } from '../core/notify.js';
import { usd, usedPct } from '../core/format.js';
import { WARN_AT, DANGER_AT } from './parts.js';

/* the app's own rule thresholds: warning colour, then red with one flash and a notice */
export const WARN_PCT = WARN_AT * 100;
export const ALERT_PCT = DANGER_AT * 100;

/* money left is rounded down, so the room is never overstated */
export const leftText = (v) => usd(Math.floor(v + 1e-6), { d: 0 });

const seen = createStore({ ruleSeen: {} }, ['ruleSeen']);
let started = null;

function check(ctx) {
  if (!ctx.store.get().session.signedIn) return;
  const a = ctx.account();
  if (!a || !a.rules) return;
  const all = seen.get().ruleSeen || {};
  const rec = { ...all[a.id] };
  let changed = false;
  const day = a.rules.dailyLoss ? a.rules.dailyLoss.resetsAt : Math.floor(ctx.now() / 86400000);
  if (rec.day !== day) { rec.day = day; rec.daily = 0; rec.max = 0; changed = true; }

  /* a breached or paused account has its own message from the engine */
  if (a.status === 'active' || a.status === 'close-only' || a.status === 'payout-review') {
    for (const [k, rule, name, tail] of [['daily', a.rules.dailyLoss, 'Daily Loss', ' left today'], ['max', a.rules.maxLoss, 'Max Loss', ' left']]) {
      if (!rule || !(rule.limit > 0) || rule.left <= 0) continue;
      const pct = usedPct(rule.used / rule.limit);
      const level = pct >= ALERT_PCT ? ALERT_PCT : pct >= WARN_PCT ? WARN_PCT : 0;
      if (!level || (rec[k] || 0) >= level) continue;
      rec[k] = level;
      changed = true;
      notify('rule', { title: name + ' ' + level + '% Used', body: leftText(rule.left) + tail, tone: 'wa', key: 'rule-' + k + '-' + a.id });
    }
  }

  /* with nothing open the engine passes the account and sends the notice itself */
  const p = a.rules.profitTarget;
  if (p && !rec.target && p.progress >= p.target && a.positionsCount && a.status !== 'passed' && a.status !== 'breached') {
    rec.target = true;
    changed = true;
    notify('rule', { title: 'Target Met On Closed Balance', body: 'Close your open positions to pass. A loss on them can take you back below the target.', tone: 'up', key: 'target-' + a.id, sound: 'tp' });
  }
  if (changed) seen.set({ ruleSeen: { ...all, [a.id]: rec } });
}

export function watchRules(ctx) {
  if (started === ctx) return;
  started = ctx;
  ctx.store.watch(['accounts', 'accountId', 'session'], () => check(ctx));
  /* after the shell has mounted, so its notice listener is there */
  setTimeout(() => check(ctx), 0);
}
