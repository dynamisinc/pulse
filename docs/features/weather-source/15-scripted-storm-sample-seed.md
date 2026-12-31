# Story: Scripted-storm sample timeline seed (stretch)

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Built (branch `claude/weather-15-storm-seed`, not yet merged; F05's runner, now on main, fires the seed on the clock: proven end to end, see *Delivery notes*)
**Requirements:** WX-002  ·  **Design decisions:** D4-009, D4-010, D4-011  ·  **Issue:** #766
**Stack:** backend  ·  **World:** staff  ·  **Wave:** 5  ·  **Effort:** S

**Slip candidate.** Not required for the December exit criteria; it makes the epic's "scripted storm" demo (partly cloudy at StartEx, watch at hour 2, warning with radar at hour 3) one click.

## Context
The epic's §3 narrative is the canonical demo. This seeds it into an exercise as **drafts and scheduled items** using only the funnel, so a planner can edit rather than author from scratch.

## Acceptance Criteria
- [x] **Seed endpoint.** Given a controller, `POST /api/weather/seed-sample-timeline` with `{ startScenarioTime? }` creates, in the staff session's exercise, a default zone if none exists, a StartEx `forecast` (partly cloudy), a Severe Thunderstorm **Watch** scheduled at +2h and an **upgrade to Warning** scheduled at +3h (superseding the watch) with IBW text and an imagery placeholder, all via `IContentPublishService` as `scheduled` (never published directly). *(Built: the imagery placeholder is the warning's empty imagery slot plus a staff note in the response, and a scheduled warning may now name a scheduled watch. See* Deviations *1 and 2.)*
- [x] **Idempotent and fictional.** Given it runs twice, then no duplicates are created (keyed by `ExternalSource: 'pulse-sample'` + `ExternalRef`); all names, zones and text are fictional and pass the story-14 NWS scan.
- [x] **Delivery defaults.** The seeded watch and warning carry `delivery` defaults per story 04/Q2 and the warning's alert is forced on; nothing publishes until the scheduler fires it. *(Proven with channels-foundation F05's real runner, merged to main in #817: `WeatherSampleSeedRunnerTests`. See* Delivery notes.*)*
- [x] **Auth, isolation, telemetry.** Staff-only controller role; scoped to the session exercise; the funnel emits the usual events with the acting human; a participant gets 401/403.

## Out of Scope
Other hazards/scenarios (parked scenario packs), UI beyond a console button owned by story 12 (optional), randomisation, importing real storm tracks.

## Technical Notes
`src/Pulse.WebApi/Features/Weather/Seed/**`. Uses the `ExternalSource`/`ExternalRef` idempotency reserved by F01 (the Cadence seam) — namespace `pulse-sample`, never `cadence`.

## Dependencies
01, 02, 04 (delivery defaults), F04, F05, F07, F03 (Weather Desk outlet). Can run with 08–13.

## Delivery notes (built 2026-12-18)

**What it does.** `POST /api/weather/seed-sample-timeline` (`Features/Weather/Seed/**`), body `{ startScenarioTime? }` or no body.
`WeatherSampleSeedService`:

1. Fails closed with `401` when there is no scope or no staff session. The route sits behind the shipped
   `EngineCockpitStaffAuthorizationFilter` and `EngineCockpitControllerRoleFilter`, the same filters as story 05's
   issue-update. A participant or anonymous caller gets `401`. An unassigned staff user, or a staff role other than
   controller, gets `403`.
2. Works out StartEx. If `startScenarioTime` is given, it must be a strict ISO instant with an offset (the funnel's rule);
   otherwise the answer is `400`. **Once any script item exists**, StartEx is the start the script was laid out from: the
   forecast's `ScheduledScenarioTime`, else the watch's less 2h, else the warning's less 3h. Publishing keeps
   `ScheduledScenarioTime`, with or without F05's runner. Only an unschedule, or F05 refusing a
   due publish, clears it, and then the watch or warning fallback gives the same start. That holds whether or not the
   request names a start. A different requested start is ignored, with a note saying so, and `startScenarioTime` in the
   answer is the kept one. Otherwise, if it is given, it is used. If it is not given, StartEx is the exercise's **current scenario time** by the weather
   site's rule (`WeatherCandidateLoader.ScenarioNowAsync`: the native clock, then the stored scenario instant, never the
   wall clock), truncated to the minute. If neither is known, the answer is `400` asking for `startScenarioTime`.
   StartEx itself was not used as the default: no stored value means "StartEx in scenario time" cleanly
   (`ScheduledStartAt` is a wall-clock planning value), and mid-exercise "now" is what a controller wants anyway.
