/* The ticket's markup. It is written once per account and market; switching type, side or unit only shows, hides and relabels,
   so inputs keep what was typed and keep focus. Desktop and phone share the parts in a different order (spec §6.1, §10.4). */

import { COPY_STRIP, COPY_WARN } from '../copy/ticket.js';
import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { RULE_SHARE } from '../core/risk.js';

export const TIPS = {
  liq: 'Estimated mark price at which this position would be closed by force. It moves with your balance and other positions.',
  value: 'Size times price.',
  margin: 'What this order sets aside: the value of the added size divided by your leverage.',
  slip: 'Est: the expected difference between the middle price and your average fill, from the order book. Max: the most this market order may slip; the part of the order the book cannot fill within it is not filled (an order that opens or adds is refused instead). Press Max to change it.',
  breach: 'Estimated mark price at which this account would break its Daily Loss or Max Loss limit once this order fills, with your other positions held at their current prices. It allows for this order\u2019s fee and expected fill. Breaking a limit fails the account.',
  bp: 'What your available margin can open at this market\u2019s leverage: available times leverage.',
  chase: 'A limit order that waits at the best bid (buy) or best ask (sell) and moves with it when the price runs away, so it fills as a maker. It never moves away from the market and never takes liquidity. It stops, and the unfilled part is cancelled, when the price moves further than the max distance from where it started, or when the time limit is up.',
  fee: 'Taker rate for orders that fill at once, maker rate for orders that wait in the book (limit and chase orders), for this market\u2019s class.',
  max: 'The largest size your available margin allows at this leverage.',
  mxm: 'The largest market order you can place right now: the smallest of what the order book holds within 5% of the middle price (less what your orders of the last few seconds took), what your margin allows and this account\u2019s position limit.',
  safe: 'An estimate of the largest size that keeps the loss at this Stop Loss within ' + Math.round(RULE_SHARE * 100) + '% of what your Daily Loss and Max Loss leave, for today (UTC) only. It allows for fees, some slippage, funding and what your other positions and orders could lose at their stops. It is not a guarantee: stops trigger on the mark price and fill from the book, so gaps and slippage can go past it. Press to use this size.'
};

let seq = 0;

export function chipsHtml(phone) {
  return '<button type="button" class="tk-chip" data-act="lev" data-k="mode" aria-label="Margin mode"></button><button type="button" class="tk-chip" data-act="lev" data-k="lev" aria-label="Leverage"></button>'
    + '<button type="button" class="tk-chip tk-gear" data-act="gear" aria-label="Trading settings" title="Trading Settings">' + GEAR + '</button>';
}

const GEAR = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3a2 2 0 110-4h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V3a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H21a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z"/></svg>';

/* A native select drawn as a text chip with our chevron. */
export function selectHtml(attrs, options, cls = '') {
  return '<span class="tk-sel ' + cls + '"><select ' + attrs + '>' + options + '</select>' + ICON.chev + '</span>';
}

function field(id, key, label, inner, extra = '') {
  return '<div class="tk-in" data-f="' + key + '"' + extra + '><label for="' + id + key + '" data-k="' + key + 'label">' + label + '</label><input id="' + id + key + '" data-in="' + key + '" type="text" inputmode="decimal" autocomplete="off" autocorrect="off" spellcheck="false">' + inner + '</div>';
}

function tpslRow(id, kind, name) {
  const word = kind === 'tp' ? 'Gain' : 'Loss';
  return '<div class="tk-pair" data-row="' + kind + 'row">' + field(id, kind, name + ' Price', '')
    + '<div class="tk-in tk-pc" data-f="' + kind + 'p"><label class="sr" for="' + id + kind + 'p">' + word + '</label><em data-k="' + kind + 'sign"></em><input id="' + id + kind + 'p" data-in="' + kind + 'p" type="text" inputmode="decimal" autocomplete="off" placeholder="' + word + '">'
    + selectHtml('data-in="punit" aria-label="' + name + ' unit"', '<option value="roi">ROI %</option><option value="chg">Chg %</option><option value="pnl">PnL $</option>') + '</div></div>'
    + '<p class="tk-help no" data-help="' + kind + '" hidden></p>';
}

/* Take profit levels (our engine only, caps.tpLevels): up to 3 prices, each closing a share of the order; the last takes the rest.
   TP1 may move the stop loss to break-even and / or start a trailing stop when it fills. */
