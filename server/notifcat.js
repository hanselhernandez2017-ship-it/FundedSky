// Notification bell categories (SkyX Trading Settings › Notification Bell). The category is worked out from the title and link
// when the list is read, so older notifications are covered and the table needs no change. A notice with no category is
// always listed: payments, payouts, identity, security, support, staff announcements, account closures and pauses. Only the
// bell is filtered: emails and SkyX's pop-up messages are not touched. The choice is users.settings.bellOff.
'use strict';

const IDS = ['trading', 'risk', 'challenge', 'milestones', 'funded'];

// never filtered, whatever the title says (Copy Trading notices included: some are the only notice that a copied position or
// order still needs the trader, or that staff stopped copying)
const ALWAYS = /^(payout |support\b|review of |trading paused on |trading resumed on |you were removed from )|breached|closed for|\bclosed$|^copy(ing)?\b|^copies cancelled|^account stopped copying/i;
const RULES = [
  ['risk', /loss limit|max loss floor|position size rule|to keep it open$|^personal daily loss limit reached|^daily profit lock reached|^max trades per day reached|^lock me out reached/i],
  ['trading', /^(take profit|stop loss|take profit and stop loss) replaced on |^stop loss moved on |^waiting orders cancelled|^orders cancelled on/i],
  ['funded', /^you're funded|^sign your funded agreement|^pay the activation fee/i],
  ['milestones', /^you passed |^you won |certificate is ready|badge unlocked$/i],
  ['challenge', /^your account \S+ is ready$|has been reset$|^rules updated on |more inactivity day|has started$|has ended$| moved to skyx$|^you are back in /i]
];

function category(n) {
  const title = String((n && n.title) || '');
  const go = String((n && n.go) || '').split(/[?#]/)[0];
  if (['payouts', 'support', 'billing', 'settings'].includes(go) || ALWAYS.test(title)) return null;
  const hit = RULES.find(([, re]) => re.test(title));
  if (hit) return hit[0];
  return go === 'competitions' && / was cancelled$/.test(title) ? 'challenge' : null;
}

const offList = (v) => (Array.isArray(v) ? IDS.filter((id) => v.includes(id)) : []);
const visible = (list, off) => (off.length ? list.filter((n) => !off.includes(category(n))) : list);

module.exports = { IDS, category, offList, visible };
