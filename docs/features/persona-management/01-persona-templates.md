# Story: Persona templates (create / edit / clone / archive)

**Feature:** Persona management & cast libraries  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Complete (PR #965)
**Requirements:** COR-020 (SOC-054)  ·  **Design decisions:** none  ·  **Issue:** #53

## Context
Planners create, edit, clone, and archive **persona templates** with: name, handle, avatar, bio,
persona type, verification flag, audience magnitude band (SOC-054), voice/personality notes (drives E8
and controller ghost-writing), and optional backstory. Voice-profile quality is Phase-1-critical — the
Phase-2 engine is only as believable as these notes (COR-020).

**Seed delivered (Social E2 prerequisite):** `features/personas/{types.ts,personaTemplates.ts}` landed
as a minimal mock seed so the Social (E2) build (`posts/02`, `posts/03`) has believable authors to
render/attribute — it is **not** a build of this story's full ACs. Delivered: the `PersonaTemplate`
model, type-driven verification defaults, and the Fairhaven organization's template library, including
the SOC-052 verified/lookalike-impersonator pair used by the PostCard tests. Tests:
`features/personas/types.test.ts`. Remaining before this story can flip to Complete: the
`PersonaTemplateEditor` staff CRUD UI (create/edit/clone/archive), and the .NET backend — neither
exists yet; there is no way for a planner to actually author a template today.

## Acceptance Criteria
- [ ] Planners can create/edit/clone/archive a `PersonaTemplate` in the org library with all fields:
      name, handle, avatar, bio, type, verification flag, audience-magnitude band, voice notes,
      optional backstory.
- [ ] Persona **type** (news outlet / agency / weather-scientific / citizen / influencer / business /
      bad actor) drives default profile styling, verification defaults, and (later) E8 behavior profile.
- [ ] Templates are org-scoped and reusable across exercises (they are not exercise-scoped; instances
      are — exercise-isolation story 03).
- [ ] Voice/personality notes are a first-class, prominent field (Phase-1-critical for E8).

## Out of Scope
Cast assembly/seeding (story 02); mid-exercise quick-create (story 03); the engine that consumes voice
notes (E8); avatar library internals (story 05).

## Technical Notes
Staff world (COBRA). Template lives in the Organization library. Audience magnitude band per SOC-054.
See implementation.md (story 01).

## Dependencies
Organization/library; exercise-isolation story 03 (instances). Feeds E7 persona-operation + E8.

## Tests
- Integration: CRUD + clone/archive on a template with all fields; type drives verification defaults.

## Scope update 2026-10-16 (ADMIN-IDENTITY-MODEL)

Source: [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §6.1, §8.2 (Tier-2 signed off by Tom, 2026-10-16). Wave A4.
- [ ] **Persona create service.** There is no staff persona-create endpoint today; add `POST /api/staff/personas` (planner or controller; evaluator refused), reused by the content-pack applier. Create/edit/clone/archive carry a persona **archive column** (soft; nothing hard-deleted, XC-010).
- [ ] Foreign-exercise and foreign-org persona ids return the bare 404.
- [ ] User guide (C5 docs-as-done): `docs/guide/planner-guide.md` is updated in the same PR, or the PR states "no guide impact".

## Build decisions 2026-12-16 (Tom) and contract

Builds on #55 (story 03, PR #956): `POST /api/staff/personas`, `PersonaCreateService`, the handle rule
(`PersonaHandleRule`), the type → kind / default-band table (`PersonaTypeDefaults`) and the Settings → Personas section.

**Decisions**
1. **Voice notes and backstory** live on the template **and** are copied onto each exercise `Persona` (new columns),
   editable in Edit persona. The console's PERSONA CONTEXT panel and the engine read the persona's own copy.
2. **Library home:** a **Persona library** page in the staff org area. **Write** (create, edit, clone, archive,
   restore): an `orgAdmin` session, or a staff user holding a `planner` assignment on any exercise of the org.
   **Read:** any live staff session of the org. Evaluators and controllers without a planner assignment read only.
3. **Snapshot, never live-linked:** creating a persona from a template copies the template's fields; later template
   edits never change an existing persona. Settings → Personas gets **Save to library** (persona → new template).
4. **Archive (soft, restorable, XC-010)** for templates and personas, in this story.
5. Defaults (orchestrator): a template handle follows the persona handle rule and is unique per organization,
   case-insensitive, archived templates included. Clone appends `_copy` (then `_copy2`, … ; the base is cut so the
   result stays ≤ 30). **Template avatars wait for #57** (the bundled library): an exercise `MediaAsset` cannot belong
   to an org-wide template, so templates show initials until then.

**Template model** (`PersonaTemplate`, org-scoped): `DisplayName`, `Handle`, `Kind` (derived from type), `PersonaType`,
`Verified`, `AudienceBand`, `Bio?` (≤ 512), `VoiceNotes` (required, non-blank, ≤ 4000), `Backstory?` (≤ 4000),
`ArchivedAt?`, `CreatedAt`, `UpdatedAt`, `CreatedByStaffUserId?` (logical, no FK). Unique index
`(OrganizationId, Handle)`. All free text through `PostSanitizer.Sanitize` (NFR-004). Staff-only data: never on a
participant DTO.

**Template API** (staff world; org from the server-resolved session, never the body; another org's id → bare 404):
- `GET /api/staff/persona-templates?includeArchived=false` → list (read gate).
- `POST /api/staff/persona-templates` → 201 with the template (write gate). Body: `displayName`, `handle`,
  `personaType`, `audienceBand?`, `verified?`, `bio?`, `voiceNotes`, `backstory?`. Handle taken → 409
  `"@{handle} is already used in this organization's library."` (pre-check and unique-index race).
- `PATCH /api/staff/persona-templates/{id}` → merge-patch of the same fields (handle included; same 409).
- `POST /api/staff/persona-templates/{id}/clone` → 201, the copy (archived source allowed; copy is active).
- `POST /api/staff/persona-templates/{id}/archive` and `/restore` → 200 (idempotent).

**Persona changes**
- New columns `VoiceNotes?` (≤ 4000), `Backstory?` (≤ 4000), `ArchivedAt?`. The staff DTO gains `voiceNotes`,
  `backstory`, `archived` (bool); none reaches a participant DTO.
- `POST /api/staff/personas` accepts optional `templateId`, `bio`, `voiceNotes`, `backstory`. A `templateId` must
  name a template of the caller's org (else 400, unknown-id text); the server records `PersonaTemplateId` and stores
  the body's values (the client pre-fills from the template; the snapshot is what was sent).
- The persona PATCH accepts `voiceNotes` and `backstory` (null clears).
- `POST /api/staff/personas/{id}/archive` and `/restore` (persona gates: planner or controller, read-only denied).
  Archive is refused with 409 `"This persona is a participant's account and cannot be archived."` while an active
  participant enrollment names it. An archived persona: stays in the participant projection (its posts still
  render and its profile resolves), is **left out of** `GET /api/personas` staff list unless `?includeArchived=true`,
  is refused by the MSEL import (`"persona '@x' is archived."`), is never cast by the engine, and keeps its handle.
- `POST /api/staff/personas/{id}/save-to-library` → 201 with a new template built from the persona (planner or
  controller of this exercise **and** the template write gate); handle taken in the library → the template 409.

**Engine.** When the engine builds a persona's voice, it uses `Persona.VoiceNotes` when non-blank, else the seed
catalog's. The cast seeder writes the catalog's voice notes (and backstory, if any) onto a seeded persona whose
`VoiceNotes` is null, so live personas show real notes. Archived personas are excluded from the eligible cast.

**Telemetry.** Persona archive / restore / save-to-library are controller actions: the console emits one
`steering_action` each (`persona_archive`, `persona_restore`, `persona_save_template`). Template-library actions are
outside any exercise, so they write an operational log line only (no XC-004 event).

**Migration (one).** `PersonaTemplates` gains the columns above (existing rows backfilled to type `citizen`, kind
`human`, band `nano`, empty voice notes made valid as `"(none yet)"`, timestamps = migration time) and the unique
index; `Personas` gains `VoiceNotes`, `Backstory`, `ArchivedAt`.
