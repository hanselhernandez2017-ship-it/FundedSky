'use strict';
// Paper Trading Engine (PTE) identifiers. Every id we send to the engine is built here, so the vendor only ever sees opaque ids
// (never an email or a name) and every id matches the engine's pattern [A-Za-z0-9._:-]{1,64}.
//   account    fs-<accounts.id>          (accounts.id is text such as FS-100K-1001)
//   practice   px-u<users.id>-<n>        (later; practice stays on our engine for now)
//   trader     u<users.id>               (token subject and traderId)
//   staff      staff:<users.id>          (reviewer token subject, minted only inside an authenticated staff request)
//   platform   fs-backend                (platform token subject)
//   payout     fs-pay-<payouts.id>
//   adjustment fs-adj-<audit id>, fs-card-<user_cards.id>
//   rules      fs-rules-<pte_rule_edits.id>   (requestId of a staff rule change, POST /rules; the same on every retry)
// Builders throw on bad input (a programming error, never trader input); parsers return null.

const RE = /^[A-Za-z0-9._:-]{1,64}$/;
// "." and ".." match the pattern but would change a URL path, so they are never valid ids
const valid = (s) => typeof s === 'string' && RE.test(s) && s !== '.' && s !== '..';
// A browser order id (Trade 2 cid): bracket legs add ":sl" / ":tp", so the base is at most 61 characters
const CID_RE = /^[A-Za-z0-9_-]{8,61}$/;

const posInt = (n) => { const s = String(n == null ? '' : n).trim(); return /^[1-9][0-9]{0,15}$/.test(s) ? s : null; };
function need(ok, what) { if (!ok) throw new TypeError('Invalid PTE ' + what + ' id input.'); }
function out(s, what) { need(valid(s), what); return s; }

const PLATFORM = 'fs-backend';
function trader(uid) { const n = posInt(uid); need(n, 'trader'); return 'u' + n; }
function staff(uid) { const n = posInt(uid); need(n, 'staff'); return 'staff:' + n; }
function account(accountsId) { const s = String(accountsId == null ? '' : accountsId); need(/^[A-Za-z0-9._-]{1,61}$/.test(s), 'account'); return out('fs-' + s, 'account'); }
function practice(uid, n) { const u = posInt(uid); const k = posInt(n); need(u && k, 'practice'); return out('px-u' + u + '-' + k, 'practice'); }
function payout(payoutsId) { const n = posInt(payoutsId); need(n, 'payout'); return 'fs-pay-' + n; }
function adjustment(auditId) { const n = posInt(auditId); need(n, 'adjustment'); return 'fs-adj-' + n; }
function card(userCardId) { const n = posInt(userCardId); need(n, 'card'); return 'fs-card-' + n; }
function rules(editId) { const n = posInt(editId); need(n, 'rules'); return 'fs-rules-' + n; }

// Parsers: engine id -> our id (null when it is not one of ours)
const parseAccount = (s) => { const m = valid(s) && /^fs-([A-Za-z0-9._-]{1,61})$/.exec(s); return m ? m[1] : null; };
const parseTrader = (s) => { const m = valid(s) && /^u([1-9][0-9]{0,15})$/.exec(s); return m ? Number(m[1]) : null; };
const parseStaff = (s) => { const m = valid(s) && /^staff:([1-9][0-9]{0,15})$/.exec(s); return m ? Number(m[1]) : null; };
const parsePayout = (s) => { const m = valid(s) && /^fs-pay-([1-9][0-9]{0,15})$/.exec(s); return m ? Number(m[1]) : null; };
const parseRules = (s) => { const m = valid(s) && /^fs-rules-([1-9][0-9]{0,15})$/.exec(s); return m ? Number(m[1]) : null; };
const parsePractice = (s) => { const m = valid(s) && /^px-u([1-9][0-9]{0,15})-([1-9][0-9]{0,15})$/.exec(s); return m ? { uid: Number(m[1]), n: Number(m[2]) } : null; };

// Orders: the browser cid becomes the engine clientOrderId; the engine names bracket legs <cid>:sl and <cid>:tp
const order = (cid) => { need(typeof cid === 'string' && CID_RE.test(cid), 'order'); return cid; };
const isOrder = (cid) => typeof cid === 'string' && CID_RE.test(cid);
// 'entry' | 'sl' | 'tp' and the base cid, or null
function orderLeg(s) {
  if (!valid(s)) return null;
  const m = /^(.+):(sl|tp)$/.exec(s);
  return m ? { base: m[1], leg: m[2] } : { base: s, leg: 'entry' };
}

module.exports = { RE, valid, PLATFORM, trader, staff, account, practice, payout, adjustment, card, rules, parseRules, parseAccount, parseTrader, parseStaff, parsePayout, parsePractice, order, isOrder, orderLeg };
