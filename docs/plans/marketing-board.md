# Marketing Board (Hyros-style): Build Plan

Board: Back Office › **Marketing** (`/admin/marketing`). Areas (hash): `#overview #reports #journeys #cohorts #insights #links #sync #spend`.
Ad platforms: `meta`, `google`, `tiktok`, `x`. Other channels: `affiliate`, `email`, `organic`, `referral`, `direct`.

Owner decisions (Dec 1 2026): all four ad platforms; all four parts (tracking and journeys, attribution and ROAS, sending sales to platforms, Insights); person-level tracking only with cookie consent. Section 8 defaults were taken as recommended unless the owner changes them.

## 1. Approach
- **Money code stays as it is.** `payments.js`, `core.js`, `affiliates.js` and `disputes.js` are not edited. Purchases, refunds and chargebacks are read into the `mk_events` ledger by `mk_track.syncLedger()` every 60 s from `orders` (paid_at, status, refunded_at, meta.fullTotal) and `kv dispute.*`, keeping its place in `kv mk.cursor`, idempotent through `ext_key`.
- **Existing anonymous counting is unchanged.** `srcOf()`, `visits`, `pageviews`, the `fs_src`/`fs_lsrc` cookies and the Analytics board stay as they are.
- **Person-level tracking is a new, consent-only layer:** browser beacon `web/runtime/mk.js` → `POST /api/mk/t`; the `fs_vid` cookie (HttpOnly; Domain added by `hosts.shareCookies`); an identity middleware linking `fs_vid` to the signed-in user.
- **One worker.** `mk_track.start()` takes kv lock `mk.running`. Every 60 s: `syncLedger` → `mk_attr.rebuild({events})` → `mk_send.enqueue(events)` → `mk_send.drain()`. Every 6 h: `mk_spend.pull()`. Daily 03:00 ET: `mk_insights.compute()` and `mk_track.prune()`. Each step guarded with try/catch and a `typeof fn` check.

## 2. Contract

### 2.1 Tables (`server/mk_schema.sql`, new; additive, idempotent; owned by lane A; loaded by one line in `server/migrate.js` after schema.sql)
Every `day` column is `(at AT TIME ZONE 'America/New_York')::date`.
- **`mk_visitors`**: `vid TEXT PK` (32 hex), `user_id INT NULL REFERENCES users(id) ON DELETE SET NULL`, `first_at`, `last_at TIMESTAMPTZ`, `consent TEXT DEFAULT 'a1'`, `withdrawn_at TIMESTAMPTZ`, `dev TEXT`, `country TEXT`. Index `(user_id)`.
- **`mk_touches`**: `id BIGSERIAL PK`, `vid TEXT NOT NULL`, `user_id INT NULL`, `at TIMESTAMPTZ`, `day DATE`, `kind TEXT` ('click' | 'visit', visit at most one per vid per ET day), `platform`, `source`, `medium`, `campaign`, `adset`, `ad`, `creative`, `term` TEXT, `campaign_id`, `adset_id`, `ad_id TEXT DEFAULT ''`, `click_id TEXT`, `click_kind TEXT` (fbclid|gclid|gbraid|wbraid|ttclid|twclid), `aff_code TEXT`, `link_id INT`, `landing TEXT` (path only), `ref_host TEXT`. Indexes `(vid, at)`, `(user_id, at)`, `(day)`, `(platform, day)`.
- **`mk_events`**: `id BIGSERIAL PK`, `kind TEXT` (signup|purchase|refund|chargeback|chargeback_won), `user_id INT`, `order_code TEXT`, `amount NUMERIC(12,2)` (purchase +, refund and chargeback −, chargeback_won +), `at`, `day`, `first_purchase BOOL`, `ext_key TEXT UNIQUE` ('signup:<uid>', 'purchase:<code>', 'refund:<code>', 'cb:<disputeId>', 'cbwon:<disputeId>'), `meta JSONB`. Indexes `(user_id, at)`, `(day)`.
- **`mk_credit`**: `event_id BIGINT`, `model TEXT` (first|last|linear|decay|position), `touch_id BIGINT` (0 = unattributed), `weight NUMERIC(8,6)`, `amount NUMERIC(12,2)`, `day DATE`, copied dims `platform`, `source`, `campaign`, `campaign_id`, `adset_id`, `ad_id`, `creative`, `is_new BOOL`. PK `(event_id, model, touch_id)`. Index `(model, day)`.
- **`mk_spend`**: `day DATE`, `platform TEXT`, `account_id TEXT`, `campaign_id`, `adset_id`, `ad_id TEXT DEFAULT ''`, `campaign`, `adset`, `ad`, `creative TEXT`, `spend NUMERIC(12,2)`, `impressions BIGINT`, `clicks BIGINT`, `currency TEXT DEFAULT 'USD'`, `src TEXT` (api|csv), `updated_at`. PK `(day, platform, campaign_id, adset_id, ad_id)`.
- **`mk_links`**: `id SERIAL`, `name`, `platform`, `base`, `url TEXT`, `utm JSONB`, `created_by INT`, `created_at`, `deleted_at`.
- **`mk_outbox`**: `id BIGSERIAL`, `platform`, `event_kind`, `event_id TEXT`, `mk_event_id BIGINT`, `payload JSONB` (hashed identifiers only), `status TEXT` (queued|sent|failed|dead|skipped), `attempts INT`, `next_at`, `sent_at`, `last_error TEXT`, `response_code INT`, `created_at`. `UNIQUE (platform, event_id)`. Index `(status, next_at)`.
- **kv**: `mk.settings` = `{ send:{meta:{purchase,signup},google:{...},tiktok:{...},x:{...}}, requireTouch:true, windowDays:28, lookbackDays:90, halfLifeDays:7, breakEvenRoas:1, targetCac:null }`; `mk.cursor`; `mk.insights` (cache); `mk.running` (lock).

