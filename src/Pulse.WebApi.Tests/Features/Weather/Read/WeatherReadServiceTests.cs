namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Features.Weather.Read;
using Xunit;

/// <summary>
/// Weather story 03 (#754): <see cref="WeatherReadService"/> over the in-memory store with the REAL central filters, the REAL
/// weather kind descriptors and the foundation projector (no Docker). Resolution at scenario time, zone selection, isolation
/// (fail closed, cross-exercise = not found), the XC-002 projection with planted staff values, and the widget summary.
/// </summary>
public sealed class WeatherReadServiceTests : IDisposable
{
    private const string Forecast = ChannelVocabulary.KindForecast;
    private const string Product = ChannelVocabulary.KindWeatherProduct;

    private static readonly DateTimeOffset T0 = WeatherReadRows.T0;

    private readonly WeatherReadHarness _harness = new();

    public void Dispose() => _harness.Dispose();

    // ---- zone selection ------------------------------------------------------------------------------

    [Fact]
    public async Task Site_WithoutAZone_UsesTheDefaultZone_AndListsEveryLiveZone()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", sortOrder: 1);
        _harness.AddZone(exercise, "south", sortOrder: 2, isDefault: true);
        _harness.AddZone(exercise, "retired", sortOrder: 3, deleted: true);

        var site = await OkSiteAsync(exercise, zone: null);

