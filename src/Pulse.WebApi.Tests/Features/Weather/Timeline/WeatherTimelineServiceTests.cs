namespace Pulse.WebApi.Tests.Features.Weather.Timeline;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Pulse.WebApi.Tests.Features.Identity.DayWord;
using Pulse.WebApi.Tests.Features.Weather.Read;
using Xunit;

/// <summary>
/// Weather story 05 (#756), the staff timeline read model, runnable without Docker: one in-memory store with the REAL central
/// exercise + soft-delete filter, the REAL weather kind descriptors (the shared projection path) and story 03's REAL
/// resolver. Each test names the acceptance criterion it pins. HTTP, the staff filters and the real-SQL isolation suite are
/// <c>WeatherTimelineEndpointsTests</c>.
/// </summary>
public sealed class WeatherTimelineServiceTests : IDisposable
{
    private const string Product = ChannelVocabulary.KindWeatherProduct;
    private const string Forecast = ChannelVocabulary.KindForecast;

    private static readonly DateTimeOffset T0 = WeatherReadRows.T0;
    private static readonly DateTimeOffset Wall = new(2026, 12, 16, 15, 4, 5, TimeSpan.Zero);

    private readonly WeatherReadHarness _harness = new();

    public void Dispose() => _harness.Dispose();

    // ---- AC-1 Timeline read ----------------------------------------------------------------------------

    [Fact]
    public async Task AC1_ListsEveryWeatherItemOfAnyStatusButSoftDeleted_InScenarioTimeOrder()
    {
        var a = _harness.NewExercise();
        var draft = Seed(a, Product, Watch(), "draft-watch", T0, ChannelVocabulary.StatusDraft);
        var scheduled = Seed(a, Forecast, WeatherReadRows.Forecast("north", 60), "scheduled-forecast", T0.AddHours(2), ChannelVocabulary.StatusScheduled);
        var published = Seed(a, Product, Watch(), "published-watch", T0.AddHours(-1));
        var retracted = Seed(a, Product, Watch(), "retracted-watch", T0.AddMinutes(-30), ChannelVocabulary.StatusRetracted);
        var forecast = Seed(a, Forecast, WeatherReadRows.Forecast("north", 55), "early-forecast", T0.AddHours(-2));
        Seed(a, Product, Watch(), "deleted-watch", T0.AddMinutes(-45), deleted: true);
        _harness.AddItem(a, "article", new JsonObject(), "news-item", T0, configure: item => item.ChannelId = ChannelVocabulary.News);

        var timeline = await TimelineAsync(a, T0);

        timeline.Items.Select(i => i.Id).Should().Equal(
            [forecast.Id.ToString(), published.Id.ToString(), retracted.Id.ToString(), scheduled.Id.ToString(), draft.Id.ToString()],
            "ordered by the scenario time that applies; the untimed draft last; the soft-deleted item and other channels absent");
        timeline.Items.Select(i => i.Status).Should().Equal("published", "published", "retracted", "scheduled", "draft");
        timeline.Items.Select(i => i.ScenarioTime).Should().Equal(
            Iso(T0.AddHours(-2)), Iso(T0.AddHours(-1)), Iso(T0.AddMinutes(-30)), Iso(T0.AddHours(2)), null);
        timeline.Truncated.Should().BeFalse();
    }

