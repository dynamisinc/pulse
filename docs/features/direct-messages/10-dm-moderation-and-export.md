# Story: DM takedown and after-action export

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** SOC-062, XC-010 (CTL-025, EVL-001)   ·  **Design decisions:** none   ·  **Issue:** —
**Release scope:** Later

## Context
Staff need to remove an inappropriate message during conduct and to take DMs into the after-action review.

## Acceptance Criteria
- [ ] A controller can remove a message: participants see a "message unavailable" tombstone; the row is
      retained (XC-010) and the action is logged.
- [ ] Controllers and evaluators can export the exercise's DMs with personas, acting humans, origin and
      both times; participants cannot reach the export.
- [ ] Removal and export are exercise-scoped; another exercise's message is 404 (COR-001).

## Out of Scope
Retention schedules and purge-on-request (NFR-007 org settings).

## Technical Notes
Backend plus the staff page; uses the soft-delete column story 01 creates.

## Dependencies
Stories 03, 05.

## Tests
`DmTakedownTests`, `DmExportTests`.
