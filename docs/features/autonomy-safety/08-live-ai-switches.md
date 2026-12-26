# Story: Live-AI switches per organization and per exercise

**Feature:** Autonomy & safety  ·  **Epic:** E8  ·  **Phase:** 2 (v1)  ·  **Status:** In Progress — built; DoD needs verified-in-UAT
**Requirements:** ADP-042, NFR-005 / ADP-025  ·  **Issue:** none yet

## Context
Whether live AI could run was a deployment decision only. Product owner decision, 26 Dec 2026: it must be
possible to turn AI on or off per organization and per exercise.

Live AI runs only when all three are true:

1. the deployment is configured with a live provider and passes its governance check at startup;
2. `Organization.LiveAiEnabled`;
3. `Exercise.LiveAiEnabled`.

The switches only ever reduce egress. They cannot make an unapproved provider reachable.

## Acceptance Criteria
- [x] An org admin reads and sets the organization switch (`GET`/`PUT /api/org/live-ai`). No other role can.
- [x] A planner sets the exercise switch (`PUT /api/staff/live-ai`); staff assigned to the exercise can read it.
- [x] Neither request names an organization or exercise. The target is always resolved by the server.
- [x] A new organization starts off. A new exercise starts on, so it follows its organization.
- [x] The migration turns the switch on for organizations that already have exercises, so they do not change.
- [x] While either switch is off, no call reaches a live provider, and the engine drafts nothing. It does
      not fall back to sample text, which would post content unrelated to the scenario.
- [x] While either switch is off, an expired countdown is held and never auto-sent. A person can still
      approve a draft.
- [x] Persona-history AI drafting answers 503 and says AI is turned off.
- [x] The switches are read from the database for each call, so a change applies at once and survives a
      restart. A read that fails refuses the call.
- [x] Each real change is audited: `org.live_ai.updated` and `exercise.live_ai.updated`.
- [x] On a deployment set to `Fake`, the switches have no effect and the panels say so.
- [x] The state is shown as an icon and words, never colour alone (NFR-001).

## Out of Scope
- Choosing a provider or model (`docs/features/engine-runtime/PROVIDER-GOVERNANCE.md`).
- Replacing the controller's kill switch (story 03) or **Cut to Fake** (story 07). Both still work.
- The Cadence app, which has no AI features.
