namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// Channels-foundation story 05 (#701) against today's weather funnel: a scheduled weather item that comes due is published
/// by the REAL runner (the one <c>AddChannels()</c> registers) EXACTLY like a person pressing Publish — weather 04's planner
/// and alert converger, F18's <c>@WeatherDesk</c> post, every publish gate (weather 05's IBW gate, weather 13's zone gate),
/// every observer, and the same telemetry, acting as the human who scheduled it. Real funnel, alert source, weather kinds and
/// observers over the EF in-memory provider (<see cref="WeatherDeliveryHarness"/>); each tick is driven directly.
/// </summary>
public sealed class WeatherScheduledPublishTests
{
    private const string WatchHeadline = "Tornado Watch for Kestrel County until 7 PM";
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County";

    /// <summary>Who schedules (distinct from the forecaster who drafts, so "acts as the scheduler" is observable).</summary>
    private static readonly ContentCaller Scheduler = new() { Origin = "controller", ActingHumanId = "human-duty-officer" };

    private static readonly DateTimeOffset T0 = WeatherDeliveryHarness.ScenarioStart; // 14:00Z

    // ---- "raises its alert through weather 04's planner and converger" + "posts via @WeatherDesk" -----------------------

    [Fact]
    public async Task AScheduledWarning_ThatFires_RaisesItsEmergencyAlert_AndPostsAsWeatherDesk_LikePublishNow()
    {
        using var harness = Create(realPoster: true);
        var id = await harness.DraftAsync(Warning(T0.AddMinutes(30), T0.AddHours(2)), WarningHeadline);
        await ScheduleAsync(harness, id, T0.AddMinutes(30));

        harness.Jump(TimeSpan.FromMinutes(30));
        (await Runner(harness).RunTickAsync()).Should().Be(1);

        var item = await harness.ItemAsync(id);
        item.Status.Should().Be("published");
        item.PublishedScenarioTime.Should().Be(T0.AddMinutes(30));

        var alert = (await harness.AlertsAsync()).Should().ContainSingle("the planner's alert, raised once").Which;
        alert.Severity.Should().Be("emergency", "weather 04's severity map: a warning is an emergency");
        alert.SourceContentId.Should().Be(id);
        alert.Headline.Should().Be(item.Headline, "the alert carries the headline verbatim");
        alert.ClearedScenarioTime.Should().BeNull();
        item.AlertId.Should().Be(alert.Id);

        var post = (await harness.PostsAsync()).Should().ContainSingle("F18's paired post, made once").Which;
        post.AuthorPersonaId.Should().Be(harness.WeatherDeskPersonaId, "the Weather Desk outlet's paired @WeatherDesk persona");
        post.Body.Split('\n')[0].Should().Be("Take shelter now.", "the stored delivery.post.text");
        item.PairedPostId.Should().Be(post.Id);

        (await Runner(harness).RunTickAsync()).Should().Be(0, "a retried tick never fires the alert or the post again");
        (await harness.AlertsAsync()).Should().ContainSingle();
        (await harness.PostsAsync()).Should().ContainSingle();
    }

    [Fact]
    public async Task AScheduledWarning_WithItsPostOptionOff_RaisesItsAlert_ButMakesNoPost()
    {
        using var harness = Create(realPoster: true);
        var warning = Warning(T0.AddMinutes(30), T0.AddHours(2));
        warning["delivery"]!["post"]!["enabled"] = false;
        var id = await harness.DraftAsync(warning, WarningHeadline);
        await ScheduleAsync(harness, id, T0.AddMinutes(30));

        harness.Jump(TimeSpan.FromMinutes(30));
        (await Runner(harness).RunTickAsync()).Should().Be(1);

        (await harness.AlertsAsync()).Should().ContainSingle(a => a.SourceContentId == id && a.Severity == "emergency");
        (await harness.PostsAsync()).Should().BeEmpty("delivery.post.enabled is off");
        (await harness.ItemAsync(id)).PairedPostId.Should().BeNull();
    }

