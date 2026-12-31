# Story: Server-authored takedown record (optional)

**Feature:** Evaluation timeline & replay foundation  ·  **Epic:** E10  ·  **Phase:** 4 (pulled forward; build only after 05 and 06, open decision 7)  ·  **Status:** Complete (backend merged as PR #1066, ddd97352; frontend as PR #1067, 1732c2af)
**Requirements:** EVL-001, COR-018, XC-004, CTL-025  ·  **Design decisions:** none  ·  **Issue:** —

## Context
A takedown stores only `Post.DeletedAt`. Who did it and why exist only in a log line and a
client-sent `steering_action`, which can be lost or forged. This adds a server-written
`post_taken_down` event so the timeline can name the person. It reverses the "no telemetry" choice
documented on `PostTakedownService` (DP-9, double-counting); update that remark.

## Acceptance Criteria
- [x] Given a controller takes a post down, then exactly one `post_taken_down` event is committed
      atomically with `DeletedAt`, carrying acting staff user, category, post target, scenario time
      equal to `DeletedAt`, wall clock and exercise time zone; a repeat or losing race writes none
      (XC-004).
- [x] Given any session posts `post_taken_down` to the telemetry endpoint, then it is refused
      (added to `ServerOwnedTelemetryEventTypes`).
- [x] Given such an event, when the timeline is read, then the `takedown` row shows the acting
      human and category; an event is used only if its target and scenario time match the post's
      `DeletedAt`. Older takedowns keep a blank name.
- [x] Isolation (XC-001): the event is stamped with the resolved exercise and another exercise's post
      id writes nothing and returns the existing not-found.
- [x] Given participants, then `PostRemoved` and feed responses are unchanged: no actor or category
      reaches them (XC-002).

## Out of Scope
Backfill; removing the client `steering_action`.

## Technical Notes
Posts hidden by a content retraction go through the same service (`IPairedPostTakedown`, category
`other`, staff id may be null), so they get the event too.

The takedown is an `ExecuteUpdate`, not a `SaveChanges`, so "atomically" needs an explicit
transaction around both (mind the SQL retry execution strategy). Touches the shared server-owned
telemetry list. Check that no existing count of takedowns would now include both events.

**Files owned:** `Features/Social/Moderation/PostTakedownService.cs`;
shared: `Telemetry/ServerOwnedTelemetryEventTypes.cs`, `Features/Evaluation/**` and their tests.

## Dependencies
Story 05.

## Tests
- Integration (SQL Server): one event per takedown, none on repeat or race, rollback leaves neither.
- Integration: HTTP refusal of the type; timeline row shows the name; cross-exercise 404.

**Wire change (additive).** `TimelineItemDto` gains an optional `takedownCategory` (`inappropriate` | `pii` |
`real-world-reference` | `other`), present only on a `takedown` row with a matching server record and omitted from the
JSON otherwise. `actingHumanName` on a `takedown` row is now filled from that record (null when there is none). No
participant DTO or SignalR payload changes.

**Index (Gate 1 W-001).** The timeline reads the `post_taken_down` records on most 10 s polls, so migration
`Evaluation_PostTakenDownIndex` adds the filtered index `IX_TelemetryEvents_PostTakenDown` on `TelemetryEvents(ExerciseId)`
`INCLUDE (ScenarioTime, WallClockTime)` `WHERE [EventType] = N'post_taken_down'`. `Target_EntityId` cannot be a key (it is
`nvarchar(max)`) or an included column (EF cannot name an owned, table-split property on the owner's index), so the few
matching rows are looked up by primary key. The query inlines the event type as a literal (pinned by
`TimelineTakedownIndexTests`), which SQL Server needs to match the filter.

**Double counting (checked 26 Dec).** No server code, report, export or metric counts takedowns from telemetry: the only
`TelemetryEvents` readers are scheduling (`content_scheduled`), engine usage (`engine.generated`), press evaluation
(press types), the ingest dedup and this timeline; the exercise report's `postsTakenDown` counts `Post.DeletedAt`. The
client `steering_action` and `post_taken_down` are different types, so nothing counts both. A future takedown metric
should count `post_taken_down` only.

**Linked tests** (`src/Pulse.WebApi.Tests/`; the SQL ones are `[RequiresDockerFact]`/`[RequiresDockerTheory]`):
- `Features/Social/Moderation/TakedownRecordTests.ATakedown_CommitsExactlyOnePostTakenDownEvent_WithTheStaffUserCategoryTargetScenarioTimeAndZone` (AC-1)
- `TakedownRecordTests.ARepeatedTakedown_WritesNoSecondEvent_AndAnAbsentCategoryIsRecordedAsOther`, `APostAlreadyTakenDown_WritesNoEvent` (AC-1: repeat)
- `TakedownRecordTests.TwoRacingTakedowns_StampOnce_AndWriteExactlyOneEvent_TheLosersNone` (AC-1: race)
- `TakedownRecordTests.AFailureAfterTheStamp_RollsBackBoth_AndARetryOnTheSameContextWritesExactlyOneEvent` (AC-1: atomic, rollback)
- `TakedownRecordTests.ARetractionHide_ThroughThePairedSeam_RecordsCategoryOther_WithNoActingHumanWhenThereIsNone`,
  `Features/Channels/Social/PairedSocialPosterSqlTests.ARetract_HidesThePairedPost_ThroughTheRealTakedown_AndNeverAnotherExercisesPost` (technical note: retraction hides)
- `Telemetry/TelemetryIngestTests.PostTakenDown_IsRefusedWith400_ForEverySessionKind_AndPersistsNothing`,
  `Telemetry/TelemetryEnvelopeAuthorityTests.AServerOwnedEventType_IsRefusedWith400_ForEverySessionKind`, `AServerOwnedEventType_IsRefused_InAnyCaseOrWithSurroundingSpaces` (AC-2)
- `TelemetryEnvelopeAuthorityTests.TheServerOwnedSet_IsExactlyThePinnedList_SoAddingPostTakenDownChangedNoOtherChannelsTypes` (AC-2: the shared list changed by one entry only)
- `Features/Evaluation/TimelineTakedownRecordSqlTests.ATakedownRow_NamesTheControllerAndCategory_FromTheServerRecord_WhileAnOlderTakedownStaysUnnamed` (AC-3)
- `TimelineTakedownRecordSqlTests.ATakedownRecord_IsUsedOnlyWhenItsTargetAndScenarioTimeMatch_AndOnlyFromThisExercise_WithNamesBoundedToIt` (AC-3 match rule, AC-4 read isolation)
- `TakedownRecordTests.AnotherExercisesPostId_Is404_AndWritesNoEventInEitherExercise`, `TheEvent_IsVisibleOnlyThroughItsOwnExercisesScope` (AC-4)
- `Features/Evaluation/TimelineTakedownIndexTests.TheModel_HasTheFilteredIndex_KeyedByExercise_OnThePostTakenDownType`,
  `TheTimelinesTakedownRead_InlinesTheEventTypeAsALiteral_SoTheFilteredIndexCanBeUsed`, `TheMigratedDatabase_HasTheFilteredIndex` (Gate 1 W-001)
- `Features/Channels/Social/PairedPostLifecycleObserverTests.WithNoStaffSession_TheTakedownRecordNamesNobody_NeverThePublisher`,
  `AStaffSession_IsTheActor` (retraction hides record the staff session's user, or nobody)
- `TakedownLiveRemovalTests.Takedown_PushesPostRemovedWithOnlyThePostId_ToItsExercise_NeverAnotherExercise_AndOnceToStaff`,
  `TakedownReadPathTests.AfterTakedown_TheFeedTheFollowingFeedAndTheThread_OmitThePost_AndCarryNoneOfItsContent` (AC-5)
