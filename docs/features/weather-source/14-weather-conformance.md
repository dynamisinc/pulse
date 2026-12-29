# Story: Weather conformance — isolation, watermark, a11y/508, fictional-NWS guard

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Complete
**Requirements:** XC-001, XC-002, COR-053, NFR-001, NFR-004, NFR-008, PDF-12 (#680), WX-001, WX-011  ·  **Design decisions:** D4-009, D4-010, D4-012  ·  **Issue:** #765
**Stack:** testing  ·  **World:** both  ·  **Wave:** 6  ·  **Effort:** M

## Context
Adds the weather guards that no single story owns. The foundation conformance kit (channels-foundation F20, #716) **is still open**: there is no `channelConformance()` helper and no `features/channels/testing` folder. So these suites are
written standalone on the harnesses that exist. This story does not build the generic kit; F20 may later absorb these suites.

## Already covered by shipped tests (do not rewrite)
| Concern | Where |
|---|---|
| Zones, site and summary: cross-exercise, unknown, no scope and disabled channel | `WeatherZoneIsolationTests`, `WeatherZoneEndpointsTests`, `WeatherReadSqlTests`, `WeatherReadServiceTests` |
| Timeline, issue-update, zone usage and seed: staff/role gates and cross-exercise | `WeatherTimelineEndpointsTests`, `WeatherIssueUpdateServiceTests`, `WeatherZoneDeleteGuardTests`, `WeatherSampleSeedEndpointsTests` |
| Warning = `emergency` for every hazard, watch = `advisory`, advisory = `info` | `WeatherAlertSeverityMapTests`, `WeatherDeliveryFunnelTests` |
| Stored text inert (payload strings); headline markup kept verbatim | `WeatherSanitizerAndProjectionTests`, `WeatherDeliveryFunnelTests` |
| No wall-clock or staff-only keys in participant DTOs | `WeatherSiteContractParityTests`, `WeatherReadServiceTests` |
| No wall-clock reads, COBRA, MUI or raw HTML in participant code | `weather.static.test.ts`, `product.static.test.ts` |
| jsdom axe, word + icon severity (site, product, forecast, tombstone, widget, frame) | `WeatherHomePage.a11y`, `ProductPage.a11y`, `product.a11y`, `WeatherWidgetTile`, `WeatherChannel.mount` tests |
| Skin token contrast | `weatherDeskTokens.test.ts` |
| EXERCISE slot on product imagery; chrome/watermark combinations | `ProductImagery.test.tsx`, `WatermarkSlot.test.tsx` |
| Fictional identity of contract fixtures, seed data and skin tokens | `fixtures.test.ts`, `WeatherSampleSeedServiceTests`, `weatherDeskTokens.test.ts` |

## Acceptance Criteria
- [x] **Weather content isolation and gate (XC-001/002).** Given exercises A and B that both have a Weather Desk outlet, then B's requests for A's weather permalink answer exactly like an unknown slug and B's `/api/channels/weather/content` list shows none of A's items; with `weather` disabled, the list and permalink routes answer 404. Tests: `Conformance/WeatherContentIsolationTests.cs`.
- [x] **One headline (D4-010).** Given a published warning with the default post, then one integration test sees the identical string on `GET /api/alerts`, the `@WeatherDesk` post, `/api/weather/summary` `top.headline` and the product permalink. After a headline correction, the alert, summary and permalink show the new string and **the post keeps the original** (a correction leaves the post as written; story 04). A `delivery.post.text` override changes only the post. Tests: `Conformance/WeatherOneHeadlineTests.cs`.
- [x] **Fictional-NWS guard (WX-001).** Given every string in weather production source (frontend including mocks and site fixtures, and backend `Features/Weather`; comments stripped) and the default weather outlet, then a scan fails on `National Weather Service`, `NWS`, `NOAA`, `weather.gov`, `WFO`, `SAME`, `VTEC`, `FIPS` or an absolute URL, with any exception listed by file and reason. Tests: `Conformance/WeatherFictionalIdentityGuardTests.cs`, `features/weather/testing/weatherSource.guard.test.ts`.
- [x] **Script payloads on the rendered page (NFR-004).** Given `<script>` and `<img onerror>` text in a product's headline, narrative and IBW and in a forecast's discussion, then the product and forecast pages show it as literal text and create no `script` or `img` element from it. Tests: `features/weather/testing/scriptPayloads.test.tsx`.
- [x] **Watermark and scenario time (NFR-008, COR-053).** A scan fails if participant weather code renders product or forecast imagery by any route other than `ProductImagery`, or shows the words "scenario time". A text-only warning page also carries the EXERCISE slot (decision 1). Tests: `weatherSource.guard.test.ts`, `textOnlyWarningMark.test.tsx`.
- [x] **Browser a11y sweep (NFR-001, #680).** Given the site, product and forecast pages in a real browser at 320, 390 and 768 px with the severity matrix, then axe (colour contrast included) reports no serious or critical violation, there is no sideways scroll, keyboard alone reaches the zone selector, alerts and permalinks, and no wall-clock date is visible. (`/weather` itself at 320 px is in main's nightly `accessibility.spec.ts`.) Tests: `e2e/weather-a11y.phone.spec.ts` (nightly e2e; `ci.yml` runs no Playwright).

## Out of Scope
The generic conformance kit (F20, #716), rewriting anything in the table above, the staff timeline's own a11y (story 12), watermarking the alert bar (shell-owned), CSP rollout, load testing the scheduler, visual regression of the skin.

## Technical Notes
- **Files:** `src/Pulse.WebApi.Tests/Features/Weather/Conformance/**`; `src/frontend/src/features/weather/testing/**` (test files only: `weather.static.test.ts` scans any non-test file there); `src/frontend/e2e/weather-*.phone.spec.ts`. Read-only against other stories' files except as the decisions allow.
- **Backend helpers:** `ContentReadTestHost` / `ContentReadSeeder` (F06 routes), `WeatherDeliveryHarness`, `WeatherReadHarness`.
- **Frontend helpers:** `seriousAxeViolations` (`features/channels/primitives/primitivesTestUtils`), `@/test/readSource`, `@/test/twoWorlds`, `features/weather/contract` fixtures.
- **e2e:** `e2e/kit` (`signInAs`, `expectNoHorizontalScroll`, `seedChannels`). The kit's `expectNoWallClock` needs a year and the Weather Desk's compact dateline has none, so the spec pins the browser clock to a sentinel date and asserts it never renders; inject the existing `axe-core` devDependency into the page (no new package); set a 320 px viewport in the spec. The mock channel config has `weather` **disabled**; the kit's `seedChannels()` (`pulse.guideShots.channels`, added on main) turns it on, so no new seam is needed. Main's nightly `e2e/accessibility.spec.ts` already sweeps the weather home at 1280 and 320 px; this spec adds the product and forecast pages, 390 and 768 px, keyboard reach and the wall-clock check.

## Decisions (Tom, 2026-12-24)
1. **EXERCISE slot on a warning page with no image:** yes, added to `ProductPage` in this story, with a chrome-off test.
2. **Real-browser a11y sweep:** yes, enabling weather through the kit's `seedChannels()`.

## Dependencies
01–11, 13 and 15 (all shipped). Does **not** wait for F20 (#716, open) or story 12. Can start now.
