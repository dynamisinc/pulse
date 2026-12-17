# Story: Engine cast toggle ("include in AI cast")

**Feature:** Persona management & cast libraries  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Complete (PR #978)
**Requirements:** COR-021 (cast control), XC-002, XC-004  ·  **Issue:** #971

## Context
`Persona.Castable` decides whether the AI engine may voice a persona: `EngineContentSeedService` and the reaction
loop's eligible cast leave non-castable personas out. The flag is stored today
([`engine-content-seed/feature.md`](../engine-content-seed/feature.md), "`Castable` is the toggle's STORAGE only"),
but no surface can change it. Seeded bad-actor rows (the SOC-052 lookalike, the low-credibility outlet) and every
staff-created persona (story 03) start non-castable, so a planner who builds a customer's agencies as personas
(#942) cannot have the engine post as them.

This story adds a staff-only switch, "Include in AI cast", that flips `Persona.Castable`. Added 2026-12-17 on Tom's
approval ("Add the story").

## Acceptance Criteria
- [ ] A staff persona view shows an "Include in AI cast" switch with its current state, labelled in words (never
      color-only), for each persona in the exercise.
- [ ] Turning the switch on sets `Persona.Castable = true`; turning it off sets it to `false`. The engine's cast
      reflects the change (on: eligible; off: never voiced again until switched back on).
- [ ] **Refused for a participant-bound persona.** Switching a persona on is refused (409, plain words) while any
      participant is bound to it. Binding a participant to a persona that is already castable (roster import,
      ops binding, bootstrap) is NOT refused: it switches the persona out of the cast and warns, naming the
      persona (Tom's decision 2 below). A human-voiced persona is never also voiced by the engine.
- [ ] An archived persona (story 01) cannot be switched on.
- [ ] **XC-002.** `castable` appears only on the staff persona DTO the switch needs. No participant DTO, export or
      participant-visible payload carries it (demo-feedback/27 relies on the staff projection staying narrow: it
      still exposes no participant binding).
- [ ] **Defaults unchanged.** Staff-created personas (story 03) still start non-castable; seeded catalog personas
      keep their catalog value.
- [ ] **XC-004 telemetry.** The console emits a `steering_action` for each flip (persona id, new value), like the
      other console steering actions.
- [ ] **Audit.** Each flip writes an audit entry: who, when (wall clock and scenario time), persona, old and new
      value.
- [ ] Exercise isolation: another exercise's persona is the bare 404; read-only sessions are denied.
- [ ] User guide (C5 docs-as-done): the planner and controller guides explain the switch, the bound-persona
      refusal and what "off" means for posts already scheduled.

## Decisions 2026-12-17 (Tom)
- **Who:** planners and controllers in the exercise (the persona admin gate); read-only sessions denied.
- **Live:** the switch applies to a running exercise at once; the engine picks it up on its next tick.
- **Switching off:** engine posts already drafted or queued for that persona are kept (controllers can still skip
  them); only new engine posts stop. Same as archive.
- **Templates:** no castable default on templates; every staff-created persona starts off.

## Out of Scope
Per-scenario cast lists and named casts (story 02); the engine's choice of WHICH castable persona posts.

## Technical Notes
Reuse the persona admin gate (`EngineCockpitStaffAuthorizationFilter`, `RequireExerciseRole`, `DenyReadOnlySessions`)
and `PersonaAdminQueries` for the bound check. The binding-side refusal lives with the archived-persona refusals
(`RosterWorkspace`, `OpsPersonaResolver`, `BootstrapService`). The engine reads the cast through `ReactionLoopHost`'s
cached filtered cast, so a flip must invalidate that cache. Beware the `Castable` EF sentinel (store default true,
`HasSentinel(true)`).

## Dependencies
Story 01 (archive, merged with #965); story 03 (staff-created personas). Related: #942 (demo customer personas).

## Tests
- Integration: flip on/off and the engine cast follows; bound persona refused both ways; archived refused;
  cross-exercise 404; read-only denied; no participant DTO carries `castable`; audit row and telemetry written.

## Engine facts and build decisions 2026-12-17 (Tom) — contract

**What the engine does today (mapped 2026-12-17).** The engine's cast is an in-memory snapshot taken at seed time
from the nine code-catalog personas (`PersonaCastSeeder.SeedAsync`, `EngineContentSeedService` ~233). `Castable` is
read only then. The live cast (`ReactionLoopRegistration.PersonasByHandle`, `ReactionLoopHost`) can exclude and
re-include SEEDED personas, but cannot admit a new one. Storyline bursts use the storyline's init-only
`ParticipatingPersonas`; ambient chatter uses the whole cast but only Resident/Helper types. A re-seed forces the
SOC-052 lookalike and the low-credibility outlet back off (`ReconcileCastableOneWay`). The engine also posts as
personas bound to participants today (the demo PIO on `@KestrelCoEM`).

**Tom's answers (2026-12-17).**
1. **Scope:** "on" means ambient chatter AND storyline bursts, live on the next tick, for any persona, including
   staff-created ones (needed for #942's customer agencies).
2. **Binding:** binding a participant to a persona switches it OUT of the AI cast (live), with a warning in the
   roster/bootstrap/ops binding result and an audit entry. The switch refuses "on" while the persona is bound. The
   seed also leaves bound personas out. (So the engine stops posting as a bound `@KestrelCoEM`.)
3. **Re-seed:** the staff choice wins. The catalog value applies only when a persona row is first created;
   `ReconcileCastableOneWay` no longer forces existing rows off. A rebuilt exercise starts from the catalog.
4. **Type map** (persona type → engine type): citizen → Resident, agency → Agency, news-outlet → Outlet,
   influencer → Outlet, bad-actor → Troll, weather-scientific → Agency, business → Helper.
5. Earlier answers stand: planners and controllers; switching off keeps already drafted/queued engine posts;
   templates carry no castable default.

**Contract.**
- `PUT /api/staff/personas/{personaId:guid}/castable` with `{ "castable": true|false }` on the persona admin writable
  group (staff filter, planner or controller, read-only denied). `200` → the staff persona DTO, which gains
  `castable`. Same value again → `200`, no audit. Unknown or another exercise's persona → bare `404`. Bound →
  `409` "This persona is a participant's account, so the AI cannot also post as it." Archived → `409` "This persona
  is archived. Restore it before adding it to the AI cast." Bad body → `400`.
- **Live cast:** off → exclude from the live cast; on → include (seeded) or ADMIT (never seeded: build the dossier
  from the row: handle, display name, voice notes, the type map above, default style, audience band from
  `AudienceMagnitude`). Admitted personas join ambient chatter (eligible types) AND the running storyline's eligible
  participants. Exclusion always wins. Restore re-includes only if the persona is castable (fixes
  `RestoreAsync`'s unconditional include).
- **Seed:** the cast and the starter storyline include every castable, unarchived, unbound persona in the exercise
  (catalog and non-catalog), so a re-seed keeps staff choices.
- **Binding paths** (`RosterWorkspace`/`RosterService`, `OpsPersonaResolver`/participant binding, `BootstrapService`):
  binding a castable persona sets `Castable = false`, excludes it live, writes the audit entry, and returns a
  warning in words: "@{handle} was taken out of the AI cast because a participant now posts as it."
- **Audit:** one `OrgAuditEvent` per change (kind `org.persona.castable-changed`; payload persona id, old, new,
  reason `toggle` or `binding`, scenario time); no server TelemetryEvent (the console emits `steering_action`).
- **XC-002:** `castable` is on the staff persona DTO only. A reflection test pins the participant DTO without it.
- **UI:** an "Include in AI cast" switch in the planner Personas panel row (beside Archive/Restore) and in the
  persona edit dialog, labelled in words with its state; refusals shown in words; emits `steering_action`
  (`persona_cast_toggle`, `{ castable }`). Planner and controller guides updated.
- **Single instance:** like archive, a live change reaches the engine loop on the instance that served it.