export const LEVELS_TIP = 'Close the position in parts: each level takes profit on its share of this order, and the last level takes the rest. Levels do not grow if you add to the position later. They replace a take profit already set for the whole position, and a whole-position take profit set later replaces them.';
function levelsRow(id, caps) {
  const row = (n) => '<div class="tk-lvl" data-lvl="' + n + '"' + (n === 3 ? ' hidden' : '') + '>' + field(id, 'lv' + n, 'TP' + n + ' Price', '')
    + '<div class="tk-in tk-lp" data-f="lp' + n + '"><label class="sr" for="' + id + 'lp' + n + '">TP' + n + ' size</label><input id="' + id + 'lp' + n + '" data-in="lp' + n + '" type="text" inputmode="decimal" autocomplete="off" placeholder="Size"><span class="tk-tag">%</span></div>'
    + '<button type="button" class="tk-lvx" data-act="rmlvl" data-n="' + n + '" aria-label="Remove TP' + n + '" title="Remove TP' + n + '">×</button></div>';
  return '<button type="button" class="tk-link tk-addlvl" data-act="addlvl" title="' + esc(LEVELS_TIP) + '">+ Add TP Level</button>'
    + '<div class="tk-lvls" hidden>' + row(1) + row(2) + row(3)
    + '<p class="tk-help no" data-help="lvls" hidden></p><p class="tk-help" data-k="lvlnote" hidden></p>'
    + (caps.noAfterTp1 ? '<p class="tk-help" data-k="noafter">' + esc(NO_AFTER_TP1) + '</p></div>' : '<label class="tk-ck" title="When TP1 fills, your stop loss moves to your entry price if that is tighter than your current stop. It closes at market like any stop, so fees and slippage can still leave a small loss."><input type="checkbox" data-in="be1"><span>Stop Loss To Break-Even After TP1</span></label>'
    + '<label class="tk-ck" title="When TP1 fills, your stop loss becomes a trailing stop at this distance from the mark price, if that is tighter than your current stop."><input type="checkbox" data-in="tr1"><span>Start Trailing After TP1</span></label>'
    + '<div class="tk-pair tk-tr1" hidden>' + field(id, 'tr1d', 'Trail By', selectHtml('data-in="tr1u" aria-label="Trailing distance unit"', '<option value="pct">%</option><option value="px">USD</option>')) + '</div>'
    + '<p class="tk-help no" data-help="tr1" hidden></p></div>');
}

/* Trailing stop instead of a stop loss price (caps.trailingStop): the distance in % or USD and an optional activation price. The
   engine moves it; the line under it says where it starts. An account that only takes one on an open position (caps.noEntryTrail)
   shows the box switched off, with why. */
export const CHASE_HOLDS_TIP = 'A limit order that waits at the best bid (buy) or best ask (sell) and moves with it, so it fills as a maker. On this account it never moves past the max distance from where it started: it waits there until it fills or the time limit is up, then the unfilled part is cancelled.';
export const NO_ENTRY_TRAIL = 'On this account, set a trailing stop on the position once it is open (the position\u2019s TP / SL).';
export const NO_AFTER_TP1 = 'Break-even and trailing after TP1 are not available on this account. The take profit levels share your stop loss price.';
export const TRAIL_TIP = 'A stop loss that follows the mark price as it moves your way and never moves back. When the mark price comes back by the distance you set, it closes the whole position at market, like any stop loss (the fill can be worse than the stop price).';
function trailRow(id, caps) {
  if (caps.noEntryTrail) return '<label class="tk-ck" data-row="notrail"><input type="checkbox" disabled aria-describedby="' + id + 'notrail"><span>Trailing Stop</span></label><p class="tk-help" id="' + id + 'notrail">' + esc(NO_ENTRY_TRAIL) + '</p>';
  return '<label class="tk-ck" data-row="trailck" title="' + esc(TRAIL_TIP) + '"><input type="checkbox" data-in="trail"><span>Trailing Stop</span></label>'
    + '<div class="tk-trail" hidden><div class="tk-pair">' + field(id, 'trd', 'Trail By', selectHtml('data-in="trunit" aria-label="Trailing distance unit"', '<option value="pct">%</option><option value="px">USD</option>'))
    + field(id, 'tra', 'Activation', '<span class="tk-tag" title="The stop waits at its starting level until the mark price reaches this price, then follows it">Optional</span>') + '</div>'
    + '<p class="tk-help no" data-help="trail" hidden></p><p class="tk-help" data-k="trailnote" hidden></p></div>';
}

