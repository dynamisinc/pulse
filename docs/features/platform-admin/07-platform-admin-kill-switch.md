# Story: Platform-admin kill switch

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §3.3, §6.1 (P8, invite authority), §10.2  ·  **Issue:** #919
**Stack:** backend  ·  **Review tier:** Tier-2 (revocation)  ·  **Wave:** P3  ·  **Effort:** S

## Context
Removing someone's Entra role bites at their next exchange, up to an hour later. When a platform admin is
suspected compromised, another platform admin cuts them off at once.

## Acceptance Criteria
- [ ] `GET /api/platform/admins` → `[{id, displayName, email, createdAt, lastSignInAt?, status, disabledAt?,
      disabledReason?}]`.
- [ ] `POST /api/platform/admins/{id}/disable {reason}` with step-up: in one transaction set `DisabledAt`,
      `DisabledByKind`, actor, reason; revoke the admin's sessions; **void the unused invite tokens they issued**
      (`IssuedByPlatformAdminId`); audit `platform.admin.disabled`. Test: the target's next request is refused by the
      standing check (01); a request already past it completes.
- [ ] Refused: self (409 `cannot-disable-self`); already disabled (409); unknown id → 404. Disables run under an update
      lock on the enabled set and **re-read the actor's `DisabledAt` under it** (`409 actor-disabled`), so two admins
      disabling each other at once leave exactly one enabled (concurrent test with a barrier). D13.
- [ ] **Cap:** 1 admin disable per actor per rolling hour, counted atomically → 429.
- [ ] `POST /api/platform/admins/{id}/enable {reason}` with step-up → clears the flag, audited; sessions not restored.
- [ ] No route creates a `PlatformAdmin` (route-table test).
- [ ] User guide: no guide impact (the console guide is story 12).

## Out of Scope
Granting (Entra); the ops kill switch and stubs (09); UI (12).

## Dependencies
01, 02, 03.

## Tests
`PlatformAdminStandingServiceTests`, `PlatformAdminsEndpointsTests`.
