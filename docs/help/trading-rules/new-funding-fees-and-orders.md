---
title: "Funding, Fees and Orders"
description: "How orders fill on FundedSky Trade, what trading fees apply and how funding works."
intercom_id: new
collection: trading-rules
action: create
---

# Funding, Fees and Orders

Everything below is simulated.

## Order Types
Market and limit orders, with take profit and stop loss. Reduce-only orders can only make a position smaller.

## How Orders Fill
- A market order fills after a short delay against the order book received after you send it, so the price can differ from the one you saw.
- A large order walks the book, which causes slippage. Any part that would fill more than 5% from the mid price is cancelled.
- The smallest order is $10 of value. An account can have up to 50 open orders.

## Trading Fees
| Type | Fee on Position Value |
|---|---|
| Taker | 0.045% |
| Maker | 0.015% |

Fees come out of your simulated balance and count toward your loss limits.

## Funding
Perpetual futures have funding payments. On the hour, each position you held before that hour pays or receives funding at the market's rate. Funding counts toward your equity and loss limits.

[OWNER: confirm the live fee rates match these defaults.]

## Need Help?
Open Support in your dashboard, or email support@fundedsky.com.
