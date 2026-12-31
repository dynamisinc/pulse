# Story: Live annotation capture — evaluator notes on the live timeline

**Feature:** Live evaluator tools — storyline board & annotation capture  ·  **Epic:** E10  ·  **Phase:** 4 (narrow slice pulled forward for the 12 Jan 2027 demo)  ·  **Status:** In Progress: live-data slice merged 31 Dec 2026 in #1124 (backend), #1147 (frontend, carrying #1125) and #1149 (copy and reset); only F2's manual 10-second timing is still to record
**Requirements:** EVL-020 (partial), COR-013, COR-053, XC-001, XC-002, NFR-001, NFR-004  ·  **Design decisions:** D6-003  ·  **Issue:** #235

## Context
EVL-020 wants evaluators to tag a timeline moment or content item with a note and category,
capturing judgment in the moment (`docs/10-evaluation-aar.md` F10.3). D6-003 gives the interaction:
a ⚑ affordance or the **B** key opens one popover (no modal) with a focused note field, the chips
STRENGTH / IMPROVEMENT / OBSERVATION on keys 1-3, **Enter** to save and **Esc** to cancel, in
10 seconds or less.

**Mock-UI history.** `AnnotationCapture`, `AnnotationsFlyout` and `EvaluatorStateContext` exist in
`features/evaluator/` for mock builds only. Notes live in browser state, carry a free-text anchor
string and are lost on reload.

