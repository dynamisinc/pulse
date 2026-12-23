# Story: Portal config API (masthead and modules)

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review (PR #813)
**Requirements:** PRT-002, PRT-003, COR-030, COR-066, XC-001, XC-002, XC-004  ·  **Design decisions:** D2-001, D2-005  ·  **Issue:** #769
**Stack:** backend  ·  **World:** foundation (serves the participant portal; staff write)  ·  **Wave:** 2  ·  **Effort:** M

## Context
PRT-002: a configurable masthead with a templated default ("[City] Today"); PRT-003: a planner-configurable module list where sections for disabled channels hide cleanly. This story serves `GET /api/portal` to
participants and `GET|PUT /api/portal/config` to staff. Per-exercise branding is by construction: the name, logo and bounded token overrides are all exercise-scoped rows (COR-066); no fixed trademark exists.

## Acceptance Criteria
- [x] **Defaults without a row.** Given an exercise with no `PortalConfig`, when a participant calls `GET /api/portal`, then it returns the default masthead (`"{CityName} Today"` when a city is set, otherwise the neutral `"Local Today"`, Q-E3-1), layout `anchor`, and the default module order `topStories, socialStream, pressLatest, weather, trending`, without writing a row.
- [x] **Clean hiding (PRT-003, D2-005).** Given `modules` stored in any order, when the participant reads, then the response lists only modules whose source channel is enabled by `IChannelEnablement` (F08) and `enabled: true` in config, in stored order; a module for a disabled channel is absent from the payload, not flagged.
- [x] **Gate.** Given the `portal` channel is disabled, when a participant calls `GET /api/portal`, then it is the same 404 as an unknown route; a staff session can still `GET|PUT /api/portal/config` (planners prepare before enabling, like F08).
- [x] **Staff write.** Given a controller or planner, when `PUT /api/portal/config` carries `version`, then a stale version is `409`; an evaluator is `403`, a participant `401` (the staff filter), or `403` from the lifecycle gate outside staged/live/paused (see build note); `layoutKey` outside the PC-1 allowlist, a name over 60 characters or `ModulesJson` over 4 KB is `400`.
- [x] **Logo and overrides are isolated.** Given `logoMediaId` from another exercise or a non-image asset, then the write is refused (`400`, no existence leak); given `skinOverrides`, then they pass F03's public `ISkinOverridesValidator` (allowlist, `ext.portal` namespace, 4 KB cap, CANNOT-list structurally unreachable; FU-4b resolved) — no private or stricter copy of the allowlist.
- [x] **No leakage and no exercise id.** Given the participant response, then it carries no `version`, `actingHumanId`, wall clock or staff-only field (XC-002) and no route or body accepts an `exerciseId`; a cross-exercise attempt cannot name another exercise.
- [x] **Audit and telemetry.** Given a successful staff write, then `portal_config_changed` is emitted in the same unit of work with the staff actor and `payload.fields` (names only, no values).

## Build notes (story 03, #769)
- A participant calling the staff routes gets **401**, not 403: the prescribed `EngineCockpitStaffAuthorizationFilter` refuses any non-staff session with 401 (403 is for staff not on the exercise). An evaluator gets 403.
- `cityName` is capped at 54 characters so `"{CityName} Today"` fits the 60-character masthead limit.
- The `PUT` replaces the whole config; an empty `modules` list is a 400 (hide every module by sending each with `enabled: false`). A `PUT` that changes nothing writes nothing (no version bump, no event).
- The staff `GET` lists every module id; one the row does not name is appended as `enabled: false`.

## Build notes (revival, 2026-12-22)
- Merged `origin/main` (606 commits behind). Only `Program.cs` conflicted. Resolved additively: story 04's
  `AddPortalResources()` / `MapPortalResources()` lines stay as main has them, and `AddPortal()` / `MapPortal()` are
  added beside them. `AddPortal`/`MapPortal` do not call into the resources seam, so no route or service is registered
  twice. `PortalCompositionRootWiringTests` now also checks that no `/api/portal*` route is mapped twice and that
  `AddPortal()` does not register `IPortalResourceService`.
- Folded story 04's body convention: `PUT /api/portal/config` reads its body inside the handler, after the staff and
  role filters. A participant or evaluator sending a malformed body (or one missing a `required` member) now gets
  `401`/`403`, not a binding `400`. A missing or malformed body from an admitted caller is still `400`.
- Main's participant-write sweep (`ParticipantWriteRouteCoverageTests`, #661) flagged `PUT /api/portal/config` as an
  unguarded participant write. It is a staff write, so `/api/portal/config` joins `NotParticipantWritePrefixes` beside
  story 04's `/api/portal/resources`. It is not `/api/portal`, so a future participant portal write is still swept.
- Re-checked against main: `IChannelEnablement`/`RequireChannelEnabled`, `ISkinOverridesValidator`,
  `EngineCockpitStaffAuthorizationFilter`, `ExerciseRoleFilter`, `PortalLimits` and the Portal `Contracts`/`Data` are
  unchanged or source-compatible. Main's org-scope route sweep (#602) covers the three routes with no allowlist entry:
  an org-scope session has no exercise scope, so the channel gate (`GET /api/portal`) answers its bare `404` and the
  staff filter (`/api/portal/config`) answers `401`. That sweep needs Docker and was not run locally.
- The deviations above are kept: a participant on the staff routes is `401`, `cityName` caps at 54, `PUT` replaces
  the whole config, empty `modules` is `400`.
- Lifecycle follow-up for the orchestrator (not this story): a config edit after EndEx still succeeds and emits
  `portal_config_changed` into the ended exercise's telemetry, because staff are exempt from the lifecycle gate.
- `skinOverrides` that F03's validator or serializer cannot handle (a duplicate key throws `ArgumentException`, a lone
  surrogate `InvalidOperationException`) are now a `400` ("skinOverrides is not valid JSON."), caught in
  `PortalConfigWriteValidator`. The shared F03 validator is unchanged. Follow-up: `OutletWriteValidator` probably has
  the same flaw (a `500` on those bodies).
