# Story: Staff weather timeline panel

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Progress (panel and deep link built; "Add item at..." follows in its own PR)
**Requirements:** WX-002, WX-003  ·  **Design decisions:** D4-011 (#9)  ·  **Issue:** #763
**Stack:** frontend  ·  **World:** staff (COBRA)  ·  **Wave:** 5  ·  **Effort:** M

## Context
WX-002's "weather timeline": staff see, per zone, what weather will play out and when, with a **now** marker on the exercise clock and manual override at any time. Scoped for December as an **ordered list
grouped by zone** (not a lane/canvas view). The read model is shipped (story 05: `GET /api/weather/timeline`, TS twin `features/weather/contract/timeline.ts`). Editing stays on the shared authoring surface
**Channel content** (`/staff/content`, F17) with story 11's editors; there is no weather-specific editor route, and this panel builds none.

## Acceptance Criteria
- [x] **Surface and access.** Given a controller, evaluator or planner, then "Weather timeline" is a staff registry surface (`weather-timeline`, `/staff/weather-timeline`, group `conduct`, nobody's home page), COBRA-styled and desktop-first; `allowedRoles` is the only role gate (it is what the launcher shows), and the registry entry is left out when the `weather` channel is not offered (`CHANNEL_ROUTE_IDS`, `isChannelOffered`). Read-only roles see no mutating control (`useCanControl()`, absent, not disabled).
- [x] **Per-zone ordered list.** Given the timeline response, then items are grouped by zone in zone order (a multi-zone product appears under each; an item whose zones do not read is under "No zone") and keep the server's order (untimed drafts last). Each row shows type chip (icon + text; "Forecast" for a forecast), hazard, headline, the scenario / wall pair (`ScenarioWallPair`), status (icon + text + colour), the server's `state` (published products only; never re-derived), "superseded by" where set, each flag in words (`manual`, `ahead_of_clock`, `disabled_outlet`) and `lastError`. `truncated` shows a note saying older items are left out.
- [x] **Now marker and clock.** Given the exercise clock advances or jumps, then a "Now" divider sits at the client's server-synced `scenarioNow()`; given the clock is frozen, the panel says "Clock frozen" (scheduled items will not fire); given `nowScenarioTime` is null, there is no divider and the panel says the exercise clock has not started. The wall clock is never used as scenario "now".
- [x] **Live refresh.** Given a weather item is published, revised or retracted (`useChannelStream`, `channelId: 'weather'`), the clock changes, or the hub resyncs, then the list re-reads through one burst-safe window; changes that send no frame (new draft, schedule, unschedule, a failed scheduled publish) appear within one poll. Focus and scroll are kept across a refresh.
- [x] **Override and follow-up.** Given a controller activates a row's "Open", then `/staff/content?item={id}` opens that item in its editor, which already carries Publish now, Schedule, Unschedule, Retract and the schedule-failure notice (the retry path for `lastError`); a published product's row also offers story 11's `FollowUpActions` (update / upgrade / cancel), and a created draft can be opened the same way. A read-only role's row opens `?preview={id}`. An id that is not in the session's exercise shows "not found" and no content (XC-001).
- [x] **Keyboard and access.** Rows are keyboard-navigable with visible focus and shortcut hints; each zone group is a labelled region; new publishes are announced once, coalesced, in one polite live region; axe clean; never color-only (NFR-001).
- [ ] **Add item at... (Tom, 2026-12-24).** Given a controller picks "Add item at..." with a scenario time (from a zone group or the Now divider) and a kind (weather product or forecast), then Channel content opens a new draft of that kind, and its Schedule dialog offers the chosen scenario time instead of now + 10 minutes (a chosen time already in the past falls back to the dialog's normal default, with a note). The time is carried client-side (`/staff/content?new={kind}&at={scenario ISO}`) and only into this draft's first Schedule; no server or contract change. Without those parameters, every kind (news, press, social, weather) creates, edits and schedules exactly as before, which tests pin. Read-only roles see no "Add item at...".
- [x] **User guide.** Adds a "Weather timeline" subsection under "Weather authoring" in `docs/guide/controller-guide.md`.

## Out of Scope
Any server change for "Add item at..." (the chosen time is carried client-side only), drag-to-reschedule lanes, bulk offset, copy-timeline-between-exercises, a printable timeline, inline editing or publish dialogs on the panel itself, evaluator expected-action binding to weather (E10), any change to the timeline API.

## Technical Notes
- **Files owned:** `src/frontend/src/features/weather/staff/timeline/**` (panel, route composition, query hook, service and mock, tests). `staff.static.test.ts` already scans this folder (COBRA buttons and fields, FontAwesome, no raw HTML).
- **Seams outside the folder:** (a) `features/staff/staffRouteRegistry.tsx`, one entry mirroring `weather-zones` plus `CHANNEL_ROUTE_IDS` (orchestrator-owned); the route composition mirrors `WeatherZoneAdminRoute` (no nested `ExerciseContextProvider`). (b) `features/controller/content/ContentAuthoringRoute.tsx` and `ContentAuthoringShell.tsx`, the `?item={id}` parameter (decision 1). Today only `?preview={id}` exists, and the shell's editor view is local state. The shell must read the item by id (`useContentItem`), not from its filtered, capped list.
- **Reuse:** the contract guards in `contract/timeline.ts` (fail closed); `useStaffZones` for zone names and order; `useIssueUpdate` through `FollowUpActions` (it needs the full `ChannelContentStaffDto`, so read the item by id when the row's follow-up is expanded); `ScenarioWallPair`, `ContentStatusChip`, `CONTENT_POLL_MS`, `createRefetchScheduler`, `useChannelStream` (staff precedent: `useTopStoriesBoard`); query key carries `exerciseId` as a cache key only.
- **Clock:** subscribe with `getExerciseClock().subscribe` and `onExerciseClockSwapped` (precedent: `useWeatherSiteLive`); frozen is `serverExerciseClock.isFrozen` when the server clock is installed (handle the mock pausable clock too). Do not use `usePauseState` (it issues pause commands).
- **Mock mode:** the panel needs its own timeline mock whose ids exist in the content mock, so "Open" works.

## Decisions (Tom, 2026-12-24)
1. **Deep link to the editor:** yes, `?item={id}` on Channel content (`ContentAuthoringRoute`, `ContentAuthoringShell`).
2. **"Add item at...":** build it, with narrow seams in the four shared F17 files (`ContentAuthoringRoute`, `ContentAuthoringShell`, `ContentEditorView`, `ScheduleDialog`); news, press and social drafts must behave exactly as before, and reviews check that specifically. It ships as its own PR stacked on the panel, so it cannot hold back the rest of 12.

## Dependencies
05 (timeline API), 11 (editors and follow-up actions), 13 (zone list), F09 (stream), F17 (Channel content): **all shipped**, so this can start now. Can run with 14.
