# Story: DM entries in the notification center

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** SOC-070, SOC-071   ·  **Design decisions:** D1-005   ·  **Issue:** —
**Release scope:** Later

## Context
SOC-070 lists DMs among notifications. The demo core shows unread on the Messages nav item only.

## Acceptance Criteria
- [ ] An unread DM adds one row per conversation in Notifications that opens the thread.
- [ ] Under a storm rows aggregate (SOC-071) and the live region stays polite.
- [ ] Rows exist only for the viewer's own conversations and never show origin (XC-002, COR-001).
- [ ] The bell count and the Messages count do not double-count one message.

## Out of Scope
Browser or operating-system push notifications.

## Technical Notes
Notifications are derived on the client today (`features/social/notifications/`); DMs become a second source.

## Dependencies
Story 04.

## Tests
`notificationModel.test.ts` additions.
