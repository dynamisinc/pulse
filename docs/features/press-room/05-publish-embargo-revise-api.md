# Story: Publish, embargo, revise and cross-post API

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-003, PRS-005, PRS-013, PRS-022 (publish event), PRS-020 (the single-gate server half)  ·  **Design decisions:** D4-002, D4-003, D4-004  ·  **Issue:** #741
**Stack:** backend  ·  **World:** participant write path  ·  **Wave:** 4  ·  **Effort:** L

> **Funnel sign-off (Tom, 2026-12-18: "All three (Recommended)").** The three additive F04 funnel changes this story makes
> are approved: `IContentKindDescriptor.AcceptsParticipantPairedPost` (only `release` opts in, and it admits only
> `pairedPost`), `IContentKindDescriptor.PublishTelemetryPayload`, and `ReviseOptions.AcceptAttachedMedia`. **Condition:**
> each changes nothing while unset, pinned by tests (`FunnelReleaseSeamTests`: default members answer false / null, the
> revise flag defaults to false, a non-opting kind and an unset flag behave exactly as before).
>
> **Funnel sign-off (Tom, 2026-12-23, press defect D-15-1, Option A).** "Funnel derives the release attachment row from
> `payload.document`, all writers, 2026-12-23." Two additive default members on `IContentKindDescriptor`:
> `DerivesPayloadDocument` (false) and `PayloadDocumentMediaId(payload)` (null); only `release` opts in. For an opting kind,
> `ContentPublishService.PrepareAsync` (create, edit, revise) drops every `document` entry from the write's `media` and
> appends the payload's document as the one `attachment` row (`ContentPublishService.PayloadDocument.cs`). Rules:
> - **Isolation:** the id is resolved through the central exercise query filter (the guarantee) and only as a `document`
>   asset; unknown, another exercise's or a non-document id is a 400 (`MediaNotFoundMessage`) and never a row. The explicit
>   `ExerciseId` predicate in that lookup is belt-and-braces behind the filter: on its own it is redundant, and no test
>   separates it (the cross-exercise test fails only when the filter is bypassed too). The release descriptor's own
>   validation normally refuses such an id first, as `DocumentNotFound`.
> - **Writers:** staff, engine and inject callers may attach any document in the exercise (the funnel's existing staff media
>   rule). A participant's document is a row only if it is their own upload or, with `AcceptAttachedMedia`, already a row;
>   otherwise it stays payload-only, never a row, on a save or a revise
>   (`ReleaseAttachmentRowTests.APublishedReleaseWrittenBeforeTheRowExisted_AnOrgMatesReviseDoesNotTurnThePdfIntoARow_ButTheUploadersDoes`).
> - **Dropped media and the warning (Gate 1 S-4):** a `document` entry in the write's `media` is dropped silently when it is
>   the payload's document or has EVER been a row on the item, soft-deleted rows included (the console round-tripping: after
>   a save it updates only `version`, so its next save after a swap or detach still sends the old row; read through
>   `IncludingSoftDeleted`, which keeps the exercise predicate). Any other adds `PayloadDocumentIgnoredMediaMessage` to the
>   result's `SideEffectWarnings` (through `ContentPublishNotes`). The warning reaches the API response body
>   (`sideEffectWarnings`), so an API caller who lists a PDF in `media` can see why it was not attached; the staff
>   console does not show warnings on create or save (it shows them on publish, schedule, revise, retract, restore,
>   unschedule and delete). Only a write that goes ahead carries the note. Pinned by `PayloadDocumentDerivationTests`
>   (`TheConsolesSecondSave_AfterASwapOrDetach_StillSendingTheOldRow_IsSilent_AndTheRowsStayRight`,
>   `ACreateWhoseMediaNamesItsOwnPayloadPdf_IsSilent_AndWritesOneRow`, `ARefusedWrite_LeavesNoNote_ForTheNextChangeInTheSameScope`).
>   Asset kinds come from `ResolveMediaAsync`'s one read (Gate 1 S-2); the derivation adds no query for the strip.
> - **Startup rule (Gate 1 S-3):** `ContentKindStartupCheck` refuses a kind with `DerivesPayloadDocument` whose
>   `AllowedMediaKinds` lacks `document`.
> - **Scheduled edits (Gate 1 W-1):** the runner publishes without `PrepareAsync`, so the row it serves is the one the last
>   edit derived; a staff swap or detach of a scheduled release's PDF is what the runner publishes
>   (`ReleaseAttachmentRowTests.AStaffEditOfAScheduledReleasesPdf_IsWhatTheRunnerPublishes`).
> - **Cap:** the row takes one of `MaxMediaPerItem` (20) slots; past it a 400 (`PayloadDocumentMediaLimitMessage`), except an
>   item written before D-15-1 whose stored payload already names the document with no row: that save keeps it payload-only.
> - **No backfill, no data migration** (Tom): older releases heal on their next save with a free slot. A scheduled release
>   written before the fix is published by the runner without a save, so it publishes without a download until edited.
> - This closes the staff gap: story 13's console editor and inject-fired releases get the row with no frontend change (the
>   console round-trips the item's `media`, derived row included; the funnel drops and re-derives it).
> - Pinned by `PayloadDocumentDerivationTests` (funnel, the test descriptor does not validate the id), `ReleaseAttachmentRowTests`
>   and `ReleaseAttachmentEndpointsSqlTests.AConsoleWrittenRelease_WithAPdf_Published_DownloadsForACitizen`; a kind that does
>   not opt in gets no row and its media unchanged (`AKindThatDoesNotDerive_GetsNoRow_AndItsMediaAreExactlyWhatItSends`).

