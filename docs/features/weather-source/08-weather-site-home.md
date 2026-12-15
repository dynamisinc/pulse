# Story: Weather site home — conditions, forecast, alerts panel, zone selector

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review (built on `claude/weather-08-site-home`)
**Requirements:** WX-001, WX-003, WX-004, WX-011, COR-053  ·  **Design decisions:** D4-009, D4-010, D7-002  ·  **Issue:** #759
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 5  ·  **Effort:** L

## Context
The Weather Desk's front door: current conditions, the multi-day forecast, an active-alerts panel and the per-zone selector, in weather.gov anatomy. Reads the site endpoint (03) — on mock fixtures behind
the axios client until that route is live — and updates on foundation realtime events. This is a **read/consume** surface only: there is no participant weather composer (D4-011 #9).

## Acceptance Criteria
- [x] **Anatomy.** Given the default zone, then the page shows (top to bottom on mobile; two columns >= 900 px) the active-alerts panel (first in the DOM, and the left column at >= 900 px: product-owner decision 2026-12-15, differs from the D4 mockup so reading, keyboard and visual order agree), current conditions (temperature, condition + icon, wind, humidity, "Observed {scenario time}"), and the forecast periods (label, hi/lo, condition icon + text, precip %, detail), with the forecast's "Issued {scenario time}" and a link to its permalink; condition is always icon **and** text.
- [x] **Zone selector (WX-004).** Given multiple zones, then a zone selector (keyboard-operable select/listbox, deep-linkable as `/weather/zones/:zoneSlug`) switches conditions, forecast and the alert panel per zone; the selection persists for the session; one zone hides the selector; an unknown zone slug renders the participant-world not-found.
- [x] **Alerts panel.** Given active/pending products for the zone, then each shows `SeverityChip`, the headline verbatim as a link to its permalink, effective/expires, and state; warnings sort before watches before advisories; zero active shows an explicit "No active alerts for {zone}" state (not an empty box); the same headline string as the alert bar and the post (D4-010).
- [x] **Live and scenario-clocked.** Given `ContentPublished` / `ContentRevised` / `ContentRetracted` for the weather channel (`useChannelStream`) or a `ScenarioClockChanged`, then the view refetches/updates without losing the zone or scroll; product states tick over from `scenarioNow` (a watch expiring flips to EXPIRED); new alerts are announced once through `LiveRegionAnnouncer` (polite) and the alert bar keeps emergency announcements (WCAG live-region behaviour, no double announce).
- [x] **Forecast evolution (WX-003).** Given a newer forecast replaces an earlier one, then the page shows the new one and an unobtrusive "Updated {scenario time}" line, with the earlier forecast reachable through its permalink — the model never hides that the outlook changed.
- [x] **Scenario time, isolation (COR-053, XC-001/002).** All instants render via `ScenarioDateline`; data comes only through the host-resolved session; a disabled channel is unreachable; the page never shows draft/scheduled items.
- [x] **Accessibility and look (NFR-001, #680).** WCAG 2.1 AA/508: landmarks, heading order, severity never color-only, visible focus, axe clean at 320 px and 1280 px; skin only, no COBRA, no default MUI look.
- [x] **User guide.** Updates the participant-visible weather page in `docs/guide/` (and screenshot list) or states "no guide impact".

## Out of Scope
Interactive maps, radar loops as live data (imagery is on products only, 09), hourly graphs, location search, unit toggles, saved locations, notifications/subscriptions, kiosk mode.

## Technical Notes
Files: `src/frontend/src/features/weather/{pages/WeatherHomePage.tsx, components/site/**, hooks/useWeatherSite.ts*}`. React Query over `GET /api/weather/site` via the shared axios client; stream merge via `features/channels/data/useChannelStream`; page-view telemetry is DEFERRED: the site DTO has no forecast id (follow-up: add `id` to the site DTO, then emit `article_view`, `payload.kind: forecast`, keyed by content id).

## Dependencies
06 (mount), 07 (components), 03 (DTO types/fixtures; route may be mock), F15 (hooks, telemetry), F09 (stream). Can run with 09, 10, 11, 12, 13.

## Note from story 03 (gate-1 review)
`/api/weather/site` product rows are `{ summary, state, supersededBy }`. Follow "Rules the client mirrors" in [03](03-weather-site-read-api.md):
- `supersededBy != null` and `state == "cancelled"` are sticky.
- A `cancel` product is a notice, never an active alert.
- Only the window states (`pending` / `active` / `expired`) are recomputed from `scenarioNow`.

## Tests (built)
Files: `pages/WeatherHomePage.test.tsx`, `pages/WeatherHomePage.a11y.test.tsx`, `pages/WeatherSiteContainer.test.tsx`, `components/site/alertsModel.test.ts`, `WeatherChannel.mount.test.tsx`.
- Anatomy: `AC Anatomy` (alerts first in DOM and in the layout's first column; conditions icon + text; periods; Issued + permalink; empty states); `a11y: puts the alerts rail first and left from 900 px`.
- Zone selector: `AC Zone selector (WX-004)` (labelled native select, hidden with one zone), container `AC Zone selector and not-found` (deep link, choose navigates + remembers + focus, persists for the session, stale remembered zone falls back, unknown slug is the participant not-found, no exercise id in the request).
- Alerts panel: `AC Alerts panel` (chip, verbatim headline link, times, state word, severity order, cancel/cancelled/superseded never active, explicit "No active alerts for {zone}", hostile text stays text) and `alertsModel.test.ts` (rules 1 to 5 of "Rules the client mirrors", instants not strings).
- Live: `AC Live and scenario-clocked: states tick over from scenario now` (watch flips to EXPIRED with no refetch; no scenario time keeps server states); container `AC Live and scenario-clocked` (publish / revise / retract refetch in place, other channels ignored, `ScenarioClockChanged` refetch); `AC New alerts are announced once, politely`.
- Fail closed (Critical): container `AC Fail closed` (return after an unheard retraction shows loading then the fresh read, never the cached warning; a failed confirming read shows the error state; a confirmed page never drops back to loading).
- Forecast evolution: `AC Forecast evolution (WX-003)`.
- Scenario time: `AC Scenario time and look: static rules` plus the feature-wide `weather.static.test.ts`.
- Accessibility: `AC Accessibility and look` (axe at 320 and 1280 px container widths, headings, not colour-only, focus, 44 px); `M-002: no page-view telemetry keyed by a permalink` (page-view telemetry deferred, see Build notes).
- Gate-1 fold: `CR-001: window states never come from the wall clock`, `AC Zone selector` (Show button, WCAG 3.2.2), `M-001: the Updated line never lies`, `M-004: the fail-closed wiring is pinned by name`.
- Not verified in a browser: real layout at 900 px, colour contrast (pinned from stylesheets only).

## Build notes
- The site hook is `hooks/useWeatherSiteLive.ts`: its own query on story 03's `fetchWeatherSite` and `weatherSiteKey`, with the foundation read confirmation (`stampRead` + `useReadConfirmation`) so a cached site response is never shown before a read that started after the mount succeeds. Frames and clock changes revalidate through `createRefetchScheduler`.
- "Updated {time}" is client-known: the site read returns only the current forecast, so the earlier one is linked only when this page showed it first.
- `useContentViewTelemetry` now takes a structural `ContentViewSubject` (the site has a forecast permalink, no content id); the channels `data` barrel additionally exports the confirmation, scheduler and frame-binding helpers.
- **User guide: no guide impact.** The Weather nav entry is still disabled and the guide states the weather service is not available yet; the guide page lands with the enablement change.
- Page-view telemetry from the home is deferred (M-002): the site DTO carries no forecast content id, and a permalink-keyed `article_view` would double-count against story 09. Follow-up: add `id` to the site DTO.
- Zone memory is in-memory (product call: `sessionStorage` would survive a reload).
