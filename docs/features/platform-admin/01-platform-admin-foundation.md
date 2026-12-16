# Story: Platform-admin foundation — principal, session kind, schema, closed-by-default guards

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §2.1–§2.3, §6.4 (columns), §8.2, §9  ·  **Issue:** —
**Stack:** backend + frozen types  ·  **Review tier:** Tier-2 (identity, isolation, migration)  ·  **Wave:** P1  ·  **Effort:** L

## Context
Every other platform story needs a principal that belongs to no organization, a session kind for it, and an
audit trail. Today's guards would not refuse a new kind by accident: the default-deny policy only asks for an
authenticated user, `HolderPermits` would refuse the session outright, `WorldOf` and the DTO scope would
mislabel it, and the hub would put it in a host-resolved exercise group (design §1, §2.3). This story adds the
kind **and** makes every one of those places closed by default. No routes yet.

## Acceptance Criteria
- [ ] **`PlatformAdmin`** with the §2.1 columns; unique index on `(EntraTenantId, EntraObjectId)`; neither
      `IOrganizationOwned` nor `IExerciseScoped`; the sweep test lists it as unscoped by design.
- [ ] **`Session.PlatformAdminId`** and the check constraint (`Kind = 'platform'` ⇔ `PlatformAdminId` set; null
      `ExerciseId`, `PersonId`, `StaffUserId`, `AccountId`, `PersonaId`, `RefreshTokenHash`). A test inserts each
      illegal shape. `PrincipalId` and `ActingHumanId` are `platform|{id:N}`.
- [ ] **`PlatformAuditEvent`** (§8.2 columns) and the migration's `DENY UPDATE, DELETE` on it to the app's
      database principal (test: the app connection cannot update or delete a row).
- [ ] **`Organizations.DisabledAt`, `DisabledReason` (≤ 500), `DisabledByKind`, `DisabledByPlatformAdminId`** and
      **`CredentialTokens.IssuedByPlatformAdminId`** (nullable; behaviour in 05/06).
- [ ] **Migration `PlatformAdminFoundation`**: hand-written SQL in `EXEC`, reversible `Down`, no backfill.
- [ ] **`PlatformAuditWriter`** writes the platform row and, with a target org, an `OrgAuditEvent` in that org
      **in the same unit of work** (`ActorPersonId = null`, payload `{actor: "dynamis", reason?}`), through the
      narrow `PlatformAuditTarget` write-guard exemption (§7.2). Tests: atomic dual write; the exemption cannot
      write any other org-scoped type; a payload and log denylist (no token, link, secret, password).
- [ ] **Closed-by-default guards (§2.3), each with tests:**
      - the fallback policy also requires the session-kind claim in `{staff, participant, readonly}`; a named
        `PlatformSession` policy exists (attached to `GET /api/session` and `POST /api/auth/logout` here, to the
        platform group in 03); a **route-table test** fails for any endpoint that neither uses the fallback nor
        names an allow-listed policy;
      - `HolderPermits` / `WithHolderStanding` branch on `Kind` first; the `platform` branch reads
        `PlatformAdmin.DisabledAt` in the same statement as the session; a test proves no branch treats
        `ExerciseId is null` as org scope unless `Kind == "staff"`;
      - `SessionIssuer.WorldOf` and the `SessionDto` scope projection are exhaustive and throw on an unknown kind;
      - the realtime hub allow-lists kinds (`staff` → session branch; `participant`/`readonly` → host branch; else
        abort); a platform-kind connection is aborted on every host;
      - `ISessionIssuer.IssuePlatformAsync(platformAdminId, origin)` mints the 60-minute, no-refresh session and
        revokes the admin's earlier platform sessions in the same transaction; refresh of a platform session → 401.
- [ ] **Representative refusals:** a minted platform session is refused (403 by policy) on one route each of
      `/api/org/*`, `/api/staff/*`, a participant route and an MVC controller, and is accepted by `GET /api/session`
      (which returns the platform arm). The full matrix is story 03.
- [ ] **Frozen types (posted on the feature issue before merge):** the `SessionDto`/`Session` platform arm;
      `isSessionRole` accepts `('platform','platformAdmin')` only; mixed combinations rejected in tests. The
      staff and participant frontend resolvers reject a platform session.
- [ ] User guide: no guide impact.

## Out of Scope
Sign-in (02), routes and host binding (03), org standing in `HolderPermits` (06 adds it to the same statement).

## Technical Notes
`SessionAuthorizationExtensions.cs:74`, `SessionHolderStanding.cs:94`, `SessionDto.cs:102`, `SessionIssuer.cs:237`,
`ExerciseRealtimeHub.cs:180`. Keep `platformAdmin` out of `ExerciseRole` and `OrgRole` in C# and TS.

## Dependencies
Sign-off; orchestrator clearance of §9.

## Tests
`PlatformAdminSchemaTests`, `PlatformAuditWriterTests`, `FallbackPolicyKindTests`, `EndpointPolicyTableTests`,
`SessionHolderStandingKindTests`, `RealtimeHubKindTests`, frontend `sessionResolver.test.ts`.
