---
title: "The Daily Loss Limit: Day Start Equity and 00:00 UTC"
slug: daily-loss-limit-day-start-equity-00-00-utc
era: perps
category: Risk Management
summary: "The daily loss line is set once a day, at 00:00 UTC, from the higher of your balance and equity. Here is how the line is set and how it moves."
featured: false
seo_title: "FundedSky Daily Loss Limit: Day Start Equity at 00:00 UTC"
seo_description: "How the FundedSky daily loss line is calculated from your day start equity at 00:00 UTC, with a worked example and the mistakes to avoid."
---

Every FundedSky perps account has a daily loss limit. Because crypto trades around the clock, the day is a fixed UTC day, which starts at 00:00 UTC and ends at 23:59 UTC. There is no session close and no weekend gap.

## How the Line Is Set

At 00:00 UTC the account records its **day start equity**: the higher of your balance and your equity at that moment. The daily loss line for that day is the day start equity minus your daily loss limit (a percentage of the starting balance: 3% on Starter and Classic, 4% on Pro).

If your equity falls to that line during the day, the account closes. The line does not move until the next 00:00 UTC, whatever you do in between.

## A Worked Example

This is an example, not a result from any trader. A Classic 50K account has a daily loss limit of $1,500 (3% of $50,000).

- At 00:00 UTC the balance is $50,400 and the open position has lifted equity to $50,900. The higher figure counts, so the day start equity is $50,900.
- The daily loss line for the day is $50,900 minus $1,500, which is $49,400.
- If equity falls to $49,400 at any time before the next 00:00 UTC, the account closes.

The max loss is a separate line. On an evaluation it is static, measured from the starting balance, and for Classic 50K it is $50,000 minus $3,000, which is $47,000. The account closes at whichever line you reach first.

## Why Open Positions at Midnight Matter

Because the line starts from the higher of balance and equity, an open profit at 00:00 UTC raises the day's starting point. If that profit then disappears, you are measured against the higher start. The same goes in the other direction: an open loss at midnight does not lower the start, because balance is used when it is higher.

So a position you carry across 00:00 UTC deserves a look beforehand. Decide whether you want it to set your day's starting point.

## Habits That Help

- Write down your day's line when the new day starts. Work it out from your day start equity and keep it where you can see it.
- Set a personal stop well above the line, such as half your daily limit, and stop trading when you reach it.
- Remember that funding on open positions counts toward the line.
- Do not wait for the last dollar. Closing the account is final: there are no resets to buy.

See the [Trading Rules](/rules) for every number, and the [rules overview](/blog/perps-rules-sprint-classic-wide-explained) for the three plans.