## Context
The verbs that make a release visible: publish now, embargo/schedule, cancel the embargo, revise after publish, and the optional social cross-post. All go through `IContentPublishService`
(FC-7); embargo release at the scheduled scenario time is foundation F05. The approval gate is consulted through `IReleaseApprovalGate` (story 01 seam; real impl story 06).

## Acceptance Criteria
- [x] **Publish now.** Given a draft and a human allowed to release as its org, when `POST …/publish` is called with `confirmed: true`, then the gate is consulted; on `Pass` the item publishes through the funnel (scenario time from `IExerciseClock`, `ContentPublished` push, observers), the response carries the permalink, and exactly one `press_release` event (never also `content_published`) is emitted with the PC-5 payload.
- [x] **Confirmation is a server contract (D4-002).** Given a publish or schedule call without `confirmed: true`, then it is a 400 with a readable reason and nothing changes; there is no endpoint that publishes as a side effect of a document upload or a draft save.
- [x] **Embargo (PRS-003).** Given `POST …/schedule { scenarioTime }`, then the time must be ≥ the current scenario time, the item becomes `scheduled` via the funnel, one `press_embargo_set` is emitted, participant reads never include it (F06) **and no list — the wire, a newsroom, the portal Press module — ever lists it** (R-P1), while the author-org and staff DTOs show it with the scheduled scenario time, and F05 publishes it at that time with the **scheduling human** as actor. *(Met. Build 12/18 met the press side; the runner clause is now proven end to end with F05 #817 merged: `ReleaseScheduledRunnerTests`.)*
- [x] **Cancel embargo (D4-002, sign-off #2).** Given a scheduled release, when `POST …/unschedule { confirmed }` is called, then it returns to `draft`, a `PressReleaseEvent` audit row ("embargo cancelled by {human} at {scenario time}") is written, approvers (story 06 `IApprovalNotifier`) are notified wire-internally when the gate is enabled for the org, and `press_embargo_cancelled` is emitted with `approversNotified`. *(Build 12/18: met on the press side through the `IPressAuditTrail` seam, which unschedule calls in the same transaction as the event. The `PressReleaseEvent` row itself lands with story 06, entity and migration M2.)*
- [x] **Revise own (PRS-005, Q6).** Given a published release, when an org member calls `POST …/revise { note?, fields }`, then it records a visible `update` revision (scenario time, optional note), prior content is preserved in the revision snapshot, `RevisionCount` increments, `ContentRevised` is pushed and one `content_revised` event is emitted; `correction` and `silent_rewrite` are **not** reachable by participants (400) — those are staff levers.
- [x] **Cross-post (PRS-013, D4-004).** Given `crossPost: { text? }` is present, when the release publishes, then `PublishOptions.pairedPost` is passed (default text = headline verbatim, ≤ 280 code points) and the result reports `pairedPost` status; absent means **no post** (server default is off); a scheduled release's decision is passed to `ScheduleAsync(id, time, PublishOptions{ pairedPost })`, persisted in `PublishOptionsJson` and replayed by F05's runner (FC-7a, press FU-3 resolved) — no E5 observer and no double-post (F18's claim); a failed post never blocks the publish.
- [x] **Cross-post preview.** Given `POST …/crosspost-preview`, then it returns the exact link-card data (title, description, image, source name, handle) the post would use, built by the same projector as F06's link resolver, even for an unpublished release, and only for org members.
- [x] **State machine and concurrency.** Illegal transitions (publish a published release, schedule a retracted one) are 409 with current state; a stale `version` is 409; two simultaneous publishes yield exactly one `ContentPublished`.
- [x] **No retract (Q6) and no leaks (XC-002).** No participant route retracts; responses never include staff fields; telemetry actors carry the human behind the org handle (COR-018).
- [x] **Isolation (XC-001).** All routes are behind `RequireChannelEnabled('press')` and exercise-scoped; wrong-exercise ids are 404; added to the standing isolation suite.

## Out of Scope
Approval holding/approve/return (06); UI (07–11); the telemetry evaluator projection (12); the retract and restore verbs (foundation F07, staff); media-persona embargo leaks (parked).

## Technical Notes
Files: `Features/Press/Publishing/**`. Rate-limit like `InjectFireRateLimiterPolicy`. There is no cross-post observer: F04 persists `PublishOptions` at schedule time and F05 replays them (`PayloadJson.crossPost` is only the draft-state checkbox the composer reads back). Cross-post AC is fully verifiable only once F18 lands (seam is a no-op until then, reported as `skipped`).

## Dependencies
Stories 01, 04; foundation F04, F05; F18 for the cross-post AC. Can run with 06, 07, F15, F16, F17, F19.

## Tests
Service tests per verb and per illegal transition; clock-jump test with F05; leak test; isolation additions; wiring test.

In-memory (`PressHarness` over the real funnel and the real `AddPress()`), `src/Pulse.WebApi.Tests/Features/Press/Publishing/ReleasePublishServiceTests.cs`:

- `Publish_GoesThroughTheFunnel_WithThePermalink_AndExactlyOnePressReleaseWithThePc5Payload` (AC-1, AC-9 actor)
- `AStaffPublishOfARelease_KeepsTheFunnelsContentPublishedPayload` (AC-1: PC-5 only on the participant `press_release`)
- `EveryVerb_WithoutConfirmedTrue_Is400_AndNothingChanges` (AC-2)
- `IllegalTransitions_Are409_WithTheCurrentState` (AC-8)
- `AStaleVersion_Is409_AndPublishesNothing` (AC-8)
- `TwoSimultaneousPublishes_YieldExactlyOneContentPublished` (AC-8)
- `TheApprovalGate_IsConsultedFirst_AndAHoldIs202WithNothingPublished` (AC-1, PC-4)
- `CrossPost_IsOffByDefault_OnWhenAsked_WithTheHeadlineAsDefaultText_AsTheHuman` (AC-6)
- `CrossPost_ALongHeadlineIsCutTo280CodePoints_AndLongTextIs400` (AC-6)
- `CrossPost_AFailedPostNeverBlocksThePublish` (AC-6)
- `Schedule_IsScheduledViaTheFunnel_OnePressEmbargoSet_HiddenFromEveryParticipantList_AndShownToTheAuthor` (AC-3, AC-6)
- `Schedule_RefusesAPastOrMalformedTime_With400` (AC-3)
- `TheRunnerContract_ReplaysThePersistedCrossPost_AsTheSchedulingHuman_AndPressReleaseSaysEmbargoed` (AC-3, AC-6; the press half of the F05 clause; `embargoed: true`)
- `APublishNowAfterAnEmbargo_NeverReplaysTheEarlierCrossPostDecision` (AC-6)
- `APublishNowOfAScheduledRelease_IsNotEmbargoed_ButBrokenEarly` (AC-1, AC-3; Gate-1 S-1)
- `AGateThatAnswersNoDecision_FailsClosed_AsADetailFree500_WithNothingChanged` (AC-1, PC-4; Gate-1 S-2)
- `Unschedule_ReturnsToDraft_RecordsTheAudit_AndEmitsPressEmbargoCancelled_WithNoApproversByDefault` (AC-4)
- `Unschedule_WhenApprovalIsOnForTheOrg_NotifiesTheApprovers_AndReportsHowMany` (AC-4)
- `Revise_RecordsAVisibleUpdate_KeepsThePriorContent_AndEmitsOneContentRevised` (AC-5)
- `Revise_CorrectionAndSilentRewriteAreStaffLevers_400_AndADraftIs409` (AC-5, AC-8)
- `CrossPostPreview_IsF06sLinkCard_PlusTheHandle_EvenForADraft_AndOnlyForOrgMembers` (AC-7)
- `EveryVerb_IsTheOne404_ForAnUnknownOtherOrgOrOtherExerciseRelease_And401WithoutScope` (AC-10, fails closed)
- `EveryVerb_IsTheOne404_ForAStaffOrInjectRelease_FiledAsTheOrg` (AC-10; story 04's participant-origin-only rule, draft and published)
- `CrossPostPreview_NamesThePersonaTheRealPosterPostsAs_AndNoHandleMeansTheCrossPostIsSkipped` (AC-6, AC-7; cold review S-4, real F18 poster)
- `Unschedule_AScheduledRowWithoutItsTime_RecordsTheScenarioClock_NotTheCreationTime` (AC-4; cold review S-2)
- `Responses_NeverCarryStaffFields` (AC-9, serialized-JSON leak test)

Carried-forward fields (cold review W-1; re-review S-1/S-2), `ReleaseEditCarryForwardTests` (AC-5, AC-8). Each 409 also
asserts that its `item` is the row as it is now:

- `Autosave_AnOrgMateCommitDuringPreparation_Is409_AndKeepsTheirCarriedFields` (the version-check branch)
- `Autosave_TheTokenBranch_AClientOnTheVersionItRead_Is409_AndTheMatesCommitStands` (the concurrency-token branch)
- `Revise_AnOrgMateCommitDuringPreparation_Is409_AndKeepsTheirCarriedFields` (the version-check branch)
- `Revise_TheTokenBranch_AClientOnTheVersionItRead_Is409_AndTheMatesCommitStands` (the concurrency-token branch)

The R-P1 list test (`Schedule_IsScheduledViaTheFunnel_…`) checks the channel-wide list, the org's newsroom
(outlet-filtered) list and The Wire Room list, against a published control release (Gate-1 S-3).

F05 runner (#817 merged), `ReleaseScheduledRunnerTests` (AC-3, AC-6, AC-9):

- `OneRunnerTick_PublishesTheEmbargoedRelease_AtItsTime_AsTheAuthor_WithOnePressRelease_AndTheCrossPost`
- `ARefusedRunnerPublish_ReturnsTheReleaseToAnEditableDraft_AndTheAuthorNeverSeesTheLastError`
- `AReleasePublishedEarly_IsNeverPublishedAgainByTheRunner`

Also `ReleasePublishServiceTests.AFunnelGateHold_IsA409_WithTheGatesReadableReason_AndTheReleaseAsItIs` (AC-1, AC-8).

Concurrency (Gate-1 W-1), `ReleasePublishConcurrencyTests` (AC-8):

- `Publish_AnOrgMateSaveDuringTheGate_Is409_AndNothingIsPublished`
- `Publish_AGateThatClearsTheTracker_StillCannotLetAnInterleavedSaveThrough`
- `Schedule_AnOrgMateSaveDuringTheGate_Is409_AndNothingIsScheduled`
- `Unschedule_AnOrgMateSaveJustBeforeTheFunnelCall_Is409_AndTheEmbargoStands`

Committed but unshown (Gate-1 W-2), `ReleasePublishUnprojectedTests` (AC-1, AC-3, AC-4, AC-5):

- `ACommittedVerb_ThatNoLongerProjects_Is500_NotA404_AndTheChangeStands` (publish, schedule, unschedule, revise)
- `AFunnelOkWithoutAnItem_Is500_NotA404`
- `ARevisePreparationRefusal_MapsOutcomeByOutcome`
- `ARevisePreparationRefusal_ReachesTheCaller_AsItsOwnStatus`

Funnel seams (Gate-1 W-4, the sign-off condition), `src/Pulse.WebApi.Tests/Features/Channels/Publish/FunnelReleaseSeamTests.cs`:

- `TheDescriptorAdditions_AreDefaultMembers_ThatAnswerFalseAndNull`
- `ReviseOptions_AcceptAttachedMedia_DefaultsToFalse`
- `ParticipantPublish_AnOptedInKind_DropsTheAlert_AndKeepsOnlyThePairedPost` (opted in and not)
- `ParticipantSchedule_AnOptedInKind_PersistsOnlyThePairedPost` (opted in and not)
- `ControllerPublish_IsUntouchedByTheOptIn_AndKeepsEveryOption`
- `PublishTelemetryPayload_Null_KeepsTheGenericPayload_AndAnAnswerReplacesIt_WithTheFacts`
- `AcceptAttachedMedia_False_KeepsTheOwnUploadsRule_AndTrue_StillRefusesAnotherHumansUnattachedImage`

Wiring and sweeps:

- `PressCompositionRootWiringTests.ProgramCs_RegistersTheReleaseKind_AndResolvesTheSeamDefaults` (publish service, the three story 06 seam defaults)
- `PressCompositionRootWiringTests.ProgramCs_MapsThePressRoutes_Once` (the five new routes; still no retract route, AC-9)
- `PressCompositionRootWiringTests.AddPress_IsIdempotent_AndLetsALaterStoryReplaceTheGate`
- `PressCompositionRootWiringTests.ProgramCs_TheJsonReleaseWrites_CarryTheReleaseBodyLimit` (create, autosave and revise; Gate-1 W-3)
- `PressCompositionRootWiringTests.ProgramCs_TheConfirmVerbs_HaveTheirOwnRateLimit_SeparateFromTheAutosave` (cold review S-3)
- `PressCompositionRootWiringTests.PressConfirmRateLimiterPolicy_AdmitsASmallBurstPerAccount_ThenRefuses` (cold review S-3)
- `RoleMatrixTests` rows for the five new `POST /api/press/releases/{id:guid}/…` routes (`ParticipantSim`)
- `ParticipantWriteRouteCoverageTests` (every new route carries `RefuseWhenWritesPaused`)

Docker only (`[RequiresDockerFact]`, real `Program` + SQL), `ReleasePublishEndpointsSqlTests`:

- `Publish_NeedsConfirmation_ThenCommitsOnePressRelease_AndNoContentPublished` (AC-1, AC-2, AC-9)
- `ScheduleThenUnschedule_EndToEnd_WithOneEventEach` (AC-3, AC-4)
- `AnotherExercisesRelease_IsTheSame404_OnEveryVerb_AndTheRowIsUntouched` (AC-10, the cross-exercise test that fails closed)
- `APressDisabledExercise_IsTheBare404_OnThePublishVerbs` (AC-10)

## Implementation notes (build, 12/18)

**Routes** (`PressEndpoints.MapPress()`, all on the write group: press session filter → `RequireChannelEnabled("press")` →
`DenyReadOnlySessions()` → `RefuseWhenWritesPaused()` → a token bucket: `press-confirm` for the four state-changing verbs,
`press-write` for the preview):
`POST /api/press/releases/{id:guid}/publish | schedule | unschedule | revise | crosspost-preview`. 404 is bare. 400 and 409
are ProblemDetails with `errors`; a 409 also carries `item` (the current `ReleaseAuthorDto`), built by the same helper as
story 04's author routes. 202 means the approval gate held the release (story 06). A 500 is detail-free: a gate fault
(nothing changed) or a change that committed but cannot be projected (Gate-1 W-2; never a 404, which would say the release
is gone). Revise carries the composer's full fields, so it has story 04's 2 MiB `MaxReleaseRequestBodyBytes` limit
(Gate-1 W-3). Requests and the response (`ReleaseActionResultDto { release, pairedPost, approvalId,
approversNotified }`) are in `Features/Press/Publishing/ReleasePublishDtos.cs`.

## Contracts

Story 05's routes and DTOs are above (**Routes**). Story 11 (#747) adds to them, additively, on branch
`claude/press-11-revisions-read`. Story 04's golden `pressWireContract.json`, `types.ts` + guards and
`PressContractParityTests` are updated together:

- **`ReleaseAuthorDto.revisions[]` is now `ReleaseRevisionDto`.** It has FC-3's `ContentRevisionDto` keys plus `revisedBy`:
  `{ number, kind: "update"|"correction", scenarioTime, note: string|null, revisedBy: { displayName }|null }`.
  `revisedBy` follows the same rule as `lastEditedBy`. It is the display name of the reviser's participant account in this
  exercise, and null when the reviser has none (a staff member or controller). It is never an id, a staff identity or a
  wall-clock time. The top-level `ReleaseAuthorDto` keys are unchanged. The public read keeps FC-3's `ContentRevisionDto`
  marker, which has no reviser.
- **`GET /api/press/releases/{id:guid}/revisions/{number:int}` → `ReleaseRevisionVersionDto`** (in
  `Features/Press/Contracts/ReleaseRevisionDtos.cs`):
  `{ number, kind, scenarioTime, note, revisedBy, headline, bodyHtml, contact: ReleaseContactDto|null, document:
  ReleaseDocumentDto|null }`.
  - The sheet fields are the wording revision `number` **replaced**, read from its `ContentItemRevision` snapshot.
    `scenarioTime`, `note` and `revisedBy` describe the revision itself.
  - `bodyHtml` is sanitized again on read with `rich-tables`.
  - Access follows the author view's rule (`ResolveReleaseAsync` → `IReleaseOrgResolver`). A non-member, another org,
    another exercise, an unknown id, and a number that is not a visible revision of this release (an `edit`, a
    `silent_rewrite`, a deleted row) all get the one bare 404. No session is 401, staff is 403 (the press session filter).
  - It sits on the read group, so it is open in a paused world like `GET …/releases/{id}`. Like the other author GETs,
    it has no rate limit, so browsing earlier versions can never spend the autosave's `press-write` budget.

**Confirmation and version.** `confirmed: true` is required on publish, schedule and unschedule (400 otherwise).
`version` is required too (400 when missing, 409 when stale), so a human never publishes content they have not seen.
Revise takes its version from `fields.version` and the funnel checks it.

**The confirmed version is the one that goes out (Gate-1 W-1).** Publish, schedule and unschedule load the release row
*tracked*, on the scoped `PulseDbContext` the funnel also uses, and run the state and version checks against that
instance. The funnel's `LoadForActionAsync` is a tracked query on the same context, so EF identity resolution returns that
same instance without re-reading its values, and the `Version` concurrency token is the one the human confirmed. An
org-mate's save that commits after the check (for example while `IReleaseApprovalGate.EvaluateAsync` runs) makes the
funnel's `SaveChanges` throw `DbUpdateConcurrencyException`, which the funnel already answers as a conflict: 409, nothing
published, scheduled or unscheduled. No funnel change. If a gate detaches the instance, the service re-loads and re-checks
the version after the gate.

**A gate fault fails closed (Gate-1 S-2).** A gate that answers no decision is a detail-free 500 (`ReleasePublishOutcome.Failed`)
and nothing changes. A hold without an approval id cannot be built (`ReleaseApprovalDecision.Hold` refuses an empty id), but
the service checks for it anyway.

**Telemetry.** `press_release` is the funnel's event (FC-6 already routes a participant `release` publish to it, never
`content_published`). It did not carry the PC-5 payload, so the release descriptor now supplies it
(`ReleasePublishTelemetry`) through a new funnel seam. The runner path is covered as well. Schedule and unschedule keep the
funnel's own `content_scheduled` event: the F05 runner reads it to find the scheduling human. Each also adds one
`press_embargo_set` / `press_embargo_cancelled`, committed in the same transaction. Story 12's completeness guard should
treat `content_scheduled` as the funnel's event, not an undeclared E5 one.

**Funnel seams (deviation: outside `Publishing/**`, additive and default-off, one commit).** Without these the
cross-post AC, the PC-5 payload and org-mate revise were not reachable:
- `IContentKindDescriptor.AcceptsParticipantPairedPost`: the funnel ignored every participant option as a staff lever.
  For an opting kind (only `release`), it now takes the `pairedPost` half on publish and persists it on schedule. A
  participant alert is still dropped.
- `IContentKindDescriptor.PublishTelemetryPayload(item, PublishTelemetryFacts)`: a kind can declare the payload of the
  one publish event. It is built in the same `SaveChanges`.
- `ReviseOptions.AcceptAttachedMedia`: the revise twin of story 04's `DraftUpdateOptions.AcceptAttachedMedia`.
- `ReleaseKindDescriptor` implements the first two. `ReleaseAuthorService.PrepareEditAsync` is extracted from
  `UpdateAsync` so revise builds its write exactly like the autosave does. This is the one edit to a story 04 file.

**Cross-post.** Explicit options are always passed: `{ pairedPost }` when the request has `crossPost`, otherwise `{}`.
A publish-now therefore never replays a decision persisted by an earlier embargo. Default text is null, so the poster uses
the headline verbatim. A headline longer than 280 code points is cut at a code-point boundary. Request text over 280 code
points is a 400. `pairedPost.status` is one of `none | posted | skipped | failed | scheduled`, read from the funnel's
side-effect warnings.

**Embargo and F05 (#817, merged).** Schedule calls `ScheduleAsync(id, time, { pairedPost }, participant caller)`. The
funnel persists the options in `PublishOptionsJson` and writes `content_scheduled` with the scheduling human as actor. The
runner reads that event (`ScheduledByReader`, batched and cached per item and version) and publishes through
`PublishDueAsync` → `PublishCoreAsync(id, options: null, caller, claim)`, stamped at the release's own embargo time. That call replays the persisted pairedPost and emits `press_release` with
`embargoed: true`. **`embargoed` means the embargo released it** (Gate-1 S-1): the release was `scheduled` and the publish
call left the options to the persisted schedule, as only the runner does (this service always passes explicit options). A
human publishing a scheduled release now reports `embargoed: false` and `embargoBrokenEarly: true`. The funnel tells the
kind which case it is through `PublishTelemetryFacts.OptionsFromCall` (an additive, default-false property on the
signed-off seam's facts record). `ReleaseScheduledRunnerTests` drives one real `ContentScheduleRunner` tick: published at the
embargo time, as the author, one `press_release` (`embargoed: true`), no `content_published`, the cross-post once. The
embargo must be at or after the current scenario time (400 otherwise). Participant reads never include a scheduled item
(F06 publishes only `published`).

**Publish-now of a scheduled release leaves its schedule fields (cold review W-3).** The funnel's publish does not
clear `ScheduledScenarioTime` or `PublishOptionsJson`, so a release published early keeps both on its (now `published`)
row. That is harmless for the runner: F05 only picks up `scheduled` rows, and this service always passes explicit options,
so the stored decision is never replayed. Clearing `ScheduledScenarioTime` on publish is not available through the
existing funnel (it would be a funnel change, or a second write and version bump after the publish), so it is noted, not
done. `AReleasePublishedEarly_IsNeverPublishedAgainByTheRunner` pins that the runner leaves it alone.

**Unschedule records the scheduled time it cancels (cold review S-2).** If a `scheduled` row has no
`ScheduledScenarioTime`, the service logs a warning and records the scenario clock, never the creation time.

**Rate limits (cold review S-3, re-review W-1/W-2).** The four state-changing verbs (publish, schedule, unschedule,
revise) use their own `press-confirm` bucket (`PressConfirmRateLimiterPolicy`: 10 burst, then one every 2 seconds, per
account). The cross-post preview, which story 08's composer re-fetches live, stays on story 04's `press-write` with the
autosave, so neither autosave nor preview traffic can ever 429 a publish.

**Carried-forward fields (cold review W-1).** `PrepareEditAsync` (shared by autosave and revise) reads the carried fields
(`boilerplate`, `crossPost`, the document, the dek) from the row loaded tracked on the funnel's scoped context, so the
funnel writes the same instance: an org-mate commit after that read is a 409, never an overwrite with older values. A
409's `item` is re-read without tracking (by id, in scope, participant origin only), so it shows the row as it is now and
never the older instance the preparation read (re-review S-1). One accepted edge: an autosave whose content is unchanged
against that tracked instance takes story 04's `SkipUnchanged` path and answers 200 with the version it read, even if an
org-mate committed in between. Nothing is written, and the client's next save carries the old version and gets the 409.

**Merge of main with F05 #817 (4bced25c).** One conflict, in `ContentPublishService.PublishCoreAsync`; both sides kept.
What #817 changes for story 05:
- *Refused runner publish.* If the runner's publish is refused (a funnel gate hold, or the stored payload or outlet no
  longer validating), the release goes back to `draft` with a staff-only `lastError` and one `content_schedule_failed`. The
  author view reads `draft`, never carries `lastError` (XC-002), and the author can edit it again. No `press_*` event is
  emitted for the refusal; story 12 reads `content_schedule_failed` as the funnel's event.
- *Gate order.* Funnel gates now run before the payload and outlet re-check, and a hold is a readable 409. Story 05 maps it to
  a 409 with the gate's reason and the release as it is (`AFunnelGateHold_IsA409_…`). `IReleaseApprovalGate`'s 202 runs
  before the funnel and is unaffected.
- *Side-effect notes.* `payload.sideEffectNotes` carries only the notes known before commit (a kind's skipped side effect,
  ignored owned options). None can arise for a release, and a kind-declared payload (`press_release`) does not carry
  them: the merge keeps both sides as they are. Follow-up: if a kind ever declares a payload and also produces
  before-commit notes, carry them, and declare the key in that kind's contract first. A cross-post that fails after commit is a result warning (`pairedPost.status: failed`)
  on publish-now; on the runner path nobody is watching, so the runner only logs it. It is not on `press_release`.
- *Freeze and lifecycle* are re-checked by the runner just before each publish; nothing for press to do.

**Seams for story 06** (`Features/Press/Contracts/PressPublishingSeams.cs`, defaults in `PressPublishingSeamDefaults.cs`,
TryAdd in `AddPress()`):
- `IPressApprovalSettings.IsApprovalRequiredAsync(orgPersonaId)`, default false. Unschedule notifies approvers only when it
  returns true. It is also the natural source for `ReleaseOrgDto.approvalRequired`, still hard-coded false by story 04.
- `IApprovalNotifier.NotifyEmbargoCancelledAsync(EmbargoCancelled) → int`, default 0. The result is `approversNotified`.
- `IPressAuditTrail.RecordEmbargoCancelledAsync(EmbargoCancelled)`, default no-op. **The `PressReleaseEvent` audit row
  lands with story 06** (entity + migration M2). No migration here.
- Both writers stage rows on the scoped `PulseDbContext` and never save. Unschedule saves them in the same transaction as
  `press_embargo_cancelled`.
- `approvalRequired` in the PC-5 payload is read from the stored `payload.approval.required`, which story 06 should set.

**Other choices.** A hold from `IReleaseApprovalGate` is a 202 with `approvalId` and the release as it is. The state checks
(409) run before the gate, so a published release never reaches it. The cross-post preview is F06's
`ParticipantContentProjector.ToLinkPreviewAsync` plus `handle` (the newsroom's paired persona, `@`-prefixed). It works for a
draft and is a 404 for anyone outside the org.

**Merge of story 04's final head (91afafe6, PR #984).** Every verb inherits `ResolveReleaseAsync`, so story 04's
participant-origin-only rule applies here (pinned by `EveryVerb_IsTheOne404_ForAStaffOrInjectRelease_FiledAsTheOrg`). Story
04's draft-only check sits in `UpdateAsync`, before `PrepareEditAsync`, which stays state-agnostic because revise runs on
published releases. `UpdateAsync` keeps story 04's `Unprojected(updated.Id, committedCreate: false)` tail. Revise maps a
`PrepareEditAsync` refusal outcome by outcome (400, 409 with `item`, 404, 401, else 500).
