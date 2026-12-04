# Discord Bot: Owner Setup

The FundedSky bot posts to your Discord server, gives traders their roles, and runs the ticket and rules buttons. It uses Discord's
HTTP API only (no always-on connection). Code: `server/discord.js`. Settings: Back Office › Settings › Integrations › Discord.

You enter every key yourself in the back office. Nobody else needs to see them.

## 1. Developer Portal (discord.com/developers/applications)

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

On the **Bot** page, leave **Public Bot** off. You don't need any Privileged Gateway Intents.

## 2. Invite the bot

Use this address, with your Application ID in place of `APP_ID`:

```
https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot+applications.commands&permissions=343865871360
```

`343865871360` is these permissions, and nothing else:

| Permission | Why |
|---|---|
| View Channels | See the channels it posts in |
| Send Messages | Posts and panels |
| Embed Links | The posts are embeds |
| Attach Files | Certificate pictures and deal pictures |
| Manage Roles | Member, Evaluation and Funded Trader |
| Create Private Threads | One private thread per ticket |
| Send Messages in Threads | The first message in each ticket |

## 3. Roles: the order matters

In Server Settings › Roles, drag the bot's own role (named after the app) **above Evaluation, Funded Trader and Member**. Discord
only lets a bot give or take roles that sit below its own. **Test** in the back office tells you if the order is wrong.

To let new tickets ping Moderators, open the Moderator role and turn on **Allow anyone to @mention this role**. The bot doesn't
have the Mention Everyone permission, so without this the ping doesn't notify anyone.

## 4. Pick channels and roles

1. In the Keys drawer, save the Bot Token and Server ID.
2. Click **Load Channels and Roles**. Each channel and role field becomes a list of your server's own channels and roles.
3. Pick a channel for each of these: Announcements, Wins and Payouts, Rule Updates, Deals, Competitions, Funded News, Status,
   Mod Log, Support and Rules. Pick these roles: Member, Evaluation, Funded Trader and Moderator. Anything you leave on Not Set
   is skipped.
4. Click **Save and Test**. Test checks the token, the server, that the bot can see every picked channel, that every picked role
   exists, and that the bot's role is above the ones it gives. It posts nothing.

You can turn on Developer Mode and paste IDs by hand instead.

## 5. Actions (Settings › Integrations › Discord Bot card)

- **Register Commands**: adds `/link` to the server. Run it once, and again if the Application ID changes.
- **Post Rules Panel**: posts the green **I Agree to the Rules** button in the Rules channel. Post your rules above it first.
  Clicking it gives the Member role and replies "You're in. Welcome to FundedSky." (only the clicker sees it). Clicking again just
  says they already have access.
- **Post Ticket Panel**: posts the **Open a Ticket** button in the Support channel. Each click opens a private thread with that
  person and pings Moderators. One ticket every 10 minutes per person.
- **Post Status Update**: posts an update in the Status channel.
- **Check Roles Now**: puts every linked trader's roles right, in the background. The result goes in the audit log
  (`discord.sync.done`). This also runs every night after 3:00 AM ET.

## What the bot does on its own

| When | Where | What |
|---|---|---|
| A payout is marked paid | Wins and Payouts | Amount, account size and plan, with the payout certificate |
| A trader passes an evaluation and gets the funded account | Wins and Payouts | "Just Funded", with the pass certificate |
| An announcement with **Post to Discord** goes live | Announcements | Title, message and link |
| An announcement for Funded Traders with **Post to Funded News** goes live | Funded News | The same |
| A catalog change changes the trading rules | Rule Updates | A short list of what changed |
| A campaign with a promo code goes out | Deals | Headline, promo code, discount, dates and the campaign's picture |
| A competition starts or ends, and daily after 5:00 PM ET while it runs | Competitions | Start, results, and the day's top 10 |

Traders are named only if they linked Discord and turned on **Share My Wins on Discord** in Settings › Profile. Otherwise the post
says "a FundedSky trader", and the certificate has no name and no certificate ID. Each post goes out once. Nothing that
happened before the bot was first set up is posted, and mock or test traders are never posted.
Competition posts follow the same rule: the daily leaderboard and the results show an opted-in trader as their @mention, and everyone
else as "Trader #<rank>", with no name and no country.

If no Bot Token is saved but the old **Channel Webhook URL** is, payouts still go to that channel as plain text that never names
anyone. That's how it worked before.

## Traders: Link Discord

In Settings › Profile, **Link Discord** sends the trader to Discord. Discord asks them to allow `identify` and `guilds.join`. After
that they're linked, added to the server, and given:

- **Member**, as long as they are linked.
- **Evaluation**, while they have an open evaluation.
- **Funded Trader**, while they have an open funded account.

Roles change a few seconds after a purchase, a pass, funding, a breach or a close. Anything missed is fixed within 15 minutes.
**Unlink**, or linking a different Discord account, takes the roles off the old account. Member stays only for someone who clicked I
Agree to the Rules themselves. Someone who leaves the server is skipped until they re-link, click I Agree to the Rules again, or the
nightly check finds them back. Deleting a trader's personal data removes their link and their roles.
