# Story: Reset, reopen, unstage and unarchive

**Feature:** Exercise build & go-live  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** In Progress
**Requirements:** COR-043, COR-032 (+ #377/#481)  ·  **Design decisions:** ADMIN-IDENTITY-MODEL §5.1, §5.2, §5.4, §5.4a, §8.5  ·  **Issue:** #580
**Stack:** fullstack  ·  **Review tier:** Tier-2 (data deletion, isolation)  ·  **Wave:** A3

## Context
Exercises can only move forward today, and the demo reset is direct SQL in `Clear-DemoContent.ps1`. This story adds the four reverse/recover transitions in [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §5.2 and replaces the script's SQL with one service transaction. Staff world.

## Acceptance Criteria
- [ ] **Unstage** (staged -> build): planner; keeps everything, wipes nothing.
- [ ] **Reopen** (completed -> live): controller; refused once archived; the scenario clock resumes where it stopped; audited.
- [x] **Unarchive** (archived -> completed, or -> build if it was archived from build): org admin only; restores read-write per the prior state; nothing else changes.
- [ ] **Archive** is allowed from `completed`, and from `build` when `FirstLiveAt` is set (a reset exercise being retired); planner or org admin; live sessions revoked.
- [x] **Reset** (completed **or staged** -> build): planner or org admin, typed-name confirmation; refused in build, live, paused and archived. Keeps settings, chrome, sign-in methods, personas (with live edits), staff library media, run sheet (items back to *pending*), noise pool, **setup posts** (`IsSetupContent`), accounts, enrollments, links and the view-only code. Hard-deletes conduct posts and edits, reactions, reposts, `PostMediaItem` rows and participant-uploaded media on them, conduct follows (`Follow.IsSetupContent = false`), telemetry events, engine review items, inject-queue state, runtime state (clock, pause tier), day words, every session, and evaluator notes, archived ones included (Tom, 31 Dec 2026; the preview counts them, a number only).
- [ ] ~~**Reset vs retained personas (media FKs):** before deleting participant-uploaded media attached to conduct posts, reset clears any retained `Persona.AvatarMediaId` / `BannerMediaId` that points at an asset being deleted (back to the default image), because both FKs are `DeleteBehavior.Restrict` (`PulseDbContext.cs` ~356-363) and the delete would otherwise fail. Persona avatars uploaded through the participant self-upload (`UploadedByAccountId` set, not attached to a post) are persona config and are **kept**.~~ *(superseded by the Copilot review 4 fold below: referenced media survives)*
- [ ] **Reset vs setup replies to conduct posts:** a setup post whose parent chain includes a conduct post (sequence: dry-run post in `staged`, unstage, staff reply in `build`) is itself treated as conduct and deleted. Deletion cascades by reply chain, deepest first, because `ParentPostId` is `DeleteBehavior.Restrict` (`PulseDbContext.cs` ~384-387). The reset preview lists these posts separately ("setup replies to conduct posts").
- [ ] **Source prevention:** a post written while the exercise is in `build` may not reply to a conduct post; the write path refuses with 409 `reply-to-conduct`. (Reset and duplicate still handle pre-existing rows.)
- [ ] **Reset from staged** clears a dry run (posts, reactions, telemetry, sessions, day words made while staged) and keeps everything authored in build, because `IsSetupContent` is stamped only in build.
- [ ] **Run-sheet reply items (§5.4a):** an item whose reply target was a deleted conduct post becomes `needs-repair` ("reply target removed by reset"), cannot fire, and blocks staging (readiness item 8); items targeting setup posts return to `pending`.
- [x] **Reset dialog guidance:** it offers the AAR/report export first (from completed) and says: to keep a run, don't reset; duplicate and run again in the copy (duplicating then resetting the source still destroys the run).
- [ ] **One transaction through `PulseDbContext`** with the exercise filter scoping every delete, plus an outbox step for blob deletes; a failure rolls back; no direct SQL. `Clear-DemoContent.ps1` becomes a wrapper around the reset endpoint.
- [ ] Every transition emits `exercise.lifecycle.transitioned` with the actor `PersonId` and role (and, for org-scope actions, an `OrgAuditEvent`).
- [x] Isolation (XC-001/002, COR-001/002/007; brief C5): every new route has a foreign-exercise test **and** a foreign-org test; a cross-tenant id returns the same bare 404 as a missing id (the bare-404 pattern, design doc §7.2); id-taking org routes join the `CompositionRootWiringTests` allow-list.
- [x] Telemetry (XC-004): the action emits an event (wall + scenario time, acting `PersonId` and role, channel `system`) per the v0 schema, in the same unit of work as the mutation.
- [x] Two worlds (D0 §2): the surface uses COBRA (`@/theme/styledComponents`), is desktop-first, FontAwesome only, MUI 9 `sx`-only, and is never confusable with a participant view.
- [x] Accessibility (NFR-001): WCAG 2.1 AA; keyboard-operable; status/error states are never color-only; async results announced via a live region.
- [ ] User guide (C5 docs-as-done): `docs/guide/planner-guide.md` (reset, reopen, unstage, unarchive; the "ask Dynamis" lines removed) updated in the same PR, screenshots re-captured.

### Copilot review 2 fold (2026-10-16, ADMIN-IDENTITY-MODEL §5.4)
- [ ] `Follow.IsSetupContent` is stamped by the write path (true only while the exercise is in build). The A3 migration backfills `Posts` and `Follows` by the §5.4 rule (the first lifecycle transition out of build; participant-origin posts are always conduct; with no transition event, a row is conduct). Reset deletes only conduct follows.

### Copilot review 4 fold (2026-10-16, ADMIN-IDENTITY-MODEL §5.4b)
- [ ] **This supersedes the review-3 rule that cleared persona references.** Reset deletes a participant-uploaded `MediaAsset` (row and blob) only when no retained row references it: a setup `PostMediaItem`, a persona avatar or banner, or run-sheet media. A referenced asset survives untouched, and retained personas keep their images. The check and the delete run in the reset transaction. The reset preview lists the kept assets and why.
- [ ] Reset-matrix test: staged dry run with a participant image → unstage → staff reuses the image in a setup post → complete → reset. The setup post and its image survive, and the conduct post is gone.

### Orchestrator review fold (2026-10-16, ADMIN-IDENTITY-MODEL §5.4b)
- [x] Retained references also include poster frames (`PostMediaItem.PosterMediaAssetId`, `MediaAsset.PosterMediaAssetId`, both `Restrict` FKs). Run-sheet media is a JSON column (`InjectItemPost.Media`), checked by parsing the ids. A missed reference aborts the reset (fail-safe) and never leaves a broken image.
- [x] Reset also clears the in-memory engine autonomy state: swamped mode off, and autonomy back to the exercise default.

### Orchestrator re-review fold (2026-10-16): extra reset-matrix cases
- [ ] A participant video on a conduct post whose poster frame is also used by a retained setup post: the poster asset survives (via the `PostMediaItem.PosterMediaAssetId` / `MediaAsset.PosterMediaAssetId` FKs), and the conduct post and its video asset are deleted.
- [ ] A participant image referenced only from a run-sheet item's JSON `Media`: the asset survives, and the run-sheet item still resolves it after reset.
- [ ] Swamped mode on and autonomy raised before reset: afterwards swamped mode is off and autonomy is back to the exercise default.

### Copilot review 6 fold (2026-10-16)
- [ ] The `needs-repair` status is a coordinated contract change (A3 frozen-type clearance). The backend inject status validation, `runSheet/types.ts`, `injectGuards.ts` and `injectRules.ts` accept it; the run sheet displays it and allows editing; and repair moves the item to `pending`. Test: reset (or duplicate) → the item shows as needs-repair → repair → stage succeeds.

## Out of Scope
Delete (08); multiple runs per exercise or run numbering (rejected, §5.2); building evaluator annotations (evaluator-tools 02; clearing them on reset is in scope, above); the AAR export itself (E10).

## Technical Notes
Staff world. Paths: `Features/ExerciseLifecycleAdmin/Reset*`, `LifecycleEndpoints.cs` (role checks from identity 17), `scripts/uat/Clear-DemoContent.ps1`, planner confirm dialog (COBRA type-to-confirm). Migration `Posts.IsSetupContent` is A3's (with 09's `ParticipantName`). Stamp of `IsSetupContent` happens in the post write path. Orchestrator clearance first for the migration, `Program.cs` and `staffRouteRegistry.tsx` lines.

As built (reset, #580): `GET` and `POST /api/org/exercises/{exerciseId}/reset`; the `GET` counts what the `POST` removes.
`ExerciseResetter` names every exercise table as cleared, partly cleared or kept, and a test fails for a table in none.
It differs from the text above in four ways:
- Staff stay signed in; only participants' sessions end. The person resetting may be working inside the exercise.
- A run-sheet reply whose post is gone becomes an ordinary pending post with a note, and the summary counts it. There is
  no `needs-repair` status.
- A safety stop on the AI is kept: a person lifts it.
- An opening post taken down during the run stays down.

A story corrected while it was out gets back the text from before its first correction in the run. After a dry run (staged,
never live), stories published since the move to staged become drafts: nothing staff wrote is lost, and nothing of the dry
run stays on the page. Rows go in batches, so a long run never locks a table that other exercises are writing to. A reset
that meets a run-sheet post going out, or a concurrent save, changes nothing and answers `409 busy`.
Removing the files participants uploaded is best effort after the commit: a failure is logged and leaves an unreachable
file. `Clear-DemoContent.ps1` still runs its own SQL.

## Dependencies
Wave A3, after A1 (16, 17). Can run with 08, 09 (disjoint files; one migration per wave is orchestrator-owned).

## Tests
Reset keep/wipe matrix test per table ~~(incl. a case where a retained persona's avatar/banner points at a participant-uploaded asset on a conduct post: cleared to default, delete succeeds; and a self-uploaded persona avatar kept)~~ *(superseded: referenced media now survives; see the review 4 fold)*; sequence test (dry-run post in staged -> unstage -> staff reply in build is refused 409 `reply-to-conduct`; a legacy row of that shape is previewed and deleted deepest-first by reset);  staged-reset test; needs-repair test; rollback test; blob-outbox test; role/state matrix; foreign-exercise/org tests; RTL for the dialog.

### Copilot review 3 fold (2026-10-16)
- ~~Added: reset clears retained persona avatar/banner FKs to doomed media (self-uploaded persona avatars kept) + reset-matrix case.~~ *(superseded by the Copilot review 4 fold below: referenced media survives)*
- Added: setup replies whose parent chain includes a conduct post are deleted as conduct (deepest first, previewed); write path refuses build replies to conduct posts with 409 `reply-to-conduct`; sequence tests.