### 2.2 Server modules (new flat files in `server/`)
- **`mk_track.js` (A)**: `mount(app, {h, limit})` (beacon `POST /api/mk/t`, identity middleware, `/api/admin/mk` via `mk_admin`); `consentOk(req)` (`fs_consent=a1` AND no `Sec-GPC: 1`); `classify({query, referrer, host})` → `{platform, source, medium, campaign, adset, ad, creative, term, campaign_id, adset_id, ad_id, click_id, click_kind, aff_code, link_id}`; `record(req, body)`; `linkUser(vid, userId)` (re-runs `mk_attr.rebuild` for that user); `syncLedger()` → `{added:[eventIds]}`; `journeys({q, page})`; `journey(userId)`; `MACROS`; `buildUrl(opts)`; `listLinks()`; `createLink(actor, b)`; `deleteLink(actor, id)`; `forget(vid)`; `prune()`; `start()`; `stop()`; `routes(r, ctx)`.
- **`mk_admin.js` (A)**: `router(h)` creates the Express router with `ctx = { h, need, bad, clean, audit }` and calls `routes(r, ctx)` on mk_track, mk_attr, mk_insights, mk_send and mk_spend, each only if present.
- **`mk_attr.js` (B)**: `MODELS`, `weights(touches, eventAt, model, opts)` (pure), `rebuild({events|userId|all})`, `summary(q)`, `report(q)`, `cohorts(q)`, `routes(r, ctx)`.
- **`mk_insights.js` (B)**: `compute(range)`, `get(range)`, `routes(r, ctx)`.
- **`mk_send.js` (C)**: `PLATFORMS`, `VERSIONS`, `norm`, `hashEmail`, `hashPhone`, `buildPayload(platform, event, person)` (pure), `enqueue(events)`, `drain({limit})`, `retry(id)`, `test(platform, cfg)`, `transport`, `routes(r, ctx)`.
- **`mk_spend.js` (C)**: `pull(platform?)`, `importCsv(actor, platform, csv)`, `routes(r, ctx)`.

