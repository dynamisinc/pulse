# Feature: Persona management & cast libraries

**Epic:** E1 — Platform Core & Exercise Isolation  ·  **Phase:** 1  ·  **Feature ref:** F1.3
**World:** staff  ·  **Issue:** #40

## Summary
The reusable population model: org-library persona templates (with the voice notes that make the E8
engine believable), named casts for one-click seeding, mid-exercise persona creation, backdated
background history, and a bundled avatar library. Rich enough to populate a believable world, reusable
enough to make setup fast.

## Requirements covered
COR-020, COR-021, COR-022, COR-023, COR-024 (with SOC-054 audience magnitude, COR-053 scenario-time
for backdated content, XC-005 persona attribution).

## Design references
D0 foundations. Voice-profile quality is Phase-1-critical because the Phase-2 engine (E8) is only as
believable as these notes (COR-020).

## Stories
| # | Story | Requirement(s) | Status | Issue |
|---|-------|----------------|--------|-------|
| 01 | Persona templates (create/edit/clone/archive, voice notes) + persona archive | COR-020 | Complete (PR #965) | #53 |
| 02 | Casts & one-action seeding with derived state | COR-021 | Complete (PR #980) | #54 |
| 03 | Mid-exercise persona creation (≤60s) (A4; #55 is the surviving owner of COR-022, and #18 was closed as its duplicate; also covers persona-operation/05) | COR-022 | Complete (PR #956) | #55 |
| 04 | Pre-exercise backdated post history | COR-023 | Complete (PR #982) | #56 |
| 05 | Bundled avatar library + upload | COR-024 | Complete (PR #973) | #57 |
| 06 | Content pack upload and apply (pulse.demopack.v1) (A4, Tier-2) | COR-020, COR-021, COR-023, COR-024 | Not Started | #582 |
| 07 | Engine cast toggle ("Include in AI cast"; bound personas leave the cast) | COR-021, XC-002, XC-004 | Complete (PR #978) | #971 |

## Dependencies
Exercise-isolation (Persona/PersonaTemplate multi-instance, COR-003); org-library ownership
(Organization). Feeds E7 persona-operation (the console operates these) and E8 (voice notes drive
generation). The persona READ endpoint (`GET /api/personas`, Social API B1) now exists; this feature's
management/write backend — template CRUD, a cast-seeding API, persona create — is not built yet (the
engine-side cast seeder #325 is the current persona-seeding path, not a management API).

## Design notes
Staff world. Persona *types* (news outlet, agency, citizen, influencer, business, bad actor) drive
default styling, verification defaults, and E8 behavior profiles. Voice/personality notes are the
Phase-1-critical asset. Backdated content renders under the scenario-time rule (COR-053).

## Scope update 2026-10-16 (ADMIN-IDENTITY-MODEL)

Source: [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §6.1, §10. Stories **01, 02, 05** are amended (persona create service, archive column, idempotent seeding via `ContentPackItem`, avatars pass the re-encode pipeline). Story **03 (#55) stays open**: it is the surviving owner of COR-022 (#18 was closed as its duplicate) and builds on story 01's create service. New 06 is wave A4.
