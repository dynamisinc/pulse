# Story: Scheduler — embargo, scheduled publish, time jumps

**Feature:** Channels foundation  ·  **Epic:** E4/E5/E6 (shared)  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** NWS-013, PRS-003, WX-002 (seam: snap on jump, freeze on suspend), COR-050/051, XC-004  ·  **Design decisions:** D4-003  ·  **Issue:** #701
**Stack:** backend  ·  **World:** staff/data  ·  **Wave:** 3  ·  **Effort:** M

## Context
Scheduled articles and embargoed releases must go live at a **scenario time**, survive restarts and honour the pause tiers, like `InjectBurstRunner`. The runner is a thin hosted
service over `IContentPublishService.PublishAsync`; it adds no lifecycle logic of its own.

## Acceptance Criteria
- [x] **Publishes when due.** Given a `scheduled` item whose `ScheduledScenarioTime` ≤ the exercise's scenario time, when the runner ticks, then it publishes through the funnel (`ContentPublished` push, telemetry, observers) with `actor` = the human who scheduled it and `origin` unchanged, calling `PublishAsync(id)` **without options** so the funnel replays the persisted `PublishOptionsJson` or the kind's `ResolvePublishOptions` (FC-7a): the alert and paired post chosen at schedule time (or a weather payload's `delivery` block) fire at publish, and a retried tick never duplicates them.
- [x] **Invisible until then (PRS-003).** Given a scheduled item, then participant reads (story 06) and the stream never include it; the author/staff DTOs show it with its scheduled scenario time.
- [x] **Exactly once.** Given two app instances or a restart mid-tick, when both see the same due item, then exactly one publish happens (claim via the `Version` token); the loser skips silently.
- [x] **Pause tiers.** Given **Freeze world**, then nothing publishes and the item stays `scheduled`; **Pause injects** and **Pause engine** do not block scheduled content (it is authored world content, not an inject) — confirmed against `PauseTierRegistry` semantics and pinned by a test.
- [x] **Time jumps (COR-051).** Given a forward scenario-time jump past several scheduled items, when the clock changes, then every due item publishes in `ScheduledScenarioTime` order with its **own scheduled time as `PublishedScenarioTime`** (not the jump target), so the timeline stays honest; a backward jump never un-publishes anything.
- [x] **Failure is visible.** Given a publish that the funnel refuses (e.g. a retracted outlet, invalid payload), then the item returns to `draft` with a staff-visible `LastError` (FC-2) and the runner does not retry-loop; one `content_schedule_failed` event is emitted.
- [x] **Background scope.** The runner creates a scope per exercise and sets `ExerciseContext.CurrentExerciseId` **before** resolving `PulseDbContext`, discovers due ids with an `IgnoreQueryFilters()` id-only read, and is a registered hosted service (wiring test on the real `Program`).
- [x] **No DB work while the host starts**, failing sweeps back off, and a repeated failure logs once (the `InjectBurstRunnerLoopTests` guarantees).

## Build notes
Built in `Features/Channels/Content/Scheduling/**` (`ContentScheduleRunner`, `ScheduledByReader`, `ContentScheduleSignal`
+ `ContentScheduleClockObserver`), registered by `AddContentScheduling()` from `AddChannels()`. Tests:
`ContentScheduleRunnerTests` (each AC), `ContentScheduleRunnerLoopTests` (start-up, backoff, log once),
`ContentScheduleRunnerSqlTests` (exactly once on real SQL) and the composition-root wiring test.

Decisions where the AC was silent:
- **The claim.** The runner publishes through the funnel's `IScheduledContentPublisher.PublishDueAsync` (= `PublishAsync`
  with no options, FC-7a) only while the item is still `scheduled`, still due and at the `Version` it discovered, so a
  staff unschedule / edit / reschedule that lands mid-tick wins (`Conflict`, skipped).
- **Who it acts as.** "The human who scheduled it" is read from the item's latest `content_scheduled` (`action: schedule`)
  event (no column holds it, no migration in this wave); fallback is the item's own attribution.
- **Publish stamp.** The item's own scheduled time (COR-051), but never earlier than the schedule call (a schedule set for
  a time already past never back-dates) and never later than now. A staff publish-now always stamps now.
- **Lifecycle.** Only a `live` exercise (`ScenarioContentFires`) publishes; an exercise with unknown scenario time
  publishes nothing.
- **Refusal.** The funnel's publish now re-checks the outlet and the stored payload for every publish (fail closed).
  `Invalid` or `Held` → draft + `lastError` (on the staff DTO, staff-only; it keeps the due time) + one
  `content_schedule_failed`.

