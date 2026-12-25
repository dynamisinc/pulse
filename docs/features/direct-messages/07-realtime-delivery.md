# Story: Realtime DM delivery

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** SOC-060, NFR-002 (XC-002, COR-001)   ·  **Design decisions:** none   ·  **Issue:** —
**Release scope:** Later

## Context
Replaces polling latency with a push. Polling (04, 05) stays as the fallback (NFR-003).

## Acceptance Criteria
- [ ] Given two members connected, a new message reaches the other within 2 s at nominal load.
- [ ] The push goes only to the member personas' groups and the exercise staff group, never the
      exercise-wide group; it carries conversation id and sequence only, and the client re-reads over REST.
- [ ] Isolation: a connection from another exercise, a non-member or a read-only session receives nothing.
- [ ] A revoked session's connection stops receiving; with the hub down the UI keeps polling.
- [ ] No push to participants when the lifecycle state is closed to live pushes (COR-032).

## Out of Scope
Typing indicators, presence, read receipts.

## Technical Notes
Persona group join in `ExerciseRealtimeHub` from the session's persona claim (no database read); own
`IDmBroadcaster`. Hub membership is an isolation-critical change: Tier 2 review.

## Dependencies
Stories 01, 04.

## Tests
`DmRealtimeTests`: `NonMemberConnection_ReceivesNothing`, `OtherExercise_ReceivesNothing`,
`Payload_HasNoBodyOrOrigin`.
