# Story: Top Stories module

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-004, PRT-006, PRT-030, PRT-031 (consumes), COR-053, XC-001, NFR-001, NFR-002, NFR-008  ·  **Design decisions:** D2-001, D2-004, D2-008  ·  **Issue:** #773
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 3  ·  **Effort:** L

## Context
The portal's lead: a hero story plus a card grid, each card linking to the full article on its outlet (PRT-004). Ordering is already solved by the foundation (`featured=true` → featured rank, then recency, in one query, F06); this story **composes** it: lead = first, grid = the next six, outlet source chips (the aggregator claims curation, not authorship, D2-001). Filler and crisis stories sit in the same list; the `background` tag is staff-only and never reaches the client (XC-002), so normalcy and incident look the same to the code.

## Acceptance Criteria
- [x] **Composition.** Given `GET /api/channels/news/content?featured=true&limit=7` (via F15 `useContentList`), when the module renders, then the first item is the lead (hero 16:9, headline, dek, kicker when authored) and the next up to six are cards, each with an outlet source chip (text, the outlet name), headline, scenario dateline and optional thumbnail. _Tests: `TopStoriesModule.test.tsx` "asks the news channel for seven featured items", "draws the first item as lead and the next six as cards", "reserves the EXERCISE chip ... crops 16:9"._
- [x] **Fallback (PRT-004).** Given no item is featured, then the most recent published stories fill the module in recency order (the server fallback); given controllers feature a story, when the server returns it first, then it becomes the lead with no client re-sorting. _Client part only: server order kept, never re-sorted (`TopStoriesModule.test.tsx` "draws the first item as lead ... in the server order"). The recency fallback is F06's server query. See build note 2 for a pin made while the page is open._
- [x] **Links.** Given a card, when activated, then it goes to the item's `permalink` (always `/{channel}/{outlet}/{slug}`, FC-9) inside the same host; a retracted or unknown item never produces a card. _Tests: `TopStoriesModule.test.tsx` "links each story to its permalink", "never renders an off-host link", "removes a retracted story at once"._
- [x] **Live without refresh (PRT-006).** Given `ContentPublished`, `ContentRevised` or `ContentRetracted` on the news channel (F09), then the lists update: a retracted item disappears; a new story is held behind a "N new stories" control announced politely at most once per 5 s and applied on activation (or immediately when the reader is at the top), so the lead never shifts under a reader mid-scroll (NFR-002). _Tests: `TopStoriesModule.test.tsx` "Top Stories: live updates" (at top, held, activation, scroll back, retract, resync, revise). The 5 s coalescing is F14's `LiveRegionAnnouncer` (its own tests)._
- [x] **No platform text.** Given any state, then the module adds no BREAKING / EMERGENCY / "featured" / "sponsored" label: kicker, headline and dek are rendered exactly as authored data (FC-9.5, conflict C-2). _Test: `TopStoriesModule.test.tsx` "adds no label of its own and shows authored text untouched"._
- [x] **Scenario time and watermark.** Given dates, then every timestamp renders via `ScenarioDateline` (relative "2h ago" uses the shell's `scenarioNow`); the lead hero reserves the bottom-right EXERCISE chip and media always gets `ExerciseBands` when required (NFR-008, D2-008). _Tests: `TopStoriesModule.test.tsx` "draws every time as a scenario-time <time> element", "reserves the EXERCISE chip on the lead only"; `topStories.static.test.ts` (no wall clock). `ExerciseBands` come from `ContentMedia` (its own tests)._
- [x] **Empty, loading, mobile, a11y.** Given zero stories or a fetch error, then the module hides (07); at 320 px the lead stacks above a one-column list; images have authored `alt`, headings are real, targets ≥ 44 px, axe is clean. _Tests: `TopStoriesModule.test.tsx` "states and accessibility"; `topStories.static.test.ts` "CSS". jsdom does no layout, so the 320 px stack and 44 px targets are pinned from the stylesheet (and `ModuleLink`'s base class); confirm in a browser in 23._
- [ ] **Isolation.** Given the module's only data path is the host-scoped F06 route (no `exerciseId` anywhere), then a fixture for another exercise never renders (covered in 23). _Open: cross-exercise proof is end to end (23). Here only: no `exerciseId` in the request or the module source (`topStories.static.test.ts`, `TopStoriesModule.test.tsx`)._

## Out of Scope
Pin/reorder UI (F17, 22), outlet pages (E4), search, per-user personalization, "most read" (NWS-030 forbids reader-visible telemetry), the world-state mood (13).

## Technical Notes
Files: `features/portal/modules/topStories/**` (+ its `register.ts`, added to `modules/index.ts` by the orchestrator). Exports `useTopStories` for the kiosk portal slide (19). Reuse `ContentMedia`, `WatermarkSlot`, `ScenarioDateline`, `useChannelStream` (F09). Runs on fixtures until F06 is live.

## Dependencies
02, 07, F06, F09, F13, F14, F15. Can run with 10-16.

## Build notes
1. `useTopStories` = F15 `useContentList` + its own F09 `useChannelStream` subscription + news's `useLiveMerge` (imported directly from `@/features/news/home/useLiveMerge`, so `OutletHome` and its CSS stay out of the portal; follow-up: move that hook into `features/channels`). At the top of the page the server list shows as is; scrolled away, the shown rows are held, revisions patch in place and retractions apply at once and remove the row from the held set. A held row the server no longer lists is kept only when displacement explains it (the server list is full, 7, with at least as many ids new to the held set as held rows missing); otherwise it is dropped at once (fail closed: reset, outlet disabled, unpublish with no frame).
2. **Not covered by the foundation:** `FeatureAsync` / reorder (F07) push no stream frame, so a pin made while a portal is open shows only on the next refetch (next news publish, reconnect, or remount). A retraction also does not refetch (that needs a change to F15's `useContentList`), so after a retraction the module shows one story fewer until the next refetch. Both are follow-ups for the orchestrator.
3. `register.ts` is wired by the orchestrator in `features/portal/modules/index.ts` (story 17); this story does not create or edit that file.
4. "N new stories" and its announcement count only ids published since the hold began. Backfilled rows (retraction, reconnect, pin refetch) are applied on activation or at the top but never counted. A story published just before the reader scrolled, whose read lands after, is not counted either.
5. After a stream resync the hook reads the list itself (`refetch`, one extra request per reconnect). Until a read succeeds, missing rows are dropped; after it, displaced rows are held again. A restored story is a new arrival: it appears once the server has confirmed it, behind "N new stories" for a scrolled reader.
6. A row with a permalink that cannot be linked in-host is dropped, not shown unlinked.
7. The fixed pill sits above `--pulse-chrome-bottom` (the shell's bottom banner).
8. Review tests: `TopStoriesModule.test.tsx` (backfill, revise after retract, restore with the read held in flight, rows dropped with no frame, hold after a resync, 5 s announcement throttle, focus) and `useTopStories.test.tsx` (exercise switch while held and unlinkable rows; that file mocks `useContentList`, so the switch is proven for this hook's held state, not end to end).
9. Focus: after "N new stories" the lead heading is focused once its new text has rendered; if the focused button goes on its own, focus moves there too.
10. **Follow-up (F14):** a queued "N new stories" announcement can still play after the reader has applied the stories; fixing it needs a change to `LiveRegionAnnouncer`.

## Deviations
- A video hero shows its poster picture (no player, no autoplay; the article plays it). A video with no poster has no picture.
- While held, a row a new story pushed out of the server's seven stays visible until the reader applies or returns to the top. If a retraction then leaves the server list short of seven, that pushed-out row is dropped too.
- The "N new stories" button reports one `portal_module_click` (no `contentId`), per the module contract for non-link controls.
