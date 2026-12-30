# Story: Approval gate participant UI

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Progress (built on mocks; see Implementation notes)
**Requirements:** PRS-021  ·  **Design decisions:** D4-007, D4-002, C-1  ·  **Issue:** #746
**Stack:** frontend  ·  **World:** participant ("participant paper", not staff chrome)  ·  **Wave:** 5  ·  **Effort:** M

## Context
The approval chain is itself evaluated, so the gate lives where the PIO and the JIC lead live: in the wire's letterhead world. A pending list, a draft-diff, an approve confirm chip, a return that
**requires a note**, and a "RETURNED FOR REVISION" banner back in the author's composer. A controller playing the approver uses this same participant view (C-1) — it is never staff console chrome.

## Acceptance Criteria
- [x] **Inbox.** Given the signed-in human is a routed approver, then "Approvals (n)" appears in the Wire Room header (wire-internal badge, no platform push, D4-007 #3) and lists pending releases with org, headline, author display name, and "waiting 12m" in scenario time; non-approvers see no affordance.
- [x] **Draft-diff review (D4-007).** Given a pending release, then the review shows the release on its letterhead with changes since the last version the approver saw: removed text struck through and added text shaded **with +/− markers and text labels** (not color-only), headline/contact changes called out, and the attachment's file name and size with an "attachment replaced" note when it changed (no inline PDF preview in December).
- [x] **Approve = one confirm.** Given the review, when "Approve & release" is chosen, then one confirm chip states org, headline and timing (now, or the author's embargo time); confirming releases it and the inbox updates live; Escape cancels with nothing sent.
- [x] **Return requires a note (D4-007).** Given "Return for revision", then the note field is required (button disabled and reason announced until non-empty after trim), one confirm follows, and on confirm the release leaves the inbox.
- [x] **Author sees the return.** Given a returned release, then the author's composer shows a "RETURNED FOR REVISION" banner (the `returnedBanner` slot of story 07) with the approver's name, scenario time and note; it stays until the author resubmits; the wire row for the author shows the same state.
- [x] **Cancel-embargo trace (D4-002).** Given an embargo was cancelled, then approvers see an audit line in the review/inbox ("Embargo cancelled by J. Alvarez, 14:05"); the author's org sees the same trace.
- [x] **Controller as approver (C-1).** Given a controller previewing as the participant role, then they get the identical view and their action is recorded as a controller approval; no COBRA control is rendered in this surface. *(UI half; recording per 06.)*
- [x] **Accessibility (NFR-001, #680).** Inbox and diff are keyboard-operable; new-pending arrivals announced in a polite live region; diff semantics exposed via `<ins>`/`<del>` plus visible labels; dialogs focus-trapped; axe clean.
- [x] **Mobile-first, two worlds.** Review fits 360px (diff stacks), wire-room skin only, no COBRA/default MUI look.
- [x] **No leak (XC-002).** The UI renders only fields in the approval DTO; approver-only wall-clock data is never displayed.
- [x] **Author told of a refused schedule (follow-up, 2026-12-30).** Given a scheduled release the publish funnel refused at its due time, then the author's composer shows "Not published as scheduled" with the due scenario time only (never the reason), in the returned-banner pattern with no second live region (#1043). It stays through plain edits and goes once the author reschedules, publishes or resubmits for approval. *(Backend: story 06 `ReleaseAuthorDto.scheduleRefused`.)*
- [x] **Approver downloads the PDF (follow-up, 2026-12-30).** Given a pending release with a PDF, then the review links "Download PDF: name (size)" to its signed URL, in a new tab, named by its visible text (WCAG 2.5.3). With no media entry or an unsafe URL it falls back to "Attachment: name (size)". Only the routed approver gets the URL.

## Out of Scope
Backend (06); staff settings UI (14); multi-stage chains; notifications beyond the wire; approving revisions to published releases.

## Technical Notes
Files: `features/press/approval/**` (`ApprovalInbox`, `ApprovalReview`, `DraftDiff`, `ReturnedBanner`, `useApprovals`). Mock-first against PC-3 approvals routes; polling plus `useChannelStream` hint if available.

## Dependencies
Story 06 (mock until live); 07 (banner slot); foundation F13, F14. Can run with 08, 09, 11, 12, 13, 14.

## Tests
RTL for inbox/diff/approve/return validation; banner round-trip with composer mock; axe; two-worlds import lint.

## Implementation notes (frontend, 2026-12-22)

Stacked on story 08 (PR #993). Code: `features/press/approval/**`, mock `features/press/mocks/approvalMock.ts`,
routes `/press/approvals` and `/press/approvals/:releaseId`. `approvals` is now a reserved newsroom slug, like `compose`.

- **Desk strip.** `PressChannel` mounts `ApprovalsDesk` above every press page: the "Approvals (n)" badge, the author's
  returned releases, and a polite arrival announcer that speaks through the page's own region where it has one. The inbox and an open
  review poll every 15 s, the desk strip every 45 s (approvals send no stream frame); polling stops on 401/403/404, and
  a non-approver is asked only every 5 minutes (and on mount and window focus). After moving between press pages the badge
  can show a count up to 45 s old; the approver's own decisions refresh it at once.
- **Composer.** `returnedBanner` holds `ReturnedBanner`; a new `wireRecord` slot under the sheet holds the trail and
  follows a decision made while the sheet is open. `returnedBannerOnDraft` keeps the banner after the first saved edit
  clears `returnNote`, until the release is resubmitted.
- **Story 06 contract (head 89ad2c84).** Approve sends the reviewed `version`. A release, requested timing or social post
  that changes under the approver (poll or 409) hides the decisions until it is acknowledged. `contentChanged` hides
  Approve and keeps Return, with the diff against this request's own submission (`baseline.outcome: "pending"`). The
  review shows the requested timing, the exact social post as plain text (also in the approve confirm) and the org
  letterhead. `isApprover` decides the badge, so an idle approver sees "Approvals (0)". The named approve 409s, including
  losing a race to another decision, are shown in the server's words and the review is re-read. Participant `closed`
  (bypass or lapse) reads "Approval request closed". The author's pending panel states the social post and its text from
  the record, so it survives a reload; a publish that differs from what was approved is a 202 and reads "Pending
  approval".
- **Cold re-review folds.** The author's sheet re-reads on each poll until it has caught up with a decision. An approved release still
  reading as a draft after 3 polls shows "Waiting for it to publish" and is read every 30 s for about 5 minutes; only then
  is it "not released". A confirm re-reads the request
  first and sends nothing if the request, its timing, post or content moved; approve and return carry `approvalId` (story 06 `bddbb790`;
  its 409 is shown as sent and the new request must be acknowledged). The
  "changed while you were reviewing" panel names formatting, link, image and alt-text changes. A decision made elsewhere
  is announced and focused. Desk arrivals are spoken in the page's own activity region (composer and review); the
  composer's `autosave-live` region is story 07's and stays separate.
- **With story 09 (merged).** On the wire the "Approvals (n)" badge is in the Wire Room header and the author's returned
  releases are rows above the public list. Newsroom, release and composer pages keep the desk strip, which carries both.
  On the wire and newsrooms, new requests are
  announced in the release list's region. A returned row follows the server state, so it goes on the first saved
  edit while the composer's banner stays.
- **C-1.** The view branches on no role. That a controller's decision is recorded as a controller approval is story 06.

### Follow-ups
- ~~The author is not told when a release is refused at publish time.~~ **Done 2026-12-30** (AC "Author told of a refused
  schedule"): `composer/sheet/ScheduleRefusedNotice.test.tsx`; backend tests in story 06's Tests ("Story 10 follow-ups").
  Still open:
  - No wire or list marker for a refused draft: the notice is in the composer only (a marker needs the draft list to carry it).
  - An open composer does not refetch, so a refusal that lands while it is open shows on the next read (reopen or reload).
  - The server's telemetry read has no index on event type (`TelemetryEvents` is indexed on `ExerciseId` only); it runs only
    for a release with an approval trail. The clean fix, a filtered index, is a schema change.
- ~~The approver cannot download the attached PDF.~~ **Done 2026-12-30** (AC "Approver downloads the PDF"):
  `approval/approval.test.tsx` "the PDF on the review (the approver can download it)"; access in story 06's Tests.
- The pending panel names the account from the org's current pairing; the record carries the post's text, not the handle.
- **Backend.** The server should reserve the `approvals` newsroom slug, together with the existing follow-up to reserve
  `compose` (the client links neither).
- Browser pass: to be done by the orchestrator. Screen-reader pass: pending. Checks so far are jsdom axe and
  stylesheet text.
