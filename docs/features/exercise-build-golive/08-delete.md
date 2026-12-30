# Story: Delete an exercise that never ran

**Feature:** Exercise build & go-live  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** In Review
**Requirements:** COR-032, COR-074  ·  **Design decisions:** ADMIN-IDENTITY-MODEL §5.2, §8.2  ·  **Issue:** #581
**Stack:** fullstack  ·  **Review tier:** Tier-2 (data deletion, isolation)  ·  **Wave:** A3

## Context
A build-only exercise created by mistake needs removing ([`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §5.2). Only exercises that never ran can be deleted; ones that ran are retired by archive.

## Acceptance Criteria
- [x] Given an exercise in `build` with `FirstLiveAt` null, when a planner of it or an org admin deletes it with typed-name confirmation, then the exercise and every exercise-scoped row and blob are removed and the hostname is freed.
- [x] Given `FirstLiveAt` is set (it ran, then was reset) or the state is not `build`, then delete returns 409 and the dialog points to **archive from build**.
- [x] Controller, evaluator, participant and readonly callers are refused (403/matrix).
- [x] Runs as one service transaction through `PulseDbContext` with blob deletes after the commit (see Technical Notes); no other exercise's rows or blobs are touched (proved by a two-exercise fixture).
- [x] Note on soft delete (XC-010): this is the one permitted hard delete; it applies only to never-ran exercises with no conduct data to retain for AAR. Recorded in an `OrgAuditEvent` (kind, actor, name hash).
- [x] Isolation (XC-001/002, COR-001/002/007; brief C5): every new route has a foreign-exercise test **and** a foreign-org test; a cross-tenant id returns the same bare 404 as a missing id (the bare-404 pattern, design doc §7.2); id-taking org routes join the `CompositionRootWiringTests` allow-list.
- [x] Telemetry (XC-004): the exercise's own events are deleted with it, so the record is an `OrgAuditEvent` (`exercise.deleted`: actor, name hash) in the same transaction. It outlives the exercise.
- [x] Two worlds (D0 §2): the surface uses COBRA (`@/theme/styledComponents`), is desktop-first, FontAwesome only, MUI 9 `sx`-only, and is never confusable with a participant view.
- [x] Accessibility (NFR-001): WCAG 2.1 AA; keyboard-operable; status/error states are never color-only; async results announced via a live region.
- [x] User guide (C5 docs-as-done): `docs/guide/planner-guide.md` (delete vs archive) updated in the same PR.

## Out of Scope
Deleting exercises that ran; bulk delete; undelete.

## Technical Notes
Staff world; COBRA type-to-confirm. Paths: `Features/ExerciseLifecycleAdmin/ExerciseDelete*.cs`, list row action. Orchestrator clearance for route-group lines.

As built (#581): `POST /api/org/exercises/{exerciseId}/delete` with `{ confirmName }`.
`ExerciseRowSet` reads the table list and the delete order from the EF model, and a test fails when a
new exercise-owned table is not covered. The delete writes a `DeletedExercises` row in its own
transaction, and `DeletedExerciseCleaner` removes the files under the exercise's prefix afterwards,
retrying until storage confirms it. It runs once more an hour later, for an upload that was still
streaming during the delete. The name, the state, the caller's session and their planner role are all
read under the caller's and the exercise's row locks. A caller whose own session is
inside the exercise is refused (409 `signed-in-to-it`), since the delete would remove that session.
A Build row that has run (`hasRun`) offers Archive instead of Delete.

## Dependencies
Wave A3, after A1 and 07 shares the transaction/outbox helper (build the helper in 07 or a shared file owned by 07; serial edge on that file).

## Tests
Delete matrix by state/FirstLiveAt; blob-outbox; two-exercise isolation fixture; foreign-org 404.
