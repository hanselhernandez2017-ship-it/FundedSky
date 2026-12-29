/* The badge an account in a Copy Trading group shows in the account list (in place of "Active"). */
import { ICON } from '../core/icons.js';
import { esc } from '../core/dom.js';

/* ×2.0, ×0.5, ×0.25: follower size as a share of the leader's */
export function fmtScale(s) {
  if (!(s > 0)) return '';
  const t = String(Math.round(s * 100) / 100);
  return '\u00d7' + (t.indexOf('.') < 0 ? t + '.0' : t);
}

const pill = (cls, icon, text, tip) => '<span class="pill cp-pill ' + cls + '"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + (icon || '') + text + '</span>';

/* '' when the account is in no group. leaderNo: the leader's account number, for the tooltip */
export function copyPill(a, leaderNo = '') {
  const c = a && a.copy;
  if (!c) return '';
  const paused = c.status === 'paused';
  if (c.role === 'leader') return paused ? pill('wa', ICON.pause, 'Leader \u00b7 Paused') : pill('sk', ICON.crown, 'Leader');
  if (!c.on) return pill('line', ICON.copy, 'Copy Off', 'Switched off: no new copies. Its positions stay open.');
  if (paused) return pill('line', ICON.pause, 'Paused \u00b7 ' + fmtScale(c.scale));
  return pill('line', ICON.copy, 'Following \u00b7 ' + fmtScale(c.scale), 'Copies ' + (leaderNo || 'the leader') + ' at ' + fmtScale(c.scale) + ', by account size. Keeps its own rules.');
}
