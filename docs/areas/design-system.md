# Area: Design system (for designers and anyone building UI)

FundedSky looks like a serious trading tool: near-black or soft-white surfaces, one sky-blue accent, green for profit, red for loss,
tight bold type. Calm and precise, not flashy. Read this before designing a board or changing any visual style.

## Colour (copy the values, don't eyeball them)
| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` | `#08080A` | `#F4F5F7` | Page background |
| `--p1` / `--p2` | `#111113` / `#18181A` | `#FFFFFF` / `#FFFFFF` | Cards, panels |
| `--ln` / `--ln2` | `#26262A` / `#1C1C20` | `#E1E4E9` / `#ECEEF2` | Borders, dividers |
| `--tx` / `--t2` | `#F4F2F1` / `#D4CFCD` | `#101216` / `#2B2E34` | Text, secondary text |
| `--mu` / `--fa` | `#9C9693` / `#8A8582` | `#5E636C` / `#646A73` | Muted, faint text |
| `--sky` | `#7CC4FF` | `#1C84DE` brand (`#1565AD` inside the dashboard for contrast) | Accent, links, focus, highlighted words |
| `--ok` | `#5FD39B` | `#0A7449` | Profit, success, "Verified" |
| `--no` | `#F2777F` | `#BF2A3B` | Loss, errors, destructive |
| `--wa` | `#F2C46D` | `#8F5E00` | Warnings, "Not Reviewed" |
| Tints (`--skyt`, `--okt`, `--not`, `--wat`) | About 12% of the colour | About 11% | Badge and pill backgrounds |

Rules:
- **Gold is only for trophies and competition winners.**
- **Primary buttons** are white with near-black text on dark, and near-black with white text on light. They aren't blue.
- **One accent per view:** don't add new colours or gradients beyond these.

## Type
- **Mona Sans** for everything (variable font, wdth 75–125, weight 200–900). **Geist Mono** only for codes, IDs, money in tables and
  timers.
- **Page hero:** 44px, weight 600, letter-spacing −0.035em, line-height 1.04. The highlighted words use `--sky` (or `--ok` for money
  won), e.g. "Share FundedSky, **Earn Cash.**".
- **Eyebrow above a hero:** 13px, weight 500, in `--sky`, Title Case, not all caps.
- **Body:** 14–15px. **Small print:** 12–13px in `--mu`.
- **Title Case** for headings, tabs, buttons and labels.

## Logo
- **Wordmark and badge:** lowercase "fundedsky" (weight 700, letter-spacing −0.045em), then the badge "perps" at **the same font
  size** as the wordmark.
- **Badge style:** weight 650, letter-spacing −0.03em, padding .08em .28em .14em, radius .26em, background `#7CC4FF`, text `#08080A`.
  It looks the same in both themes.
- **Badge centring (owner, Dec 24):** the blue box is vertically centred on the "fundedsky" letters (top of f/d/k to bottom of
  y), and "perps" is centred inside the box (top of the letters to the bottom of the p). Checked by pixels at 1x, 2x and 3x.
  Standard badge: `padding:.02em .31em .34em .25em; line-height:.86; position:relative; top:.09em`.
  Exceptions with their own values: the legal-page and certificate-page "lg" logo (`padding:0 .31em .36em .25em; top:-.088em`),
  the certificate card (`.fsc-fut`: `padding:.089em .31em .271em .25em; top:-.1275em`) and the small dashboard mockup on home
  (`padding:0 .31em .36em .25em; top:.04em`). Emails use system fonts and are already centred; leave them.
