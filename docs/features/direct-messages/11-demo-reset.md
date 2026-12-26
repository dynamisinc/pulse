# Story: Demo reset archives direct messages

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-060, XC-010   ·  **Design decisions:** none   ·  **Issue:** —
**Release scope:** Demo core (Wave 2)

## Context
`scripts/uat/Clear-DemoContent.ps1` archives posts and other content between rehearsals. It does not know
the new DM tables, so rehearsal messages would still be in inboxes on demo day. Operations tooling.

## Acceptance Criteria
- [x] Given rehearsal DMs, when the demo content is cleared, then those messages no longer appear to
      participants or staff and are soft-deleted, not removed (XC-010).
- [x] Only the target exercise's messages are touched (COR-001).
- [x] `-WhatIf` reports the count and changes nothing; restoring from the manifest brings them back.
- [ ] A conversation with no remaining messages does not show in either list. *Participant list: holds
      (story 01's `DmReadService.ListConversationsAsync` skips a conversation with no live message). Staff list:
      story 03, not built yet; it must apply the same rule.*

## Out of Scope
Any product UI for bulk deletion.

## Technical Notes
Script and its Pester tests only. The empty-conversation rule is story 01's and 03's query behavior.

**What is soft-deleted.** Only `DmMessages`: it is the one DM entity that is `ISoftDeletable` (it alone has
`DeletedAt`). The clear sets `DeletedAt` to the run's archive stamp on the exercise's live messages created
(wall clock) before `-Before`, as the app's own removal does (no `Version` column to bump). `DmConversations` and
`DmReadStates` have no `DeletedAt` and are left alone: soft-deleting them would need a migration, and hiding the
messages is enough because the lists drop a conversation with no live message. A kept conversation row and read
marker are harmless: a message is numbered from `LastSequence` and the `(ConversationId, Sequence)` index covers
archived rows, so the show's next message comes after the archived ones, the unread count (counterpart messages
above the marker) stays right, and a restore puts the archived ones back in place without a clash.

## Dependencies
Story 01 (table names).

## Tests
`scripts/uat/Clear-DemoContent.Tests.ps1` additions.
