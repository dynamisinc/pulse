# Story: Weather site read API (site, zone, widget summary)

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Built (backend #905 and frontend #907 merged to main)
**Requirements:** WX-001, WX-002, WX-003, WX-004, WX-021  ·  **Design decisions:** D4-009, D4-010  ·  **Issue:** #754
**Stack:** fullstack (backend + one TS contract file)  ·  **World:** participant (read)  ·  **Wave:** 4  ·  **Effort:** M

## Context
The foundation's generic list/permalink reads (F06) return published items; the Weather Desk site needs a **resolved view at scenario time**: the current forecast and conditions per zone, and which
products are active. This story adds two E6 read endpoints that resolve "what is true now" using the server scenario clock, which is how the timeline **snaps** on a time jump (WX-002) without E6 owning a scheduler.

## Acceptance Criteria
- [ ] **Site endpoint.** `GET /api/weather/site?zone={slug}` (default zone when omitted; unknown zone = 404) returns `{ zone, zones[], nowScenarioTime, conditions, forecast: { issuedScenarioTime, periods[], discussion?, uncertaintyNote?, permalink }, products: [ { summary, state, supersededBy } ] }` *(amended: the payload rides in `summary.payload`, the foundation list row's projected payload; `supersededBy` added, decision D-03-2)*, built through the foundation participant projector and kind `ProjectPayload` (no second projection path), behind `RequireChannelEnabled("weather")`.
- [ ] **Resolution at scenario time.** Given published items, then the "current" forecast per zone is the most recent `forecast` whose `PublishedScenarioTime <= now` and is not retracted; items published with a scenario time **after** `now` (a backward jump) are excluded, so the site always reflects the exercise clock; a retracted forecast falls back to the previous one.
- [ ] **Product state.** Each product carries `state` = pending | active | expired | cancelled computed server-side from `effective`/`expires` against `IExerciseClock` and the supersession chain (same table as the TS `productState` in 01); `products` lists active + pending first (warning before watch before advisory, then newest), then up to 10 expired/cancelled for context, each with `permalink`; retracted products are omitted from `products` (their permalink serves the tombstone) *(amended, decision D-03-6 below)*.
- [ ] **Forecast evolution (WX-003).** Given two forecasts for a zone at scenario times T1 < T2, when `now` is between them the site shows T1's content and after T2 shows T2's; the earlier forecast stays readable at its permalink; the endpoint never blends or interpolates.
- [ ] **Widget summary (WX-021).** `GET /api/weather/summary` returns `{ zone: { slug, name }, conditions, activeWarningCount, activeAlertCount, top: { headline, permalink, productType, state } | null }` for the default zone (or `?zone=`), where `top` is the highest-severity active product and `headline` is the stored string verbatim (D4-010). *(Amended, D-03-12, Tom sign-off 2026-12-22: the counts and `top` include in-force `pending` products as well as `active` ones; `top` ranks active above pending at equal severity and carries `state`, `active` or `pending`.)*
- [ ] **Isolation, scenario time (XC-001/002, COR-053).** The resolved exercise comes only from the host session; no `exerciseId` in URL/body; all instants are `scenarioTime` strings; no origin, acting human, wall clock, draft/scheduled item or `delivery` block appears; cross-exercise data is unreachable; both routes are added to the F20 isolation suite.
- [ ] **Burst-safe.** The endpoints are single bounded queries (≤ 3 per call, served by the existing index `(ExerciseId, ChannelId, Status, PublishedScenarioTime)`; no migration), safe to refetch on every `ContentPublished` for the weather channel *(amended: the query count is bounded but is 4 for the summary and 6 for the site; see "Bounds and cost" below)*.

## Out of Scope
Computing real meteorology, interpolating forecasts, per-user zone preference persistence (client-side only), the portal widget layout (E3; story 10 ships the tile + hook). Alert history (F10).

## Technical Notes
`src/Pulse.WebApi/Features/Weather/Read/**` (service, endpoints, DTO records under `Features/Weather/Contracts` additions are *new files* here, not edits to 01's). Reuse `IExerciseClock`, the F06 projector, `IWeatherZoneCatalog`. The TS mirror of these DTOs (types, guards, fixtures) is this story's one frontend file set, `features/weather/contract/site.ts` + `site.fixtures.ts` + `zones.ts` and the shared `features/weather/hooks/useZones.ts` (read hook over `GET /api/weather/zones`; additive to 01's folder, new files only), so 08/10 build on mock fixtures behind the axios client until the route is live.

## Dependencies
01, 02, F06 (projector, read services), F08 (gate), F04 (published data). Can run with 04, 05, 06, F15, F16, F17, F18.

## Tests (backend)
Backend half built in `src/Pulse.WebApi/Features/Weather/Read/**`; the TS mirror (`site.ts`, fixtures, `useZones`) is the frontend half. `[RequiresDockerFact]` = real SQL, runs in CI.
- AC-1 Site endpoint: `WeatherReadServiceTests.Site_WithoutAZone_UsesTheDefaultZone_AndListsEveryLiveZone`, `.AnUnknownOrDeletedZone_IsNotFound_OnBothReads`, `.AnExerciseWithNoZone_IsNotFound`, `.Products_AreTheZones_WithServerState_InSiteOrder_AndRetractedOnesNeverAppear`; `WeatherReadSqlTests.BothRoutes_Answer200_WithTheFrozenKeySets_AndNoStaffOnlyValue`; `WeatherCompositionRootWiringTests.ProgramCs_MapsEveryReadRoute_ExactlyOnce`, `.AnAnonymousCallToAReadRoute_IsRefused_NeverA404`, `.ProgramCs_ResolvesTheSiteReadService_Scoped`; `WeatherSiteContractParityTests.*` (`siteShapes` in `weatherContract.json`).
- AC-2 Resolution at scenario time: `WeatherReadServiceTests.OnlyPublishedForecastsCount_AndARetractedNewestFallsBackToThePrevious`, `.ABackwardJump_HidesWhatWasPublishedAfterNow_AndAForwardJumpSnapsItBack`, `.AnUnstartedClock_FallsBackToTheStoredScenarioInstant`, `.NoKnownScenarioTime_IsUnbounded_AndReportsANullNow`, `.ItemsOfADisabledOrNonWeatherOutlet_NeverAppear`; `WeatherReadSqlTests.ATimeJump_SnapsTheSite_OnTheNextRead_WithoutAnyWrite`.
- AC-3 Product state: `WeatherSiteResolverTests.ProductStates_FollowTheStory01Table_AgainstScenarioNow`, `.AVisibleCancel_CancelsItsTarget_ByPermalink_WhateverTheTime_AndWhateverZoneItNames`, `.AnUnknownScenarioNow_DecidesNoTimeBasedState`, `.SiteOrder_ListsActiveAndPending_BySeverityThenNewest_ThenAtMostTenHistoric_NewestFirst`, `.ForZone_KeepsOnlyProductsNamingTheZone`; `WeatherReadServiceTests.APublishedCancel_CancelsItsTarget_AndARetractedCancelDoesNot`.
- AC-4 Forecast evolution: `WeatherReadServiceTests.ForecastEvolution_ShowsT1BetweenThem_AndT2After_NeverABlend`; `WeatherSiteResolverTests.CurrentForecast_IsTheNewestForTheZone_NeverAnotherZones_AndNeverABlend`.
- AC-5 Widget summary: `WeatherReadServiceTests.Summary_CountsActiveAndPendingProducts_AndTopIsTheMostSevere_ActiveFirst_WithTheStoredHeadlineVerbatim`, `.APendingWarning_RaisesTheAlert_AndIsTheSummaryTop_AndCounted_SoTheTileAndTheBarAgree`, `.Summary_NeverCountsACancelledProduct_ASupersededProduct_OrACancelNotice_EvenWhilePending`, `.Summary_WithNoActiveProduct_HasANullTop`; `WeatherSiteResolverTests.Top_IsTheMostSevereCurrentProduct_AndAPendingWarningOutranksAnActiveWatch`, `.Top_AtEqualSeverity_RanksActiveAbovePending_EvenWhenThePendingOneIsNewer`, `.Top_NeverPicksACancelledProduct_ASupersededProduct_OrACancelNotice` (D-03-12).
- AC-6 Isolation, scenario time: `WeatherReadServiceTests.AnUnresolvedScope_FailsClosed_NeverAnEmpty200`, `.ExerciseB_NeverSeesExerciseAsZonesForecastsOrProducts_AndAsZoneIsJustUnknown`, `.NoStaffOnlyValue_DeliveryBlock_OrWallClock_ReachesEitherWireShape`, `.AReadWritesNothing_AndEmitsNoTelemetry`; `WeatherReadSqlTests.AnUnknownZone_AnotherExercisesZone_ADisabledChannel_AndNoScope_AreTheSameBare404`; `WeatherSiteResolverTests.AProjectionThatDoesNotRead_IsDropped_FailClosed`. The F20 conformance kit does not exist yet; story 14 registers both routes with it.
- AC-7 Burst-safe: `WeatherReadSqlTests.TheService_IsABoundedNumberOfQueries_WhateverTheItemCount`.

## Decisions (confirmed by the product owner, 2026-12-16)
All nine product decisions below (D-03-1, 2, 3, 4, 6, 7, 8, 9, 10) were confirmed as written. D-03-5 and D-03-11 are engineering rules and needed no answer.
- **D-03-1 A `cancel` product is a notice, never a hazard in effect.** It is excluded from `activeWarningCount`, `activeAlertCount` and `top`, and on the site it is listed in the historic group (with the expired, cancelled and superseded items, same cap of 10). Its `state` stays in the story 01 vocabulary and is the value the TS `productState` gives the same item: time-based (`pending` / `active` / `expired`), or `cancelled` only if another cancel names it. Its target's `state` is `cancelled`. Design docs: `D4-press-weather.md`, `D4-press-weather/STORY-UPDATES.md` and the Wire Room + Weather Desk mockup say nothing about how a weather cancellation is shown (their only "cancel" is the press embargo cancel, D4-002). The weather stories do: story 04 ("a `cancel` product clears the superseded alert and raises none"), story 07 (a CANCELLED state banner) and story 09 ("Cancels {headline}" links). This decision follows story 04, so the widget and the alert bar agree.
- **D-03-2 Supersession follows the alert bar.** A product named in `supersedesPermalink` by a later PUBLISHED, in-scope `update`, `upgrade` or `cancel` is not current: it is excluded from both counts and from `top`, and listed in the historic group. The site row carries `supersededBy: { permalink, action } | null` (the newest such superseder; never a retracted one, never another exercise's). `state` keeps the story 01 vocabulary: `cancelled` for a cancel, otherwise time-based. Chains: A updated by B, upgraded by C: A and B superseded, C current. A retracted superseder un-supersedes its target. A superseder published after the scenario now (a backward jump) supersedes nothing yet.
- **D-03-3 Unknown scenario now.** When the clock has never started and the exercise stores no scenario instant, `nowScenarioTime` is `null`, nothing is hidden as "after now", and states are not time-based (`cancelled`, else `active`). The wall clock is never used (COR-053).
- **D-03-4 Backward jump (implementation.md Q3).** The site hides items published after the scenario now; their permalinks still serve them, and the alert bar keeps entries they raised.
- **D-03-5 Instants on the wire come in two formats, both valid ISO 8601:** server-stamped instants (`nowScenarioTime`, `issuedScenarioTime`, `publishedScenarioTime`) use .NET's round-trip format with seven fractional digits and the exercise offset (`2026-12-02T08:40:00.0000000-06:00`); authored payload instants (`effectiveScenarioTime`, `expiresScenarioTime`, `observedScenarioTime`) are stored as authored (`2026-12-02T14:20:00Z`). Clients must compare them as instants, never as strings.
- **D-03-6 Retracted products are omitted from `products`.** A tombstone row in a list tells the reader nothing; the permalink already serves the XC-010 tombstone.
- **D-03-7 Zone filter, no zones.** `products` holds only products naming the selected zone (supersession is resolved across all zones first). An exercise with no zone answers 404 like an unknown zone.
- **D-03-8 Supersession is whole-product (cold review M-2a).** An `update` or `cancel` naming only `south` retires a `[north, south]` warning everywhere, because the product is one item and its permalink page shows one state; a partial-area change is authored as a new product for the remaining area. Consequence: a forecaster who updates a two-zone warning for one zone removes it from the other zone's alerts until a new product is issued there.
- **D-03-9 Product type is not compared (M-2b).** An upgrade changes type by definition, and an `update` to an advisory retires a warning. Consequence: an update of a warning that is authored as an advisory downgrades the zone from one active warning to one active advisory.
- **D-03-10 A superseder's own expiry does not undo its supersession (M-2c).** The replacement replaced the target, and the replacement's times govern. Consequence: a watch valid until 6 PM that was updated by a product expiring at 3 PM stops showing at 3 PM.
- **D-03-11 A superseder must be newer than its target (cold review M-1).** It counts only when it sorts strictly before its target in this order: publish instant (newest first), then creation instant (later-authored first), then slug (ordinal string comparison), then id (`Guid.CompareTo`: deterministic in memory, neither an ordinal string comparison of the id nor SQL Server's `uniqueidentifier` order). The order is total over distinct items, so two items can never retire each other. A cycle, a self-link, or a link from an older item to a newer one retires nothing. Consequence: in an authored 2-cycle the newer item stays in force and the older one is retired.
- **D-03-12 The summary counts pending products (Tom sign-off 2026-12-22, weather-source story 10, #761).** `activeWarningCount`, `activeAlertCount` and `top` use the site's current-group rule: in force and `active` **or `pending`** (effective later than now). Reason: a pending warning already raises the alert bar at publish (the converger raises for any in-force product, whatever its state) and the site lists it in its current group as pending, so a summary counting only `active` products showed "No active alerts" on the tile while the bar showed the warning. `top` is ordered most severe first (warning, watch, advisory), then `active` before `pending`, then newest (`NewestFirst`): a pending warning outranks an active watch, and an active warning outranks a newer pending warning. `top.state` (`active` | `pending`, additive) lets the tile use the site's pending wording. The wire names keep "active". Cancelled, superseded and cancel-notice products are still never counted (D-03-1, D-03-2).
- **Raw SQL: resolved (raw-SQL exemption, product-owner decision 2026-12-15).** The H-2 / M-3 reads use composable `FromSql` (`JSON_VALUE` over `PayloadJson`), because EF Core 10 has no LINQ `JSON_VALUE`. Each call carries `// raw-sql-exempt(ExerciseFilteredComposable): ...` and is pinned in the `RawSqlExemptions` inventory (3 calls in `WeatherCandidateQueries.cs`) that both raw-SQL sweeps enforce. `WeatherRawSqlFilterGuardTests` checks with `ToQueryString()` that each query keeps the central exercise and soft-delete filter and that its values are parameters.

## Rules the client mirrors (frontend half of 03, and story 08)
The client holds only the selected zone's list and recomputes time-based state from `scenarioNow`. It must:
1. Treat `supersededBy != null` as **sticky**: the product is never in force, whatever its time-based state (the superseder may be in another zone or outside the list, so the client cannot rediscover it).
2. Treat `state == "cancelled"` as **sticky**. It never recomputes it from the window.
3. Treat a product whose `summary.payload.action == "cancel"` as a notice: never counted, never current.
4. Otherwise recompute `pending` / `active` / `expired` from `effectiveScenarioTime` / `expiresScenarioTime` against `scenarioNow`, as instants.
5. Never re-derive supersession: the server applies the ordering rule (D-03-11), and the client trusts `supersededBy`. The list row does not carry the creation instant the rule needs.
6. **Current group** = in force (rules 1 and 3) and `active` or `pending`, sorted warning, then watch, then advisory, then newest publish instant. **Historic** = everything else, newest first, at most 10. **Counted / `top`** = the current group (in force and `active` or `pending`), `top` most severe, then `active` before `pending`, then newest (D-03-12, Tom sign-off 2026-12-22).

## Bounds and cost (review H-2, M-4)
- **In-force products are never bounded.** Step 1 loads every product whose stored expiry is after now (an instant comparison: SQL Server `TRY_CONVERT(datetimeoffset, JSON_VALUE(...))`) or whose expiry cannot be read (kept: fail safe). The exact rule is re-applied in memory on every provider.
- **Superseders: only those of a loaded product, all of them (cold review M-3).** Step 3 loads every published, at-or-before-now product whose stored `supersedesPermalink` is the permalink of a product loaded by step 1 or step 2 (history). The permalinks travel as one JSON-array parameter (`OPENJSON`), compared binary (`Latin1_General_100_BIN2`), which is exactly the in-memory ordinal rule. The SQL is a safe superset, re-checked by `IsSupersederOf`. There is no count bound on this step, so a product that can be shown or counted always has every superseder present. Superseders loaded only by this step retire; they are never listed or counted. Chains still resolve: each superseder names exactly one target, and only a listed product's own supersession is displayed.
- **A zone's forecasts are read alone** (SQL `JSON_VALUE($.zoneSlug) = zone`), newest 5 (`ForecastProbe`). Other zones' forecasts and products cannot starve it. At the bound, 5 newer unreadable forecasts for the zone mean no forecast is shown. The funnel cannot write an unreadable forecast.
- **History is the only count window:** the site reads the newest 100 products (`MaxRecentProducts`) for the historic group's context. At the bound, older expired items drop off. Nothing in force and no superseder depends on it.
- **Queries:** summary 4 (zones, products, superseders, zone forecasts); site 6 (plus history and the projector's media-row read); the superseder step is skipped when nothing is loaded, plus 1 asset read when a listed product has media, plus 1 exercise-row read when the clock has not started. The channel gate's own query is extra.
- **Parses:** each loaded row's payload is parsed and projected once (the shared `ParticipantPayloadProjection`). Listed site rows (the current group plus at most 10) are projected a second time by the foundation projector for `summary.payload`. Worst case per summary: U (products in force) + the superseders naming them + 5 forecasts. Per site: U + up to 100 recent + the superseders naming those + 5. Over a 3 to 5 day exercise with hourly updates in 12 zones, that is roughly U + about 1 superseder per listed product, so a few hundred rows on the site rather than every superseder ever published (previously estimated at 900 to 1,500).
- **Next lever:** no cache this pass (the story asks for none). If load testing shows the read is hot, add a per-exercise memo keyed on the latest weather publish/revise/retract and the scenario minute.
- **Pinned by:** `WeatherReadBoundsTests.*` (both bounds, the instant comparison), `WeatherReadOrderingTests.AtTheHistoryBound_AnInForceProductsOldExpiredSuperseder_IsStillLoaded_SoItIsNeverCurrent`, `.TheSupersederRowRule_KeepsOnlySupersedersOfALoadedPermalink`, `WeatherReadSqlTests.TheRawSqlReads_NeverReachAnotherExercise_WithTheSameSlugsAndPermalinks_AndKeepEveryAuthoredExpiryFormat` (Docker), `WeatherReadSupersessionTests.AnOldInEffectWarning_AndItsZonesForecast_SurviveHundredsOfNewerItemsElsewhere`, `WeatherReadSqlTests.TheSqlJsonFilters_KeepEveryInForceProduct_WithMixedOffsets_AndNeverStarveAZonesForecast` (Docker).
- **Tie-break:** the current forecast at an identical publish instant is the later-authored one (creation instant), then slug (ordinal), then id (`Guid.CompareTo`), ordered in memory. The foundation list orders by publish instant then database id order, which differs between providers.

## Frontend half (TS) — done
- [x] `contract/site.ts` (types + fail-closed guards), `contract/zones.ts` (`WeatherZoneDto` + guard), `contract/site.fixtures.ts` (default zone, second zone, every product case, summary with and without `top`, `nowScenarioTime: null` variant), `services/weatherSiteService.ts`, `hooks/{useZones,useWeatherSite,useWeatherSummary}.ts`, `mocks/weatherSiteMock.ts`.
- Parity (`siteShapes` keys + `$nullable`): `site.test.ts` `site/summary contract parity` (`pins every record...`, `%s key set equals the golden key set`, `the nullable keys equal siteShapes.$nullable...`, `the fixtures carry exactly the golden keys at every wire level`, `no fixture carries a staff-only key`).
- Fixtures pass the guards, cover every case, use both instant formats (D-03-5): `site.test.ts` `site fixtures pass the guards`.
- Guards fail closed (AC-1 shape, D-03-2 `supersededBy`, D-03-3 null now): `site.test.ts` `site guards fail closed`.
- Mock mode (`?zone=`, unknown zone 404): `hooks/weatherReads.test.tsx` `weather mock adapter (mock mode)`.
- 404 vs error vs bad shape: `weatherReads.test.tsx` `service: 404 vs error vs bad shape`, `hooks` (`an unknown zone is not-found`, `a server error and a bad-shape body are error`).
- Isolation (XC-001): `sends only the zone slug: no exercise id...`, `caches per exercise and per zone`.

## Tests (gate-1 folds)
- D-03-1: `WeatherReadSupersessionTests.ACancelNotice_IsNeverCountedOrTop_AndBothItAndItsTargetAreHistoric`.
- D-03-2 / M-1: `.AnUpgrade_RetiresTheWatch_SoTheWidgetCountsWhatTheAlertBarShows`, `.AChain_LeavesOnlyTheLastCurrent`, `.ARetractedOrNotYetPublishedSuperseder_SupersedesNothing`, `.AMultiZoneWarning_CancelledFromTheOtherZone_CarriesItsSupersessionOnItsOwnRow`.
- H-2: `.AnOldInEffectWarning_AndItsZonesForecast_SurviveHundredsOfNewerItemsElsewhere`, `WeatherReadBoundsTests.*`.
- Cold review M-1 / D-03-11: `WeatherReadOrderingTests.ATwoCycle_TheNewerRetiresTheOlder_AndOneWarningStaysInForce`, `.AThreeCycle_OnlyTheLinkFromNewerToOlderCounts`, `.ASelfLink_SupersedesNothing`, `.ASupersederPublishedBeforeItsTarget_RetiresNothing`, `.AtAnIdenticalPublishInstant_TheCreationInstantDecides`.
- Cold review M-2: `.D03_8_AnUpdateNamingOnlyOneZone_RetiresTheWholeMultiZoneProduct`, `.D03_9_TheProductTypeIsNotCompared_AnUpdateToAnAdvisoryRetiresTheWarning`, `.D03_10_AnExpiredSuperseder_StillRetiresItsTarget`.
- Cold review M-5 (Docker): `WeatherReadSqlTests.TheRawSqlReads_NeverReachAnotherExercise_WithTheSameSlugsAndPermalinks_AndKeepEveryAuthoredExpiryFormat`. Low 2: `WeatherReadOrderingTests.AProductWhoseProjectionIsEmpty_IsDropped_AndLoggedOnceByIdAndKindOnly`.
- M-3: `.ADescriptorThatThrowsOnOneRow_DropsThatRow_AndNeverFailsTheRead`. L-1: `.TheProductRow_IsSummaryStateSupersededBy_WithThePayloadInsideTheSummary`. L-2: `.TwoForecastsPublishedAtTheSameInstant_TheLaterAuthoredOneIsCurrent`.
- Contract: `WeatherSiteContractParityTests.TheGoldenNullableKeys_AreExactlyTheNullableProperties` (`siteShapes.$nullable`).

## Wire samples (pinned)
`WeatherReadDocSampleTests.TheStoryDocSamples_HaveTheRealSerializedShape` checks that both samples have the real serialized shape: the same keys in the same order at every level, and the same JSON value kinds. The values are illustrative. The scenario is a watch upgraded to a warning, so the watch is historic with `supersededBy` set. Server-stamped instants serialize in the round-trip format with the exercise offset (`+00:00` here); authored instants are stored as authored.

<!-- sample:site -->
```json
{
  "zone": {
    "slug": "north",
    "name": "Zone north",
    "kind": "county",
    "isDefault": true
  },
  "zones": [
    {
      "slug": "north",
      "name": "Zone north",
      "kind": "county",
      "isDefault": true
    }
  ],
  "nowScenarioTime": "2026-12-02T14:00:00.0000000+00:00",
  "conditions": {
    "tempF": 60,
    "condition": "Partly Cloudy",
    "conditionCode": "partly_cloudy",
    "windMph": 12,
    "windDir": "S",
    "humidityPct": 74,
    "observedScenarioTime": "2026-12-02T10:55:00Z"
  },
  "forecast": {
    "issuedScenarioTime": "2026-12-02T13:00:00.0000000+00:00",
    "periods": [
      {
        "label": "This Afternoon",
        "tempF": 64,
        "hiF": null,
        "loF": null,
        "condition": "Thunderstorms Likely",
        "conditionCode": "thunderstorms",
        "precipPct": 70,
        "windText": "S 15 to 20 mph",
        "detail": "Storms after 1 PM."
      }
    ],
    "discussion": "Storms after 3 PM.",
    "uncertaintyNote": null,
    "permalink": "/weather/weather-desk/am-forecast"
  },
  "products": [
    {
      "summary": {
        "id": "aa0c7d75-885a-405a-ab8f-b5c606a48df7",
        "channelId": "weather",
        "kind": "weather_product",
        "outlet": {
          "id": "5ff6a2de-f991-4d5d-b4b2-174de1646090",
          "channelId": "weather",
          "slug": "weather-desk",
          "name": "The Weather Desk",
          "skinKey": "weather-desk"
        },
        "slug": "ts-warning",
        "permalink": "/weather/weather-desk/ts-warning",
        "state": "published",
        "headline": "Tornado Warning for North",
        "dek": "Dek ts-warning",
        "kicker": null,
        "category": null,
        "hero": null,
        "publishedScenarioTime": "2026-12-02T13:50:00.0000000+00:00",
        "updatedScenarioTime": null,
        "featured": true,
        "payload": {
          "productType": "warning",
          "hazard": "tornado",
          "action": "upgrade",
          "supersedesPermalink": "/weather/weather-desk/ts-watch",
          "zoneSlugs": [
            "north"
          ],
          "effectiveScenarioTime": "2026-12-02T13:50:00.0000000+00:00",
          "expiresScenarioTime": "2026-12-02T15:00:00.0000000+00:00",
          "ibw": {
            "what": "Radar-indicated tornado.",
            "where": "Northern Kestrel County.",
            "when": "Until 3:15 PM.",
            "impacts": "Flying debris will be dangerous."
          },
          "actions": [
            "Take shelter now."
          ]
        }
      },
      "state": "active",
      "supersededBy": null
    },
    {
      "summary": {
        "id": "e7f1d1c4-639a-4571-b3e5-8a3b507b4214",
        "channelId": "weather",
        "kind": "weather_product",
        "outlet": {
          "id": "5ff6a2de-f991-4d5d-b4b2-174de1646090",
          "channelId": "weather",
          "slug": "weather-desk",
          "name": "The Weather Desk",
          "skinKey": "weather-desk"
        },
        "slug": "ts-watch",
        "permalink": "/weather/weather-desk/ts-watch",
        "state": "published",
        "headline": "Headline ts-watch",
        "dek": "Dek ts-watch",
        "kicker": null,
        "category": null,
        "hero": null,
        "publishedScenarioTime": "2026-12-02T13:00:00.0000000+00:00",
        "updatedScenarioTime": null,
        "featured": true,
        "payload": {
          "productType": "watch",
          "hazard": "tornado",
          "action": "new",
          "supersedesPermalink": null,
          "zoneSlugs": [
            "north"
          ],
          "effectiveScenarioTime": "2026-12-02T13:00:00.0000000+00:00",
          "expiresScenarioTime": "2026-12-02T19:00:00.0000000+00:00",
          "ibw": null,
          "actions": [
            "Take shelter now."
          ]
        }
      },
      "state": "active",
      "supersededBy": {
        "permalink": "/weather/weather-desk/ts-warning",
        "action": "upgrade"
      }
    }
  ]
}
```
<!-- sample:summary -->
```json
{
  "zone": {
    "slug": "north",
    "name": "Zone north"
  },
  "conditions": {
    "tempF": 60,
    "condition": "Partly Cloudy",
    "conditionCode": "partly_cloudy",
    "windMph": 12,
    "windDir": "S",
    "humidityPct": 74,
    "observedScenarioTime": "2026-12-02T10:55:00Z"
  },
  "activeWarningCount": 1,
  "activeAlertCount": 1,
  "top": {
    "headline": "Tornado Warning for North",
    "permalink": "/weather/weather-desk/ts-warning",
    "productType": "warning",
    "state": "active"
  }
}
```
