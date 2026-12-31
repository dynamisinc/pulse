# Story: Exercise duplication

**Feature:** Exercise build & go-live  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Built, except copying the participant roster
**Requirements:** COR-045  ·  **Design decisions:** none  ·  **Issue:** #76

## Context
Exercises are duplicable: clone an exercise's world (cast, theming, filler, scheduled content, config)
as the starting point for the next exercise — **not** participant data or conduct history. The build
investment compounds (COR-045).

## Acceptance Criteria
- [x] A planner can clone an exercise into a new exercise that copies the **world**: cast/personas,
      theming, filler/backdated content, scheduled content, and configuration.
- [x] The clone **excludes** participant accounts/data and conduct history (posts fired during conduct,
      telemetry, AAR).
- [x] The cloned exercise is a fresh, isolated instance (exercise-isolation) in Build state ready to
      adjust.
- [x] Cloning is a staff/planner action, staff-only (XC-002).

### Copilot review 2 fold (2026-10-16, ADMIN-IDENTITY-MODEL §5.5)
- [x] Duplicate copies only **setup** follows (`Follow.IsSetupContent`) between the copied personas, never conduct follows.

### Orchestrator review fold (2026-10-16)
- [x] Copied staff enrollments keep their `IsLead` flag.

### Copilot review 5 fold (2026-10-16)
- [x] Every asset a copied row references (setup-post attachments and posters, persona avatars and banners, run-sheet JSON media) is copied, **including participant-uploaded ones**. The copy has its uploader link cleared and becomes staff library media. This supersedes the earlier "clear participant-media avatars" rule. Test: staged → unstage → reuse a participant image in a setup post → duplicate; the copy's post shows the image from the new exercise's prefix.

## Out of Scope
AAR export of the source (E10); template/cast library management (persona-management); the lifecycle
of the new exercise (exercise-configuration).

## Technical Notes
Foundation. A deep-copy of world-definition entities, excluding conduct/participant data. See
implementation.md (story 06).

## Dependencies
Stories 01/04; exercise-configuration (new exercise in Build); persona-management (cast). Compounds
build investment. **`exercise-lifecycle-admin/01-exercise-creation.md` (COR-074) is a hard
prerequisite, filed 2026-08-01:** duplication has always presupposed a create path, and until that
story none existed as a requirement, a story, or a customer-facing endpoint — only the secret-gated
ops bootstrap seam could create an `Exercise` row. Duplication targets the same creation path
(hostname allocation, `Build` status, creator `StaffAssignment`, org ownership) that story
establishes; it does not invent a second one.

## Tests
- Integration: cloning copies world definition and config but not participant data or conduct history;
  the clone is isolated.

## Scope update 2026-10-16 (ADMIN-IDENTITY-MODEL)

Source: [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §5.5, §5.4a, §8.2, Q4 (Tier-2 signed off by Tom, 2026-10-16). Wave A3. Amends C2's "never posts" to "never **conduct** posts".
- [x] **Planner of the source or org admin** may duplicate from any state; the result is a new exercise in `build` named "Copy of X", with a new hostname and a generated, disabled view-only code. Controllers and evaluators are refused.
- [x] **Copied with new ids and every reference remapped:** settings, chrome, sign-in methods; personas (avatar/banner remapped); staff library media (blobs server-side copied into the new prefix); run sheet (all items pending, except reply items needing repair); noise pool; follow graph between personas; staff enrollments (default on); **setup posts** (`IsSetupContent`) with their media, pins and baselines remapped.
- [x] **A setup post is copied only if its whole parent chain is setup.** A setup post whose parent chain includes a conduct post (dry-run post in `staged`, unstage, staff reply in `build`) is treated as conduct and not copied; its descendants are not copied either. Test: that sequence yields no copy of the reply.
- [x] ~~**Persona avatar/banner pointing at participant-uploaded media is cleared to the default** on the copy (that asset is not copied).~~ *(superseded by the Copilot review 5 fold: referenced assets are copied)*
- [ ] **Run-sheet reply items** (first half built; the second differs, see As built)**:** a reply whose target is a setup post is remapped to the copied post; one whose target is a conduct post arrives `needs-repair` (§5.4a) and blocks staging until fixed.
- [x] **Never copied:** conduct posts, participant accounts, links, day words, sessions, telemetry, participant-uploaded media, evaluator notes.
- [ ] Optional "copy participant roster" re-creates directory-linked accounts with persona bindings and no links; one-offs are not copied.
- [x] User guide (C5 docs-as-done): `docs/guide/planner-guide.md` is updated in the same PR, or the PR states "no guide impact".
- [x] Foreign-exercise and foreign-org source ids return the bare 404.

### Copilot review 3 fold (2026-10-16)
- Added: duplicate copies a setup post only if its whole parent chain is setup (replies to conduct posts are not copied) + sequence test.

## As built (2026-12-30)
- **A reply whose target is not copied becomes an ordinary pending post** with a note on the item, instead of arriving
  `needs-repair`: that status does not exist on the run sheet. It does not block staging. The result says how many there are.
- Items that post as a participant's own persona, or publish a story that is gone, are left out and counted.
- A story live before the exercise first started stays published. One published in conduct is a draft again, or scheduled
  again when it was on a timer.
- `IsSetupContent` is now also set on a staff persona's hand-written posts and follows made in Build. Older ones were not
  marked, so they are not copied.
- The new exercise has no view-only code, like any newly created one. Staff make it when they turn it on.
- The start and end schedule is copied, for the planner to change.
