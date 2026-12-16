# Story: Platform route gate, host binding and isolation proofs

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §2.3 (item 5), §5.2, §7  ·  **Issue:** #915
**Stack:** backend + infra  ·  **Review tier:** Tier-2 (isolation; always-Critical)  ·  **Wave:** P2  ·  **Effort:** L

## Context
The platform role is only safe if it cannot reach into an organization and nothing else can reach it. This
story builds the gate, the host binding (including the API actually seeing the host safely), reserved hosts,
and the tests that prove the boundary both ways.

## Acceptance Criteria
- [ ] **Trusted-host middleware (design §5.2, D12)**, immediately after `UsePulseForwardedHeaders` (which stays first),
      before `UseCors`, the platform-host allow-list, exercise resolution and session authentication: with the verified signal from story 13 (the SWA
      linked-backend signal, or `X-Azure-FDID` matching the configured Front Door id) it copies `X-Forwarded-Host`
      into `Request.Host`; without it, it deletes `X-Forwarded-Host`. `AllowedHosts` stays `*`. Tests: a spoofed
      header without the signal never reaches host resolution or the platform gate; a forged signal value is refused;
      **customer exercise resolution is unchanged** apart from the host's source (with and without the signal). The
      `PulseForwardedHeadersExtensions` comment and the design §1 row are updated to say `X-Forwarded-Host` is a scope
      input only behind the verified signal.
- [ ] **Startup fail-closed:** `PlatformConsole:Host` set with no trust signal configured → platform routes forced to
      404 and a startup error logged (test).
- [ ] **Platform-host path allow-list:** on `PlatformConsole:Host`, every path except `/api/platform/*`,
      `/api/auth/platform/exchange`, `/api/platform-config`, `GET /api/session` and `POST /api/auth/logout` → bare 404,
      before exercise resolution and authentication, with its own per-IP limiter (`PlatformConsole:HostRateLimitPerMinute`, default 120/min, test asserts the default; test: the 429 comes before
      authentication with no body); exercise resolution is skipped on the platform host. `UseOrganizationResolution`
      and `UseExerciseLifecycleGating` are no-ops for a platform principal (tests). Test: a valid staff token to `/api/org/people` on the platform host → 404.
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
- [ ] **No CORS for the platform origin** (same-origin after #322; before it the platform is unreachable). Test that
      the platform origin gets no CORS grant on any route.
- [ ] **Middleware order** as design §5.2 (lifecycle gating stays before `UseRateLimiter`, as today), asserted by a pipeline test.
- [ ] **`GET /api/platform-config`** (public: a `PreAuthAllowlist` entry; host-bound) returns only `{host, spaClientId, tenantId, apiScope}`, so
      the SPA can check its build-time values match the backend's.
- [ ] User guide: no guide impact.

## Out of Scope
The capability routes (04–09).

## Dependencies
01. Host binding is real only after #322 on the environment.

## Tests
`PlatformPreAuthMiddlewareTests`, `PlatformHostBindingTests`, `ForwardedHostTrustTests`, `ReservedHostTests`,
`RoleMatrixTests` (column), `PlatformNamespaceArchitectureTests`, `OrganizationScopeSweepTests`, `PlatformCorsTests`.
