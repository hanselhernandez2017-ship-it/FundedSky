# Perps conversion: hand-off notes between lanes (controller)

- checkout-noplat (merged): rules panel branches on `r.mode==='perps'` or `r.eval.mode` — re-test with perps catalog (badged default, labels, names). Confirmed/Payment light + rules panel not checked → QA. core.js:105-106 fills `p.defPlatform || p.platforms[0]`, core.js:289 defaults stored platform 'Tradovate' → bridge lane: always 'FundedSky Trade' for perps.
- perps-payquote (merged): computeQuote/normalizeSettings/loadSettings/withRules/DEFAULTS/KV_KEY; quoteFor placeholder null (bridge assigns). Bridge: pass payouts gross (dollars), balance_after, quote.day; a payout without balance_after can't close a window; failed first payout uses the Fee Back refund, denied doesn't.
