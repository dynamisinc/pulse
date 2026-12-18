# Story: Scripted-storm sample timeline seed (stretch)

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Built (branch `claude/weather-15-storm-seed`, not yet merged; needs F05 to fire on the clock, see *Delivery notes*)
**Requirements:** WX-002  ·  **Design decisions:** D4-009, D4-010, D4-011  ·  **Issue:** #766
**Stack:** backend  ·  **World:** staff  ·  **Wave:** 5  ·  **Effort:** S

**Slip candidate.** Not required for the December exit criteria; it makes the epic's "scripted storm" demo (partly cloudy at StartEx, watch at hour 2, warning with radar at hour 3) one click.

## Context
The epic's §3 narrative is the canonical demo. This seeds it into an exercise as **drafts and scheduled items** using only the funnel, so a planner can edit rather than author from scratch.

## Acceptance Criteria
- [x] **Seed endpoint.** Given a controller, `POST /api/weather/seed-sample-timeline` with `{ startScenarioTime? }` creates, in the staff session's exercise, a default zone if none exists, a StartEx `forecast` (partly cloudy), a Severe Thunderstorm **Watch** scheduled at +2h and an **upgrade to Warning** scheduled at +3h (superseding the watch) with IBW text and an imagery placeholder, all via `IContentPublishService` as `scheduled` (never published directly). *(Built: the imagery placeholder is the warning's empty imagery slot plus a staff note in the response, and a scheduled warning may now name a scheduled watch. See* Deviations *1 and 2.)*
- [x] **Idempotent and fictional.** Given it runs twice, then no duplicates are created (keyed by `ExternalSource: 'pulse-sample'` + `ExternalRef`); all names, zones and text are fictional and pass the story-14 NWS scan.
- [x] **Delivery defaults.** The seeded watch and warning carry `delivery` defaults per story 04/Q2 and the warning's alert is forced on; nothing publishes until the scheduler fires it. *(The scheduler, channels-foundation F05, is not on main yet. See* Delivery notes.*)*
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
   otherwise the answer is `400`. If it is not given, StartEx is the exercise's **current scenario time** by the weather
   site's rule (`WeatherCandidateLoader.ScenarioNowAsync`: the native clock, then the stored scenario instant, never the
   wall clock), truncated to the minute. If neither is known, the answer is `400` asking for `startScenarioTime`.
   StartEx itself was not used as the default: no stored value means "StartEx in scenario time" cleanly
   (`ScheduledStartAt` is a wall-clock planning value), and mid-exercise "now" is what a controller wants anyway.
3. Picks the exercise's enabled weather outlet: `weather-desk` first, then display order. If there is none, the answer is
   `409` with readable text. The seed does not create the outlet.
4. Leaves any item that already has the `ExternalSource: pulse-sample` key alone. The keys are `scripted-storm/forecast`,
   `scripted-storm/watch` and `scripted-storm/warning`, and deleted rows count, as they do in the funnel's unique key.
5. Otherwise it finds the zone. It uses story 02's effective default zone. If the exercise has no live zone, it creates
   `kestrel-county` / "Kestrel County" through `WeatherZoneService.CreateAsync`, which makes it the default and emits the
   zone's own `weather_zone_changed` event. If a deleted zone still holds that slug, it tries `kestrel-county-2` and so on.
6. Creates each missing item with `CreateDraftAsync`, then `ScheduleAsync` (no options; weather owns its options), as
   `origin: controller` with the staff user as the acting human:
   - the forecast (Partly Cloudy, observed at StartEx), scheduled at StartEx;
   - the Severe Thunderstorm Watch, effective +2h to +6h, scheduled at +2h;
   - the `upgrade` to a Severe Thunderstorm Warning that supersedes the watch, effective +3h to +4h, with the full IBW
     block, scheduled at +3h.

   The watch and warning carry story 04 / Q2's delivery defaults: `raiseAlert: true`, `post.enabled: true` and
   `post.text: null` (the headline verbatim). The warning's alert is forced on: the reader refuses `false` on a warning,
   and `ResolvePublishOptions` re-asserts it.
7. Answers `200` with `{ startScenarioTime, zone, items[], createdCount, notes[] }`, on the first run and on every repeat.
   On a repeat, `createdCount` is 0 and nothing is changed: a planner's edits, unschedules and deletes stand. A run that
   stopped part way is completed by running it again. A funnel refusal is a `409` with the funnel's text.

