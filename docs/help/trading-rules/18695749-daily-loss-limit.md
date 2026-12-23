---
title: "Daily Loss Limit"
description: "Measured from the day's starting equity at 00:00 UTC. Reaching it fails or closes the account."
intercom_id: 18695749
collection: trading-rules
action: update
---

# Daily Loss Limit

The daily loss limit is the most your equity can fall in one UTC day. **Reaching it ends the account:** an evaluation fails and a funded account closes. It does not just pause the day.

## How It Is Measured
- At 00:00 UTC, the day's starting equity is the higher of your balance and your equity.
- Your line for the day is that figure minus the limit. The limit is a percentage of your starting balance.
- Open losses count.

## Percentages
| Account | Starter | Classic | Pro |
|---|---|---|---|
| 1-Step evaluation | 3% | 3% | 4% |
| 2-Step evaluation | 3% | 4% | 5% |
| Funded (either route) | 3% | 3% | 4% |

## Example
On a $50K Classic with a day's starting equity of $51,000, the limit is $1,500. If your equity falls to $49,500 that day, the account is closed.

The [maximum loss](https://help.fundedsky.com/en/articles/18695748) applies at the same time. Whichever line you reach first ends the account.

## Need Help?
Open Support in your dashboard, or email support@fundedsky.com.