    [Fact]
    public async Task AC1_EachItem_CarriesKindTypeHazardZonesHeadlineStateSupersessionAndLastError()
    {
        var a = _harness.NewExercise();
        var watch = Seed(a, Product, Watch(zones: ["north", "south"]), "watch", T0.AddHours(-1), headline: "Tornado Watch for Kestrel County");
        var upgrade = Seed(a, Product, Warning(action: "upgrade", supersedes: watch), "warning", T0.AddMinutes(-10));
        var failed = Seed(a, Forecast, WeatherReadRows.Forecast("south", 61), "failed-forecast", T0.AddHours(1), ChannelVocabulary.StatusDraft,
            configure: item =>
            {
                item.ScheduledScenarioTime = T0.AddHours(1);
                item.LastError = "The weather outlet is disabled.";
            });

        var items = (await TimelineAsync(a, T0)).Items.ToDictionary(i => i.Id);

        var w = items[watch.Id.ToString()];
        w.Kind.Should().Be(Product);
        w.ProductType.Should().Be("watch");
        w.Hazard.Should().Be("tornado");
        w.Action.Should().Be("new");
        w.Zones.Should().Equal("north", "south");
        w.Headline.Should().Be("Tornado Watch for Kestrel County");
        w.State.Should().Be("active", "its own window is open; an upgrade retires it through supersededBy, not state (D-03-2)");
        w.SupersedesContentId.Should().BeNull();
        w.SupersededBy.Should().BeEquivalentTo(new WeatherTimelineSupersededByDto { Id = upgrade.Id.ToString(), Action = "upgrade" });
        w.LastError.Should().BeNull();

        var u = items[upgrade.Id.ToString()];
        u.ProductType.Should().Be("warning");
        u.Action.Should().Be("upgrade");
        u.SupersedesContentId.Should().Be(watch.Id.ToString(), "the stored link, staff-only");
        u.SupersededBy.Should().BeNull();

        var f = items[failed.Id.ToString()];
        f.Kind.Should().Be(Forecast);
        f.ProductType.Should().BeNull();
        f.Hazard.Should().BeNull();
        f.Action.Should().BeNull();
        f.State.Should().BeNull("state is for products");
        f.Zones.Should().Equal("south");
        f.Status.Should().Be("draft");
        f.ScenarioTime.Should().Be(Iso(T0.AddHours(1)), "a failed scheduled publish stays where it was due");
        f.LastError.Should().Be("The weather outlet is disabled.");
    }

    [Fact]
    public async Task AC1_ProductState_IsStory03sRule_PendingActiveExpiredCancelled()
    {
        var a = _harness.NewExercise();
        var pending = Seed(a, Product, Watch(effective: T0.AddHours(1), expires: T0.AddHours(4)), "pending", T0.AddMinutes(-30));
        var active = Seed(a, Product, Watch(), "active", T0.AddMinutes(-20));
        var expired = Seed(a, Product, Watch(effective: T0.AddHours(-5), expires: T0.AddHours(-1)), "expired", T0.AddHours(-5));
        var cancelled = Seed(a, Product, Watch(), "cancelled", T0.AddMinutes(-15));
        var cancel = Seed(a, Product, Watch(action: "cancel", supersedes: cancelled), "cancel", T0.AddMinutes(-5));

        var items = (await TimelineAsync(a, T0)).Items.ToDictionary(i => i.Id);

        items[pending.Id.ToString()].State.Should().Be("pending");
        items[active.Id.ToString()].State.Should().Be("active");
        items[expired.Id.ToString()].State.Should().Be("expired");
        items[cancelled.Id.ToString()].State.Should().Be("cancelled");
        items[cancelled.Id.ToString()].SupersededBy!.Action.Should().Be("cancel");
        items[cancel.Id.ToString()].State.Should().Be("active", "a cancel notice keeps its time-based state (D-03-1)");
    }

    [Fact]
    public async Task AC1_OnlyAPublishedRowCarriesAState_ARetractedWarningInItsWindowAndAScheduledItemPastItsEffectiveAreNull()
    {
        var a = _harness.NewExercise();
        var retracted = Seed(a, Product, Warning(), "retracted-warning", T0.AddMinutes(-30), ChannelVocabulary.StatusRetracted);
        var scheduled = Seed(a, Product, Watch(effective: T0.AddHours(-1), expires: T0.AddHours(4)), "scheduled-watch", T0.AddHours(1),
            ChannelVocabulary.StatusScheduled);
        var draft = Seed(a, Product, Watch(), "draft-watch", T0, ChannelVocabulary.StatusDraft);
        var published = Seed(a, Product, Warning(), "published-warning", T0.AddMinutes(-20));

        var items = (await TimelineAsync(a, T0)).Items.ToDictionary(i => i.Id);

        items[retracted.Id.ToString()].State.Should().BeNull("a retracted warning inside its window is not in force (cold review M-1)");
        items[scheduled.Id.ToString()].State.Should().BeNull("a scheduled item past its effective time has not gone out");
        items[draft.Id.ToString()].State.Should().BeNull();
        items[published.Id.ToString()].State.Should().Be("active", "a published row keeps story 03's state");
    }