function preview(k, label) {
  return '<div data-row="' + k + '"><button type="button" class="tk-tip" data-tip="' + k + '" title="' + esc(TIPS[k]) + '">' + label + '</button><b class="num" data-k="' + k + '"></b></div>';
}

export function ticketHtml(market, caps, phone) {
  const id = 'tk' + (++seq) + '-';
  const has = (t) => caps.orderTypes.includes(t);
  const stops = [['stop-market', 'Stop Market'], ['stop-limit', 'Stop Limit']].filter(([k]) => has(k));
  const chaseTip = caps.chaseHolds ? CHASE_HOLDS_TIP : TIPS.chase;
  const types = '<div class="tk-types" role="tablist" aria-label="Order type">'
    + (has('market') ? '<button type="button" role="tab" data-type="market">Market</button>' : '')
    + (has('limit') ? '<button type="button" role="tab" data-type="limit">Limit</button>' : '')
    + (caps.chase ? '<button type="button" role="tab" data-type="chase" title="' + esc(chaseTip) + '">Chase</button>' : '')
    + (stops.length ? '<button type="button" role="tab" data-type="stop">Stop ' + ICON.chev + '</button>' : '') + '</div>'
    + '<div class="tk-sub" role="group" aria-label="Stop order kind" hidden>' + stops.map(([k, l]) => '<button type="button" data-stop="' + k + '">' + l + '</button>').join('') + '</div>';
  const side = '<div class="tk-side" role="group" aria-label="Side"><button type="button" data-side="buy">Buy / Long</button><button type="button" data-side="sell">Sell / Short</button></div>';
  const info = '<div class="tk-info"><div class="tk-kv"><span>Available To Trade</span><b class="num" data-k="avail"></b></div><div class="tk-kv" data-row="bp"><span title="' + esc(TIPS.bp) + '">Buying Power</span><b class="num" data-k="bp"></b></div><div class="tk-kv" data-row="pos" hidden><span>Current Position</span><b class="num" data-k="pos"></b></div>'
    + '<div class="tk-kv" data-row="mxm" hidden><span title="' + esc(TIPS.mxm) + '">Max At Market</span><b class="num" data-k="mxm"></b></div></div>';
  const tif = [['gtc', 'GTC'], ['post-only', 'Post Only'], ['ioc', 'IOC']].filter(([k]) => caps.tif.includes(k)).map(([k, l]) => '<option value="' + k + '">' + l + '</option>').join('');
  const fields = field(id, 'trig', 'Trigger', '<span class="tk-tag" title="Stops trigger on the mark price">Mark</span>')
    + '<p class="tk-help no" data-help="trig" hidden></p>'
    + field(id, 'price', phone ? 'Price (USD)' : 'Price', '<button type="button" data-act="mid">Mid</button><button type="button" data-act="bbo" title="Follow the best bid or ask">BBO</button>')
    + '<p class="tk-help no" data-help="price" hidden></p>'
    + (caps.chase ? '<div class="tk-pair tk-chase" data-row="chase" hidden>' + field(id, 'chd', 'Max Distance', '<span class="tk-tag">%</span>') + field(id, 'cht', 'Time Limit', '<span class="tk-tag">Min</span>') + '</div>'
      + '<p class="tk-help no" data-help="chase" hidden></p><p class="tk-help" data-k="chasenote" hidden></p>' : '')
    + '<div class="tk-sizeg">' + field(id, 'size', 'Size', selectHtml('data-in="unit" aria-label="Size unit"', '<option value="coin">' + esc(market.base) + '</option><option value="usd">USD</option>'
      + (caps.orderTpSl ? '<option value="risk" title="What you lose if your Stop Loss fills, in dollars">Risk $</option><option value="riskp" title="What you lose if your Stop Loss fills, as a % of your balance">Risk %</option>' : '')), ' data-tour="size"')
    + '<div class="tk-under" hidden><span class="tk-help" data-help="size"></span> <button type="button" class="tk-link" data-act="addsl" hidden>Add Stop Loss</button></div>'
    + '<div class="tk-safe" data-k="safe" hidden><button type="button" class="tk-safeb" data-act="safe" title="' + esc(TIPS.safe) + '"></button><p class="tk-safecav" data-k="safecav">An estimate for today (UTC). Gaps and slippage can go past your stop.</p></div></div>'
    + '<div class="tk-pctrow"><div data-slider></div>'
    + '<div class="tk-pcts" role="group" aria-label="Size as a share of the max size">' + [10, 25, 50, 75, 100].map((p) => '<button type="button" data-pct="' + p + '">' + (p === 100 ? 'Max' : p + '%') + '</button>').join('') + '</div></div>'
    + '<div class="tk-opts">' + (caps.reduceOnly ? '<label class="tk-ck"><input type="checkbox" data-in="ro"><span>Reduce Only <i data-k="locked" hidden>(Locked)</i></span></label>' : '')
    + (caps.orderTpSl ? '<label class="tk-ck" data-row="tpslck" data-tour="tpsl" title="Take Profit / Stop Loss"><input type="checkbox" data-in="tpsl" aria-label="Take Profit / Stop Loss"><span>TP / SL</span></label>' : '')
    + selectHtml('class="tk-tif" data-in="tif" aria-label="Time in force"', tif, 'tk-tifw') + '</div>'
    + (caps.orderTpSl ? '<p class="tk-help" data-help="tpslno" hidden></p><div class="tk-tpsl" hidden>' + tpslRow(id, 'tp', 'TP') + (caps.tpLevels ? levelsRow(id, caps) : '') + tpslRow(id, 'sl', 'SL') + (caps.trailingStop ? trailRow(id, caps) : '') + '</div>' : '');
  const go = COPY_WARN + '<div class="tk-err" role="alert" hidden></div><button type="button" class="tk-go" data-act="go" data-tour="submit"></button>';
  /* Slippage: "Est: x% | Max: y%"; Max opens a small field (market orders on our engine) */
  const slip = '<div data-row="slip"><button type="button" class="tk-tip" data-tip="slip" title="' + esc(TIPS.slip) + '">Slippage</button><span class="tk-slip"><b class="num" data-k="slip"></b>'
    + '<button type="button" class="tk-slipmax num" data-act="slipmax" aria-label="Change max slippage" hidden></button></span></div>';
  const slipEdit = '<div class="tk-slipedit" data-row="slipedit" hidden>' + field(id, 'slipm', 'Max Slippage', '<span class="tk-tag">%</span><button type="button" data-act="slipok">Save</button>') + '<p class="tk-help" data-help="slipm"></p></div>';
  const rows = preview('breach', phone ? 'Breach Price' : 'Est. Breach Price') + preview('liq', phone ? 'Liq. Price' : 'Liquidation Price')
    + (phone ? preview('margin', 'Margin') + preview('value', 'Order Value') : preview('value', 'Order Value') + preview('margin', 'Margin Required'))
    + preview('fee', 'Fees') + slip + (phone ? preview('max', 'Max Size') : '');
  const pv = '<div class="tk-pv' + (phone ? ' grid' : '') + '">' + rows
    + '<div data-row="when"><span>Triggers When Mark <span data-k="whenop"></span></span><b class="num" data-k="when"></b></div></div>' + slipEdit + '<p class="tk-tipline" data-tipline hidden></p>';
  const banner = '<div class="tk-banner" data-banner role="status" hidden></div>';
  const bar = '<div class="tk-bar"><div class="tk-tpls" data-tpls role="group" aria-label="Order templates"></div><span class="tk-tpladd" data-tpladd></span>'
    + '<button type="button" class="tk-oc" role="switch" aria-checked="false" data-act="oc" title="One-Click Trading: orders send at once. Large orders, Reverse and Close All still ask."><i class="tk-octr" aria-hidden="true"></i>One-Click</button></div>';
  const body = phone
    ? COPY_STRIP + bar + banner + '<div class="tk-fields">' + side + types + info + fields + pv + '<p class="tk-rules" data-k="rules" hidden></p></div><div class="tk-foot">' + go + '</div>'
    : bar + COPY_STRIP + '<div class="tk-mode">' + chipsHtml(false) + '</div>' + side + types + banner + '<div class="tk-fields">' + info + fields + '</div>' + go + pv;
  return body + '<div class="tk-out" data-signedout hidden><a href="#" data-act="get">Get An Account</a></div>';
}
