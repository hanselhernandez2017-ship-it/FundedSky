# Sky Bot: Owner Guide

Sky Bot works in your Discord server. It posts news and results, gives traders their roles, runs the ticket and
rules buttons, sends traders alerts, and helps you spot scam accounts. It uses Discord's HTTP API only (no always-on connection).
Code: `server/discord.js`. Settings: Back Office › Settings › Integrations › Discord.

You enter every key yourself in the back office. Nobody else needs to see them.

## Sky Bot Look

- **Name:** Sky Bot. The Intercom AI agent is also called Sky Bot.
- **Avatar:** the crystal-horizon orb.
- **Profile banner:** Orb Rising.
- **Server icon:** the crystal FS.
- **FundedSky account profile banner:** needs Discord Nitro. The file is in the Discord kit at `profile-banners/fundedsky-B@2x.png`.

## Still To Do (Owner)

- Paste the **OAuth Client Secret** into Settings › Integrations › Discord › Keys. Link Discord needs it.
- Connect a **price feed** for the market brief (see Market Brief below).
- Get **Nitro** to set the FundedSky account profile banner.
- Add the social **Connections** on the FundedSky account.

## Launch Checklist

Work through these in order. Each step links to the section that explains it.

1. **Re-invite Sky Bot** with the new permissions (see [Invite Sky Bot](#invite-sky-bot)). This adds Read Message History,
   Manage Threads and Create Events. You can also add them to Sky Bot's role by hand.
2. **Turn on the two privileged intents** in the Developer Portal › Bot › Privileged Gateway Intents:
   - **Server Members**. Scam protection needs it to list members. Without it, the Mod Log gets one note a day:
     "Scam Protection Cannot Read Members".
   - **Message Content**. Ticket transcripts need it. Without it, transcripts keep only file names and times, and the Mod Log
     gets one reminder a day.
3. **Order the roles.** Sky Bot's role must sit above every auto role: Member, Evaluation, Funded Trader, size roles,
   Paid Out, Paid 5×, Paid 10×, Champion, Veteran and Live Ping. Then press **Test** in Settings › Integrations › Discord.
   It reports any problem.
4. **Make roles mentionable:** Moderator (for ticket pings) and Live Ping.
5. **Pick these in Settings › Integrations › Discord** (click **Load Channels and Roles** first):
   - Channels:
     - Calendar, Market, Recap, Blog and Tips, and Giveaways
     - Live (a Stage or Voice channel), Status and Mod Log
     - Payouts, Rule Updates, Deals, Competitions, Funded News, Support and Rules
   - Roles:
     - Member, Evaluation, Funded, Moderator and Admin
     - Paid Out, Paid 5×, Paid 10×, Champion, Veteran and Live Ping
     - One role for each account size
   Anything you leave on Not Set is skipped.
6. **Register Commands.** New commands register themselves within 15 minutes of a deploy. You can also press **Register Commands**
   straight away.
7. **Run the first role sync** after you pick the new roles. Press **Check Roles Now** at a quiet hour.

## Setup Details

### Developer Portal (discord.com/developers/applications)

Open your application (or make one with **New Application**), then copy these into Settings › Integrations › Discord › Keys:

| Back office field | Where it is in the Developer Portal |
|---|---|
| Application ID | General Information › Application ID |
| Public Key | General Information › Public Key |
| OAuth Client ID | OAuth2 › Client ID (the same number as the Application ID) |
| OAuth Client Secret | OAuth2 › Client Secret › Reset Secret (secret: stored encrypted, never shown again) |
| Bot Token | Bot › Reset Token (secret: stored encrypted, never shown again) |
| Server ID | In Discord: User Settings › Advanced › Developer Mode on, then right-click the FundedSky server › Copy Server ID |

Then paste these two addresses into the Developer Portal. The Keys drawer shows both with a Copy button.

| Developer Portal field | Value for production |
|---|---|
| General Information › **Interactions Endpoint URL** | `https://fundedsky.com/discord/interactions` |
| OAuth2 › **Redirects** › Add Redirect | `https://app.fundedsky.com/api/discord/callback` |

Discord checks the Interactions Endpoint URL when you save it. Save the Public Key in the back office first, or Discord's check
fails.

On the **Bot** page, leave **Public Bot** off. Turn on the two privileged intents from the Launch Checklist (step 2).

### Invite Sky Bot

Use this address, with your Application ID in place of `APP_ID`:

```
https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot+applications.commands&permissions=17953231850497
```

`17953231850497` is these permissions, and nothing else:

| Permission | Why |
|---|---|
| Create Invite | The website's permanent Join the Discord invite, made once in the Welcome channel (server/community.js) |
| View Channels | See the channels it posts in |
| Send Messages | Posts and panels |
| Embed Links | The posts are embeds |
| Attach Files | Certificate pictures and deal pictures |
| Read Message History | Reads ticket threads for transcripts |
| Manage Roles | Member, Evaluation, Funded Trader, size roles and the payout and reward roles |
| Create Private Threads | One private thread per ticket |
| Send Messages in Threads | The first message in each ticket |
| Manage Threads | Archives and locks a ticket when it closes |
| Create Events | Live session events in the live channel |

If Sky Bot is already in the server, you can re-invite it with this address, or add these permissions to Sky Bot's role by hand.

### Roles: the Order Matters

In Server Settings › Roles, drag Sky Bot's own role (named Sky Bot) **above every role it gives**. Discord only lets Sky Bot
give or take roles that sit below its own. **Test** in the back office tells you if the order is wrong.

To let new tickets ping Moderators, open the Moderator role and turn on **Allow anyone to @mention this role**. Sky Bot doesn't
have the Mention Everyone permission, so without this the ping doesn't notify anyone.

### Server Setup Notes

- **Live Ping** must be mentionable.
- **Counter channels:** the two stats voice channels, 💸 Paid Out and 👥 Members, deny **Connect** to @everyone. Sky Bot's role
  is allowed **View Channel**, **Manage Channel** and **Connect** on both. Without Connect, Sky Bot can't see them.
- **Categories:** Sky Bot's role has **View** and **Send** on the Start Here and Learn categories.
- **Rules gate:** @everyone can't see Community, Learn or Help. Member, Moderator and Sky Bot can.

### Actions (Settings › Integrations › Discord Bot card)

- **Register Commands**: adds the FundedSky commands (`/account`, `/rules`, `/promo`, `/refer`, `/faq`, `/close` and `/link`) to
  the server. Run it once, and again if the Application ID changes.
- **Post Rules Panel**: posts the green **I Agree to the Rules** button in the Rules channel. Post your rules above it first.
  Clicking it gives the Member role and replies "You're in. Welcome to FundedSky. Staff never DM you first — report anyone who
  does." (only the clicker sees it). Clicking again just says they already have access. The rules panel carries the same
  warning.
- **Post Ticket Panel**: posts the **Open a Ticket** button in the Support channel. Each click opens a private thread with that
  person and pings Moderators. One ticket every 10 minutes per person.
- **Post Status Update**: posts an update in the Status channel.
- **Check Roles Now**: puts every linked trader's roles right, in the background. The result goes in the audit log
  (`discord.sync.done`). This also runs every night after 3:00 AM ET.

## Auto Roles

Roles are given to real traders only. Banned traders get no roles. Suspended traders keep Member only.

- **Member:** as long as the trader is linked and not banned.
- **Evaluation:** while they have an open evaluation.
- **Funded Trader:** while they have an open funded account.
- **Size roles:** one per size among the trader's open accounts. If a size is removed from the catalog, its role is taken off
  everyone. Clear that role ID in the Keys drawer afterwards.
- **Payout milestones:** Paid Out, Paid 5× and Paid 10×. Only the highest one reached is given, and only while Share My Wins
  is on. If Paid 10× isn't picked, a trader with 10 or more payouts gets Paid 5× instead.
- **Champion:** 1st place in a competition. It is kept for good, and only with Share My Wins on. Gold is allowed here because
  it is a trophy.
- **Veteran:** the trader's first paid order (above $0) is at least 6 months old.
- **Unlink, re-link and data deletion** remove only the FundedSky roles the member actually holds. Live Ping and Moderator are
  left alone, except that deleting personal data also removes Live Ping.
- **Timing:** new roles appear within 15 minutes, or straight away with **Check Roles Now**.

## Link Discord (Traders)

In Settings › Profile, **Link Discord** sends the trader to Discord. Discord asks them to allow `identify` and `guilds.join`.
After that they're linked, added to the server, and given their roles (see Auto Roles above).

Roles change a few seconds after a purchase, a pass, funding, a breach or a close. Anything missed is fixed within 15 minutes.
**Unlink**, or linking a different Discord account, takes the roles off the old account. Someone who leaves the server is skipped
until they re-link, click I Agree to the Rules again, or the nightly check finds them back. Deleting a trader's personal data
removes their link and their roles.

## Trader Commands

Answers are always private to the person who asked. Members are limited to 12 commands a minute.

- **/account:** up to 5 open accounts. For each one: balance, drawdown left, daily loss left (with the reset time), days traded
  and the minimum, profit target (or the instant goal, or what can be withdrawn now), and payout eligibility with up to 3
  reasons. Suspended traders are told that payout requests are blocked.
- **/rules:** that account's own Rules tab.
- **/promo:** the newest campaign code that still works (the one the Deals channel posts), with any limits. Otherwise it says
  "No promo right now."
- **/refer:** the trader's affiliate link and earned tier. Otherwise it shows how to apply, "in review", or the date they can
  apply again.
- **/faq:** the top 3 help-centre matches.
- **Who can use them:** /account, /rules and /refer need a linked account. /promo and /faq work for anyone. Suspended traders
  can use /account and /rules.

## Wins and Payouts Posts

Sky Bot posts these on its own:

| When | Where | What |
|---|---|---|
| A payout is marked paid | Payouts | Amount, account size and plan, with the payout certificate |
| A trader passes an evaluation and gets the funded account | Payouts | "Just Funded", with the pass certificate |
| An announcement with **Post to Discord** goes live | Announcements | Title, message and link |
| An announcement for Funded Traders with **Post to Funded News** goes live | Funded News | The same |
| A catalog change changes the trading rules | Rule Updates | A short list of what changed |
| A campaign with a promo code goes out | Deals | Headline, promo code, discount, dates and the campaign's picture |
| A competition starts or ends, and daily after 5:00 PM ET while it runs | Competitions | Start, results, and the day's top 10 |

Traders are named only if they linked Discord and turned on **Share My Wins on Discord** in Settings › Profile. Otherwise the
post says "a FundedSky trader", and the certificate has no name and no certificate ID. Each post goes out once. Nothing that
happened before Sky Bot was first set up is posted, and mock or test traders are never posted.

Competition posts follow the same rule. The daily leaderboard and the results show an opted-in trader as their @mention, and
everyone else as "Trader #<rank>", with no name and no country.

If no Bot Token is saved but the old **Channel Webhook URL** is, payouts still go to that channel as plain text that never names
anyone. That's how it worked before.

## Phase 3 Features

Channel and schedule details are set for each feature below. All times are ET. Every post uses real data only, and mock and
test traders are never included.

### Recognition

Named traders appear only if Share My Wins is on. Everyone else is left out.

- **Weekly leaderboard:** Mondays at 9:00 AM ET. The top 10 by profit % for the week (Monday to Friday of the previous week).
  One line per trader, showing % only, with no dollars. Posted in Wins and Payouts.
- **Trader of the Month:** the 1st of the month at 10:00 AM ET. The trader with the highest monthly profit %, among those with
  at least 1 payout or a funded account. Posted in Wins and Payouts.
- **Milestones:** posted in Wins and Payouts, once per trader per milestone:
  - first payout
  - passed evaluation
  - $10K lifetime payouts
  - $50K lifetime payouts
  - 1-year anniversary (first paid order)
- **Paid Out and Members counters:** two locked voice channels, **💸 Paid Out: $X** and **👥 Members: N**. They are renamed
  once a day, because Discord limits how often a channel can be renamed.
- **Monthly recap:** the 1st of the month at 9:00 AM ET, in the Recap channel. It shows the month's real totals: payouts paid
  (count and $), accounts funded, and evaluations passed. Zero lines are left out.

### Trader DMs

Each DM below has its own switch in trader Settings › Profile › Discord Alerts, except the welcome series.

- **Welcome series:** a DM on day 1 and day 3 to members who haven't linked their FundedSky account. It stops once they link.
  This one has no switch.
- **Payout window open:** a DM when an account first becomes eligible to request a payout. Once per eligibility window.
- **Inactivity warning:** a DM before an account hits its plan's inactivity rule.
- **Evaluation ended:** a kind DM after a failed evaluation, with an education link. It has **no discount code**.
- **Ticket follow-up:** a DM 24 hours after a ticket closes: "Did this solve it? 👍 / 👎". The answers are recorded for
  support stats.

### Community Content

Posted in #general, except the daily journal.

- **Daily journal thread:** weekdays at 7:00 AM ET. A "Today's Plan / Today's Review" post in the trading-journal forum
  (#trading-journal).
- **Weekly poll:** Mondays, using Discord's native poll, for example "What are you trading this week?".
- **Weekly rules quiz:** Wednesdays. 3 questions built from the real plan rules. Answers are posted the next day. The
  questions are specific to each plan.

### Help Center Auto-Answer

- Sky Bot reads new messages in #general and #faq every minute, using Discord's REST API (it has no always-on connection).
- If a question matches a help article, Sky Bot replies with the article link.
- At most one reply per member every 10 minutes. Sky Bot never replies to staff.

### Market Brief

- A pre-market brief and a closing recap for ES, NQ, CL and GC.
- **Off until a price feed is connected.** Connect it in Settings › Integrations › Price Feed. Until then it posts nothing
  and gives one Mod Log note.

## Channel Picks

| Feature | Channel |
|---|---|
| Trading Journal | #trading-journal (forum) |
| Community | #general |
| Paid Out Counter | 💸 Paid Out |
| Members Counter | 👥 Members |
| Help Center Watch | #general |
| Help Center Watch 2 | #faq |
| Recap | Weekly and Monthly Recap |

## Trader DM Alerts

- **Types:** near drawdown and daily loss, pass, breach, payout status, and identity check (KYC).
- **Switches:** each type has its own switch in trader Settings › Profile › Discord Alerts. All are on by default.
- **Limits:** at most one of each alert per account a day. Payout emails that name their payout go once per payout.
- **Wording:** a DM uses the email's own wording. Nothing is invented.
- **Closed DMs:** if a trader's DMs are closed, Sky Bot backs off for 7 days, and Settings shows: "We can't DM you. Allow DMs
  from server members."
- **KYC reminder:** one DM 3 days after the trader first becomes eligible for a payout, while they are still unverified.
- **Test traders:** mock and test traders never get DMs.

## Daily Content

All times are ET, shown to members in their own local time.

- **Economic calendar:** weekdays from 7:30 AM, built from Back Office › Content › News. Staff must enter the week's news there.
  If the list is out of date, Sky Bot posts nothing and sends one daily reminder to the Mod Log.
- **Event warnings:** before CPI, FOMC, NFP and other high-impact events, with a live countdown. All-day events get no warning.
- **Market bells:** open at 9:30 AM, close at 4:00 PM, or at the early-close time on short days. None on holidays. A holiday or
  short-day notice goes out at 5:00 PM the business day before. All of this follows the holiday list in the calendar code.
- **Weekly recap:** Fridays at 5:15 PM, covering the previous Friday 5:15 PM to this Friday 5:15 PM.
  - Lines: payouts paid (count and $), accounts funded, and evaluations passed.
  - Real data only. Mock and test traders are excluded, but banned traders' payouts are included.
  - Lines with zero are left out.
- **Blog:** new posts from the last 2 days only, so there is never a backlog.
- **Daily tip:** weekdays at 8:00 AM, from the published education lessons. Tips stop when Education is off. Lesson links open
  the exact lesson only for the main course.

## Giveaways (Back Office › Community)

- **Who runs them:** only admins create, cancel, draw and redraw.
- **Prize:** a free evaluation up to $50K. The code works only on that exact plan and size.
- **Limits:**
  - 1 to 3 winners per giveaway.
  - At most 2 giveaways scheduled or running at once.
  - At most 6 codes per ET month, redraws included.
  - If the monthly cap is reached when a giveaway ends, it is held and drawn automatically next month.
- **Who can enter:** linked, active, real, non-staff, not-banned traders with at least one paid order that wasn't refunded or
  charged back. This is checked when they enter and again at the draw. One entry per FundedSky account.
- **The draw:** fair, using a cryptographic random number generator. The audit log records the entry count and a fingerprint
  (SHA-256) of the entry IDs.
- **Codes:**
  - Each code is single use, tied to the winner, valid for 30 days, and sent by DM. It also appears in the bell and in Rewards
    (or "type it at checkout" if Rewards is off).
  - Codes are never posted publicly. Support sees only the last 4 characters.
  - Winners are named only if they turned on Share My Wins. Otherwise they appear as "Winner #1".
- **Redraw:** needs a reason and the current winner's trader ID. It is refused while a real pending order holds the code. The
  old code stops working at once, and checkout refuses withdrawn codes with "That code was withdrawn."
- **Times:** ISO with a time zone, or ET `YYYY-MM-DD HH:MM`. A giveaway can be run 10 minutes to 60 days ahead.

## Scam Protection

Sky Bot only flags. It never kicks, bans or DMs anyone.

- **Scan:** every 5 minutes, up to 10,000 members per run. It needs the Server Members intent (Launch Checklist, step 2).
- **Impersonation:** names (username, display name, nickname) that imitate FundedSky or staff, including look-alike letters.
  Also titles on their own, such as "Support", "Admin", "Mod Team" or "Official Support".
- **Banned traders:** their linked Discord accounts are flagged and posted as "Banned Trader Joined" when they are in the server.
  Real bans are read from the audit log.
- **Reviewing flags:** use the **Dismiss** button in the Mod Log (Moderator, Admin role, or Discord Administrator), or
  Back Office › Community › Scam Flags (support and admin).
- **Keeping data:**
  - Names on flags are wiped 90 days after a flag is resolved or goes stale.
  - A banned trader's scrambled fingerprint is kept for 2 years after the ban, for fraud prevention. The privacy policy must
    mention this.
- **Old bans:** a one-off backfill covers bans from before the audit log recorded statuses.

## Live Sessions

- Create a session in Back Office › Community. It becomes a Discord scheduled event in the Live channel.
- The post has a **Notify Me** button that turns the Live Ping role on or off for the person who clicks.
- Reminders ping @Live Ping 24 hours and 15 minutes before the session.
- When a session finishes, its event is ended. Times are ET.

## Ticket Transcripts

- **Closing:** a Moderator, an Admin or the ticket's opener closes it, using the **Close Ticket** button or `/close`.
- **What is saved:** up to 2,000 messages, with the author, time, text and attachment file names only. Then the thread is
  archived and locked.
- **Keeping data:** transcripts are kept for 1 year. They are deleted along with a person's personal data, including
  transcripts the person wrote in.
- **Viewing:** in Back Office › Community. Each view is logged.
- **Needs:** the Message Content intent (Launch Checklist, step 2).

## Status Alerts

- **Public posts:** only for checkout, trading or sign-in, after 2 failed checks in a row. The post reads "Investigating: Checkout".
  A "Resolved" post follows, but only if an "Investigating" post went out first.
- **What counts as checkout down:** every connected payment processor failing its test, or real server errors since the
  previous check.
- **Payment processors not set up yet:** these only produce a Setup Note in the Mod Log.
- **Everything else:** goes to the Mod Log only.
