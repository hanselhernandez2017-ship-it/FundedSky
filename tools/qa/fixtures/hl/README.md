# Hyperliquid message fixtures (hand-written)

Written by hand from Hyperliquid's public API documentation (info endpoint and websocket subscriptions), not recorded from the
live service: this sandbox cannot reach api.hyperliquid.xyz. They pin the shapes `server/trade/hl.js` parses. Prices are
illustrative. Used by `tools/qa/trade_engine.test.js`.

- `meta_main.json`, `meta_xyz.json`: POST /info `{type:'metaAndAssetCtxs'}` and `{type:'metaAndAssetCtxs', dex:'xyz'}`
  (`[meta, assetCtxs]`; one delisted market in each; `xyz:EUR` is on no category list).
- `all_mids.json`: POST /info `{type:'allMids'}`.
- `l2book.json`: POST /info `{type:'l2Book', coin:'BTC'}` (levels[0] bids, levels[1] asks, best first).
- `candles.json`: POST /info `{type:'candleSnapshot', req:{coin:'BTC', interval:'1h', ...}}`.
- `recent_trades.json`: POST /info `{type:'recentTrades', coin:'BTC'}`.
- `ws.jsonl`: one websocket message per line: subscriptionResponse, allMids (main and xyz), l2Book, trades, candle,
  activeAssetCtx, pong, error, and two malformed lines that must be ignored.