- Staff `GET|PUT /api/portal/config` now also returns `logoMediaId`, the stored logo id. It is set even when the logo
  cannot be signed (the `logo` object is then `null`), so the console's full-replace `PUT` cannot erase the logo after
  a signing fault. It is an additive field, optional in the TS guard, and noted in PC-3.
- `PUT /api/portal/config` caps the body at 32 KiB (`413` above it). A body with an unsupported `charset` is a `400`.
- Lifecycle gate (orchestrator decision, cold review): `/api/portal` is now in `ExerciseLifecycleGatedRoutes.Paths`,
  next to `/api/press`. It covers `GET /api/portal`, `/api/portal/config` and 04's `/api/portal/resources*`. A
  participant gets `403` in `build` and `archived`; in `completed` reads are served and writes are `403`. Staff stay
  exempt, so they can still read and write the config in every state.
- The same applies to `PUT /api/portal/config`. The lifecycle gate runs before the staff filter, so a participant's
  `PUT` is `403` from the gate in `build`, `completed` and `archived`, and `401` from the staff filter in `staged`,
  `live` and `paused`. An evaluator is `403` from the role filter in every state.

## Out of Scope
The console UI (16), the portal skin tokens themselves (06), resources (04), enabling or disabling channels (exercise-configuration).

## Technical Notes
Files: `Features/Portal/Config/**`. Pattern: `OutletService` + `ParticipantShellConfigService` projection style; the `EngineCockpitStaffAuthorizationFilter` + role filter from the `InjectEndpoints` pattern. Wiring test via `WebApplicationFactory<Program>`. Orchestrator adds `AddPortal()/MapPortal()`.

## Dependencies
01, 02, F03 (`ISkinOverridesValidator`), F08. Can run with 04, 06, 07.
