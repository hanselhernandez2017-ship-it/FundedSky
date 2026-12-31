# FundedSky: Current State (the shared page)

Every agent reads this file first, then `docs/company/DECISIONS.md`, then its department brief in `docs/departments/`.
Only the shift controller edits this file. Agents put the changes it needs under "STATE updates" in their report.
Last updated: 2026-12-27 (controller).

## What FundedSky Is
A prop firm for **crypto perpetual futures (perps)**. Traders buy a one-time evaluation on a **simulated** account priced from
Hyperliquid, pass it, then trade a simulated funded account and are paid a profit split in USDC. Traders never deposit or
trade real funds with us. One Node.js app on Postgres, deployed on Railway: public site, checkout, trader dashboard,
FundedSky Trade (trading platform), back office.

## Live (production, fundedsky.com)
- Last deploy: 2026-12-29 00:47 UTC, commit 6a27ce7 (SkyX offers exactly the engine's 131 pairs: 73 crypto, 48 stocks, 3 indices, 7 commodities, all priced; our 112 extra pairs close-only until flat; fixed $10,000 OI cap on 26 pairs without OI; engine webhooks accepted (26 dead redriven, 0 dead); glass X logo + divider; engine logos). Back Office › Trading Engine › Rollout set to Everyone at 00:51 UTC (owner): new evaluation purchases open on the engine; open, funded, competition and free accounts stay on ours. Checkout is off on production (no payment processor), so no purchases yet. Trade 2 = Everyone since 21:3x UTC Dec 28.

- Plans (verified live 2026-12-23): Starter / Classic / Pro, each 1-Step and 2-Step, $5K–$200K. Numbers in `DECISIONS.md`
  and `docs/plans/perps-conversion.md`; the live catalog (`/api/catalog`) is the truth.
- Packs: earned only (free with qualifying orders), credits can't be bought, 22 cards incl. 6 status cards, trade-up 5:1 up
  to Epic, Comeback Pass, Priority Payout. Public pack pages read Back Office › Packs.
- Legal: Terms 4.3 (effective Dec 26, 2026). Owner says his lawyer read and approved 4.3 and the Refund Policy.
- Help Center: 66 articles rewritten for perps and published in Intercom (Dec 23); drafts in `docs/help/`.
  Help Center is live at https://help.fundedsky.com (HTTPS quick setup, Dec 23), header logo shows the "perps" badge.
  Sky (Fin) guidance updated for perps (no Instant account, UTC times, FundedSky Trade, honest action results). All retired
  futures articles are off for Fin. Intercom flags all 8 Sky data connectors "Security: needs attention" (chat-collected data and a
  request header to review); Messenger JWT identity is on.

## Integrations (Back Office › Settings › Integrations, checked 2026-12-23)
| Service | State |
| --- | --- |
| Sumsub (KYC) | Connected |
| Resend (email) | Connected |
| Intercom (support chat, Help Center, Fin) | Connected |
| PostHog (analytics) | Connected |
| Google Sign-In | Connected |
| Discord bot | Connected |
| TailoredPay (main card processor) | Not connected; needs the gateway sync built first |
| Stripe (backup processor) | Not connected; Stripe's policy lists "Funded prop trading" as prohibited |
| Confirmo (crypto payments) | Not connected |
| Rise (payouts) | Not connected |
| Track1099, Slack, ad platforms | Not connected |

Checkout is **off** on live (no processor). Staging: staging.fundedsky.com on Railway (environment "staging"), sandbox
Stripe webhook set up; domains added in Vercel DNS; test keys not entered yet.

## Launch Blockers (owner-level)
1. A card processor that accepts prop firms (TailoredPay needs the gateway sync; Stripe needs written approval).
2. Rise connected for payouts.
3. Company details in Back Office › Settings › Company.
4. Lawyer review of Terms, Refund Policy, pack rules.
5. One real purchase and one real payout tested end to end.

## Open Questions for the Owner
- Exclude very cheap staff-code orders (e.g. under $X) from Comeback Pass eligibility?
- Live Stripe account: create the live webhook; change statement descriptor MEGATRADER.IO → FUNDEDSKY.COM; support email.

## Where Things Are
- Owner decisions: `docs/company/DECISIONS.md` (summary) and `docs/plans/perps-conversion.md` (full log).
- Backlog for all departments: `docs/company/BACKLOG.md`.
- Department briefs: `docs/departments/`. Code area briefs: `docs/areas/`. Lanes: `docs/lanes.md`.
- Team reports and screenshots: `/tmp/team/<task>/` (temporary; anything worth keeping goes into `docs/`).
- 2026-12-25: live catalog v16. All 40 live and scheduled promotions moved from the retired Essential/Prime/Instant plans to Starter, Classic and Pro (each covers its 2-Step plan). Intercom Messenger (owner, Dec 25): opens on Home (not straight into chat) with an "Ask a question" button at the top that starts the Sky conversation, then help search, articles, and (users) Open a Support Ticket / Go to My Dashboard links; tabs Home, Messages, Help. News: owner bought Intercom Proactive Support Plus ($99/mo, Dec 25) and the News tab is on for visitors and users; the three old News posts (Help Center/Sky, December Challenge, Terms 2.1) are paused and out of date; new posts being drafted (SUP + LEG).
- Intercom News (Dec 26): live: The December Challenge Is Live, A New Help Center and Meet Sky, Trade Perps on FundedSky Trade. Paused: Terms post (says 4.2; to be replaced with 4.3). Drafts held while checkout is off: Holiday Sale (HOLIDAY30 ends Dec 28), Free Packs.
- Help Center: 6 credits/packs article updates and the Terms 4.3 News post are approved (SUP + LEG, Dec 26) and committed in docs/help; held until a payment method works (LEG). Live articles still say buying credits is not offered.
- Dec 29 2026 13:50 ET deploy (43e0fd4): order book fix (socket books win, raw counters); Copy Trading shipped SWITCHED OFF (Back Office › Trading Platforms › Copy Trading: Off / Staff Only / Everyone; turn on after the lawyer approves the Terms); Back Office shows accounts with unknown plan sizes as "Rules Unavailable". Order books: Dec 29 15:25 ET deploy (b11b600) subscribes Hyperliquid fast l2Book (5 levels, 0.5 s) plus 20-level depth; live log shows book updates ~0.6-1.9/s per market (was 0.07), book 0.5 s old, no resubscribes; engine refreshes stale depth over REST before walking past level 5. Rollback switch TRADE_BOOK_FAST=0.
- Dec 29 2026 16:15 ET deploy (e2e2b77): Propr-gap features live: rules bar + account card + Breach/Pass Price, per-account Analytics (/accounts/:id/analytics), News (US gov sources) / Economic Calendar (BLS US dates + owner list) / Trading Hours tabs, trader positioning (signed-in, 10/side), cap column, status bar + online count, chart restyle (ranges, %/log/auto, local/UTC clock), Chase orders + per-order max slippage + order estimates, settings (Hide P&L, skip confirms, keep size/%, System theme, bell categories, shortcuts); depth read 1.2 s timeout. Copy Trading still OFF. Open owner decisions: licensed crypto news, calendar data provider, TradingView licence.
- Dec 29 2026 16:55 ET deploy (107875e): dashboard Analytics page removed (old links redirect to SkyX); dashboard account cards show target / daily loss left / max loss left, open SkyX on click, "…" menu (Open Stats, Account Details, Copy Account ID); SkyX Portfolio has Analytics / Trades / Orders (1D/1W/Daily equity, Sharpe etc. after 5 trading days), Stats opens it.
- Dec 29 2026 18:55 ET deploy (bb36a1e): engine parity. Engine accounts read back after opening (alert on mismatch, alert only); nightly reconcile compares config, bases, day start, stats, dashboard copy, with severities; Back Office › Trading Engine has Reconciliation (Run Check Now), Account Opening (Requeue), Engine Rules Check; dashboard + SkyX share one status/day-start/max-line rule, Opening / Setup Problem states, Updating for a stale day start, closed-balance target; ready and Phase 2 messages wait until the engine opens the account. 0 engine accounts on prod at deploy. Open engine-team questions in the rules doc (https://claude.ai/artifact/BNnzUqrVP1aGBKxaLfeTxV).

## 2026-12-31: Roman Platform API v1 adopted (deployed Dec 31)
- New engine ('pte') evaluations get our catalog rules via EVALUATION_V1 (per-class fees 0.045/0.015 crypto, 0.020/0.005 others; per-market leverage ≤ class cap; MARK breach, HOURLY funding, orderPolicy 50 orders / 5% slippage; purchaseId; effectiveConfig read-back).
- Dashboard/SkyX use the engine's v1 risk snapshot (maxLossLevel, day base); our mirror is the fallback.
- OI from openInterestUsd; per-market leverage/fees from /trading-terms.
- Webhook registers dayRolled (owner/admin must click Register Webhook once after deploy); v1 event types audited/handed off.
- Payouts on engine accounts: COUNT_AS_PROFIT debit at request, reversed on deny/cancel, Close Only during review; Approved only after the debit.
- Funded on the engine: built (new engine account, shown as the same account promoted) but OFF: kv pte.funded must be {on:true} AND config.js payoutFloor block lifted (after Roman confirms COUNT_AS_PROFIT keeps the floor).
- Staff rule changes (Trading Engine › Account Controls › Change Rules): preview → apply, Close Only pause, halt refused on held markets, stricter = next UTC day, reasons limited to Terms 4.3 grounds.
- Personal Risk Settings and advanced orders (stop-limit, chase, trailing, 3 TPs, OCO, slippage, leverage) on engine accounts.
- Stream capacity settings (Back Office › Trading Engine › Stream Capacity); defaults fit ~3,200 accounts; 5,000 needs Roman's WS cap raise.
- Leverage shown as "Up to Nx" with "some markets are lower"; thin markets "at most 3x".
- Prod: 0 engine accounts, checkout off. Before selling engine accounts: confirm Roman's prod engine runs v1.
