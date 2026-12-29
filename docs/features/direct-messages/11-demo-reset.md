# Story: Demo reset archives direct messages

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** SOC-060, XC-010   ·  **Design decisions:** none   ·  **Issue:** —
**Release scope:** Demo core (Wave 2)

## Context
`scripts/uat/Clear-DemoContent.ps1` archives posts and other content between rehearsals. It does not know
the new DM tables, so rehearsal messages would still be in inboxes on demo day. Operations tooling.

## Acceptance Criteria
- [ ] Given rehearsal DMs, when the demo content is cleared, then those messages no longer appear to
      participants or staff and are soft-deleted, not removed (XC-010).
- [ ] Only the target exercise's messages are touched (COR-001).
- [ ] `-WhatIf` reports the count and changes nothing; restoring from the manifest brings them back.
- [ ] A conversation with no remaining messages does not show in either list.

## Out of Scope
Any product UI for bulk deletion.

## Technical Notes
Script and its Pester tests only. The empty-conversation rule is story 01's and 03's query behavior.

## Dependencies
Story 01 (table names).

## Tests
`scripts/uat/Clear-DemoContent.Tests.ps1` additions.
