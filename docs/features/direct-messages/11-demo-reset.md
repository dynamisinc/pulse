# Story: Demo reset archives direct messages

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-060, XC-010   ·  **Design decisions:** none   ·  **Issue:** —
**Release scope:** Demo core (Wave 2)

## Context
`scripts/uat/Clear-DemoContent.ps1` archives posts and other content between rehearsals. It does not know
the new DM tables, so rehearsal messages would still be in inboxes on demo day. Operations tooling.

## Acceptance Criteria
- [x] Given rehearsal DMs, when the demo content is cleared, then those messages no longer appear to
      participants and are soft-deleted, not removed (XC-010). *Story 01's reads go through the central
      soft-delete filter.*
- [ ] ... and they no longer appear to staff. *Covered by the same central filter; to be verified with
      story 03, which is not built yet.*
- [x] Only the target exercise's messages are touched (COR-001).
- [x] `-WhatIf` reports the count and changes nothing; restoring from the manifest brings them back.
      *Verified against a mock (the Pester suite). The real-SQL round trip below (Tests) must still be run and
      recorded here before the story is Complete.*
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
`scripts/uat/Clear-DemoContent.Tests.ps1` additions (a fourth `Describe`; no database, the SQL is pinned against a
mock).

**Manual check before the demo (AC 3), not yet run.** One round trip on a scratch copy of the database (with the
DirectMessages migration applied), using `-ConnectionString`:
1. Have a few DMs in the exercise, and remove one of them in the app (story 10's removal, or by hand: set its
   `DeletedAt`), so it is archived before the clear with a different stamp.
2. `Clear-DemoContent.ps1 -WhatIf`: the direct-message count matches the live messages; nothing changes.
3. `Clear-DemoContent.ps1`: the messages are archived; the participant Messages list no longer shows those
   conversations.
4. `Clear-DemoContent.ps1 -RestoreManifest <that manifest>`: the cleared messages come back in place, and the
   message removed in step 1 **stays removed** (the restore matches only the clear's own stamp).
