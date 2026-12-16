# Story: Platform-admin kill switch

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §3.3, §6.1 (P8), §10.2  ·  **Issue:** —
**Stack:** backend  ·  **Review tier:** Tier-2 (revocation)  ·  **Wave:** P3  ·  **Effort:** S

## Context
Removing someone's Entra role takes up to an hour to bite. When a platform admin's account is suspected
compromised, another platform admin needs to cut them off now.

## Acceptance Criteria
- [ ] `GET /api/platform/admins` → `[{id, displayName, email, createdAt, lastSignInAt?, status: enabled|disabled,
      disabledAt?, disabledReason?}]`.
- [ ] `POST /api/platform/admins/{id}/disable {reason}` with step-up (§10.2): sets `DisabledAt`, reason, actor and,
      **in the same transaction**, revokes every live session of that admin; audited `platform.admin.disabled`.
      A test proves the target's next request (already in flight or new) gets 401.
- [ ] Refused: the caller themself (409 `cannot-disable-self`); the last enabled admin (409 `last-platform-admin`);
      already disabled (409). Unknown id → bare 404.
- [ ] `POST /api/platform/admins/{id}/enable {reason}` → clears the flag, audited; no sessions restored; the admin
      can exchange again (if Entra still grants the role).
- [ ] A disabled admin's exchange is refused even with a valid Entra token (covered in 02, re-asserted here).
- [ ] **No grant route:** there is no endpoint that creates a `PlatformAdmin`; a test enumerates the platform
      route table and asserts no POST creates one.

## Out of Scope
Granting (Entra only, §3.3); ops kill switch (09); UI (12).

## Technical Notes
"Last enabled admin" counts admins with `DisabledAt` null, under an `UPDLOCK` on the set to avoid two admins
disabling each other at once (test with a barrier).

## Dependencies
02, 03.

## Tests
`PlatformAdminStandingServiceTests`, `PlatformAdminsEndpointsTests`.