    [Fact]
    public async Task AC1_ARetractedSuperseder_SupersedesNothing()
    {
        var a = _harness.NewExercise();
        var watch = Seed(a, Product, Watch(), "watch", T0.AddHours(-1));
        Seed(a, Product, Watch(action: "cancel", supersedes: watch), "retracted-cancel", T0.AddMinutes(-10), ChannelVocabulary.StatusRetracted);

        var item = (await TimelineAsync(a, T0)).Items.Single(i => i.Id == watch.Id.ToString());

        item.State.Should().Be("active");
        item.SupersededBy.Should().BeNull("a retracted superseder un-supersedes its target (D-03-2)");
    }

    [Fact]
    public async Task AC1_NowPair_IsScenarioNowFromTheClock_AndTheServerWallClock()
    {
        var a = _harness.NewExercise(storedScenarioTime: T0.AddDays(-3));

        var timeline = await TimelineAsync(a, T0);

        timeline.NowScenarioTime.Should().Be(Iso(T0), "the live exercise clock wins over the stored instant");
        timeline.NowWallClock.Should().Be(Iso(Wall), "the staff-only wall pair is the server clock");
    }

    [Fact]
    public async Task AC1_NowScenario_FallsBackToTheStoredInstant_AndIsNullWithNeither_NeverTheWallClock()
    {
        var stored = _harness.NewExercise(storedScenarioTime: T0.AddHours(3));
        var none = _harness.NewExercise();
        var item = Seed(none, Product, Watch(effective: T0.AddHours(-5), expires: T0.AddHours(-4)), "old", T0.AddHours(-5));

        (await TimelineAsync(stored, now: null)).NowScenarioTime.Should().Be(Iso(T0.AddHours(3)));
        var unknown = await TimelineAsync(none, now: null);
        unknown.NowScenarioTime.Should().BeNull("COR-053: never the wall clock");
        unknown.Items.Single(i => i.Id == item.Id.ToString()).State.Should().Be("active", "with no known now nothing is time-resolved (D-03-3)");
    }

    [Fact]
    public async Task AC1_ZoneFilter_KeepsItemsNamingTheZone_AfterSupersessionIsResolvedAcrossZones()
    {
        var a = _harness.NewExercise();
        var both = Seed(a, Product, Watch(zones: ["north", "south"]), "both", T0.AddHours(-1));
        Seed(a, Product, Watch(zones: ["south"], action: "cancel", supersedes: both), "south-cancel", T0.AddMinutes(-5));
        var northForecast = Seed(a, Forecast, WeatherReadRows.Forecast("north", 50), "north-forecast", T0.AddMinutes(-30));
        Seed(a, Forecast, WeatherReadRows.Forecast("south", 52), "south-forecast", T0.AddMinutes(-20));

        var north = await TimelineAsync(a, T0, zone: "north");

        north.Items.Select(i => i.Id).Should().Equal(both.Id.ToString(), northForecast.Id.ToString());
        north.Items[0].State.Should().Be("cancelled", "the south-only cancel retires the whole product (D-03-8), even in the north view");
        (await TimelineAsync(a, T0, zone: "harbor-point")).Items.Should().BeEmpty("an unknown zone matches nothing; it reveals nothing");
    }

    [Fact]
    public async Task AC1_WindowFilter_IsInclusiveOnScenarioTime_AndLeavesUntimedDraftsOut()
    {
        var a = _harness.NewExercise();
        Seed(a, Product, Watch(), "early", T0.AddHours(-3));
        var lower = Seed(a, Product, Watch(), "lower-edge", T0.AddHours(-1));
        var upper = Seed(a, Forecast, WeatherReadRows.Forecast("north", 50), "upper-edge", T0.AddHours(1), ChannelVocabulary.StatusScheduled);
        Seed(a, Product, Watch(), "late", T0.AddHours(3), ChannelVocabulary.StatusScheduled);
        Seed(a, Product, Watch(), "untimed", T0, ChannelVocabulary.StatusDraft);

        var window = await TimelineAsync(a, T0, from: Iso(T0.AddHours(-1)), to: "2026-12-02T09:00:00-06:00");

        window.Items.Select(i => i.Id).Should().Equal(lower.Id.ToString(), upper.Id.ToString());
    }

