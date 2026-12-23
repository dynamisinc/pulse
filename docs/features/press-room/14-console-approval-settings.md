# Story: Console approval-gate settings

**Feature:** Press Room  ·  **Epic:** E5 (with E7)  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-021 (exercise configuration of the gate)  ·  **Design decisions:** D4-007 sign-off #1 (per-exercise routing, per-org defaults), off by default  ·  **Issue:** #750
**Stack:** frontend  ·  **World:** staff (COBRA)  ·  **Wave:** 5  ·  **Effort:** S

## Context
Exercise designers decide whether the approval chain is part of the exercise and who sits on it. This small settings panel configures the story-06 settings API; the gate itself is participant paper.

## Acceptance Criteria
- [x] **Off by default.** Given a new exercise, then the panel shows "Require approval before participant releases publish: Off", and saving nothing leaves the gate off.
- [x] **Per-exercise toggle and routing.** Given the toggle on, then the controller chooses the default approver (a participant role or a specific persona/human) for the exercise; the choice is saved with a version and a 409 shows a reload prompt.
- [x] **Per-org overrides.** Given the org list, then each org can inherit the exercise default, use its own approver, or be exempt; the effective routing per org is shown as text.
- [x] **Self-approval flag.** Given routing, then "Allow author to approve own release" exists, default off, with a one-line explanation of the evaluation impact.
- [x] **Disclosure of effect.** Given the gate is on mid-exercise, then a confirm states that new releases will be held, and that already-scheduled participant embargoes are affected too: one with no approval does not publish at its time and returns to the author as a draft (story 06's publish-time gate). Staff-scheduled and already-published releases are not held. *(Wording corrected while building: the earlier "embargoes are unaffected" did not match story 06.)*
- [x] **Staff only.** COBRA components, keyboard-operable, read-only roles see values but no controls, axe clean; no participant skin.

## Out of Scope
The approval UI (10), multi-stage chains, notification routing beyond the wire, general exercise-configuration surfaces (existing feature).

## Technical Notes
Files: `features/controller/pressSettings/**`; entry registered by the orchestrator in the staff route registry or as a panel under exercise configuration. Mock-first against `GET|PUT /api/press/settings`.

## Dependencies
Story 06 (mock until live); foundation F17 for placement conventions. Can run with 08–13.

## Tests
RTL for default-off, inherit/override display, 409 handling, role-gating.

Linked tests (`src/frontend/src/features/controller/pressSettings/PressApprovalPanel.test.tsx`, one `describe` per AC, in the order above); the registry entry is covered in `features/staff/staffRouteRegistry.test.tsx`.

## Implementation notes (frontend, 2026-12-22)

- `features/controller/pressSettings/`: panel, route, service, mock, pure model, hooks. Mock-first against story 06's `GET|PUT /api/press/settings` (`USE_MOCK_DATA`).
- **Placement.** Its own staff page, `/staff/press-approval` ("Press Approval", Conduct group), not a panel under Exercise Settings: that page is planner-only and the settings API admits a controller only, so a panel there could never load.
- **Press switch (#936).** While `isChannelOffered('press')` is false (today) the registry leaves the entry out, so there is no launcher item and a typed URL goes to the role's home page; the panel also renders nothing wherever it is mounted. Nothing else changes when the switch is flipped.
- **Own approver** is written as `required: null` (it follows the exercise switch); **exempt** as `required: false`. A stored `required: true` (only possible through the API) is kept until the controller changes that org's routing, and reads as "Approval required".
- **Mid-exercise** means the exercise is live or paused (or the status is unknown). The confirm appears when approval starts OR stops being required, for the exercise or a single org. Stopping closes that org's open requests (story 06), and the confirm counts them.
- **The confirm reads the exercise state and the counts at save time** (`useFreshExerciseState`: `GET /staff/exercise-lifecycle`; the scope status in mock mode), so a StartEx by another controller is not missed. A failed or mismatched read counts as mid-exercise.
- Orgs added or removed since the page loaded are merged in, keeping unsaved edits.
- **Bounded requests.** Both settings calls time out at 10 s (`REQUEST_TIMEOUT_MS`), and the confirm waits at most 8 s for fresh counts. An edited org that leaves the list is kept and can still be saved. An older read never replaces a newer cached version.
- **A default approver is required whenever the gate is on** (story 06's 400).
- **Self-approval** follows story 06: it applies only when the author is the sole approver, and the help line says so.

## Follow-ups

- **Resolved by story 06 (head 89ad2c84):** `GET /api/press/settings` admits controller, planner and evaluator; `PUT` stays controller-only. No frontend change was needed for the roles.
- Story 06 routes to a participant role (`pio`, `participant`) or a persona. It cannot name a specific person, and has no JIC-lead or legal-reviewer role.
- The org list holds only orgs with a press newsroom or an existing override, so an org cannot be pre-configured before it has a newsroom.
- The DTO does not say whether anyone plays a persona, so the panel cannot warn that a persona approver is unstaffed.
- Resolved by story 06: each org carries `pendingCount` and `scheduledCount`.

