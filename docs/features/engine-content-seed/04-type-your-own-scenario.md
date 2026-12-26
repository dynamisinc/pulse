# Story: Staff type the scenario the AI plays  `[backend]` `[frontend]` `[TIER-2 schema]`

**Feature:** engine-content-seed  ·  **Epic:** E8  ·  **Phase:** 2  ·  **Stack:** full  ·  **Status:** Complete
**Requirements:** ADP-011, ADP-020, CTL-034, COR-001, XC-004, NFR-001  ·  **World:** staff (COBRA)

## Context
Until this story the engine knew one situation, the Fairhaven water problem built into `StarterStorylineFactory`, and only
an operator with the bootstrap secret could start it. A restart lost it. A customer with any other scenario saw AI posts
about water.

Exercise Settings > Live AI now has a form: what has happened, what the public is worried about, what officials should say,
an optional hashtag, how long officials have, and how fast worry grows.

## Acceptance Criteria
- [x] A planner or controller saves the text with `PUT /api/staff/scenario`; any staff member of the exercise reads it with
  `GET`. Other roles are refused. The exercise comes only from the session.
- [x] Each field is sanitized and reduced to one line, because it goes into the prompt. A bad field is a 400 that names it,
  and nothing is stored.
- [x] In a live exercise a save starts the new story at once. Before that it is only stored, and starts when the exercise
  goes live. At EndEx it stops; reopening resumes it.
- [x] After a restart the story comes back by itself where it was (storyline, intensity, phase, last official response).
- [x] The operator seed never replaces a scenario staff typed. With none typed, it still stores and starts the sample.
- [x] The screen says in words whether the AI is playing the scenario, and what to do when it cannot: live AI is off, or no
  persona is in the AI cast.
- [x] Each save writes one `exercise.scenario.updated` event with who saved it. The event carries no scenario text.
- [x] The offline provider writes general lines for a scenario that is not the sample.

## Limits
- One story per exercise.
- AI drafts already waiting for review when the scenario changes stay in the queue; the screen says so.
- Storage is `ExerciseScenarios`, one row per exercise.
