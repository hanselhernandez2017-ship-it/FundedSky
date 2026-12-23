---
title: "Position Size Limits"
description: "Position size is limited by leverage and by a share of each market's open interest."
intercom_id: 18695754
collection: trading-rules
action: update
---

# Position Size Limits

There are no contract limits. Two things limit the size of a position.

## Leverage
Each market has a maximum leverage. See [Markets and Leverage](https://help.fundedsky.com/en/articles/18695761).

## Open Interest
On evaluation and funded accounts, one account's position in a market can be at most a share of that market's open interest on Hyperliquid, normally 1%. It is smaller on thin markets, and FundedSky can set a different limit for a market. An order that would go over it is refused, and the message shows the most you can hold.

Orders that only make a position smaller are not blocked by this limit.

## Margin
All positions on an account share one margin pool (cross margin). An order is refused if you do not have enough free margin for it.

## Need Help?
Open Support in your dashboard, or email support@fundedsky.com.
