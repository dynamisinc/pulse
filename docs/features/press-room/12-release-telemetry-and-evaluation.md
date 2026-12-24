# Story: Release telemetry, evaluator signals and the reaction hook

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-022, PRS-004 (NFR-007 disclosure), EVL-010 (approval-gate and release latency inputs), XC-004  ·  **Design decisions:** D4-002, D4-007  ·  **Issue:** #748
**Stack:** backend  ·  **World:** staff/data (+ one participant-facing disclosure string)  ·  **Wave:** 5  ·  **Effort:** M

## Context
The Press Room is a major evaluation source: *what did the PIO publish, when, was it accurate, did it address concerns?* (epic §1). Event emission lives with each action story (01 defines, 04/05/06 emit);
this story completes the loop: the world-reaction event (PRS-022) for E8, an evaluator-facing read model of the signals E10 needs, a completeness guard so no signal silently goes missing, and the NFR-007 capture disclosure.

## Acceptance Criteria
- [x] **Reaction hook (PRS-022).** Given a release publishes (now, scheduled, approved), then `PressReleaseObserver` (an `IContentPublishedObserver`, F04) raises `ReleasePublishedEvent { contentId, orgPersonaId, scenarioTime, headline, documentPresent, crossPosted }` to every `IReleaseReactionHook`; E8/E10 consumers attach there; a failing hook never fails the publish; a no-op default exists so E8 is not a prerequisite.
- [x] **Evaluator read model.** Given `GET /api/press/evaluation/releases` (staff evaluator/controller roles), then each release returns: first draft scenario time, first attachment time (when one exists), publish time, the draft→publish duration (and attach→publish when an attachment exists), revision count with each `edit`/`update` timestamp and acting human, input path (`rich` / `attachment` / `both`), embargo set/cancel events, approval requested/decided/returned with latencies, cross-post decision, and per-human attribution behind the org handle; wall and scenario time both present (staff DTO only).
  - *Note (Gate 1 W-2, then 12/24 after story 06):* the embargo and approval parts are read through the `IReleaseAuditReader`
    seam. Its registered reader, `TelemetryReleaseAuditReader`, reads the PC-5 events from the telemetry store: story 05's
    `press_embargo_set` / `press_embargo_cancelled`, and story 06's `press_approval_requested` / `press_approval_approved` /
    `press_approval_returned` (approval id, latency, approver and note length from the payload; the acting human and both
    clocks from the envelope), oldest first (wall clock, then scenario time, then a request before a decision, then event id), so `approvalsAvailable` is true and `joinKeys.approvalLatencySec` is the latest
    approving decision's latency. **Not covered:** three paths close a pending approval without a `press_approval_*` event (a
    staff bypass, a settings save that closes it, and the gate's `CloseLapsedAsync` for an org that no longer requires
    approval), so such a request still reads as pending (see Follow-ups).
