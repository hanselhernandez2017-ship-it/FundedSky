/* Market info (spec §10.2-7): the phone Info tab, and on desktop a dialog opened from the header. Contract wording goes through
   SUP + LEG before it goes live. */

import { esc, setText } from '../core/dom.js';
import { price, pct, num, funding, clock, compactUsd, tone, pairName } from '../core/format.js';
import { paintSpark, paintRange, RANGE_HTML, REFRESH_MS } from './spark.js';
import { CATEGORY_WORD, STATUS_WORD, TIPS } from './shared.js';

const UNDERLYING = { crypto: 'the price of ', stocks: 'the share price of ', indices: 'the level of the ', metals: 'the price of ', energy: 'the price of ' };

function about(m) {
  return 'A simulated perpetual contract that follows ' + (UNDERLYING[m.category] || 'the price of ') + m.name + '. It has no expiry date. Prices are quoted in USD, size is in ' + m.base + ', and profit and loss are simulated: you never own the underlying asset.';
}

const fee = (f) => (f * 100).toFixed(3) + '%';

export function mountInfo(el, ctx) {
  el.classList.add('mk-info');
  let unsub = () => {};
  let week = null;
  function build() {
    const m = ctx.market();
    unsub();
    clearInterval(week);
    const row = (label, value, note) => '<div><dt>' + label + (note ? '<small>' + note + '</small>' : '') + '</dt><dd>' + value + '</dd></div>';
    const live = (k) => '<span data-k="' + k + '"></span>';
    const group = (title, rows) => '<h4>' + title + '</h4><dl>' + rows.join('') + '</dl>';
    el.innerHTML = '<h3>' + esc(m.name) + ' <span class="pill">' + esc(CATEGORY_WORD[m.category] || m.category) + '</span><span class="pill wa" data-k="pill" hidden></span></h3>'
      + '<p class="mk-about mu">' + esc(about(m)) + '</p>'
      + '<figure class="mk-week"><figcaption class="mu">Last 7 Days</figcaption><div data-k="week"></div></figure>'
      + group('24h Stats', [
        '<div class="mk-rrow"><dt>24h Range</dt><dd><span data-k="lo"></span>' + RANGE_HTML + '<span data-k="hi"></span></dd></div>',
        row('24h Change', live('chg')),
        row('24h Volume', live('vol')),
        row('Open Interest', live('oi'), TIPS.oi)
      ])
      + group('Price And Funding', [
        row('Mark Price', live('mark'), 'Used for unrealized PnL, liquidation and TP / SL triggers.'),
        row('Oracle / Index Price', live('index'), 'The reference index the mark price follows.'),
        row('Funding Rate (1h)', live('fund'), TIPS.fund),
        row('Next Funding In', live('cd'))
      ])
      + group('Contract', [
        row('Contract', esc(pairName(m.id)) + ' Perpetual'),
        row('Max Leverage', m.maxLeverage + '×'),
        row('Maintenance Margin', num(m.maintenanceRate * 100, 2) + '%'),
        row('Tick Size', num(m.tick, m.priceDecimals)),
        row('Lot Size', num(m.sizeStep, m.sizeDecimals) + ' ' + esc(m.base)),
        row('Min Order Value', '$' + num(m.minNotional, 0)),
        row('Maker / Taker Fee', fee(m.makerFee) + ' / ' + fee(m.takerFee)),
        row('Trading Hours', m.hours === '24/7' ? 'Open 24/7' : esc(m.hours), m.category === 'crypto' ? '' : 'Hours of this contract on FundedSky. The underlying exchange keeps its own.'),
        row('Status', live('st'))
      ])
      + '<p class="mu" data-k="why" hidden></p>';
    const q = (k) => el.querySelector('[data-k="' + k + '"]');
    let last = null;
    const chart = () => paintSpark(ctx, q('week'), m.id, last, { bars: 168, w: 320, h: 72 });
    week = setInterval(chart, REFRESH_MS);
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      const first = last == null;
      last = t.last;
      if (first) chart();
      setText(q('lo'), price(t.low24h, m));
      setText(q('hi'), price(t.high24h, m));
      paintRange(el.querySelector('.mk-range'), t);
      setText(q('chg'), num(t.change24h, m.priceDecimals, true) + ' / ' + pct(t.change24hPct));
      q('chg').className = tone(t.change24h);
      setText(q('vol'), compactUsd(t.volume24h));
      setText(q('oi'), compactUsd(t.openInterest));
      setText(q('mark'), price(t.mark, m));
      setText(q('index'), price(t.index, m));
      setText(q('fund'), funding(t.funding));
      q('fund').className = tone(t.funding);
      setText(q('cd'), clock(t.nextFundingAt - ctx.now()));
      setText(q('st'), STATUS_WORD[t.status] || 'Open');
      q('pill').hidden = t.status === 'open';
      setText(q('pill'), STATUS_WORD[t.status] || '');
      q('why').hidden = !t.statusReason;
      setText(q('why'), t.statusReason || '');
    });
  }
  build();
  const off = ctx.store.watch(['market', 'feed'], build);
  return () => { clearInterval(week); unsub(); off(); };
}
