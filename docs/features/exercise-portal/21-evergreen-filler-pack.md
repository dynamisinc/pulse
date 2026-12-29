# Story: Evergreen filler starter pack

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-030, PRT-031, XC-001, XC-010, NFR-004  ·  **Design decisions:** none  ·  **Issue:** #784
**Stack:** backend + frontend  ·  **World:** foundation (staff action, participant-visible result)  ·  **Wave:** 4  ·  **Effort:** M  ·  **Priority:** Could (cut order 2)

## Context
PRT-030: planners seed evergreen filler (human-interest, business features, "Get to know" profiles) so the world is not only crisis, supporting pre-StartEx normalcy (Staged, COR-043) and pacing lulls. PRT-031: filler is authored in the news pipeline and tagged `background` for E10 signal/noise. The **tag and the authoring** are the foundation's (F01, F07, F17); this story adds only the **starter pack**: one staff action that seeds a ready-made set of neutral filler `news` articles, so an exercise is not blank on day one. Per foundation Q7 the portal owns no content; the pack is ordinary `news` `ContentItem`s with `background: true`.

## Acceptance Criteria
- [x] **Seed action.** Given a controller or planner, when they `POST /api/portal/filler/seed` on an exercise whose outlets exist (F03 seeds Newsline 7, Courier-Ledger on request), then 12-15 articles are created through `IContentPublishService` (never direct rows) as `origin: controller`, `background: true`, with the first few **published** now (so a Staged portal is not empty) and the rest **scheduled** at spread scenario times to serve pacing lulls. Evidence: `FillerSeedEndpointsTests.Seed_CreatesThePackThroughTheFunnel_AsControllerBackgroundArticles`, `FillerSeedEndpointsTests.Seed_PublishesTheFirstItemsNow_AndSpreadsTheRestHourlyInScenarioTime`, `FillerSeedEndpointsTests.PlannerMaySeed_EvaluatorAndParticipantAreRefused_AndWriteNothing`, `FillerSeedEndpointsTests.NoNewsOutlet_Is409WithAReadableDetail_AndWritesNothing`, `FillerSeedEndpointsTests.NewsChannelOff_StillSeeds_SoThePackIsReadyWhenNewsIsTurnedOn`, `FillerSeedEndpointsTests.Seed_InStagedWithTheClockNotStarted_StillSeeds_CountingFromWhereTheClockWillStart`, `FillerSeedEndpointsTests.Seed_WithAStoredScenarioTimeAndTheClockNotStarted_CountsFromTheStoredInstant`, `FillerSeedEndpointsTests.TheLeadArticles_ArePublishedInReversePackOrder_SoTheFirstLeadsOnARunningClock`, `PortalCompositionRootWiringTests.ProgramCs_ResolvesTheFillerSeedService_AndMapsTheSeedRoute_ExactlyOnce`, `PortalCompositionRootWiringTests.AnAnonymousSeed_IsRefused_NeverA404`, `RoleMatrixTests` (row `POST /api/portal/filler/seed`).
- [x] **Idempotent.** Given the action is called twice, then no item is duplicated: each pack item carries `ExternalSource = 'pulse-filler-v1'` and a stable `ExternalRef`, honoring F01's unique index; a second call reports `created: 0, skipped: N` and never overwrites a controller's edits. Evidence: `FillerSeedEndpointsTests.SecondCall_CreatesNothing_AndNeverOverwritesAControllersEdit`, `FillerSeedEndpointsTests.TwoCallsAtOnce_NeverDuplicate_AndNeitherFails` (a barrier makes both calls race for the same article), `FillerSeedEndpointsTests.AStoppedSeed_IsFinishedByTheNextCall_WithTheLeadPublished_AndNothingDuplicated`, `FillerSeedEndpointsTests.AReSeed_NeverRepublishesADraftAControllerEdited_OrUnscheduled`, `FillerSeedEndpointsTests.ALockVictimCreateOrPublish_IsRetried_AndTheSeedCompletes`, `FillerSeedEndpointsTests.ACreateLostToAConcurrentSeed_IsASkip_AndTheDraftItLeavesIsFinishedLater`.
- [x] **Neutral and fictional.** Given the pack content, then every article is fictional, non-crisis and free of real people, brands, places and trademarks (a review checklist plus a scan for real-world domains and absolute URLs), reads as ordinary local news, carries no "filler" wording, and uses the sanitized rich-body profile (NFR-004). Evidence: `FillerPackTests.ThePack_HasNoAbsoluteUrl_RealWorldDomain_Link_OrFillerWording`, `FillerPackTests.ThePack_IsNonCrisis`, `FillerPackTests.ThePack_IsSeasonNeutral_SoItFitsAnExerciseAtAnyTimeOfYear`, `FillerPackTests.EveryBody_UsesOnlyMarkupTheArticleRichProfileKeeps`, `FillerPackTests.TheTownToken_IsOnlyInBodies_AndOnlyWhereTheNeutralFallbackReadsNaturally`, `FillerPackTests.ThePack_Loads_With12To15UniquelyKeyedArticles_UnderTheVersionedSource`, `FillerSeedEndpointsTests.Seed_UsesThePortalCityName_OrStaysPlaceNeutral_AndSanitizesTheBody`. Review checklist: see build notes.
- [x] **Invisible tag (XC-002).** Given a participant reads the seeded items, then nothing marks them as filler (the `background` tag is staff-only); in staff views the tag is visible (F17) so E10 can separate signal from noise. Evidence: `FillerSeedEndpointsTests.Participants_SeeOrdinaryNews_WhileStaffSeeTheBackgroundTag` (participant list and article reads carry no staff-only key and no pack marker; the staff `GET /api/content-items/{id}` shows `background: true`).
- [ ] **Staged-state normalcy.** Given an exercise in Staged with the pack seeded, when a participant opens the portal, then Top Stories shows the published filler with a calm lead (verified in 23's "normal day" fixture-to-live check). Partly covered here: `FillerSeedEndpointsTests.Seed_InStagedWithTheClockNotStarted_StillSeeds_CountingFromWhereTheClockWillStart` (a Staged exercise gets its published starter stories) and `FillerSeedEndpointsTests.Participants_SeeOrdinaryNews_WhileStaffSeeTheBackgroundTag` (the live stories are the pack's first four, calm articles). The Top Stories check stays with story 23's "normal day" fixture-to-live check.
- [x] **Isolation and telemetry.** Given a seed in exercise A, then nothing appears in exercise B; each publish emits the funnel's `content_published` (FC-6) with the staff actor, and the action itself is a staff-audited command. Evidence: `FillerSeedEndpointsTests.SeedInA_NeverAppearsInB_ForStaffOrParticipants`, `FillerSeedEndpointsTests.EachPublishEmitsContentPublished_AndEachScheduleContentScheduled_WithTheStaffActor`. Staff audit: see build notes.
- [x] **Retire.** Given the pack items later retracted or soft-deleted by a controller, then re-seeding does not resurrect them (the `ExternalRef` stays claimed). Evidence: `FillerSeedEndpointsTests.RetractedAndDeletedItems_AreNotResurrected`.
- [x] **Staff trigger.** Given a controller or planner on Portal setup (`/staff/portal-setup`), when they press "Add starter stories", then `POST /api/portal/filler/seed` is called once, the control is disabled and labelled busy while it runs, and the outcome is text in a polite live region (added / already there / both counts; the server's `detail` for a 409; the session-ended message for a 401 and the role message for a 403; a retry message otherwise, including offline). Progress is announced in the same region, and the help text says that published stories are seen straight away and removed ones are not restored.
  - Evidence: `PortalSetup.starter.test.tsx` ("says what the first press added, in a polite live region that was already there", "says a second press skipped everything", "words the answer %o", "says why for a %i, not to try again", "fails fast with the retry message when offline", "marks the content lists stale after a failure too", "shows the server's detail for a 409", "shows a retry message for %s, and a retry works", "does not report success for an answer of the wrong shape", "is disabled and busy while running, sends once, and gives focus back", "marks this exercise's content lists stale afterwards", "has no serious axe violation, before and after a press").

## Staff trigger (frontend)
`features/controller/portalSetup/StarterStories.tsx` ("Starter stories" section of Portal setup), `seedStarterStories` in `portalSetupService.ts`, and a mock handler (first call creates 14: 4 published, 10 scheduled; then skips 14). Afterwards the content list and Top Stories board queries are invalidated. No client telemetry. Built against the contract with the mock only; not run against the server endpoint.

## Out of Scope
Authoring UI and the background tag control (F17), the news article editor (E4 17), crisis content, a media library for filler hero images (items ship without hero or with the existing demo media only), localization.

## Technical Notes
Files: `Features/Portal/Seed/**` plus the versioned pack `filler-pack.v1.json`. Depends on the funnel's `ScheduleAsync` and `Background` support (F04/F07). Cast/outlet names come from the existing cast library; no new outlet is created here.

## Dependencies
03 (portal wiring convention), F03, F04, F05, F07. Can run with 17-19, 22.

## Build notes (story 21, #784)
- **Contract.** `POST /api/portal/filler/seed`, no body, no exercise id (the session's scope). Gate = the portal config
  write's: the staff filter + `PlannerOrController` (an evaluator is `403`, a participant `401`). `200 { created,
  skipped, published, scheduled }` with `published + scheduled = created`. No news outlet: `409` problem details with
  a readable `detail`. A funnel refusal mid-pack: `500` problem details; stories already added are kept and a repeat call
  finishes the rest (see "One article at a time").
- **News channel off: still seeds.** The route is not channel-gated, so staff can seed before they turn News on; the
  articles appear when News is enabled. A disabled news outlet still counts as an outlet to file under (an enabled one is
  preferred, then the registry's sort order).
- **Funnel only, unchanged.** Every article goes through `IContentPublishService` (`CreateDraftAsync`, then
  `PublishAsync` or `ScheduleAsync`). No funnel interface or behaviour change. Articles are `origin: controller`, the
  calling staff human as `actingHumanId`, `background: true`, `externalSource: pulse-filler-v1`, `externalRef` = the
  pack item's stable slug, `payload.storyType: human_interest` (staff-only, never projected). Publish and schedule pass
  an explicitly empty `PublishOptions`, so a starter story never cross-posts to Social or raises an alert. Each schedule
  persists those empty options as `PublishOptionsJson`, so the runner's replay stays side-effect free even if a news
  default is added later (asserted in `Seed_CreatesThePackThroughTheFunnel_AsControllerBackgroundArticles`).
- **Spread (scenario time only).** The first 4 pack items publish now, in reverse pack order, so on a running clock the
  pack's first article is the newest lead. On a paused clock the four share one scenario time and the read's tie-break
  picks the lead; all four are calm. The other 10 are scheduled one per scenario hour: item 5 at +1 h through item
  14 at +10 h. A steady trickle of everyday news through a session's lulls, not a block. "Now" is the funnel's own
  reading: the live exercise clock, else the stored scenario instant, else the instant an unstarted clock will start at
  (`ColdClockStart`, the platform's one rule). Staff can unschedule or move any of them.
- **Town name.** Bodies name the town only as "in / around / across {{town}}". The token becomes the portal's
  `cityName` (HTML-encoded) when set, otherwise "town" ("across town"). `Exercise.WorldName` is not used: the portal
  masthead does not use it either. Headlines and deks carry no place name.
- **One article at a time; a stopped seed resumes (cold review C1).** Each article is created and then published or
  scheduled before the next starts (the four lead articles first, in reverse pack order, then the rest). Once writing
  starts the funnel runs without the request's cancellation token, so a planner leaving Portal setup cannot cut a seed in
  half. If a seed still stops, at most the article in hand is left as a draft, and the next call finishes it and counts
  it as `created` (and `published` or `scheduled`). **"Untouched" draft**, the only kind a re-seed resumes: our
  `externalSource`, status `draft`, `Version == 1` (the version `CreateDraftAsync` writes; every later funnel change
  bumps it: edit, schedule, unschedule, feature change, a failed scheduled publish), not soft-deleted, and no scheduled,
  published or retracted stamp and no `LastError`. A draft a controller edited or unscheduled is never republished
  (`FillerSeedEndpointsTests.AReSeed_NeverRepublishesADraftAControllerEdited_OrUnscheduled`). A stranded draft is
  re-checked just before it is finished, so an edit made while earlier articles were processed is respected. Residual:
  an edit landing in the milliseconds between that re-check and the publish or schedule would go out; the funnel's
  publish takes no expected version, and adding one is a funnel change.
- **Idempotent and concurrent-safe.** A ref already claimed in the exercise (live, edited, retracted or soft-deleted;
  F01's unique index covers soft-deleted rows) is a skip and is never touched. Two calls at once (two planners, or a user
  who leaves Portal setup and comes back mid-request) never duplicate and never fail: the funnel answers a lost
  unique-index race as a result, not an exception, and the seed then sees the ref claimed and counts a skip. Any other
  lost race (a lock victim) is retried up to 3 times. If a concurrent call finishes an article this call created or
  resumed, this call counts it as skipped, so each article is counted as created exactly once across the calls.
- **Staff audit.** The command is staff-only, and every article it creates carries the staff human's provenance
  (`origin`, `actingHumanId`). Every publish emits the funnel's `content_published` and every schedule its
  `content_scheduled`, each with the `system` actor and the staff `actingHumanId`, in the same save as the change. The
  server also logs one information line per seed (exercise, staff id, counts). There is no separate summary event:
  adding one needs a new FC-6b event type (channels vocabulary + the frontend mirror), which is outside this story.
- **Review checklist (v1, done by hand).** All 14 articles are invented: people and business names are made up,
  places are generic ("the walking trail", "the recreation center"), no brands, trademarks or real places, no URLs or
  links, no crisis vocabulary (including "shelter", which reads as an emergency shelter in an EM exercise: the pet story
  says "adoption center"). The automated half of the checklist is `FillerPackTests`.
- **Season-neutral.** No season, holiday or weather-of-the-year wording ("winter reading challenge", "spring plots",
  "end of the summer" were rewritten before v1 shipped), so the pack fits an exercise in any month. Pinned by
  `FillerPackTests.ThePack_IsSeasonNeutral_SoItFitsAnExerciseAtAnyTimeOfYear`.
- **Versioning.** A ref is never renamed or reused inside v1. A changed set of articles is `filler-pack.v2.json` with
  `externalSource: pulse-filler-v2`.
- **Route sweeps.** `POST /api/portal/filler/seed` has a `RoleMatrixTests` row (`PlannerOrController`) and joins
  `ParticipantWriteRouteCoverageTests.NotParticipantWritePrefixes` as `/api/portal/filler` (a staff write). The org-scope
  sweep needs no entry: an org session has no exercise scope, so the staff filter answers `401`.
- **For the product owner.** In Staged the scenario clock has usually not started, so the 10 scheduled times count from
  the moment of the seed. If StartEx is hours or days later, those items are already due when the clock starts and
  publish together at go-live, stamped at their own earlier scheduled times, so they read as earlier news and sort below
  live content. Seeding close to StartEx (or after it) gives the intended hourly trickle.
- **Product owner decision (2026-12-26).** Accepted for January: seed near go-live (the Portal setup help text and the
  planner and controller guides say so). The per-story `content_published` / `content_scheduled` log is the audit (no
  summary event). The narrow edit race (the residual under "One article at a time") stays.
