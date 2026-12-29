/* What a follower's result says to the trader (/tmp/team/copytrade/wording.md section 8). Mapped from the result's reason code;
   an unknown one gets the fallback. Raw server or engine text is never shown. */

/* other spellings of a code -> the key below */
const ALIAS = {
  insufficient_margin: 'margin', not_enough_margin: 'margin', min_size: 'too_small', min_notional: 'too_small', max_position: 'position_limit', position_cap: 'position_limit', size_cap: 'position_limit',
  oi_cap: 'open_interest', open_interest_limit: 'open_interest', personal: 'risk_settings', personal_lock: 'risk_settings', rule_limit: 'rule', not_offered: 'market_not_offered', unknown_market: 'market_not_offered',
  halted: 'market_paused', market_halted: 'market_paused', no_price: 'market_paused', pay_lock: 'payout', payout_requested: 'payout', account_inactive: 'inactive', not_active: 'inactive',
  account_locked: 'inactive', account_paused: 'inactive', close_only_copied: 'close_part', skipped: 'fallback', closing_part_only: 'close_part', nothing: 'noop', nothing_to_copy: 'noop', error: 'failed', system: 'failed', timeout: 'failed'
};

/* key -> [label, sentence(x)]; x: { amount '0.25 BTC' | '', pair 'BTC-USD', base 'BTC', status 'breached' | ... } */
const REASONS = {
  margin: ['Not Enough Margin', (x) => 'Not enough margin' + (x.amount ? ' for ' + x.amount : '') + '.'],
  too_small: ['Too Small', (x) => (x.amount ? x.amount + ' is' : 'This size is') + ' below ' + x.pair + '\u2019s minimum size.'],
  position_limit: ['Position Limit', (x) => 'Over this account\u2019s maximum position in ' + x.pair + '.'],
  open_interest: ['Open Interest Limit', (x) => 'Over this account\u2019s open interest limit for ' + x.pair + '.'],
  risk_settings: ['Your Risk Settings', () => 'Blocked by your risk settings on this account.'],
  rule: ['Rule Limit', () => 'This order would break a rule on this account.'],
  market_not_offered: ['Market Not Offered', (x) => x.pair + ' isn\u2019t offered on this account.'],
  close_only: ['Close Only', (x) => x.pair + ' is close-only. New positions can\u2019t be opened.'],
  market_paused: ['Market Paused', (x) => x.pair + ' wasn\u2019t trading at the time.'],
  payout: ['Payout Requested', () => 'This account has a payout request, so it can\u2019t open new positions. Closes still go through.'],
  inactive: ['Account Can\u2019t Trade', (x) => 'This account can\u2019t trade' + (x.status && x.status !== 'active' ? ' (' + x.status + ')' : '') + '.'],
  close_part: ['Close Only Copied', () => 'Only the closing part was copied, so this account didn\u2019t open the new side.'],
  noop: ['Nothing To Copy', () => 'No position to close on this account.'],
  late: ['Not Copied In Time', () => 'This order couldn\u2019t be copied in time, so it wasn\u2019t placed on this account. It won\u2019t be placed later.'],
  paused: ['Copying Paused', () => 'Copying was paused, so this order wasn\u2019t copied. It won\u2019t be placed later.'],
  copy_off: ['Copying Unavailable', () => 'Copy Trading isn\u2019t available right now, so new positions aren\u2019t copied. Closes, cancels and TP / SL changes still are. It won\u2019t be placed later.'],
  liquidity: ['Not Enough Liquidity', () => 'There wasn\u2019t enough in the order book to fill this size at the time. It won\u2019t be placed later.'],
  failed: ['Failed', () => 'Couldn\u2019t place the copy on this account. It won\u2019t be retried. Check this account.'],
  fallback: ['Skipped', () => 'This account couldn\u2019t take this order.']
};

export function reasonKey(r) {
  if (r.status === 'failed') return 'failed';
  if (r.status === 'noop') return 'noop';
  const raw = String(r.code || r.reason || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const k = ALIAS[raw] || raw;
  return REASONS[k] ? k : 'fallback';
}
export function reasonText(r, x) {
  const key = reasonKey(r);
  const [label, sentence] = REASONS[key];
  /* too small to place: the server's sentence names the amount unrounded (formatting it to the market's step would round it up) */
  const amount = (key === 'too_small' && (/^(\d[\d.,]* \S+) is below/.exec(r.reason || '') || [])[1]) || x.amount;
  return { label, text: sentence({ ...x, amount }) };
}