        site.Zone.Slug.Should().Be("south", "the flagged default is the initial selection");
        site.Zones.Select(z => z.Slug).Should().Equal(["north", "south"], "live zones in display order; a deleted zone is not offered");
        site.Zones.Should().ContainSingle(z => z.IsDefault);
        (await OkSiteAsync(exercise, zone: "  ")).Zone.Slug.Should().Be("south", "a blank zone is the default");
        (await OkSiteAsync(exercise, zone: "north")).Zone.Slug.Should().Be("north");
    }

    [Theory]
    [InlineData("nowhere")]
    [InlineData("retired")]
    [InlineData("NORTH")]
    [InlineData("../north")]
    public async Task AnUnknownOrDeletedZone_IsNotFound_OnBothReads(string zone)
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "retired", sortOrder: 2, deleted: true);

        (await _harness.Service(exercise, T0).GetSiteAsync(zone)).Outcome.Should().Be(ContentReadOutcome.NotFound);
        (await _harness.Service(exercise, T0).GetSummaryAsync(zone)).Outcome.Should().Be(ContentReadOutcome.NotFound);
    }

    [Fact]
    public async Task AnExerciseWithNoZone_IsNotFound()
    {
        var exercise = _harness.NewExercise();
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 60), "forecast-1", T0.AddHours(-1));

        (await _harness.Service(exercise, T0).GetSiteAsync(null)).Outcome.Should().Be(ContentReadOutcome.NotFound);
        (await _harness.Service(exercise, T0).GetSummaryAsync(null)).Outcome.Should().Be(ContentReadOutcome.NotFound);
    }

    // ---- isolation -----------------------------------------------------------------------------------

    [Fact]
    public async Task AnUnresolvedScope_FailsClosed_NeverAnEmpty200()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);

        foreach (var scope in new Guid?[] { null, Guid.Empty })
        {
            (await _harness.Service(scope, T0).GetSiteAsync(null)).Outcome.Should().Be(ContentReadOutcome.ScopeUnresolved);
            (await _harness.Service(scope, T0).GetSummaryAsync("north")).Outcome.Should().Be(ContentReadOutcome.ScopeUnresolved);
        }
    }

    [Fact]
    public async Task ExerciseB_NeverSeesExerciseAsZonesForecastsOrProducts_AndAsZoneIsJustUnknown()
    {
        var a = _harness.NewExercise();
        var b = _harness.NewExercise();
        _harness.AddZone(a, "a-only", isDefault: true);
        _harness.AddZone(a, "shared", sortOrder: 2);
        _harness.AddZone(b, "shared", isDefault: true);
        _harness.AddItem(a, Forecast, WeatherReadRows.Forecast("shared", 11), "a-forecast", T0.AddMinutes(-5));
        _harness.AddItem(a, Product, WeatherReadRows.Product("warning", ["shared"], T0.AddHours(-1), T0.AddHours(1)), "a-warning", T0.AddMinutes(-5));
        _harness.AddItem(b, Forecast, WeatherReadRows.Forecast("shared", 22), "b-forecast", T0.AddHours(-2));

        var unknown = await _harness.Service(b, T0).GetSiteAsync("never-existed");
        var crossExercise = await _harness.Service(b, T0).GetSiteAsync("a-only");
        crossExercise.Should().Be(unknown, "another exercise's zone answers exactly like a zone that never existed");
        crossExercise.Outcome.Should().Be(ContentReadOutcome.NotFound);

        var site = await OkSiteAsync(b, "shared");
        site.Zones.Should().ContainSingle().Which.Slug.Should().Be("shared");
        site.Conditions!.TempF.Should().Be(22, "B's own forecast, never A's newer one for the same slug");
        site.Products.Should().BeEmpty("A's warning names a zone slug B also has, but it is A's");
        WeatherReadRows.Wire(site).Should().NotContain("a-forecast").And.NotContain("a-warning");

        var summary = (await _harness.Service(b, T0).GetSummaryAsync("shared")).Value!;
        summary.ActiveAlertCount.Should().Be(0);
        summary.Top.Should().BeNull();
    }

    // ---- resolution at scenario time -----------------------------------------------------------------

    [Fact]
    public async Task OnlyPublishedForecastsCount_AndARetractedNewestFallsBackToThePrevious()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 50), "published-old", T0.AddHours(-3));
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 61), "retracted", T0.AddHours(-1), ChannelVocabulary.StatusRetracted);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 62), "draft", T0.AddMinutes(-50), ChannelVocabulary.StatusDraft);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 63), "scheduled", T0.AddMinutes(-40), ChannelVocabulary.StatusScheduled);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 64), "deleted", T0.AddMinutes(-30), deleted: true);

        var site = await OkSiteAsync(exercise, "north");

        site.Conditions!.TempF.Should().Be(50, "every newer forecast is retracted, draft, scheduled or deleted");
        site.Forecast!.Permalink.Should().Be("/weather/weather-desk/published-old");
        site.Forecast.IssuedScenarioTime.Should().Be(T0.AddHours(-3).ToString("O", System.Globalization.CultureInfo.InvariantCulture));
    }

    [Fact]
    public async Task ForecastEvolution_ShowsT1BetweenThem_AndT2After_NeverABlend()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        var t1 = T0;
        var t2 = T0.AddHours(2);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 60, discussion: "First outlook."), "forecast-t1", t1);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 80, discussion: "Revised outlook."), "forecast-t2", t2);

        var before = await OkSiteAtAsync(exercise, "north", now: t1.AddMinutes(-1));
        var between = await OkSiteAtAsync(exercise, "north", now: t1.AddHours(1));
        var atT2 = await OkSiteAtAsync(exercise, "north", now: t2);

        before.Forecast.Should().BeNull("nothing is published at or before now yet");
        before.Conditions.Should().BeNull();
        between.Conditions!.TempF.Should().Be(60);
        between.Forecast!.Discussion.Should().Be("First outlook.");
        between.Forecast.Periods.Should().ContainSingle().Which.TempF.Should().Be(64, "T1's periods, verbatim");
        between.Forecast.Permalink.Should().Be("/weather/weather-desk/forecast-t1");
        atT2.Conditions!.TempF.Should().Be(80);
        atT2.Forecast!.Discussion.Should().Be("Revised outlook.");
        atT2.Forecast.Periods.Should().ContainSingle().Which.TempF.Should().Be(84);
        atT2.Forecast.Permalink.Should().Be("/weather/weather-desk/forecast-t2", "T1 stays reachable at its own permalink");
    }

    [Fact]
    public async Task ABackwardJump_HidesWhatWasPublishedAfterNow_AndAForwardJumpSnapsItBack()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 60), "early", T0.AddHours(-1));
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 90), "late", T0.AddHours(3));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddHours(3), T0.AddHours(4)), "late-warning", T0.AddHours(3));

        var rewound = await OkSiteAtAsync(exercise, "north", now: T0);
        rewound.Conditions!.TempF.Should().Be(60, "the late forecast is after now");
        rewound.Products.Should().BeEmpty("a product published after now is excluded, not shown as pending");
        rewound.NowScenarioTime.Should().Be(T0.ToString("O", System.Globalization.CultureInfo.InvariantCulture));

        var jumped = await OkSiteAtAsync(exercise, "north", now: T0.AddHours(3).AddMinutes(10));
        jumped.Conditions!.TempF.Should().Be(90);
        jumped.Products.Should().ContainSingle().Which.State.Should().Be("active");
    }

    [Fact]
    public async Task AnUnstartedClock_FallsBackToTheStoredScenarioInstant()
    {
        var exercise = _harness.NewExercise(storedScenarioTime: T0);
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 60), "before-stored", T0.AddHours(-1));
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 90), "after-stored", T0.AddHours(1));

        var site = await OkSiteAtAsync(exercise, "north", now: null);

        site.NowScenarioTime.Should().Be(T0.ToString("O", System.Globalization.CultureInfo.InvariantCulture));
        site.Conditions!.TempF.Should().Be(60);
    }

    [Fact]
    public async Task NoKnownScenarioTime_IsUnbounded_AndReportsANullNow()
    {
        var exercise = _harness.NewExercise(storedScenarioTime: null);
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 90), "only", T0.AddDays(30));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("watch", ["north"], T0.AddDays(40), T0.AddDays(41)), "future-watch", T0.AddDays(30));

        var site = await OkSiteAtAsync(exercise, "north", now: null);

        site.NowScenarioTime.Should().BeNull("there is no scenario time to report, and the wall clock is never used (COR-053)");
        site.Conditions!.TempF.Should().Be(90);
        site.Products.Should().ContainSingle().Which.State.Should().Be("active", "time-based states are not decided without a scenario now");
    }

    [Fact]
    public async Task ItemsOfADisabledOrNonWeatherOutlet_NeverAppear()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        var disabled = _harness.AddOutlet(exercise, "old-desk", enabled: false);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 99), "disabled-outlet", T0.AddMinutes(-1), outlet: disabled);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 60), "live-outlet", T0.AddHours(-1));

        (await OkSiteAsync(exercise, "north")).Conditions!.TempF.Should().Be(60);
    }

    // ---- products ------------------------------------------------------------------------------------

    [Fact]
    public async Task Products_AreTheZones_WithServerState_InSiteOrder_AndRetractedOnesNeverAppear()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "south", sortOrder: 2);
        var warning = _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1)), "tornado-warning", T0.AddMinutes(-20));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("watch", ["north", "south"], T0.AddHours(1), T0.AddHours(5)), "storm-watch", T0.AddMinutes(-30));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("advisory", ["north"], T0.AddHours(-6), T0.AddHours(-2)), "fog-advisory", T0.AddHours(-6));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["south"], T0.AddHours(-1), T0.AddHours(1)), "south-warning", T0.AddMinutes(-10));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddHours(-1), T0.AddHours(1)), "retracted-warning", T0.AddMinutes(-5),
            ChannelVocabulary.StatusRetracted);
        _harness.AddItem(
            exercise, Product,
            WeatherReadRows.Product("advisory", ["north"], T0.AddHours(-1), T0.AddHours(1), action: "cancel", supersedesPermalink: "/weather/weather-desk/x"),
            "draft-cancel", T0.AddMinutes(-1), ChannelVocabulary.StatusDraft);

        var site = await OkSiteAsync(exercise, "north");

        site.Products.Select(p => (p.Summary.Slug, p.State)).Should().Equal(
            ("tornado-warning", "active"), ("storm-watch", "pending"), ("fog-advisory", "expired"));
        var first = site.Products[0];
        first.Summary.Permalink.Should().Be("/weather/weather-desk/tornado-warning");
        first.Summary.Headline.Should().Be(warning.Headline);
        first.Summary.State.Should().Be("published");
        first.Summary.Payload["productType"]!.GetValue<string>().Should().Be("warning");
        first.Summary.Payload.Select(p => p.Key).Should().BeEquivalentTo(
            ["productType", "hazard", "action", "supersedesPermalink", "zoneSlugs", "effectiveScenarioTime", "expiresScenarioTime", "ibw", "actions"],
            "the payload is the kind's projection, exactly the WeatherProductProjection keys");
    }

    [Fact]
    public async Task APublishedCancel_CancelsItsTarget_AndARetractedCancelDoesNot()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-30), T0.AddHours(1)), "target-warning", T0.AddMinutes(-30));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("watch", ["north"], T0.AddMinutes(-30), T0.AddHours(1)), "target-watch", T0.AddMinutes(-30));
        _harness.AddItem(
            exercise, Product,
            WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-5), T0.AddMinutes(-4), action: "cancel", supersedesPermalink: "/weather/weather-desk/target-warning"),
            "cancel-warning", T0.AddMinutes(-5));
        _harness.AddItem(
            exercise, Product,
            WeatherReadRows.Product("watch", ["north"], T0.AddMinutes(-5), T0.AddMinutes(-4), action: "cancel", supersedesPermalink: "/weather/weather-desk/target-watch"),
            "cancel-watch", T0.AddMinutes(-5), ChannelVocabulary.StatusRetracted);

        var states = (await OkSiteAsync(exercise, "north")).Products.ToDictionary(p => p.Summary.Slug, p => p.State);

        states["target-warning"].Should().Be("cancelled");
        states["target-watch"].Should().Be("active", "its cancel was retracted, so it never reaches the visible set");
        states.Should().NotContainKey("cancel-watch");
    }

    // ---- XC-002 / COR-053 ----------------------------------------------------------------------------

    [Fact]
    public async Task NoStaffOnlyValue_DeliveryBlock_OrWallClock_ReachesEitherWireShape()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 60), "forecast", T0.AddHours(-1));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1)), "warning", T0.AddMinutes(-20));
        _harness.AddItem(
            exercise, Product,
            WeatherReadRows.Product("watch", ["north"], T0.AddHours(-1), T0.AddHours(1), action: "update", supersedesPermalink: "/weather/weather-desk/warning"),
            "watch-update", T0.AddMinutes(-10));

        var site = WeatherReadRows.Wire(await OkSiteAsync(exercise, "north"));
        var summary = WeatherReadRows.Wire((await _harness.Service(exercise, T0).GetSummaryAsync(null)).Value!);

        foreach (var wire in new[] { site, summary })
        {
            wire.Should().NotContain(WeatherReadRows.Sentinel, "no staff-only column, delivery text or unknown payload key is projected");
            wire.Should().NotContain("2031-01-07", "no wall-clock instant reaches a participant (COR-053)");
            using var document = JsonDocument.Parse(wire);
            AllKeys(document.RootElement).Should().NotIntersectWith(
                ["delivery", "raiseAlert", "post", "supersedesContentId", "origin", "actingHumanId", "createdWallClock", "publishedWallClock",
                 "injectId", "exerciseId", "externalRef", "publishOptionsJson", "lastError", "featuredRank", "version", "bodyHtml"]);
        }

        using var siteDocument = JsonDocument.Parse(site);
        siteDocument.RootElement.GetProperty("products").EnumerateArray()
            .Select(p => p.GetProperty("summary").GetProperty("state").GetString())
            .Should().OnlyContain(state => state == "published", "no draft/scheduled/retracted state on a participant row");
    }

    [Fact]
    public async Task AReadWritesNothing_AndEmitsNoTelemetry()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 60), "forecast", T0.AddHours(-1));

        await OkSiteAsync(exercise, "north");
        await _harness.Service(exercise, T0).GetSummaryAsync("north");

        _harness.TelemetryCount(exercise).Should().Be(0, "views are client-reported (F15); a GET emits nothing");
    }

    // ---- widget summary ------------------------------------------------------------------------------

    [Fact]
    public async Task Summary_CountsActiveAndPendingProducts_AndTopIsTheMostSevere_ActiveFirst_WithTheStoredHeadlineVerbatim()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "south", sortOrder: 2);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 66), "forecast", T0.AddHours(-1));
        const string Headline = "Tornado WARNING for northern Kestrel County until 3:15 PM CST...TAKE COVER";
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1)), "tornado-warning", T0.AddMinutes(-20),
            headline: Headline);
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("watch", ["north"], T0.AddHours(-2), T0.AddHours(3)), "storm-watch", T0.AddMinutes(-5));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2)), "pending-warning", T0.AddMinutes(-1));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["south"], T0.AddHours(-1), T0.AddHours(2)), "south-warning", T0.AddMinutes(-1));

        var summary = (await _harness.Service(exercise, T0).GetSummaryAsync(null)).Value!;

        summary.Zone.Slug.Should().Be("north");
        summary.Zone.Name.Should().Be("Zone north");
        summary.Conditions!.TempF.Should().Be(66);
        summary.ActiveWarningCount.Should().Be(2, "the pending warning counts (Tom sign-off 2026-12-22); the other zone's does not");
        summary.ActiveAlertCount.Should().Be(3);
        summary.Top!.Headline.Should().Be(Headline, "the stored headline, verbatim (D4-010)");
        summary.Top.ProductType.Should().Be("warning");
        summary.Top.Permalink.Should().Be(
            "/weather/weather-desk/tornado-warning", "active outranks the newer pending warning of the same severity");
        summary.Top.State.Should().Be("active");

        var south = (await _harness.Service(exercise, T0).GetSummaryAsync("south")).Value!;
        south.Conditions.Should().BeNull("south has no forecast");
        south.Top!.Permalink.Should().Be("/weather/weather-desk/south-warning");
    }

    [Fact]
    public async Task APendingWarning_RaisesTheAlert_AndIsTheSummaryTop_AndCounted_SoTheTileAndTheBarAgree()
    {
        // Tom sign-off 2026-12-22 (weather-source story 10, #761): the bar raises a pending warning at publish, so the summary
        // must show it, never "No active alerts" while the bar shows the warning.
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("watch", ["north"], T0.AddHours(-2), T0.AddHours(3)), "active-watch", T0.AddHours(-2));
        var pending = _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2)), "pending-warning", T0.AddMinutes(-5),
            headline: "Tornado Warning from 3 PM");

        // The converger raises for a product that is in force (WeatherSiteResolver.IsInForce, which ignores state) and whose
        // DesiredAlert is non-null; the summary listing it as current proves the first, this proves the second.
        var stored = WeatherAlertConverger.Read(pending.PayloadJson);
        stored.Should().NotBeNull("the stored row reads as a product");
        WeatherDeliveryRules.DesiredAlert(stored!, T0).Should().NotBeNull("a pending warning raises the alert bar at publish");

        var summary = (await _harness.Service(exercise, T0).GetSummaryAsync(null)).Value!;

        summary.Top!.Permalink.Should().Be("/weather/weather-desk/pending-warning", "a pending warning outranks an active watch");
        summary.Top.Headline.Should().Be("Tornado Warning from 3 PM");
        summary.Top.State.Should().Be("pending", "so the tile can use the site's pending wording");
        summary.ActiveWarningCount.Should().Be(1);
        summary.ActiveAlertCount.Should().Be(2);
    }

    [Fact]
    public async Task Summary_NeverCountsACancelledProduct_ASupersededProduct_OrACancelNotice_EvenWhilePending()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        const string Desk = "/weather/weather-desk/";
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2)), "cancelled-warning", T0.AddHours(-2));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2), "cancel", Desk + "cancelled-warning"),
            "the-cancel", T0.AddHours(-1));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2)), "updated-warning", T0.AddHours(-2));
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("advisory", ["north"], T0.AddHours(1), T0.AddHours(3), "update", Desk + "updated-warning"),
            "the-update", T0.AddMinutes(-30));

        var summary = (await _harness.Service(exercise, T0).GetSummaryAsync(null)).Value!;

        summary.ActiveWarningCount.Should().Be(0, "the cancelled and the superseded warnings are not in force; the cancel is a notice");
        summary.ActiveAlertCount.Should().Be(1, "only the pending update counts");
        summary.Top!.Permalink.Should().Be(Desk + "the-update");
        summary.Top.State.Should().Be("pending");
    }

    [Fact]
    public async Task Summary_WithNoActiveProduct_HasANullTop()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(
            exercise, Product, WeatherReadRows.Product("watch", ["north"], T0.AddHours(-5), T0.AddHours(-1)), "old-watch", T0.AddHours(-5));

        var summary = (await _harness.Service(exercise, T0).GetSummaryAsync(null)).Value!;

        summary.Top.Should().BeNull();
        summary.ActiveAlertCount.Should().Be(0);
        summary.ActiveWarningCount.Should().Be(0);
    }

    private static System.Collections.Generic.HashSet<string> AllKeys(JsonElement element)
    {
        var keys = new System.Collections.Generic.HashSet<string>(StringComparer.Ordinal);
        Walk(element);
        return keys;

        void Walk(JsonElement node)
        {
            if (node.ValueKind == JsonValueKind.Object)
            {
                foreach (var property in node.EnumerateObject())
                {
                    keys.Add(property.Name);
                    Walk(property.Value);
                }
            }
            else if (node.ValueKind == JsonValueKind.Array)
            {
                foreach (var child in node.EnumerateArray())
                {
                    Walk(child);
                }
            }
        }
    }

    private Task<WeatherSiteDto> OkSiteAsync(Guid exerciseId, string? zone) => OkSiteAtAsync(exerciseId, zone, now: T0);

    /// <summary>The site at scenario <paramref name="now"/> (null = the clock has not started).</summary>
    private async Task<WeatherSiteDto> OkSiteAtAsync(Guid exerciseId, string? zone, DateTimeOffset? now)
    {
        var result = await _harness.Service(exerciseId, now).GetSiteAsync(zone);
        result.Outcome.Should().Be(ContentReadOutcome.Ok);
        return result.Value!;
    }
}
