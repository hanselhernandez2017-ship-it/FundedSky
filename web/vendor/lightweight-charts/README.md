# TradingView Lightweight Charts (vendored)

- Package: `lightweight-charts` 5.3.0 from npm (https://registry.npmjs.org/lightweight-charts/-/lightweight-charts-5.3.0.tgz), file
  `dist/lightweight-charts.standalone.production.js`, unchanged. NOTICE from the project's GitHub tag v5.3.0.
- Licence: Apache License 2.0 (`LICENSE`). Not the licensed TradingView Advanced Charts library.
- Used by FundedSky Trade (`web/trade`). `scripts/build-web.js` copies it to `/static/lwc.js` and `NOTICE` + `LICENSE` to
  `/static/lwc-LICENSE.txt`.
- Attribution the licence asks for: the chart keeps its TradingView logo link (`layout.attributionLogo`, on by default), the
  trade page footer links the licence, and the Credits page (`/attributions`) carries the NOTICE text and a link to tradingview.com.
- To update: download the new tarball into an empty folder, copy the same file, LICENSE and NOTICE here, and check the chart.
