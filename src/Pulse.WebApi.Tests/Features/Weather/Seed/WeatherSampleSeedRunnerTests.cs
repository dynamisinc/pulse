namespace Pulse.WebApi.Tests.Features.Weather.Seed;

using System;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Seed;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Pulse.WebApi.Tests.Features.Weather.Delivery;
using Xunit;

/// <summary>
/// Weather story 15 (#766) end to end with channels-foundation story 05's REAL scheduled-publish runner (the one
/// <c>AddChannels()</c> registers, now on main): the sample is seeded through <see cref="WeatherSampleSeedService"/> as a
/// controller, then the exercise clock is driven forward and the runner's sweep (<see cref="ContentScheduleRunner.RunTickAsync"/>)
/// fires each item exactly as it will in an exercise. Real funnel, weather kinds, gates, planner, converger, alert source and
/// F18's paired poster over the EF in-memory provider (<see cref="WeatherDeliveryHarness"/>, no Docker).
/// </summary>
public sealed class WeatherSampleSeedRunnerTests
{
    private static readonly DateTimeOffset T0 = WeatherDeliveryHarness.ScenarioStart; // 14:00Z, the clock's scenario now

    private readonly Guid _staffUserId = Guid.NewGuid();

    [Fact]
    public async Task TheRunnerFiresTheSeededStorm_ForecastAtStartEx_WatchAtPlus2h_ThenTheWarningTakesOverAtPlus3h()
    {
        using var harness = Create();
        var seeded = await SeedAsync(harness);
        var (forecast, watch, warning) = Ids(seeded);
        var runner = Runner(harness);

        // StartEx: the forecast is due now.
        (await runner.RunTickAsync()).Should().Be(1, "only the forecast is due at StartEx");
        (await harness.ItemAsync(forecast)).Should().Match<ContentItem>(item =>
            item.Status == ChannelVocabulary.StatusPublished && item.PublishedScenarioTime == T0);
        (await harness.ItemAsync(watch)).Status.Should().Be(ChannelVocabulary.StatusScheduled);
        (await harness.AlertsAsync()).Should().BeEmpty();

        // +2h: the watch raises the advisory alert and posts as @WeatherDesk.
        harness.Jump(TimeSpan.FromHours(2));
        (await runner.RunTickAsync()).Should().Be(1, "the watch is due at +2h");
        var watchItem = await harness.ItemAsync(watch);
        watchItem.Status.Should().Be(ChannelVocabulary.StatusPublished);
        watchItem.PublishedScenarioTime.Should().Be(T0.AddHours(2));
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle().Which.Severity.Should().Be("advisory");
        var watchPost = (await harness.PostsAsync()).Should().ContainSingle("the watch's @WeatherDesk post").Which;
        watchPost.AuthorPersonaId.Should().Be(harness.WeatherDeskPersonaId);
        watchPost.Body.Should().StartWith(watchItem.Headline + "\n", "the headline verbatim (post.text null)");
        (await harness.ItemAsync(warning)).Status.Should().Be(ChannelVocabulary.StatusScheduled, "not due until +3h");

        // +3h: the upgrade fires; the alert moves from the watch to the warning, and the site shows the watch superseded.
        harness.Jump(TimeSpan.FromHours(1));
        (await runner.RunTickAsync()).Should().Be(1, "the warning is due at +3h");
        var warningItem = await harness.ItemAsync(warning);
        warningItem.Status.Should().Be(ChannelVocabulary.StatusPublished);
        warningItem.PublishedScenarioTime.Should().Be(T0.AddHours(3));
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Severity.Should().Be("emergency");
        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty("the upgrade retires the watch's alert");
        (await harness.AlertsAsync()).Count(alert => alert.ClearedScenarioTime is null).Should().Be(1, "the bar moved, never stacked");
        (await harness.PostsAsync()).Should().HaveCount(2).And.OnlyContain(post => post.AuthorPersonaId == harness.WeatherDeskPersonaId);

        using var scope = harness.InA();
        var site = (await scope.Services.GetRequiredService<WeatherReadService>().GetSiteAsync(seeded.Zone!.Slug)).Value!;
        var watchRow = site.Products.Single(row => row.Summary.Id == watch.ToString());
        watchRow.SupersededBy.Should().NotBeNull("the site shows the watch superseded");
        watchRow.SupersededBy!.Action.Should().Be(WeatherVocabulary.ActionUpgrade);
        watchRow.SupersededBy.Permalink.Should().Be($"/weather/weather-desk/{warningItem.Slug}");
        (await runner.RunTickAsync()).Should().Be(0, "nothing is left to fire");
    }

