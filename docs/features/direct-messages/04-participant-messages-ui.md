# Story: Messages page (participant)

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-060, SOC-061 (NFR-001, NFR-002, NFR-004, COR-015, COR-053)   ·  **Design decisions:** D1-011, D1-005   ·  **Issue:** —
**Release scope:** Demo core (Wave 2)

## Context
The participant face of DMs: D1 §7, a conversation list beside a chat, own messages accent-styled.
Participant world, social brand skin, mobile first.

## Acceptance Criteria

- [x] Given a persona-bound participant with DMs on, then Messages appears in the nav rail and bottom bar;
      `/messages` shows the two panes on wide screens, and list then thread (with Back) on a phone.
  *Tests:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("two panes", "phone"), [NavRail.test](../../../src/frontend/src/features/social/layout/NavRail.test.tsx), [BottomTabBar.test](../../../src/frontend/src/features/social/layout/BottomTabBar.test.tsx).
- [x] They can start a conversation from another profile's Message button, send with Enter or a Send
      button, and see the message at once. A failed send (network, 5xx, 408, 429) stays visible with
      Retry and does not duplicate. A refused send (any other 4xx, paused, ended) has no Retry, puts the
      text back in the composer and can be discarded.
  *Tests:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("sending", "refusals"), [dmOutbox.test](../../../src/frontend/src/features/social/messages/dmOutbox.test.ts). After the exercise ends there is no composer, so no text to put back and no Discard.
- [x] New messages arrive without reload (poll: open thread about 4 s, list about 10 s, paused when the tab
      is hidden). The nav item shows the unread count as text and in its accessible name; opening a thread
      clears it.
  *Tests:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("stops polling while the tab is hidden", "shows unread as text").
- [x] Burst (NFR-002): many messages do not move the reading position when the user has scrolled up; a
      "New messages" control appears instead.
  *Tests:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("holds the reading position"), [dmData.test](../../../src/frontend/src/features/social/messages/dmData.test.ts).
- [ ] Accessibility (NFR-001): WCAG 2.1 AA, keyboard-operable, incoming messages announced through a polite
      live region (batched, not one per message in a burst), unread never colour alone, touch targets 44px.
  *Partly covered:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("announces through one polite region", "character count"), [useIncomingAnnouncements.test](../../../src/frontend/src/features/social/messages/useIncomingAnnouncements.test.ts). No accessibility audit (axe, keyboard, screen reader) or 44px test yet.
- [x] Observer, read-only, preview and kiosk sessions have no Messages item, no Message button and no
      composer; the route sends them Home (D1-011: absent, not disabled).
  *Tests:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("absent, not disabled").
- [x] Bodies render as plain text (NFR-004), times are scenario time (COR-053), nothing reads as an
      enterprise app (D0 §2, no COBRA or default MUI), and the story 06 disclosure is always on screen.
  *Tests:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("keeps script and markup inert", "shows scenario times", disclosure in "two panes" and "phone"), [twoWorldsSeparation.test](../../../src/frontend/src/features/staffShell/twoWorldsSeparation.test.ts).
- [x] With DMs switched off on the server (404), no DM entry point renders. Participant guide updated.
  *Tests:* [MessagesPage.test](../../../src/frontend/src/features/social/messages/MessagesPage.test.tsx) ("switched off"). Guide: [participant-guide.md](../../guide/participant-guide.md).

## Out of Scope
Media, typing indicators, read receipts, reactions, message search, group DMs, push (07), notification
center rows (08), org account switcher (09).

## Technical Notes
`src/frontend/src/features/social/messages/`. Mock behind `USE_MOCK_DATA`, seeded with D1's Newsline 7
verification exchange. React Query polling against story 01's contract. MUI 9 is not used here (CSS
Modules). The bottom bar goes from five cells to six (60px each at 360px).

## Dependencies
Story 01 (contract; can start on mock), story 06 (disclosure component).

## Tests
`features/social/messages/*.test.tsx`: two-pane and phone layouts, send and retry, unread badge, observer
absent, switch off absent, live region, scroll hold, script text stays inert. Plus a live two-browser check.

## Pending
- Live two-browser check (needs story 01).
- Accessibility audit for the open criterion above.

## Notes
- New direct messages are announced only on `/messages`. Announcing them elsewhere comes with stories 07
  and 08; until then the nav item's unread count is the off-page signal.
