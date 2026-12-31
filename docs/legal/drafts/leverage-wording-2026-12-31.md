# Leverage wording in the legal texts: draft (LEG, 2026-12-31)

**Not legal advice.** This is research and proposed wording from Compliance & Legal. None of it is in force. The owner's lawyer
must read and approve it before ENG changes `server/legal/*` (see "What the lawyer must confirm" at the end).

**Verdict: change needed (1 flat claim) + lawyer needed (whether per-market limits count as "rules fixed when you buy").**

## The facts this is based on
- Engine (Roman, `EVALUATION_V1`) class caps = ours: BTC/ETH 10x, other top 10 crypto 5x, other crypto 3x, stocks/indices/ETFs 4x,
  metals and energy 8x (`/home/claude/roman-api/evaluation-v1.csv`, `programMax`).
- Each instrument's own maximum lowers 84 of 131 markets (`effectiveMax`; gap-report.md section 6): ADA, DOGE, LINK, TRX 3x in
  the 5x group; 34 coins 2x in the 3x group; 43 of 51 stocks/indices/ETFs at 3x or 2x; COPPER, NATGAS, PLATINUM 5x. When
  thin, 37 markets go to 2x (`effectiveIfThin`), below the "3x" stated for thin markets.
- SkyX clamps to min(plan class cap, engine instrument max, thin ceiling) (`server/pte/tradeapi.js:222-228`) and shows the
  per-market maximum in the market header ("Perpetual · Up To Nx"), the market picker, Market Info and the ticket leverage
  control (`web/trade2/src/markets/header.js:105`, `info.js:46`, `ticket/index.js:103`). Our own engine (funded accounts today)
  also clamps to Hyperliquid's instrument caps, so the flat figures are not exact there either.
- Instrument maxima and the thin list are not static: the engine has an `instrumentRevision` and thin status follows 24h volume.
  SkyX maintenance margin is notional × 0.5 ÷ max leverage (`web/trade2/ENGINE.md:189`), so a lower market maximum can raise
  the margin needed on a position already open.

## Proposed changes, file by file

### 1. `server/legal/funded.txt:19` (Funded Trader Agreement): CHANGE
Current:
> - **Leverage and markets:** the most leverage you can use depends on the market: 10x on BTC and ETH, 5x on the other top 10 crypto markets, 3x on other crypto, 4x on stocks and indices and 8x on metals and energy. Thin markets are limited to 3x. Forex is not available. Positions are also limited to a share of each market's open interest, shown in your rules

Proposed:
> - **Leverage and markets:** your rules set the most leverage you can use in each market group: up to 10x on BTC and ETH, up to 5x on the other top 10 crypto markets, up to 3x on other crypto, up to 4x on stocks and indices and up to 8x on metals and energy. These are ceilings. Each market also has its own maximum, which can be lower than its group's, and thin markets are limited to 3x or less. FundedSky Trade shows each market's current maximum in the order ticket, and that is the limit that applies. A market's own maximum can change, as the Terms of Service explain. Forex is not available. Positions are also limited to a share of each market's open interest, shown in your rules

### 2. `server/legal/terms.txt:66` (Thin markets): small change (accurate today as "at most 3x"; aligns with item 3)
Current:
> **Thin markets.** On a market with low 24-hour trading volume, or one we list as thin, leverage is at most 3x and the largest position an evaluation or funded account can hold is smaller. The order ticket shows the limits.

Proposed (adds a new paragraph after it):
> **Thin markets.** On a market with low 24-hour trading volume, or one we list as thin, leverage is at most 3x, and lower on some markets, and the largest position an evaluation or funded account can hold is smaller. The order ticket shows the limits.
>
> **Leverage limits.** The leverage shown for each market group in your rules is a ceiling. Each market on FundedSky Trade also has its own maximum, which can be lower than its group's ceiling. The order ticket shows the maximum that applies to your account in that market, and that is the limit we apply. A market's own maximum, and whether a market is thin, can change while you hold an account, for example when the platform's market settings or the market's trading volume change. Such a change applies to new orders on every account in that market; it does not raise any account above its plan's ceiling. [LAWYER/ENG: say here what happens to positions already open when a market's maximum goes down, once ENG/RISK confirm it.]

