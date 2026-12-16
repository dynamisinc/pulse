# Story: Platform route gate, host binding and isolation proofs

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §2.3 (item 5), §5.2, §7  ·  **Issue:** —
**Stack:** backend + infra  ·  **Review tier:** Tier-2 (isolation; always-Critical)  ·  **Wave:** P2  ·  **Effort:** L

## Context
The platform role is only safe if it cannot reach into an organization and nothing else can reach it. This
story builds the gate, the host binding (including the API actually seeing the host safely), reserved hosts,
and the tests that prove the boundary both ways.

## Acceptance Criteria
- [ ] **Forwarded host, safely (design §5.2, D12):** `X-Forwarded-Host` is honoured **only** when the trust signal
      verified in story 13 is present (the SWA linked-backend signal, or `X-Azure-FDID` matching the configured Front
      Door id behind a service-tag access restriction); `AllowedHosts` is set. Test: a spoofed `X-Forwarded-Host`
      without the signal is ignored. Until 13 has verified a mechanism, `PlatformConsole:Host` stays unset.
- [ ] **Platform-host path allow-list:** on `PlatformConsole:Host`, every path except `/api/platform/*`,
      `/api/auth/platform/exchange`, `/api/platform-config`, `GET /api/session` and `POST /api/auth/logout` → bare 404,
      before authentication. Test: a valid staff token to `/api/org/people` on the platform host → 404.
- [ ] **Pre-authorization middleware** for `/api/platform` and `/api/auth/platform`, before `UseAuthorization`: wrong
      host, or (for `/api/platform`) no live `platform` session → the same response as an unmapped route. Test:
      anonymous, participant, staff and org-admin callers get byte-identical answers for
      `/api/platform/organizations` and `/api/nonexistent`.
- [ ] **Route group** `MapPlatformGroup()` with the `PlatformSession` policy, `PlatformAdminAuthorizationFilter`,
      `no-store`, and limiters partitioned by `PlatformAdminId` (60/min reads, 10/min writes). An architecture test
      fails if any `/api/platform` endpoint is mapped outside the group.
- [ ] **`PlatformCallerContext`** resolves `{platformAdminId, displayName}` from the session row; services re-check
      it (test: a service called with no caller refuses).
- [ ] **Host binding:** a `platform` session on any host other than `PlatformConsole:Host` is no session (tests on
      a customer exercise host and on the console host).
- [ ] **Reserved hosts:** exercise hostname validation refuses `PlatformConsole:Host` and `StaffConsole:Host`;
      `HostExerciseResolver` resolves nothing for them whatever the database holds; startup fails if an existing
      exercise uses one. Tests for create, edit and a pre-seeded colliding row.
- [ ] **The platform host serves nothing else:** `/api/exercise-context` → 404; participant and staff sign-in → 401;
      `/api/org/*`, `/api/staff/*` → refused; hub → aborted.
- [ ] **Role matrix:** `RoleMatrixTests` gains the `platformAdmin` column and §7.3 rows, on the platform host and on a
      customer host.
- [ ] **Sweep exemption** `org-scope-exempt(PlatformScope)`, allowed only under `Features/Platform/`.
- [ ] **Architecture test** (§7.2) over the assembly.
- [ ] **Identity separation:** a `Person` whose email equals a `PlatformAdmin.Email` gets 404 on every platform route.
- [ ] **CORS:** until #322, the platform origin is allowed only for the platform routes, `GET /api/session` and
      `POST /api/auth/logout`, with `X-Platform-Step-Up` an allowed header only on platform routes; test that it is
      refused elsewhere and that there is no wildcard.
- [ ] **`GET /api/platform-config`** (public, host-bound) returns only `{host, spaClientId, tenantId, apiScope}`, so
      the SPA can check its build-time values match the backend's.
- [ ] User guide: no guide impact.

## Out of Scope
The capability routes (04–09).

## Dependencies
01. Host binding is real only after #322 on the environment.

## Tests
`PlatformPreAuthMiddlewareTests`, `PlatformHostBindingTests`, `ForwardedHostTrustTests`, `ReservedHostTests`,
`RoleMatrixTests` (column), `PlatformNamespaceArchitectureTests`, `OrganizationScopeSweepTests`, `PlatformCorsTests`.
