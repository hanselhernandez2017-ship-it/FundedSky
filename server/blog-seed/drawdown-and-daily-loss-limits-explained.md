---
title: "Drawdown and Daily Loss Limits Explained With Real Numbers"
slug: drawdown-and-daily-loss-limits-explained
era: futures
category: Prop Firm Basics
summary: "How FundedSky's end-of-day trailing maximum loss and daily loss limit work, with worked examples and the actual limits for every plan and size."
cover: https://images.unsplash.com/photo-1590283603385-17ffb3a7f29f?auto=format&fit=crop&w=1600&q=80
cover_credit: Photo via Unsplash
featured: false
seo_title: "Drawdown and Daily Loss Limits Explained"
seo_description: "How end-of-day trailing drawdown and the daily loss limit work on FundedSky accounts, with worked examples and the real limits for each plan and size."
---

Two limits decide how long an account survives: the **maximum loss** (often called drawdown) and the **daily loss limit**. They are easy to mix up and easy to underestimate. This guide explains both with FundedSky's real numbers.

## The Maximum Loss: Your Floor

Every account has a **floor**. If your balance reaches the floor, the account closes. The distance between your starting balance and the floor is the maximum loss for your plan and size.

On FundedSky the floor is **end-of-day trailing**. That has three parts:

1. The floor starts at your starting balance minus the maximum loss
2. At the end of each trading day, if your balance is a new high, the floor moves up to that high minus the maximum loss
3. The floor does not move down

### Worked Example: Essential 50K Evaluation

The maximum loss is $2,000, so the account starts at $50,000 with a floor at $48,000.

| End of Day | Balance | Floor |
|---|---|---|
| Start | $50,000 | $48,000 |
| Day 1 | $50,800 | $48,800 |
| Day 2 | $50,300 | $48,800 |
| Day 3 | $51,500 | $49,500 |

Day 2 is the interesting one. Your balance fell, but the floor stayed where it was. Your room to lose shrank from $2,000 to $1,500. That is the trailing part: profit that you give back does not give back the cushion.

The floor moves at the end of the day, based on your highest end-of-day balance. It does not chase every swing during the session. But if your balance reaches the floor at any time, the account closes.

## Where the Floor Stops on a Funded Account

On a funded account, the floor does not trail forever. It stops **$100 above your starting balance**.

Using the same 50K example: the floor first reaches $50,100 once your highest end-of-day balance hits $52,100 (that is $2,000 of maximum loss plus $100). From then on, the floor stays at $50,100 however high the balance climbs.

This is a real benefit. After that point your cushion grows with your profit instead of staying fixed. It is also why the early profit on a funded account matters so much.

## The Daily Loss Limit: A Pause Button

The daily loss limit is a cap on how much you can lose in one trading day. On FundedSky, reaching it **pauses the account for the rest of the day**. It does not close the account. Trading becomes available again when the day resets at 6:00 PM Eastern.

Which plans have it:

- **Essential:** yes
- **Instant:** yes
- **Prime:** no daily loss limit

### The Limits, Plan by Plan

**Maximum loss**

| Size | Essential | Prime | Instant |
|---|---|---|---|
| 25K | $1,000 | $1,250 | $1,000 |
| 50K | $2,000 | $2,500 | $2,000 |
| 100K | $3,000 | $3,500 | $3,000 |
| 150K | $4,500 | $5,000 | $4,500 |

**Daily loss limit**

| Size | Essential | Prime | Instant |
|---|---|---|---|
| 25K | $500 | None | $500 |
| 50K | $1,000 | None | $1,000 |
| 100K | $1,500 | None | $1,500 |
| 150K | $2,250 | None | $2,250 |

On Essential and Instant, the daily limit is exactly half the maximum loss at every size.

## How the Two Limits Work Together

Think of the daily loss limit as the guard on the daily clock and the maximum loss as the guard on the whole account.

On Essential 50K, the daily limit is $1,000 and the maximum loss is $2,000. A single full-limit day takes half your room. Two of them in a row, with no recoveries, takes the account to the floor.

Even a pause is expensive. A day lost at the full daily limit means you start the next day with a lower balance and a floor that has not moved down with it.

## What Prime's Missing Daily Limit Really Means

Prime gives you more maximum loss and no daily limit. That sounds like pure freedom, but it removes a safety net. Nothing pauses you mid-session. A hard day can go straight through to the floor.

If you trade Prime, build the net yourself. A self-set daily stop is the single most useful habit you can add, and [this guide](/blog/daily-stop-plan-before-you-trade) shows how.

## Practical Rules of Thumb

These are habits, not guarantees:

- **Know your floor every morning.** Write it next to your balance
- **Think in "room", not "balance".** Room is your balance minus the floor
- **Make your daily stop smaller than the daily limit.** The limit is a last resort
- **Reduce size when room is small.** If you are close to the floor, the same trade is a bigger share of what you have left
- **Do not average down to avoid a stop.** Adding to a loser spends your room faster

## Common Misunderstandings

**"The daily loss limit protects my account."** It pauses the day, but one bad day at the limit can still take a large share of the maximum loss.

**"My floor will fall again if I lose."** It will not. The floor only moves up, and on funded accounts it stops $100 above the start.

**"The floor moves with every trade."** On FundedSky it is based on end-of-day balances.

## Where to Go Next

See the maximum loss and daily limit for your exact plan and size on the [Trading Rules page](/rules). To compare plans, visit the [plans section](/#plans).

Trading involves risk. FundedSky accounts are simulated and examples here are only illustrations of how the rules work, not predictions of results.
