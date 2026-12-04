# Area: Server (payments, KYC, emails, integrations, rules)

Node.js + Express + Postgres. Entry is `server/index.js`. The schema is in `server/schema.sql` and is created on boot; migrations are in `server/migrate.js` and `mig_e.js`.

## Files
| What | Where |
|---|---|
| Routes for the public site, auth, checkout and webhooks | `server/index.js` |
| Back office API | `server/admin.js` |
| Trader API | `server/trader.js` |
| Sign-in, sessions, `BASE()` (public URL) | `server/auth.js`, `mfa.js`, `google.js` (Google callback always on the main domain) |
| Subdomains and cookies shared across them | `server/hosts.js` |
| Prices, notifications, audit log | `server/core.js` (`priceCart`, `notify`, `audit`) |
| Payments, Stripe, receipts, refunds | `server/payments.js` |
| Trading rules engine, simulated feed | `server/rules.js`, `ruletable.js`, `sim.js` |
| Third-party keys and calls (Sumsub, Rise, Track1099, Crisp, etc.) | `server/integrations.js`, configured in Back Office › Settings › Integrations |
| KYC (Sumsub): webhook, copying verified details (`kycSync`), document photos (`kycDocs`, `kycImage`) | `server/flows.js` |
| Emails: `mail.sendT(key, to, vars)`, templates | `server/mail.js`, templates in `server/emaildefs.json` (one line JSON; edit by load + dump with `ensure_ascii=False`) |
| Email list, welcome codes | `server/maillist.js` |
| Affiliates: list, apply, commission, payouts | `server/affiliates.js` |
| Packs and credits, competitions, certificates | `server/packs.js`, `comps.js`, `certs.js` |
| Mock data | `server/mock.js`, `seed.js` (`MOCK_DATA=wipe` before launch) |
| Card-testing defences: rate limits on orders and payments, decline caps (counters in `rate_counts`) | `server/guard.js` |
| Discord bot: REST client (queue, 429, netguard-only addresses), Link Discord (OAuth2), role sync, community posts, interactions (`POST /discord/interactions`, Ed25519) | `server/discord.js`; owner setup in `docs/integrations/discord.md`; tests `tools/qa/discord.test.js` |
| Certificate PNGs for Discord (named, and anonymous with no name or ID) | `server/certs.js` (`png`, `forPost`) |

## Rules for this area
- **Who works here:** money, sign-in, sessions, KYC, payouts, commission, schema and webhooks are **senior-dev** work and need **reviewer** sign-off.
- **Third-party services:** never call them from tests. For Sumsub use a local stand-in with `SUMSUB_BASE` (non-production only).
- **Write endpoints:**
  - Check the role with `need()`.
  - Validate input with `clean()`.
  - Write to the audit log for anything a trader would care about.
  - Return plain-English errors through `bad('...')`.
- **Webhooks:** must stay idempotent (Sumsub keeps a list of seen events).
- **Checking changes:** run `node --check server/<file>.js` after every edit. Restart with `tools/dev/up.sh` and test the endpoint with curl using `--resolve <host>:80:127.0.0.1 -b fs_sess=<token>`.
  In a lane (`docs/lanes.md`), restart with `tools/dev/lane.sh up <name>` and use the lane's port in place of 80.
