---
title: "Reading Your Trading Stats: Win Rate, Average Win and Expectancy"
slug: reading-your-trading-stats-win-rate-expectancy
era: futures
category: Risk Management
summary: "Win rate alone tells you very little. Learn how win rate, average win, average loss and expectancy fit together, and how to read your own numbers without fooling yourself."
cover: https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=1600&q=80
cover_credit: Photo via Unsplash
featured: false
seo_title: "Win Rate, Average Win and Expectancy Explained"
seo_description: "How win rate, average win, average loss and expectancy work together, with a simple worked example and the limits of small samples, for traders on a prop account."
---

Most traders know their win rate, or think they do. Fewer know their average win, their average loss or what the two together produce. Those numbers decide whether a method makes money over time, and on a prop account they also decide how much room you need. This guide explains each one and how to read them honestly.

## Win Rate

**Win rate** is the share of your trades that finish in profit.

> Win rate = winning trades ÷ total trades

If 20 of 40 trades win, your win rate is 50%. It is the number people quote most, and it is the least useful on its own. A trader who wins 70% of the time can lose money overall, and one who wins 35% of the time can make money, depending on the next two numbers.

## Average Win and Average Loss

**Average win** is the total profit from winning trades divided by the number of winners. **Average loss** is the total loss from losing trades divided by the number of losers.

Together they give the **payoff ratio**:

> Payoff ratio = average win ÷ average loss

A payoff ratio of 2 means your typical winner is twice your typical loser. A ratio of 0.5 means your winners are half the size of your losers. Neither is good or bad by itself. What matters is how it pairs with the win rate.

## Expectancy

**Expectancy** is the average result per trade, in dollars, if your numbers hold.

> Expectancy = (win rate × average win) − (loss rate × average loss)

where the loss rate is 1 minus the win rate.

An arithmetic example, with made-up numbers chosen only to show the maths. They are not a result and not a target:

- Win rate 40%, so loss rate 60%
- Average win $150
- Average loss $75
- Expectancy = (0.40 × 150) − (0.60 × 75) = 60 − 45 = **$15 per trade**

A second example in the other direction:

- Win rate 70%, loss rate 30%
- Average win $40
- Average loss $120
- Expectancy = (0.70 × 40) − (0.30 × 120) = 28 − 36 = **−$8 per trade**

The second trader wins most of the time and still loses on average. This is why a high win rate can be misleading, particularly for traders who take small profits and let losses run.

## Your Costs Belong in the Number

Use your results after anything that reduces them. If your account or platform has fees that come out of your results, include them in each trade before you calculate. An expectancy that looks slightly positive before costs can be zero or negative after them.

## How Many Trades Is Enough?

Small samples mislead. With 10 trades, one or two results can swing every figure. Treat early numbers as notes, not conclusions. A rough rule of thumb many traders use is to look for at least a few dozen trades from one method, under the same conditions, before drawing any conclusion, and more is better. Do not mix different setups in one figure, because it hides which one carries the result.

Also check that the sample covers different days. A method that has only been tested in one kind of market can look better than it is.

## What the Stats Mean on a Prop Account

The numbers connect to your rules in several ways:

- **Loss limits.** The floor is end-of-day trailing and, on some plans, a daily loss limit also applies. Your average loss and your longest losing run decide how much room you need. If a streak of five average losses uses most of your room, your size is too large. See [Position Sizing That Protects Profit](/blog/position-sizing-that-protects-profit)
- **Consistency.** On plans with a consistency rule, your best day can be only a set share of your profit. A method that earns through a few large winners is more exposed to that rule. See [The Consistency Rule: Why One Big Day Can Delay Your Payout](/blog/consistency-rule-one-big-day)
- **Winning days.** Payouts need a number of winning days, each above a minimum profit. Expectancy per trade, times your usual trades per day, tells you roughly what a day looks like. [How Payouts Work at FundedSky](/blog/how-fundedsky-payouts-work) lists the minimums
- **Short holds.** Profit from trades held under 11 seconds counts only up to 50% for payout purposes, so a method built on very short trades has an expectancy that does not count in full

## Reading Your Stats Honestly

A few habits that keep the numbers useful:

1. **Record every trade,** including the ones you would rather forget
2. **Use one method per sheet.** Separate setups, times of day and instruments
3. **Look at the average loss first.** It is the number you control most
4. **Watch the trend, not one week.** Compare blocks of trades
5. **Check that the plan matches the numbers.** If your plan says "cut losses fast" but your average loss is twice your average win, the plan is not being followed

## Common Traps

- **Chasing a higher win rate** by taking profit sooner, which lowers the average win
- **Moving stops** to avoid a loss, which lowers the win rate on paper and raises the average loss in practice
- **Ignoring a negative expectancy** because the last few days were good
- **Trusting a result from fewer than a few dozen trades**

## A Simple Weekly Review

Once a week, take the week's trades and calculate: number of trades, win rate, average win, average loss and expectancy. Write a line under it. Over a month, you have something far more useful than any single day's profit. The Journal in your dashboard keeps the trades, so you can work from real records.

## Where to Go Next

Check the loss limits for your plan on the [Trading Rules page](/rules), and read [Drawdown and Daily Loss Limits Explained](/blog/drawdown-and-daily-loss-limits-explained) to turn your numbers into a size.

Trading involves risk, FundedSky accounts are simulated, and past statistics do not predict future results or guarantee a payout.
