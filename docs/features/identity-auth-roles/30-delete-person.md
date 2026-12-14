# Story: Org directory — delete a person (soft delete, history kept)

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-010, COR-077, NFR-007  ·  **Design decisions:** ADMIN-IDENTITY-MODEL §1.1; decisions D-885-1..3 below  ·  **Issue:** #885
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
- [ ] **Delete.** Given an org admin, when they `DELETE /api/org/people/{personId}`, then in one transaction:
  `Person.DeletedAt` is set (and `DisabledAt` if not already, so every existing sign-in and refresh check refuses
  them); the email is nulled (the address can be invited again as a new person) and the password hash cleared;
  every outstanding credential token is voided; every live session (any scope) is revoked; every live staff
  enrollment is soft-deleted (`Enrollment.DeletedAt`); one `org.person.deleted` org-audit event is written, plus an
  XC-004 staff-change event per exercise whose enrollment was removed, as enrollment removal does today. Hub
  connections are cut after commit.
- [ ] **Locking.** Person-row locks in `PersonSessionLock.InLockOrder`, caller re-checked under lock with
  `LockIfAuthorizedAsync`, retry once on deadlock then `409 concurrent-change`, never retried after commit. Docker
  race tests (RCSI collection) for delete vs. sign-in and delete vs. a concurrent admin change, each with a
  mutation check.
- [ ] **Guards.**
  - The last enabled org admin cannot be deleted (`409 last-org-admin`; counts enabled admins only).
  - A person who is any exercise's last planner cannot be deleted (`409 last-planner`, with nothing written).
  - A lead controller's lead flag is cleared and swamped mode turned off, as enrollment removal does today
    (`EnrollmentService`).
- [ ] **Self and peers.** An admin cannot delete themselves (`409 cannot-delete-self`). Deleting a peer org admin
  is refused with `409 peer-org-admin` until their admin grant is revoked (D-885-3).
- [ ] **After delete.** The person is gone from `GET /api/org/people` and is a bare 404 on every person-id route;
  sign-in is the uniform 401; their old access and refresh tokens get 401; their email can be invited again and
  creates a **new** person; history keeps the person's id and name (D-885-1).
- [ ] **No hard delete** (D-885-2): every delete is the soft delete above.
- [ ] **UI.** A "Delete" row action opens a COBRA confirmation dialog that names the person and states the
  consequences (signed out everywhere, removed from N exercises, unused links cancelled, history kept, cannot be
  undone from the console). The destructive button is `CobraDeleteButton`; Cancel has initial focus. Errors in
  `role="alert"` with icon and text; success announced in the polite status region.
- [ ] Isolation (XC-001/002, COR-001/002/007): the DELETE route joins `OrgPeopleEndpoints.PersonIdRoutes` and the
  `CompositionRootWiringTests` allow-list; a foreign-org id is the same bare 404 as a missing id, nothing written;
  the route x role matrix (`RoleMatrixTests`) lists it as org admin only.
- [ ] **Migration.** `Person.DeletedAt` (nullable) and a re-filtered unique email index if needed. The EF migration
  follows the UAT quiet-window rules in `docs/OPERATE.md`; the PR says so.
- [ ] Two worlds, accessibility (NFR-001), user guide: COBRA / FontAwesome / `sx`-only / WCAG 2.1 AA;
  `docs/guide/planner-guide.md` and `docs/OPERATE.md` updated in the same PR.

## Decisions (Tom, 2026-12-14)
- **D-885-1 Anonymise or keep the name:** _pending._ Recommended: **keep the display name** (on `Person` and the
  `StaffUser` facet) so history and AAR exports are unchanged; remove the sign-in identity only (email nulled,
  password cleared, tokens voided). Anonymising becomes a separate, explicit purge-on-request action later
  (NFR-007), not a side effect of delete.
- **D-885-2 Hard delete of a never-used person:** _pending._ Recommended: no. One code path; the delete's own
  audit row and any token/session rows still reference the id; the soft-deleted row is invisible anyway.
- **D-885-3 Deleting a peer admin:** _pending._ Recommended: refused until their admin grant is revoked (two
  deliberate steps; the revoke already carries the last-admin guard and is audited).

## Out of Scope
Participant accounts (roster tools); deleting an organization; GDPR export; restore/undelete; a PII purge action.

## Technical Notes
- Backend: new `OrgPeopleService.DeleteAsync` beside `UpdateAsync` (same retry loop, `_changeCommitted`, lock
  order, post-commit cut). Every directory read and every person-id route adds `DeletedAt == null`. Sign-in paths
  already refuse `DisabledAt`, which delete also sets; a test pins each sign-in path anyway.
- Enrollment removal and the last-planner / lead-clearing rules live in `EnrollmentService`; reuse its staged
  removal rather than copying it.
- Invite by email (`OrgInviteService`) must ignore a deleted person (its email is null, so the lookup misses it).
- Frontend: `features/orgDirectory/` — `personActions.ts`, a `DeletePersonDialog`, service + hook.

## Dependencies
29 (#884) first: both edit `OrgPeopleService` and the directory UI.

## Tests
- `OrgPeopleEndpointTests` (Docker): delete (directory, 404 after, sign-in 401, old access and refresh 401, tokens
  voided, enrollments soft-deleted, audit + per-exercise telemetry); re-invite of the same email creates a new
  person; last-org-admin; last-planner; lead cleared + swamped off; self 409; peer admin 409; foreign-org bare 404.
- RCSI race tests with mutation checks (delete vs. sign-in; two admins deleting each other / last-admin).
- `CompositionRootWiringTests`, `RoleMatrixTests` rows.
- RTL: `DeletePersonDialog` (names the person, consequences, Cancel focus, 409 mapping in `role="alert"`).
