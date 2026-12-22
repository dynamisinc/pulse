# Story: Org directory — delete a person (soft delete, history kept)

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** In Review (PR #889)
**Requirements:** COR-010, COR-077, NFR-007  ·  **Design decisions:** ADMIN-IDENTITY-MODEL §1.1; D-885-1..3 below (Tom, 2026-12-14)  ·  **Issue:** #885
**Stack:** fullstack  ·  **Review tier:** Tier-2 (isolation, credentials, migration)  ·  **Wave:** A2 follow-up
**Requested by:** Tom, 2026-12-14  ·  **Follows:** 19 (#574, where deleting a person was out of scope), 29 (#884)

## Context
An org admin can only **disable** a person. A disabled person stays in the directory and keeps their enrollments,
so there is no way to remove a typo invite, a duplicate person (#863) or someone who has left.

Exercise history references people by id: telemetry and audit actors (XC-004), authored content, sessions,
evaluator observations, and the AAR exports, which read `StaffUser.DisplayName` **live**
(`ExerciseReportService`, `PostExportService`). A hard delete breaks that history, so a delete is a **soft
delete**: the row stays, so history stays attributable.

**Retention check** (`docs/features/aar-export/02-retention-export-policy.md`, NFR-007). The retention story is a
placeholder whose one live rule is "archived exercises default to full retention (no silent data loss)". NFR-007
asks for PII minimization **and** says telemetry about named government employees is treated as records
(FOIA / retention-schedule aware). Rewriting a deleted person's name to "Former member" would silently change
every past AAR export that names them, which is the data loss the retention rule forbids. Hence D-885-1.

## Acceptance Criteria
- [x] **Delete.** Given an org admin, when they `DELETE /api/org/people/{personId}`, then in one transaction:
  `Person.DeletedAt` is set (and `DisabledAt` if not already, so every existing sign-in and refresh check refuses
  them); the email is nulled (the address can be invited again as a new person) and the password hash cleared;
  every outstanding credential token is voided; every live session (any scope) is revoked; every live staff
  enrollment is soft-deleted (`Enrollment.DeletedAt`); one `org.person.deleted` org-audit event is written, plus an
  XC-004 staff-change event per exercise whose enrollment was removed, as enrollment removal does today. Hub
  connections are cut after commit.
- [x] **Locking.** Person-row locks in `PersonSessionLock.InLockOrder`, caller re-checked under lock with
  `LockIfAuthorizedAsync`, retry once on deadlock then `409 concurrent-change`, never retried after commit. Docker
  race tests (RCSI collection) for delete vs. sign-in and delete vs. a concurrent admin change, each with a
  mutation check.
- [x] **Guards.**
  - The last enabled org admin cannot be deleted. *As built this guard is unreachable, so there is no separate
    `last-org-admin` code:* the caller is re-checked under lock as an enabled org admin, self is refused, and every
    other org admin is refused as a peer (D-885-3). So a delete never reduces the count of enabled admins; the
    last-admin guard lives on the revoke that must come first.
  - A person who is any exercise's last planner cannot be deleted (`409 last-planner`, with nothing written).
  - A lead controller's lead flag is cleared and swamped mode turned off, as enrollment removal does today
    (`EnrollmentService`).
- [x] **Self and peers.** An admin cannot delete themselves (`409 cannot-delete-self`). Deleting a peer org admin
  is refused with `409 target-is-org-admin` until their admin grant is revoked (D-885-3).
- [x] **After delete.** The person is gone from `GET /api/org/people` and is a bare 404 on every person-id route;
  sign-in is the uniform 401; their old access and refresh tokens get 401; their email can be invited again and
  creates a **new** person; history keeps the person's id and display name (D-885-1).
- [x] **No hard delete** (D-885-2): every delete is the soft delete above.
- [x] **UI.** A "Delete" row action opens a COBRA confirmation dialog that names the person and states the
  consequences (signed out everywhere, removed from every exercise they are on, unused links cancelled, history
  kept, cannot be undone from the console). The destructive button is `CobraDeleteButton`; Cancel has initial focus. Errors in
  `role="alert"` with icon and text; success announced in the polite status region.
- [x] Isolation (XC-001/002, COR-001/002/007): the DELETE route joins `OrgPeopleEndpoints.PersonIdRoutes` and the
  `CompositionRootWiringTests` allow-list; a foreign-org id is the same bare 404 as a missing id, nothing written;
  the route x role matrix (`RoleMatrixTests`) lists it as org admin only.
- [x] **Migration.** `Person.DeletedAt` (nullable). The unique `(OrganizationId, Email)` index is already filtered
  on `[Email] IS NOT NULL` and delete nulls the email, so no index change is needed. The EF migration
  follows the UAT quiet-window rules in `docs/OPERATE.md`; the PR says so.
- [x] Two worlds, accessibility (NFR-001), user guide: COBRA / FontAwesome / `sx`-only / WCAG 2.1 AA;
  `docs/guide/planner-guide.md` and `docs/OPERATE.md` updated in the same PR.

## Decisions (Tom, 2026-12-14)
- **D-885-1 Keep the name: decided.** The display name stays (on `Person` and the `StaffUser` facet), so history and
  AAR exports are unchanged. Only the sign-in identity is removed: email nulled, password cleared, tokens voided.
  Anonymising, if ever needed, is a separate explicit purge-on-request action (NFR-007), not a side effect of
  delete. This supersedes the issue's "Former member" proposal.
- **D-885-2 No hard delete: decided.** Every delete is the soft delete; one code path, and every row that references
  the id stays valid.
- **D-885-3 Peer admin: decided.** Deleting another org admin is `409 target-is-org-admin` until their admin grant is
  revoked (two deliberate steps; the revoke already carries the last-admin guard and is audited).

## Out of Scope
Participant accounts (roster tools); deleting an organization; GDPR export; restore/undelete; a PII purge action.

## Technical Notes
- Backend: `OrgPersonDeletionService.DeleteAsync` (its own service beside `OrgPeopleService`, same retry loop,
  `_changeCommitted`, lock order and post-commit cut). Enrollment removal is
  `EnrollmentService.StageRemoveAllStaffEnrollmentsAsync` + `FinishRemovalsAfterCommitAsync`. Every directory read and every person-id route adds `DeletedAt == null`. Sign-in paths
  already refuse `DisabledAt`, which delete also sets, and the email and password a sign-in matches on are cleared.
  Tests pin the org sign-in, the email-first sign-in with no organization, refresh, and org-choice removal; the
  allowlist break-glass path and the exercise IdP sign-in rely on the shared `DisabledAt` refusal.
- The enrollment grant locks the target person before reading them (#885 review), so a grant and a delete serialize:
  a deleted person never ends up holding a live enrollment.
- Enrollment removal and the last-planner / lead-clearing rules live in `EnrollmentService`; reuse its staged
  removal rather than copying it.
- Invite by email (`OrgInviteService`) must ignore a deleted person (its email is null, so the lookup misses it).
- Frontend: `features/orgDirectory/` — `personActions.ts`, a `DeletePersonDialog`, service + hook.

## Dependencies
29 (#884) first: both edit `OrgPeopleService` and the directory UI.

## Tests
- `OrgPersonDeleteTests` (Docker): delete (directory, 404 after, deleted twice 404, sign-in 401, old access and
  refresh 401, tokens voided, choices removed, enrollments soft-deleted, name kept, audit + per-exercise telemetry);
  re-invite of the same email creates a new person; last-planner 409 with nothing written; lead cleared + swamped
  off; self 409; peer admin 409 then 204 after the revoke; foreign-org bare 404.
- RCSI race tests with mutation checks: the `delete` arm of `PersonRowSerializationTests` (delete vs. sign-in, both
  orders); `OrgPersonDeleteRaceTests` (caller demoted or disabled mid-delete is 403; target granted org admin
  mid-delete is 409 `target-is-org-admin`).
- `OrgPeopleEndpointTests` (`PersonIdCallers` foreign-org sweep, non-admin refusal), `CompositionRootWiringTests`,
  `RoleMatrixTests` and `OrgScopeRouteSweepTests` rows.
- RTL: `DeletePersonDialog` (names the person, consequences, Cancel focus, 409 mapping in `role="alert"`).
