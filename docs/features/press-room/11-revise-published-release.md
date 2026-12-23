# Story: Revise a published release (author side)

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Not Started
**Requirements:** PRS-005 (+ foundation Q6)  ·  **Design decisions:** D4-009 (scenario-time markers, COR-053)  ·  **Issue:** #747
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 5  ·  **Effort:** S

## Context
Releases can be updated after publish with a visible "Updated 14:32" marker and prior versions preserved. Participants can **revise their own release** (visible `update` only); **retract is staff-only** (Q6 default).
This story is the author-side surface; the verb is story 05.

## Acceptance Criteria
- [ ] **Entry point.** Given an org member views their published release (wire row or permalink), then "Update this release" opens the sheet in revise mode; non-members and non-PIO see no affordance; there is **no** retract/withdraw control anywhere in the participant UI.
- [ ] **Revise = one confirm.** Given edits to headline/body/attachment/contact and an optional note ("Corrected the shelter address"), then one confirm states that a public "Updated {scenario time}" marker will appear; confirming calls `revise` and the sheet closes to the updated page.
- [ ] **Visible marker, preserved history.** Given a revision, then the release page shows "Updated {scenario time}" with the note (story 09) and the author/org members can open "Previous versions" listing each prior version with scenario time and who revised (display name); the public sees only the marker.
- [ ] **No silent levers.** Participants cannot choose `correction` or `silent_rewrite`; the UI offers only the labelled "update".
- [ ] **Conflicts.** Given a stale version (a colleague revised meanwhile), then a non-destructive reload prompt shows the diff; nothing is overwritten.
- [ ] **Accessibility and mobile.** Dialog focus-trapped, keyboard-operable, announcements polite, ≥ 44px targets, works at 360px; axe clean.
- [ ] **Two worlds.** wire-room skin; no COBRA/default MUI look.

## Out of Scope
Retract/restore (staff, F07/F17), staff correction and quiet-rewrite levers, approval of revisions, diff UI for the public.

## Technical Notes
Files: `features/press/composer/revise/**`; reuses story 07's `<ReleaseComposer>` in a `mode="revise"` prop and story 10's `DraftDiff` if merged (else a simple before/after list).

## Dependencies
Stories 05 (mock until live), 07. Can run with 08, 09, 10, 12, 13, 14.

## Tests
RTL for entry visibility by role, confirm, conflict, no-retract assertion; axe.

## Implementation notes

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
