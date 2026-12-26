# Story: Timeline read API (backend)

**Feature:** Evaluation timeline & replay foundation  ·  **Epic:** E10  ·  **Phase:** 4 (pulled forward for the 12 Jan 2027 demo)  ·  **Status:** Complete (merged as PR #1055, 36e22a8c)
**Requirements:** EVL-001 (partial), EVL-002 (partial), EVL-004, COR-018  ·  **Design decisions:** D6-004  ·  **Issue:** —

## Context
The dashboard runs only on mock data and nothing can read an exercise's history. This story adds the
read-only staff endpoint `GET /api/evaluation/timeline`, built from server-authored domain tables.
It does **not** read `TelemetryEvents`: several types there (`post`, `reply`, `steering_action`,
`exercise.lifecycle.transitioned`, ...) can be written by any session, and HTTP events carry
client-asserted times. Built on the defaults in `feature.md` "Open decisions (Tom)".

## Contract (the seam story 06 builds against)
Query: `before` (opaque cursor), `limit` (default 200, max 500), `from` / `to` (scenario-time
bounds, inclusive), `channel` (repeatable), `origin` (repeatable: `participant` | `persona` |
`inject` | `engine` | `noise`), `includeNoise` (default false), `q` (max 100 chars; contains match
on actor name, handle or text).

Response: `{ timeZone, items[], nextBefore | null }`, newest first by
`(scenarioTime, wallClockTime (null first), id)`, all descending. **Tie rule (orchestrator, 26 Dec):** within one
scenario instant, rows with no wall clock (takedown, retraction, alert) come FIRST, treated as newest; then wall clock
descending; then `id` descending by ordinal string comparison. During a clock freeze every new row shares one instant,
so this keeps a takedown on the newest page a 10 s poll reads. Each item:

| Field | Meaning |
|---|---|
| `id` | stable row id, `{kind}:{entityId}` |
| `kind` | `post`, `reply`, `takedown`, `content_published`, `content_revised`, `content_retracted`, `alert_issued`, `alert_cleared`, `alert_expired`, `inject_fired` |
| `channel` | `social`, `news`, `press`, `weather`, or `system` |
| `scenarioTime`, `wallClockTime` | ISO; `wallClockTime` is null where the source has none |
| `actorName`, `personaHandle` | display; handle null for non-persona rows |
| `origin` | normalised to the five values above (`controller-as-persona` and content `controller` become `persona`) |
| `actingHumanName` | staff-only (COR-018); the human behind the row's **action**, null when unknown. A visible revision names the revision's acting human even on an engine- or noise-origin item; so does a `takedown` row with a server `post_taken_down` record (story 07). Every other row's action is the content's own, so engine and noise origin never name a human. `alert_cleared` names nobody: a staff clear persists no clearer on the alert |
| `takedownCategory` | *(added by story 07; optional, omitted when absent)* on a `takedown` row with a server record only: `inappropriate`, `pii`, `real-world-reference` or `other` |
| `text` | plain text excerpt, max 500 chars |
| `mediaCount` | posts only |
| `flags` | `takenDown`, `retracted`, `edited`, `revised`, `setup`, `preStart` |
| `target` | `{ type, id, parentId? }` (post, contentItem, alert, injectItem) |

### Sources
| Rows | Source | Time | Notes |
|---|---|---|---|
| post / reply | `Posts` (+ `PostEdits` #1) | `CreatedScenarioTime` / `CreatedWallClock` | An edited post shows the text **as first posted** and `edited` |
| takedown | `Posts.DeletedAt` | scenario only | Covers console takedowns and posts hidden by a content retraction. "Who" and category come from the server's `post_taken_down` event when its target and scenario time match `DeletedAt` (story 07); older takedowns stay unnamed |
| (setup) | `Posts` with `IsSetupContent` | | Never hidden. A setup post's row and its takedown row both carry `setup: true`. A setup post removed during preparation (`PersonaHistoryService` stamps `DeletedAt = CreatedScenarioTime`) therefore appears as a SETUP-labelled takedown: a real console takedown with no clock loaded stores the same value, so no stored marker tells the two apart (orchestrator, 26 Dec: hiding a real takedown is worse) |
| content_published | `ContentItems` with `PublishedScenarioTime` | both | Drafts and unpublished scheduled items never appear; current headline |
| content_revised | `ContentItemRevisions` where `Visible` | both | |
| content_retracted | `ContentItems.RetractedScenarioTime` where status is retracted | scenario only | A retract that was later restored is not shown (entity keeps no history) |
| alert_issued / cleared / expired | `ChannelAlerts` | scenario only | The expiry sweep (`AlertService.ExpireDueAsync`, every 5 s) stamps `ClearedScenarioTime = ExpiresScenarioTime`. So `expired` is: `ExpiresScenarioTime` set and either `ClearedScenarioTime == ExpiresScenarioTime` (swept) or not cleared with `ExpiresScenarioTime` <= the exercise's current scenario time (not yet swept). `cleared` is any other `ClearedScenarioTime` (a staff clear). An alert's end row keeps one kind and id across the sweep |
| inject_fired | `InjectItems.FiredScenarioTime` | wall = `InjectItems.ReleasedAt` (server wall clock, stamped with `FiredScenarioTime` on first release), else earliest `InjectItemPosts.FiredWallClock`, else null | One row per item: title / external ref, who fired it. The key is stable once fired. A mark-fired inject has no `ReleasedAt`, so it falls back to its child posts' wall clock, else null |

**Excluded from v1:** views and dwell (high volume, client-only); reactions and follows (volume,
little evaluative value here); engine internals; pause, steering and who-took-down (client-only
telemetry, forgeable and lossy); off-platform markers (nothing is persisted); storyline state (not
persisted with history); **lifecycle transitions** (the telemetry type is client-writable and
`Source` is taken from the request body, so it proves nothing; `Exercise.FirstLiveAt` has no
scenario time and no history).

### Pre-start rule
Before the scenario clock runs, stored "scenario time" is a fallback (client-supplied for posts,
otherwise the stored or wall-clock time). The server's only durable marker is
`Exercise.FirstLiveAt` (wall clock, set once on the first go-live):
- `FirstLiveAt` null: every row is `preStart: true`.
- Row has a wall time: `preStart = wallClockTime < FirstLiveAt`.
- Row has no wall time (takedown, retraction, alert): `preStart: false` (documented limit).
- `Posts.IsSetupContent` sets `setup: true` on the post and on its takedown row; its scenario time is deliberately
  backdated history.

## Acceptance Criteria
- [x] Given an evaluator or controller enrolled on the resolved exercise, when they GET the timeline
      during conduct, then they get rows from every source in the table, merged in the documented
      order, with `Cache-Control: no-store`.
- [x] Given a participant, PIO or shared read-only session, then 403; given no session, or an
      org-scope staff session with no resolved exercise, then 401; given a planner, or staff with no
      live enrollment on the exercise (including an org admin), then 403. No body carries row data.
- [x] Isolation (XC-001/COR-001): given exercises A and B with rows from every source, when B's
      evaluator reads with any combination of parameters (including a cursor taken from A), then no
      row, name, handle or `target.id` of A appears. The scope comes only from `IExerciseContext` and
      the central filter; no `exerciseId` is accepted; `IgnoreQueryFilters` is not used except
      through `IncludingSoftDeleted`, which keeps the exercise scope. Human names resolve only from
      this exercise's accounts and staff enrollments, staff users bounded to the exercise's
      organization.
- [x] Given a taken-down post, then its original row has `takenDown: true` with its text and a
      separate `takedown` row exists at `DeletedAt`; given retracted content, then its published row
      has `retracted: true` with its headline and a `content_retracted` row exists. No participant
      route or SignalR message is added or changed (XC-002).
- [x] Given rows created before first go-live, then they carry `preStart: true` per the rule above;
      `wallClockTime` is never copied into `scenarioTime` by this endpoint (COR-053).
- [x] Given more rows than `limit`, when paged with `nextBefore` (including many rows sharing one
      scenario instant, as after Freeze), then every row is returned exactly once.
- [x] Given noise posts, then they and their takedowns are absent unless `includeNoise=true`;
      background content items (`ContentItem.Background`) follow the same switch. Out-of-range
      `limit`, a bad cursor or an unknown filter value returns 400.

## Out of Scope
Any write; export; SignalR push; telemetry reads (except story 07's one server-owned type); a
`evaluation.timeline.viewed` telemetry event (**not emitted**: 10 s polling would flood the store);
storyline, hashtag and reaction data; edit-history rows.

## Technical Notes
Staff-only API. Minimal API slice, `AddEvaluation()` / `MapEvaluation()`. **`Program.cs` is
orchestrator-owned**; it adds `builder.Services.AddEvaluation();` and `app.MapEvaluation();`.
- Gate: reuse `PressEvaluatorRoleFilter` (`Features/Press/Evaluation/`) as is, plus
  `NoStoreEndpointFilter`.
- Name lookup: follow `PostExportService`'s lookup (accounts by id and `ActingHumanId`; active staff
  enrollments joined to `StaffUsers.InOrganization`). Copy the pattern; do not edit Exports.
- Paging: one query per source (exercise filter + time bounds + filters, `limit + 1`), merged in
  memory. A source must never cut through a group of equal scenario times (fetch the whole boundary
  group), then apply the full cursor key in memory. Do not rely on SQL GUID ordering.
  *Gate 1 W-001 (built):* the sources order by scenario time, then wall clock (null first, then descending) in
  SQL and seek past the cursor's `(scenario, wall)` position, so only exact `(scenario, wall)` ties are re-read
  whole. A long freeze then costs one page per poll, not the whole frozen instant.
  *Known limit (cold review, accepted for now):* rows with no wall clock (takedowns, retractions, alerts) that share
  one scenario instant form a single `(scenario, null)` tie, re-read whole with no cap at the cursor and at a capped
  source's boundary. Thousands of takedowns or alerts in one frozen instant would make each poll read them all.
  *Known limit:* a setup post removed during preparation appears as a SETUP-labelled takedown; there is no stored
  marker that tells a prep removal from a takedown.
- Human names are read only for the acting-human ids on the returned page, with the same exercise and tenant bounds.
- `ContentItem`, revisions and alerts are soft-delete filtered; soft-deleted rows stay hidden.
  `InjectItem` is not; include deleted items that had fired.
- Indexes: `Posts(ExerciseId)`, `ContentItems(ExerciseId, ChannelId, Status, PublishedScenarioTime)`,
  `ChannelAlerts(ExerciseId, IssuedScenarioTime)`, `PostEdits(PostId, EditNumber)` exist. At <= 50k
  rows per exercise a filtered sort is acceptable for the demo: **no migration**. If the 50k check
  exceeds 1 s, the follow-up is `Posts(ExerciseId, CreatedScenarioTime)`.

**Files owned:** `src/Pulse.WebApi/Features/Evaluation/**` (new),
`src/Pulse.WebApi.Tests/Features/Evaluation/**` (new).

## Dependencies
None unbuilt. The contract above is frozen for story 06.

## Tests
- Integration (`Pulse.WebApi.Tests`): the role matrix (every role and session kind above).
- Integration, against SQL Server: two-exercise isolation across every source and the human lookup.
- Integration: takedown, retraction, edited post, setup and pre-start flags; draft never listed.
- Integration: paging across a tie group larger than `limit`; noise toggle; 400 cases.
- Manual: time one first page against about 50k posts and record it in the PR.

**Linked tests** (`src/Pulse.WebApi.Tests/Features/Evaluation/`; the SQL ones are `[RequiresDockerFact]`, real
`Program` pipeline):
- `TimelineEndpointSqlTests.EverySource_IsMerged_NewestFirst_WithStaffAttribution_AndDraftsNeverListed` (AC-1)
- `TimelineEndpointSqlTests.OnlyAnEnrolledEvaluatorOrController_ReadsTheTimeline_AndNoRefusalCarriesRowData` (AC-1 no-store, AC-2)
- `TimelineEndpointSqlTests.ExerciseBsEvaluator_SeesNoTraceOfExerciseA_UnderAnyParameters_IncludingACursorFromA` (AC-3)
- `TimelineEndpointSqlTests.AStaffUserOfAnotherOrganization_IsNeverNamed_EvenWhenEnrolledOnTheExercise` (AC-3)
- `TimelineUnitTests.Query_ParsesEveryParameter_AndRepeatedChannelAndOrigin` (AC-3: no `exerciseId` is accepted)
- `TimelineEndpointSqlTests.TakenDownAndRetractedContent_KeepTheirOriginalText_Flagged_WithASeparateRow` (AC-4)
- `EvaluationCompositionRootWiringTests.ProgramCs_MapsTheTimelineRouteOnce_GetOnly_AndRegistersTheService` (AC-4: GET only, no other route)
- `TimelineEndpointSqlTests.PreStart_FollowsFirstLiveAt_AndScenarioTimeIsAlwaysTheStoredScenarioInstant` (AC-5)
- `TimelineEndpointSqlTests.Paging_ReturnsEveryRowExactlyOnce_AcrossATieGroupLargerThanTheLimit` (AC-6)
- `TimelineEndpointSqlTests.DuringAFreeze_ATakedownInTheNewestInstant_LandsOnTheFirstPage_AndPagingStillReturnsEveryRowOnce` (AC-6, tie rule)
- `TimelineUnitTests.Order_IsScenarioDescending_ThenNullWallFirst_ThenWallDescending_ThenIdDescending`, `Cursor_*` (AC-6)
- `TimelineEndpointSqlTests.NoiseAndBackgroundContent_AreHiddenUnlessIncludeNoise` (AC-7)
- `TimelineEndpointSqlTests.Filters_NarrowByChannelOriginSearchAndInclusiveScenarioBounds` (contract filters)
- `TimelineEndpointSqlTests.OutOfRangeLimit_BadCursor_AndUnknownFilterValues_Are400_WithNoRowData`, `TimelineUnitTests.Query_*` (AC-7)
- `TimelineUnitTests.Excerpt_*` (contract: plain-text excerpt, max 500 chars)
- `TimelineEndpointSqlTests.FirstPage_Over50kPosts_IsTimed` (manual check: 50,000 posts, first page of 200 in 126 to 216 ms
  on LocalDB, 418 ms with `q`; under the 1 s threshold, so no `Posts(ExerciseId, CreatedScenarioTime)` index follow-up)
- `TimelineEndpointSqlTests.TenThousandPostsInOneScenarioInstant_FirstPageAndALaterPage_AreTimed` (Gate 1 W-001: 10,000
  posts in one instant; before the SQL seek 463 to 1,037 ms first page and up to 1,311 ms for page 12, after it 121 to
  139 ms for both)
- `TimelineUnitTests.Position_IgnoresTheId_AndAgreesWithTheFullOrderOtherwise` (AC-6, the SQL part of the order)
- `TimelineEndpointSqlTests.AnUnresolvableStoredZone_IsSentAsUtc_MatchingTheOffsets` (contract: `timeZone`)
- `TimelineEndpointSqlTests.AnExpiredAlert_KeepsOneStableRow_AcrossTheRealExpirySweep_AndAStaffClearStaysCleared` (sources: alerts)
- `TimelineEndpointSqlTests.ASetupPostRemovedDuringPrep_IsListedAsASetupTakedown_LikeATakedownOfASetupPostDuringTheExercise` (sources: setup posts)
- `TimelineEndpointSqlTests.InjectFired_WallClockIsTheFirstRelease_ElseTheEarliestChildPost` (sources: inject_fired)
- `TimelineEndpointSqlTests.AVisibleRevisionOfAnEngineItem_NamesTheControllerWhoMadeIt_WhileAnEnginePostNamesNobody` (contract: `actingHumanName`)
- `TimelineUnitTests.Query_FromAcceptsTheIsoShapes_ZAnOffsetOrNoneAsUtc`, `Query_FromRefusesANonIsoShape_WithAnIsoExample`
  (contract: `from` / `to`)