    [Fact]
    public async Task AJumpPastTheWarningsExpiry_BeforeItFires_IsHeldByTheSupersessionGate_BackToDraft_AndTheWatchKeepsItsAlert()
    {
        using var harness = Create();
        var seeded = await SeedAsync(harness);
        var (_, watch, warning) = Ids(seeded);
        var runner = Runner(harness);
        (await runner.RunTickAsync()).Should().Be(1, "the forecast");
        harness.Jump(TimeSpan.FromHours(2));
        (await runner.RunTickAsync()).Should().Be(1, "the watch");
        var failedBefore = (await harness.EventsAsync()).Count(e => e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed);

        // From +2h straight to +4h30: the warning (in force 3h to 4h) is now due, but already expired.
        harness.Jump(TimeSpan.FromMinutes(150));
        (await runner.RunTickAsync()).Should().Be(0, "the warning's publish is held");
        (await runner.RunTickAsync()).Should().Be(0, "a refused item is a draft: never found again");

        var item = await harness.ItemAsync(warning);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft);
        item.ScheduledScenarioTime.Should().BeNull();
        item.PublishedScenarioTime.Should().BeNull();
        item.LastError.Should().Be(
            $"Scheduled publish for {Utc(T0.AddHours(3))} was refused: {WeatherSupersessionPublishGate.ExpiredMessage}",
            "the gate's readable reason is what staff see");
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("the watch is still in force and nothing replaced it")
            .Which.Severity.Should().Be("advisory");
        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();
        (await harness.EventsAsync()).Count(e => e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed)
            .Should().Be(failedBefore + 1, "exactly one content_schedule_failed for the held warning");
    }

    private WeatherDeliveryHarness Create() => WeatherDeliveryHarness.Create(
        realPoster: true,
        configure: services =>
        {
            // Program.cs composes the pause tiers (EngineRuntime); without them the registered runner is inert by design.
            services.AddSingleton(provider => new PauseTierRegistry(
                provider.GetRequiredService<IExerciseClock>(), new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance));
            services.AddScoped<ICurrentStaffSessionAccessor>(_ => new StubCurrentStaffSessionAccessor(
                new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = _staffUserId }));
        });

    private static async Task<WeatherSampleSeedDto> SeedAsync(WeatherDeliveryHarness harness)
    {
        using var scope = harness.InA();
        var result = await scope.Services.GetRequiredService<WeatherSampleSeedService>()
            .SeedAsync(new WeatherSampleSeedRequest { StartScenarioTime = null });
        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.StartScenarioTime.Should().Be(Iso(T0), "StartEx = the clock's scenario now");
        result.Value.Items.Should().HaveCount(3).And.OnlyContain(item => item.Status == ChannelVocabulary.StatusScheduled);
        return result.Value;
    }

    private static (Guid Forecast, Guid Watch, Guid Warning) Ids(WeatherSampleSeedDto seeded) =>
        (Guid.Parse(seeded.Items[0].Id), Guid.Parse(seeded.Items[1].Id), Guid.Parse(seeded.Items[2].Id));

    /// <summary>The runner <c>AddChannels()</c> registered as a hosted service (not started: the test drives its tick).</summary>
    private static ContentScheduleRunner Runner(WeatherDeliveryHarness harness)
    {
        using var scope = harness.InA();
        var runner = scope.Services.GetServices<IHostedService>().OfType<ContentScheduleRunner>().Single();
        runner.IsActive.Should().BeTrue();
        return runner;
    }

    private static string Iso(DateTimeOffset value) => value.ToString("O", CultureInfo.InvariantCulture);

    private static string Utc(DateTimeOffset value) => value.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
}