    // ---- "runs every publish gate and every observer" ----------------------------------------------------------------

    [Fact]
    public async Task AScheduledPublish_RunsEveryPublishGate_AndEveryObserver_AsTheScheduler()
    {
        var gate = new RecordingGate();
        var recording = new RecordingObserver();
        var sideEffects = new SideEffectsObserver();
        using var harness = Create(configure: services =>
        {
            services.AddScoped<IContentPublishGate>(_ => gate);
            services.AddScoped<IContentPublishedObserver>(_ => recording);
            services.AddScoped<IContentPublishedObserver>(_ => sideEffects);
        });
        var id = await harness.DraftAsync(Warning(T0.AddMinutes(30), T0.AddHours(2)), WarningHeadline);
        await ScheduleAsync(harness, id, T0.AddMinutes(30));

        harness.Jump(TimeSpan.FromMinutes(30));
        (await Runner(harness).RunTickAsync()).Should().Be(1);

        gate.Seen.Should().ContainSingle(context => context.Action == PublishContext.Publish)
            .Which.ActingHumanId.Should().Be("human-duty-officer", "the gates see the publish as the scheduler's");
        recording.Calls.Should().ContainSingle(call => call.Event == "published" && call.Id == id);
        sideEffects.Outcomes.Should().ContainSingle("the after-side-effects hook runs on a scheduled publish too")
            .Which.Should().Match<PublishSideEffectsOutcome>(outcome => outcome.AlertRequested && outcome.AlertId != null);
        (await harness.ActiveAlertsForAsync(id)).Should().ContainSingle("weather 04's observer kept the alert it raised");
    }