### 2.3 Admin API (`/api/admin/mk/*`, staff only via `auth.needStaff`)
Dates are ET `YYYY-MM-DD`, inclusive. `model` ∈ first|last|linear|decay|position (default `last`). Reports (summary, report, cohorts, insights): admin and finance. Everything else: admin only. Others get 403 with plain-English wording ("Only admins can see marketing journeys.").
- `GET /summary?from&to&model` → `{range:{from,to,tz:'America/New_York'}, model, totals:{spend, revenue, refunds, chargebacks, netRevenue, orders, newCustomers, returningCustomers, roas, cac, ltv90}, byDay:[{d, spend, revenue, netRevenue, orders}], tracking:{consentedVisitors, anonVisits, matchRate, unattributedOrders}}`
- `GET /report?from&to&model&by=platform|source|campaign|adset|ad|creative&cust=all|new|returning` → `{rows:[{key, label, platform, ids:{campaign, adset, ad}, spend, clicks, visits, signups, orders, revenue, refunds, chargebacks, netRevenue, roas, cac, ltv, newCustomers, returningCustomers}], totals:{...}, unattributed:{orders, revenue}}`
- `GET /cohorts?from&to&by=week|month&dim=platform|source|campaign` → `{cohorts:[{cohort, dim, customers, cost, ltv:{d0,d7,d30,d60,d90}, roas:{d0,d7,d30,d60,d90}}]}`
- `GET /journeys?q&page` (0-based) → `{rows:[{userId, tid, name, email, firstTouch:{platform, source, campaign, at}, lastTouch:{...}, touches, orders, netRevenue, status:'lead'|'customer'|'refunded'|'chargeback'}], page, more}`
- `GET /journeys/:userId` (audit `mk.journey.view`) → `{person:{userId, tid, name, email, firstSeen, visitors, consent}, timeline:[{at, type:'touch'|'signup'|'purchase'|'refund'|'chargeback'|'chargeback_won', platform, source, medium, campaign, adset, ad, creative, landing, clickKind, amount, orderCode, credit:{first, last, linear, decay, position}}]}`
- Links: `GET /links` → `{rows:[{id, name, platform, url, utm, createdBy, createdAt, clicks, orders, netRevenue}]}`; `POST /links {name, platform, base, campaign, adset, ad, creative}` → `{link}`; `POST /links/:id/delete` → `{ok}`
- Spend: `GET /spend?from&to&platform` → `{rows:[{d, platform, campaign, adset, ad, spend, impressions, clicks, src}], last:{meta:{at, ok, error}, ...}}`; `POST /spend/import {platform, csv}` → `{added, updated, skipped, errors:[{line, msg}]}`; `POST /spend/sync {platform}` → `{queued:true}`
- Sync: `GET /sync?platform&status&page` → `{platforms:[{id, name, enabled, status, lastSent, sent24h, failed24h, queued}], rows:[{id, platform, event, eventId, orderCode, status, attempts, lastError, nextAt, sentAt}], page, more}`; `POST /sync/:id/retry` → `{ok}`; `POST /sync/settings {send, requireTouch, windowDays}` → `{settings}`
- Insights: `GET /insights?from&to` → `{at, items:[{id, kind:'scale'|'cut'|'ltv'|'spike'|'gap'|'refunds', severity:'hi'|'md'|'lo', title, text, evidence:{metric, value, baseline, n, low, high}, link:'#reports?by=ad&...'}]}`
- Test Connection uses the existing `POST /api/admin/integrations/:id/test`.
Every write: `need()`, `clean()`, a confirm drawer, and `audit('mk.*')`.

### 2.4 Integrations (Settings; owner enters keys; owned by lane C)
| Provider id | Fields (secret marked) |
|---|---|
| `meta_capi` | pixelId, accessToken (secret), adAccountId, testEventCode |
| `google_ads` | customerId, loginCustomerId, developerToken (secret), clientId, clientSecret (secret), refreshToken (secret), purchaseAction, signupAction |
| `tiktok_events` | pixelCode, accessToken (secret), advertiserId, testEventCode |
| `x_conversions` | adsAccountId, pixelId, purchaseEventId, signupEventId, consumerKey, consumerSecret (secret), accessToken (secret), accessSecret (secret) |

Category `Advertising`. Each `TESTS[id]` calls `require('./mk_send').test(id, c)`. Keys are read only through `I.cfg()` at call time; never returned, logged or stored in `mk_outbox`.

### 2.5 Events and consent
| Event | Meta CAPI | Google Ads | TikTok Events API | X Conversions API |
|---|---|---|---|---|
| purchase | Purchase | uploadClickConversions + enhanced conversions | CompletePayment | purchaseEventId |
| signup | CompleteRegistration | signupAction | CompleteRegistration | signupEventId |
| refund / chargeback | not sent | ConversionAdjustment RETRACTION, or RESTATEMENT for a part refund | not sent | not sent |

