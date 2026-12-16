# Story: Product and forecast permalink page

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Built (pending review)
**Requirements:** WX-010, WX-013, WX-022, XC-010, COR-053  ·  **Design decisions:** D4-009, D4-010, D4-012  ·  **Issue:** #760
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 5  ·  **Effort:** M

## Context
The canonical product page at `/weather/:outletSlug/:contentSlug` — the destination of the alert bar's "Details", the `@WeatherDesk` link card and the widget. It is the highest-risk leak class in the product,
so the EXERCISE watermark slot on imagery is covered first. Reads the foundation permalink API (F06); a forecast permalink renders the same way with forecast furniture.

## Acceptance Criteria
- [x] **Product page anatomy.** Given a `weather_product`, then it renders `SeverityChip`, the headline verbatim, `ProductTimes`, `IbwGrid` (when present), `ProductText` (NWS furniture), affected zone names (resolved from the zones list, soft-deleted names retained), imagery via `ProductImagery`, and the state banner; same headline string as the alert and post (D4-010).
- [x] **Forecast permalink.** Given a `forecast`, then it renders the issued-at forecast for its zone (conditions snapshot + periods + discussion + uncertainty note) with "Issued {scenario time}" and a "Current forecast" link to `/weather/zones/:zoneSlug`.
- [x] **Supersession and revisions.** Given an update/upgrade/cancel chain, then the page shows "Replaced by / Upgrades / Cancels {headline}" links by permalink, and visible `update`/`correction` revisions in scenario time with their notes (FC-3); silent rewrites show nothing (platform adds no chrome, FC-9.5).
- [x] **Watermark and imagery (NFR-008, D4-012).** Given imagery, then the bottom-right EXERCISE chip slot is reserved and rendered when required, `ExerciseBands` apply, alt text is required, and a page with no imagery still shows the exercise chrome (chrome and watermark never both off).
- [x] **Tombstone (XC-010).** Given a retracted product, then the page renders the foundation tombstone shape in the Weather Desk skin ("This product has been withdrawn" + scenario time), never the headline/body; an unknown/draft/scheduled/cross-exercise permalink is the identical participant-world not-found.
- [x] **Telemetry (XC-004, WX-022).** Given the page mounts, then `useContentViewTelemetry` emits one `article_view` per session+item with `payload.kind` of `weather_product|forecast` and `payload.productType` (passed as the allow-listed `extraPayload` of F15's `useContentViewTelemetry`, FC-6b), and a best-effort `content_dwell`; the client emits nothing for server-side issuance events (no double count).
- [x] **Accessibility, mobile (NFR-001, #680).** WCAG 2.1 AA/508: one `h1`, landmarks, state/severity text not color-only, monospace text reflows at 320 px without horizontal scroll, axe clean; no COBRA, no default MUI look.

## Out of Scope
Sharing, comments (none in-fiction), print/PDF export, a participant "acknowledge" action, translations, related-products feeds beyond supersession links.

## Technical Notes
Files: `src/frontend/src/features/weather/pages/ProductPage.tsx`, `features/weather/hooks/useWeatherProduct.ts*` (thin wrapper over F15's `useContentItem` + payload guard from 01). Permalinks via `contentPermalink()`; all hrefs host-relative (FC-9.3).

## Dependencies
06, 07, 01 (guards), F15 (`useContentItem`, telemetry), F06 (API; mock until live). Can run with 08, 10, 11, 12, 13.

## Tests (built)
Files: `pages/ProductPageContainer.test.tsx` (transport-level: real hooks, service and page seam), `pages/ProductPage.a11y.test.tsx`, `pages/productPageModel.test.ts`, `mocks/weatherContentMock.test.ts`, `WeatherChannel.mount.test.tsx` (the product slot now renders the real page).
- Anatomy: container `AC Product page anatomy (WX-010, D4-010)` (chip, verbatim single `h1`, times, IBW, product text, zone names, state banner; a zone no longer listed keeps a readable name; zones read failing is soft; no exercise id on any request).
- Forecast: `AC Forecast permalink (WX-003)` (issued, "Current forecast" link to `/weather/zones/:zoneSlug`, conditions, periods, discussion, uncertainty note; no state banner and no site read; absent notes omitted).
- Supersession and revisions: `AC Supersession and revisions (WX-010, FC-3)` ("Upgrades / Cancels / Replaced by / Cancelled by {headline}" by host-relative permalink, a replaced / cancelled / notice standing, `update` and `correction` revisions oldest first in scenario time with notes, a silent rewrite shows nothing, an off-host supersession permalink fails the payload guard) and `productPageModel.test.ts` (`safeWeatherPermalink`, `relatedLinks`, `visibleRevisions`).
- Watermark and imagery: `AC Watermark and imagery (NFR-008, D4-012)` (each image through `ProductImagery` with alt text and the reserved EXERCISE slot; no imagery keeps the frame).
- Tombstone and not-found: `AC Tombstone and not-found (XC-010, XC-001)` (withdrawn notice + scenario time in the Weather Desk skin, no headline, no body, no product chrome, no link; forecast wording; one bare 404 is the identical not-found with no masthead; wrong kind, a response for another permalink, a failing payload guard).
- Telemetry: `a11y` file `AC Telemetry (XC-004, WX-022)` (one `article_view` keyed by the real content id with `kind` and `productType`; forecast has no `productType`; a re-render / remount / re-open adds none; one `content_dwell`; nothing for issuance events; the tombstone is never a view; read-only session is session-level).
- Accessibility: `a11y` file `AC Accessibility and look (NFR-001, #680)` (axe at 320 and 1280 px for product, forecast and tombstone; one `h1`, no skipped level, named regions; words plus icon for severity and state; the stylesheets wrap monospace text and never scroll sideways; no COBRA / MUI / wall clock in the page files). `weather.static.test.ts` also covers every new file.
- Fail closed (Critical): container `Critical: a retracted product never shows` (a cached published product is never painted while the confirming read is in flight, then the tombstone; a live `ContentRetracted` swaps to the tombstone at once) and `Critical: a cancelled or superseded product is never shown as in effect` (the page waits for the status read; a cancel published while the reader was away is CANCELLED and never from the cached site; a cancel published while open flips the banner and is announced once; a failed read, an unknown zone and an unlisted product say "status not confirmed", never "in effect").
- Clock: container `CR-001: window states never come from the wall clock (COR-053)` (wall-mirroring clock keeps the server state before and after the scenario; no scenario time keeps the server state; a real clock gives the countdown and EXPIRED).
- Mock mode: `mocks/weatherContentMock.test.ts` (every product and the forecast the site fixtures link to resolves through the channels mock, passes the guards, matches the site row; a tombstone; an unknown permalink is a 404; the foundation list does not grow).
- Not verified in a browser: real layout at 320 and 1280 px, colour contrast (pinned from stylesheets only), the watermark chip when the exercise requires it (the slot is asserted, the config-driven chip is story 07's test).

## Build notes
- Files: `pages/{ProductPageContainer,ProductPage,ForecastPermalinkPage,ProductTombstone,ProductStanding}.tsx`, `pages/productPageModel.ts`, `pages/productPage.module.css`, `hooks/useWeatherProduct.ts` (the narrowing wrapper over `useContentItem`), `hooks/useWeatherProductStatus.ts`, `mocks/weatherContentMock.ts`; the slot in `routes/pageSlots.tsx` now renders the container.
- **Where "replaced by" comes from.** The permalink read carries only `supersedesPermalink` (what this product replaces). What replaced or cancelled it is published only on the site read's product row (`supersededBy`, `state`), which story 03 makes authoritative, so the page also reads the site of one of the product's zones (`useWeatherProductStatus`, the same read confirmation as the home) and waits for it before painting. It asks the product's zones in order and skips a zone that answers a bare 404.
- **When there is no row.** Server code (`WeatherReadService.cs` step 1, about line 212, and `WeatherSiteResolver.SiteOrder`, line 169): rows are published at or before scenario now; every one still in force or pending is loaded with no count bound, and the cap of 10 applies only to the historic group. So an in-force (active or pending, not cancelled, not superseded) product is never left off its own zone's confirmed read. A confirmed read with no row therefore means "not in force now": an ended, cancelled or superseded product past the historic cap (cancel notices count toward it, story 03 rule 6), or a product published after scenario now (a backward jump, D-03-4). The page says NOT AMONG THE CURRENT ALERTS with a link to the zone's alerts, a calm state, never IN EFFECT. EXPIRED and CANCELLATION NOTICE keep their words. STATUS NOT CONFIRMED is only for when no confirmed read exists: the read failed, or every zone of the product answered 404. The alerts link never points at a zone that answered 404.
- **Backward jump (S-6).** The permalink read serves any published item, so after a backward jump "Issued" can show a scenario time after now; the page is then NOT AMONG THE CURRENT ALERTS until the clock passes it (the clock change revalidates the read).
- The other product's headline in a link comes from the site listing; when it is not listed the link reads "Replaced by a newer product" / "Upgrades an earlier product".
- **Zone names of soft-deleted zones.** The participant zones list drops a deleted zone and the product payload carries slugs only, so the client cannot recover the stored name: it shows a readable name made from the slug. To retain the real name the server would have to resolve names on the permalink read (`IWeatherZoneCatalog.ResolveAsync(includeDeleted: true)` exists). FOLLOW-UP (server).
- The tombstone keeps the foundation shape and the skin; it has no link back (as news).
- Mock mode: the channels mock gained a permalink-only registry (`registerMockPermalinkContent`, additive); `mocks/weatherContentMock.ts` registers the products and forecast the site fixtures link to plus one retracted product (`tornado-warning-0`).
- **User guide: no guide impact.** The Weather nav entry is still disabled and the guide says the weather service is not available yet; the guide page lands with the enablement change.

## Follow-ups
- Server: add `state` and `supersededBy` to the permalink read, so the page needs no second read and no "not among the current alerts" inference.
- Server: resolve zone names on the permalink read (soft-deleted zones, see above).
