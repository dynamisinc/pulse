# Story: Platform-admin foundation — principal, session kind, schema, frozen types

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §2.1, §2.2, §6.4 (columns), §8.2, §9  ·  **Issue:** —
**Stack:** backend + frozen types  ·  **Review tier:** Tier-2 (identity, isolation, migration)  ·  **Wave:** P1  ·  **Effort:** L

## Context
Every other platform story needs a principal that belongs to no organization, a session kind for it, and
somewhere to audit. This story adds them, with no routes yet: after it merges nothing user-visible changes,
and every existing guard is proved to refuse the new session kind.

## Acceptance Criteria
- [ ] **`PlatformAdmin` entity** with the §2.1 columns; unique index on `EntraObjectId`; it implements neither
      `IOrganizationOwned` nor `IExerciseScoped`, and the sweep test lists it as unscoped-by-design.
- [ ] **`Session.PlatformAdminId`** (nullable FK) and a check constraint: `Kind = 'platform'` ⇔
      `PlatformAdminId IS NOT NULL`, and a `platform` row has null `ExerciseId`, `PersonId`, `StaffUserId`,
      `AccountId`, `PersonaId` and `RefreshTokenHash`. A test inserts each illegal shape and expects the
      constraint to refuse it.
- [ ] **`PlatformAuditEvent` entity** (§8.2 columns), unscoped, with no update or delete path in code.
- [ ] **`Organizations.DisabledAt`, `DisabledReason` (≤ 500), `DisabledByPlatformAdminId`** (all nullable;
      no behaviour yet — story 06).
- [ ] **Migration `PlatformAdminFoundation`**: hand-written SQL in `EXEC` per OPERATE.md, reversible `Down`, no
      backfill. Applies cleanly to a copy of the UAT schema.
- [ ] **`PlatformAuditWriter`** writes a `PlatformAuditEvent` and, when a target organization is given, an
      `OrgAuditEvent` in that organization **in the same unit of work**, with `ActorPersonId = null` and payload
      `{actor: "platform"|"ops"|"system", platformAdminDisplayName?, reason?}`. A test proves both rows commit or
      neither does, and that no payload ever contains a token, link, password or secret (a denylist test over
      the serialized payloads).
- [ ] **Session minting helper** `ISessionIssuer.IssuePlatformAsync(platformAdminId, origin)` mints a
      `platform` session with a 60-minute absolute lifetime and no refresh token. `POST /api/auth/refresh` with
      a platform session returns the uniform 401.
- [ ] **Fail closed everywhere, with no guard changes:** tests mint a `platform` session directly and show
      `OrganizationResolutionMiddleware` leaves the tenant unset, `StaffCallerContext` resolves null,
      `IExerciseContext.CurrentExerciseId` is null, and one representative route from each of `/api/org/*`,
      `/api/staff/*`, `/api/me/*`, a participant route and the hub refuses it. (The full matrix is story 03.)
- [ ] **Frozen types (posted on the feature issue before merge):** `SessionDto` and the frontend `Session` gain
      the third arm `{ world: 'platform', scope: 'platform', role: 'platformAdmin', exerciseId: null,
      personId: null, isLead: false }`. `isSessionRole` accepts `('platform', 'platformAdmin')` only; tests
      reject `('org','platformAdmin')`, `('platform','orgAdmin')`, `('exercise','platformAdmin')`.
- [ ] The existing frontend staff and participant session resolvers **reject** a platform session (it routes to
      their sign-in page), so a platform token pasted into a customer tab does nothing.
- [ ] User guide: no guide impact (no user-visible change).

## Out of Scope
Sign-in (02), routes (03+), disable behaviour (06).

## Technical Notes
- `Session` is not `IExerciseScoped` (see its remarks); the new column is plain.
- Keep `platformAdmin` out of `ExerciseRole` and `OrgRole` in both C# and TS.
- `PlatformAuditWriter` lives in `Features/Platform/Audit/`; the ops routes will call it too (05, 09), so it takes
  an `Actor` value, never an `HttpContext`.

## Dependencies
Sign-off of PLATFORM-ADMIN; orchestrator clearance of §9.

## Tests
`PlatformAdminSchemaTests` (constraint shapes), `PlatformAuditWriterTests` (atomic dual write, payload denylist),
`PlatformSessionFailClosedTests`, frontend `sessionResolver.test.ts` (union arms).