- **Lanes and `DEV_HOST_PORT`:** `server/hosts.js` adds `DEV_HOST_PORT` to the subdomain addresses it builds (`urlFor`) so lane redirects keep their port. It is set only by `lane.sh` and is ignored in production and on Railway.
- **Session and link tokens are stored hashed** (`sessions.token` and `tokens.token` hold the SHA-256; `req.sess` is that key, `req.sessTok` the cookie). A test session inserted with a raw token (`hashed=false`) still works and is hashed by the server soon after.
- **Paid but not fulfilled:** `payments.sweepUnfulfilled` (automations) finishes paid orders without `meta.fulfilled` after 2 minutes; `core.fulfilOrder` is idempotent and returns `already: true` when it did nothing.
- **Discord (`server/discord.js`):**
  - Settings are in the `discord` integration (`integrations.js`): Bot Token and OAuth Client Secret are secrets; the IDs, the channel map (`ch_*`) and the role map (`role_*`) are plain fields. Never hard-code a channel or role ID.
  - Every Discord address goes through `netguard.discordUrl` (only `https://discord.com/api/v10`). For tests, use the local stand-in with `DISCORD_API_BASE` (`http://127.0.0.1:<port>`, non-production only). Never call real Discord from a test.
  - Posts are claimed with `automations.once()` (`auto_sent`, keys `dc:...`) before sending, and released when Discord could not be reached. The 15-minute run (`discord.tick`) catches anything missed. Nothing from before `kv discord.since` is posted, and mock or test traders never are.
  - Account changes call `discord.syncSoon(userId)` (5 s later, after the commit). The 15-minute run fixes anyone whose `users.discord_roles` no longer matches `decide()`; the nightly run (after 3 AM ET, in the background, outside the automations lock) reads each member's roles and sends only the differences. A trader Discord reports as not in the server gets `discord_left_at` and is skipped until they re-link, click I Agree to the Rules, or the nightly check finds them back.
  - OAuth callback host: `app.<base>/api/discord/callback` (`/api` answers on every host; the session cookie is shared). The state is an HMAC of the session key, user, time and nonce, valid 10 minutes, used once. Discord user tokens are never stored.
  - Interactions: `POST /discord/interactions` on the main domain, raw body before the JSON parser, CSRF-exempt (signed), timestamp at most 5 minutes old.
    - The first answer goes within `D.budget` (2 s; Discord allows 3): a handler still busy then gets a private defer and its answer arrives as an edit (`late()`). `finish(it, content)` never uses a token whose first answer was late, whose first answer has no reply of ours to edit (6, 7: that is the panel the button is on; 8, 9), or that is near 15 minutes old (also checked while queued, `call(..., { until })`); a 10015 logs the timings. Answer types that don't fit the interaction are replaced (`fit`). Close Ticket (`dc_ops`) edits its private reply before archiving and locking the thread it is in (an edit after the lock was the Dec 4 Unknown Webhook); a `deferred()` fn that answered itself returns `ANSWERED`.
    - DMs: a button on a bot DM has `user` only (no guild, no member). Only prefixes a plugin lists in `dm` are taken from a DM (`dc_help`: `hlp:`); everything else must come from the server. Tests `tools/qa/dc_interactions.test.js`.
  - Re-linking to a different Discord account takes the roles off the old one first (`dropRoles`, the same as Unlink). Deleting personal data clears the `discord_*` columns in the anonymize update and removes the roles in the background (`forgetRoles`).
  - Deleting personal data also covers Discord accounts linked before (Unlink or a re-link): `discord.pastIds(uid, tid)` finds them in the audit log (`discord.link`, `discord.unlink`, `discord.roles`) and the ticket and flag rows, leaving out any account another user holds or linked later, and anonymize passes them to every `forget` hook as `opts.pastIds`. Their rows go; roles come off the current link only.
  - Ban fingerprint (`dc_safety`, kind `banned_link`, 2 years): every Discord account a banned trader linked gets one, the current link and the `pastIds` ones (the scan: current link every run, past ones once per ban and daily, at most 25 traders a run, a failed read retried the next day; and `forget` when `wasBanned`). Lifting the ban closes them all (by `user_id`). A deletion never deletes, blanks or takes over another user's `banned_link` row.
  - After `pastIds` and `forget`, anonymize calls `discord.forgetAudit(uid, tid, ids, names)`: the trader's own audit entries (target = tid, or their own `discord.*` entries) lose the Discord ids and usernames. In `discord.link`/`unlink`/`roles`, `discord` and `replaced` become null with the keyed hash in their place (`dkey`, `replaced_dkey` = `idKey()`, so another user's `pastIds` still sees who linked an account last) and `username` becomes null. In any other entry of theirs, a top-level field holding one of their ids, or a `username`/`name`/`replaced_username` field holding one of their usernames, becomes null. Rows stay; `user.anonymize` keeps counts only (`discordAuditCleared`).
  - Market posts (`server/dc_market.js`, tests `tools/qa/dc_market.test.js`): a pre-market brief (8:45 AM ET on trading days) and a closing recap (4:15 PM ET, or 15 minutes after an early close) for ES, NQ, CL and GC, to the Market Bells channel. **Off until a price feed is connected**: the Price Feed integration is not built yet (Settings only shows it as Not Connected), so `feed()` returns null unless a feed is plugged in with `setFeed` or `integrations.priceFeed()` exists. The adapter is `getQuotes(symbols)` and `getSession(symbol, day)` (shapes in the file header). With no feed, nothing is posted and the mod log gets one note a week (Market Brief Is Waiting for a Price Feed); with a feed connected but no fresh prices, one note a day (Market Brief Skipped: Price Data Was Stale). A market with missing, non-numeric or old numbers (brief: over 10 minutes, recap: over 45 minutes or session not final) is left out; no markets means no post. Never ship mock prices; the fake feed lives in the tests only.
  - Never log an interaction token: errors keep only `safePath()` (`/webhooks/<appId>/…`). `auto_sent` keys hold a keyed hash of a Discord user id (`idKey`), never the id.
  - `kv discord.since` is set when the integration is saved with a bot token or webhook, and on each 15-minute run while it is set up.
  - **Engagement plugin (`server/dc_engage.js`):** daily journal post in the `journal` forum channel (weekdays 7:00 AM ET, not on market holidays), Monday 8:30 AM ET native 24-hour poll and Wednesday 12:00 PM ET rules quiz in the `community` channel (answers Thursday 12:00 PM ET). Quiz questions are built from the live catalog's evaluation rules per plan and size (`planRules[plan][size].eval`: maxLoss, dll, consistency, minDays), name the plan and size, rotate through plans and sizes week to week, skip a rule a plan does not have (Prime: no daily loss), and take the wrong choices only from other real evaluation values of that rule (never the funded rules, never typed in); the quiz is kept in kv `dc:quiz:<Monday>`, buttons use `eng:q:`, replies are ephemeral. Claims `dc:journal:<day>`, `dc:poll:<day>`, `dc:quiz:<day>`, `dc:quiz:ans:<day>`. Unset channel: skipped quietly. Tests `tools/qa/dc_engage.test.js`.
  - Recognition (`server/dc_recog.js`, tests `tools/qa/dc_recog.test.js`): weekly leaderboard (Mondays 9 AM ET, top 10 by profit %, no dollars), Trader of the Month (the 1st, 10 AM ET, gold), monthly recap (the 1st, 9 AM ET, Recap channel), milestones (15-minute run; once per trader, only events after `kv discord.recog.since`, the plugin's first run, and in the last 3 days) and the voice-channel counters `ch_stats_paid` and `ch_stats_members` (read, renamed only when different, once a day). Named traders only: real, role trader (never staff), active, linked, in the server, Share My Wins on; everyone else is left out. A post that already went out is checked first (`D.taken`), so its queries don't rerun each minute.
