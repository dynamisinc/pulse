# Story: Back-pocket injects (PDF-13)

**Feature:** Post-demo customer feedback  ·  **Epic:** E7  ·  **Phase:** 2  ·  **Status:** In Review
**Requirements:** CTL-010/011 (extends the inject queue; no new requirement ID yet)  ·  **Design decisions:** PDF-D8 (Tom, 10/21)  ·  **Issue:** #681
**Stack:** fullstack  ·  **World:** staff  ·  **Review:** Tier-1  ·  **Priority:** Must (December release)  ·  **Effort:** M

## Context
10/20 demo ask: injects pre-loaded into the exercise that may or may not be used. They are held in reserve, fired at the
controller's discretion, and are not on the scheduled timeline. Source: Tom's demo notes.

**How it fits today's model** (`inject-queue` 06/07, `demo-feedback` 10 and 23). Run-sheet items have statuses `pending`,
`held`, `firing`, `fired`, `skipped`, `failed`, are ordered, and are fired by a controller or a burst runner. `held` already
means a controller paused an item that was on the sheet, and the standalone scheduler (inject-queue `03`) is not built. A
back-pocket item differs in intent: it is never expected to fire, so it must not count toward pending, progress or overdue, and
must not be swept by a time-jump batch disposition (CTL-015). Reusing `held` would blur two meanings, so model it as a
**reserve flag/lane** on the item (`IsReserve`), with the same fire/edit/skip actions and statuses (PDF-D8, decided by Tom 10/21: a reserve flag, not `held`).

## Acceptance Criteria
- [x] Given an exercise, when a controller adds an item to the run sheet or imports one (`demo-feedback/10`) and marks it
      Reserve, then it appears in a separate "Reserve" section of the console, outside the ordered timeline, with its status.
- [x] Given a Reserve item, when the exercise clock advances or a scheduler or time-jump runs, then it never fires
      automatically and is excluded from time-jump batch disposition and from pending/overdue counts.
- [x] Given a Reserve item, when a controller chooses Fire (confirm required), then it publishes through the same post funnel
      as any inject with the firing controller recorded and moves to `fired`; Edit-then-fire and Skip work as for other items.
- [x] Given the run-sheet import, when a row carries a reserve marker (the marker's column or value is decided by the builder in the story's PR and documented in the import guide), then it imports as
      Reserve; without the marker it behaves as today.
- [x] Given the exercise ends, when the report/export is produced, then fired reserve items are labelled "Reserve (fired)" and
      unused ones "Reserve (unused)", so the after-action review shows what was held back.
- [x] A controller can move an item between the timeline and Reserve before it fires, logged as `inject.reserve_changed`;
      evaluators in the read-only console (`demo-feedback/11`) see the Reserve section but no actions.
- [x] **Isolation:** reserve items are exercise-scoped; another exercise's item id is a 404. **Telemetry (XC-004):** firing from
      Reserve emits the usual inject event with `fromReserve: true`.

## Out of Scope
Engine-suggested reserve items (E8); conditional triggers ("fire if participants do X"); drag-and-drop polish; Cadence-sourced
injects (CTL-012).

## Technical Notes
Staff world, COBRA components only. Likely one new column (migration) on the inject item, a vocabulary entry, a console
section and an import-column mapping. Interacts with `demo-feedback/23` (mark as fired): Mark fired from Reserve is allowed.
Decided (Tom, 10/21): an unused reserve item stays `pending` (status untouched) and shows as "Reserve (unused)" in the report.
Every "pending" count, time-jump disposition and overdue check filters on `IsReserve = false`; the status alone never
distinguishes a reserve item.

## Dependencies
inject-queue `06`/`07`, `demo-feedback/10` (run sheet import), `demo-feedback/23`. Part of the December release.

## As built
- **Import marker:** a **Reserve** column. Yes / Y / True / 1 / X / Reserve is yes; blank / No / N / False / 0 is no; any other
  value fails the row. Without the column a re-import leaves items where they are. A Reserve row has no planned minute and is
  never the row the start time is taken from.
- **Move:** `POST /api/injects/{id}/reserve` `{ isReserve, expectedVersion }`, planner or controller, refused (409) once the item
  has been released. The editor's "Keep in Reserve" does the same through PUT.
- **Fire next** and the "N due" tab badge read the timeline only. There is no scheduler or time-jump in Pulse yet; whoever builds
  one must filter on `IsReserve = false`.
- **Report:** a "Reserve injects" table (`reserveInjects`): fired ones in the report window, and every unused one.
- **Cadence:** out of scope above, but small to carry: the live link accepts an optional `isReserve` per inject. A Cadence that
  does not send it moves nothing.
