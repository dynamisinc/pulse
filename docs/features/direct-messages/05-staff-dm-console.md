# Story: Direct messages page (staff console)

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-062, SOC-061 (CTL-001, CTL-003, CTL-033, COR-013, NFR-001)   ·  **Design decisions:** none   ·  **Issue:** —
**Release scope:** Demo core (Wave 3)

## Context
Where staff see DMs and where controllers answer those sent to personas, or open one as a persona. Staff
world, COBRA, `/staff/messages`.

## Acceptance Criteria
- [x] Given a controller or evaluator, the page lists conversations with "Needs reply" first and a persona
      filter, and shows each message with its origin line and scenario time, refreshing by itself.
- [x] A controller can reply as the persona in the thread, or start a new DM by picking a sender persona
      and a recipient; persona voice notes are visible while writing (CTL-003).
- [x] An evaluator sees the same page with no composer and no "New message" control (CTL-033: absent).
- [x] The composer is not offered for a thread side held by a participant.
- [x] Keyboard-operable, "Needs reply" shown with text and icon, not colour alone (NFR-001). No participant
      skin is used.
- [x] The page is listed only when direct messages are offered; controller guide updated.

## Out of Scope
A console toolstrip flyout or badge (follow-up); takedown and export (10); watchlist columns (CTL-031).

## Technical Notes
`src/frontend/src/features/controller/directMessages/`. Reuse `useCanControl()`, the persona picker and the
persona context panel. One entry in `staffRouteRegistry.tsx`. Mock behind `USE_MOCK_DATA`.

## Dependencies
Stories 02 and 03.

## Tests
`features/controller/directMessages/*.test.tsx`: needs-reply order, controller reply, evaluator has no
composer, hidden when not offered; `staffRouteRegistry.test.tsx` updated.
