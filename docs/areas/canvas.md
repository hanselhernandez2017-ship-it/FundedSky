# Area: Canvas (design boards)

The owner reviews designs on a canvas artifact before they go live:
- **slug:** `91e7f243-562b-4695-9c1b-b5cdd02b168e`
- **title:** FundedSky
- **files:** `project/<Board>.dc.html`; board positions are in `canvas.json`

## Board files
- **Format:** `<x-dc><helmet>…</helmet>body</x-dc>`, then `<script type="text/x-dc" data-dc-script data-props='{"$preview":...}'>class Component extends DCLogic {...}</script>`.
- **Variants:** dark, `Light`, `Mobile` and `MobileLight`, as separate files.

## Tools
**Session-local:** these live outside the repo and are lost when the session resets. If they're gone, say so and rebuild them before touching the canvas.
- **Trader dashboard boards (56, list in `/tmp/names.txt`):**
  - Rebuild with `FS_APP=/home/claude/fundedsky python3 /tmp/fix/cv6/tools/build_trader.py <names>`.
  - Output goes to `/tmp/fix/cv6/project/`.
  - Heights: `/tmp/phmeasure.py`, `/tmp/totmeasure.py`.
  - Render check: `audit.srv_page(name)` on port 4196 (see `/tmp/fix/cv6/tools/audit.py`).
- **Other boards** (sign-in, checkout, receipts, certificate, back office, `HeroT` home, `WelcomePopup*`):
  - Kept in `/home/claude/canvas/pub/`.
  - `HeroT` is a copy of `web/landing2/HeroT.dc.html`.
  - `WelcomePopup*` boards embed `web/runtime/welcome.js` between `/* The home page welcome popup` and its closing `})();`.

## Slim boards (Dec 3)
Back Office, Trader Dashboard and most Sign In and Checkout boards load shared files from `project/shared/` (hashed names:
`fonts.*.css`, `admin.*.css|js`, `trader.*.css|js`) instead of each carrying its own copy (the canvas went from 163 MB to 61 MB).
- Build full-size boards as before, then slim them: `bash /tmp/team/canvas-slim/tools/slim_all.sh --list <list_files json> --canvas <canvas.json>`
  (or `FS_SLIM=1` on the builders). Check with `tools/diff.py`: every board must report `px 0`. Details: `/tmp/team/canvas-slim/NOTES.md`
  (session-local; if it's gone, rebuild the tools before touching these boards).
- Published boards are the slim copies: compare sha256 with the slim output, not `pub/`.
- The canvas is at the 512-file cap: adding boards means removing old ones in the same publish.

## Compact boards (Dec 3)
- Trader Dashboard and Back Office are 4 working boards each (`TraderApp*`, `AdminApp*`): the app's own menu switches pages inside the
  board, routed in memory (a board that changes its own address is stopped by the canvas: "the preview document navigated itself").
- **How the canvas loads files:** it fetches each board's `<head>` files itself and hands them over as `blob:` URLs. The board's own
  address is not the project folder, so a file a board loads LATER (by script) must be resolved against
  `new URL('project/', window.parent.document.baseURI)`, never `./`. `support.js` has no address at all (it's the board's first script).
- Sign In and Checkout are 4 working boards each too (`SignInApp*`, `CheckoutApp*`): each screen is drawn into the board by the canvas runtime,
  with a Screens strip on top. No nested `<iframe>` boards: they don't render on the canvas.
- A board must list in its template (e.g. a hidden `sc-if`) every component its screens import (SizeBadge, PackCover, Certificate),
  or the canvas won't hand them over.
- Check how boards look in the real viewer with the artifact-emulator skill (`/home/claude/canvas/look.sh <page id>` in this session).

## Publishing
1. **Before patching a board you didn't just build:** call `list_files` and compare each board's sha256 with your local copy. Never publish an older copy over a newer board.
2. **Stage:** copy the files to `/home/claude/canvas/pub/`.
3. **Publish:** call `publish_files` with `as: "project/<Board>.dc.html"`, mode patch, `base_version` = the current version.
4. **Batches:** about 9 MB per call (one call fails when too large); chain `base_version` from each result.
5. **Light variants:** these may hard-code colours inline (for example the logo badge). When changing a shared style, grep the Light boards for inline copies, and make sure a replacement only hits the element you mean.

## Rules
- **Asking for review:** design changes the owner wants to "see first" go on the canvas before the live site.
- **Who does it:** publishing many boards is junior-dev work (mechanical); designing a new board is developer work.
