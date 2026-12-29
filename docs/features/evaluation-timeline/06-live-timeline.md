# Story: Live evaluator timeline on the real route (frontend)

**Feature:** Evaluation timeline & replay foundation  ·  **Epic:** E10  ·  **Phase:** 4 (pulled forward for the 12 Jan 2027 demo)  ·  **Status:** Complete (merged as PR #1059, 163e98c2)
**Requirements:** EVL-001 (partial), EVL-002 (partial), EVL-004, COR-013, COR-018, COR-053  ·  **Design decisions:** D6-002, D6-004  ·  **Issue:** —

## Context
Puts story 05 on `/staff/evaluate` in real builds, read-only. The mock Timeline view already exists
(`features/evaluator/components/TimelineExplorer.tsx`); this story feeds it real rows and shows only
that view outside mock builds. Staff world (COBRA). Built on the defaults in `feature.md`
"Open decisions (Tom)".

## Acceptance Criteria
- [x] Given a non-mock build, when an evaluator or controller opens `/staff/evaluate` from the
      launcher, then only the Timeline shows: no Live, Replay or Metrics tabs, no
      `DevExerciseStateToggle`, no Annotations or AAR tools, no B / Space shortcuts, no mock row, and
      the read-only caption is present. Planners are refused; the evaluator's home stays the console.
      Mock builds keep every view.
- [x] Given the timeline is open during conduct, then the newest page is re-read every 10 s (not
      while the tab is hidden) and merged by row id; a new `takedown` or `content_retracted` row also
      marks its already-loaded original; if the new page shares no row with what is held, the list
      resets to it rather than leaving a gap. "Load earlier" pages back with `before`. When the
      session's exercise changes, no row of the previous exercise remains (XC-001).
- [x] Given arrivals while the list is scrolled or holds focus, then they wait behind an "N new"
      button; the count is announced politely and focus and scroll do not move (NFR-001, SOC-071).
- [x] Given the filters, then CHANNEL (only channels `isChannelOffered` allows), ORIGIN
      (participant / persona / inject / engine / noise), RANGE (scenario from/to in the exercise time
      zone), actor/handle/text search (server `q`, debounced) and a noise toggle (default off;
      choosing NOISE turns it on) are sent to the server; all are keyboard-operable and labelled. The
      STORYLINE filter and "View in situ" are absent in non-mock builds.
- [x] Given a row, then the primary time is scenario time in the exercise time zone
      (`formatScenarioTime`), wall time is secondary and labelled "Wall", and a `preStart` row is
      labelled PRE-START so its time is not read as exercise time; `setup` rows say SETUP
      (COR-053).
- [x] Given a retracted or taken-down row, then the original text shows with RETRACTED or TAKEN DOWN
      as word + icon + color; rows also show channel text, origin, and the acting human chip when
      known. All text renders as text, never as HTML (NFR-001, NFR-004).
- [x] Given loading, an empty exercise, filters matching nothing, or a failed read, then each has its
      own state (the error has Retry and keeps rows already loaded; it never reads as "no events").

## Out of Scope
Replay deep-link (EVL-002 remainder), storyline filtering, live stream, metrics, annotations,
export, SignalR, any steering control. No participant route or participant code changes (XC-002).

## Technical Notes
- `staffRouteRegistry.tsx` is shared: remove `evaluator-dashboard` from `MOCK_ONLY_ROUTE_IDS`, set
  `allowedRoles: ['evaluator', 'controller']`, no `isDefaultFor`, correct the description. Nothing
  else.
- `useTimelineEvents` becomes a React Query hook (shared axios `api`, `exerciseId` in the query key
  only, never in the request). Mock builds use a mock adapter that maps `mockData.ts` to story 05's
  row type, with mock-only extras for storyline and the replay jump.
- In non-mock builds do not mount `EvaluatorStateProvider`'s keyboard handler or mock state.
- Never use `services/scenarioTime.ts` (`scenarioClock`) for real rows. Use `formatScenarioTime`
  (`@/core/clock`), `timeZone` from `useExerciseContext()`, and `formatWall`
  (`features/controller/content/zonedTime.ts`).
- Check the shell items in a real build as an evaluator (Preview-as-participant,
  `ParticipantAdminFlyout`): none may offer a write or show canned data.
- Guide: `docs/guide/controller-guide.md` (evaluator section) and the evaluator README currently say
  the dashboard is mock-only; update both in the same PR.

**Files owned:** `src/frontend/src/features/evaluator/{pages,components/TimelineExplorer.tsx,components/timeline/**,hooks/useTimelineEvents.ts,services/timeline*,types,EvaluatorDashboardRoute.tsx,README.md}`;
shared: `features/staff/staffRouteRegistry.tsx` and the tests that assert the mock-only route;
`docs/guide/controller-guide.md`.

## Dependencies
Story 05 (contract; buildable against the mock adapter in parallel, merged after 05).

## Tests
- RTL: non-mock shows only Timeline and no mock data or tools; mock build unchanged.
- Unit: registry admits evaluator and controller, not planner, and is nobody's new default.
- RTL (fake timers): poll merge, state flag propagation, gap reset, "N new" without focus move.
- RTL: filters map to request parameters; hidden channel not offered; STORYLINE absent.
- RTL: scenario vs wall labelling, PRE-START, RETRACTED / TAKEN DOWN text, HTML rendered inert.
- Manual: real stack, evaluator sign-in, post and take down, watch it appear within 10 s.
  **Pending:** not run; needs story 05 merged.
