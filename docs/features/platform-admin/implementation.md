# Implementation: Platform administration

> Bridge between the stories and orchestration (`docs/FEATURE_ORCHESTRATION_PLAYBOOK.md`). **Not
> orchestration-ready until `PLATFORM-ADMIN.md` is signed off.** Section references (§n) are to
> [`docs/design/PLATFORM-ADMIN.md`](../../design/PLATFORM-ADMIN.md).

## Per-story tech notes

| Story | Approach | Key files | Exports (that others import) |
|-------|----------|-----------|------------------------------|
| 01 | Entities, migration `PlatformAdminFoundation`, session shape constraint, frozen `SessionDto` arm, audit writer | `Data/Entities/{PlatformAdmin,PlatformAuditEvent}.cs`, `Organization.cs` (3 columns), `Session.cs` (`PlatformAdminId`), migration, `Features/Platform/Audit/PlatformAuditWriter.cs`, frontend `core/auth/sessionResolver.ts`, `roles.ts` | `PlatformAdmin`, `PlatformAuditWriter.Write(kind, outcome, actor, target…)` (also dual-writes `OrgAuditEvent`), `Actor` (`PlatformAdmin(id)` / `OpsSecret` / `System`), the `platform` session arm |
| 02 | OIDC token validation (no auth scheme registered), mirror upsert, session mint | `Features/Platform/SignIn/{EntraTokenValidator,PlatformSignInService,PlatformSignInEndpoints}.cs`, `PlatformConsoleOptions.cs` | `IEntraTokenValidator` (reused by step-up in 06/07), `PlatformConsoleOptions` |
| 03 | Route-group filter, caller context, middleware host branch, sweep exemption, arch test, matrix column | `Features/Platform/PlatformAdminAuthorizationFilter.cs`, `PlatformCallerContext.cs`, `PlatformRouteGroup.cs`, `SessionAuthenticationMiddleware.cs` (one branch), tests | `MapPlatformGroup()` (every later platform route maps into it), `PlatformCallerContext` |
| 04 | Read projections over `Organization`, `Person` (org admins), `Exercise.Status` counts | `Features/Platform/Organizations/{PlatformOrganizationQueries,PlatformOrganizationDtos}.cs` | DTOs reused by 11 |
| 05 | Extract `OrganizationProvisioningService` from `OpsOrganizationService`; actor-aware; platform endpoints call it; ops endpoints become thin | `Features/Ops/Organizations/*` (refactor), `Features/Platform/Organizations/PlatformProvisioningEndpoints.cs` | `OrganizationProvisioningService.CreateAsync(request, actor)`, `.ReissueAdminInviteAsync(slug, email, actor)` |
| 06 | Disable service under org-row lock; enforcement at every sign-in, refresh, redemption and exercise-context path | `Features/Platform/Organizations/OrganizationDisableService.cs`, `Features/Identity/Sessions/OrganizationSessionLock.cs`, small edits in `OrgStaffLoginService`, `ParticipantLoginService`, link/day-word/view-only services, `SessionService` (refresh), `PasswordResetService`, `HostExerciseResolver` | `OrganizationDisableService` (reused by 09), `IOrganizationStanding.IsDisabledAsync(orgId)` |
| 07 | Kill switch on `PlatformAdmin` with same-transaction session revoke | `Features/Platform/Admins/*` | `PlatformAdminStandingService` (reused by 09) |
| 08 | Paged audit read; structured-log mirror; alert rules | `Features/Platform/Audit/{PlatformAuditQueries,PlatformAuditEndpoints}.cs`, `infrastructure/modules/alerts.bicep` | — |
| 09 | Ops routes over 06/07 services; revoke-all; OPERATE.md break-glass section | `Features/Ops/Platform/*`, `docs/OPERATE.md` | — |
| 10 | Host-switched mount, MSAL provider, exchange + silent renewal, step-up helper, platform chrome | `src/frontend/src/features/platformAdmin/{auth,shell}/*`, `core/auth/*` (platform arm) | `usePlatformSession()`, `requestStepUp()` |
| 11 | List/detail/create/re-invite/disable/enable | `features/platformAdmin/organizations/*` | — |
| 12 | Admins list + kill switch; audit table with filters | `features/platformAdmin/{admins,audit}/*` | — |
| 13 | SWA custom domain, DNS, Entra registrations, CA policy, config params, runbook | `infrastructure/modules/*`, `infrastructure/parameters/*.bicepparam`, `docs/OPERATE.md`, `docs/features/login/06-uat-goLive-config-runbook.md` | the config values 02/10 read |

## Reuse map
- COBRA theme + `@/theme/styledComponents` (the platform console is a staff surface) — `src/frontend/src/theme/`
- Shared axios client — `src/frontend/src/core/services/api.ts`
- Session resolver and token store — `src/frontend/src/core/auth/` (add the platform arm; do not fork)
- Bootstrap secret gate — `Features/Ops/Bootstrap/BootstrapSecretGate.cs` (09 reuses it verbatim)
- Invite tokens, CR-001, mailer — `Features/Identity/Credentials/CredentialTokenService.cs`, `IPulseMailer` (#895's
  `FirstAdminInvite` template)
