---
title: "Leverage Limits by Market on SkyX"
slug: leverage-limits-by-market-on-fundedsky-trade
era: perps
category: Risk Management
summary: "Leverage depends on the market: 10x on BTC and ETH, 5x on the top 10, 3x on other crypto, 4x on stocks and indices, 8x on metals and energy. Forex is off."
featured: false
seo_title: "SkyX Leverage Limits by Market"
seo_description: "The leverage cap for each market type on SkyX, how the open interest cap works, and how funding affects open positions."
---

On SkyX the most leverage you can use depends on the market you trade, not on the plan you bought. Prices come from Hyperliquid market data, and every account is simulated.

## The Caps

| Market type | Maximum leverage |
|---|---|
| BTC and ETH | Up to 10x |
| The top 10 crypto markets (other than BTC and ETH) | Up to 5x |
| Other crypto | Up to 3x |
| Stocks and indices | Up to 4x |
| Metals and energy | Up to 8x |
| Forex | Off |

Forex markets are not available. If a market is not on the list for its type, SkyX does not let you open a position in it.

Up to these limits; some markets are lower. SkyX shows each market's maximum in the order ticket.

## What a Cap Means in Practice

Leverage is the size of a position compared with the equity behind it. Example, a 50K account at 10x on BTC could hold up to $500,000 of BTC exposure. A 1% move against that position is a $5,000 move in your equity, which is more than the whole Classic 50K max loss of $3,000. The cap is a ceiling. It is not a target, and most traders pass by using a fraction of it.

A simple habit: decide the loss you will accept on a trade first, then size the position so that a move to your stop costs that amount. Our guide to position sizing walks through it.

## The Open Interest Cap

Each market also has a cap on how much of that market's open interest your positions can take, 1% by default. It stops an account from holding a position larger than the market could realistically absorb. Thin markets (low 24-hour volume) are limited to 3x leverage and a smaller position size.

## Funding

Perpetual futures have no expiry. Instead, open positions pay or receive funding, based on the market's funding rate. Funding applies to open positions on SkyX and moves your equity like any other result, so a position held for days can cost you in funding even while the price stands still. Funding counts toward your daily loss and max loss.

Read the full list of limits on the [Trading Rules](/rules) page, and the [Risk Disclosure](/risk-disclosure) for the limits of simulated trading.
