# Discord bot phase 2: plan and owner decisions (Dec 3, 2026)

Phase 1 (merge 00a55bc) is HTTP interactions only: link, role sync, rules gate, posts, tickets. Phase 2 adds everything below.
The plan comes from the server eng lead; the decisions are the owner's.

## Owner decisions (final)
- **DM alerts.**
  - Use the email thresholds: drawdown at 20% of max loss left, daily loss at 80% of the limit.
  - At most once per account per day.
  - All types are on by default, and each one can be switched off in trader Settings.
  - Types: near-drawdown, pass, breach, payout status, KYC.
- **KYC.** Forward the `kyc` and `kycmore` emails as DMs, plus one reminder 3 days later if the trader is eligible for a payout and still not verified.
- **Daily tip.** Weekdays at 8:00 AM ET, rotating through the published education lessons (title, one line, link). Nothing new is written.
- **Time zone.** ET everywhere. Show times as Discord `<t:...>` timestamps so members see their own local time.
- **Economic calendar.**
  - Source: the staff-entered `content.news` weekly list, with no outside feed.
  - Post the list at 7:30 AM ET on weekdays.
  - Warn 15 minutes before CPI, FOMC and NFP.
  - If the week is stale, don't post; send a nudge to the Mod Log instead.
- **Market bells.**
  - Open 9:30 AM ET, close 4:00 PM ET. On short days the close bell moves to the early-close time (calendar.js).
  - Holiday notices at 5:00 PM ET on the business day before.
- **Weekly recap.**
  - Fridays at 5:15 PM ET.
  - Real totals only: payouts paid (count and total $), traders funded, evaluations passed.
  - Leave out any line that is zero. Mock and test traders are excluded.
- **Roles.**
  - Size roles: every size among the trader's open accounts.
  - Payout milestones (Paid Out, Paid 5×, Paid 10×): give only the highest one reached, and only with Share My Wins on.
  - Competition Champion: 1st place, kept for good, only with Share My Wins on. Gold is allowed (trophy).
  - Veteran: first paid order 6 or more months ago.
- **Giveaways.**
  - Admins only can start one.
  - Prize: a `free_eval` of $50K or less.
  - Limits: at most 3 winners per giveaway, 2 live at once, 6 codes a month.
  - Entries: linked, active, real, non-staff traders only, one entry per FundedSky account.
  - The draw uses `crypto.randomInt`, and the audit entry records the entry count and a SHA-256 of the entry list.
  - The code is bound to the winner's account, expires in 30 days and is sent by DM.
  - The winner is named only with Share My Wins on. Redraws are done by hand only.
- **Current promo (`/promo`).** The live code of the most recent active campaign (the one the Deals channel posts). Otherwise reply "No promo right now".
- **Scam protection.**
  - Flag only: no automatic kick or ban, and never DM new members.
  - Impersonation: compare names with staff names using confusable folding, polling every 5 minutes.
  - Banned traders' linked Discord accounts are flagged in the Mod Log.
  - Change the rules-panel and I Agree text to say "Staff never DM you first".
- **Status alerts.**
  - Post publicly only after 2 failed health checks in a row for checkout, trading or sign-in, then post "Resolved".
  - Everything else goes to the Mod Log only.
- **Ticket transcripts.**
  - Kept 1 year, and deleted with personal data.
  - Attachments are kept as file names only.
  - Capped at 2,000 messages.
- **Live sessions.**
  - Held in the Live Trading Room Stage channel, as Discord scheduled events created from the back office.
  - Reminders 24 hours and 15 minutes before.
  - An opt-in "Live Ping" role.

## Lanes
Each lane has its own test file, `tools/qa/dc_<x>.test.js`, and every lane except `dc-admin-ui` and `dc-docs` needs reviewer sign-off.

### Wave 1 (alone)

**1. dc-core** (senior-dev)
- **Plugin registry in `discord.js`.** Each module exports `{commands, autocomplete, components (by custom_id prefix), tick, clock, onMail, onLink, forget, forTrader, adminActions, traderActions}`. Dispatch to it from:
  - `handle()`
  - `registerCommands` (bulk overwrite, with an automatic re-register when the command hash changes)
  - `tick`
  - `forTrader`
- **1-minute clock.** Started wherever automations start; each post is claimed through `once()`.
- **Other changes in `discord.js`.**
  - Export the shared helpers.
  - Add the Close Ticket button to the ticket's first message.
  - Plugin `forget` hooks run from `forgetRoles`.
- **Routes.**
  - One dispatch route in `index.js`: `/discord/x/:mod/:act`.
  - One in `admin.js`: `need()` with the role each action declares.
  - The anonymize step calls `forget(uid, discordId)`.
