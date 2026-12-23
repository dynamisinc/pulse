# Story: Approval gate participant UI

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Progress (built on mocks; see Implementation notes)
**Requirements:** PRS-021  ·  **Design decisions:** D4-007, D4-002, C-1  ·  **Issue:** #746
**Stack:** frontend  ·  **World:** participant ("participant paper", not staff chrome)  ·  **Wave:** 5  ·  **Effort:** M

## Context
The approval chain is itself evaluated, so the gate lives where the PIO and the JIC lead live: in the wire's letterhead world. A pending list, a draft-diff, an approve confirm chip, a return that
**requires a note**, and a "RETURNED FOR REVISION" banner back in the author's composer. A controller playing the approver uses this same participant view (C-1) — it is never staff console chrome.

## Acceptance Criteria
- [ ] **Inbox.** Given the signed-in human is a routed approver, then "Approvals (n)" appears in the Wire Room header (wire-internal badge, no platform push, D4-007 #3) and lists pending releases with org, headline, author display name, and "waiting 12m" in scenario time; non-approvers see no affordance.
- [x] **Draft-diff review (D4-007).** Given a pending release, then the review shows the release on its letterhead with changes since the last version the approver saw: removed text struck through and added text shaded **with +/− markers and text labels** (not color-only), headline/contact changes called out, and the attachment's file name and size with an "attachment replaced" note when it changed (no inline PDF preview in December).
- [x] **Approve = one confirm.** Given the review, when "Approve & release" is chosen, then one confirm chip states org, headline and timing (now, or the author's embargo time); confirming releases it and the inbox updates live; Escape cancels with nothing sent.
- [x] **Return requires a note (D4-007).** Given "Return for revision", then the note field is required (button disabled and reason announced until non-empty after trim), one confirm follows, and on confirm the release leaves the inbox.
- [ ] **Author sees the return.** Given a returned release, then the author's composer shows a "RETURNED FOR REVISION" banner (the `returnedBanner` slot of story 07) with the approver's name, scenario time and note; it stays until the author resubmits; the wire row for the author shows the same state.
- [x] **Cancel-embargo trace (D4-002).** Given an embargo was cancelled, then approvers see an audit line in the review/inbox ("Embargo cancelled by J. Alvarez, 14:05"); the author's org sees the same trace.
- [x] **Controller as approver (C-1).** Given a controller previewing as the participant role, then they get the identical view and their action is recorded as a controller approval; no COBRA control is rendered in this surface. *(UI half; recording per 06.)*
- [x] **Accessibility (NFR-001, #680).** Inbox and diff are keyboard-operable; new-pending arrivals announced in a polite live region; diff semantics exposed via `<ins>`/`<del>` plus visible labels; dialogs focus-trapped; axe clean.
- [x] **Mobile-first, two worlds.** Review fits 360px (diff stacks), wire-room skin only, no COBRA/default MUI look.
- [x] **No leak (XC-002).** The UI renders only fields in the approval DTO; approver-only wall-clock data is never displayed.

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
  returned releases, and (on the composer and approval pages only) a polite arrival announcer. The inbox and an open
  review poll every 15 s, the desk strip every 45 s (approvals send no stream frame); polling stops on 401/403/404.
- **Composer.** `returnedBanner` holds `ReturnedBanner`; a new `wireRecord` slot under the sheet holds the trail and
  follows a decision made while the sheet is open. `returnedBannerOnDraft` keeps the banner after the first saved edit
  clears `returnNote`, until the release is resubmitted.
- **Story 06 gate 1 (head 7314f8e6).** Approve sends the reviewed `version`. A release that changes under the approver
  (poll or 409) shows what changed and hides the decisions until it is acknowledged. The named approve refusals (content
  changed, unreadable timing, approved but not published) are shown in the server's words, with a reload offered on
  content changed. Participant `closed` reads "Approval request closed". A publish 409 "waiting for approval" is shown as
  such and the panel goes to Pending approval.
- **C-1.** The view branches on no role. That a controller's decision is recorded as a controller approval is story 06.

### Not ticked
- **Inbox.** Built, with one limit: the 06 inbox answers the same empty body for a non-approver and for an approver
  with nothing waiting, so the badge shows only when something is waiting or there is a cancel notice ("Approvals (0)"
  is never shown to an idle approver).
- **Author sees the return / wire row.** The banner is done. The author's "wire row" is a row on the desk strip, not in
  story 09's list, and it follows the server state, so it goes on the first saved edit while the banner stays.

### Follow-ups and contract gaps (story 06)
- No `isApprover` on the inbox (above).
- The author cannot read the requested cross-post after a reload (`audit.timing` has no `crossPost`, and a hold does not
  write `payload.crossPost`): the pending panel then states the timing only.
- Nothing tells the author that a scheduled release was refused by the runner; it is just a draft again.
- On "content changed", the review diff compares with an earlier request, not with what was submitted this time, so an
  edit made before the approver opened the review is not marked.
- The review DTO has no letterhead logo or address: the paper shows the org name.
- The attachment is name and size only; the approver cannot open it. Decide whether to add a download link.
- **After 09 merges (reconciliation).** Move the "Approvals (n)" badge into the Wire Room header; put the author's returned
  row into 09's list; add 09's release page to the desk announcer's allow-list in `PressChannel` (its wire and newsroom
  lists keep their own announcer, so the desk stays silent there).
- **Backend.** The server should reserve the `approvals` newsroom slug, together with the existing follow-up to reserve
  `compose`.
- Browser pass: to be done by the orchestrator. Screen-reader pass: pending. Checks so far are jsdom axe and
  stylesheet text.