### 3. `server/legal/terms.txt:79` (Rules are fixed when you buy): CHANGE (lawyer needed)
Current:
> **Rules are fixed when you buy.** An account keeps the rules it was sold with. We may change rules, plans and prices for future purchases at any time. We change the rules of an existing account only if the law requires it, to fix a clear error, or to stop abuse, and we tell you when we do.

Proposed (one sentence added at the end):
> ... We change the rules of an existing account only if the law requires it, to fix a clear error, or to stop abuse, and we tell you when we do. Your plan's leverage ceilings are fixed in this way; each market's own maximum and thin status can change as described under Leverage limits.

Why: `terms.txt:73` lists "the leverage and open interest limits for each market" among an account's rules, and `:79` says those
rules don't change after purchase. Per-market maxima do change. Without a carve-out, a lowered market maximum on an existing
account could be read as a rule change outside the three allowed reasons. `terms.txt:73` itself can stay as is.

### 4. `server/legal/funded.txt:68`: NO CHANGE
"We may lower an account's leverage limits or pause it if we see a risk to the program, and we tell you why" is consistent.

### 5. `server/legal/risk.txt:34`: NO CHANGE
"Thin markets have lower leverage." is accurate and makes no figure claim.

### 6. Other files (`affiliate`, `cookies`, `privacy`, `refund`): no leverage claims found (grep, 2026-12-31).

## Opinion on the public wording
"Up to Nx" per group plus "Up to these limits; some markets are lower. SkyX shows each market's maximum in the order ticket." is
fine in my view: it states a ceiling, the qualifier sits right under the table, and each market's real figure is shown before
an order is placed. Two nits for SUP/ENG: `server/rulespage.js:66` and the Help Center draft
(`docs/help/trading-rules/18695761-markets-and-leverage.md`) say "Thin markets are limited to 3x"; make it "at most 3x, and lower
on some markets" (37 markets go to 2x when thin).

## Version
Items 1-3 change a stated trading rule in the Terms and the Funded Trader Agreement, so I'd treat them as material: version bump
and re-acceptance. Suggest bundling them into the next version already planned (Terms 4.4: low-start plan, Copy Trading)
rather than a separate bump, since checkout is off and no engine accounts are open. The lawyer decides whether it's material.
Legal texts keep "FundedSky Trade" until the SkyX name is cleared (DECISIONS, Dec 28).

## Sources (opened 2026-12-31)
- FTC press release, "up to" claims study, June 29, 2012: consumers often take "up to" as the likely result; advertisers
  should be able to substantiate the maximum is likely under normal circumstances. https://www.ftc.gov/node/46444
  (Our view: here the per-market maximum is shown before each order, so the ceiling can be checked; the lawyer should confirm.)
- FTC Policy Statement on Deception, Oct 14, 1983: net impression of the whole ad; "Qualifying disclosures must be legible and
  understandable"; disclaimers may not cure otherwise deceptive messages.
  https://www.ftc.gov/sites/default/files/attachments/training-materials/policy_deception.pdf
- Fla. Stat. 501.204 (2026): unfair or deceptive acts unlawful; read with great weight to FTC Act s.5 interpretations.
  https://m.flsenate.gov/Statutes/501.204

## What the lawyer must confirm
1. Whether the per-market carve-out in item 3 lets a market's maximum be lowered on an existing account under the Terms, or
   whether notice or consent is needed (especially on funded accounts under the Funded Trader Agreement).
2. Whether these edits are material (version bump + re-acceptance) and whether to bundle them into 4.4.
3. That "Up to Nx" with the adjacent qualifier is not a misleading "up to" claim under FTC Act s.5 / FDUTPA.
4. The wording for open positions when a market's maximum drops (after ENG/RISK confirm how the system behaves).
