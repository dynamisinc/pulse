# Story: Revise a published release (author side)

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-005 (+ foundation Q6)  ·  **Design decisions:** D4-009 (scenario-time markers, COR-053)  ·  **Issue:** #747
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 5  ·  **Effort:** S

## Context
Releases can be updated after publish with a visible "Updated 14:32" marker and prior versions preserved. Participants can **revise their own release** (visible `update` only); **retract is staff-only** (Q6 default).
This story is the author-side surface; the verb is story 05.

## Acceptance Criteria
- [x] **Entry point.** Given an org member views their published release (wire row or permalink), then "Update this release" opens the sheet in revise mode; non-members and non-PIO see no affordance; there is **no** retract/withdraw control anywhere in the participant UI.
- [x] **Revise = one confirm.** Given edits to headline/body/attachment/contact and an optional note ("Corrected the shelter address"), then one confirm states that a public "Updated {scenario time}" marker will appear; confirming calls `revise` and the sheet closes to the updated page.
- [x] **Visible marker, preserved history.** Given a revision, then the release page shows "Updated {scenario time}" with the note (story 09) and the author/org members can open "Previous versions" listing each prior version with scenario time and who revised (display name); the public sees only the marker.
- [x] **No silent levers.** Participants cannot choose `correction` or `silent_rewrite`; the UI offers only the labelled "update".
- [x] **Conflicts.** Given a stale version (a colleague revised meanwhile), then a non-destructive reload prompt shows the diff; nothing is overwritten.
- [ ] **Accessibility and mobile.** _(Partly met: the confirm dialog's buttons are 40px and the sheet's controls 36px with a mouse (44px on touch); these are story 08 and 07 sizes reused unchanged. 360px not yet looked at in a browser.)_ Dialog focus-trapped, keyboard-operable, announcements polite, ≥ 44px targets, works at 360px; axe clean.
- [x] **Two worlds.** wire-room skin; no COBRA/default MUI look.

## Out of Scope
Retract/restore (staff, F07/F17), staff correction and quiet-rewrite levers, approval of revisions, diff UI for the public.

## Technical Notes
Files: `features/press/composer/revise/**`; reuses story 07's `<ReleaseComposer>` in a `mode="revise"` prop and story 10's `DraftDiff` if merged (else a simple before/after list).

## Dependencies
Stories 05 (mock until live), 07. Can run with 08, 09, 10, 12, 13, 14.

## Tests
RTL for entry visibility by role, confirm, conflict, no-retract assertion; axe.

## Implementation notes (build, 12/22)

**Where it lives.** `features/press/composer/revise/**`. Shared edits are additive: `ReleaseComposer` (`mode="revise"`), `ReleaseSheet` (`datelineLocked`), `routeTable.ts`, `routes.tsx`, `release/ReleaseContainer.tsx`, `wire/ReleaseRow.tsx`, and the mocks (`pressMock.ts`, `pressPublicMock.ts`, new `revisedPublic.ts`). The story 08 publish panel changes only for EndEx (see below).

**Route.** `/press/compose/{id}/revise`, separate from the draft sheet so that publishing never turns the open sheet into revise mode.

**Server.** Story 05 ships `POST /api/press/releases/{id}/revise` `{ kind?, note?, fields }`, answering `ReleaseActionResultDto`, or 409 with the release in `item`. It is on this branch since `claude/press-11-revisions-read` was merged. The client never sends `kind`. The release is read from story 04's `GET /api/press/releases/{id}`. The client has only been exercised against the mock, never against a running server.

**Previous versions (round 2).** `revisions[]` carries `revisedBy`, and `GET /api/press/releases/{id}/revisions/{number}` returns the wording revision `number` replaced (server notes below). Each entry reads "Before the update of {time} by {name}" ("the newsroom" when `revisedBy` is null) and opens that wording read-only, body through `SanitizedBody`. The attachment is named, not linked, and images and the dateline are not part of a version.

**Decisions and deviations.**
- The dateline is read-only in revise mode: the AC names headline, body, attachment, contact and note. Images stay editable, as attachments.
- A note alone cannot be posted: something on the sheet has to change.
- "Previous versions" shows only once there is a revision.
- A 409 shows the colleague's changes (`DraftDiff`); "Load their version" replaces the sheet and keeps the unsent changes listed below it. They are not merged, and an unsent new attachment or image has to be added again.
- A failure that may have committed (500, dropped connection) re-reads the release before saying anything, and never re-sends by itself.
- The confirm dialog is story 08's `ConfirmReleaseSheet`, unchanged. Its buttons are 44px on touch screens and 40px with a mouse. The sheet's own controls keep story 07's sizes (36px with a mouse, 44px on touch).

**Merge with story 10 (eb5209d3).**

- The release page has one activity region: `ReleaseOwnerTools` takes the desk's arrivals through
  `useDeskArrivals`, and also speaks a failed read of an earlier version.
- Desk returned rows are filtered by `useCanWrite`.
- The wire's `ReturnedRow` drops its link after EndEx.
- Each "Load their version" keeps its own unsent list, measured from where that round started.
- The ended text is said once: by the composer's region, or by focus moving to the notice.