- **Gap:** about 6px between wordmark and badge (4.8px in emails, the owner's choice).
- **Favicon, app icons and the dashboard's collapsed-sidebar mark:** the crystal (glass) FS square from the Discord kit: a
  frosted-glass rounded square with a white "FS" over the blurred blue London photo. Files in `web/runtime/` (`favicon-16/32/48.png`,
  `favicon.ico`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, `fs-mark-64/96.png`), drawn by `tools/brand/fsmark.py`.
  Rerun the script rather than editing the PNGs; 16 and 32 px are deliberately simpler. The photo never goes under the "perps" badge.

### SkyX (the trading platform, owner Dec 28 2026: Option C "Glass X")
- **Where:** only on the platform (trade host) and things that open it: its header, tab, app icons, loading screen, Coming Soon
  page and share cards. The rest of the site keeps "fundedsky perps". Never "perps" and X together.
- **Logo:** the **Glass X tile** alone (never a typed or blue letter X). No "sky" or other wordmark text in the app chrome
  (header, loading screen, chart watermark, Coming Soon), in either theme: `<img class="skx">` with `x-word-48/72/96.png` at
  1x/2x/3x. On desktop it is 32×32 with a 24% corner (the same as the account-size tile), vertically centred in the header.
- **Header divider:** a 1×24px `--ln` line follows the tile ("logo | rest of the page"), centred, 14px each side on desktop
  and 10px on phone, signed in and out.
- **Phones (767px and narrower):** the tile alone; in the platform's account bar it is 32px with a 24% corner, signed in and out.
  Alt text / `aria-label` "SkyX". Name in text: "SkyX" (not Sky X, SKYX, Skyx, FundedSky X or FundedSky Trade).
- **Where the company must be named:** loading screen and Coming Soon show the tile, a 14px gap, a 1px `--ln` divider, 14px,
  then "by FundedSky" (Mona Sans 500, −0.01em, `--mu`, 13px). Share cards need the name in text: the tile, "SkyX" (Mona Sans
  700, −0.045em), the divider, "by FundedSky" at 44% of the logo size.
- **Icon:** the Glass X is the FS crystal mark with "X" instead of "FS": the same glass pixels for every size. Files in
  `web/runtime/` (`x-icon-512/192.png`, `x-apple-touch-icon.png`, `x-favicon-48/32/16.png`, `x-favicon.ico`, `x-favicon.svg`,
  `x-word-48/72/96.png`, `x-mark-56/84.png`), made from the live FS PNGs by `tools/brand/skyxmark.py` (no photo needed; rerun it
  after `fsmark.py`). Served on the trade host only; the FS crystal stays everywhere else.

## Shape and spacing
- **Corner radius:** 12px cards, 16px large panels and dialogs, 8–10px inputs and small cards, 6px buttons, 999px pills.
- **Buttons:** 40px tall (48px for the main action on checkout and dialogs).
- **Spacing:** multiples of 4: 8, 12, 16, 24, 32, 48.
- **Elevation:** soft shadows only on floating things (dialogs, menus, popovers). Cards use borders, not shadows.

## Icons and imagery
- **Icon style:** line icons, 1.6–2px stroke, rounded caps, 16–20px, `currentColor`.
- **Platform logos:** brand logos (YouTube, X, Discord…) come from Simple Icons (CC0). X and TikTok use the text colour so they
  show on dark.
- **Photos:** Unsplash, free licence only.
- **Never draw:** real people, other companies' marks as decoration, or copyrighted characters.
- **Pack covers, size badges and add-on icons:** existing components in `web/runtime/packart.js` and `sizeart.js`. Reuse them.
- **Never invent:** testimonials, reviews, payout numbers or customer logos. Leave a clearly labelled placeholder or hide the
  section.

## Motion
- **Small and quick:** 150–250ms ease-out for hovers, opening and closing. One staged entrance at most per screen (like the welcome
  popup's coupon and pack).
- **Reduced motion:** always respect `prefers-reduced-motion`.

## Every design ships as
- **Four variants:** dark, light, phone dark and phone light (1440 wide desktop, 390 wide phone).
- **States:** empty, loading, error and long-text where they apply.
- **Accessibility:**
  - Contrast at least 4.5:1 for text.
  - Visible focus ring (2px `--sky`).
  - Touch targets at least 40px on phone.

## Working on the canvas
- **Where it lives:** see `docs/areas/canvas.md` for the canvas, its files and how to publish safely.
- **Options before details:** when the owner asks to "see options", put 2 to 4 clearly labelled options side by side on one board
  (A, B, C…), with one line each saying what's different. Recommend one.
- **Pick one, then build it out:** after the owner picks, produce all four variants and the states, then hand off to a developer.
  Say which live files will change.
- **Name boards** like the existing ones (`Thing`, `ThingLight`, `MobileThing`, `MobileThingLight`) and place them in the right
  canvas row.
