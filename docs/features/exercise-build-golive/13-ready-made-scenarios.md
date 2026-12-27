# Story: Load a ready-made scenario

**Feature:** Exercise build & go-live  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Done
**Requirements:** COR-021, COR-030, PRT-031, SOC-052  ·  **Issue:** none
**Stack:** fullstack  ·  **Review tier:** Tier-2 (isolation)

## Context
Setting up a believable exercise by hand takes a day: accounts, everyday posts, news stories, an AI scenario, and an inject
list in Cadence whose sources match the accounts. Pulse and Cadence now ship three complete, fictional exercises under the
same keys (`dark-switch`, `red-signal`, `quiet-line`), so a planner can load both halves and run them.

## Acceptance Criteria
- [x] Given a planner in an exercise in build or staged, when they load a scenario, then its accounts (with pictures), opening posts, news stories and AI scenario are added through the services staff already use, and Social and News are on.
- [x] Given a scenario was loaded, when it is loaded again, then only what is missing is added. Staff edits, removed posts and an AI scenario of their own are kept.
- [x] Given an exercise already holds one ready-made scenario, when another is loaded, then it is refused with the reason and nothing is written.
- [x] Given a live, paused or ended exercise, then loading is refused.
- [x] Given an exercise that starts during a load, then the load stops and says so. Starting never waits for a load.
- [x] Isolation (COR-001): the exercise comes only from the session. A load never reaches another exercise.
- [x] Only a planner can list or load (a controller, evaluator, org admin and participant are refused).
- [x] Verification (SOC-052): each scenario has an unverified lookalike of an official account, and the AI never posts as it.
- [x] Loading does not turn live AI on.
- [x] Nothing participants see says exercise, drill, simulation or inject.
- [x] Accessibility (NFR-001): states use icon plus words; results are announced.
- [x] User guide: `planner-guide.md`.

## Out of Scope
Removing a loaded scenario; content for the Weather site or the Press Room; editing a scenario file in the app; loading from
Cadence.

## Technical Notes
- Files: `src/Pulse.WebApi/Features/ReadyScenarios/Packs/{key}.json`. Add a file to add a scenario; `ReadyScenarioPackTests` checks it.
- A handle used by a Cadence inject's **Source** must be a persona in the pack with the same key.
- News stories carry `ExternalSource = pulse-ready-{key}` and a stable `ExternalRef`. Never rename a ref.
- The AI scenario says only what a resident knows at the start. Never put a later inject in it: AI accounts would post it early.
- One load at a time per exercise (`SqlApplicationLock` on a connection of its own).
- "Loaded" means one of its stories is here, or at least half of the accounts only it has. One account that staff made under the same handle does not count.
- Not one transaction: the publish funnel saves and broadcasts story by story. Repeating the load finishes a stopped one.

## Tests
`ReadyScenarioPackTests` (files), `ReadyScenarioLoadTests` (real host and SQL), `RoleMatrixTests` row,
`ReadyScenariosPanel.test.tsx`.
