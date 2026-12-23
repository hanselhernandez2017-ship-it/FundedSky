---
title: "Maximum Loss Limit"
description: "Static on evaluations. Trailing, then locked at the starting balance, on funded accounts."
intercom_id: 18695748
collection: trading-rules
action: update
---

# Maximum Loss Limit

If your equity (balance plus open profit and loss) falls to the maximum loss line, an evaluation fails and a funded account closes. Your open positions are closed at the mark price.

## Percentages
| Account | Starter | Classic | Pro |
|---|---|---|---|
| 1-Step evaluation | 4% | 6% | 8% |
| 2-Step evaluation | 5% | 8% | 10% |
| Funded (either route) | 4% | 6% | 8% |

## Evaluations: Static
The line is a fixed amount below your starting balance and never moves. On a $50K Classic 1-Step it is $47,000.

## Funded Accounts: Trailing, Then Locked
- The line starts the maximum loss amount below your starting balance.
- It follows your highest **closed** balance by that amount and never moves down.
- It locks at your starting balance and stays there.
- Open profit you give back does not move it. Payouts do not move it.

Example on a $50K Classic funded account:

| Highest Closed Balance | Maximum Loss Line |
|---|---|
| $50,000 | $47,000 |
| $51,000 | $48,000 |
| $53,000 | $50,000 (locked) |
| $56,000 | $50,000 (locked) |

A funded account whose dashboard rules show a static maximum loss keeps that rule.

## Need Help?
Open Support in your dashboard, or email support@fundedsky.com.
