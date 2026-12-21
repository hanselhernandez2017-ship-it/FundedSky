# Perps conversion: hand-off notes between lanes (controller)

- checkout-noplat (merged): rules panel branches on `r.mode==='perps'` or `r.eval.mode` — re-test with perps catalog (badged default, labels, names). Confirmed/Payment light + rules panel not checked → QA. core.js:105-106 fills `p.defPlatform || p.platforms[0]`, core.js:289 defaults stored platform 'Tradovate' → bridge lane: always 'FundedSky Trade' for perps.
