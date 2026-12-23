# Story: Portal weather widget tile and summary hook

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** WX-021, WX-011, COR-053  ·  **Design decisions:** D4-010, D2-008  ·  **Issue:** #761
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 5  ·  **Effort:** S

## Context
WX-021: the portal widget (PRT-003) shows current conditions + active-alert count and links to the site; D4-010 says it **swaps its forecast tile for the warning tile**, carrying the same headline string (the
fourth simultaneous appearance). The portal itself is E3's. E6 ships the data hook and a self-contained presentational tile that E3 mounts; E6 never edits portal files and the tile is usable only inside a
participant skin scope.

## Acceptance Criteria
- [x] **Hook.** Given `useWeatherSummary(zone?)`, then it returns the `GET /api/weather/summary` data (mock fixtures until live), refetches on weather-channel `ContentPublished|Revised|Retracted` and on clock changes, and fails closed on a malformed response (tile renders nothing, not a broken box).
- [x] **Forecast tile (no active alert).** Given `top = null`, then `WeatherWidgetTile` shows zone name, current temperature, condition icon **and** text, and "No active alerts" with a link to that zone's page (`/weather/zones/{slug}`).
- [x] **Warning tile (D4-010).** Given an active product, then the tile swaps to the warning tile: `SeverityChip`, the headline **verbatim**, active-alert count, and a link to the product permalink; a watch uses the watch chip; the active count never reads colour-only.
- [x] **Skin-agnostic and isolated.** Given the tile is mounted by E3 inside the portal's skin scope, then it styles from skin CSS variables (falling back to the Weather Desk tokens if none), imports no COBRA and no default MUI look, and (`size='standard'` only) exposes `aria-live="polite"` for changes (emergency announcement stays with the alert bar); the hook resolves data only via the host session.
- [x] **Display size for the kiosk (portal R-W1).** Given `<WeatherWidgetTile size="display" />`, then it renders large type for a 1920×1080 screen, **no links and no focusable element**, and **no `aria-live`** (the kiosk's shell alert bar is the only announcer, so there is no double announcement), keeps the severity chip as icon + text + color, still swaps to the warning tile with the same verbatim headline, and works inside **any** participant scope (portal, kiosk) by styling from skin CSS variables and falling back to the Weather Desk tokens when none are present; `size` defaults to `'standard'` and the default behavior is unchanged.
- [x] **Mobile-first and accessible.** The tile is full-width at 320 px, links are >= 44 px on coarse pointers, the severity chip meets 4.5:1, and axe is clean; it reserves no watermark (no imagery) but never hides the shell chrome.
- [x] **Contract for E3.** The tile's props, hook name and the data-test ids are exported from `features/weather/widget/index.ts` (the orchestrator adds the one re-export line to 06's `features/weather/index.ts`) and documented in this feature's `implementation.md` (the integration contract the E3 decomposer consumes).

## Out of Scope
The portal widget grid/placement and any portal landing logic (E3); a multi-zone carousel; widget settings; edits to `features/portal`.

## Technical Notes
Files: `src/frontend/src/features/weather/{widget/WeatherWidgetTile.tsx, hooks/useWeatherSummary.ts*}`. Props: `{ zone?: string; size?: 'standard' | 'display' }` (the `display` size is portal request R-W1, applied here). Depends on `features/weather/contract/site.ts` (story 03) types. If E3 lands first it mounts the tile via its own widget registry; E6 does nothing portal-side.

## Dependencies
07 (chip), 03 (types/fixtures; route may be mock), F09 (stream), F15. Can run with 08, 09, 11, 12, 13.

## Test citations
`features/weather/widget/WeatherWidgetTile.test.tsx` (by `describe`):
- Hook: `AC live refetch` (published, revised, retracted, `AlertsChanged`, other channel ignored, clock change, periodic read), `AC fail closed`.
- Forecast tile: `AC forecast tile (no active alert)`.
- Warning tile: `AC warning tile (D4-010)`.
- Skin-agnostic and isolated: `AC display size (kiosk) and accessibility` (polite region, stylesheet fallbacks), the XC-001 case in the forecast block; `weather.static.test.ts` scans `widget/**` for COBRA, MUI, wall clock, raw HTML and colours.
- Display size: `AC display size (kiosk) and accessibility` (no link, nothing focusable, no live region, verbatim headline).
- Mobile and accessible: same block (axe serious/critical clean; stylesheet width and 44 px); chip contrast is pinned by `SeverityChip.test.tsx`. jsdom does no layout, so 320 px is pinned from the stylesheet only.
- Contract for E3: tests import from `features/weather`; `implementation.md`, "Widget integration contract".
- Agreement with the site: `agreement with the site (same fixtures, both reads)`.

## Build notes and deviations
- The re-export line in `features/weather/index.ts` was added by this story (authorised by the orchestrator).
- Beyond the AC's refetch triggers, the hook also re-reads on `AlertsChanged`, on hub resync and every 30 s, because expiry publishes no weather content frame and the client must not compute it.
- A weather retraction resets the cached summary, so the tile is empty for one read.
- `useWeatherSummary` now always confirms its own read, so the `refetchOnMount` option is gone (`onRead` stays).
- A body whose `top` and `activeAlertCount` disagree is treated as malformed.
- The forecast face links to the named zone's page, not `/weather` (AC amended after cold review): `/weather` opens the session's remembered zone, so "Weather for North" could land on another zone with alerts the tile said North does not have.
- Pending warnings: the server now counts in-force pending products and ranks active above pending in `top`, which carries `state` (story 03 D-03-12, Tom sign-off 2026-12-22). The tile shows them on the warning face.

## Gate-1 folds (Gate 1 clean)
- **Tom's decision, 2026-12-22, option (a):** the summary's counts and `top` include pending products, active ranking before pending at equal severity (story 03 D-03-12).
- **Pending wording:** a pending `top` shows the site panel's "PENDING" with the clock icon, no countdown, in both sizes. The count reads "N alert(s) in effect or pending", never "active alerts", because it can include pending products even when `top` is active. This replaces the "active-alert count" wording of the warning tile AC.
- **W-1 (no code change):** the tile and the site can disagree on onset and expiry for up to about 30 s. Follow-up: a server frame at state transitions.
- **W-2:** the forecast face reads "No active alerts for {zone}".
- **W-3:** `useWeatherSiteLive` builds its scheduler in the effect (separate commit, `useWeatherSiteLive.strict.test.tsx`). `useWeatherProductStatus` had the same pattern and is fixed too (commit `8c318f53`, `useWeatherProductStatus.strict.test.tsx`).
- **W-4:** unmount cleanup is tested (`host status and cleanup`).
- **S-1, S-2, S-5:** an inconsistent body carries an `Error`; `onStatus` added; `useWeatherSummaryKey` removed.
- Tests: `AC warning tile (D4-010)` (pending, both sizes), `agreement with the site` (current group, `top` among its most severe).

## Cold review folds
- The site link targets the tile's zone (above).
- A batch of retractions drops the summary once and reads once (`AC live refetch`).
- The agreement test asserts `top` is in the site's current group at the highest severity; the test that copied the headline is gone.
- `standard` keeps its empty live region after a failed read once it has shown content, so a returning warning is announced; no content and no box are drawn, and `display` still renders nothing.
