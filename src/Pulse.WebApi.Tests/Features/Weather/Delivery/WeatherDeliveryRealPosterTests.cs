namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// Weather story 04's <c>@WeatherDesk</c> post ACs re-proved with channels-foundation story 18's REAL paired poster and the
/// REAL post ingest funnel in place of the recording seam (<see cref="WeatherDeliveryFunnelTests"/> keeps the seam tests):
/// the post is a real <c>Post</c> row authored by the Weather Desk outlet's paired persona. No Docker.
/// </summary>
public sealed class WeatherDeliveryRealPosterTests
{
    private const string WatchHeadline = "Tornado Watch for Kestrel County until 7 PM";
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County until 3:15 PM";

    [Fact]
    public async Task AnEnabledPost_IsMadeAsWeatherDesk_WithTheHeadlineVerbatim_AndLinkedByPairedPostId()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);

        var id = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);

        var item = await harness.ItemAsync(id);
        var post = (await harness.PostsAsync()).Should().ContainSingle().Which;
        post.AuthorPersonaId.Should().Be(harness.WeatherDeskPersonaId, "the Weather Desk outlet's paired persona");
        post.Body.Should().Be($"{item.Headline}\n/weather/weather-desk/{item.Slug}", "headline verbatim, then the product permalink");
        post.CreatedScenarioTime.Should().Be(item.PublishedScenarioTime!.Value, "COR-053: the publish's scenario time");
        item.PairedPostId.Should().Be(post.Id);
    }

    [Fact]
    public async Task AnEditedPost_IsSanitizedOnIngest()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        var watch = WeatherPayloads.Watch();
        watch["delivery"]!["post"]!["text"] = "<script>alert(1)</script>Review your <b>shelter</b> plan.";

        await harness.IssueAsync(watch, WatchHeadline);

        var body = (await harness.PostsAsync()).Single().Body;
        body.Should().NotContain("<").And.NotContain("alert(1)");
        body.Split('\n')[0].Should().Be("Review your shelter plan.");
    }

    [Fact]
    public async Task ADisabledPost_IsNeverMade()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        var watch = WeatherPayloads.Watch();
        watch["delivery"]!["post"]!["enabled"] = false;

        var id = await harness.IssueAsync(watch, WatchHeadline);

        (await harness.PostsAsync()).Should().BeEmpty();
        (await harness.ItemAsync(id)).PairedPostId.Should().BeNull();
    }

    [Fact]
    public async Task NoPairedPersona_NeverBlocksThePublish_AndTheAlertIsUnaffected()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        await harness.SetPairedPersonaAsync(null);
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        var result = await harness.PublishAsync(id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().Equal(ContentPublishService.NoPairedPersonaMessage);
        var item = await harness.ItemAsync(id);
        item.PairedPostId.Should().BeNull();
        item.AlertId.Should().NotBeNull();
        (await harness.PostsAsync()).Should().BeEmpty();
        harness.Logs.Entries.Should().ContainSingle(
            entry => entry.Category == typeof(PairedSocialPoster).FullName, "one log line for the skipped post, the poster's (deviation 5)")
            .Which.Level.Should().Be(LogLevel.Information);
    }

    [Fact]
    public async Task AFunnelRefusal_NeverBlocksThePublish_IsNotRetried_AndLogsOneLine()
    {
        var refusing = new CountingRefusingPublisher();
        using var harness = WeatherDeliveryHarness.Create(
            realPoster: true,
            configure: services =>
            {
                services.RemoveAll<IPairedPostPublisher>();
                services.AddScoped<IPairedPostPublisher>(_ => refusing);
            });
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        var result = await harness.PublishAsync(id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().Equal(ContentPublishService.PairedPostFailedMessage);
        var item = await harness.ItemAsync(id);
        item.Status.Should().Be("published");
        item.AlertId.Should().NotBeNull();
        refusing.Calls.Should().Be(1, "never retried silently");
        harness.Logs.Entries.Count(entry => entry.Level >= LogLevel.Warning).Should().Be(1, "one log line for the failed post");
    }

    [Fact]
    public async Task AScheduledProductCarriedPastItsExpiry_MakesNoPost_AndSaysSo()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.ScheduleAsync(id, "2026-12-02T14:30:00Z", null, WeatherDeliveryHarness.Controller);
        }

        harness.Jump(TimeSpan.FromMinutes(90));
        var result = await RunnerPublishAsync(harness, id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.PostsAsync()).Should().BeEmpty();
        result.SideEffectWarnings.Should().BeEquivalentTo(
            [WeatherDeliveryPlanner.AlertSkippedStaleMessage, WeatherDeliveryPlanner.PostSkippedStaleMessage]);
    }

    [Fact]
    public async Task AScheduledProduct_PostsAtPublish_FromTheStoredPayload_InTheRunnersScope()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.ScheduleAsync(id, "2026-12-02T14:20:00Z", null, WeatherDeliveryHarness.Controller);
        }

        harness.Jump(TimeSpan.FromMinutes(20));
        var result = await RunnerPublishAsync(harness, id);

        result.SideEffectWarnings.Should().BeNull();
        var post = (await harness.PostsAsync()).Should().ContainSingle().Which;
        post.Body.Split('\n')[0].Should().Be("Take shelter now.");
        post.ExerciseId.Should().Be(harness.ExerciseId);
        (await harness.PostsAsync(harness.OtherExerciseId)).Should().BeEmpty("nothing reaches another exercise");
        var item = await harness.ItemAsync(id);
        item.PairedPostId.Should().Be(post.Id);
        post.CreatedScenarioTime.Should().Be(
            item.PublishedScenarioTime!.Value, "Gate-1 L-2: the scheduled publish's scenario instant, never the wall clock (COR-053)");
    }

    [Fact]
    public async Task AnInjectFire_PostsWithTheInjectProvenance()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        var injectId = Guid.NewGuid();

        await RunnerPublishAsync(harness, id, new ContentCaller { Origin = "inject", ActingHumanId = "human-controller", InjectId = injectId });

        var post = (await harness.PostsAsync()).Single();
        post.Origin.Should().Be("inject");
        post.InjectId.Should().Be(injectId.ToString());
        post.ActingHumanId.Should().Be("human-controller");
    }

    [Fact]
    public async Task AnIssuance_EmitsOnePostAndOneContentShare_WithTheActingHuman()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        var id = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        var events = await harness.EventsAsync();
        var post = events.Should().ContainSingle(e => e.EventType == "post").Which;
        var share = events.Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.ContentShare).Which;
        events.Should().ContainSingle(e => e.EventType == "content_published");
        events.Should().ContainSingle(e => e.EventType == "alert_issued");
        post.Actor.ActingHumanId.Should().Be("human-forecaster");
        share.Actor.ActingHumanId.Should().Be("human-forecaster");
        share.Channel.Should().Be("weather");
        share.Target!.EntityId.Should().Be(id.ToString());
        JsonDocument.Parse(post.Payload!).RootElement.GetProperty("sharedContentId").GetString().Should().Be(id.ToString());
    }

    [Fact]
    public async Task ThePostBroadcast_NeverSaysWhoIssuedIt()
    {
        using var harness = WeatherDeliveryHarness.Create(realPoster: true);
        await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        var (exerciseId, wire) = harness.Broadcaster.Posts.Should().ContainSingle().Which;
        exerciseId.Should().Be(harness.ExerciseId);
        JsonSerializer.Serialize(wire).Should().NotContain("human-forecaster").And.NotContain("controller")
            .And.NotContain("origin", "XC-002: the participant projection only");
    }

    private static async Task<ContentPublishResult> RunnerPublishAsync(WeatherDeliveryHarness harness, Guid id, ContentCaller? caller = null)
    {
        // The scheduler's background scope: ExerciseContext is set before anything resolves PulseDbContext.
        using var scope = harness.In(harness.ExerciseId);
        return await scope.Funnel.PublishAsync(id, null, caller ?? WeatherDeliveryHarness.Controller);
    }

    private sealed class CountingRefusingPublisher : IPairedPostPublisher
    {
        public int Calls { get; private set; }

        public Task<PostIngestResult> PublishAsync(
            CreatePostRequest request, PostAttribution attribution, SharedContentReference share, CancellationToken cancellationToken = default)
        {
            Calls++;
            return Task.FromResult(PostIngestResult.Invalid("text is required."));
        }
    }
}