- Event id = `fs_<kind>_<order code | user tid>`; dedupe key with the platform and `mk_outbox UNIQUE`.
- Hashing: SHA-256 hex of normalised values. Email trimmed and lowercased (Google only: dots removed for gmail/googlemail). Phone E.164 digits. `external_id` = sha256(user tid). IP and user agent from the user's latest `sessions` row at send time, never stored in `mk_*`. `fbc` = `fb.1.<ms>.<fbclid>`. Never KYC, DOB or ID data.
- Retries: 1 m, 5 m, 30 m, 2 h, 12 h, 24 h, then `dead`; also `dead` past the platform window (Meta, TikTok, X 7 days; Google 90 days).
- Consent rules:
  1. Nothing stored about a person unless `fs_consent=a1` and no GPC (browser `FSCONSENT.analytics()` and server `consentOk`). Without consent only `visits` and `pageviews`.
  2. `mk.js` loads only via `FSCONSENT.onAnalytics`; on accept it sends the current URL and referrer. Nothing kept before consent.
  3. `fs_consent=a0` or GPC with an `fs_vid` cookie clears the cookie and runs `forget(vid)` (sets `withdrawn_at`, deletes touches, rebuilds credits; orders become unattributed).
  4. A sale goes to a platform only if the visitor has `consent=a1`, was never withdrawn, and (with `requireTouch`) has a touch from that platform within `windowDays`. Otherwise the outbox row is `skipped` with the reason.
  5. Google uploads carry `consent:{adUserData:'GRANTED'}` only in that case.

## 3. Lanes
**Lane A `mk-track` (senior-dev, reviewer).** New: `server/mk_schema.sql`, `server/mk_track.js`, `server/mk_admin.js`, `web/runtime/mk.js`, `tools/dev/mk-fixture.js`. Edited: `server/migrate.js` (1 line), `server/index.js` (mount before the `/api/admin` router; `start()` next to automations), `web/runtime/consent.js` (load `/static/mk.js` on analytics consent).
- **A0 (merged first):** schema, migrate line, `mk_admin` with the routes loader, mounts in index.js, `mk-fixture.js` (local DB only; refuses in production or non-localhost DATABASE_URL; users @mkfixture.local).
- **A (rest):** beacon and classify (utm_*, fbclid, gclid, gbraid, wbraid, ttclid, twclid, `ref`, and `fs_c`, `fs_as`, `fs_ad`, `fs_l`); identity link; syncLedger; journeys; links and URL builder (base must be a fundedsky host via `hosts.kindOf`; macros: Meta `{{campaign.id}}` `{{adset.id}}` `{{ad.id}}`, Google `{campaignid}` `{adgroupid}` `{creative}`, TikTok `__CAMPAIGN_ID__` `__AID__` `__CID__`, X fixed ids); forget and prune (touches after 13 months); beacon limit 60/min per IP, body ≤ 4 KB.

**Lane B `mk-attr` (senior-dev, reviewer).** New: `server/mk_attr.js`, `server/mk_insights.js`, `tools/qa/mk_attr.test.js`.
- Models: first; last (last non-direct, else last); linear; time-decay 2^(−Δdays/halfLife); position-based 40/20/40 (2 touches 50/50). Lookback 90 days. Refunds and chargebacks credited with the same weights as their purchase.
- Revenue excludes test and points orders and test and fixture users (§8.5); credits orders included. Affiliate commission read only from affiliates data and counted as spend for the `affiliate` channel.
- Insights: scale (ROAS lower bound > breakEven, n ≥ 5 orders); cut (spend ≥ 3× CAC target with 0 orders, or ROAS upper bound < 1); LTV and refund/chargeback rate by source; spend spike (> mean + 3σ over 14 days, or 2× the day before); tracking gaps (unattributed share rising, spend with no clicks, outbox failures, consent rate falling). Each item states n and the interval in plain English.

**Lane C `mk-sync` (senior-dev, reviewer).** New: `server/mk_send.js`, `server/mk_spend.js`, `tools/qa/mk_send.test.js`. Edited: `server/integrations.js` (4 `PROVIDERS` and 4 `TESTS` entries only).
- Transport: real `fetch` in production; `MK_TRANSPORT=mock|mock-fail` and `MK_STUB_BASE` only outside production; Test Connection live uses Meta/TikTok `test_event_code`, Google `validateOnly`, X test event.
- Spend: Meta Insights (ad level, daily), Google GAQL `metrics.cost_micros` by date, TikTok integrated report, X stats. CSV import for every platform. X API pull may follow launch.

**Lane D `mk-board` (developer, self-check + qa).** New: `web/admin/pages/marketing.js`, `web/admin/pages/marketing.css`. Edited: `web/admin/pages/meta.json` (add `marketing` as text; never reformat), `web/admin/pages/home.js` (BOARDS card), `web/admin/global_live.js` (search entries), `web/admin/pages/settings.js` (ROLE, DESC, ILINK labels for the 4 providers).
- UI: KPI strip; model and ET date pickers; report table with drill-down platform → campaign → ad set → ad; cohorts heatmap; journey timeline; link builder with Copy; sync queue with Retry; spend import drawer; Insights cards. Own `case 'go'` with `F.markFrom()`/`F.mark()`; deep links like `#reports?by=ad&model=decay&from=..&to=..`. Writes in confirm drawers.
- Until B and C merge, test with Playwright `page.route('**/api/admin/mk/**')` returning fixture JSON kept in /tmp, never committed.

