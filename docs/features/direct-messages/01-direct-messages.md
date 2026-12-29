# Story: 1:1 DMs: data model and participant API

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-060 (SOC-003, XC-002, XC-004, COR-001, COR-015, COR-053, NFR-004, NFR-009)   ·  **Design decisions:** none   ·  **Issue:** #114
**Release scope:** Demo core (Wave 1)

## Context
The base of F2.7: 1:1 direct messages between two accounts in one exercise ([epic](../../02-social-network.md),
[feature](feature.md)). Participant world (API only). Everything else in this feature reads or writes
through this story. **It adds an EF migration, so it needs product-owner sign-off before merge.**

A conversation is between two **personas**. A participant's identities are the personas their session may
act as: today exactly the one session-bound persona. Story 09 widens that set for org grants.

## Acceptance Criteria
- [ ] Given two personas in one exercise, when a participant sends `POST /api/dms/messages
      {recipientPersonaId, body, clientMessageId}`, then one conversation per persona pair is created or
      reused and the message is stored with a per-conversation sequence number. Sender persona, origin and
      acting human come from the session, never the body. A retry with the same `clientMessageId` stores
      nothing new.
- [ ] Isolation (COR-001): a recipient, conversation id or message from another exercise is answered 404
      (400 for a recipient in a send body) and nothing is written or emitted. An archived recipient gets
      the same 400 as an unknown or cross-exercise one, so the refusal reveals nothing.
- [ ] Per-conversation access: a session can list and read only conversations where one of its identities
      is a member. A non-member gets 404, the same answer as an unknown id. A read-only, observer (COR-015)
      or persona-less session gets 403 on every DM route; a staff session cannot send here.
- [ ] No participant DM response contains origin, acting human, wall-clock time, account id or any
      staff-only field (XC-002, SOC-003). Times are scenario time from the exercise clock (COR-053), and
      order is by sequence, not time (the clock can freeze or jump).
- [ ] Content security (NFR-004, NFR-009): the body is tag-stripped with `PostSanitizer`; empty after
      sanitizing or longer than 1,000 code points is 400; request size is capped; sends are rate limited
      per session.
- [ ] Each stored message emits exactly one server-side XC-004 `dm` event (channel `social`, actor
      persona plus acting human, origin, both times, conversation and recipient ids, **no body**) in the
      same save. `POST /api/telemetry` refuses a client-supplied `dm` event.
- [ ] A participant send is refused (409) while the exercise is paused or frozen, and the DM routes follow
      the lifecycle gate the post routes follow.
- [ ] With the server switch `DirectMessages:Enabled` off (the default), every DM route answers 404 for an
      eligible caller. Other callers get 401 or 403 first, as in the press room: identity is checked before
      the switch, so the 404 never tells an unauthenticated or ineligible caller anything.

## Out of Scope
Staff routes (02, 03); UI (04, 05); push delivery (07); media, link cards, edit or delete by
participants; group DMs; org-grant identities (09).

## Technical Notes
Backend, `src/Pulse.WebApi/Features/DirectMessages/` (new). Contract and data model are in
[implementation.md](implementation.md). This story also creates the empty staff mapping files that 02 and
03 fill, so neither edits `Program.cs`.

## Dependencies
None beyond shipped E1 (sessions, exercise scope, clock) and the post sanitizer. Product-owner sign-off
on the migration.

