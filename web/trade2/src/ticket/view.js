/* The ticket's markup. It is written once per account and market; switching type, side or unit only shows, hides and relabels,
   so inputs keep what was typed and keep focus. Desktop and phone share the parts in a different order (spec §6.1, §10.4). */

import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';

export const TIPS = {
  liq: 'Estimated mark price at which this position would be closed by force. It moves with your balance and other positions.',
  value: 'Size times price.',
  margin: 'What this order sets aside: the value of the added size divided by your leverage.',
  slip: 'Estimated difference between the middle price and your average fill, from the order book.',
  fee: 'Taker rate for orders that fill at once, maker rate for orders that wait in the book.',
  max: 'The largest size your available margin allows at this leverage.'
};

let seq = 0;

export function chipsHtml(phone) {
  return '<button type="button" class="tk-chip" data-act="lev" data-k="mode" aria-label="Margin mode"></button><button type="button" class="tk-chip num" data-act="lev" data-k="lev" aria-label="Leverage"></button>'
    + '<button type="button" class="tk-chip tk-gear" data-act="gear" aria-label="Ticket settings" title="Ticket Settings">' + GEAR + '</button>';
}

const GEAR = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3a2 2 0 110-4h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V3a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H21a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z"/></svg>';

function field(id, key, label, inner, extra = '') {
  return '<div class="tk-in" data-f="' + key + '"' + extra + '><label for="' + id + key + '">' + label + '</label><input class="num" id="' + id + key + '" data-in="' + key + '" type="text" inputmode="decimal" autocomplete="off" autocorrect="off" spellcheck="false">' + inner + '</div>';
}

function tpslRow(id, kind, name) {
  return '<div class="tk-pair">' + field(id, kind, name + ' Price', '')
    + '<div class="tk-in tk-pc" data-f="' + kind + 'p"><label for="' + id + kind + 'p">' + (kind === 'tp' ? 'Gain' : 'Loss') + '</label><em class="num" data-k="' + kind + 'sign"></em><input class="num" id="' + id + kind + 'p" data-in="' + kind + 'p" type="text" inputmode="decimal" autocomplete="off">'
    + '<select data-in="punit" aria-label="' + name + ' unit"><option value="roi">ROI %</option><option value="chg">Change %</option><option value="pnl">PnL $</option></select></div></div>'
    + '<p class="tk-help no" data-help="' + kind + '" hidden></p>';
}

function preview(k, label) {
  return '<div data-row="' + k + '"><button type="button" class="tk-tip" data-tip="' + k + '" title="' + esc(TIPS[k]) + '">' + label + '</button><b class="num" data-k="' + k + '"></b></div>';
}