    [Theory]
    [InlineData("Kestrel County", null, null, "zone")]
    [InlineData(null, "2026-12-02T14:00:00", null, "from")]
    [InlineData(null, null, "yesterday", "to")]
    [InlineData(null, "2026-12-02T15:00:00Z", "2026-12-02T14:00:00Z", "from must not be after to")]
    public async Task AC1_AMalformedFilter_IsA400_WithAReadableMessage(string? zone, string? from, string? to, string mentions)
    {
        var a = _harness.NewExercise();

        var result = await Service(a, T0).GetTimelineAsync(zone, from, to);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Invalid);
        result.Errors.Should().ContainSingle().Which.Should().Contain(mentions);
    }

    [Fact]
    public async Task AC1_TheReadIsBounded_KeepingTheNewestCreated_AndSaysSo()
    {
        var a = _harness.NewExercise();
        using (var db = _harness.Db(a))
        {
            var outletId = db.Outlets.Single().Id;
            for (var i = 0; i <= WeatherTimelineService.MaxItems; i++)
            {
                db.ContentItems.Add(WeatherReadRows.Item(
                    a, outletId, Forecast, WeatherReadRows.Forecast("north", 50), $"forecast-{i}", T0.AddMinutes(i)));
            }

            db.SaveChanges();
        }

        var timeline = await TimelineAsync(a, T0.AddDays(1));

        timeline.Truncated.Should().BeTrue();
        timeline.Items.Should().HaveCount(WeatherTimelineService.MaxItems);
        timeline.Items[0].ScenarioTime.Should().Be(Iso(T0.AddMinutes(1)), "the oldest-created item is the one left out");
    }

    [Fact]
    public async Task AC1_AWarningCreatedAtSetup_StaysListedInForce_PastTheCap()
    {
        var a = _harness.NewExercise();
        var warning = Seed(a, Product, Warning(), "setup-warning", T0.AddHours(-1));
        var watch = Seed(a, Product, Watch(), "setup-watch", T0.AddMinutes(-58));
        // An early cancel that has itself expired: older-created than every forecast, so past the cap (Gate 1 H-2).
        Seed(a, Product, Watch(effective: T0.AddMinutes(-56), expires: T0.AddMinutes(-50), action: "cancel", supersedes: watch),
            "early-cancel", T0.AddMinutes(-56));
        using (var db = _harness.Db(a))
        {
            var outletId = db.Outlets.Single().Id;
            for (var i = 0; i <= WeatherTimelineService.MaxItems; i++)
            {
                db.ContentItems.Add(WeatherReadRows.Item(
                    a, outletId, Forecast, WeatherReadRows.Forecast("north", 50), $"forecast-{i}", T0.AddMinutes(-40).AddSeconds(i)));
            }

            db.SaveChanges();
        }

        var timeline = await TimelineAsync(a, T0);

        timeline.Truncated.Should().BeTrue("more than MaxItems forecasts exist");
        timeline.Items.Count(i => i.Kind == Forecast).Should().Be(WeatherTimelineService.MaxItems);
        var listed = timeline.Items.ToDictionary(i => i.Id);
        listed.Should().ContainKey(warning.Id.ToString(), "a product in force is never pushed out by later items");
        listed[warning.Id.ToString()].State.Should().Be("active");
        listed[watch.Id.ToString()].State.Should().Be("cancelled",
            "its cancel is past the cap but is still loaded as a superseder, so the watch is not shown current");
        listed[watch.Id.ToString()].SupersededBy!.Action.Should().Be("cancel");
    }

    [Fact]
    public async Task AC1_ADraftOrScheduledSuperseder_RetiresNothing()
    {
        var a = _harness.NewExercise();
        var watch = Seed(a, Product, Watch(), "watch", T0.AddHours(-1));
        Seed(a, Product, Watch(action: "cancel", supersedes: watch), "draft-cancel", T0.AddMinutes(-10), ChannelVocabulary.StatusDraft);
        Seed(a, Product, Warning(action: "upgrade", supersedes: watch), "scheduled-upgrade", T0.AddMinutes(-5), ChannelVocabulary.StatusScheduled);

        var item = (await TimelineAsync(a, T0)).Items.Single(i => i.Id == watch.Id.ToString());

        item.State.Should().Be("active", "only a published superseder can cancel (D-03-2)");
        item.SupersededBy.Should().BeNull("a draft or scheduled follow-up retires nothing until it is published");
    }

    [Fact]
    public async Task AC1_AnUpdateInADisabledOutlet_RetiresNothing_AndIsFlagged()
    {
        var a = _harness.NewExercise();
        var stormDesk = _harness.AddOutlet(a, "storm-desk", enabled: false);
        var watch = Seed(a, Product, Watch(), "watch", T0.AddHours(-1));
        var cancel = _harness.AddItem(a, Product, Watch(action: "cancel", supersedes: watch), "disabled-cancel", T0.AddMinutes(-10),
            outlet: stormDesk, configure: item => item.LastError = null);

        var items = (await TimelineAsync(a, T0)).Items.ToDictionary(i => i.Id);

        items[watch.Id.ToString()].State.Should().Be("active", "the site does not read a disabled outlet (Gate 1 M-3)");
        items[watch.Id.ToString()].SupersededBy.Should().BeNull();
        items[watch.Id.ToString()].Flags.Should().BeEmpty();
        items[cancel.Id.ToString()].Flags.Should().Equal([WeatherTimelineFlags.DisabledOutlet], "staff see why it retires nothing");
    }

    // ---- AC-2 Manual override is visible ----------------------------------------------------------------

    [Fact]
    public async Task AC2_APublishNowForecast_AmongScheduledItems_IsMarkedManual_AndTheScriptStaysScheduled()
    {
        var a = _harness.NewExercise();
        var first = Seed(a, Forecast, WeatherReadRows.Forecast("north", 50), "scripted-1", T0.AddHours(1), ChannelVocabulary.StatusScheduled);
        var second = Seed(a, Forecast, WeatherReadRows.Forecast("north", 48), "scripted-2", T0.AddHours(2), ChannelVocabulary.StatusScheduled);
        var adHoc = Seed(a, Forecast, WeatherReadRows.Forecast("north", 70), "ad-hoc", T0.AddMinutes(-1), configure: Controller);

        var timeline = await TimelineAsync(a, T0);

        timeline.Items.Select(i => i.Id).Should().Equal(adHoc.Id.ToString(), first.Id.ToString(), second.Id.ToString());
        timeline.Items[0].Flags.Should().Equal(WeatherTimelineFlags.Manual);
        timeline.Items.Skip(1).Should().OnlyContain(i => i.Status == "scheduled" && i.Flags.Count == 0, "the override deletes or reschedules nothing");
        timeline.Items.Skip(1).Select(i => i.ScenarioTime).Should().Equal(Iso(T0.AddHours(1)), Iso(T0.AddHours(2)));
    }

    [Fact]
    public async Task AC2_TheManualMarker_FollowsThePublishPath()
    {
        var a = _harness.NewExercise();
        var byRunner = Seed(a, Forecast, WeatherReadRows.Forecast("north", 50), "by-runner", T0.AddHours(-2),
            configure: item => { Controller(item); item.ScheduledScenarioTime = item.PublishedScenarioTime; });
        var early = Seed(a, Forecast, WeatherReadRows.Forecast("north", 51), "published-early", T0.AddHours(-1),
            configure: item => { Controller(item); item.ScheduledScenarioTime = T0.AddHours(4); });
        var byInject = Seed(a, Forecast, WeatherReadRows.Forecast("north", 52), "by-inject", T0.AddMinutes(-30));
        var retractedAdHoc = Seed(a, Forecast, WeatherReadRows.Forecast("north", 53), "retracted-ad-hoc", T0.AddMinutes(-20),
            ChannelVocabulary.StatusRetracted, configure: Controller);

        var flags = (await TimelineAsync(a, T0)).Items.ToDictionary(i => i.Id, i => i.Flags);

        flags[byRunner.Id.ToString()].Should().BeEmpty("the F05 runner publishes at the item's own scheduled instant");
        flags[early.Id.ToString()].Should().Equal([WeatherTimelineFlags.Manual], "published now, before its schedule");
        flags[byInject.Id.ToString()].Should().BeEmpty("an inject fire is scripted, not an override");
        flags[retractedAdHoc.Id.ToString()].Should().Equal([WeatherTimelineFlags.Manual], "retraction does not rewrite how it went out");
    }

    // ---- AC-4 Time-jump honesty -------------------------------------------------------------------------

    [Fact]
    public async Task AC4_AForwardJumpPastScheduledItems_ShowsThemPublishedAtTheirOwnScheduledTimes()
    {
        var a = _harness.NewExercise();
        // What F05 leaves after a jump from T0 to T0+3h: each due item published with ITS scheduled instant, in order.
        var one = Seed(a, Product, Watch(), "due-1", T0.AddHours(1), configure: AsRunnerPublished);
        var two = Seed(a, Forecast, WeatherReadRows.Forecast("north", 50), "due-2", T0.AddHours(2), configure: AsRunnerPublished);
        var later = Seed(a, Forecast, WeatherReadRows.Forecast("north", 49), "not-due", T0.AddHours(5), ChannelVocabulary.StatusScheduled);

        var timeline = await TimelineAsync(a, T0.AddHours(3));

        timeline.Items.Select(i => (i.Id, i.Status, i.ScenarioTime)).Should().Equal(
            (one.Id.ToString(), "published", Iso(T0.AddHours(1))),
            (two.Id.ToString(), "published", Iso(T0.AddHours(2))),
            (later.Id.ToString(), "scheduled", Iso(T0.AddHours(5))));
        timeline.Items.Should().OnlyContain(i => i.Flags.Count == 0, "neither manual nor ahead of the clock");
    }

    [Fact]
    public async Task AC4_ABackwardJump_FlagsItemsPublishedAfterNow_AheadOfClock_AndTheySupersedeNothingYet()
    {
        var a = _harness.NewExercise();
        var watch = Seed(a, Product, Watch(effective: T0.AddHours(-2), expires: T0.AddHours(6)), "watch", T0.AddHours(-2));
        var upgrade = Seed(a, Product, Warning(action: "upgrade", supersedes: watch), "upgrade", T0.AddHours(1), configure: AsRunnerPublished);
        var before = Seed(a, Forecast, WeatherReadRows.Forecast("north", 50), "before", T0.AddMinutes(-1), configure: AsRunnerPublished);

        // The clock was at T0+2h when the upgrade went out, then rewound to T0.
        var items = (await TimelineAsync(a, T0)).Items.ToDictionary(i => i.Id);

        items[upgrade.Id.ToString()].Flags.Should().Equal(WeatherTimelineFlags.AheadOfClock);
        items[upgrade.Id.ToString()].Status.Should().Be("published", "a backward jump never un-publishes");
        items[before.Id.ToString()].Flags.Should().BeEmpty();
        items[watch.Id.ToString()].SupersededBy.Should().BeNull("a superseder published after now supersedes nothing yet (D-03-2), as on the site");
        items[watch.Id.ToString()].State.Should().Be("active");
    }

    // ---- AC-5 Isolation ---------------------------------------------------------------------------------

    [Fact]
    public async Task AC5_ExerciseB_ReadsNoneOfExerciseAsItems_AndAnUnsetOrEmptyScopeFailsClosed()
    {
        var a = _harness.NewExercise();
        var b = _harness.NewExercise();
        Seed(a, Product, Watch(), "a-watch", T0.AddHours(-1));
        Seed(a, Forecast, WeatherReadRows.Forecast("north", 50), "a-forecast", T0.AddHours(1), ChannelVocabulary.StatusScheduled);
        var bOnly = Seed(b, Product, Watch(), "b-watch", T0.AddHours(-1));

        (await TimelineAsync(b, T0)).Items.Should().ContainSingle().Which.Id.Should().Be(bOnly.Id.ToString());
        (await Service(null, T0).GetTimelineAsync(null, null, null)).Outcome.Should().Be(WeatherTimelineOutcome.Unauthorized);
        (await Service(Guid.Empty, T0).GetTimelineAsync(null, null, null)).Outcome.Should().Be(WeatherTimelineOutcome.Unauthorized);

        using var unscoped = _harness.Db(null);
        unscoped.ContentItems.IgnoreQueryFilters().Count(c => c.ExerciseId == a).Should().Be(2, "A's rows exist: B's zero is the filter, not an empty table");
    }

    // ---- AC-6 Telemetry ---------------------------------------------------------------------------------

    [Fact]
    public async Task AC6_TheReadEmitsNothing()
    {
        var a = _harness.NewExercise();
        Seed(a, Product, Watch(), "watch", T0.AddHours(-1));

        await TimelineAsync(a, T0);
        await TimelineAsync(a, T0, zone: "north");

        _harness.TelemetryCount(a).Should().Be(0);
    }

    // ---- pure rules -------------------------------------------------------------------------------------

    [Fact]
    public void AheadOfClock_NeedsAKnownNowAndAPublishedItem()
    {
        var row = Row(ChannelVocabulary.StatusPublished, published: T0.AddHours(1));

        WeatherTimelineService.IsAheadOfClock(row, T0).Should().BeTrue();
        WeatherTimelineService.IsAheadOfClock(row, null).Should().BeFalse("no known now, nothing is ahead");
        WeatherTimelineService.IsAheadOfClock(row with { Status = ChannelVocabulary.StatusRetracted }, T0).Should().BeFalse();
        WeatherTimelineService.IsAheadOfClock(row, T0.AddHours(1)).Should().BeFalse("published AT now is not ahead");
    }

    [Fact]
    public void Manual_IsNeverSetOnAnUnpublishedItem()
    {
        WeatherTimelineService.IsManual(Row(ChannelVocabulary.StatusDraft, published: null)).Should().BeFalse();
        WeatherTimelineService.IsManual(Row(ChannelVocabulary.StatusScheduled, published: null, scheduled: T0)).Should().BeFalse();
        WeatherTimelineService.IsManual(Row(ChannelVocabulary.StatusPublished, published: T0)).Should().BeTrue();
        WeatherTimelineService.IsManual(Row(ChannelVocabulary.StatusPublished, published: T0) with { Origin = "inject" }).Should().BeFalse();
    }

    // ---- helpers ----------------------------------------------------------------------------------------

    private static string Iso(DateTimeOffset value) => value.ToString("O", System.Globalization.CultureInfo.InvariantCulture);

    private static void Controller(ContentItem item)
    {
        item.Origin = ChannelVocabulary.OriginController;
        item.InjectId = null;
        item.LastError = null;
    }

    private static void AsRunnerPublished(ContentItem item)
    {
        Controller(item);
        item.ScheduledScenarioTime = item.PublishedScenarioTime;
    }

    private static WeatherTimelineRow Row(string status, DateTimeOffset? published, DateTimeOffset? scheduled = null) => new(
        Guid.NewGuid(), ChannelVocabulary.Weather, Forecast, Guid.NewGuid(), "weather-desk", "slug", status, "Headline", "{}",
        scheduled, published, T0.AddHours(-1), ChannelVocabulary.OriginController, null, null, OutletEnabled: true);

    private ContentItem Seed(
        Guid exerciseId,
        string kind,
        JsonObject payload,
        string slug,
        DateTimeOffset at,
        string status = ChannelVocabulary.StatusPublished,
        bool deleted = false,
        string? headline = null,
        Action<ContentItem>? configure = null) =>
        _harness.AddItem(exerciseId, kind, payload, slug, at, status, deleted, headline, configure: item =>
        {
            item.LastError = null;
            configure?.Invoke(item);
        });

    private WeatherTimelineService Service(Guid? exerciseId, DateTimeOffset? now)
    {
        var db = _harness.Db(exerciseId);
        return new WeatherTimelineService(
            db,
            new ExerciseContext { CurrentExerciseId = exerciseId },
            [new WeatherProductDescriptor(), new ForecastDescriptor()],
            new StubExerciseClock(now),
            new ExerciseFactsReader(db),
            NullLogger<WeatherTimelineService>.Instance,
            new ManualTimeProvider(Wall));
    }

    private async Task<WeatherTimelineDto> TimelineAsync(
        Guid exerciseId, DateTimeOffset? now, string? zone = null, string? from = null, string? to = null)
    {
        var result = await Service(exerciseId, now).GetTimelineAsync(zone, from, to);
        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        return result.Value!;
    }

    private static JsonObject Watch(
        string[]? zones = null,
        DateTimeOffset? effective = null,
        DateTimeOffset? expires = null,
        string action = "new",
        ContentItem? supersedes = null) =>
        TimelinePayloads.Product("watch", zones ?? ["north"], effective ?? T0.AddHours(-1), expires ?? T0.AddHours(4), action, supersedes);

    private static JsonObject Warning(string action = "new", ContentItem? supersedes = null) =>
        TimelinePayloads.Product("warning", ["north"], T0.AddHours(-1), T0.AddHours(4), action, supersedes);
}

/// <summary>Stored product payloads whose supersession names a REAL item (id and permalink), as validation would store them.</summary>
internal static class TimelinePayloads
{
    public static JsonObject Product(
        string productType, string[] zones, DateTimeOffset effective, DateTimeOffset expires, string action, ContentItem? supersedes)
    {
        var payload = WeatherReadRows.Product(productType, zones, effective, expires, action);
        if (supersedes is not null)
        {
            payload["supersedesContentId"] = supersedes.Id.ToString();
            payload["supersedesPermalink"] = ContentPermalinks.Build(ChannelVocabulary.Weather, WeatherReadHarness.OutletSlug, supersedes.Slug);
        }

        return payload;
    }
}