**Telemetry.** All of it comes from the funnel and the zone service: one `content_scheduled` per item and
`weather_zone_changed` for a created zone, each with `actor.actingHumanId` = the staff user. Drafts emit nothing in F04.
The seed adds no event of its own. When the items fire, the usual `content_published`, `alert_issued` and post events
follow, as story 04 describes.

**Dependency: F05 is not on main.** Main has no scheduled-publish runner. Channels-foundation story 05 is in PR #817, open
and stale. So the seeded items do **not** go out on the exercise clock yet. Today they go out only when a controller
publishes each one (`POST /api/content-items/{id}/publish`), in script order. Once F05 lands, they fire on their own with
no change here. The tests check the seeded rows (status `scheduled`, the `ScheduledScenarioTime` of each, the supersession
link) and never wait for a runner. The "when it fires" tests publish through the funnel exactly as F05 will: no options,
in scenario-time order. Those tests prove the watch raises an advisory alert and a `@WeatherDesk` post, and that the
warning raises the emergency alert with its headline verbatim, posts as `@WeatherDesk` (F18's real poster) and clears the
watch's alert.

**How a controller triggers it today.** There is no console button; story 12's button is optional. Send an
authenticated `POST {API}/api/weather/seed-sample-timeline` from a controller's staff session, with body `{}` (scenario
now) or `{ "startScenarioTime": "2027-01-12T09:00:00-06:00" }`. The staff API authenticates with the frontend's
`Authorization: Bearer` token, not a cookie. The simplest way is to open a staff page signed in as a controller of the
exercise, copy any staff API request from the browser devtools as cURL, and change the path, method and body. The
`401`/`403` filters are the same as every other staff weather route. A repeat call is harmless: it creates nothing.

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
     after the IBW and zone gates; there is no funnel edit. Publish never re-validates, so the gate holds the **publish**
     (not the schedule) of a superseder in two cases. The first is a target that has never been published: still
     scheduled, unscheduled, or deleted before it went out. The text is "This product replaces one that has not been
     published yet…". The second is a target that went out under another permalink than the one stamped. That happens
     when its headline was edited while it was scheduled, which moves its slug. The text says to open and save the
     superseder again, which re-stamps the link. Without the gate, a warning published first would leave the watch in
     force on the site and the alert bar, and point participants at a page that does not exist.
   - **Unchanged.** Chains that name an already-published product, which covers every chain before this story, are
     untouched: their permalink is immutable, and a target retracted or deleted after it published is still allowed.
   - **Under F05.** A held publish becomes the runner's visible `LastError` (F05 AC "Failure is visible"). F05 publishes
     due items in scheduled order, so the watch (+2h) always goes before the warning (+3h).
   - **Risk to flag.** If a planner retitles the scheduled watch, the warning is held at +3h until someone re-saves it.
     A follow-up could re-derive the link at publish. That needs the funnel to re-run validation, or a hook, on publish.
2. **Imagery placeholder.** A `MediaAsset` must be a real upload in the exercise's private container, and no stock
   fictional radar image exists to attach. So the seed fabricates no media. The warning's imagery slot is left empty
   (`HeroMediaId` null), and the response's `notes` tells the planner to attach the radar image in the product editor.
   The product body carries no placeholder text, because participants would see it.
3. **The fictional-name guard.** Story 14's NWS scan is not built. The seed is checked by a backend copy of the frontend
   fixtures' scan (`fixtures.test.ts`), plus a ban on absolute URLs. The scan covers every stored headline, body,
   payload, slug, zone slug and zone name, and the only place names are the exercise's own zone ("Kestrel County" by
   default).
