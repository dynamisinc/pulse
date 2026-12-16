# Story: Mid-exercise persona creation (≤60s)

**Feature:** Persona management & cast libraries  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** COR-022  ·  **Design decisions:** none  ·  **Issue:** #55

## Context
Personas can be created mid-exercise by controllers in **≤60 seconds** (name, handle, type, avatar
pick) — supporting E7's "spin up personas in response to unexpected participant behavior" (COR-022).
This is the E1 data/create capability behind the E7 console quick-create UI (persona-operation/05).

## Acceptance Criteria
- [ ] A controller can create a usable `Persona` in the active exercise in ≤60s with just name, handle,
      type, and avatar.
- [ ] The new persona is exercise-scoped (exercise-isolation), immediately usable, and enrichable later
      via template fields (story 01).
- [ ] Handle uniqueness is enforced per-exercise (§7 Q3, **resolved**: per-exercise, case-insensitive). The
      database constraint already exists (`IX_Personas_ExerciseId_Handle`, `backend-host/03`) — this story adds
      the pre-write validation and its error surface, so a taken handle never reaches a raw
      `DbUpdateException`.
- [ ] The create is a controller action, logged (XC-004), staff-only (XC-002).

## Out of Scope
The console quick-create UI (E7 persona-operation/05, which calls this); full template authoring
(story 01).

## Technical Notes
Provides the create capability the E7 console surfaces. Writes a Persona (not a template). See
implementation.md (story 03).

## Dependencies
Story 01 (persona fields); exercise-isolation. Consumed by E7 persona-operation/05.

## Tests
- Integration: quick-create yields a usable exercise-scoped persona; per-exercise handle uniqueness
  enforced.

## Scope update 2026-10-16 (ADMIN-IDENTITY-MODEL)

~~Closed as a duplicate of closed #18.~~ **Corrected (Copilot review 6):** #18 was closed as a duplicate *of #55*, so **this story (#55) is the surviving owner of COR-022** and stays open (wave A4). It builds on the persona create service from story 01: mid-exercise creation in ≤60s from the controller console.

## Build decisions 2026-12-16 (Tom) and contract

Scope: #55 now also covers the console quick-create (`persona-operation/05`; #18 was closed into #55) and is
JD-02 of the 12 January 2027 demo (feature #926): the customer's agencies and outlets are created as personas
whose handles match the Cadence MSEL (#942) and survive the demo reset (#945).

**Decisions**
1. **Fields:** display name, handle, persona type, avatar (upload or library), verified, and audience size
   (defaulted by type). `Kind` is derived from the type, never asked. Bio and location stay in Edit persona.
2. **Handle rule:** a leading `@` is stripped; then 1–30 of `A–Z a–z 0–9 _`. Unique per exercise,
   case-insensitive (the existing `IX_Personas_ExerciseId_Handle`).
3. **Entry points:** "+ New persona" in the console persona search (Ctrl+K), and a **Personas** section in
   Exercise Settings (list + New + Edit).
4. **Typos:** a staff-created persona's handle stays editable **until the persona is first used**; after that it
   is immutable like every other handle.
5. **Not in the AI cast:** every staff-created persona is written `Castable = false`.

**Type → kind and default audience band**

| personaType | kind | default audienceBand |
|---|---|---|
| `agency` | `org` | `large` |
| `news-outlet` | `org` | `large` |
| `weather-scientific` | `org` | `mid` |
| `business` | `org` | `mid` |
| `influencer` | `human` | `mid` |
| `citizen` | `human` | `nano` |
| `bad-actor` | `human` | `micro` |

**`POST /api/staff/personas`** (staff world; same gates as `PATCH /api/staff/personas/{id}`: staff session
assigned to the resolved exercise → planner or controller → read-only denied; not lifecycle-gated). JSON body:

```json
{ "displayName": "Kestrel Water Authority", "handle": "@KestrelWater", "personaType": "agency",
  "audienceBand": "large", "verified": true, "avatarMediaId": "…guid…" }
```

- `displayName`, `handle`, `personaType` required; `audienceBand` optional (type default); `verified` optional
  (false); `avatarMediaId` optional (must be an image `MediaAsset` in the same exercise, same rule and message as
  the PATCH). Unknown properties → 400. Display name: same rules, sanitizer and limit as the PATCH.
- Written: `Castable = false`, `PersonaTemplateId = null`, `JoinedAt = Persona.DefaultJoinedAt`,
  `AudienceMagnitude = PersonaCastSeeder.DeriveAudienceMagnitude(band, handle)`,
  `CreatedByStaffUserId = <session staff user>`; bio, location, banner null.
- **201** with the `StaffPersonaResponseDto` read-back (signed `avatarUrl`). No `Location` header: there is no GET
  at `/api/staff/personas/{id}` (review fold).
  **400** plain JSON string (invalid body). **409** plain JSON string when the handle is taken in this exercise,
  `"@{handle} is already used in this exercise."`, both from the pre-write check and from a unique-index
  violation on a race (never a 500). 401 / 403 / 415 as the PATCH.
- No server telemetry (DP-9); the console emits `steering_action { action: 'persona_create' }`, target
  `{ persona, id }`. The server writes an operational log line (ids only).

**Handle edit (PATCH extension).** The merge-patch gains an optional `handle` field. Allowed only when the persona
has `CreatedByStaffUserId` set **and is unused**: no `Post` authored by it, no `InjectItemPost`, `NoisePost`,
`PostReaction`, `Follow` (either side), `ContentItem` byline or `Outlet` pairing (soft-deleted rows count), **active**
`Enrollment`, `Session`, or another persona whose `ImitatesPersonaId` names it. Otherwise **409** `"This handle can no longer change: the persona has already been used."`. A seeded
persona's handle is never editable (409, same text). Same handle rule and uniqueness (its own handle in another
case is allowed). The magnitude is re-derived from the new handle. Resending the current handle is no change. **Accepted race:** the
unused check and the save are not atomic; a post committing in between is harmless, because posts reference the
persona by id and staff-created personas are never cast (no handle-keyed engine row). A session with no staff user
id cannot create (401).

**DTO.** `StaffPersonaResponseDto` gains `createdByStaff: boolean` (true when `CreatedByStaffUserId` is set), so
the edit dialog knows whether to offer the handle field. Never on a participant DTO (XC-002).

**Migration.** `Personas.CreatedByStaffUserId uniqueidentifier NULL`, a logical reference with no foreign key
(staff users can be deleted). No backfill: every existing row stays null (seeded / roster / ops personas).
