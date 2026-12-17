# Story: Engine cast toggle ("include in AI cast")

**Feature:** Persona management & cast libraries  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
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
      ops binding, bootstrap) is refused the same way, naming the persona. A human-voiced persona is never also
      voiced by the engine.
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
