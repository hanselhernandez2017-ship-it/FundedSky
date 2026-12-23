---
title: "Halted and Thin Markets"
description: "What happens when price data stops, and why some markets have lower limits."
intercom_id: new
collection: trading-rules
action: create
---

# Halted and Thin Markets

## Halted Markets
A market halts if its price data stops, is clearly wrong or is too old. FundedSky can also halt a market or set it to close only.

While a market is halted:
- No orders fill, and take profit and stop loss orders do not trigger.
- Rule checks and the daily reset wait for every account holding it.
- On evaluation and funded accounts that are waiting for a check, you can only reduce positions.

When fresh prices return, positions are judged on the next fresh price. It can be far from the last one, including past a loss line.

## Thin Markets
A market with low 24-hour volume (under $10 million), or one we list as thin, has:
- leverage of at most 3x, and
- a smaller position limit on evaluation and funded accounts.

The order ticket shows the limits.

## Need Help?
Open Support in your dashboard, or email support@fundedsky.com.
