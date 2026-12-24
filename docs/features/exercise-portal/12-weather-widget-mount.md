# Story: Weather widget mount

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-003, WX-021 (consumer side), WX-011, COR-053, XC-001, NFR-001  ·  **Design decisions:** D4-010, D2-005, D2-008  ·  **Issue:** #776
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 3  ·  **Effort:** S

## Context
PRT-003 lists a Weather widget (E6). Weather story 10 ships a self-contained `WeatherWidgetTile` and `useWeatherSummary` and says E3 mounts it; per D4-010 the tile **swaps its forecast for the warning tile** and carries the same headline string as the alert bar, the `@WeatherDesk` post and the product page. This story is the portal-side mount only: registration, placement, skin pass-through and fail-closed behavior. It is a candidate to cut or slip (cut order 3): if weather 10 is late, the portal simply hides this module.

## Acceptance Criteria
- [x] **Mount.** Given the registry, when `register.ts` registers `weather` (region `rail`), then `WeatherModule` renders weather 10's `WeatherWidgetTile` inside a `ModuleFrame` with the heading "Weather" and a "See all →" link to the zone page the tile shows (`/weather/zones/{slug}`, not `/weather`), only when `weather` is enabled and the zone is known. _Evidence: `features/portal/modules/weather/WeatherModule.test.tsx` (`AC mount`)._
- [x] **Forecast to warning swap.** Given no active alert, then the forecast tile shows (zone, temperature, icon and text); given an active warning product, when `ContentPublished` arrives on the weather channel, then the tile swaps to the warning tile with the headline **verbatim** and a permalink, and swaps back when the product expires or is cancelled (verified with the weather 10 fixtures). _Evidence: `features/portal/modules/weather/WeatherModule.test.tsx` (`AC forecast to warning swap`: publish, cancel as `ContentRetracted`, expiry as `AlertsChanged`)._
- [x] **Fail closed.** Given a malformed or empty summary, an error, or `weather` disabled, then the module hides (07) and never shows a broken box. _Evidence: `features/portal/modules/weather/WeatherModule.test.tsx` (`AC fail closed`: malformed, empty body, 500, 404, failed re-read and recovery, disabled)._
- [x] **Skin pass-through.** Given the portal skin scope, then the tile styles from the scope's CSS variables (falling back to the Weather Desk tokens per weather 10); the mount imports no COBRA and applies no default MUI look. _Evidence: `modules/weather/weather.static.test.ts` (no COBRA, MUI, stylesheet, `style` or `className`); the tile's variables and fallbacks are pinned by `WeatherWidgetTile.test.tsx`._
- [x] **No double announcement.** Given the tile's own `aria-live="polite"`, then the module does not add a second live region, and emergency announcement stays with the shell's alert bar (D4-010). _Evidence: `features/portal/modules/weather/WeatherModule.test.tsx` (`AC no double announcement`)._
- [ ] **Mobile and a11y.** Given 320 px, then the tile is full-width in stored order, links are ≥ 44 px on coarse pointers, the severity chip meets 4.5:1 and is never color-only, and axe is clean; no watermark is needed (no imagery) but chrome is never hidden by the tile. _Partly: stylesheet-pinned; browser check pending (orchestrator integration check / 23). Met: `features/portal/modules/weather/WeatherModule.test.tsx` (axe serious/critical clean, stored order); 44 px by `layout.static.test.ts` ("See all") and `WeatherWidgetTile.test.tsx` (tile links, full width, chip not color-only; contrast by `SeverityChip.test.tsx`). 320 px: jsdom does no layout, so it is pinned from the stylesheets only._

## Out of Scope
The tile itself and the summary route (weather 10 / 03), multi-zone carousel, any alert raising.

## Technical Notes
Files: `features/portal/modules/weather/**` (+ `register.ts`). Imports `WeatherWidgetTile`, `useWeatherSummary` from `features/weather` (the orchestrator adds weather's `export * from './widget'` re-export, weather impl). R-W1 is **applied in weather story 10** (`size='display'`, no links, no `aria-live`); this story uses the default `standard` size, story 19 uses `display`.

## Dependencies
07, weather 10 (hard import, incl. `size` prop; + weather 03 types). Can run with 09-11, 13-16.

## Build notes and deviations
- **"See all" target (orchestrator decision; AC amended).** It opens the tile's zone page. `/weather` opens the session's remembered zone, which could show different warnings from the tile.
- **One read.** The tile's `onStatus` drives the frame. It gained an optional second argument, `zoneSlug` (additive, set only while `ready`).
- **Frame seam (additive to story 07).** `ModuleFrame` mounts children only when `ready` and always linked "See all" to the channel home, so it gained `keepMounted` and `seeAllTo`. Without `keepMounted` the tile never mounts.
- **`loading` holds the last settled state.** A retraction drops the cached summary for one read; the frame stays `ready` (heading over the tile's empty live region) rather than flashing a skeleton and hiding that region.
- **A stalled re-read hides the module.** After 8 s of `loading` following `ready`, the frame and "See all" hide (tile kept mounted) until the read settles. Content returning after that may not be announced.
- **Recovery after an error** shows the module again; the content lands while the frame is hidden, so it may not be announced. Emergencies are announced by the shell's alert bar.
- **Telemetry (PC-6).** The tile's links are plain router links, so the module reports their clicks from a wrapper.
- The forecast face then has two links to the zone page ("See all Weather" and "Weather for {zone}").
- The `features/weather` widget re-export already existed (weather 10). `modules/index.ts` is not touched (orchestrator-owned).
