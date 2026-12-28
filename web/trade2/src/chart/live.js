/* The extra charts of a layout have no candle stream of their own (the live stream carries one market), and must never poll
   candle history: every read can cost the server's shared market-data budget. So their last bar is built here from the mid
   prices the stream already sends for every market, and history is asked for only when the chart loads and once when a bar
   closes (at most once a minute), to put the closed bar right. No DOM, no chart library.

   createLiveBar({ tf, onBar, fetch, delay }) -> { seed(bar), price(p, nowSec, halted), stop() }
     onBar(bar) for the forming bar; onBar({ history: [bars] }) after a bar closed. */

import { bucket } from './calc.js';

export const MIN_GAP_MS = 60000;

export function createLiveBar({ tf, onBar, fetch, delay = () => 3000 + Math.random() * 5000, now = () => Date.now() }) {
  let last = null;
  let seen = null;
  let timer = null;
  let asked = -Infinity;
  let done = false;
  function refetchSoon() {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      asked = now();
      let list = null;
      try { list = await fetch(); } catch (e) { list = null; }
      if (done || !list || !list.length || !last) return;
      /* the server's bars are right about everything that has closed; the forming one keeps our newer price */
      const mine = last;
      const same = list.find((b) => b.time === mine.time);
      if (same) last = { ...same, high: Math.max(same.high, mine.high), low: Math.min(same.low, mine.low), close: mine.close };
      onBar({ history: list.filter((b) => b.time < mine.time).concat(last) });
    }, Math.max(delay(), MIN_GAP_MS - (now() - asked)));
  }
  return {
    seed(bar) { if (bar && (!last || bar.time >= last.time)) last = { ...bar }; },
    price(p, nowSec, halted) {
      if (done || !last || !(p > 0) || halted) return;
      const moved = seen !== null && p !== seen;
      seen = p;
      const t = bucket(nowSec, tf);
      if (t > last.time) {
        /* a new bar starts when the price moves in it, so a closed market draws no flat bars */
        if (!moved) return;
        last = { time: t, open: p, high: p, low: p, close: p, volume: 0 };
        refetchSoon();
      } else {
        if (p === last.close) return;
        last = { ...last, high: Math.max(last.high, p), low: Math.min(last.low, p), close: p };
      }
      onBar({ ...last });
    },
    stop() { done = true; clearTimeout(timer); timer = null; }
  };
}
