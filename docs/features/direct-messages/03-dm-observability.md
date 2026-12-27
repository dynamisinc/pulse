# Story: DM observability: staff read API (controller and evaluator)

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-062 (NFR-007, COR-013, XC-002, COR-001)   ·  **Design decisions:** none   ·  **Issue:** #116
**Release scope:** Demo core (Wave 2)

## Context
DMs are visible to controllers and evaluators (SOC-062). This is the read that the staff console page (05)
and later E7 monitoring (CTL-030) and E10 consume. It is also where staff see DMs addressed to personas.
Staff world (API).

## Acceptance Criteria
- [x] Given a controller or evaluator assigned to the exercise, when they list
      `GET /api/staff/dms/conversations`, then they see every conversation in that exercise, newest first,
      with both personas, whether each is held by a participant, the last message, and a `needsReply` flag
      (the last message is from a participant-held persona to a persona no participant holds). The list
      filters by `needsReply` and by persona.
- [x] Opening a conversation returns the messages with origin, acting human, scenario time and wall-clock
      time (staff only).
- [x] The read changes nothing: no read marker, no participant-visible trace; participants never learn who
      looked (XC-002).
- [x] Participant, read-only, planner and anonymous callers are refused; an evaluator has no write route
      here (COR-013, CTL-033).
- [x] Isolation (COR-001): the list holds only the session exercise's rows; another exercise's conversation
      id is 404.
- [x] With the server switch off the routes answer 404.
- [x] A conversation with no live message is not listed (story 11 AC 4). It takes no page slot and is never a
      cursor; opening it answers 200 with no messages.

## Out of Scope
The console page (05); the monitoring board (CTL-030); export and AAR review (10, E10); live push (07).

## Technical Notes
Backend, `Features/DirectMessages/Staff/StaffDmReadEndpoints.cs`. Paginate both routes. Needs a
"controller or evaluator" set in `ExerciseRoleFilter` (none exists; a few lines).

## Dependencies
Story 01.

## Tests
`Pulse.WebApi.Tests/Features/DirectMessages/` (ACs numbered in order, AC-1 to AC-7). Real-SQL tests are
`[RequiresDockerFact]`; model-only ones are `[Fact]`.
- `DmStaffReadTests.Evaluator_ReadsAllConversations (AC-1, AC-2)`
- `DmStaffReadTests.NeedsReply_ReflectsLastSender (AC-1)`: true and false, and the `needsReply` and persona filters
- `DmStaffReadTests.ParticipantHeld_CountsALiveSessionWithoutEnrollment_ButNotARevokedOrExpiredOne (AC-1)`
- `DmStaffReadTests.ParticipantHeld_CountsARefreshableSession_ButNotOneWithBothWindowsClosed (AC-1)`
- `DmStaffReadTests.ListQuery_ReadsTheLatestMessageOnce_AndNeverNumbersTheMessageTable (AC-1)`: pins the list SQL
- `DmStaffReadTests.Paging_WalksEveryConversationOnce_NewestFirst_WithTiesBrokenById (AC-1)`
- `DmStaffReadTests.Thread_PagesBySequence (AC-2)`
- `DmStaffReadTests.StaffRead_DoesNotChangeParticipantUnread (AC-3)`
- `DmStaffReadTests.ParticipantAndPlanner_AreRefused (AC-4)`: also an evaluator send is 403
- `DmStaffReadTests.CrossExerciseConversation_Returns404 (AC-5)`
- `DmStaffReadTests.AStaffCallerOfAnotherExercise_OnThisExercisesHost_ReadsNothingHere (AC-5)`
- `DmStaffSendTests.WithTheSwitchOff_StaffRoutesAre404_AfterTheRoleGate (AC-6)`
- `DmStaffReadTests.ArchivedConversation_IsHiddenFromStaffList_AndThreadShowsNoArchivedMessage (AC-7)`
- `DmStaffReadTests.MixedConversation_OneRemovedOneLive_ShowsOnlyTheLiveMessage (AC-7)`
- `DmStaffModelTests.ControllerOrEvaluator_AdmitsExactlyControllerAndEvaluator (AC-4)`
- `DmStaffModelTests.StaffDtos_AreSeparateTypes_AndPinEveryWireName (AC-2)`
- `DmStaffModelTests.ListCursor_RoundTrips_AndRejectsGarbage (AC-1)`
