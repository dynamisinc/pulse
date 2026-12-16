# Story: Platform-admin foundation — principal, session kind, schema, closed-by-default guards

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §2.1–§2.3, §6.4 (columns), §8.2, §9  ·  **Issue:** #913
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
      - the fallback **and default** policies also require the session-kind claim in `{staff, participant,
        readonly}`; named policies `PlatformSession` (platform only; attached to the platform group in 03) and
        `AnySessionKind` (all four kinds; attached here to `GET /api/session`, with a test that every kind still
        reaches it); `POST /api/auth/logout` stays anonymous as today (test: a platform token logs out); a
        **route-table test** fails for any endpoint that neither uses the fallback, names an allow-listed policy,
        nor is on `PreAuthAllowlist`, including one using the unnamed default;
      - `SessionService.GetCurrentAsync` (the raw-token path behind `GET /api/session`) gets the same kind branch;
        a platform token on a non-platform host → 401 there;
      - `HolderPermits` / `WithHolderStanding` branch on `Kind` first; the `platform` branch reads
        `PlatformAdmin.DisabledAt` in the same statement as the session; a test proves no branch treats
        `ExerciseId is null` as org scope unless `Kind == "staff"`;
      - `SessionIssuer.WorldOf` and the `SessionDto` scope projection are exhaustive and throw on an unknown kind;
      - the realtime hub allow-lists kinds (`staff` → session branch; `participant`/`readonly` and **no principal** →
        host branch, as today; any other non-null kind → abort); tests for a platform kind (aborted on every host)
        and a null principal (unchanged);
      - `ISessionIssuer.IssuePlatformAsync(platformAdminId, origin)` mints the 60-minute, no-refresh session and
        revokes the admin's earlier platform sessions in the same transaction, backed by a filtered unique index
        `Sessions(PlatformAdminId) WHERE PlatformAdminId IS NOT NULL AND RevokedAt IS NULL`; revoke (stamping every
        unrevoked platform row of the admin, expired included) before insert; the loser's unique violation →
        `409 platform-session-conflict` with its `uti` rolled back. Tests: two concurrent mints leave one live
        session and the loser can retry; **two live customer sessions still coexist** after the migration;
        refresh of a platform session → 401.
- [ ] **`ConsumedEntraTokens`** table (`Uti` unique, `ExpiresAt` = token `exp` + skew) with a purge of rows past
      `ExpiresAt` only; used by 02 and 06/07.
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
Design decisions accepted (Tom, 2026-12-16); design PR merged; orchestrator clearance of §9.

## Tests
`PlatformAdminSchemaTests`, `PlatformAuditWriterTests`, `FallbackPolicyKindTests`, `EndpointPolicyTableTests`,
`SessionHolderStandingKindTests`, `RealtimeHubKindTests`, frontend `sessionResolver.test.ts`.
