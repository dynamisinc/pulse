# Story: Platform route gate, host binding and isolation proofs

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §5.2, §7  ·  **Issue:** —
**Stack:** backend  ·  **Review tier:** Tier-2 (isolation; always-Critical)  ·  **Wave:** P2  ·  **Effort:** M

## Context
The platform role is only safe if it cannot reach into an organization and nothing else can reach it. This
story builds the gate every platform route sits behind and the tests that prove the boundary in both
directions.

## Acceptance Criteria
- [ ] **Route group** `MapPlatformGroup()` for `/api/platform`, with `PlatformAdminAuthorizationFilter`, `no-store`,
      and per-session limiters (60/min reads, 10/min writes). Every later platform route maps into it; an
      architecture test fails if any endpoint under `/api/platform` is mapped outside the group.
- [ ] **Filter order:** (1) request host ≠ `PlatformConsole:Host` (or unset) → bare 404; (2) no live `platform`
      session → **bare 404**, and a `platform.access.refused` audit row when a session of another kind was
      presented (kind only, no token); (3) `PlatformAdmin.DisabledAt` set (read live) → 401 and the session is
      revoked.
- [ ] **`PlatformCallerContext`** resolves `{platformAdminId, displayName}` from the session row only, memoized
      per request; services re-check it (a test calls a platform service with no caller and expects refusal).
- [ ] **Host binding in `SessionAuthenticationMiddleware`:** a `platform` session presented on any host other than
      `PlatformConsole:Host` is treated as no session (anonymous). A test presents a valid platform token on a
      customer exercise host and on the console host and gets the anonymous behaviour.
- [ ] **The platform host serves nothing else:** on it, `/api/exercise-context` → 404, participant sign-in → 401,
      staff sign-in → 401, `/api/org/*` and `/api/staff/*` → their anonymous answers, hub negotiate → refused.
- [ ] **Role matrix:** `RoleMatrixTests` gains the `platformAdmin` column and the §7.3 rows. Every existing row
      refuses `platformAdmin`; every existing role gets 404 on every `/api/platform/*` route.
- [ ] **Sweep exemption** `org-scope-exempt(PlatformScope)` is added to `OrganizationScopeSweepTests`, allowed only
      in files under `Features/Platform/`; a marker elsewhere fails the test.
- [ ] **Architecture test:** no type in `Features/Platform/` references an `IExerciseScoped` entity, `Persona`,
      `Account`, `Enrollment`, `Post`, `MediaAsset`, `TelemetryEvent`, or `DbSet<T>` of any of them; and no
      `IOrganizationScoped` type except `OrgAuditEvent`. The test reflects over the assembly, so new
      exercise-scoped entities are covered automatically.
- [ ] **Identity separation:** a `Person` whose email equals a `PlatformAdmin.Email` gets 404 on every platform
      route; a platform admin cannot use `POST /api/auth/staff/login` with any value derived from the platform
      identity (there is no password).

## Out of Scope
The routes themselves (04–09).

## Technical Notes
- The 404 (not 401/403) for non-platform callers is deliberate: the route family must not be discoverable
  (T13). Platform callers with a disabled row get 401 so the SPA signs them out.
- Host comparison is on the trusted forwarded host (story identity-auth-roles 18 / #480), case-insensitive,
  port-insensitive.

## Dependencies
01. Host binding is only meaningful in an environment after #322.

## Tests
`PlatformAdminAuthorizationFilterTests`, `PlatformHostBindingTests`, `RoleMatrixTests` (column),
`PlatformNamespaceArchitectureTests`, `OrganizationScopeSweepTests` (exemption).
