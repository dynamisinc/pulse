# Story: Casts & one-action seeding with derived state

**Feature:** Persona management & cast libraries  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Complete (PR #980)
**Requirements:** COR-021  ·  **Design decisions:** none  ·  **Issue:** #54

## Context
Planners assemble templates into named **Casts** (e.g. "Mid-size US city baseline: 2 news outlets, 6
agencies, 40 citizens") and seed an exercise with a cast in one action; seeding instantiates personas
with believable **derived state** — varied follower counts, join dates predating the exercise
(COR-021).

**Seed delivered (Social E2 prerequisite):** `features/personas/{casts.ts,seedCast.ts,personaService.ts}`
landed as a minimal mock seed so the Social (E2) feed/post surfaces have exercise-instanced personas to
render — it is **not** a build of this story's full ACs. Delivered: a named `Cast` model, a one-action
`seedCast()` that instantiates a cast's templates into exercise-scoped personas with derived follower
counts (from audience-magnitude bands, SOC-054) and pre-exercise join dates (rendered in scenario time,
COR-053), and a `usePersonas()` hook for consumers. Tests: `features/personas/seedCast.test.ts`,
`features/personas/personaService.test.ts`. Remaining before this story can flip to Complete: the
`CastBuilder` staff UI (assemble/edit a cast's membership) and the actual staff-triggered backend
seeding action — neither exists yet; `seedCast()` today is a data function, not a reachable staff
action.

## Acceptance Criteria
- [ ] Planners can assemble persona templates into a named Cast and edit its membership.
- [ ] Seeding an exercise with a Cast is a **one action** that instantiates all its personas as
      exercise-scoped instances (exercise-isolation story 03).
- [ ] Seeded personas get believable derived state: varied follower counts (from audience-magnitude
      bands, SOC-054) and join dates predating the exercise (rendered in scenario time, COR-053).
- [ ] Seeding is a staff/planner action, exercise-scoped and staff-only.

## Out of Scope
Template authoring (story 01); backdated post history (story 04); the audience-magnitude formula itself
(defined with SOC-054 in E2).

## Technical Notes
Staff world. One-action seed = instantiate cast → personas with derived state. See implementation.md
(story 02).

## Dependencies
Story 01 (templates); exercise-isolation story 03 (instances); SOC-054 (magnitude). Makes setup fast.

## Tests
- Integration: seeding a cast instantiates all personas with varied followers + pre-exercise join
  dates.

## Scope update 2026-10-16 (ADMIN-IDENTITY-MODEL)

Source: [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §6.1 (Tier-2 signed off by Tom, 2026-10-16). Wave A4. Cast seeding goes through the same persona create service and `ContentPackItem` idempotency as the content-pack applier (story 06): re-seeding updates in place and never duplicates.
- [ ] User guide (C5 docs-as-done): `docs/guide/planner-guide.md` is updated in the same PR, or the PR states "no guide impact".

## Build decisions 2026-12-17 (Tom) and contract

**Tom's answers.**
1. **Casts live in the organization library**, beside templates: a named, reusable set of the organization's templates.
2. **Re-seed adds missing personas only.** A template whose handle already exists in the exercise (any persona,
   archived included) is skipped and left exactly as it is; staff edits win (the #971 rule). No update in place, so
   this story needs no `ContentPackItem` (that stays with story 06, on hold).
3. **Seeding is allowed in build and staged.** Live, paused, completed and archived exercises refuse it; once live,
   personas come one at a time through mid-exercise create (story 03).
4. **AI cast:** the seed dialog has one "Include these personas in the AI cast" checkbox, off by default. Seeded
   personas then go through the story 07 switch (audit, live cast); a bound or archived persona never joins.

**Data (migration `PersonaCasts`, additive).**
- `PersonaCast` (`IOrganizationScoped`): `Id`, `OrganizationId`, `Name` (required, 1–80, unique per organization
  case-insensitively, archived included), `Description` (optional, ≤500), `ArchivedAt?`, `CreatedAt`, `UpdatedAt`,
  `CreatedByStaffUserId?`.
- `PersonaCastMember`: `CastId` + `PersonaTemplateId` (composite key), `Order` (int). Cascade delete from the cast;
  Restrict from the template (templates are only archived, never deleted). A template belongs to a cast at most once;
  a cast holds at most 200 members; every member must be a template of the same organization.

**Routes (org library; the template library's read and write gates).**
- `GET /api/staff/persona-casts` → list (id, name, description, memberCount, archived, updatedAt), archived last.
- `GET /api/staff/persona-casts/{id}` → cast + ordered members as template summaries (id, displayName, handle,
  personaType, audienceBand, archived).
- `POST /api/staff/persona-casts` `{ name, description?, templateIds[] }` → 201. `PATCH /{id}` (any of the three;
  `templateIds` replaces membership in the given order). `POST /{id}/archive`, `POST /{id}/restore`.
- Refusals in words: duplicate name 409 "A cast named '{name}' already exists in this organization."; unknown or
  another organization's template 400 "Template {id} is not in this organization's library."; over 200 members 400;
  unknown field 400 naming the allowed fields; another organization's cast → bare 404.

**Seed (exercise-scoped).** `POST /api/staff/personas/seed-cast` `{ castId, includeInAiCast }` on the persona admin
writable group (planner or controller in the exercise, read-only denied).
- Lifecycle not build/staged → 409 "Casts can be seeded while the exercise is in build or staged. Once it is live,
  add personas one at a time with New persona."; archived cast → 409 "This cast is archived. Restore it before
  seeding."; unknown or another organization's cast → 404.
- For each member in order: archived template → skipped ("template archived"); handle already in the exercise →
  skipped ("already in this exercise"); otherwise created through `PersonaCreateService` from the template (bio,
  voice notes, backstory, type, band, verified, the template's avatar copied best-effort, `PersonaTemplateId` set)
  with derived state: `AudienceMagnitude` from the band (existing), and **`JoinedAt = DeriveJoinedAt(type, handle)`**
  (varied, before the exercise; bad actors days old), not the fixed default. With `includeInAiCast`, each created
  persona is switched on through the story 07 cast switch (audit reason `seed`).
- All creates commit together (one transaction); an unexpected failure creates nothing. Avatar copy failures never
  fail the seed.
- `200` `{ created: [{ personaId, handle, displayName }], skipped: [{ templateId, handle, reason }] }`.
- Audit: one `OrgAuditEvent` `org.persona.cast-seeded` (cast id, created and skipped counts). The console emits
  `steering_action` `persona_cast_seed` `{ castId, created, skipped, includeInAiCast }`.

**UI.**
- Persona library page gains a **Casts** section: list, create/edit dialog (name, description, pick and order
  templates; archived templates shown as such), archive/restore. Read-only for library readers.
- Planner Personas panel gains **Seed from cast**: pick a cast, the AI cast checkbox, a preview of what will be
  created vs skipped (computed in the client from the cast detail and the exercise persona list; no dry-run route),
  then one action; the result lists created and skipped in words. Hidden outside build/staged
  with the reason shown.
- Planner guide updated. The mock `casts.ts`/`seedCast.ts` stay for mock mode only.

**As built (deviations from the contract above).**
- `PersonaCastMember` → `PersonaCast` is **Restrict**, not Cascade: XC-010's schema test forbids cascade paths. No cast
  delete path exists; a membership replace deletes the dropped rows itself.
- `description` is always returned as a string (empty when unset).
- Extra refusals: a template listed twice → 400 "Template {id} is listed more than once."; `templateIds` is required on
  create (an empty list is allowed). Legacy `scheduled` exercises count as build for seeding.
- Seed from cast is **disabled** (not hidden) outside build/staged, with the reason shown beside it.
- A template the persona create rules refuse is skipped ("template could not be created") rather than failing the seed.
- A failed seed deletes the avatar copies it made; a lost handle race discards its copied avatar. Concurrent cast edits
  answer 409 "This cast was changed by someone else. Reload it and try again." A loop fault after the commit is logged
  and the seed still answers 200.
