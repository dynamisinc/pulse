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
/// text, fails closed on a weather product whose payload does not read, and lets everything else through. The funnel round
/// trip is <c>WeatherIssueUpdateServiceTests</c>.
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
    public async Task AWarningWhoseTypedReadFails_IsStillHeld_WhenItsRawIbwIsIncomplete(string action)
    {
        // Fail closed (cold review L-1): the hold must not depend on the rest of the payload reading.
        var broken = WeatherPayloads.Warning();
        broken["hazard"] = "volcano";
        broken["ibw"]!["impacts"] = "  ";
        var noIbw = WeatherPayloads.Warning();
        noIbw.Remove("ibw");
        noIbw.Remove("zoneSlugs");

        (await _gate.EvaluateAsync(Item(broken), Context(action))).Allowed.Should().BeFalse("a blank IBW field is not an IBW");
        (await _gate.EvaluateAsync(Item(noIbw), Context(action))).Allowed.Should().BeFalse("an unreadable rest is no reason to let it out");
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("[1,2]")]
    [InlineData("null")]
    public async Task AWeatherProductWhosePayloadDoesNotParse_IsHeld_WithReadableText(string payloadJson)
    {
        var item = Item(null);
        item.PayloadJson = payloadJson;

        var decision = await _gate.EvaluateAsync(item, Context(PublishContext.Publish));

        decision.Allowed.Should().BeFalse("fail closed (cold review L-1)");
        decision.Reason.Should().Be(WeatherWarningIbwPublishGate.UnreadableMessage);
    }

    [Theory]
    [InlineData(PublishContext.Publish)]
    [InlineData(PublishContext.Schedule)]
    public async Task AWarningWithItsIbw_AWatchWithout_OrAnotherKind_IsAllowed(string action)
    {
        var watch = WeatherPayloads.Watch();
        watch.Remove("ibw");
        var bare = WeatherPayloads.Warning();
        bare.Remove("ibw");
        var forecast = Item(bare, ChannelVocabulary.KindForecast);

        (await _gate.EvaluateAsync(Item(WeatherPayloads.Warning()), Context(action))).Allowed.Should().BeTrue();
        (await _gate.EvaluateAsync(Item(watch), Context(action))).Allowed.Should().BeTrue();
        (await _gate.EvaluateAsync(forecast, Context(action))).Allowed.Should().BeTrue("only weather_product is this gate's");
        var unreadableForecast = Item(null, ChannelVocabulary.KindForecast);
        (await _gate.EvaluateAsync(unreadableForecast, Context(action))).Allowed.Should().BeTrue("another kind is never this gate's");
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
