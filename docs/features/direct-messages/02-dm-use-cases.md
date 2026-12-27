# Story: DM use cases: controller sends and answers as a persona (API)

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** SOC-061 (CTL-001, XC-006, SOC-003, XC-004, COR-018)   ·  **Design decisions:** none   ·  **Issue:** #115
**Release scope:** Demo core (Wave 2)

## Context
SOC-061 names three uses: tips to official accounts, coordination between participants, and targeted
misinformation or social engineering from a persona. Coordination and sending a tip work on story 01
alone. The other half needs staff to **send as a persona**: to answer a tip and to open a vector. Staff
world (API). See [feature.md](feature.md) open decisions OD-1 to OD-3.

## Acceptance Criteria
- [x] Given a controller, when they `POST /api/staff/dms/messages {senderPersonaId, recipientPersonaId,
      body, clientMessageId}`, then the message lands in the same conversation store as story 01 with origin
      `controller-as-persona` and the controller recorded as acting human (COR-018). It opens a conversation
      or answers an existing one.
- [x] The participant who holds the recipient persona reads it through story 01's routes, indistinguishable
      from a participant message; no origin reaches them (XC-002, SOC-003).
- [x] A controller cannot send **as** a persona that a participant account holds (409), so staff never
      speak in a trainee's name in a private thread.
- [x] Only the controller role may send: evaluator, planner, participant and read-only callers are refused.
- [x] Isolation (COR-001): a sender or recipient from another exercise is refused; nothing is written.
- [x] Sanitization, length limit and the one `dm` telemetry event are story 01's (same writer); sends are
      rate limited. With the server switch off the route answers 404.

## Out of Scope
The console UI (05); engine- or inject-driven DMs (E8, E9); scheduled DMs; bulk send to many recipients.

## Technical Notes
Backend, `Features/DirectMessages/Staff/StaffDmSendEndpoints.cs`. Reuse story 01's `DmMessageWriter`; do
not add a second write path. A controller send is allowed while the exercise is paused, as staff posts are.

"Held by a participant" means a live enrollment naming the persona, or a participant session still carrying it that is
not revoked and whose access or refresh window is still open (a mid-exercise rebind moves the enrollment without revoking
sessions, and a refresh renews an idle session with the same persona). The held check is an untracked read before the
writer runs, not part of the writer's transaction: a participant bound to the persona in the instant between them could
find one staff message in their thread. Accepted (Gate 1 SG-001); closing it would mean locking across the writer's own
unit of work.

A retry (same sender, pair and `clientMessageId` as a stored message) skips the held and archived checks and is replayed
by the writer, so a retry after the persona was bound or archived still gets the first answer. An unknown or foreign
sender is still the identical 400 first. Only a staff-sent (`controller-as-persona`) message counts as a retry: a
participant's own message under the same key never skips the held check. A retry after the RECIPIENT was archived still
gets story 01's recipient 400, because the writer validates the recipient before its replay lookup.

The recipient need not be a participant-held persona, so a controller can open a thread between two scripted personas.
Kept allowed: OD-1 lets anyone DM any persona, and a recipient may be bound to a participant later (Sonnet review L2).

## Dependencies
Story 01.

## Tests
`Pulse.WebApi.Tests/Features/DirectMessages/` (ACs numbered in order, AC-1 to AC-6). Real-SQL tests are
`[RequiresDockerFact]`; model-only ones are `[Fact]`.
- `DmStaffSendTests.ControllerSend_IsReadByRecipient_WithoutOrigin (AC-1, AC-2)`
- `DmStaffSendTests.TipAndReply_RoundTrip (AC-1)`
- `DmStaffSendTests.ControllerSend_IsIdempotentOnClientMessageId (AC-1)`
- `DmStaffSendTests.RetryAfterTheSenderBecameHeldOrArchived_ReplaysTheStoredMessage (AC-1, AC-3)`
- `DmStaffSendTests.RetryOfARemovedStaffMessage_AfterTheSenderBecameHeld_Is409MessageRemoved (AC-1)`
- `DmStaffSendTests.ReusingAParticipantsKey_AsTheirHeldPersona_IsStill409 (AC-3)`
- `DmStaffSendTests.SessionsOfAnotherExerciseOrAnotherKind_DoNotHoldAPersona (AC-3, AC-5)`
- `DmStaffSendTests.SendAsParticipantHeldPersona_Returns409 (AC-3)`
- `DmStaffSendTests.SendAsASessionHeldPersona_Returns409_ButARevokedOrExpiredSessionDoesNotHoldIt (AC-3)`
- `DmStaffSendTests.SendAsAPersonaWhoseSessionCanStillRefresh_Returns409_ButBothWindowsClosedDoesNot (AC-3)`
- `DmStaffSendTests.EvaluatorAndParticipant_AreRefused (AC-4)`: evaluator and planner 403; participant, read-only and
  anonymous 401; nothing written
- `DmStaffSendTests.CrossExercisePersona_IsRefused (AC-5)`: foreign, unknown and archived senders get byte-identical 400s;
  a foreign recipient gets the writer's recipient 400; nothing written in either exercise
- `DmStaffSendTests.AControllerOfAnotherExercise_OnThisExercisesHost_CannotSendHere (AC-5)`
- `DmStaffSendTests.Telemetry_HasControllerOriginAndActingHuman (AC-6)`
- `DmStaffSendTests.StaffSends_AreRateLimitedPerSession (AC-6)`
- `DmStaffSendTests.WithTheSwitchOff_StaffRoutesAre404_AfterTheRoleGate (AC-6)`
- `DmStaffSendTests.ControllerSend_WhilePausedOrFrozen_Is200` (technical note: allowed while paused)
- `DmStaffModelTests.StaffRoutes_AreMapped_AndTheSendIsRateLimitedAndCapped_ButNeverPauseHeld (AC-6)`
- Shared suites extended: `RoleMatrixTests` (`POST /api/staff/dms/messages`, `ControllerOnly`),
  `ExerciseLifecycleGatedRoutesTests` (`/api/staff/dms` is never gated).
