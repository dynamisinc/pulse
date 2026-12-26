# Story: DM use cases: controller sends and answers as a persona (API)

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** SOC-061 (CTL-001, XC-006, SOC-003, XC-004, COR-018)   ·  **Design decisions:** none   ·  **Issue:** #115
**Release scope:** Demo core (Wave 2)

## Context
SOC-061 names three uses: tips to official accounts, coordination between participants, and targeted
misinformation or social engineering from a persona. Coordination and sending a tip work on story 01
alone. The other half needs staff to **send as a persona**: to answer a tip and to open a vector. Staff
world (API). See [feature.md](feature.md) open decisions OD-1 to OD-3.

## Acceptance Criteria
- [ ] Given a controller, when they `POST /api/staff/dms/messages {senderPersonaId, recipientPersonaId,
      body, clientMessageId}`, then the message lands in the same conversation store as story 01 with origin
      `controller-as-persona` and the controller recorded as acting human (COR-018). It opens a conversation
      or answers an existing one.
- [ ] The participant who holds the recipient persona reads it through story 01's routes, indistinguishable
      from a participant message; no origin reaches them (XC-002, SOC-003).
- [ ] A controller cannot send **as** a persona that a participant account holds (409), so staff never
      speak in a trainee's name in a private thread.
- [ ] Only the controller role may send: evaluator, planner, participant and read-only callers are refused.
- [ ] Isolation (COR-001): a sender or recipient from another exercise is refused; nothing is written.
- [ ] Sanitization, length limit and the one `dm` telemetry event are story 01's (same writer); sends are
      rate limited. With the server switch off the route answers 404.

## Out of Scope
The console UI (05); engine- or inject-driven DMs (E8, E9); scheduled DMs; bulk send to many recipients.

## Technical Notes
Backend, `Features/DirectMessages/Staff/StaffDmSendEndpoints.cs`. Reuse story 01's `DmMessageWriter`; do
not add a second write path. A controller send is allowed while the exercise is paused, as staff posts are.

## Dependencies
Story 01.

## Tests
`DmStaffSendTests`: `ControllerSend_IsReadByRecipient_WithoutOrigin`, `CrossExercisePersona_IsRefused`,
`SendAsParticipantHeldPersona_Returns409`, `EvaluatorAndParticipant_AreRefused`,
`Telemetry_HasControllerOriginAndActingHuman`, `TipAndReply_RoundTrip`.