    [Fact]
    public async Task AScheduledProduct_WhoseZoneWasDeleted_IsHeldByTheZoneGate_GoesBackToDraftWithThatReason_AndIsNotRetried()
    {
        using var harness = Create();
        var id = await harness.DraftAsync(Warning(T0.AddMinutes(30), T0.AddHours(2)), WarningHeadline);
        await ScheduleAsync(harness, id, T0.AddMinutes(30));
        await DeleteZoneAsync(harness, "kestrel-county-north");

        harness.Jump(TimeSpan.FromMinutes(30));
        (await Runner(harness).RunTickAsync()).Should().Be(0);
        (await Runner(harness).RunTickAsync()).Should().Be(0, "a refused item is a draft: never found again, no retry loop");

        var item = await harness.ItemAsync(id);
        item.Status.Should().Be("draft");
        item.ScheduledScenarioTime.Should().BeNull();
        item.LastError.Should().Be(
            "Scheduled publish for 2026-12-02T14:30:00Z was refused: This weather product names a zone that no longer exists: "
            + "Zone kestrel-county-north (kestrel-county-north). Choose a live zone before publishing it.",
            "weather 13's zone gate owns this refusal, with its readable reason; the payload re-check never pre-empts it");
        item.LastError.Should().NotContain("unknown_zone");
        (await harness.AlertsAsync()).Should().BeEmpty();
        (await harness.EventsAsync()).Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed);
    }

    [Fact]
    public async Task AScheduledWarning_WhoseImpactStatementWasStripped_IsHeldByTheIbwGate_NotThePayloadReCheck()
    {
        using var harness = Create();
        var id = await harness.DraftAsync(Warning(T0.AddMinutes(30), T0.AddHours(2)), WarningHeadline);
        await ScheduleAsync(harness, id, T0.AddMinutes(30));
        using (var scope = harness.InA())
        {
            var row = await scope.Db.ContentItems.SingleAsync(candidate => candidate.Id == id);
            var stored = JsonNode.Parse(row.PayloadJson)!.AsObject();
            stored.Remove("ibw");
            row.PayloadJson = stored.ToJsonString();
            await scope.Db.SaveChangesAsync();
        }

        harness.Jump(TimeSpan.FromMinutes(30));
        await Runner(harness).RunTickAsync();

        var item = await harness.ItemAsync(id);
        item.Status.Should().Be("draft");
        item.LastError.Should().EndWith(WeatherWarningIbwPublishGate.PublishMessage, "the IBW gate runs before the payload re-check");
        (await harness.AlertsAsync()).Should().BeEmpty();
    }

    // ---- "emits the same telemetry, as the human who scheduled it" -------------------------------------------------

    [Fact]
    public async Task AScheduledPublish_EmitsTheSameTelemetryAsPublishNow_ActingAsTheHumanWhoScheduledIt()
    {
        using var scheduled = Create(realPoster: true);
        var viaRunner = await scheduled.DraftAsync(Warning(T0.AddMinutes(30), T0.AddHours(2)), WarningHeadline);
        await ScheduleAsync(scheduled, viaRunner, T0.AddMinutes(30));
        scheduled.Jump(TimeSpan.FromMinutes(30));
        (await Runner(scheduled).RunTickAsync()).Should().Be(1);

        using var pressed = Create(realPoster: true);
        var viaButton = await pressed.DraftAsync(Warning(T0.AddMinutes(30), T0.AddHours(2)), WarningHeadline);
        pressed.Jump(TimeSpan.FromMinutes(30));
        (await pressed.PublishAsync(viaButton, Scheduler)).Outcome.Should().Be(ContentPublishOutcome.Ok);

        var fromRunner = (await scheduled.EventsAsync())
            .Where(e => e.EventType != ContentTelemetry.ContentScheduled)
            .Select(Shape)
            .ToList();
        var fromButton = (await pressed.EventsAsync()).Select(Shape).ToList();
        fromRunner.Should().NotBeEmpty();
        fromRunner.Should().BeEquivalentTo(fromButton, "the runner publishes exactly like a person pressing Publish");

        var published = (await scheduled.EventsAsync()).Should()
            .ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished).Which;
        published.Actor.ActingHumanId.Should().Be("human-duty-officer", "the content_scheduled event names who scheduled it");
        (await scheduled.ItemAsync(viaRunner)).ActingHumanId.Should().Be(
            WeatherDeliveryHarness.Controller.ActingHumanId, "the item keeps its author");
    }

    // ---- "a scheduled warning that supersedes a watch" ------------------------------------------------------------

    [Fact]
    public async Task AScheduledUpgrade_WhenItFires_ShowsTheWatchSupersededOnTheSite_AndMovesTheAlertToTheWarning()
    {
        using var harness = Create();
        var watch = await harness.DraftAsync(Watch(T0.AddHours(2), T0.AddHours(6)), WatchHeadline);
        await ScheduleAsync(harness, watch, T0.AddHours(2));
        harness.Jump(TimeSpan.FromHours(2));
        (await Runner(harness).RunTickAsync()).Should().Be(1, "the watch fires at +2h");
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle().Which.Severity.Should().Be("advisory");

        // A warning that supersedes the watch can only be authored once the watch is published (weather 01's supersession
        // rule), so it is drafted after the watch fired and scheduled for +3h.
        var warning = await harness.DraftAsync(Warning(T0.AddHours(3), T0.AddHours(5), "upgrade", watch), WarningHeadline);
        await ScheduleAsync(harness, warning, T0.AddHours(3));
        (await Runner(harness).RunTickAsync()).Should().Be(0, "not due until +3h");
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("the watch stays in force until the warning fires");

        harness.Jump(TimeSpan.FromHours(1));
        (await Runner(harness).RunTickAsync()).Should().Be(1, "the warning fires at +3h");

        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty("the converger clears the superseded watch's alert");
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Severity.Should().Be("emergency");
        (await harness.AlertsAsync()).Count(alert => alert.ClearedScenarioTime is null).Should().Be(1, "the bar moved, never stacked");

        var warningItem = await harness.ItemAsync(warning);
        using var scope = harness.InA();
        var read = scope.Services.GetRequiredService<WeatherReadService>();
        var site = (await read.GetSiteAsync("kestrel-county-north")).Value!;
        var watchRow = site.Products.Single(row => row.Summary.Id == watch.ToString());
        watchRow.SupersededBy.Should().NotBeNull("the site shows the watch superseded");
        watchRow.SupersededBy!.Action.Should().Be("upgrade");
        watchRow.SupersededBy.Permalink.Should().Be($"/weather/weather-desk/{warningItem.Slug}");
        site.Products.Single(row => row.Summary.Id == warning.ToString()).SupersededBy.Should().BeNull();
        var summary = (await read.GetSummaryAsync("kestrel-county-north")).Value!;
        summary.Top!.ProductType.Should().Be("warning", "the zone's top product is now the warning");
    }

    // ---- Fresh-review M-3: side-effect warnings of a publish nobody watched reach staff data -----------------------

    [Fact]
    public async Task AScheduledWarningCarriedPastItsExpiry_SkipsItsAlertAndPost_AndSaysSoInTelemetryAndTheLog()
    {
        using var harness = Create(realPoster: true);
        var id = await harness.DraftAsync(Warning(T0.AddMinutes(30), T0.AddHours(1)), WarningHeadline);
        await ScheduleAsync(harness, id, T0.AddMinutes(30));

        harness.Jump(TimeSpan.FromHours(2)); // 16:00: past the 15:00 expiry
        (await Runner(harness).RunTickAsync()).Should().Be(1, "a stale product still publishes to the site and its history");

        (await harness.AlertsAsync()).Should().BeEmpty("weather 04's stale-on-jump guard");
        (await harness.PostsAsync()).Should().BeEmpty();

        var published = (await harness.EventsAsync()).Should()
            .ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished).Which;
        var notes = JsonNode.Parse(published.Payload!)!["sideEffectNotes"]!.AsArray().Select(note => note!.GetValue<string>());
        notes.Should().Equal(
            [WeatherDeliveryPlanner.AlertSkippedStaleMessage, WeatherDeliveryPlanner.PostSkippedStaleMessage],
            "the skips are on the publish event, staff data a person can find after an unwatched publish");

        harness.Logs.Entries.Should().ContainSingle(entry =>
            entry.Category == typeof(ContentScheduleRunner).FullName
            && entry.Level == Microsoft.Extensions.Logging.LogLevel.Warning
            && entry.Message.Contains(id.ToString(), StringComparison.Ordinal)
            && entry.Message.Contains("skipped_stale", StringComparison.Ordinal));
    }

    // ---- "a time jump past several due items publishes them in scheduled order" -----------------------------------

    [Fact]
    public async Task AJumpPastSeveralScheduledWeatherItems_PublishesThemInScheduledOrder_EachAtItsOwnScheduledTime()
    {
        using var harness = Create();
        var warning = await harness.DraftAsync(Warning(T0.AddHours(3), T0.AddHours(6)), WarningHeadline);
        var forecast = await DraftForecastAsync(harness);
        var watch = await harness.DraftAsync(Watch(T0.AddHours(2), T0.AddHours(6)), WatchHeadline);
        var later = await harness.DraftAsync(Warning(T0.AddHours(5), T0.AddHours(6)), "Tornado Warning for the north county, later");
        await ScheduleAsync(harness, warning, T0.AddHours(3));
        await ScheduleAsync(harness, forecast, T0.AddHours(1));
        await ScheduleAsync(harness, later, T0.AddHours(5));
        await ScheduleAsync(harness, watch, T0.AddHours(2));

        harness.Jump(TimeSpan.FromHours(4));
        (await Runner(harness).RunTickAsync()).Should().Be(3);

        harness.Broadcaster.Published.Select(content => content.Id).Should().Equal(
            [forecast.ToString(), watch.ToString(), warning.ToString()], "scheduled order, not authoring or scheduling order");
        (await harness.ItemAsync(forecast)).PublishedScenarioTime.Should().Be(T0.AddHours(1));
        (await harness.ItemAsync(watch)).PublishedScenarioTime.Should().Be(T0.AddHours(2));
        (await harness.ItemAsync(warning)).PublishedScenarioTime.Should().Be(T0.AddHours(3), "its own time, never the jump target");
        (await harness.ItemAsync(later)).Status.Should().Be("scheduled");
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle();
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle();
    }

    private static WeatherDeliveryHarness Create(bool realPoster = false, Action<IServiceCollection>? configure = null) =>
        WeatherDeliveryHarness.Create(realPoster: realPoster, configure: services =>
        {
            // Program.cs composes the pause tiers (EngineRuntime); without them the registered runner is inert by design.
            services.AddSingleton(provider => new PauseTierRegistry(
                provider.GetRequiredService<IExerciseClock>(), new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance));
            configure?.Invoke(services);
        });

    /// <summary>The runner <c>AddChannels()</c> registered as a hosted service (not started: the test drives its tick).</summary>
    private static ContentScheduleRunner Runner(WeatherDeliveryHarness harness)
    {
        using var scope = harness.InA();
        var runner = scope.Services.GetServices<IHostedService>().OfType<ContentScheduleRunner>().Single();
        runner.IsActive.Should().BeTrue();
        return runner;
    }

    private static async Task ScheduleAsync(WeatherDeliveryHarness harness, Guid id, DateTimeOffset at)
    {
        using var scope = harness.InA();
        var result = await scope.Funnel.ScheduleAsync(
            id, at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture), null, Scheduler);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
    }

    private static async Task<Guid> DraftForecastAsync(WeatherDeliveryHarness harness)
    {
        using var scope = harness.InA();
        var request = harness.Request(WeatherPayloads.Forecast(), "Kestrel County forecast") with { Kind = ChannelVocabulary.KindForecast };
        var result = await scope.Funnel.CreateDraftAsync(request, WeatherDeliveryHarness.Controller);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
        return Guid.Parse(result.Item!.Id);
    }

    private static async Task DeleteZoneAsync(WeatherDeliveryHarness harness, string slug)
    {
        using var scope = harness.InA();
        var zone = await scope.Db.WeatherZones.SingleAsync(candidate => candidate.Slug == slug);
        zone.DeletedAt = WeatherDeliveryHarness.WallStart;
        await scope.Db.SaveChangesAsync();
    }

    private static JsonObject Watch(DateTimeOffset effective, DateTimeOffset expires)
    {
        var payload = WeatherPayloads.Watch();
        payload["effectiveScenarioTime"] = Iso(effective);
        payload["expiresScenarioTime"] = Iso(expires);
        return payload;
    }

    private static JsonObject Warning(DateTimeOffset effective, DateTimeOffset expires, string action = "new", Guid? supersedes = null)
    {
        var payload = WeatherPayloads.Warning(action, supersedes);
        payload["effectiveScenarioTime"] = Iso(effective);
        payload["expiresScenarioTime"] = Iso(expires);
        return payload;
    }

    private static string Iso(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    /// <summary>What "the same telemetry" compares: the event type, who it is attributed to, and its target kind.</summary>
    private static (string EventType, string ActorKind, string? ActingHumanId, string? Origin, string? TargetType) Shape(TelemetryEvent e) =>
        (e.EventType, e.Actor.Kind, e.Actor.ActingHumanId, e.Origin, e.Target?.EntityType);

    /// <summary>Records every publish-gate evaluation and allows it.</summary>
    private sealed class RecordingGate : IContentPublishGate
    {
        public List<PublishContext> Seen { get; } = [];

        public Task<ContentPublishGateDecision> EvaluateAsync(
            ContentItem item, PublishContext context, CancellationToken cancellationToken = default)
        {
            Seen.Add(context);
            return Task.FromResult(ContentPublishGateDecision.Allow());
        }
    }
}