4. **Notes beyond the AC.** When the outlet has no paired persona, `notes` also says so: the watch and warning would then
   raise alerts but make no post (story 04's `no_paired_persona`). The note is read-only; it changes no behaviour.

**Not tested here.** There is no real-SQL (`[RequiresDockerFact]`) endpoint test. The HTTP ACs run on an InMemory
TestServer with the real filters, `AddChannels()` and `AddWeather()`. So the filtered unique index on `ExternalRef`
under a true concurrent double POST is covered only by the service's re-read path, not by a SQL race. There is also no
frontend button (story 12, optional).

## Tests
- AC-1: `WeatherSampleSeedServiceTests.AC1_ASeed_CreatesTheForecastWatchAndWarning_AsScheduled_AtStartExPlus0_2_3Hours`, `.AC1_TheForecast_IsPartlyCloudyAtStartEx`, `.AC1_TheWarning_UpgradesTheScheduledWatch_WithIbwText_AndAnEmptyImagerySlot`, `.AC1_AnExerciseWithNoZone_GetsTheDefaultZone_ThroughTheZoneService`, `.AC1_ADeletedZoneHoldingTheDefaultSlug_IsSkipped_ForTheNextSlug`, `.AC1_AnExistingDefaultZone_IsUsed_AndNoZoneIsCreated`, `.AC1_WithNoStart_TheScriptStartsAtScenarioNow_TruncatedToTheMinute_NeverTheWallClock`, `.AC1_WithNoStart_AndNoScenarioTime_Is400_AndWritesNothing`, `.AC1_AMalformedStart_Is400`, `.AC1_NoEnabledWeatherOutlet_Is409_WithReadableText`; `WeatherSampleSeedEndpointsTests.AC1_AController_Seeds_200_AndARepeatIs200WithNothingCreated`, `.AC1_AMalformedStart_Is400_ProblemDetails`; deviation 1: `WeatherProductDescriptorTests.Supersedes_AScheduledProduct_IsAccepted_ForADraftOrScheduledWrite_AndStampsItsPermalink`, `.Supersedes_AScheduledProduct_Fails_ForAPublishedWrite`, `.Supersedes_AnotherExercisesScheduledProduct_Fails`, `.Supersedes_AnUnpublishedProduct_Fails` (now draft and retracted); `WeatherSupersessionPublishGateTests.*`.
- AC-2: `WeatherSampleSeedServiceTests.AC2_ASecondRun_CreatesNothing_AndReportsTheSameItems`, `.AC2_APlannersDelete_Stands_OnARerun`, `.AC2_APartialRun_IsCompletedByRunningAgain_LinkingTheWarningToTheExistingWatch`, `.AC2_EverySeededName_ZoneAndString_IsFictional_AndPassesTheNwsScan`.
- AC-3: `WeatherSampleSeedServiceTests.AC3_TheWatchAndWarning_CarryStory04sDeliveryDefaults_AndTheWarningsAlertIsForcedOn`, `.AC3_NothingPublishes_UntilTheScheduleFires`, `.AC3_WhenTheScriptFires_TheWarningRetiresTheWatch_RaisesTheEmergencyAlert_AndPostsAsWeatherDesk`, `.AC3_TheWarningCannotGoOut_BeforeTheWatch_ItIsHeld_WithReadableText`, `.AC3_ARenamedWatch_HoldsTheWarning_UntilItIsSavedAgain_WhichReLinksIt`.
- AC-4: `WeatherSampleSeedServiceTests.AC4_TheFunnelsScheduleEvents_CarryTheActingHuman_AndTheSeedAddsNoEventOfItsOwn`, `.AC4_NoScope_OrNoStaffSession_Is401_FailClosed_AndWritesNothing`, `.AC4_ASeed_StaysInItsExercise_AndAnotherExercisesSampleNeverCountsAsSeeded`; `WeatherSampleSeedEndpointsTests.AC4_AParticipantOrAnonymousCaller_Is401_AndNothingIsWritten`, `.AC4_AStaffUserWhoIsNotAController_Is403`, `.AC4_AStaffUserNotAssignedToTheExercise_Is403`; `WeatherCompositionRootWiringTests.ProgramCs_ResolvesTheSampleSeedService_Scoped`, `.ProgramCs_MapsTheSampleSeedRoute_ExactlyOnce_AsAPost`, `.AnAnonymousCallToTheSampleSeedRoute_IsRefused_NeverA404`, `.AddWeather_IsIdempotent`, `.ProgramCs_HandsTheFunnelTheIbwAndLiveZoneGates_Once`.
- Story 13 fit: `WeatherSampleSeedServiceTests.Story13Fit_TheSeededZone_CannotBeDeleted_WhileTheScheduledWatchAndWarningUseIt`.