3. Picks the exercise's enabled weather outlet: `weather-desk` first, then display order. If there is none, the answer is
   `409` with readable text. The seed does not create the outlet.
4. Leaves any item that already has the `ExternalSource: pulse-sample` key alone. The keys are `scripted-storm/forecast`,
   `scripted-storm/watch` and `scripted-storm/warning`, and deleted rows count, as they do in the funnel's unique key.
   One exception: a draft that an earlier run created but never scheduled is scheduled at its slot, with a note. That is a
   live draft with no `ScheduledScenarioTime`, still at the funnel's creation version 1, so no one has edited, scheduled
   or unscheduled it. A draft a planner has touched stays as it is. Finishing a stranded draft needs no outlet or zone.
5. Otherwise it finds the zone. It uses story 02's effective default zone. If the exercise has no live zone, it creates
   `kestrel-county` / "Kestrel County" through `WeatherZoneService.CreateAsync`, which makes it the default and emits the
   zone's own `weather_zone_changed` event. If a deleted zone still holds that slug, it tries `kestrel-county-2` and so on.
6. Creates each missing item with `CreateDraftAsync`, then `ScheduleAsync` (no options; weather owns its options), as
   `origin: controller` with the staff user as the acting human:
   - the forecast (Partly Cloudy, observed at StartEx), scheduled at StartEx;
   - the Severe Thunderstorm Watch, effective +2h to +6h, scheduled at +2h;
   - the `upgrade` to a Severe Thunderstorm Warning that supersedes the watch, effective +3h to +4h, with the full IBW
     block, scheduled at +3h.

   Each body is the narrative only (the warning adds `HAZARD...` and `IMPACT...` lines), as in the contract fixtures.
   Story 07's `ProductText` builds the `...headline...` line, the PRECAUTIONARY/PREPAREDNESS section from the stored
   `actions`, and the `&&` / `$$` terminators, so the body never repeats them.

   **The warning step (Gate 1 and Gate 2).** An existing warning (anything but a stranded draft) is reported and left
   alone. A warning this run would write, missing or a stranded draft, is handled like this:
   - It needs a watch that is scheduled or published. If a rerun finds the watch deleted, unscheduled or retracted, the
     warning is left out, or left as the draft it is, with a note, not a `409`. If this run lost a race and the other run
     has created the watch but not scheduled it yet, the note says another run is in progress and to run again.
   - A **missing** warning is scheduled at +3h, or one hour after a still-scheduled watch at +3h or later (with a note;
     see Deviation 1, *Order*). It is built **effective from the instant it is scheduled** and expires an hour later, so
     it is always in force when it goes out (Gate 2 CR-1).
   - A **stranded** warning keeps the times it was written with. It is scheduled at its stored `effectiveScenarioTime`,
     and left as a draft with a note when that time is not after a still-scheduled watch, or not before its own expiry.
   - Either is skipped with a note when its expiry is at or before scenario now, for example on a rerun after +4h. A
     warning that goes out expired raises no alert and makes no post (story 04's stale guard), but the site and the alert
     lifecycle still count it as replacing the watch, so the watch's alert would be cleared with nothing in its place.
   - The nudge note and the retitle note appear only when this run created or scheduled the warning.

   The watch and warning carry story 04 / Q2's delivery defaults: `raiseAlert: true`, `post.enabled: true` and
   `post.text: null` (the headline verbatim). The warning's alert is forced on: the reader refuses `false` on a warning,
   and `ResolvePublishOptions` re-asserts it.
7. Answers `200` with `{ startScenarioTime, zone, items[], createdCount, notes[] }`, on the first run and on every repeat.
   On a repeat, `createdCount` is 0 and nothing is changed: a planner's edits, unschedules and deletes stand. A run that
   stopped part way is completed by running it again (missing items are created; a stranded draft is scheduled). A funnel
   refusal is a `409` with the funnel's text. While the watch and warning are both scheduled, `notes` also tells the
   planner to keep the watch's headline (see Deviation 1, *Relink*).

**Telemetry.** All of it comes from the funnel and the zone service: one `content_scheduled` per item and
`weather_zone_changed` for a created zone, each with `actor.actingHumanId` = the staff user. Drafts emit nothing in F04.
The seed adds no event of its own. When the items fire, the usual `content_published`, `alert_issued` and post events
follow, as story 04 describes.

**The runner fires it (F05, merged in #817).** Channels-foundation story 05's scheduled-publish runner is on main (merged
into this branch at `3cecc867`, main's #817 merge being `4bced25c`), so the seeded items go out on the exercise clock with no change here and no publishing by
hand. `WeatherSampleSeedRunnerTests` proves it end to end with the REAL runner (`ContentScheduleRunner.RunTickAsync`):
- the forecast publishes at StartEx, the watch at +2h (advisory alert and one `@WeatherDesk` post), and the upgrade at
  +3h. The alert moves from the watch to the emergency warning, never stacked, and the site shows the watch superseded
  by the warning's permalink;
- a clock jump from +2h straight past the warning's expiry (+4h30) makes the warning due but already expired. The sweep is
  held by `WeatherSupersessionPublishGate` and the warning goes back to draft with `LastError` = "Scheduled publish for …
  was refused: " + `ExpiredMessage`, with exactly one `content_schedule_failed`. The watch keeps its alert.

Both cases were checked to fail under a mutation and then restored: disabling the expired hold fails the second; a warning
that supersedes nothing fails both; turning the post default off fails the first. The service tests still also publish
through the funnel by hand in scenario-time order, which is exactly what the runner does.

**How a controller triggers it today.** There is no console button; story 12's button is optional. Send an
authenticated `POST {API}/api/weather/seed-sample-timeline` from a controller's staff session, with body `{}` (scenario
now) or `{ "startScenarioTime": "2027-01-12T09:00:00-06:00" }`. The staff API authenticates with the frontend's
`Authorization: Bearer` token, not a cookie. The simplest way is to open a staff page signed in as a controller of the
exercise, copy any staff API request from the browser devtools as cURL, and change the path, method and body. The
`401`/`403` filters are the same as every other staff weather route. A repeat call is harmless: it creates nothing.
An archived item still counts as loaded, so a deleted storm is not laid out again; the UAT demo reset
(`scripts/uat/Clear-DemoContent.ps1`) frees the archived items by retagging their source, so the next call lays out a
fresh one. For a demo, `scripts/uat/Add-SampleStorm.ps1` makes this call (`scripts/uat/README-seed.md`, *The sample storm*,
has when to load it and how a start in the past behaves).

**Fit with weather 13.** The seeded watch and warning are unexpired scheduled products naming the zone. So the zone-delete
guard refuses to delete that zone while they exist (`409`, `inForceCount: 2`; the forecast does not block). Story 13's
`WeatherZonePublishGate` still holds the schedule or publish of an item whose zone has since been deleted.

### Deviations

1. **Supersession of a scheduled product (amends story 01).** Story 01 said `supersedesContentId` "must name a published
   weather product", and the funnel refused the AC's scheduled watch → scheduled warning chain. The smallest correct fix
   has two parts, both in `Features/Weather/Kinds`:
   - **Validation.** `WeatherProductDescriptor` accepts a **scheduled** weather product as the target, but only when the
     write itself is a draft or scheduled (`TargetStatus != published`). It stamps the permalink the scheduled product
     will publish under. A published write (a revise) still needs a published target. Another exercise's scheduled
     product is the same "must name a published weather product" error as an unknown id. The error text is unchanged.
   - **The publish gate.** `WeatherSupersessionPublishGate` is a new FC-7 publish gate, registered in `AddWeather()`
     after the IBW and zone gates; there is no funnel edit. When this was built, publish never re-validated (F05's go-live
     re-check, #817, now does, but after the gates and without writing anything back), so the gate holds the **publish**
     (not the schedule) of a superseder in two cases. The first is a target that has never been published: still
     scheduled, unscheduled, or deleted before it went out. The text is "This product replaces one that has not been
     published yet…". The second is a target that went out under another permalink than the one stamped. That happens
     when its headline was edited while it was scheduled, which moves its slug. The text says to open and save the
     superseder again, which re-stamps the link. Without the gate, a warning published first would leave the watch in
     force on the site and the alert bar, and point participants at a page that does not exist.
     A third case (Gate 1, S-1): a target that cannot be found in the exercise at all, deleted rows included, is held
     ("…cannot be found in this exercise…") rather than let out unverified. That covers another exercise's id.
     A fourth case (Gate 2, CR-1, for every chain, not only the seed's): a superseder that has **already expired** at
     scenario now is held ("This product has already expired in scenario time…"). See *Expired superseders* below.
   - **No loops (Gate 1, S-2).** Since a scheduled target may itself be a superseder, the descriptor refuses a target
     whose supersession chain leads back to this item, at any length ("cannot name a product that replaces this one").
     Otherwise the gate would hold every product in the loop forever. The walk follows `supersedesContentId` over live rows
     with no hop cap (Gate 2 L-3: a cap would let a longer loop through). It ends at a product that supersedes nothing, one
     not in the exercise, or one already visited. That is one read per product in the chain, on every write that names a
     target: create, update and revise (Gate 3 S-1).
   - **Expired superseders (Gate 2, CR-1): the general guard.** Before this, publishing an `update`/`upgrade` that had
     already expired (by hand, after a clock jump, or by the F05 runner) was handled consistently but badly. The stale guard
     raised no alert and made no post. The site still counted it as superseding its target, because the resolver ignores a
     superseder's expiry. The converger cleared the target's alert because the new product "carries what it should"
     (nothing). So a watch still in force lost its alert and its place on the site to an expired product. Story 04 had
     pinned that as `AStaleUpgrade_RaisesNone_AndClearsTheWatch_BecauseTheSiteShowsNeitherInForce`. The supersession gate
     now **holds** that publish. **Signed off by Tom, 2026-12-18.** "Expired" is the stale guard's own rule
     (`WeatherDeliveryRules.IsStale`). "Now" is the site's and the converger's rule
     (`WeatherCandidateLoader.ScenarioNowAsync`: the native clock, then the stored scenario instant, never the wall clock;
     Gate 3 L-2), so the gate calls a product expired exactly when the site and the alert lifecycle would. With neither
     known, nothing is judged expired. The planner's stale guard reads the clock only, so with no running clock but a stored
     instant past the expiry the gate is stricter than the planner, never looser. The gate and the planner read the clock
     separately, milliseconds apart; a jump in that window can let one publish through to story 04's old outcome (Gate 3
     L-4, noted in the gate's remarks). **A `cancel` is exempt** (Gate 3 H-1): it never raises an alert and retiring its
     target is its whole job (D-03-1), so an expired cancel still goes out and clears what it cancels. The story 04 test is now
     `AStaleUpgrade_IsHeld_SoTheWatchStillInForceKeepsItsAlert`, and story 04's doc carries the amendment. Under F05, a
     held due item goes back to draft with this text as its `LastError`. A product with no supersession is unchanged and
     still publishes stale with no alert or post.
   - **Unchanged.** Chains that name an already-published product, which covers every chain before this story, are
     untouched by this gate: their permalink is immutable, and a target retracted or deleted after it published is still
     allowed by it. Since F05 (#817), the funnel's go-live re-check validates every publish for `published` and refuses
     such a link itself ("must name a published weather product"). That is main's rule, not this story's.
   - **Under F05.** A held publish becomes the runner's `LastError`, and the item goes back to draft (F05 AC "Failure is
     visible"). F05 runs the publish gates before its payload re-check, so the gate's held text is what staff see.
   - **Order.** F05 publishes due items ordered by `ScheduledScenarioTime`, then by id. A superseder scheduled strictly
     after its target is therefore always tried after it, even when a clock jump makes both due in one sweep. A tie is
     not safe: the id order is random, so the warning could be tried first and held. The seed never makes a tie. It
     schedules the warning at +3h, or one hour after a watch the planner moved to +3h or later. The general case, a
     planner moving the watch to or past its warning by hand, cannot be refused today: the funnel's gates are not told the
     requested schedule time. Logged as a follow-up below. Until then that warning is held with the "not published yet"
     text.
   - **Relink (Gate 1, W-1): note now, fix as a follow-up.** If a planner retitles the scheduled watch, its slug and
     permalink move, and the warning is held at publish until someone re-saves it. The live fix would resolve the target's
     current permalink at publish instead of the stamped `supersedesPermalink`. That was checked and is not small: the
     stamped permalink is read by the site resolver, by the bounded superseder SQL (`WeatherCandidateQueries.SupersederSource`,
     raw `JSON_VALUE`), by the timeline candidates and by the alert converger. All four would have to change together to keep
     the bar and the site in step, and the SQL path is only testable under Docker. Publish cannot re-stamp the payload
     either: gates are read-only, and F05's go-live re-check validates a copy of the payload without saving it. So the seed's `notes` now says: keep the watch's
     headline while both are scheduled, or open and save the warning after renaming it.

2. **Imagery placeholder.** A `MediaAsset` must be a real upload in the exercise's private container, and no stock
   fictional radar image exists to attach. So the seed fabricates no media. The warning's imagery slot is left empty
   (`HeroMediaId` null), and the response's `notes` tells the planner to attach the radar image in the product editor.
   The product body carries no placeholder text, because participants would see it.
3. **The fictional-name guard.** Story 14's NWS scan is not built. The seed is checked by a backend copy of the frontend
   fixtures' scan (`fixtures.test.ts`), plus a ban on absolute URLs. The scan covers every stored headline, body,
   payload, slug, zone slug and zone name, and the only place names are the exercise's own zone ("Kestrel County" by
   default).
4. **Notes beyond the AC.** When the outlet has no paired persona, `notes` also says so: the watch and warning would then
   raise alerts but make no post (story 04's `no_paired_persona`). Gate 1 added notes for a kept start, a stranded draft
   that was scheduled, a skipped warning, a warning moved after a late watch, and the retitle warning. Notes are
   read-only text; the behaviour they describe is in the steps above.
5. **Rerun behaviour (Gate 1).** "Leave existing items alone" has two exceptions: a stranded draft (never scheduled,
   never edited) is scheduled, and the start is taken from the existing items rather than the request. A rerun that
   overlaps a run still in progress sees that run's version-1 drafts as stranded and schedules them (Gate 2 L-5). That is
   harmless: they are the same script items at the same times. The other run's own `ScheduleAsync` then loses to the
   version change and it answers `409` ("…created as a draft but could not be scheduled…"); running again reports
   everything as done.

**Follow-ups (logged by Gate 1).**
- **Relink at publish.** Re-derive a superseder's link from its target's current permalink when it publishes (or have
  the site, converger, timeline and superseder SQL match on `supersedesContentId` live), so a retitled scheduled watch
  no longer holds its warning.
- **Order on schedule.** Give `IContentPublishGate` the requested schedule time (a `PublishContext` field) so the
  supersession gate can refuse a superseder scheduled at or before its still-scheduled target.
- **Staff visibility of `LastError`.** Under F05 a held warning returns to draft with only a `LastError`. No staff UI
  shows it yet.

**Not tested here.** There is no real-SQL (`[RequiresDockerFact]`) endpoint test. The HTTP ACs run on an InMemory
TestServer with the real filters, `AddChannels()` and `AddWeather()`. So the filtered unique index on `ExternalRef`
under a true concurrent double POST is covered only by the service's re-read path, not by a SQL race. There is also no
frontend button (story 12, optional).

## Tests
- AC-1: `WeatherSampleSeedServiceTests.AC1_ASeed_CreatesTheForecastWatchAndWarning_AsScheduled_AtStartExPlus0_2_3Hours`, `.AC1_TheForecast_IsPartlyCloudyAtStartEx`, `.AC1_TheWarning_UpgradesTheScheduledWatch_WithIbwText_AndAnEmptyImagerySlot`, `.AC1_AnExerciseWithNoZone_GetsTheDefaultZone_ThroughTheZoneService`, `.AC1_ADeletedZoneHoldingTheDefaultSlug_IsSkipped_ForTheNextSlug`, `.AC1_AnExistingDefaultZone_IsUsed_AndNoZoneIsCreated`, `.AC1_WithNoStart_TheScriptStartsAtScenarioNow_TruncatedToTheMinute_NeverTheWallClock`, `.AC1_WithNoStart_AndNoScenarioTime_Is400_AndWritesNothing`, `.AC1_AMalformedStart_Is400`, `.AC1_NoEnabledWeatherOutlet_Is409_WithReadableText`; `WeatherSampleSeedEndpointsTests.AC1_AController_Seeds_200_AndARepeatIs200WithNothingCreated`, `.AC1_AMalformedStart_Is400_ProblemDetails`; deviation 1: `WeatherProductDescriptorTests.Supersedes_AScheduledProduct_IsAccepted_ForADraftOrScheduledWrite_AndStampsItsPermalink`, `.Supersedes_AScheduledProduct_Fails_ForAPublishedWrite`, `.Supersedes_AnotherExercisesScheduledProduct_Fails`, `.Supersedes_AnUnpublishedProduct_Fails` (now draft and retracted), `.Supersedes_AProductThatSupersedesThisOne_Fails_SoNoTwoProductLoopIsHeldForever`, `.Supersedes_AChainThatLeadsBackToThisOne_Fails_AtAnyLength`; `WeatherSupersessionPublishGateTests.*` (including `.ASuperseder_WhoseTargetWasUnscheduled_OrDeletedBeforeItWentOut_IsHeld` for both cases, `.APublishedSuperseder_CannotBeRevised_ToRelinkToAScheduledProduct`, `.AnotherExercisesProduct_IsNeverFound_SoThePublishIsHeld_FailClosed`, `.ASuperseder_ThatHasAlreadyExpired_MayBeScheduled_ButItsPublishIsHeld_AndTheWatchKeepsItsAlert`); `WeatherDeliveryColdReviewTests.AStaleUpgrade_IsHeld_SoTheWatchStillInForceKeepsItsAlert`; Gate 3: `WeatherSupersessionPublishGateTests.AnExpiredCancel_IsNotHeld_AndStillClearsTheWatchItCancels`, `.WithNoScenarioNow_NothingIsJudgedExpired_SoAnOldUpgradeIsAllowed`, `.WithNoRunningClock_TheStoredScenarioInstantIsNow_AsOnTheSiteAndTheConverger`.
- AC-2: `WeatherSampleSeedServiceTests.AC2_ASecondRun_CreatesNothing_AndReportsTheSameItems`, `.AC2_APlannersDelete_Stands_OnARerun`, `.AC2_APartialRun_IsCompletedByRunningAgain_LinkingTheWarningToTheExistingWatch`, `.AC2_ADraftAHalfFinishedRunLeftUnscheduled_IsScheduledOnTheRerun_AndTheWarningIsLinkedToIt`, `.AC2_ADraftAPlannerEdited_IsLeftAlone_AndTheWarningIsSkippedWithANote_NotA409`, `.AC2_ADeletedWatch_SkipsTheWarningWithANote_NotA409`, `.AC2_AWatchMovedToHour3_GetsTheWarningAnHourAfterIt_NeverATie`, `.AC2_AllThreeExisting_AfterTheWatchMoved_AreReportedAsTheyAre_WithNoNotes`, `.AC2_ALostRace_WhoseWatchTheWinnerHasNotScheduledYet_SaysAnotherRunIsInProgress`, `.AC2_TheRerunStart_SurvivesTheForecastPublishing_WhichKeepsItsScheduledTime`, `.AC2_TheRerunStart_FallsBackToTheWatch_WhenTheForecastLostItsScheduledTime`, `.AC2_TheRerunStart_FallsBackToTheWarning_WhenTheForecastAndWatchLostTheirScheduledTimes`, `.AC2_AWarningAConcurrentRunCreatedFirst_GetsNoNudgeOrRetitleNote_FromThisRun`, `.AC2_ARerunAfterTheWarningsHourHasPassed_CreatesNoStaleWarning_AndSaysWhy`, `.AC2_AStrandedWarning_IsScheduledAtItsOwnStoredEffectiveTime`, `.AC2_AStrandedWarning_WithAWatchNoLongerScheduled_IsLeftAsADraft_WithTheSkipNote`, `.AC2_AStrandedWarning_NotAfterAWatchThePlannerMovedLater_IsLeftAsADraft_WithANote`, `.AC2_AStrandedWarning_ThatHasAlreadyExpired_IsLeftAsADraft_WithANote`, `.AC2_EverySeededName_ZoneAndString_IsFictional_AndPassesTheNwsScan` (also: no body carries `&&`, `$$`, `PRECAUTIONARY` or a leading `...`).
- AC-3 (the runner fires it): `WeatherSampleSeedRunnerTests.TheRunnerFiresTheSeededStorm_ForecastAtStartEx_WatchAtPlus2h_ThenTheWarningTakesOverAtPlus3h`, `.AJumpPastTheWarningsExpiry_BeforeItFires_IsHeldByTheSupersessionGate_BackToDraft_AndTheWatchKeepsItsAlert`.
- AC-3: `WeatherSampleSeedServiceTests.AC3_TheWatchAndWarning_CarryStory04sDeliveryDefaults_AndTheWarningsAlertIsForcedOn`, `.AC3_NothingPublishes_UntilTheScheduleFires`, `.AC3_WhenTheScriptFires_TheWarningRetiresTheWatch_RaisesTheEmergencyAlert_AndPostsAsWeatherDesk`, `.AC3_ANudgedWarning_IsInForceWhenItFires_RaisesItsAlert_AndTakesOverFromTheWatch`, `.AC3_TheWarningCannotGoOut_BeforeTheWatch_ItIsHeld_WithReadableText`, `.AC3_ARenamedWatch_HoldsTheWarning_UntilItIsSavedAgain_WhichReLinksIt`.
- AC-4: `WeatherSampleSeedServiceTests.AC4_TheFunnelsScheduleEvents_CarryTheActingHuman_AndTheSeedAddsNoEventOfItsOwn`, `.AC4_NoScope_OrNoStaffSession_Is401_FailClosed_AndWritesNothing`, `.AC4_ASeed_StaysInItsExercise_AndAnotherExercisesSampleNeverCountsAsSeeded`; `WeatherSampleSeedEndpointsTests.AC4_AParticipantOrAnonymousCaller_Is401_AndNothingIsWritten`, `.AC4_AStaffUserWhoIsNotAController_Is403`, `.AC4_AStaffUserNotAssignedToTheExercise_Is403`; `WeatherCompositionRootWiringTests.ProgramCs_ResolvesTheSampleSeedService_Scoped`, `.ProgramCs_MapsTheSampleSeedRoute_ExactlyOnce_AsAPost`, `.AnAnonymousCallToTheSampleSeedRoute_IsRefused_NeverA404`, `.AddWeather_IsIdempotent`, `.ProgramCs_HandsTheFunnelTheIbwAndLiveZoneGates_Once`.
- Story 13 fit: `WeatherSampleSeedServiceTests.Story13Fit_TheSeededZone_CannotBeDeleted_WhileTheScheduledWatchAndWarningUseIt`.