## 4. Merge order
1. A0 (reviewer on schema); then B, C, D lanes from main; A continues.
2. A (reviewer). 3. C (reviewer). 4. B (reviewer). 5. D: merge main into the lane, then end-to-end checks.
No two lanes edit the same file. B and C only add routes through `routes(r, ctx)`.

## 5. Checks per lane
Always: `node --check` per server file; `new Function` on browser files; `lane.sh up`; crawler on the lane port.
- **A:** without consent, with `a0` or GPC: `/api/mk/t` → 204, no `mk_*` rows, no `fs_vid`, `visits` still counts. With `a1` and `/?utm_source=facebook&utm_campaign=t1&fbclid=x`: one touch `platform=meta, click_kind=fbclid`, `fs_vid` HttpOnly with `Domain=.fundedsky.localhost`. Signing in links `user_id`. `a1` → `a0` clears cookie, sets `withdrawn_at`, deletes touches. `syncLedger` twice gives the same rows. EXPLAIN uses the indexes. Consent banner and pages unchanged in both themes at 1440 and 390.
- **B:** unit tests (weights sum to 1; one touch gets 1; position 40/20/40; decay follows half-life; total credited revenue equal across models; 23:30 ET order lands on that ET day; new vs returning; refund comes off the right touches; rebuild idempotent). `/report` < 500 ms on 100k fixture touches. Support gets 403 with the plain message.
- **C:** hash tests with known vectors; payload snapshots with no raw email or phone; `enqueue` twice → 1 row; `mock-fail` follows backoff then `dead`; `skipped` without consent or matching touch; Settings › Integrations shows 4 cards and a mock Test Connection locally; no key values in logs; `MK_TRANSPORT` ignored in production; bad CSV lines reported per line.
- **D:** fresh open, `#area` deep link, refresh, Back; admin, finance and support sessions; dark and light at 1440×900 and 390×844 with screenshots of every area and drawer; Title Case, brand blue, no gold, good empty states; open each drawer and Cancel; never Retry or Import against live data.

## 6. Risks
- Privacy: person-level data only with consent; landing stored as a path; IP and UA never in `mk_*`; outbox payloads purged after 30 days; journey views audited; no KYC data.
- PII hashing is pseudonymisation; normalise exactly per platform or match rates drop silently.
- Consent: GPC overrides a1; withdrawal forgets; privacy and cookie policy must mention hashed data sent to ad platforms before launch.
- Live performance: one insert per beacon; visits 1 per vid per day; incremental credit rebuilds; reports read `mk_credit`, `mk_spend`, `mk_events` by day index; worker lock; nightly prune.
- Affiliates: commission unchanged; multi-touch can split credit; commission shown as the affiliate channel's cost; platform dashboards will claim more than the board, which is the source of truth.
- Timezone: all days and ranges ET; ad accounts in other time zones shift spend by hours.
- Test and mock data: excluded per lane B; fixture local only; never seed `mk_*` on live.
- Platform API versions live in `mk_send.VERSIONS`; check against official docs when building.

## 7. Out of scope for now
A new `marketing` staff role; an onsite Meta or TikTok pixel (`fbp`); linking newsletter sign-ups to a visitor.

## 8. Owner decisions (recommended default in use until the owner says otherwise)
1. Clicks before consent: keep nothing (alternative: hold click ids in sessionStorage until the visitor chooses).
2. Sales to an ad platform: only consented people with a touch from that platform in the last 28 days.
3. Board access: admin all; finance reports only; support and risk see the "only admins" note.
4. Refunds and chargebacks to platforms: Google retractions only; reports net them out.
5. Revenue: net cash (paid − refunds − open or lost chargebacks); excludes test and points orders and `*.fundedsky.test` users; credits orders count.
6. Retention: touches 13 months; outbox payloads 30 days; on withdrawal delete touches, keep unattributed order totals.
7. Privacy and cookie policy: update first (marketer drafts, owner approves).
8. Ad account time zones: set to Eastern Time, or accept a few hours' shift in daily spend.
