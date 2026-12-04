# Area: Public site and checkout

**Hosts:** `fundedsky.com` (local `fundedsky.localhost`) for the public site, `checkout.` for checkout, `app.` for sign-in pages.

## Files
| What | Where |
|---|---|
| Home page (one big template) | `web/landing2/HeroT.dc.html`, built by `scripts/build-landing2.js`, served by `server/landing.js` |
| Home community section (design R3, between Blog and FAQ): Discord invite and X, Instagram, Facebook tiles | `section.cm3` in `web/landing2/HeroT.dc.html`, data `window.__LP.community` from `server/community.js` |
| Welcome email popup (10% offer) | `web/runtime/welcome.js` (canvas boards embed a copy: see canvas brief) |
| Share sheet, pack art, size badges | `web/runtime/share.js`, `packart.js`, `sizeart.js` |
| Page Not Found (404) | `scripts/build-404.js` builds `web/dist/404.html` from the home page's CSS, header and footer (`web/landing2/HeroT.dc.html`) plus `web/landing2/notfound.css` |
| Rules, FAQ, Terms, Privacy and other legal pages, Status | `server/policy.js` (page shell, header `TOP_FOR`), routes in `server/index.js`, texts in `server/legal/`, `server/legaldocs.js` |
| Public certificate pages `/cert/:id` | `server/certs.js` |
| Page titles, meta and og tags | `server/seo.js` |
| Checkout templates | `web/pages/Main.dc.html` (cart), `Payment.dc.html`, `PaymentLoggedIn.dc.html`, `Credits.dc.html` (credit packs), `Confirmed.dc.html` |
| Sign-in templates | `web/pages/Login`, `SignUp`, `ForgotPassword`, `ResetPassword`, `VerifyEmail`, `FinishSignup` `.dc.html` |
| Prices, bundles, promo codes | `core.priceCart` in `server/core.js` (bundle ladder, 50% cap, WELCOME- codes); checks in `server/payments.js` (`codeProblems`) |
| Email list, welcome codes | `server/maillist.js`; `/api/welcome` and `/api/newsletter` in `server/index.js` |

## Subdomain routing
- **Where it lives:** `server/hosts.js`.
  - `ROOT` lists the pages that belong to the main domain.
  - `APP_OWN` lists names (packs, competitions, affiliates) that are dashboard and back office pages on `app.` and `admin.`.
  - `/home` goes to the public home from any host except `admin.`.
- **Before you add a public page:** add it to `ROOT`, or links from `app.` and `checkout.` will 404.
- **Who works on it:** routing changes are senior-dev work and need reviewer sign-off.

## How to check
- **Start the stack:** `bash tools/dev/up.sh`.
- **Checkout entry points to test:**
  - Home "Start with 25K/50K/100K/150K" buttons
  - `?plan=&size=&platform=` links
  - `?promo=BLACKFRIDAY`, an invalid code, a `WELCOME-` code
  - Instant (no promo)
  - Continue to `/payment`, then refresh and Back
- **Price check:** the visible total must match the `/api/cart/price` answer. A 400 for a trader who already used a code is expected.
- **Crawler:** `python3 tools/qa/crawl.py` for links.
- **Coverage:** desktop and phone, dark and light.

## Area rules
- **No made-up social proof:** never invent testimonials, payout numbers, "As Seen On" logos or trader videos. Leave sections hidden until real content exists. The trader-videos section hides itself when there are no videos.
- **Money changes:** anything that changes a price, discount or code rule is senior-dev work and needs reviewer sign-off.
