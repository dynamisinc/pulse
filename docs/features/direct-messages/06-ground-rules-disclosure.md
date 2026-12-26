# Story: Ground-rules disclosure for DM observability

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-062, NFR-007   ·  **Design decisions:** none   ·  **Issue:** —
**Release scope:** Demo core (Wave 1)

## Context
Participants are told that observability covers the whole environment (SOC-062, NFR-007). No general
ground-rules text exists today (only the Press Room's drafting disclosure). DMs must not ship without it
(OD-5). Participant world component plus a guide page.

## Acceptance Criteria

- [x] Given a participant on Messages, a standing line says exercise staff can see direct messages. It is
      visible text (not a tooltip or dismissible dialog), in the brand skin, readable by screen readers.
  *Tests:* [DmDisclosure.test](../../../src/frontend/src/features/social/messages/DmDisclosure.test.tsx), [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("two panes", "phone").
- [x] The wording gives no sign of who is watching or whether anyone is watching now (XC-002).
  *Test:* [DmDisclosure.test](../../../src/frontend/src/features/social/messages/DmDisclosure.test.tsx) ("gives no sign of who is watching").
- [x] The product ships ground-rules boilerplate (`docs/guide/ground-rules.md`) that facilitators can hand
      out, covering DM visibility, activity capture and records retention.
  *Page:* [ground-rules.md](../../guide/ground-rules.md) (documentation, no test).
- [ ] The default wording is approved by the product owner before merge.
  *Pending:* product-owner approval of `DM_DISCLOSURE_TEXT`.
- [x] WCAG 2.1 AA contrast; no COBRA or default MUI look.
  *Tests:* [DmDisclosure.test](../../../src/frontend/src/features/social/messages/DmDisclosure.test.tsx) ("WCAG AA contrast", "participant world").

## Out of Scope
Per-exercise editable text, an acceptance click at sign-in, a retention setting or purge tool.

## Technical Notes
`features/social/messages/DmDisclosure.tsx` with its CSS Module; story 04 places it.

## Dependencies
None.

## Tests
`DmDisclosure.test.tsx` (text present, not dismissible, two-worlds guard).

## Pending
- Product-owner approval of the default wording.
