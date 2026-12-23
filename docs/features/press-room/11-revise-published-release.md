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
- [ ] **Visible marker, preserved history.** _(Partly met: see "Contract gap".)_ Given a revision, then the release page shows "Updated {scenario time}" with the note (story 09) and the author/org members can open "Previous versions" listing each prior version with scenario time and who revised (display name); the public sees only the marker.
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

**Where it lives.** `features/press/composer/revise/**`. Shared edits are additive: `ReleaseComposer` (`mode="revise"`), `ReleaseSheet` (`datelineLocked`), `routeTable.ts`, `routes.tsx`, `release/ReleaseContainer.tsx`, `wire/ReleaseRow.tsx`, and the mocks (`pressMock.ts`, `pressPublicMock.ts`, new `revisedPublic.ts`). The story 08 publish panel is unchanged.

**Route.** `/press/compose/{id}/revise`, separate from the draft sheet so that publishing never turns the open sheet into revise mode.

**Server.** Story 05 (`origin/claude/press-05-publish-api` at `c2c07c82`, not merged) ships `POST /api/press/releases/{id}/revise` `{ kind?, note?, fields }`, answering `ReleaseActionResultDto`, or 409 with the release in `item`. The client never sends `kind`. The release is read from story 04's `GET /api/press/releases/{id}`. Only the mock has been exercised; nothing has run against a live server.

**Contract gap (blocks part of "Visible marker, preserved history").** Story 05 ships no revisions route. `ReleaseAuthorDto.revisions[]` is `{ number, kind, scenarioTime, note }`, and `lastEditedBy` names only the latest editor. So "Previous versions" lists the first publication and each revision with scenario time and note, names the latest editor only, and says earlier wording cannot be opened. The funnel keeps the snapshots server-side (story 05 AC "Revise own"). To finish the AC, the server needs an org-only read such as each prior version's headline, body, contact, attachment, scenario time and reviser display name (shape not designed here).

**Decisions and deviations.**
- The dateline is read-only in revise mode: the AC names headline, body, attachment, contact and note. Images stay editable, as attachments.
- A note alone cannot be posted: something on the sheet has to change.
- "Previous versions" shows only once there is a revision.
- A 409 shows the colleague's changes (`DraftDiff`); "Load their version" replaces the sheet and keeps the unsent changes listed below it. They are not merged, and an unsent new attachment or image has to be added again.
- A failure that may have committed (500, dropped connection) re-reads the release before saying anything, and never re-sends by itself.
- The confirm dialog is story 08's `ConfirmReleaseSheet`, unchanged. Its buttons are 44px on touch screens and 40px with a mouse. The sheet's own controls keep story 07's sizes (36px with a mouse, 44px on touch).

**Merge with story 09.** Story 10's desk is already silent on the wire, newsroom and release pages, so only story 09's announcer speaks there. Three story 09 tests now count only the `state=scheduled` reads.

## Gate 1 fold (12/22)

- **After EndEx / read-only session** (`useCanWrite`): no "Update this release", no "New release", and the revise and compose addresses show the read-only state. A sheet open when EndEx lands is replaced by that state, so unsent text on it is gone (nothing could be posted). A 403 that lands while the exercise has ended is worded as such.
- A 409 at the same version on a still-published release is worded as a hold, not as a colleague's edit.
- The confirm's "Updated" time follows the scenario clock while the dialog is open. "Release updated" is announced once per arrival. A failed background re-read keeps the open sheet.

## Follow-ups
- Server: the org-only prior-versions read above; then add the wording and per-version names to "Previous versions".
- The update link is offered for any published release on a newsroom the person releases for. A release with no author view (for example one filed from the console) opens the not-found state.
- Mock: the Harbor Point public release has no author copy, so updating it on the mock shows the not-found state.
- The revise sheet's date beside "For immediate release" is today's scenario date, not the original publication date.
- A revision of an approval-required org's release goes out without approval (approval of revisions is out of scope here).
- Not looked at in a browser (360px layout, contrast, screen reader).
- The read-only state's wording is about not being a press officer, which reads oddly to a press officer after EndEx.
- Other routes into the compose sheet (the author's scheduled row and preview, the desk's returned rows) still show after EndEx; they now open the read-only state.