- Slug allocation — `Features/Ops/Organizations/OrganizationSlugAllocator.cs`
- Session revocation + hub abort — `PersonSessionRevoker.cs`, `Features/Realtime/SessionConnectionRegistry.cs`
- Lock ordering and deadlock retry — `PersonSessionLock.cs` (#858 pattern)
- Pre-auth allowlist and `no-store` filter — `PreAuthAllowlist.cs`, `NoStoreEndpointFilter`
- Org audit — `OrgAuditEvent` (dual-write target)
- Sweep test — `Pulse.WebApi.Tests/Data/OrganizationScopeSweepTests.cs` (new `PlatformScope` exemption)
- Role matrix test — `RoleMatrixTests` (new `platformAdmin` column)

## Wave Plan (DAG-ready)

Sizes: **S** ≈ 1–2 days, **M** ≈ 3–4 days, **L** ≈ 5–7 days (build + tests + review folds).

| Story | Stack | Files it owns | Depends-on | Can-run-with | Wave | Effort |
|-------|-------|---------------|------------|--------------|------|--------|
| 01 Foundation **[Tier-2]** | backend + frozen types | entities, migration, `Session.cs`, `PlatformAuditWriter`, `sessionResolver.ts` arm | sign-off, orchestrator clearance (§9) | 13 | P1 | L (5d) |
| 13 Host + Entra setup **[Tier-2]** | infra + docs | `infrastructure/*`, runbooks | sign-off; Dynamis IT | 01, 02, 03 | P1 | M (3d + IT lead time) |
| 02 Entra exchange **[Tier-2]** | backend | `Features/Platform/SignIn/*` | 01 | 03 | P2 | M (3d) |
| 03 Gate + isolation **[Tier-2]** | backend | `Features/Platform/PlatformAdminAuthorizationFilter.cs`, `PlatformCallerContext.cs`, middleware branch, arch + matrix tests | 01 | 02 | P2 | M (3d) |
| 04 Org reads | backend | `Features/Platform/Organizations/PlatformOrganizationQueries.cs` + DTOs | 03 | 05, 06, 07 | P3 | M (3d) |
| 05 Provision + re-invite **[Tier-2]** | backend | `Features/Ops/Organizations/*` (refactor), `PlatformProvisioningEndpoints.cs` | 03 | 04, 06, 07 | P3 | M (3d) |
| 06 Disable / enable **[Tier-2]** | backend | `OrganizationDisableService.cs`, `OrganizationSessionLock.cs`, enforcement edits (sign-in services, refresh, redemption, host resolver) | 03 | 04, 05, 07 | P3 | L (6d) |
| 07 Kill switch | backend | `Features/Platform/Admins/*` | 02, 03 | 04, 05, 06 | P3 | S (1.5d) |
| 08 Audit read + mirror | backend + infra | `Features/Platform/Audit/{Queries,Endpoints}`, `alerts.bicep` | 03 | 09 | P4 | M (2.5d) |
| 09 Break-glass ops **[Tier-2]** | backend + docs | `Features/Ops/Platform/*`, `OPERATE.md` | 05, 06, 07 | 08 | P4 | M (3d) |
| 10 Console shell + sign-in **[Tier-2]** | frontend | `features/platformAdmin/{auth,shell}/*` | 02, 03, 13; **#322 on UAT** to deploy | — | P5 | M (4d) |
| 11 Organizations pages | frontend | `features/platformAdmin/organizations/*` | 04, 05, 06, 10 | 12 | P6 | L (5d) |
| 12 Admins + audit pages | frontend | `features/platformAdmin/{admins,audit}/*` | 07, 08, 10 | 11 | P6 | M (3d) |

**Total ≈ 45 developer-days.** Critical path: 01 → 03 → 06 → 09 (backend, ~17 days) and 01 → 02 → 10 → 11
(console, ~17 days plus the #322 wait).

**File-overlap warnings for the orchestrator:**
- 05 and 09 both touch `Features/Ops/*`, but disjoint folders (`Organizations/` vs new `Platform/`).
- 06 edits several sign-in services owned by identity-auth-roles; it must not run in parallel with any open
  story in `Features/Identity/Staff` or `Features/Identity/EasyLogin` (check #835/#576 work at the time).
- 01's frozen-type change to `sessionResolver.ts` collides with anything else editing it; serialize.

### Integration seam (orchestrator-owned — never a wave story)

| Seam | File(s) | Rule |
|------|---------|------|
| Composition root (backend) | `src/Pulse.WebApi/Program.cs` | `AddPlatformAdmin()`, `MapPlatformGroup()` + the ops platform routes, added in the wave's wiring commit. Orchestrator-only, serial. |
| Composition root (frontend) | `src/frontend/src/App.tsx` | The host switch that mounts only the platform tree on `PlatformConsole:Host`. Orchestrator-only, serial, after wave P5. |
| Migration ordering | `Migrations/*` | 01's migration lands alone; no other migration in the same wave. |