**This slice (approved scope).** An evaluator picks a post or a moment on the live Timeline tab,
writes a short note, and sees it on the timeline with author and scenario time. **Adding and viewing
only.** A mistaken note cannot be edited or deleted; it stays visible until a demo reset archives it or an admin Reset removes it.
The admin **Reset** (exercise-build-golive/07, #580) hard-deletes the exercise's notes, archived ones
included, as records of the run (Tom, 31 Dec 2026). Its preview counts them for the planner or org admin,
a number only, never the text or author. The count is kept out of the `exercise.reset` telemetry event (B7).

EVL-020 is covered only in part: a post (or reply) or a moment can be noted, not an article, alert
or inject, and only from the Timeline.

## Design
**Approved by the product owner (Tom) on 30 Dec 2026: the migration and all seven recommended defaults below.**

### Table `EvaluatorNotes`
Implements `IExerciseScoped` (central exercise filter) and `ISoftDeletable`
(`src/Pulse.WebApi/Data/ISoftDeletable.cs`). The soft delete exists only so the demo reset can
archive notes; there is no UI or API delete. The admin Reset removes notes outright instead (above).

| Column | Type | Rule |
|---|---|---|
| `Id` | `uniqueidentifier` | PK |
| `ExerciseId` | `uniqueidentifier NOT NULL` | FK `Exercises` |
| `AuthorStaffUserId` | `uniqueidentifier NOT NULL` | the signed-in staff user, set by the server |
| `Category` | `nvarchar(16) NOT NULL` | `strength` \| `improvement` \| `observation`; no database default: the app stores `observation` when a request omits it |
| `Body` | `nvarchar(500) NOT NULL` | plain text, trimmed, 1-500 characters with at least one visible character (not whitespace or a Unicode format character, e.g. U+200B); CRLF becomes newline and each tab becomes one space, then any other control character is rejected |
| `AnchorKind` | `nvarchar(16) NOT NULL` | `post` \| `moment` |
| `AnchorPostId` | `uniqueidentifier NULL` | required for a post anchor; must be a post of the same exercise; a taken-down post can be noted |
| `AnchorScenarioTime` | `datetimeoffset NOT NULL` | server: the post's scenario time, or for a moment the server's current scenario time at writing |
| `CreatedScenarioTime` | `datetimeoffset NOT NULL` | server |
| `CreatedWallClock` | `datetimeoffset NOT NULL` | server |
| `DeletedAt` | `datetimeoffset NULL` | set only by the demo reset |

Indexes: `IX_EvaluatorNotes_Timeline` on `(ExerciseId, CreatedScenarioTime, CreatedWallClock, Id)`,
filtered on `[DeletedAt] IS NULL`, for the timeline's keyset order. An index on `AuthorStaffUserId`
only if EF requires one. Nothing on `AnchorPostId`, because notes are listed as their own rows.

### API
- `POST /api/evaluation/notes` takes `{ category, body, anchorKind, anchorPostId? }` and returns 201
  with the note (shaped as its timeline row). The server alone sets author, exercise and times.
- `GET /api/evaluation/timeline` gains row kind `note`, ordered by `CreatedScenarioTime`, so a new
  note lands on the newest page and the 10 s poll (story `evaluation-timeline/06`) picks it up. Each
  row carries `authorName`, `category`, `body` and an anchor reference (post: post id, author handle,
  short excerpt, post scenario time; moment: anchor scenario time). Note rows go through the same
  exercise filter and page cursor as the other sources.
- No SignalR and no telemetry event in this slice; the note row is the record of who wrote what, and when.
- **Telemetry decision:** no telemetry event in this slice is Tom's explicit exception to XC-004, approved 30 Dec 2026.

How a note fits the frozen story 05 row (additive; part of the proposal):
`id` `note:{id}`; `kind` `note`; `channel` `system`; `origin` `evaluator`; `scenarioTime` /
`wallClockTime` = the created times; `actorName` = author name; `personaHandle` and
`actingHumanName` null; `text` = body; `target` `{ type: 'note', id }`; `flags` all false except
`preStart` (story 05's rule); a `note` object holds `category` and the anchor reference. `note` must
join `TimelineVocabulary.Kinds`, or a cursor ending on a note row is refused. `q` matches body and
author name; `from` / `to` apply to the created scenario time; `channel` applies as `system`;
`origin` accepts no new value, so choosing any origin hides notes (open question 8).

### Frontend (staff world, COBRA, the Timeline tab in real builds)
- Post, reply and takedown rows get an "Add note" (⚑) control; a toolbar button notes the current moment.
- Both open the existing capture popover, adapted: note field focused on open, category chips
  labelled with text, Enter saves, Esc cancels, focus returns to the opening control. B opens it for
  the focused row.
- A saved note appears at once and is confirmed by the next poll.
- A note row shows "NOTE", the category as text, author, scenario time, body as plain text and, for a
  post anchor, "About: <post author> · <time>".

### Access (proposed default)
Only evaluators write notes, and only evaluators see them (including other evaluators' notes, with
the author shown). Controllers keep the timeline without note rows. Planners and participants get
nothing. Evaluators otherwise stay read-only: writing notes is their only write.

## Open product questions
| # | Question | Recommended default (ACs are written on it) |
|---|---|---|
| 1 | Who writes and who sees notes? | Evaluators only, as above |
| 2 | Keep the three categories? | Yes, `observation` preselected |
| 3 | Does a moment mean "now", or a past time the user picks? | Now (the server's scenario clock) |
| 4 | A telemetry event on save? | None in this slice; the note row is the audit trail. This departs from XC-004 and the earlier AC here. If wanted later: a server-owned type with no body text |
| 5 | Body limit? | 500 characters |
| 6 | D6-003 puts 1-3 on the category chips and focus in the note field; a plain digit there must type a digit. | Alt+1/2/3 anywhere in the popover; plain 1/2/3 when focus is outside the text field |
| 7 | Enter saves, but the body may contain newlines. | Enter saves, Shift+Enter adds a line |
| 8 | What do the channel and origin filters do with notes? | As above: notes show with no channel or origin filter (or channel `system`); no new filter option |
| 9 | D6-003 lets B work anywhere. A single-letter shortcut that works everywhere fails WCAG 2.1.4 unless it can be turned off. | B acts only when focus is inside a timeline row; the toolbar button covers the moment note |

## Acceptance Criteria

### Backend
- [x] **B1 Create.** Given an evaluator enrolled on the resolved exercise, when they POST a valid
      post or moment note, then the response is 201 with the note and exactly one `EvaluatorNotes`
      row exists; a taken-down post can be noted; an omitted `category` stores `observation`.
- [x] **B2 Server stamping.** Given a request that also supplies author, exercise or time fields,
      when it is saved, then those values are ignored: author is the signed-in staff user, exercise
      comes from `IExerciseContext`, created times come from the server, and the anchor time is the
      post's scenario time (post) or the current scenario time (moment), including while the clock is
      frozen (COR-053). With no running clock the exercise's stored scenario time is used, else the
      server time, and the row is `preStart` per story 05.
- [x] **B3 Validation.** Given an empty or whitespace-only body (or one with no visible character
      once whitespace and Unicode format characters such as U+200B and U+FEFF are set aside), a body
      over 500 characters after trimming, a request body over 16 KiB (413), a control character other than newline (CRLF is first normalised to newline and each
      tab to one space), an
      unknown category or anchor kind, a post anchor with no post id, or a moment anchor with one,
      then 400 (413 for the oversized request). Given a post id that does not exist or belongs to another exercise, then the same
      404 for both. In every case no row is written.
- [x] **B4 Role gate.** Given an enrolled evaluator, then 201. Given a controller, planner, PIO,
      participant or shared read-only session, or staff with no live enrollment here, then 403; no
      session or an org-scope staff session, 401. No refusal writes a row or returns note data.
      Responses are `no-store`. No route updates or deletes a note.
- [x] **B5 Timeline rows.** Given notes exist, when an evaluator reads the timeline, then every
      evaluator's notes on this exercise appear as `note` rows with the fields above, merged in story
      05's order, filtered as above, and paged with `nextBefore` so each row is returned exactly once;
      archived notes (`DeletedAt` set) do not appear.
- [x] **B6 Exercise isolation (XC-001/002, COR-001/002/007).** Given exercises A and B with notes,
      when B's evaluator reads with any parameters (including a cursor from A), then no note, author,
      excerpt or id from A appears; anchor and author lookups are bounded to this exercise and its
      organization. The standing isolation suite is extended.
- [x] **B7 No leakage.** Given notes exist, then nothing about them appears in participant feeds or
      threads, any participant endpoint, `PostRemoved` or any other SignalR payload, any telemetry
      event or any participant-visible export; the timeline read by a controller is the same as with
      no notes (including `q` and paging), and read by a participant is 403.

### Frontend
- [x] **F1 Capture.** Given an evaluator on the live Timeline, when they use a row's ⚑, the toolbar
      button, or B with focus in a row, then one popover opens (not a modal) naming its anchor, with
      an empty, focused note field and `observation` selected; no other role sees these controls.
- [ ] **F2 Save and cancel.** Given the popover, when Enter is pressed (or Save), then the note is
      saved once; Esc (or Cancel) closes it with no request. An empty note cannot be saved, and a
      failed save keeps the popover and its text with a readable error. Open, type, categorise and
      save takes 10 seconds or less (D6-003; manual check).
- [x] **F3 Appears.** Given a successful save, then the note row appears at once without being held
      behind "N new", survives the next poll without duplicating, and "Note saved" is announced even
      when the current filters hide the row.
- [x] **F4 Note row.** Given a note row, then it shows NOTE, the category as a word (not colour
      alone), the author, scenario time in the exercise zone as the primary time, wall time secondary
      and labelled "Wall", the body, and for a post anchor "About: <post author> · <time>"
      (COR-053, NFR-001).
- [x] **F5 Plain text (NFR-004).** Given a body containing HTML or script, then it renders as literal
      text in the note row and nothing executes.
- [x] **F6 Keyboard and screen reader (NFR-001).** Given keyboard only, then the whole path works;
      controls have accessible names (each row's ⚑ is distinguishable), the selected category is
      exposed as state and in text, and focus returns to the opening control on save or cancel. The
      shortcuts never fire while typing elsewhere (open questions 6, 7, 9).

## Out of Scope
Push to Cadence and the annotations flyout (story 03); the storyline board (story 01); replay;
export; drag-to-attach; editing or deleting notes; notes on non-post rows; SignalR; telemetry. No
participant route or participant code changes.

## Technical Notes
Staff world (COBRA, `@/theme/styledComponents`), desktop-first. See `implementation.md`.
- Backend slice in `src/Pulse.WebApi/Features/Evaluation/**`, registered inside the existing
  `AddEvaluation()` / `MapEvaluation()`. The write is evaluator-only; do not reuse
  `PressEvaluatorRoleFilter` for it, because that admits controllers. The read must take the caller's
  role and leave the note source out server-side for controllers.
- Anchor excerpts follow the timeline's rules (original text as first posted); a post's soft delete
  must not hide its excerpt.
- Story 06's ACs say real builds have no annotation tools or B shortcut, and the read-only caption
  says evaluators observe. This story supersedes the first for evaluator notes only; reword the
  caption for evaluators and update `docs/guide/controller-guide.md`, which says Pulse has nowhere to
  record evaluator notes.
- Do not mount the mock `EvaluatorStateProvider` in real builds; adapt `AnnotationCapture` to take
  its state by props or a small hook.

## Dependencies
- `evaluation-timeline` 05, 06 and 07 (all Complete).
- Product-owner sign-off on the migration and the open questions: approved by Tom, 30 Dec 2026.
- **Demo reset: done in #1106 (another session).** `scripts/uat/Clear-DemoContent.ps1`,
  `scripts/uat/Invoke-DemoReset.ps1` and `scripts/prod/Invoke-DemoReset.ps1` archive this exercise's
  notes created before `-Before` (by `CreatedWallClock`) by setting `DeletedAt`, restore them by stamp,
  and report 0 if the table is missing, as they do for `DmMessages`.

## Linked tests
Backend (`src/Pulse.WebApi.Tests/Features/Evaluation/`):
- `EvaluatorNoteSqlTests.AnEvaluator_CreatesAPostNoteAndAMomentNote_IncludingOnATakenDownPost` (B1)
- `EvaluatorNoteSqlTests.AuthorExerciseAndTimes_ComeFromTheServer_AndClientSuppliedValuesAreIgnored` (B2)
- `EvaluatorNoteSqlTests.AMomentNote_WhileTheClockIsFrozen_CarriesTheFrozenScenarioTime` (B2)
- `EvaluatorNoteSqlTests.AMomentNote_AfterAResume_ContinuesFromTheFrozenScenarioTime` (B2)
- `EvaluatorNoteSqlTests.AMomentNote_DuringAFreeze_AndBeforeGoLive_IsStampedFromTheScenarioClockRules` (B2: the no-clock fallbacks and preStart)
- `EvaluatorNoteSqlTests.APlainTextBody_IsStoredAsWritten_AndReturnedAsText_NeverInterpreted` (B3, NFR-004)
- `EvaluatorNoteValidationTests.ABadBodyCategoryOrAnchor_Is400_AndWritesNothing` (B3)
- `EvaluatorNoteValidationTests.TryNormalizeBody_*` (B3, no host; includes `TryNormalizeBody_RefusesABodyWithNoVisibleCharacter_AsEmpty`)
- `EvaluatorNoteValidationTests.OnRealKestrel_ABodyOver16KiB_Is413_AndWritesNothing` (B3: the 16 KiB request limit, on real Kestrel)
- `EvaluatorNoteSqlTests.AMissingPost_AndAnotherExercisesPost_AreTheSame404_AndWriteNothing` (B3)
- `EvaluatorNoteRoleSqlTests.OnlyAnEnrolledEvaluator_GetsA201_EveryOtherSessionIsRefused` (B4)
- `EvaluatorNoteRoleSqlTests.NoRoute_UpdatesOrDeletesANote` (B4)
- `RoleMatrixTests` row `POST /api/evaluation/notes` (B4)
- `EvaluationCompositionRootWiringTests.ProgramCs_MapsTheNotesRouteOnce_PostOnly_AndRegistersTheWriter` (B4; also pins the route's `IRequestSizeLimitMetadata` at `MaxNoteRequestBodyBytes`)
- `TimelineNoteRowSqlTests.NoteRows_AreMergedFilteredAndPaged_EachExactlyOnce_AndArchivedOnesAreHidden` (B5)
- `EvaluatorNoteIsolationSqlTests.ExerciseBsEvaluator_SeesNoNoteOfExerciseA_IncludingWithACursorFromA` (B6)
- `EvaluatorNoteIsolationSqlTests.TheNotesTable_IsConfinedByTheCentralFilter_AndAnUnsetScopeSeesNone` (B6)
- `QueryFilterModelTests.EveryExerciseScopedEntity_HasAGlobalQueryFilter(EvaluatorNote)`, `EvaluatorNotesMigrationTests.*`,
  `EvaluatorNotesSqlSchemaTests.*` (schema)
- `ExerciseRowSetTests.EveryTableOfAnExercise_IsEitherCopiedWithIt_OrLeftBehindOnPurpose` (a copied exercise leaves its
  notes behind, as a record of one run, #1140)
- `ExerciseDuplicateEndpointTests.Duplicate_CopiesWhatWasPrepared_AndNothingOfTheRunOrItsPlayers` (the copy has no notes;
  the source keeps its moment and post notes, #1140)
- `ExerciseDeleteEndpointTests.Delete_AnExerciseThatNeverRan_RemovesEverythingInIt_AndNothingOfAnother` (notes written
  in build go with the deleted exercise despite the Restrict key; another exercise's stay, #1137)
- `ExerciseResetEndpointTests.Reset_ClearsTheRun_AndKeepsWhatWasPreparedAndThePeople` (a reset clears the exercise's
  notes, archived ones included, as records of the run; another exercise keeps its own. Tom, 31 Dec 2026; #580.
  Its preview counts the live notes, and its `exercise.reset` telemetry has no note count, B7)
- `EvaluatorNoteLeakageSqlTests.NoParticipantFeedThreadOrEndpoint_ShowsAnythingOfANote` (B7)
- `EvaluatorNoteLeakageSqlTests.SavingANote_SendsNoSignalRMessage_WritesNoTelemetry_AndPostRemovedIsUnchanged` (B7)
- `EvaluatorNoteLeakageSqlTests.TheTimeline_ShowsNoNoteToAController_AndRefusesAParticipant` (B7; also the planner's 403)
- `EvaluatorNoteLeakageSqlTests.ParticipantVisibleExports_ContainNoNote` (B7)
- `CadenceLinkTests.Timeline_NeverCarriesAnEvaluatorNote_EvenWhenNotesExist` (B7: the Cadence-linked timeline; `Features/CadenceLink/`)

Frontend (`src/frontend/src/features/evaluator/`, RTL):
- `NoteCapture.test.tsx`: "opens from a row, the toolbar and B, focused, for evaluators only" (F1);
  "Enter saves once, Esc sends nothing, a failure keeps the text" (F2);
  "a saved note shows at once, is not held as new, and is not duplicated by the poll" (F3);
  "is keyboard operable and returns focus" (F6)
- `TimelineNoteRow.test.tsx`: "shows category word, author, scenario and Wall times and anchor" (F4);
  "renders HTML in the body as text" (F5)
- Manual: real stack, two evaluators and a controller; time the capture path (F2).