## Gate 1 fold (12/22)

- **After EndEx** (`useCanWrite`): no "Update this release", "New release", scheduled-row or preview "Open the release sheet", or desk returned row. Opening a revise or compose address says the exercise has ended. A sheet already open keeps its text (read-only, selectable), shows and announces "The exercise has ended. This can't be sent now.", disables sending and writes no autosave. A revise send that raced EndEx shows the shell's ended wording. A publish send that raced it says the exercise has ended too, and a publish confirm open at EndEx sends nothing.
- A 409 at the same version on a still-published release is worded as a hold, not as a colleague's edit.
- The confirm's "Updated" time follows the scenario clock while the dialog is open. "Release updated" is announced once per arrival. A failed background re-read keeps the open sheet.

## Cold review fold (12/22, after story 10 `b790a3d4`)

- A conflict's two lists are both measured from the version the author started from; images and
  descriptions are listed too.
- EndEx: the leave prompt speaks of unsaved changes; a publish, schedule or unschedule confirm that
  was already open sends nothing; focus moves to the ended notice; a raced 403 says the exercise has
  ended. The notice is spoken by the composer's one activity region.
- A 408 re-reads the release; a note alone holds in-app navigation; a conflict says only "Nothing has
  been overwritten."; the desk speaks its arrivals on the revise page too.

## Follow-ups
- The update link is offered for any published release on a newsroom the person releases for. A release with no author view (for example one filed from the console) opens the not-found state.
- Mock: the Harbor Point public release has no author copy, so updating it on the mock shows the not-found state.
- The revise sheet's date beside "For immediate release" is today's scenario date, not the original publication date.
- A revision of an approval-required org's release goes out without approval (approval of revisions is out of scope here).
- Not looked at in a browser (360px layout, contrast, screen reader).
- The compose publish panel could use the shell's ended wording for a 403 that raced EndEx.

## Server implementation notes

### Backend read for "Previous versions" (branch `claude/press-11-revisions-read`, on story 05 c2c07c82)

Story 05's author DTO had no reviser and no way to read earlier wording. This backend addition supplies both for the
"Previous versions" AC. The full contract is in story 05's **Contracts** section.

- **Reviser.** Each `ReleaseAuthorDto.revisions[]` entry is now a `ReleaseRevisionDto`, which adds
  `revisedBy: { displayName } | null` to the FC-3 fields.
  - The value is the display name of the reviser's participant account, the same rule as `lastEditedBy`.
  - It is null when a staff member or controller revised (for example a staff `correction`). Render a neutral label for null, such as "the
    newsroom", and never anything staff-shaped.
- **Earlier wording.** `GET /api/press/releases/{id}/revisions/{number}` returns a `ReleaseRevisionVersionDto`:
  `{ number, kind, scenarioTime, note, revisedBy, headline, bodyHtml, contact, document }`.
  - The sheet fields are the wording revision `number` **replaced** (the wording each visible revision replaced). The
    current release is the latest version.
  - The list can be built straight from `revisions[]`. Entry N reads "before the update of {scenarioTime} by
    {revisedBy}", with the note, and opens `…/revisions/N`.
  - `bodyHtml` is sanitized on the server. Render it only through `SanitizedBody`.
  - Only org members can read it. Everyone else gets a bare 404, so the UI should treat a 404 as "not available", not
    as an error to retry.
- **Public.** Public reads are unchanged: the FC-3 marker only, with no reviser and no earlier versions.
- **Frontend contract.**
  - Types: `ReleaseRevisionDto` and `ReleaseRevisionVersionDto` in `features/press/contract/types.ts`.
  - Guards: `isReleaseRevisionDto` and `isReleaseRevisionVersionDto`.
  - Both are pinned in `pressWireContract.json`.
- **Follow-up (not built, needs its own story; a Q-E5-4 decision):** `lastEditedBy` is the human behind the latest
  revision of ANY kind. A staff `silent_rewrite` therefore turns it null (a staff human has no participant account) while
  no visible revision explains the change. Basing it on the latest non-silent revision would change Q-E5-4's rule, so the
  behaviour is unchanged here (Gate-1 S-2).
- **Not in the version:** a previous version's `document` is metadata only (`mediaId`, `fileName`, `sizeBytes`) with
  no signed URL, so the UI can show the file name and size but cannot link to or download that earlier file.
- **Not in the version (by scope):** the dateline and images. Only the four sheet fields the AC names (headline, body,
  contact, attachment) are returned.

Tests: `ReleaseRevisionReadTests` (in-memory, real funnel), `ReleaseRevisionEndpointsSqlTests` (Docker, real `Program`),
`PressCompositionRootWiringTests.ProgramCs_TheRevisionRead_IsAnAuthorRead_WithNoRateLimit` and
`ProgramCs_MapsThePressRoutes_Once`, `PressContractParityTests` (the two new shapes and
`RevisionShapes_CarryNoHumanIdWallClockOrPersona`), and `pressWireContract.test.ts` / `guards.test.ts`.