export function ticketHtml(market, caps, phone) {
  const id = 'tk' + (++seq) + '-';
  const has = (t) => caps.orderTypes.includes(t);
  const stops = [['stop-market', 'Stop Market'], ['stop-limit', 'Stop Limit']].filter(([k]) => has(k));
  const types = '<div class="tk-types" role="tablist" aria-label="Order type">'
    + (has('market') ? '<button type="button" role="tab" data-type="market">Market</button>' : '')
    + (has('limit') ? '<button type="button" role="tab" data-type="limit">Limit</button>' : '')
    + (stops.length ? '<button type="button" role="tab" data-type="stop">Stop ' + ICON.chev + '</button>' : '')
    + (phone ? '<span class="tk-avbl">Avbl <b class="num" data-k="avail"></b></span>' : '') + '</div>'
    + '<div class="tk-sub" role="group" aria-label="Stop order kind" hidden>' + stops.map(([k, l]) => '<button type="button" data-stop="' + k + '">' + l + '</button>').join('') + '</div>';
  const side = '<div class="tk-side" role="group" aria-label="Side"><button type="button" data-side="buy">Buy / Long</button><button type="button" data-side="sell">Sell / Short</button></div>';
  const info = phone ? '<div class="tk-kv" data-row="pos"><span>Current Position</span><b class="num" data-k="pos"></b></div>'
    : '<div class="tk-info"><div class="tk-kv"><span>Available To Trade</span><b class="num" data-k="avail"></b></div><div class="tk-kv"><span>Current Position</span><b class="num" data-k="pos"></b></div></div>';
  const fields = field(id, 'trig', 'Trigger', '<span class="tk-tag" title="Stops trigger on the mark price">Mark</span>')
    + '<p class="tk-help no" data-help="trig" hidden></p>'
    + field(id, 'price', phone ? 'Price (USD)' : 'Price', '<button type="button" data-act="mid">Mid</button><button type="button" data-act="bbo" title="Follow the best bid or ask">BBO</button>')
    + '<p class="tk-help no" data-help="price" hidden></p>'
    + field(id, 'size', 'Size', '<select data-in="unit" aria-label="Size unit"><option value="coin">' + esc(market.base) + '</option><option value="usd">USD</option></select>')
    + '<div class="tk-under"><span class="tk-help" data-help="size"></span><button type="button" class="tk-max num" data-act="max" data-k="maxlink"></button></div>'
    + '<div class="tk-pctrow"><div data-slider></div>' + (phone ? '' : '<div class="tk-pctbox"><input class="num" data-in="pct" type="text" inputmode="numeric" autocomplete="off" aria-label="Percent of max size"><em>%</em></div>') + '</div>'
    + (phone ? '<div class="tk-pcts">' + [10, 25, 50, 75, 100].map((p) => '<button type="button" data-pct="' + p + '">' + (p === 100 ? 'Max' : p + '%') + '</button>').join('') + '</div>'
      : '<div class="tk-scale num">' + [0, 25, 50, 75, 100].map((p) => '<button type="button" data-pct="' + p + '" style="left:' + p + '%">' + p + '</button>').join('') + '</div>')
    + '<div class="tk-opts">' + (caps.reduceOnly ? '<label class="tk-ck"><input type="checkbox" data-in="ro"><span>Reduce Only <i data-k="locked" hidden>(Locked)</i></span></label>' : '<span></span>')
    + '<select class="tk-tif" data-in="tif" aria-label="Time in force">' + [['gtc', 'GTC'], ['post-only', 'Post Only'], ['ioc', 'IOC']].filter(([k]) => caps.tif.includes(k)).map(([k, l]) => '<option value="' + k + '">' + l + '</option>').join('') + '</select></div>'
    + (caps.orderTpSl ? '<label class="tk-ck" data-row="tpslck"><input type="checkbox" data-in="tpsl"><span>Take Profit / Stop Loss</span></label><p class="tk-help" data-help="tpslno" hidden></p>'
      + '<div class="tk-tpsl" hidden>' + tpslRow(id, 'tp', 'TP') + tpslRow(id, 'sl', 'SL') + '</div>' : '');
  const go = '<div class="tk-err" role="alert" hidden></div><button type="button" class="tk-go" data-act="go"></button>';
  const pv = '<div class="tk-pv' + (phone ? ' grid' : '') + '">' + preview('liq', phone ? 'Liq. Price' : 'Liquidation Price') + preview('margin', phone ? 'Margin' : 'Margin Required')
    + preview('value', 'Order Value') + preview('fee', 'Fee') + preview('slip', phone ? 'Slippage' : 'Est. Slippage') + preview('max', 'Max Size')
    + '<div data-row="when"><span>Triggers When Mark <span data-k="whenop"></span></span><b class="num" data-k="when"></b></div></div><p class="tk-tipline" data-tipline hidden></p>';
  const banner = '<div class="tk-banner" data-banner role="status" hidden></div>';
  const body = phone
    ? banner + '<div class="tk-fields">' + side + types + info + fields + pv + '<p class="tk-rules num" data-k="rules" hidden></p></div><div class="tk-foot">' + go + '</div>'
    : '<div class="tk-mode">' + chipsHtml(false) + '</div><div class="tk-pop" data-pop hidden></div>' + types + side + banner + '<div class="tk-fields">' + info + fields + '</div>' + go + pv;
  return body + '<div class="tk-out" data-signedout hidden><a href="#" data-act="get">Get An Account</a></div>';
}
