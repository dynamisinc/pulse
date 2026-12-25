# Story: DM observability: staff read API (controller and evaluator)

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** SOC-062 (NFR-007, COR-013, XC-002, COR-001)   ·  **Design decisions:** none   ·  **Issue:** #116
**Release scope:** Demo core (Wave 2)

## Context
DMs are visible to controllers and evaluators (SOC-062). This is the read that the staff console page (05)
and later E7 monitoring (CTL-030) and E10 consume. It is also where staff see DMs addressed to personas.
Staff world (API).

## Acceptance Criteria
- [ ] Given a controller or evaluator assigned to the exercise, when they list
      `GET /api/staff/dms/conversations`, then they see every conversation in that exercise, newest first,
      with both personas, whether each is held by a participant, the last message, and a `needsReply` flag
      (the last message is from a participant-held persona to a persona no participant holds). The list
      filters by `needsReply` and by persona.
- [ ] Opening a conversation returns the messages with origin, acting human, scenario time and wall-clock
      time (staff only).
- [ ] The read changes nothing: no read marker, no participant-visible trace; participants never learn who
      looked (XC-002).
- [ ] Participant, read-only, planner and anonymous callers are refused; an evaluator has no write route
      here (COR-013, CTL-033).
- [ ] Isolation (COR-001): the list holds only the session exercise's rows; another exercise's conversation
      id is 404.
- [ ] With the server switch off the routes answer 404.

## Out of Scope
The console page (05); the monitoring board (CTL-030); export and AAR review (10, E10); live push (07).

## Technical Notes
Backend, `Features/DirectMessages/Staff/StaffDmReadEndpoints.cs`. Paginate both routes. Needs a
"controller or evaluator" set in `ExerciseRoleFilter` (none exists; a few lines).

## Dependencies
Story 01.

## Tests
`DmStaffReadTests`: `Evaluator_ReadsAllConversations`, `CrossExerciseConversation_Returns404`,
`ParticipantAndPlanner_AreRefused`, `NeedsReply_ReflectsLastSender`,
`StaffRead_DoesNotChangeParticipantUnread`.
