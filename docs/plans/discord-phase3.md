# Discord Phase 3: Owner Decisions (Dec 3, 2026)

The owner picked all 15 additions. Rules for all of them:
- Real data only.
- Public posts name a trader only if Share My Wins is on; otherwise they leave the trader out.
- Mock and test traders are never included.
- Every DM type can be switched off in trader Settings › Discord Alerts.
- Times are ET.

## Recognition: lane dc-recog, file server/dc_recog.js
1. **Weekly leaderboard:** Mondays at 9:00 AM ET. The top 10 by **profit % for the week** (Mon to Fri of the previous week), one line per trader, showing % only and no dollars. It is posted in the Wins and Payouts channel.
2. **Trader of the Month:** the 1st of the month at 10:00 AM ET. The trader with the highest monthly profit %, among those with at least 1 payout or a funded account. It is posted in Wins and Payouts.
3. **Milestone posts:**
   - first payout, passed evaluation, $10K and $50K lifetime payouts, and 1-year anniversary (first paid order);
   - each is posted once per trader per milestone, in Wins and Payouts.
4. **Live stats counters:** locked voice channels whose names are updated once a day, "💸 Paid Out: $X" and "👥 Members: N". Discord limits how often a channel can be renamed.
5. **Monthly recap:** the 1st of the month at 9:00 AM ET, with the month's real totals (payouts paid as count and $, accounts funded, evaluations passed). Zero lines are left out. It goes to the Recap channel.

## DMs: lane dc-dms, extending server/dc_alerts.js
6. **Welcome series:** a DM on day 1 and day 3 to members who haven't linked their FundedSky account. It stops once they link.
7. **Payout window open:** a DM when an account first becomes eligible to request a payout, once per eligibility window.
8. **Inactivity warning:** a DM before an account hits its plan's inactivity rule.
9. **Evaluation ended:** a kind DM after a failed evaluation, with an education link. **No discount code.**

## Community content: lane dc-engage, file server/dc_engage.js
10. **Daily journal thread:** weekdays at 7:00 AM ET, a "Today's Plan / Today's Review" post in the trading-journal forum.
11. **Weekly poll:** Mondays, using Discord's native poll, for example "What are you trading this week?".
12. **Weekly rules quiz:** Wednesdays. 3 questions built from the real plan rules, with answers the next day.

## Support: lane dc-help, file server/dc_help.js
13. **Help Center auto-answer:**
   - The bot reads new messages in #general and #faq every minute through REST, because it has no gateway.
   - If a question matches a help article, it replies with the article link.
   - At most one reply per member every 10 minutes, and never to staff.
14. **Ticket follow-up:** a DM 24 hours after a ticket closes: "Did this solve it? 👍 / 👎". The answers are recorded for support stats.

## Market data: lane dc-market, file server/dc_market.js
15. **Pre-market brief and closing recap** for ES, NQ, CL and GC. This is built and tested now, but **switched off until a price feed is connected** (Settings › Integrations › Price Feed). Until then it posts nothing and gives one Mod Log note.