- [x] **Edit timeline (PRS-004).** Given a release's `ContentItemRevision` `edit` rows, then the read model exposes a timeline with a "what changed" summary between drafts (text-length delta and changed fields; full snapshot diff on demand), sufficient to show "the hedge was added in revision 3".
- [x] **Latency joins (EVL-010).** Given a release linked to a storyline/inject with an expected response (E10's join), then the model exposes the keys E10 needs (release id, org, scenario publish time, approval latency separately); E5 computes no EVL metric itself.
- [x] **Completeness guard.** Given the PC-5 vocabulary, then a test fails when an E5 action (create draft, set/cancel embargo, publish, revise, request/approve/return) completes without its declared event, or emits a type not declared, or emits `content_published` for a participant release (FC-6: `press_release` only).
  - *Note (12/24, after story 06):* the approval actions (request, approve, approve with a cross-post, approve a held
    schedule, return) are driven through story 06's real approval service like every other action; nothing in
    `PressTelemetryCompletenessTests` is skipped.
- [x] **Actor shape (XC-004, COR-018).** Every E5 event carries wall + scenario time, `actor.actingHumanId` (the human behind the shared org account), `actor.orgPersonaId`, `channel: 'press'`; none carries absolute URLs (FC-9.3).
  - *Note (Gate 1 W-3):* F04's `content_revised` and `content_scheduled` do not carry `actor.orgPersonaId` for the press kind
    (F04's envelope, unchanged here). Until F04 adds it, E10 joins those rows to the org through the item
    (`target.entityId` → the release → `payload.org`). See Follow-ups.
- [x] **Capture disclosure (NFR-007).** Given the composer, then `GET /api/press/disclosure` (or the org DTO) serves the standing disclosure text ("Your drafting activity, including drafts and edit timing, is recorded for the exercise evaluation") for story 07's header; it is exercise-configurable text with a default.
- [x] **Session-level labelling.** Reader-side view metrics for releases are labelled session-level, not person-level, in the read model (NWS-030/EVL-012 convention).
  - *Note (cold review S-3, then W-A):* `views.sessionViews` counts reader sessions acting as themselves (participant actors)
    only. Shared read-only observers (COR-015, often the largest reach cohort) are counted apart in `views.observerSessionViews`:
    `article_view` rows stored as `actor.kind: system` whose `actor.sessionId` (stamped by the ingest with the caller's
    persisted `Session.Id`) is a `readonly` session bound to this exercise, counted per row as `sessionViews` is. The
    classification uses the server's session record, never client fields (final fold W-2): a participant posting
    `actor.kind: system` with `payload.sessionLevel: true` still carries its own participant session id and is not counted,
    and the payload flag is not read. Staff, engine and persona rows count in neither. Both fields are on the staff
    evaluation DTO only.
- [x] **Isolation and role (XC-001).** The route is staff-only and exercise-scoped; participants get 403/404; cross-exercise ids 404.
- [x] **Cross-post outcome on both paths (added 12/22, PO).** Given a release publishes with a cross-post asked for, either now or when its embargo comes due (F05 runner, nobody watching), then the server records the paired post's outcome (`posted` / `skipped` / `failed`, with the funnel's staff-only reason) and the evaluation read model shows it the same way on both paths: an embargoed release whose paired post fails reads exactly like publish-now's `pairedPost.status: failed`. Nothing reaches a participant DTO.
- [x] **Refused runner publishes (added 12/22, PO).** Given the embargo comes due and the runner's publish is refused (the release goes back to draft; no `press_*` event), then the read model reads the funnel's `content_schedule_failed` and shows it as an embargo outcome, `refused`, with the staff-only reason; the completeness guard includes it as the funnel's event.

## Out of Scope
E8 reaction logic, E10 dashboards/metrics/AAR export (EVL-010..015, EVL-030), client view telemetry (F15), approval UI (10).

## Technical Notes
Files: `Features/Press/Evaluation/**`. Reads `ContentItemRevision`, `PressReleaseEvent` (06), telemetry store. Observer registered in `AddPress()` (orchestrator). Wiring test on real `Program`.

## Dependencies
Stories 04, 05, 06; foundation F04. Can run with 08, 09, 10, 11, 13, 14.

## Tests
Observer test with a throwing hook; completeness test; read-model tests over a seeded draft→approve→publish→revise timeline; authz and isolation tests.

In-memory (`PressHarness` over the real funnel and the real `AddPress()`), `src/Pulse.WebApi.Tests/Features/Press/Evaluation/`:

`PressReleaseObserverTests`
- `APublishNow_RaisesOneEvent_ToEveryHook_WithTheAcShape` (AC-1: shape, every hook, the publishing human)
- `AThrowingHook_NeverFailsThePublish_AndTheOtherHooksStillRun` (AC-1)
- `TheEmbargoRunnersPublish_RaisesTheEvent_AsTheSchedulingHuman` (AC-1: scheduled)
- `AStaffPublishOfARelease_RaisesTheEvent_AndARestoreRaisesNothing` (AC-1)
- `TheDefaultHook_IsTheNoOp_AndAPublishSucceedsWithIt` (AC-1: no-op default)
- `OutOfScope_OrNotARelease_RaisesNothing` (AC-1, AC-9: fails closed)
- `AHungHook_IsAbandonedAtTheTimeout_AndTheNextHookStillRuns` (AC-1: a hung hook never holds up the publish)

`ReleaseEvaluationServiceTests` (seeded draft → edits → first attach → embargo set/cancel → publish with cross-post → update)
- `TheReadModel_CarriesEveryAcField_InBothClocks` (AC-2, AC-4)
- `TheEditTimeline_SaysWhatChanged_AndTheHedgeWasAddedInRevision3` (AC-3, incl. the diff on demand)
- `Views_AreLabelledSessionLevel_AndCountOnlyThisReleasesViews` (AC-8)
- `Approvals_FromTheAuditSeam_CarryLatencies_AndTheJoinKeysKeepApprovalLatencySeparate` (AC-2 approvals, AC-4; a fake `IReleaseAuditReader` for the projection)
- `ThePayloads_CarryNoAbsoluteUrl` (AC-6, FC-9.3)
- `AnotherExercise_SeesNoneOfThisExercisesReleases_AndItsIdsAreTheBare404` (AC-9: A sees only A, IDOR 404, `IgnoreQueryFilters` proves the rows exist)
- `AnUnresolvedScope_FailsClosed_AndANonReleaseOrMissingRevisionIs404` (AC-9: null / `Guid.Empty` scope)
- `TheDefaultAuditReader_ReadsOnlyItsOwnExercisesEmbargoEvents` (AC-9, the seam's default)
- `Views_InAnotherExercise_ThatNameThisReleasesId_AreNotCounted` (AC-8, AC-9: B's view of A's id never counts)
- `TheJoinKeys_CarryTheInjectId_TheReleaseWasPublishedFor` (AC-4)

`PressTelemetryCompletenessTests`
- `EveryDeclaredAction_IsDrivenHere_OrSkippedForStory06_AndEveryPc5TypeBelongsToAnAction` (AC-5)
- `CreateDraft_EmitsExactlyPressDraftCreated_WithTheActorShape` (AC-5, AC-6)
- `Autosave_EmitsNothing_TheTimelineIsTheRevisionRows` (AC-5)
- `SetAndCancelEmbargo_EmitExactlyTheirDeclaredEvents_WithTheActorShape` (AC-5, AC-6)
- `PublishNow_EmitsExactlyPressRelease_NeverContentPublished_WithTheActorShape` (AC-5, AC-6)
- `TheEmbargoReleasingIt_IsAPublishToo_ExactlyPressRelease` (AC-5, AC-6)
- `ACrossPostPublish_EmitsPressReleaseAndTheCrossPostOutcome_NowAndOnEmbargo` (AC-5, AC-6, AC-10; one real runner tick)
- `ARefusedRunnerPublish_EmitsExactlyTheFunnelsContentScheduleFailed_AndNoPressEvent` (AC-5, AC-11; one real runner tick)
- `Revise_EmitsExactlyContentRevised` (AC-5, AC-6)
- `TheGuard_FailsOnAMissingEvent_AnUndeclaredType_OrAContentPublishedRelease` (AC-5: the guard bites)
- `RequestApproval_EmitsExactlyPressApprovalRequested_WithTheActorShape`, `Approve_EmitsPressApprovalApproved_AndTheFunnelsPressRelease_WithALatency`,
  `ApproveWithCrossPost_AlsoEmitsTheCrossPostOutcome`, `ApproveScheduled_EmitsTheApproval_AndTheEmbargoItSets`,
  `ApprovingALapsedSchedule_PublishesNow_AndEmitsExactlyApprovesSet`,
  `Return_EmitsExactlyPressApprovalReturned_WithTheNoteLengthNotTheNote` (AC-5, AC-6, AC-10; story 06's real verbs. The
  decision is the approver's; the publish or embargo it releases stays the author's)

`ReleaseApprovalAuditTests` (12/24, after story 06)
- `TheDefaultAuditReader_ReadsApprovals_OnlyFromItsOwnExercise` (AC-2, AC-9: B and an unset scope read nothing; the rows exist)
- `TheReadModel_ShowsARealRequestThenApprove_WithItsLatency_InTheJoinKeysToo` (AC-2, AC-4)
- `ARequestReturnedThenRequestedAgainAndApproved_ReadsInOrder_AndTheLatencyIsTheSecondCycles` (AC-2, AC-4: oldest first; the
  approve names the second request; the join key is the second cycle's latency)
- `AnApprovalRow_WithNoReadableApprovalId_IsSkipped_TheGoodOneIsRead` (AC-2)
- `EqualInstants_ReadByScenarioTimeThenRequestFirstThenEventId_NotByInsertionOrder` (AC-2: wall clock, then scenario time,
  then a request before a decision, then event id)
- `TheDerivedAttachmentRow_IsNotAMediaChange_ThePayloadDocumentIs` (AC-3; an image in role `attachment` still reports `media`)
- `EachSnapshot_DropsTheRowDerivedFromItsOwnDocument` (AC-3: a PDF swap and a detach report only `document`)

`ReleaseEvaluationServiceTests.TheApprovalLatencyJoinKey_IsTheLatestApprovingDecisions_WhenThereAreSeveral`,
`TheApprovalLatencyJoinKey_IgnoresALaterReturn`, `TheApprovalLatencyJoinKey_IsNull_WhenNothingWasApproved` (AC-4)

`PressEvaluationEndpointsSqlTests.AHeldPublish_ComesBackAsARequestedApproval_WithItsIdAndLatency` (AC-2, real SQL and pipeline)

`ReleaseEditDiffAndDisclosureTests`
- `Summarize_ReportsTheTextDelta_AndTheChangedFields_TopLevelAndPayload`, `Summarize_OfIdenticalStates_ChangesNothing_AndTextLengthIgnoresMarkupAndEntities`,
  `HasDocument_And_Parse_AreDefensive`, `CurrentSnapshot_HasF04sSnapshotShape` (AC-3)
- `TheDisclosure_IsTheDefault_UntilTheExerciseConfiguresOne_AndIsScopedToItsExercise`,
  `AConfiguredDisclosure_IsCleanedToPlainText_AndAnUnusableOneFallsBackToTheDefault` (AC-7)

Real `Program` + real SQL (`[RequiresDockerFact]`), `PressEvaluationEndpointsSqlTests`
- `TheEvaluationRoutes_AdmitEvaluatorsAndControllers_AndRefuseEveryoneElse` (AC-9: evaluator/controller 200; planner, other-exercise
  evaluator, PIO, read-only 403; anonymous 401)
- `TheList_IsTheStaffReadModel_InBothClocks_ForThisExerciseOnly` (AC-2, AC-8, AC-9)
- `AnotherExercisesReleaseId_IsTheBare404_OnEveryEvaluationRoute` (AC-9)
- `TheDisclosure_IsServedToTheComposersParticipantSession_WithTheDefaultText` (AC-7)

`ReleaseEvaluationColdReviewTests` (cold review folds; real funnel, real `AddPress()`, real runner ticks)
- `AStaffScheduledRelease_WhosePairedPostFails_RecordsFailed_ByOneRealRunnerTick` (AC-10, W-1)
- `ARestore_IsAttributedAsRestored_NeverAsPublished` (AC-2, W-2)
- `ARefusedEntry_TakesTheStaffReschedulesDueTime_NotTheLastPressEmbargoSet`,
  `ARefusedEntry_KeepsItsDueTime_WhenTheAuthorReEmbargoesAfterTheRefusal`, `RefusedDueTime_ReadsTheFunnelsPrefix_AndIsNullOtherwise` (AC-11, W-3/W-4)
- `NoPairedPersona_PublishNow_IsRecordedAsSkipped_WithTheResponsesOwnReason`, `NoPairedPersona_OnEmbargo_IsRecordedAsSkipped_TheSameWay` (AC-10, W-4)
- `TheObserver_RecordsNothing_AndSavesNothing_WhenTheUnitOfWorkHasPendingChanges` (AC-10, W-4)
- `EachHook_RunsInItsOwnScope_PinnedToTheReleasesExerciseAndOrganization_NeverThePublishsDbContext` (AC-1, AC-9, S-1, W-B)
- `AHookWhoseConstructorThrows_IsSkippedAlone_TheOthersStillRunInTheirPinnedScopes` (AC-1, S-a)
- `ASoftDeletedRelease_StaysInTheReadModel_FlaggedDeleted_AndOnlyInItsOwnExercise` (AC-2, AC-9, S-2)
- `ReaderViews_AndObserverViews_AreCountedApart_ByTheServersSessionKind_NeverTheClientsFields` (AC-8, AC-9, S-3, W-A, final W-2)

`ReleaseReactionHookFallbackTests` (final fold: the hooks' fallback build)
- `AForwardingSingletonFactoryHook_IsNotDisposedByTheObserver_WhenAnotherHookThrows` (AC-1, W-1)
- `AnInstanceRegisteredHook_RunsInTheFallback_AndIsNotDisposedByTheObserver` (AC-1, S-3)
- `ATypeRegisteredHook_BuiltByTheFallback_IsDisposedByTheObserver_AfterItRuns` (AC-1, S-3)
- `NoHookRuns_WhenTheReleasesExerciseRowCannotBeRead_ThereIsNoTenantToPin` (AC-1, AC-9, S-3)

`PressEvaluationRouteFilterTests.EveryEvaluationRoute_IsGatedByThePressEvaluatorRoleFilter` (AC-9, W-4: the real
`MapPressEvaluation()` routes run in memory; 401 / 403 / 403 / handler)

`TelemetryEnvelopeAuthorityTests.ALookalikeEventType_IsRefusedWith400_ByTheAsciiGrammar_BeforeTheSetCheck`,
`EveryShapeOfClientEventType_FitsTheGrammar` (C-1)

`TelemetryEventTypeGrammarContractTests.EveryEventTypeInEveryFrontendWireContract_FitsTheGrammar`,
`EveryKnownTelemetryEventType_InSchemaTs_FitsTheGrammar`, `EveryServerOwnedEventType_FitsTheGrammar` (C-1, S-b: reads every
`features/*/contract/*.json` and `KNOWN_TELEMETRY_EVENT_TYPES` from source, so a client type that breaks the grammar fails CI)

`ReleaseCrossPostAndRefusalTests` (added 12/22; real funnel, real `AddPress()`, one real `ContentScheduleRunner` tick)
- `PublishNow_AFailedPairedPost_IsRecordedAsFailed_WithTheResponsesOwnReason` (AC-10)
- `OnEmbargo_AFailedPairedPost_IsRecordedTheSameWayAsPublishNow_ByOneRealRunnerTick` (AC-10, XC-002: nothing on the author view)
- `OnEmbargo_APostedCrossPost_IsRecordedAsPosted_WithThePairedPostId`, `NoPairedPoster_IsRecordedAsSkipped_WithTheResponsesOwnReason`,
  `APublishWithNoCrossPost_RecordsNoOutcome`, `Classify_PostedWins_ARequestWithNoPostIsFailedPendingTheSkipChecks_AndNothingElseIsRecorded` (AC-10)
- `ARefusedRunnerPublish_ReadsAsARefusedEmbargo_WithTheStaffOnlyReason_AndNoPressEvent` (AC-11, XC-002)

`PressEvaluatorRoleFilterTests` (Gate 1 S-4)
- `AParticipantOrReadOnlySession_IsTheForbiddenKind`, `AStaffPrincipal_IsNeverTheForbiddenKind_SoAnUnresolvedStaffSessionFallsThroughTo401`,
  `NoIdentity_IsNotTheForbiddenKind` (AC-9)

Telemetry ingest, server-owned types (Gate 1 W-1; `Telemetry/`)
- `TelemetryEnvelopeAuthorityTests.AServerOwnedEventType_IsRefusedWith400_ForEverySessionKind`,
  `AServerOwnedEventType_IsRefused_InAnyCaseOrWithSurroundingSpaces`, `AClientEventType_IsStillAccepted`,
  `TheServerOwnedSet_CoversEveryPressTelemetryType` (AC-5, AC-6: the record cannot be forged)
- `TelemetryIngestTests.ServerOwnedEventTypes_Return400_AndPersistNothing_WhileArticleViewIsStillAccepted` (Docker)

Wiring on the real `Program`, `PressCompositionRootWiringTests`
- `ProgramCs_MapsThePressRoutes_Once` (the four new routes), `ProgramCs_WiresStory12_TheObserverTheAuditSeamTheDisclosureAndTheReadModel`,
  `AddPress_IsIdempotent_AndLetsALaterStoryReplaceTheGate` (story 12 registrations once, Scoped)

## Implementation notes (build, 12/22)

**Files.** All new code is in `Features/Press/Evaluation/**`. Shared files touched additively: `Contracts/PressSeams.cs`
(`ReleasePublishedEvent` gains init-only `Headline`, `DocumentPresent`, `CrossPosted`; the positional members are unchanged),
`PressServiceCollectionExtensions.cs` (one commented `AddPressEvaluation()` block) and `PressEndpoints.cs` (one commented
`MapPressEvaluation()` call at the end of `MapPress()`). **`Program.cs` needs no change**: everything rides the existing
`AddPress()` / `MapPress()` lines. No funnel file (`Channels/Content/Publish/**`, `Channels/Contracts/**`) is changed. No
schema change. Later additions: the shared telemetry ingest (`Telemetry/TelemetryEnvelopeAuthority.cs`, the new
`Telemetry/ServerOwnedTelemetryEventTypes.cs`, a doc line in `TelemetryController.cs`; Gate 1 W-1, its own commit), and the
additive PC-5 declaration of `press_crosspost_outcome` (`Contracts/PressTelemetry.cs`, `pressWireContract.json`,
`features/press/contract/telemetry.ts`, `core/telemetry/schema.ts` + its count test; AC-10).

**Reaction hook (AC-1).** `PressReleaseObserver` acts in `OnPublishSideEffectsCompletedAsync` (publish-now, the F05 runner and
an approve all go through the funnel's publish; a restore does not call it, so a restore raises nothing). It runs only when the
ambient scope is the item's exercise, raises to every registered `IReleaseReactionHook` (each in its own try/catch), and also
catches its own faults, on top of the funnel's per-observer catch. `CrossPosted` = the paired post exists after the side
effects; `ActingHumanId` = the actor of the publish event the funnel just committed (`press_release`, or `content_published` for
a staff publish), falling back to the item's drafter. The funnel's `PublishSideEffectsOutcome` carries no caller, so that one
indexed read stays (a funnel contract change otherwise); it is limited to channel `press`, and both types are refused over HTTP
(below). Any release-kind publish raises, including a controller publishing as the org (PRS-020). Hooks run inline on the
publish request or the runner tick after commit. `IReleaseReactionHook` tells hooks to enqueue and return, and each hook runs
under a 5 s timeout (its token is cancelled, the observer stops waiting, and the timeout is logged), so a hung hook cannot
stall a publish or a tick. Each hook is resolved in its own DI scope, pinned to the release's exercise (cold review S-1) and
to that exercise's organization, read once from its row through the shared `ExerciseFactsReader` by the server-resolved scope
(W-B, the same pinning as `ContentScheduleRunner.CreateExerciseScope`), so it never shares the publish's `PulseDbContext`; an
abandoned hook keeps its own scope until it finishes. The hooks are counted from their registrations
(`ReleaseReactionHookRegistrations`, a singleton view of the service collection), so no unpinned scope is ever built (S-a).
When the container cannot build the set because one hook's constructor throws, each other hook is built alone from its
registration in its pinned scope, so only the throwing hook is skipped (the set's failure is logged once per hook as
EventId 7488, the throwing hook's own as a hook failure). On that path the observer disposes only a hook it built from a
type registration; an instance registration and a factory's result (which may be a container-owned singleton, as with a
forwarding factory) are never disposed by it (final fold W-1). A hook that blocks
the thread synchronously before returning its task cannot be abandoned, so the seam forbids it.

**Server-owned telemetry (Gate 1 W-1, shared platform file).** `POST /api/telemetry` refuses every server-owned event type
(`Telemetry/ServerOwnedTelemetryEventTypes.cs`: the 7 PC-5 types, the funnel's `content_published` / `content_revised` /
`content_retracted` / `content_scheduled` / `content_schedule_failed` / `press_release`, and the other channel types marked
Server) with 400, for every session kind, matched case-insensitively and trimmed (the collation is CI and SQL ignores
trailing spaces). No browser code emits any of them. So every row the read model and the audit reader trust was written
in-process by the server.

**Strict eventType grammar (cold review C-1, shared platform file).** The set check alone was bypassable:
`SQL_Latin1_General_CP1_CI_AS` compares lookalikes (a full-width `p`, a trailing NUL, a trailing U+2D00, a zero-width space)
as equal to the real type in `=` and `IN`. So before the set check, the ingest refuses with 400 any `eventType` that does not
match `^[A-Za-z0-9_.\-]+\z` (`ServerOwnedTelemetryEventTypes.EventTypePattern`). Every type the frontend, the e2e suite and
the load test emit fits it (`article_view`, `engine.reviewed`, `staff-action`, ...). This also closes the `content_scheduled`
forgery that predates this branch: `ScheduledByReader` reads `content_scheduled` to decide which human the F05 runner acts
as, so a forged lookalike row could have chosen it.

**Evaluator read model (AC-2..AC-4, AC-8).** Three staff routes (`PressEvaluatorRoleFilter`: evaluator or controller enrolled
on the resolved exercise):
- `GET /api/press/evaluation/releases`: every release (`channel press`, `kind release`), oldest draft first, plus
  `approvalsAvailable`. Soft-deleted releases are included with `deleted: true` (XC-010: kept for the AAR; cold review S-2),
  read through `IncludingSoftDeleted<ContentItem>()`, which re-applies the fail-closed exercise predicate.
- `GET /api/press/evaluation/releases/{id}`: `{ release, approvalsAvailable, timeline }`. Each timeline entry is a revision with
  `change { textLengthBefore, textLengthAfter, textLengthDelta, changedFields }`. Revision *n* changed `snapshot(n)` into
  `snapshot(n + 1)`, and the last one changed into the release as it is now (rebuilt in F04's snapshot shape). Server-derived
  `slug` and `payload.org` are never reported, and `media` is compared without the derived document row (role `attachment`
  and that snapshot's `payload.document.mediaId`): since #1032 the funnel derives that row from `payload.document`, which is
  already reported as `document`, so a PDF attach is not also `media`, and a pre-fix release's healing save (the row
  appearing, nothing else) reports nothing. Any other `attachment` row (an image a staff, inject or engine writer attached)
  is a real `media` change.
- `GET /api/press/evaluation/releases/{id}/revisions/{number}`: the full before/after snapshots (the "diff on demand"). The
  `{number}` segment has no route constraint, so a non-number reaches the role gate first and then gets the bare 404. With an
  `:int` constraint it would fall out of routing as an unauthenticated 404, which the org-scope route sweep would reject.

Every instant is `{ scenarioTime, wallClock }` and every duration is `{ scenarioSec, wallSec }`. First attachment = the
creation when the release was created with a PDF; otherwise the first revision whose resulting state has one (story 04 makes
the first attach its own `edit`, FU-9). The cross-post decision is `{ requested (press_release.crossPost; null for a staff
publish), posted (paired post exists) }`. Attribution lists each acting human (with the exercise account's display name when
there is one) and their actions (`drafted / edited / embargoed / approval / published / revised / restored`; a restore is
the funnel's `content_published` with `action: restore` and is never counted as a publish, cold review W-2). Views are
`article_view` counts in two fields, labelled `level: "session"` with a standing label: `sessionViews` from participant
actors only (cold review S-3: staff previews, system, engine and persona rows do not count), and `observerSessionViews` from
shared read-only observers (W-A, then final W-2: rows stored as `system` whose ingest-stamped `actor.sessionId` joins to a
`readonly` `Session` bound to this exercise, per COR-015; `Session` is unscoped by design, so the exercise bound is explicit,
and only session ids are read; no client field decides). `joinKeys` is `{ releaseId, orgPersonaId, publishedScenarioTime,
approvalLatencySec, injectId }`, where `injectId` is `ContentItem.InjectId` (null when no inject drove the release) and `approvalLatencySec` is the last `approved` entry's latency. No EVL metric is computed.

**The audit seam (`IReleaseAuditReader`, in `Features/Press/Evaluation/`).** The read model reads the embargo and approval
trail only through `ReadAsync(releaseIds)` plus `ApprovalsAvailable`. It takes no exercise id. The default,
`TelemetryReleaseAuditReader`, reads the `press_embargo_set` / `press_embargo_cancelled` rows story 05 commits to the telemetry
store (actor, both clocks, `scheduledScenarioTime`, `approversNotified`) and, since story 06, the `press_approval_*` rows its
gate and approval service commit (`approvalId`, `latencySec`, `approverHumanId`, `noteLength` from the payload; actor and
clocks from the envelope; a row with no readable `approvalId` is skipped). `ApprovalsAvailable` is true. Same filtered
context, same channel-and-type filter, no filter bypass.

**Cross-post outcome (AC-10, added 12/22).** The funnel's `PublishSideEffectsOutcome` carries no side-effect result, so
`PressReleaseObserver` records it from the facts the funnel leaves in the same unit of work, right after its side effects ran:
`posted` when the item now carries a `PairedPostId`; otherwise, when the publish asked for one, `skipped` when
no `IPairedSocialPoster` is registered or the outlet has no paired persona in the exercise (the poster's documented null
case), else `failed`. "Asked for one" is what the funnel resolved (call options, or the persisted ones the runner replays),
noted per scope by `ReleaseKindDescriptor.PublishTelemetryPayload` into `ReleaseCrossPostRequests` (in `Press.Contracts`, so
`Press.Kind` does not depend on `Press.Evaluation`, S-c) for every release publish,
participant or staff (cold review W-1), with `press_release.payload.crossPost` as the fallback. The reasons are the funnel's own warning constants, so they match story 05's `pairedPost.message` word
for word. It writes one new PC-5 server event, `press_crosspost_outcome` (`payload { outcome, reason?, pairedPostId?,
orgPersonaId }`, actor = the publishing human with the org handle, scenario time = the publish instant), before the hooks
run, in its own try/catch (EventIds 7485/7486), and never commits a write it did not make (it skips if the unit of work
has pending changes). Nothing is recorded for a publish that asked for no cross-post. The read model's `crossPost` gains `outcome` and
`reason`. No funnel file is changed. The event type is press-owned: declared in `PressTelemetry` (the C# twin) and, additively,
in `pressWireContract.json`, `features/press/contract/telemetry.ts` and `KNOWN_TELEMETRY_EVENT_TYPES` (`schema.ts`, with its
count test 40 → 41); it is not in FC-6b's `ChannelTelemetryEventTypes` (a funnel-signoff path), and `POST /api/telemetry`
refuses it. Known edge: if the funnel's id-recording save fails after a post was made, the item has no `PairedPostId` and
the outcome reads `failed` where publish-now's response says `posted` (a rare race the funnel already reports as
`SideEffectIdsNotRecordedMessage`).

**Refused runner publishes (AC-11, added 12/22).** The read model reads the funnel's `content_schedule_failed` (channel
`press`) itself, not through `IReleaseAuditReader`, so it survives story 06 replacing the reader. Each one is an embargo
entry `{ kind: "refused", scheduledScenarioTime, at (both clocks), actingHumanId, reason }`, where `reason` is the funnel's
staff-only `lastError` text and `scheduledScenarioTime` is the due time the funnel wrote into that text
(`Scheduled publish for {UTC} was refused: ...`), or null when it carries none. Not the last `press_embargo_set`: a staff
unschedule or reschedule emits no `press_embargo_*` event (cold review W-3). The release is back in `draft` and has no `published`. A
refusal is not attributed to anyone as a publish. `PressActionEvents` gains `publish_with_cross_post` (`press_release` +
`press_crosspost_outcome`) and `embargo_refused` (the funnel's `content_schedule_failed` only), both driven by the guard
through one real `ContentScheduleRunner` tick.

**Completeness guard (AC-5).** `PressActionEvents.Declared` is the action → events table. Approve declares
`press_approval_approved` plus the funnel's `press_release`, because an approve publishes; `approve_with_cross_post` adds
`press_crosspost_outcome`, mirroring `publish_with_cross_post`; `approve_scheduled` (approving a held schedule) declares
the approval plus the embargo it sets, the funnel's `content_scheduled` and `press_embargo_set`. It covers only an embargo
time still in the future: approving a schedule whose time has lapsed publishes now, and that is `approve`. Revise declares the funnel's
`content_revised`. Schedule and unschedule declare the funnel's `content_scheduled` next to the PC-5 event. Autosave declares
nothing. A test fails if any declared action is not driven.

**Actor shape (AC-6).** Asserted on every PC-5 event the branch emits. `press_release` is built by the funnel from the caller,
so its org is `payload.orgPersonaId` (the story 05 W-5 decision), not `actor.personaId`. The funnel's `content_scheduled` /
`content_revised` carry the human and `channel: press` but no org. That is F04's envelope, and is not changed here.

**Disclosure (AC-7).** `GET /api/press/disclosure` returns `{ text }` behind the press participant-session filter and the
channel gate: staff get 403, and press off gets the bare 404. `IPressDisclosureSource` defaults to the exercise's Wire Room
`SkinOverridesJson.ext.press.disclosure`, cleaned to plain text and capped at 400 characters. Otherwise it returns the
standing default. Today that key is set through the F03 outlet admin. F03 validates `ext` strings as CSS-safe values, so text
containing `; ! @ < > { } \` or `word(` is refused there; the default and ordinary sentences pass.

**Role answers.** A participant, PIO or read-only session on the evaluation routes gets **403**. This mirrors the press
participant filter's 403 for staff. It differs from the role matrix's `ExerciseRoleFilter`, which answers a non-staff session
401. A planner gets 403 (the AC names evaluator and controller). An org-scope staff session gets 401 (no scope). A staff
principal whose staff session does not resolve gets 401, not 403 (Gate 1 S-4): the 403 is only for an identity with no staff
user id and a non-staff session kind.

## Follow-ups
- **Orchestrator: fold `press_crosspost_outcome` into FC-6b** (`ChannelTelemetryEventTypes` + `wireContract.json`, a
  funnel-signoff path), as for the funnel's `content_scheduled`. Until then it is press-owned (`PressTelemetry`), and
  `PressTelemetryTests` names it as the one exception to "FC-6b registers every PC-5 string".
- **Optional F04 change (needs Tom's sign-off): carry the side-effect warnings on `PublishSideEffectsOutcome`.** The observer
  would then read the funnel's actual cross-post result instead of re-checking the poster's documented null case, which
  also closes the id-recording-save edge above.
- **F04 change (needs Tom's sign-off): a structured `scheduledScenarioTime` on `content_schedule_failed` (cold review S-d).**
  A refused entry's due time is parsed today from the funnel's reason text (`RefusedDueTime`, the `Scheduled publish for
  <instant> was refused: ` prefix), and is null when the text changes shape. Carrying the due instant as a payload field
  would remove the parse. It is a funnel change (`Features/Channels/Content/Publish/**`), so it waits for Tom.
- **Approvals closed without a decision event read as pending.** The evaluator trail is built from the three
  `press_approval_*` events. Three paths close a pending approval without one: a staff bypass (`ReleaseApprovalBypassObserver`),
  a settings save that closes it, and the gate's `CloseLapsedAsync` (an open request of an org that no longer requires
  approval). The evaluator view still shows such a request as pending, with no decision or latency. Closing it needs either a PC-5 event for those closes (a story 06 / contract change) or a reader over story 06's
  `PressReleaseEvent` trail, which records them. (Resolved otherwise: the reader now reads story 06's approval events, and
  the completeness guard drives its verbs with nothing skipped.)
- **Story 07 client switch.** The composer header hardcodes the disclosure string; 07 is in an open PR. Once it merges, fetch
  `GET /api/press/disclosure` (mock fixture first) so an exercise-configured text reaches the header.
- **F03 text rules for `ext.press.*`** (already raised by story 01 for the letterhead). The disclosure key needs the same
  plain-text rule, so punctuation such as `;` is accepted.
- **Move the disclosure to a typed press setting (Gate 1 W-4).** For December the text stays on the Wire Room outlet's
  `ext.press.disclosure`. Move it to a typed per-exercise press setting; story 14's settings panel is the natural home. Keep
  `IPressDisclosureSource` as the seam, so only the source implementation changes.
- **F04: carry `actor.orgPersonaId` on press-kind `content_revised` and `content_scheduled` (Gate 1 W-3).** Until then E10
  joins those rows to the org through the item (`target.entityId` → the release → `payload.org`).