### Merge with main (2026-12-18, PR #817 revived)
The PR sat from 2026-11-06 while the funnel grew (weather 04's F04 additions, `IContentPublishGate`s incl. weather 05's
IBW gate and weather 13's zone gate, `IContentRestoreGate`, F18's paired poster and lifecycle observer, weather 04's
planner and converger). What changed in the merge:
- **Gates run before the payload re-check** (behaviour change vs the PR as reviewed). The PR re-validated the stored
  payload before the gates, so a deleted zone or a missing IBW was refused by the validator path (`Invalid`,
  `payload.zoneSlugs[0]: unknown_zone …`) instead of the gate that owns it (`Held`, readable reason): that broke two
  weather tests on main and would have put validator text in a scheduled item's `lastError`. Now the claim check, then
  every publish gate, then the outlet + payload re-check; the first refusal wins, so no condition is refused twice with
  different messages. The re-check also passes `Headline` (F04's `PayloadValidationContext.Headline`) so the weather
  200-code-point headline bound is re-checked too. Restore is unchanged (no payload re-check; weather 13's restore gate).
- **Constructor.** `scheduleSignal` is the funnel's last optional parameter, after main's `notes` and `restoreGates`.
  The schedule wake-up fires after commit and before main's "owned options ignored" warning return, so both schedule
  paths wake the runner.
- **Re-checked decisions, unchanged:** the lifecycle gate (`ScenarioContentFires`, unchanged on main), the publish
  stamp clamp, "who scheduled it" from the latest `content_scheduled` event (`ContentItem` still has no column for it;
  only an `ExerciseId` index on `TelemetryEvents`), no migration, no `Program.cs` edit.
- **Frontend.** Main's staff content mock (`controller/content/contentMock.ts`, story 07) builds staff DTOs, so it gains
  `lastError: null`.

Tests added in the merge — `WeatherScheduledPublishTests` (the runner as registered by `AddChannels()` + `AddWeather()`,
real funnel, alert source, weather kinds, planner, converger and observers):
- a fired scheduled warning raises its emergency alert and posts as `@WeatherDesk` (F18 real poster), once —
  `AScheduledWarning_ThatFires_RaisesItsEmergencyAlert_AndPostsAsWeatherDesk_LikePublishNow` (AC publishes-when-due);
  post option off → alert, no post — `AScheduledWarning_WithItsPostOptionOff_RaisesItsAlert_ButMakesNoPost`;
- every gate and observer (incl. the after-side-effects hook) runs, as the scheduler —
  `AScheduledPublish_RunsEveryPublishGate_AndEveryObserver_AsTheScheduler`;
- zone gate / IBW gate own their refusals and the item goes to draft with that reason, no retry —
  `AScheduledProduct_WhoseZoneWasDeleted_IsHeldByTheZoneGate_GoesBackToDraftWithThatReason_AndIsNotRetried`,
  `AScheduledWarning_WhoseImpactStatementWasStripped_IsHeldByTheIbwGate_NotThePayloadReCheck` (AC failure-is-visible);
- the same telemetry as publish-now, attributed to the scheduler —
  `AScheduledPublish_EmitsTheSameTelemetryAsPublishNow_ActingAsTheHumanWhoScheduledIt`;
- a scheduled upgrade supersedes the watch on the site and moves the alert to the warning —
  `AScheduledUpgrade_WhenItFires_ShowsTheWatchSupersededOnTheSite_AndMovesTheAlertToTheWarning`;
- a jump past a forecast, a watch and a warning publishes them in scheduled order at their own times —
  `AJumpPastSeveralScheduledWeatherItems_PublishesThemInScheduledOrder_EachAtItsOwnScheduledTime` (AC time jumps).

**Known gap for weather 15 (not this story's).** Weather 01's payload rule lets a product supersede only a PUBLISHED
product, so a warning that supersedes a watch that is itself still `scheduled` (the sample storm's +2h watch / +3h
upgrade) cannot be drafted through the funnel today, and the site's supersession reads the `supersedesPermalink` the
validator stamps at write time. The runner fires such items in scheduled order (watch first), but authoring them needs a
weather-side rule change.

**Org-scope sweep.** The pinned `ResolvedScope` exemption count in `OrganizationScopeSweepTests` is **36** after the merge
(main's 35 plus the runner's discovery read of the exercises it found), not the 35 the PR body gave. The review folds
below add no exemption: the due check reuses the funnel's one clock read, and the per-item lifecycle re-read goes through
`ExerciseFactsReader`, which already carries one.

### Fresh-review folds (2026-12-18)
- **M-1 Freeze / EndEx mid-sweep.** Before each item the runner re-checks the pause tier and the clock (Freeze → the rest of
  that exercise's items wait), and the item's own scope re-reads the lifecycle state through `ExerciseFactsReader` (not
  live → the rest wait). `FreezeLandingMidSweep_StopsTheRestOfTheExercisesItems_UntilItLifts`,
  `EndExLandingMidSweep_StopsTheRestOfTheExercisesItems`.
- **M-2 "who scheduled it" is one read per exercise per sweep.** `IScheduledByReader.ReadManyAsync` reads the due items'
  `content_scheduled` events in one query (`Target.EntityId IN (…)`, grouped in memory, latest `schedule` per item), and the
  runner caches the answer by `(itemId, Version)`, pruned like its failure map. Only due items are read.
  `WhoScheduledThem_IsReadOncePerExercise_ForAllItsDueItems_AndCachedAcrossSweeps`.
- **M-3 side-effect warnings of an unwatched publish.** The runner logs a scheduled publish's `SideEffectWarnings` at
  Warning with the item and exercise. The notes the funnel knows BEFORE commit — a kind's skipped alert/post (weather's
  `skipped_stale`) and the owned-options note — are now on every `content_published` event as `payload.sideEffectNotes`
  (publish-now too, so both paths stay identical; null-omitted, the payload is opaque so no contract change).
  `AScheduledWarningCarriedPastItsExpiry_SkipsItsAlertAndPost_AndSaysSoInTelemetryAndTheLog`.
- **L-1** stamp upper bound pinned: `AStampsUpperBound_IsTheCurrentScenarioTime_AfterABackwardJump`.
- **L-2** a schedule event (or, in the fallback, a creation stamp) whose scenario time equals its wall-clock time was
  stamped while scenario time was unknown, so it gives no floor:
  `ScheduledByReader_GivesNoFloor_WhenTheScheduleWasStampedWithTheWallClock`.
- **L-3** an item that faults `MaxConsecutiveItemFaults` times in a row (same version; tightened by H-2 below) is returned to draft with a
  generic `lastError` and one `content_schedule_failed`; a transient fault is retried until then.
  `AnItemThatFaultsEveryTime_IsReturnedToDraft_AfterTheConfiguredRun_OfFaults`,
  `ATransientFault_IsRetried_AndPublishes_BeforeTheRunOfFaultsIsReached`.
- **L-4** the claim's due check uses scenario time only (clock, else the persisted instant); unknown → `Conflict`, never
  the wall clock. `PublishDue_IsRefused_WhenTheExercisesScenarioTimeIsUnknown_TheWallClockNeverDecides`.
- `IContentPublishGate` now states that a gate must have no side effects (the payload re-check can still refuse after
  every gate allowed).

### Second fresh review folds (2026-12-18)
- **H-1 one exercise's failed "who scheduled it" read.** The read is caught per exercise: logged once per exercise and
  failure, its due items counted as waiting, and the sweep moves on to the next exercise. Only when EVERY exercise with
  due items failed its read does the sweep fail (so the loop still backs off on a database outage). The reader names at
  most 500 ids per `IN` list. `OneExercisesFailedSchedulerRead_NeverBlocksAnother_InTheSameSweep`,
  `WhenEveryExercisesSchedulerReadFails_TheSweepFails_SoTheLoopBacksOff`.
- **H-2 the fault cap never drops a due item for a transient blip.** A fault that
  `EngineRuntime/Persistence/TransientSqlErrors.IsTransient` classifies as transient (the serverless-resume, failover,
  throttling and connection-drop SQL numbers and `-2`, anywhere in the inner-exception chain, plus `TimeoutException`) is
  logged and retried but never counted. The runner gives up only when a run of non-transient faults on one version has
  at least `MaxConsecutiveItemFaults` (now 10) faults AND its first fault is at least `MinItemFaultRun` (5 minutes, server
  clock) old. `ATransientFaultOnEverySweep_IsNeverCounted_SoTheDueItemIsNeverDropped` (timeout, SQL 40613, SQL 10054
  wrapped in a `DbUpdateException`), `AnItemThatFaultsEveryTime_IsReturnedToDraft_OnlyAfterEnoughFaults_OverALongEnoughRun`.
- **M-1** the `(itemId, Version)` cache key: `TheCachedScheduler_IsKeyedByVersion_SoARescheduleActsAsTheNewScheduler`.
- **L-a** Freeze is re-checked once more inside the item's publish, just before the claim.
- **L-b** `TheFaultRun_StartsAgain_WhenTheItemMovesToANewVersion`, `TheFaultRun_StartsAgain_AfterAnAttemptThatDidNotFault`.
- **L-c** the wall-clock-equality floor rule is kept; its doc says what an accidental tie costs (no floor, never a future
  stamp). "Latest schedule" is ordered by the event's emission instant; two schedule calls on one item in one clock
  tick have no defined order (documented on the reader).
- **L-d** `ExerciseFactsReader`'s doc now names its callers beyond easy login (Channels, WhiteNoise); it stays where it is.

### Third fresh review folds (2026-12-18)
- **M-1 what counts as retryable.** The runner's `IsRetryable` widens H-2. It covers `TransientSqlErrors.IsTransient`,
  lock conflicts (1205 / 1222, reads included, via `InjectLockConflicts.IsLockConflict`), `DbUpdateConcurrencyException`,
  an `OperationCanceledException` that isn't the runner's own token, a socket or Win32 network error, and SQL 233, 64,
  121, 20, 40143 and 40540, anywhere in the inner chain. Known gap, accepted: pool exhaustion surfaces as a plain
  `InvalidOperationException` and is counted (it still needs 10 faults over 5 minutes). The transient theory gained
  `sql-1205-read` and `socket`.
- **M-2 a retryable fault stops its exercise.** After a retryable fault, the rest of that exercise's due items wait,
  because they would hit the same database. If every exercise that attempted a publish ended on a retryable fault, the
  sweep fails so the loop backs off, as in H-1.
  `ARetryableFault_StopsTheRestOfItsExercise_AndFailsTheSweep_WhenNoOtherExerciseGotThrough`,
  `ARetryableFaultInOneExercise_DoesNotFailTheSweep_WhenAnotherExercisePublished`.
- **L-1 idle gaps end a fault run.** A run also records its last fault. A gap of more than 2 x `MaxFailureBackoff` (for
  example, a Freeze) starts a new run, so idle time alone can't satisfy the 5-minute floor.
  `AnIdleGapBetweenFaults_StartsANewRun_SoItCannotSatisfyTheTimeFloorAlone`. The give-up test now faults a minute apart.
- **L-2** Any exception thrown while our token is cancelled is rethrown before both general catches.
- **L-3** `_exerciseReadFailures` is pruned with the other maps.
- **L-4** `ScheduledByReader_ResolvesARealItem_InABatchLargerThanOneChunk` (`ChunkSize + 1` ids, the real one last).
- **L-5** The reader's doc now describes chunked reads (one query per 500 ids).

### Final quick review folds (2026-12-18)
- **M-1 only connection-level faults stop an exercise.**
  - `IsConnectionFault` covers `TransientSqlErrors.IsTransient` (timeouts included), socket or Win32 errors, and SQL 233,
    64, 121, 20, 40143 and 40540. A connection-level fault stops the rest of its exercise for the sweep, and these are the
    only faults that count toward the "every exercise that attempted a publish ended on one, so back off" rule.
  - Item-level retryable faults (a lock conflict, a concurrency conflict, a cancellation that isn't the runner's own) are
    still never counted toward giving up on the item. The runner moves on to the next item, so a deterministic fault can't
    starve the items due after it, weather warnings included.
  - The per-item log line and the class doc no longer claim that every other item was unaffected.
  - New test: `AnItemLevelRetryableFault_StillLetsTheExercisesNextItemPublish_InTheSameSweep`. The transient theory now
    marks each case as connection-level or not and adds a `concurrency` case.
- **L-1** The fault-run gap limit is 2 x the same backoff cap `NextDelay` uses, `max(MaxFailureBackoff, Interval)`.
  New test: `FaultsBetweenOneAndTwoBackoffCapsApart_StayOneRun_AndTheCapIsNeverLessThanTheInterval`, which pins both the
  `* 2` and the cap.
- **L-2** An exercise that publishes some items and then hits a connection-level fault still counts as ending on that
  fault. This is accepted: its published items are already committed. A code comment documents it.

### Follow-ups (logged, not built)
- **Index for "who scheduled it".** `TelemetryEvents` is indexed on `ExerciseId` only, so the batch read scans the
  exercise's events. The real fix is an index on the target (`Target.EntityType`, `Target.EntityId`) or a
  `ScheduledByHumanId` / `ScheduledAtScenarioTime` pair on `ContentItem`; either needs a migration.
- **L-5 (predates this story).** When a publish commit succeeds but the save reports a failure, the funnel answers as if
  it failed and skips the alert and the paired post.
- **Post-commit side-effect failures** (alert source failed, paired post failed or unpaired) of a scheduled publish are in
  the log only; making them staff-visible needs a post-commit write or a new event type.
- **L-6 "latest schedule" tie-break.** Two schedule events with the same `EmittedAt` have no defined order. A tie-break
  (for example, a `Sequence` carrying the item's version on the event) would make "latest" exact; it was not built.

## Out of Scope
Cancelling an embargo's notification fan-out to approvers (PRS-021, E5); the weather timeline engine (WX-002 — E6 builds it on this runner or its own, using the same clock-jump rule); recurring/periodic publishes.

## Technical Notes
Files: `Features/Channels/Content/Scheduling/**`. Model on `InjectBurstRunner` + `EnginePublishService.cs:83-129` (scope + context ordering). `Program.cs` hosted-service registration is orchestrator-owned.

## Dependencies
04 (funnel). Can run with 06, 07, 11, 12.
