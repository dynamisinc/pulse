# Story: Approval gate backend

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Progress (Complete once CI has run the Docker SQL tests)
**Requirements:** PRS-021, EVL-010 (approval latency capture)  ·  **Design decisions:** D4-002 (cancel-embargo notifies approvers + audit), D4-007, D4-007 sign-off #1, C-1  ·  **Issue:** #742
**Stack:** backend  ·  **World:** participant write path (+ staff settings API)  ·  **Wave:** 4  ·  **Effort:** L

## Context
An optional, off-by-default gate: a participant release is held until an approver approves it. The approver is a **participant role** (JIC lead, legal reviewer) **or a controller playing that role**
(epic PRS-021); per C-1 the gate is participant paper regardless of who operates it, so this story exposes participant-session routes that a controller reaches through the participant approval view.
Routing is per-exercise config with per-org defaults (D4-007 sign-off #1). Owns **M2** (formerly M5), the **only** migration after F01's M1 in the foundation [migration ledger](../channels-foundation/implementation.md#migration-ledger) (FU-4 resolved; Q-28, Tom 10/29: press's audit tables stay a separate, later migration).

## Acceptance Criteria
- [x] **Off by default.** Given a fresh exercise, then `ApprovalGate.EvaluateAsync` returns `Pass` for every release and no approval rows exist; the participant publish path is unchanged from story 05.
- [x] **Hold.** Given the gate is enabled for the release's org, when the author confirms publish, then no publish happens: a `PressReleaseEvent` (`approval_requested`) is written, the release stays a foundation `draft` surfaced to participants as `pending_approval`, approvers are notified wire-internally, `press_approval_requested` is emitted, and the author sees it pending.
- [x] **Approve.** Given a pending release, when an approver calls `POST /api/press/approvals/{releaseId}/approve { confirmed: true }`, then it publishes through the funnel with the **author as acting human** and the approver recorded in `PressReleaseEvent`; one `press_release` event (payload `approvalRequired: true`) and one `press_approval_approved { latencySec }` are emitted; an approver cannot approve their own release unless routing names them sole approver (config flag, default disallow).
- [x] **Return requires a note (D4-007).** Given a pending release, when return is called without a non-empty note (after trim), then it is a 400; with a note, the release goes back to the author as `returned` carrying the note, approver name and scenario time, `press_approval_returned` is emitted, and the next author save/resubmit clears the returned banner state.
- [x] **Draft diff.** Given `GET /api/press/approvals/{releaseId}`, then it returns the release plus a structured diff against the last revision the approver (or anyone) previously approved/saw (removed/added text runs, headline and contact changes), computed server-side from `ContentItemRevision` snapshots.
- [x] **Routing and settings.** Given `GET|PUT /api/press/settings` (staff, controller role), then a controller can enable the gate per exercise, set a default approver role/persona, and override per org; changes are versioned; the participant `ReleaseOrgDto.approvalRequired` reflects them; a non-staff caller is 403.
- [x] **Who may approve (C-1).** Given routing names a participant role, then humans holding it see the inbox and can act; a controller acts through the participant approval route and the participant UI frame (story 10), recorded as `approverKind: controller` in the audit row; no staff-only approve endpoint exists.
- [x] **Latency for E10 (EVL-010).** Every approval row stores request and decision scenario + wall times and the acting humans, so approval latency is queryable separately from release latency.
- [x] **Audit trail ("wire audit trace").** Given requests, approvals, returns and embargo cancellations, then `PressReleaseEvent` rows form an append-only audit visible to approvers and the author's org (display names, scenario time) and to staff in full; never edited, soft-delete only.
- [x] **Isolation and no leaks (XC-001/002).** Approvers see only their routed orgs' pending releases; cross-exercise ids are 404; participant DTOs never expose approver wall-clock times or staff fields.
- [x] **Controller bypass is audited (Q-E5-6).** Given a staff publish of a release that is `pending_approval`, then F04's `IContentPublishGate` (registered here) returns `Allow("controller bypass of pending approval")`, the funnel records it as `payload.gateNote`, a `PressReleaseEvent` audit row is written, and the pending approval is closed; no participant route can bypass.
- [x] **Migration (M2).** One migration adds `PressReleaseEvent` and `PressApprovalSettings` (both `IExerciseScoped`, soft-deleted, behind the central filter), idempotent-script safe, merged **after M1 (F01)** per the ledger and regenerated against that snapshot; it needs nothing else (the portal, zone and inject schema are already in M1), and its id carries the `Channels_M2` token.

## Out of Scope
The approval UI (10), the settings UI (14), notifications beyond the wire (D4-007 sign-off #3), multi-stage approval chains (single approval step only), approval of revisions to an already-published release (revise-own is immediate, PRS-005), staff-chrome approve controls (C-1).

## Technical Notes
Files: `Features/Press/Approval/**`, `Data/Entities/Press*.cs`, migration **M2**. Implements `IReleaseApprovalGate` (story 01), `IApprovalNotifier` (used by 05) and an `IContentPublishGate` (F04) for the audited staff bypass (Q-E5-6).

## Dependencies
Stories 01, 04; foundation F04. Can run with 05, 07, F15, F16, F17, F18, F19. Migration M2 is orchestrator-serialized after F01's M1 only (ledger); it is no longer ordered behind F16.

## Tests
Gate matrix (off/on/per-org), return-without-note, self-approval, diff correctness, authz (controller via participant route), migration test, isolation additions, wiring test.

Linked tests (`tests/` = `src/Pulse.WebApi.Tests/`; Approval = `Features/Press/Approval/`):

- **AC Off by default:** `ReleaseApprovalHoldTests.ApprovalOff_APublishGoesStraightThrough_AndWritesNoApprovalRecord`,
  `PressApprovalSettingsTests.BeforeTheFirstSave_TheSettingsAreOff_AtVersion0`
- **AC Hold:** `ReleaseApprovalHoldTests.ApprovalOn_APublishIsHeld_202_AtTheSameVersion_WithOneRequestAndOneEvent`,
  `.AScheduleIsHeld_AndTheEmbargoTimeAndCrossPostArePersistedOnTheRequest`, `.ConfirmingAgainWhilePending_IsTheSame202_AndChangesNothing`,
  `.APendingRelease_CannotBeEditedOrDeleted`, `.TheListStateFilter_FindsPendingAndReturnedReleases`,
  `PressApprovalServiceTests.TheInbox_ListsTheRequestsRoutedToTheCaller_AndNothingForAnyoneElse`,
  `PressApprovalEndpointsSqlTests.HoldThenApprove_EndToEnd` (Docker)
- **AC Approve:** `PressApprovalServiceTests.Approve_PublishesAsTheAuthor_WithTheCrossPost_AndApprovalRequiredTrue_AndOneApprovedEvent`,
  `.Approve_AScheduleIntent_EmbargoesAsTheAuthor_AndTheRunnerPublishIsAllowedOnTheApproval`,
  `.Approve_AfterTheEmbargoTimeHasPassed_PublishesNow_WithEmbargoLapsed`, `.Approve_Refusals_400_409_AndTheSubmitter403`,
  `.TheSubmitter_CannotApproveTheirOwnRelease_UnlessTheFlagIsOnAndTheyAreTheOnlyApprover`,
  `.Approve_WithoutAVersion_Is400_AndWritesNothing` (Gate-1 W-1),
  `.Approve_WhenTheContentChangedWhilePending_WithoutAVersionChange_Is409_AndNothingIsPublished` (W-1),
  `.Approve_WhenTheStoredIntentCannotBeRead_Is409_RecordsNothing_AndNeverPublishesNow` (S-2),
  `.Approve_ThenThePublishIsRefused_TheApprovalStands_AndTheAuthorCanPublishWithoutANewApproval` (W-3),
  `.Approve_ThenThePublishIsRefused_AfterTheContentChanged_SaysTheApprovalNoLongerCoversIt` (W-3)
- **AC Return requires a note:** `PressApprovalServiceTests.Return_WithoutANote_Is400_AndWritesNothing`, `.Return_WithATooLongNote_Is400`,
  `.Return_RecordsTheNote_WithoutAVersionBump_AndTheFirstSavedEditClearsIt_AndResubmitShowsTheDiff`
- **AC Draft diff:** `ReleaseDiffTests.*` (7), `PressApprovalServiceTests.TheFirstReview_HasNoDiff`,
  `.Return_RecordsTheNote_WithoutAVersionBump_AndTheFirstSavedEditClearsIt_AndResubmitShowsTheDiff`
- **AC Routing and settings:** `PressApprovalSettingsTests.*` (versioning, 409, every 400, scope, the staff filter's 401/403),
  `ReleaseApprovalHoldTests.PerOrgOverrides_WinOverTheExerciseSwitch`, `.ListOrgs_ReportsTheEffectiveApprovalSetting`,
  `PressApprovalServiceTests.ASettingsChange_DoesNotReRouteAnOpenRequest`,
  `PressApprovalEndpointsSqlTests.TheSettings_Are401WithoutASession_And403ForAParticipant` (Docker)
- **AC Who may approve (C-1):** `PressApprovalServiceTests.AControllerApprovingThroughAParticipantSession_IsRecordedAsController`,
  `PressCompositionRootWiringTests.ProgramCs_MapsThePressRoutes_Once` (no staff approve route)
- **AC Latency (EVL-010):** `PressApprovalServiceTests.Approve_PublishesAsTheAuthor_…` (`latencySec`, request times copied),
  `PressApprovalIsolationTests.TheStaffAudit_CarriesTheStaffFacts`
- **AC Audit trail:** `PressApprovalServiceTests.TheAuthorAudit_ShowsTheTrailToTheOrg_WithNamesAndScenarioTimeOnly`,
  `.CancellingAnApprovedEmbargo_RecordsTheAudit_NotifiesTheApprovers_AndClosesTheApproval`,
  `PressApprovalIsolationTests.TheStaffAudit_CarriesTheStaffFacts`,
  `PressApprovalServiceTests.AStaffBypass_ReadsAsClosed_WithNoActor_OnEveryParticipantView_AndTheStaffAuditKeepsBypassed` (S-3)
- **AC Isolation and no leaks:** `PressApprovalIsolationTests.*` (cross-exercise 404 on every route, unresolved scope, central filter + IDOR +
  soft delete, participant JSON with no staff key or human id), `PressApprovalEndpointsSqlTests.AnotherExercisesRelease_IsTheBare404_OnEveryApprovalRoute` (Docker)
- **AC Controller bypass:** `ReleaseApprovalHoldTests.AStaffPublishOfAPendingRelease_IsAllowed_WithTheGateNote_AndABypassedRowClosesTheApproval`,
  `.AStaffPublishOfAReleaseThatIsNotPending_CarriesNoGateNote_AndNoBypassRow`, `.ThePublishGate_IsSideEffectFree_EvaluatingAStaffPublishWritesNothing`,
  `.AParticipantPublishThroughTheFunnel_OfAPendingRelease_IsHeld`,
  `.AReleaseScheduledBeforeApprovalWasSwitchedOn_IsHeldWhenTheRunnerPublishesIt_AndTheAuthorSeesADraft`,
  `.TheBypassObserver_WritesNothing_WhenAnApproverDecidedAfterTheGateLooked` (W-2),
  `.AParticipant409_CarriesTheParticipantSafePendingReason_NeverTheStaffWording` (S-7),
  `PressApprovalServiceTests.AnEditAfterApproval_VoidsIt_SoTheNextPublishIsHeldAgain`
- **AC Migration (M2):** `tests/Data/ChannelsM2PressApprovalMigrationTests.*` (model-only: the one M2 after `PersonaCasts`, snapshot,
  scoped + soft-deleted + filtered, the unique sequence and the same-exercise FK), `ChannelsM2PressApprovalSqlTests.ADuplicateSequence_IsAUniqueViolation_TheGateAndDecisionsDetect` (Docker);
  the existing `IdempotentMigrationScriptTests` (Docker) run the whole script including M2.
- **Wiring:** `PressCompositionRootWiringTests.ProgramCs_RegistersTheReleaseKind_AndResolvesTheSeamDefaults`, `.ProgramCs_MapsThePressRoutes_Once`,
  `.ProgramCs_TheApprovalRoutes_CarryTheirGates`, `.AddPress_IsIdempotent_AndLetsALaterStoryReplaceTheGate`
- **Cold review folds** (`PressApprovalColdReviewTests`): CR-1 `.AReturnLandingInsideAnInFlightApprove_Wins_AndTheReturnedReleaseNeverPublishes`,
  `.AnApproveLandingInsideAnInFlightReturn_Wins_AndTheReturnRecordsNothing`, `.TwoConcurrentApproves_RecordOneDecision_AndPublishOnce`,
  `.TwoConcurrentConfirms_OpenOneRequest_AndTheLoserIsHeldOnTheWinners`,
  `PressApprovalEndpointsSqlTests.AReturnLandingInsideAnInFlightApprove_OnSqlServer_LeavesOneDecision_AndNothingPublished` (Docker);
  CR-2 `.AnApprovedEmbargo_StaffUnscheduled_ThenPublishedWithNewText_IsHeldForANewApproval_AndNothingIsPosted`,
  `.AnApprovedEmbargo_StaffUnscheduled_ThenRescheduledWithTheSameIntent_GoesOutOnTheApproval`,
  `.TheReview_ShowsTheExactCrossPostText_TheHeadlineWhenNoneWasGiven`; W-1
  `.WhenTheOrgNoLongerRequiresApproval_TheOpenRequestCloses_AndTheReleasePublishes` (exempt / off),
  `.AnOpenRequestTheSettingsSaveMissed_StillLapses_SoTheReleaseIsNeverStuck`,
  `PressApprovalSettingsTests.AnInvalidWrite_Is400_AndChangesNothing` (`enabledWithoutApprover`, `enabledWithOnlyOrgApprovers`); W-2
  `.AnApproverWhoWroteTheRelease_CannotApproveIt_EvenAfterAReturnAndAResubmit`; story 10 gaps
  `.TheInbox_SaysWhetherTheCallerIsAnApprover_EvenWithNothingWaiting`, `.TheInbox_SaysNoOneIsAnApprover_WhileApprovalIsOff`,
  `.WhenTheContentChangedWhilePending_TheDiffIsAgainstThisRequestsSnapshot`, `.TheReview_CarriesTheOrgLetterhead`; story 14
  `PressApprovalSettingsTests.TheSettingsRead_AdmitsControllerPlannerAndEvaluator_ButTheWriteOnlyAController`,
  `.TheSettings_CountEachOrgsPendingAndUnapprovedScheduledReleases`, `tests/Features/Identity/RoleMatrix/PressSettingsReadRoleTests` (Docker).
- **Re-review folds** (`PressApprovalColdReviewTests` unless named): W-1 `.AnApproverWhoWroteTheRelease_CannotApproveIt_EvenAfterAReturnAndAResubmit`,
  `.TheRevisionAtTheApprovalMark_CountsAsWriting_OnlyWhenAnEditOfTheirsCouldHaveFoldedIntoIt` (30 s: forbidden; 300 s: allowed),
  `.ARevisionPastTheApprovalMark_CountsAsWriting_WhateverItsTimestamp`; W-2 (each mutation-checked: removing the comparison fails it)
  `.TheApprovedPublishNow_WithADifferentCrossPostText_IsHeldForANewApproval_AndNothingIsPosted`,
  `.TheApprovedPublishNow_WithTheCrossPostSwitched_IsHeldForANewApproval` (on / off),
  `.AnApprovedSchedule_ChangedInTheStoreAfterApproval_IsHeldByTheRunner_AndReturnedToDraft` (time / text / off); S-1
  `PressApprovalEndpointsSqlTests.AnApproveWhoseSlotIsTakenAfterThePreSaveCheck_OnSqlServer_CollidesOnTheIndex_AndRollsBack` (Docker); S-2
  `PressApprovalEndpointsSqlTests.ASettingsSaveWhoseClosingRowCollidesWithADecision_OnSqlServer_Is409_WithItsOwnMessage_AndChangesNothing`
  (Docker); S-3 `.ALapsedRequest_TheSaveThatSwitchesApprovalBackOn_ClosesIt_SoItDoesNotRevive`,
  `.ALapsedRequest_TheAuthorsNextConfirmClosesIt_SoItDoesNotReviveEvenWithoutASave`; S-4
  `.TheInbox_IsApprover_IgnoresAnOverrideRouteThatDoesNotRequireApproval`, `.TheInbox_IsApprover_DropsTheDefaultRoute_WhenEveryOrgHasItsOwnApprover`;
  S-6 `PressApprovalEndpointsSqlTests.AnUnscheduleWhoseAuditRowCollides_OnSqlServer_Is409_NotA500_AndTheReleaseStaysScheduled` (Docker).
- **Second re-review and story 10 folds** (`PressApprovalColdReviewTests`): the reviewed request
  `.AnApproveOfARequestThatWasReturnedAndResubmitted_Is409_AndNothingIsPosted` (and its happy path),
  `.AReturnOfARequestThatWasReturnedAndResubmitted_Is409_AndRecordsNothing`, `.AnApproveOrAReturn_WithoutAValidApprovalId_Is400_AndWritesNothing`;
  WR-1 `.ALapsedRequest_TheAuthorsNextConfirmClosesIt_SoItDoesNotReviveEvenWithoutASave`; WR-2 (each clause mutation-checked)
  `.TheRevisionAtTheApprovalMark_CountsAsWriting_OnlyWhenAnEditOfTheirsCouldHaveFoldedIntoIt` (another writer, `update` / `correction`,
  nothing changed since); SG-4 `.AnAutosaveFoldedIntoTheirRevisionJustAfterAnApproval_StillCountsAsWriting` (story 04's real autosave);
  SG-5 `.AnApproverWhoEditedTheReleaseInTheStaffConsole_AsTheStaffUserTheirPersonIs_CannotApproveIt`; last round SG-A
  `.ASystemLapseRow_NamesNoOne_EvenWhenAnAccountsActingIdIsLiterallySystem`, SG-B
  `.AStaffConsoleEditPastTheApprovalMark_AsTheStaffUserTheirPersonIs_CountsAsWriting`,
  `.AStaffConsoleEditAtTheApprovalMark_ThatAnEditCouldHaveFoldedInto_CountsAsWriting`, SG-D
  `.AnApproveOrAReturn_NamingNoRequestOfThisRelease_Is400_AndWritesNothing`.
- **Story 10 follow-ups (2026-12-30).** Refused schedule: `Features/Press/Publishing/ReleaseScheduleRefusedTests.*` (due time
  and never the reason, kept through an edit, cleared by reschedule/publish, never-refused drafts, cross-org/outsider/exercise,
  no telemetry read without a trail, the parser), `Approval/ReleaseScheduleRefusedApprovalTests.*` (retired by a submit, not hidden
  by the earlier approval, fails closed), `Conformance/PressScheduleRefusedConformanceTests.ARefusedEmbargo_ReadsBackToItsAuthor_WithTheDueTimeOnly_AndRetiresOnTheNextAttempt`
  and its SQL twin in `PressConformanceSqlTests`; the wire key in `PressContractParityTests` and
  `ReleaseAuthorServiceTests.TheAuthorDto_OnTheWire_CarriesNoStaffField_InAnyState`. Approver PDF access:
  `Approval/PressApprovalReviewAccessTests.AnApproverRoutedForAnotherOrg_GetsTheOne404_ForThisOrgsReview`,
  `Conformance/PressApprovalDocumentConformanceTests.APendingReleasesPdf_IsSignedForItsRoutedApprover_AndNamedToNoOneElse` and its
  SQL twin.

## Implementation notes (backend, 2026-12-22)

Migration **`20261222220503_Channels_M2_PressApproval`** (Tier-2: schema + isolation). Generated against `20261217225739_PersonaCasts`;
the idempotent script wraps every `CREATE` in `IF NOT EXISTS` and the filtered unique index in `EXEC(N'…')`.

**Timing and cross-post on a hold (story 08 copy).** A hold persists exactly what the author confirmed on the request row
(`IntentJson`): the action (`publish` or `schedule`), the embargo time for a schedule, and whether a cross-post was asked for with its
text. Nothing is decided again on approval. On approve:
- `publish` → published now, through the funnel, **as the author** (participant origin, the requester's acting human), with the
  cross-post exactly as asked (text, or the headline when no text was given).
- `schedule` with a time still in the future (scenario clock) → scheduled for that time as the author, with the cross-post persisted
  for the F05 runner, plus one `press_embargo_set` (author actor).
- `schedule` with a time already reached → published now (`embargoLapsed: true` on the decision).
- A repeat confirm while pending is the same 202 on the same approval; the FIRST confirm's timing and cross-post stand.

**A hold never changes the release:** no funnel call, no `Version` bump. A return does not bump it either; the author's first saved edit
does, which clears `returned`.

**Approval validity (what an approval covers).** The `approved` row stores a SHA-256 fingerprint of the release content (headline,
dek, body, media, payload) AND the author's intent it approved (cold review CR-2): the action, the embargo instant, whether a cross-post
goes out and its exact text (the author's text, or the headline the poster uses). A later publish or schedule rides the approval only when
the content is unchanged and the intent is the same; otherwise it is held for a new approval. Where it is checked, honestly:
- The author's publish and schedule verbs (`ReleaseApprovalGate`, before the funnel) compare the full intent. One allowance: an approved
  schedule whose embargo has already passed is also covered by a publish now with the same cross-post (approve applies it that way).
- The F05 runner's publish of a scheduled release (`ReleaseApprovalPublishGate`) compares the full intent: the scheduled instant and the
  persisted cross-post decision and text.
- Any other participant publish through the funnel: the funnel does not show a gate the call's publish options, so this gate checks only
  that the action fits the approved one (a schedule needs an approved schedule; a draft publish needs an approved publish or schedule).
  The only such caller is approve's own apply, which uses the approved intent.
Embargo cancel, staff bypass and a lapse (`closed`) close an approval.

**Concurrency (cold review CR-1).** Every write to the trail that a decision depends on takes its `Sequence` slot from the SAME read
that justified it (`PressReleaseTrail.ReadTrailAsync`: one past every row, soft-deleted and staged rows included): approve, return, the
hold's request row, the bypass row and the settings save's `closed` rows. Two writers that decided on the same state compute the same slot,
and the unique `(ExerciseId, ContentItemId, Sequence)` index rejects the loser; a pre-save check (`SlotTakenAsync`) catches a slot already
taken (and is what the in-memory tests exercise, since the EF in-memory provider does not enforce the index). The loser of approve vs
return vs approve is a 409 `This release is no longer waiting for approval.` with nothing written and nothing published; the loser of two
confirms is held on the winner's request. A slot taken after the pre-save check collides on the index: the decision's row and event roll
back together (409 as above). The embargo-cancel audit row (staged by story 05, no decision depends on its slot) still reads the next
slot on its own; a collision there rolls the whole unschedule back (the release stays scheduled) and answers 409 with the stale-version
message and the release as it is now, never a 500 (re-review S-6). A settings save whose `closed` row collides with a decision is a 409
`Something changed while you were saving. Try again.` (re-review S-2/SG-2; a stale settings `version` keeps its own message).

**Lapsed holds (Gate-1/cold review W-1).** Turning approval on requires a default approver (400 `DefaultApproverRequiredMessage`). When a
settings save stops requiring approval for an org (the exercise switch off, or the org exempted), the save writes one `closed` row (staff
actor) for each of the org's open requests, in the same unit of work, and the settings `steering_action` carries `closedApprovals`. As a
backstop for a request that raced the save, an open request of an org that no longer requires approval reads as no approval (author state
`draft`, editable) and does not hold a publish. Such a lapsed request never revives (re-review S-3): the author's next publish or schedule
writes its `closed` row (re-review WR-1: actor kind `system`, acting human the sentinel `"system"`, note `Lapsed: approval no longer
required`; no human is credited with it; bookkeeping, no event of its own, and not counted in any `closedApprovals`), and
any settings save also closes every open request whose org did not require approval under the settings in force BEFORE it, so switching
approval back on cannot make it pending again.

**Self-approval: "own" means submitted or written (cold review W-2, re-review W-1).** With self-approval off, an approver may not approve a
release they submitted, nor one they wrote since it was last APPROVED. A return and a resubmit never reset it; only an approval does. With
no approval before this request, any revision they authored or the release's creation counts. After one, the approved row records the
release's highest `ContentItemRevision.Number` at approval (`revisionHighWater`, inside its stored intent JSON; no schema change), and any
revision they authored numbered past it counts (numbers, not wall clocks). Story 04 folds a same-human edit made within 60 seconds of
their latest `edit` revision into it (no new number, no new time), so an edit just after an approval can hide in the revision AT the
mark: that revision also counts when it is their `edit`, the approval came within the 60-second window after it, and the release's
version has moved since the approval (fail-safe: at worst another approver is needed). Writing includes the staff console (re-review
SG-5): the console records the staff user's id, which is the person's id (shared key), so a revision whose acting human is the person
behind the approver's participant enrollment (`Enrollment.PersonId`, the mapping the controller detection uses) counts as theirs. The
Gate-1 S-6 edge applies: an enrollment without a `PersonId` cannot be matched to a staff edit. In practice the person-id match fires only
after the person's staff enrollment in this exercise was revoked, or for unenrolled staff console access, since the
`(ExerciseId, PersonId)` live-enrollment unique index stops one person holding a participant and a staff enrollment at once (SG-C).
Return stays open to them.

**F05 runner.** `ReleaseApprovalPublishGate` (an `IContentPublishGate`) runs at publish time, so the runner hits it. A participant-origin
publish is held while pending, allowed on a standing approval, and held when the org requires approval and none stands (e.g. approval
switched on after scheduling, or the content changed after approval). Its reasons are staff-readable (they become the runner's 409 /
`lastError`). The runner returns such an item to draft; the **author view then shows `draft`** (no approval open; re-publishing asks for
one). `lastError` is never on the author DTO. The gate is side-effect free; it records only request-scoped memory
(`PressApprovalPublishLedger`), which the release descriptor reads for `approvalRequired` and the after-commit
`ReleaseApprovalBypassObserver` reads to write the `bypassed` row (Q-E5-6) in its own unit of work.

**Deviations from the ACs (for review):**
- **Diff source.** The diff baseline is the content snapshot stored on the most recent earlier `approval_requested` row (the
  `ContentItemRevision` snapshot shape), not `ContentItemRevision` rows: edit revisions coalesce (story 04's window), so they cannot
  reliably reconstruct what an approver saw. The approval-time snapshot is also stored on `approved` rows.
- **`approverKind`** is the `ActorKind` column (`participant | controller | staff | system`), shown as `actorKind` on the staff audit
  only. `system` marks a lapse the gate recorded (WR-1).
- **Additive routes:** `GET /api/press/releases/{id}/audit` (the author org's trail) and `GET /api/press/staff/releases/{id}/audit` (staff,
  any assigned role), so the audit AC has a reader. See Contracts.
- **Return** is open to every routed approver, the submitter included (only approve has the self-approval rule).
- **Settings telemetry** is one `steering_action` (`action: press_approval_settings`); no new event type. Its `closedApprovals` counts
  the `closed` rows that save wrote. A lapse the gate closes later (re-review S-3/WR-1) emits no event and is in no `closedApprovals`.
- **Approve, then refused publish.** The decision commits first; if the funnel then refuses (a disabled outlet, a frozen world), the
  approval stands and the approver gets a 409. Its first message says the author can publish without a new approval **by confirming the
  same timing and cross-post** only when that is true: the approval is still the latest trail row, the release is still a draft, and its
  content fingerprint is the approved one. Otherwise it says the release changed afterwards, so the approval no longer covers it.
- **The reviewed request (story 10 cold review).** Approve and return must name `approvalId`, the request the approver reviewed (400
  `Send the approvalId of the request you reviewed.` when missing or not a GUID; 400 `That approvalId is not a request for this release.`
  when it names no request on this release's trail, SG-D). A return does not bump the version, so an author could
  resubmit unchanged content with another timing or cross-post at the same version; if `approvalId` is not the release's open request
  the answer is a 409 `This release was resubmitted since you opened it. Review it again.` and nothing is written.
- **Approve checks (Gate-1 W-1, S-2).** `version` is REQUIRED on approve (400 without it; 409 when stale), and the content must still be
  exactly what was submitted (the fingerprint of the release now against the request's stored snapshot): a staff edit or a restore while
  pending that kept the version is a 409, nothing recorded. The stored intent is read before anything is recorded; an unreadable intent,
  an unknown action, or a `schedule` whose time does not parse is a 409 and never falls back to publishing now.
- **Staff schedule of a pending release (Gate-1 S-1).** Allowed (controller authority), but the approval stays OPEN: the `bypassed` row is
  written only when the release actually publishes (the runner's staff-origin publish). Meanwhile the release is no longer a draft, so
  it drops out of the approvers' inbox (which lists drafts only), approve and return answer 409, and the author sees `scheduled`. If
  staff unschedule it back to draft before it runs, the open request applies again (`pending_approval`). No code change (review note).
- **Participant view of a bypass (Gate-1 S-3, Q-E5-6 product follow-up).** Participant DTOs never read `bypassed`: the author-org audit
  and the approver's audit show the row (and a lapse's `closed` row) as `closed` with no actor, and the approval `status` / diff `baseline.outcome` read `closed`. Only
  the staff audit keeps `bypassed` and who did it. Whether the fiction should say anything more is a product question (Q-E5-6).
- **Controller detection edge (C-1, Gate-1 S-6).** An approver is recorded as `controller` when their person also holds an active
  controller enrollment, matched by `PersonId`. An enrollment without a `PersonId` cannot be matched, so a controller acting through such
  an enrollment is recorded as `participant`.
- **Participant-safe hold reason (Gate-1 S-7).** `ReleaseApprovalPublishGate.PendingReason` names the staff bypass (it is written for the
  runner's staff-only `lastError`). Story 05's publish path swaps it for `ParticipantPendingReason` ("Not published: this release is
  waiting for approval.") on any 409 it answers, so the staff wording never reaches a participant.
- **Story 05 open item S-1** is resolved: a funnel-level hold of a release that is now pending is the 202 with that approval id; any other
  funnel hold stays a 409.
- **gateNote (W-2):** a participant publish never carries a note from this gate; only a staff publish of a pending release gets
  `content_published.payload.gateNote`. No PC-5 key needed.

**Route sweeps.** `RoleMatrixTests` gains three rows (approve / return `ParticipantSim`, `PUT /api/press/settings` `ControllerOnly`;
Docker-run in CI); the settings READ (`GET /api/press/settings`: controller, lead, planner, evaluator; story 14) has its own focused
Docker suite `PressSettingsReadRoleTests`; and `ParticipantWriteRouteCoverageTests` exempts exactly `/api/press/settings` (a staff write, not participant
fiction; approve / return carry `RefuseWhenWritesPaused()`). The revoked-approval and scheduled-approval tests drive one real F05
`ContentScheduleRunner` tick (story 05's `ReleaseScheduledRunnerTests` pattern).

**Open follow-ups (cold review).**
- **Story 10 gap 4 (refused at publish):** not built; see "Author-side effects". Needs the story 04 golden updated with the frontend.
- **Story 10 gap 6 (PDF download for an approver):** no existing participant route serves a release's attached PDF to a routed
  approver (the staff editor fetches it through a staff media route; story 07's author chip is the uploader's own). The detail carries
  `payload.document` (`mediaId`, `fileName`, `sizeBytes`) only. A follow-up needs an approver-scoped, exercise-scoped signed download.
- **Suggestion (returned snapshot):** after a return, the review still shows the release as it is now (the author's unsent edits),
  with `contentChanged: true` and the diff against the returned snapshot; rendering the returned snapshot itself is not built.

**Registration.** `AddPressApproval()` is called by one line at the top of `AddPress()`; `MapPressApproval()` by one line in `MapPress()`.
No `Program.cs` change.

## Contracts (published for stories 10 and 14)

C# records: `src/Pulse.WebApi/Features/Press/Approval/PressApprovalDtos.cs`. All JSON is camelCase with explicit names; all times
are ISO-8601 with an offset. **Participant shapes carry display names and scenario time only**: no wall clock, no human ids, no
`actorKind`, no staff field (XC-002, C-1). No exercise id in any URL or body: the scope is the session's (COR-001).

### Participant routes (live participant session, `RequireChannelEnabled('press')`, lifecycle-gated like `/api/press/*`)

| Route | Body | 200 | Errors |
|---|---|---|---|
| `GET /api/press/approvals` | none | `PressApprovalInboxDto` | 401 no session/scope · 403 not a participant session · 404 press disabled |
| `GET /api/press/approvals/{releaseId}` | none | `PressApprovalDetailDto` | 401 · 403 · 404 (bare; unknown, cross-exercise, never requested, or the caller is not routed for it) |
| `POST /api/press/approvals/{releaseId}/approve` | `{ confirmed: true, version: int, approvalId: "guid" }` (`version` REQUIRED: the detail's `release.version`; `approvalId` REQUIRED: the detail's `approval.approvalId`) | `PressApprovalDecisionDto` | 400 no body / `confirmed` not `true` / `version` missing / `approvalId` missing or not a GUID ("Send the approvalId of the request you reviewed.") / `approvalId` not a request of this release ("That approvalId is not a request for this release.") · 403 own release: submitted OR written by the caller (self-approval off) · 404 as above · 409 not pending (incl. losing a race to another decision), resubmitted since it was opened ("This release was resubmitted since you opened it. Review it again."), stale `version`, content changed since it was submitted, unreadable request timing, or the publish was refused |
| `POST /api/press/approvals/{releaseId}/return` | `{ note: string, version?: int, approvalId: "guid" }` (`approvalId` REQUIRED) | `PressApprovalDecisionDto` | 400 note missing / blank after trim / over 2000 chars / `approvalId` missing, not a GUID, or not a request of this release · 404 · 409 not pending, resubmitted since it was opened (an earlier request of this release), or stale `version` |
| `GET /api/press/releases/{id}/audit` | none | `PressReleaseAuditEntryDto[]` (oldest first) | 401 · 403 · 404 (story 04's author visibility: the release's org only) |

Approve and return ride the write group: read-only sessions 403, a paused or frozen world refused (#379), the per-account
`press-confirm` rate limit (429 with `Retry-After`). Refusals are ProblemDetails with every message in `detail` and in the
`errors` extension (the story 04/05 shape). A 404 is bare.

```jsonc
// PressApprovalInboxDto
{ "pending": [ /* PressApprovalSummaryDto, oldest request first, at most 100 */ ],
  "notices": [ { "id": "guid", "kind": "embargo_cancelled", "releaseId": "guid", "orgPersonaId": "guid", "orgName": "…",
                 "headline": "…", "by": { "displayName": "…" } | null, "scenarioTime": "…" } ],   // newest first, at most 20
  "isApprover": true }   // additive: routed for a pending request, or by a route some org actually uses (an override that requires
                         // approval; the default while an org inherits it); false: show no approvals UI
// PressApprovalSummaryDto
{ "approvalId": "guid", "releaseId": "guid", "orgPersonaId": "guid", "orgName": "Fulton County EM", "headline": "…",
  "status": "pending|approved|returned|closed", "requestedBy": { "displayName": "…" } | null,
  "requestedScenarioTime": "…",
  "timing": { "action": "publish|schedule", "scheduledScenarioTime": "…|null", "crossPost": true, "crossPostText": "…|null" },
  "crossPost": true, "crossPostText": "…|null",   // additive: the EXACT text that would be posted (text, or the headline fallback)
  "version": 4, "canApprove": true }
// PressApprovalDetailDto
{ "approval": { /* PressApprovalSummaryDto */ },
  "release": { "id": "guid", "state": "pending_approval", "headline": "…", "bodyHtml": "<sanitized>",
               "payload": { /* PC-1 participant projection: org, contact, dateline, document */ }, "media": [], "version": 4,
               "letterhead": { /* ReleaseLetterheadDto, story 04's shape */ } | null },   // additive
  "diff": null | {
    "baseline": { "approvalId": "guid", "outcome": "approved|returned|closed|pending", "scenarioTime": "…" },
    "headline": { "before": "…", "after": "…" } | null, "dateline": { "before": "…", "after": "…" } | null,
    "contact": [ { "field": "name|title|phone|email", "before": "…|null", "after": "…|null" } ],
    "document": { "before": { "mediaId", "fileName", "sizeBytes" } | null, "after": … } | null,
    "bodyChanged": true, "body": [ { "op": "equal|removed|added", "text": "…" } ] },
  "contentChanged": false,   // additive: the release is no longer what THIS request submitted (approve would 409)
  "audit": [ /* PressReleaseAuditEntryDto */ ] }
// PressReleaseAuditEntryDto (approvers and the author's org)
{ "id": "guid", "kind": "approval_requested|approved|returned|embargo_cancelled|closed", "by": { "displayName": "…" } | null,
  "scenarioTime": "…", "note": "…|null" /* returned only */,
  "timing": { "action", "scheduledScenarioTime", "crossPost", "crossPostText" } | null /* approval_requested only */ }
// PressApprovalDecisionDto
{ "approvalId": "guid", "releaseId": "guid", "decision": "approved|returned", "scenarioTime": "…",
  "releaseState": "published|scheduled|returned", "scheduledScenarioTime": "…|null", "embargoLapsed": false,
  "pairedPost": { "status": "none|posted|skipped|failed|scheduled", "message": "…|null" } | null }
```

Rules:
- **Who is an approver.** The routing snapshot taken when the release was held: a participant-world role (`participant`, `pio`)
  or a persona (humans whose active participant enrollment plays it). A later settings change does not re-route an open
  request. A human who is not routed sees an empty inbox and a 404 on the release.
- **Self-approval.** A human whose release it is ("own" = they submitted this request, or wrote any of it since it was last
  approved; a return and resubmit do not reset that; never approved: any revision or the creation) cannot approve (403, `canApprove: false`) unless
  `allowSelfApproval` is on AND they are the only routed approver. Return is open to every routed approver, the submitter included.
- **What an approval covers.** The content AND the requested timing and cross-post (`timing`, `crossPostText`): exactly what goes
  out. A later publish or schedule by the author with a different time, cross-post decision or text is held for a new approval.
- **Diff.** When `contentChanged` is true, the current release against THIS request's snapshot (`baseline.outcome: "pending"`).
  Otherwise null on a release's first request; afterwards, the current release against the content of the most recent earlier
  approval request (what an approver last saw). The body diff is over plain text (tags stripped, entities decoded), in word
  runs; a body too large to diff in bounds comes back as one `removed` and one `added` run. **Runs are plain text: render
  `text` as text, never as HTML** (no `dangerouslySetInnerHTML`); a run can hold any characters the author typed.
- **A staff bypass or a lapse in the fiction.** Participant shapes never say `bypassed`: an audit row of a staff bypass, or of a
  request that lapsed because the org no longer requires approval, reads `kind: "closed"` with `by: null`, and an approval
  `status` / diff `baseline.outcome` reads `closed`. Only the staff audit says `bypassed` (or `closed`) with who did it.
- **Concurrency.** Two decisions on one request (approve/return/approve) never both land: the loser is a 409 `This release is no
  longer waiting for approval.`, with nothing written and nothing published.
- **Versions.** A hold does NOT change `version`; neither does a return. Approve publishes (or embargoes) through the funnel,
  which bumps `version` once. `version` is REQUIRED on approve (400 without it) and must equal the release's current version
  (409); on return it is optional, and when sent it must match. Approve also refuses (409) a release whose content is no longer
  what was submitted, even at the same version (a staff edit or restore while pending).
- **Approve then a refused publish.** The approval stands and the 409's first message says either that the author can publish
  without a new approval by confirming the same timing and cross-post (the content still matches) or that the release changed
  afterwards and the approval no longer covers it.

### Author-side effects (stories 04/05 routes)

- A release from an org with approval on is held on publish/schedule: **202** with `ReleaseActionResultDto { release, approvalId }`;
  `release.state` is `pending_approval` and `release.version` is the version the client sent (unchanged). Confirming again while
  pending is the same 202 with the same `approvalId`, and changes nothing (the first confirm's timing and cross-post stand).
- `pending_approval`: the release cannot be edited or deleted (409 `This release is waiting for approval…`).
- `returned`: `release.returnNote = { text, byDisplayName, scenarioTime }`; it is editable like a draft, and the first saved
  edit clears it (state back to `draft`, `returnNote: null`). Resubmitting holds it again.
- `ReleaseOrgDto.approvalRequired` is the effective per-org setting.
- When the org stops requiring approval while a release is `pending_approval`, the request lapses: the release reads `draft` again
  and publishes normally; the audit shows a `closed` row with no actor.
- **Refused scheduled publish (story 10 gap 4, built 2026-12-30):** `ReleaseAuthorDto.scheduleRefused` is
  `ReleaseScheduleRefusedDto { dueScenarioTime }` or null (golden, `types.ts`, guards and parity samples updated together). The
  release still reads `draft`. It is set only while the release is a draft, the funnel's `LastError` is its refusal message (read
  for the due time only; the reason never leaves the server), and no approval-trail row is newer than the `content_schedule_failed`
  event. A reschedule or publish clears `LastError`; a submit for approval adds a trail row. Plain edits keep it. With a trail
  but no refusal event, it fails closed. No schema, funnel or role change. Still open: no marker on the draft list or wire;
  the telemetry read has no event-type index (a filtered index would be a schema change), and it runs only when a trail exists.

### Staff routes (staff session assigned to the exercise; not channel-gated)

| Route | Role | Body | 200 | Errors |
|---|---|---|---|---|
| `GET /api/press/settings` | controller, planner or evaluator (story 14) | none | `PressApprovalSettingsDto` | 401 no session/scope (an org-scope session) · 403 not staff, not assigned, or another role |
| `PUT /api/press/settings` | controller | `PressApprovalSettingsWriteRequest` | `PressApprovalSettingsDto` | 400 validation · 401 · 403 · 409 stale `version`, or "Something changed while you were saving. Try again." when closing a lapsed request collided with a decision (current settings in the `item` extension either way) |
| `GET /api/press/staff/releases/{id}/audit` | any assigned staff | none | `PressStaffAuditEntryDto[]` | 401 · 403 · 404 unknown / cross-exercise / not a release |

```jsonc
// PressApprovalSettingsDto (GET before any save: enabled false, no approver, version 0, updatedAt null)
{ "enabled": false, "defaultApprover": { "role": "pio", "personaId": null } | null, "allowSelfApproval": false,
  "orgs": [ { "orgPersonaId": "guid", "name": "…", "required": true | false | null, "approver": { … } | null,
              "effectiveRequired": true, "effectiveApprover": { … } | null,
              "pendingCount": 0,      // additive: open approval requests of this org (an off/exempt save closes them)
              "scheduledCount": 0 } ], // additive: participant-scheduled, unpublished, no standing approval (the runner would hold them)
  "version": 3, "updatedAt": "…|null" }
// PressApprovalSettingsWriteRequest: a full replace; orgs not listed have no override
{ "enabled": true, "defaultApprover": { "role": null, "personaId": "guid" }, "allowSelfApproval": false,
  "orgs": [ { "orgPersonaId": "guid", "required": null, "approver": null } ], "version": 3 }
// PressStaffAuditEntryDto
{ "id", "approvalId": "guid|null", "kind", "orgPersonaId", "actingHumanId", "actorDisplayName": "…|null",
  "actorKind": "participant|controller|staff|system", "scenarioTime", "wallClock", "requestedScenarioTime": "…|null",
  "requestedWallClock": "…|null", "requestedByHumanId": "…|null", "releaseVersion": 4, "note": "…|null",
  "timing": { … } | null, "crossPost": true | null, "routing": { "role", "personaId" } | null }
```

Settings validation (400): `enabled` and `version` required; **`enabled: true` requires `defaultApprover`** (message:
"Turning approval on needs a default approver, so every release that waits has someone who can approve it."); an approver route
names exactly one of `role` (`participant` or `pio`) or `personaId` (a persona in this exercise); an override names a persona in
this exercise, at most once, at most 200 overrides; every org whose effective setting is "required" needs an approver (its own or
the default). Each save bumps `version` by one, and closes (`closed` rows) the open requests of every org it stops requiring
approval for, and of every org that did not require it before the save (an already-lapsed request); its `steering_action` payload
carries `closedApprovals`. The `scheduledCount` does not count a scheduled release
whose approval was later voided by an edit (it would be held too).
