namespace Pulse.WebApi.Tests.Features.Weather.Kinds;

using System;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// Weather story 05 Gate 1 M-1 (Tom's decision, amending story 01): a warning needs its IBW at schedule / publish, not on a
/// draft. <see cref="WeatherWarningIbwPublishGate"/> holds the publish or schedule of a warning with no IBW, with readable
/// text, and lets everything else through. The funnel round trip is <c>WeatherIssueUpdateServiceTests</c>.
/// </summary>
public sealed class WeatherWarningIbwPublishGateTests
{
    private readonly WeatherWarningIbwPublishGate _gate = new();

    [Theory]
    [InlineData(PublishContext.Publish, WeatherWarningIbwPublishGate.PublishMessage)]
    [InlineData(PublishContext.Schedule, WeatherWarningIbwPublishGate.ScheduleMessage)]
    public async Task AWarningWithNoIbw_IsHeld_WithReadableText(string action, string message)
    {
        var payload = WeatherPayloads.Warning();
        payload.Remove("ibw");

        var decision = await _gate.EvaluateAsync(Item(payload), Context(action));

        decision.Allowed.Should().BeFalse();
        decision.Reason.Should().Be(message);
        decision.Reason.Should().NotContain("payload.", "the reason is for people, never a field path");
    }

    [Theory]
    [InlineData(PublishContext.Publish)]
    [InlineData(PublishContext.Schedule)]
    public async Task AWarningWithItsIbw_AWatchWithout_AnotherKind_OrAnUnreadablePayload_IsAllowed(string action)
    {
        var watch = WeatherPayloads.Watch();
        watch.Remove("ibw");
        var bare = WeatherPayloads.Warning();
        bare.Remove("ibw");
        var forecast = Item(bare, ChannelVocabulary.KindForecast);

        (await _gate.EvaluateAsync(Item(WeatherPayloads.Warning()), Context(action))).Allowed.Should().BeTrue();
        (await _gate.EvaluateAsync(Item(watch), Context(action))).Allowed.Should().BeTrue();
        (await _gate.EvaluateAsync(forecast, Context(action))).Allowed.Should().BeTrue("only weather_product is this gate's");
        (await _gate.EvaluateAsync(Item(null), Context(action))).Allowed.Should().BeTrue("an unreadable payload is not a reason to hold here");
    }

    private static PublishContext Context(string action) =>
        new() { Action = action, Origin = ChannelVocabulary.OriginController, ActingHumanId = "staff-1" };

    private static ContentItem Item(JsonObject? payload, string kind = ChannelVocabulary.KindWeatherProduct) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = Guid.NewGuid(),
        ChannelId = ChannelVocabulary.Weather,
        Kind = kind,
        OutletId = Guid.NewGuid(),
        Slug = "tornado-warning",
        Status = ChannelVocabulary.StatusDraft,
        Headline = "Tornado Warning",
        BodyHtml = string.Empty,
        PayloadJson = payload?.ToJsonString() ?? "not json",
        CreatedScenarioTime = DateTimeOffset.UnixEpoch,
        CreatedWallClock = DateTimeOffset.UnixEpoch,
        Origin = ChannelVocabulary.OriginController,
        ActingHumanId = "staff-1",
    };
}