- **One-line hooks.** Export `healthWarnings` from `admin.js`. In `mail.js`, `t()` calls `discord.onMail` (a no-op for now).
- **`integrations.js`.** Add every new channel and role key at once.
  - Channels: calendar, market, recap, blog_tips, giveaways, live, welcome.
  - Roles: paid1, paid5, paid10, champion, veteran, live_ping, plus `role_size_<n>` generated from the catalog's sizes.
- **`schema.sql`.** Add every new table in one change: `discord_giveaways`, `discord_giveaway_entries`, `discord_tickets` (transcript JSONB), `discord_flags`, `live_sessions`. Alert opt-outs go in `users.settings`, with no new column.
- **Stub modules:** `dc_account.js`, `dc_alerts.js`, `dc_content.js`, `dc_giveaway.js`, `dc_safety.js`, `dc_live.js`, `dc_ops.js`.
- **After this merges:** only `dc-roles` edits `discord.js`, and nobody else edits `schema.sql`, `integrations.js`, `index.js`, `admin.js` or `mail.js`.

### Wave 2 (in parallel, branched from main after dc-core merges)

**2. dc-roles** (senior-dev)
- Size, Paid Out/5×/10×, Champion and Veteran roles.
- Only the role section of `discord.js`: dynamic `MANAGED`, `decide`, `ROLE_SQL`, `dropRoles`, and the role-order check in `test()`.

**3. dc-trader** (senior-dev)
- `/account`, `/rules`, `/promo`, `/refer` and `/faq`, all in `dc_account.js`.
- Replies are deferred and ephemeral.
- An account option with autocomplete. With no option, list up to 5 open accounts.
- `/faq` uses `helpcenter.search`.

**4. dc-alerts** (senior-dev)
- The DM alerts, in `dc_alerts.js`, plus the opt-out toggles in the trader Settings UI (`web/src/tr_pages3.js` `dcBlock`). This is the only lane that touches the trader UI.
- When Discord answers 50007, back off for 7 days.
- `REAL_USER` is applied.

**5. dc-content** (developer)
- Calendar list and warnings, bells, holiday notices, recap, blog posts and the daily tip, all in `dc_content.js`.
- Needs reviewer sign-off, because the recap publishes payout totals.

**6. dc-giveaway** (senior-dev)
- In `dc_giveaway.js`.
- The coupon is inserted in the same transaction as the draw.
- The draw is idempotent, keyed `dc:gw:draw:<id>`.

### Wave 3 (in parallel, after wave 2 merges)

**7. dc-safety** (developer)
- In `dc_safety.js`: polls List Guild Members every 5 minutes.
- Keeps an `idKey` hash so banned traders' Discord accounts can still be flagged after their data is deleted.

**8. dc-ops** (developer)
- Live sessions and ticket transcripts in `dc_live.js`; status alerts in `dc_ops.js`.
- **Live sessions:** scheduled events with create, edit and cancel, and reminders.
- **Transcripts:** Close Ticket and `/close` page through the thread's messages, save them, then archive and lock the thread.
- **Status:** a health watch posts to the Status channel and the Mod Log.

**9. dc-admin-ui** (developer)
- A new Community page (`web/admin/pages/community.js`/`.css`, plus a `meta.json` entry edited as text) with tabs for giveaways, live sessions, transcripts and flags.

**10. dc-docs** (junior-dev)
- Update `docs/integrations/discord.md`. Every other lane reports its notes for this instead of editing it.

## Discord limits
- **DMs.**
  - They reach only members who share the server and allow DMs from server members. Otherwise Discord answers 50007; back off when it does.
  - Repeated 401, 403 or 429 errors count toward Discord's limit of 10,000 bad requests per 10 minutes. Past it, the bot's IP is blocked for an hour.
- **Speed.**
  - 50 requests a second overall, and 5 messages every 5 seconds per channel.
  - Interactions must be answered within 3 seconds, so defer everything. The interaction token lasts 15 minutes.
  - Autocomplete returns at most 25 choices and can't be deferred.
- **Commands.** At most 200 command creates a day per server.
- **Permissions.**
  - New bot permissions: Read Message History, Manage Threads and Create Events, which gives `permissions=17953231850496`. Re-invite the bot or edit its role to apply them.
  - The bot's role must sit above every new auto role. The ping roles must be mentionable.
- **Privileged intents.** Turn on Server Members and Message Content in the Developer Portal. Without Message Content, transcripts come back empty.
- **What needs a gateway.** Reacting the instant someone joins, scanning chat for scam links, and real-time name changes. We use none of these; polling covers impersonation.