## Tests
`Pulse.WebApi.Tests/Features/DirectMessages/` (ACs numbered in order, AC-1 to AC-8). Real-SQL tests are
`[RequiresDockerFact]`; model-only ones are `[Fact]`.
- `DmSendTests.Send_CreatesOneConversationPerPair_WithSequence_AndServerSideAttribution (AC-1)`
- `DmSendTests.RetryWithTheSameClientMessageId_StoresNothingNew (AC-1)`
- `DmSendTests.RetryOfARemovedMessage_Is409_AndNeverReplaysTheBody (AC-1)`
- `DmSendTests.ASecondMember_ReusingTheFirstMembersKey_SendsANewMessage (AC-1)`
- `DmConcurrencyTests` and `DmConcurrencyRcsiTests` (the same suite on the default database and under
  READ_COMMITTED_SNAPSHOT, as Azure SQL runs): `ConcurrentSends_FromBothMembers_GetDistinctGapFreeSequences_InOneConversation`,
  `ConcurrentDoubleSubmits_IntoANewConversation_StoreOneMessage_AndLeaveNoGap`,
  `ConcurrentDoubleSubmits_IntoAnOpenConversation_StoreOneMessage_AndLeaveNoGap`,
  `ConcurrentRetriesOfARemovedMessage_AreAll409_AndLeaveNoGap` (AC-1), and
  `ConcurrentMarkReads_NeverMoveTheMarkerBackwards` (the read marker only moves forward)
- `DmIsolationTests.CrossExerciseRecipient_IsRefused_NothingWritten (AC-2)`
- `DmIsolationTests.ArchivedRecipient_IsRefusedExactlyLikeAnUnknownOrForeignOne_NothingWritten (AC-2)`
- `DmIsolationTests.CrossExerciseConversationRead_Returns404 (AC-2)`
- `DmIsolationTests.CrossExerciseConversationSend_Returns404 (AC-2)`: the conversation-id write is the read marker
- `DmAccessTests.NonMemberRead_Returns404 (AC-3)`
- `DmAccessTests.ReadOnlySession_Returns403 (AC-3)`
- `DmAccessTests.StaffSession_CannotSend (AC-3)`
- `DmAccessTests.PersonalessParticipantSession_Returns403_AndAnonymousIs401 (AC-3)`
- `DmWireShapeTests.ParticipantDto_HasNoOriginActingHumanOrWallClock (AC-4)`
- `DmModelTests.ParticipantDtoTypes_DeclareNoStaffOnlyField_AndPinEveryWireName (AC-4)`
- `DmSendTests.Messages_AreOrderedBySequence_NotTime_AndPage (AC-4)`
- `DmSendTests.Body_IsSanitized_AndAStoredScriptIsStripped (AC-5)`
- `DmSendTests.EmptyAfterSanitizing_OrTooLong_OrMissingFields_Is400_AndWritesNothing (AC-5)`
- `DmModelTests.WriteRoutes_AreRateLimitedPerSession_AndRequestSizeCapped (AC-5, AC-7)`
- `DmSendTests.Sends_AreRateLimitedPerSession (AC-5)`
- `DmSendTests.SpendingTheSendBurst_LeavesTheReadMarkerItsOwnBucket (AC-5)`
- `DmSendTests.EachStoredMessage_EmitsExactlyOneDmEvent_WithoutTheBody (AC-6)`
- `DmModelTests.Dm_IsAServerOwnedTelemetryType (AC-6)`
- `DmSendTests.ClientForgedDmEvent_IsRefused (AC-6)`
- `DmSendTests.ParticipantSend_WhilePaused_Is409_AndWritesNothing (AC-7)`
- `DmSendTests.DmRoutes_FollowTheLifecycleGate (AC-7)`
- `DmSendTests.WithTheSwitchOff_EveryDmRoute_Is404 (AC-8)`
- `DmModelTests.TheCommittedDefault_IsOff (AC-8)`
- `DmSendTests.List_ShowsCounterpartPreviewFromSelfAndUnread_AndReadClearsUnread` (list and read-marker contract)
- `DmSendTests.List_OrdersNewestFirst_WithEachRowsLastMessageAndUnreadCount` (list order, last message, unread)
- `DmSendTests.AConversationWithNoLiveMessage_IsNotListed` (the empty-conversation rule story 11 relies on)
- Shared suites extended: `ExerciseLifecycleGatedRoutesTests` (`/api/dms`), `RoleMatrixTests` (two DM write rows,
  `ParticipantSim`), `ParticipantWriteRouteCoverageTests` (the two DM writes are known participant writes).
