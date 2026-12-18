namespace Pulse.WebApi.Tests.Features.Weather.Kinds;

using System;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Weather.Delivery;
using Xunit;

/// <summary>
/// Weather story 15's <see cref="WeatherSupersessionPublishGate"/> (amending story 01) over the REAL funnel and
/// <c>AddWeather()</c> gates (<see cref="WeatherDeliveryHarness"/>, no Docker): it holds only the publish of a superseder whose
/// target has not gone out (or went out under another permalink), and changes nothing for a chain that names a product already
/// published. The scripted-storm flows are <c>WeatherSampleSeedServiceTests</c>.
/// </summary>
public sealed class WeatherSupersessionPublishGateTests
{
    private const string WatchHeadline = "Tornado Watch for Kestrel County";
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County";

    [Fact]
    public async Task AnUpgradeOfAPublishedWatch_IsAllowed_EvenAfterTheWatchWasRetracted_AsBeforeStory15()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(watch, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var result = await harness.PublishAsync(upgrade);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok, "its target was published when the link was written; nothing new is held");
    }

    [Fact]
    public async Task ASuperseder_OfAScheduledProduct_MayBeScheduled_ButItsPublishIsHeld_UntilTheTargetIsOut()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.DraftAsync(WeatherPayloads.Watch(), WatchHeadline);
        using (var scope = harness.InA())
        {
            (await scope.Funnel.ScheduleAsync(watch, "2026-12-02T16:00:00Z", null, WeatherDeliveryHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        using (var scope = harness.InA())
        {
            (await scope.Funnel.ScheduleAsync(upgrade, "2026-12-02T17:00:00Z", null, WeatherDeliveryHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok, "only the publish is gated");
        }

        var held = await harness.PublishAsync(upgrade);

        held.Outcome.Should().Be(ContentPublishOutcome.Held);
        held.Errors.Should().Equal(WeatherSupersessionPublishGate.NotPublishedMessage);
    }

    [Fact]
    public async Task ASuperseder_WhoseTargetWasUnscheduled_OrDeletedBeforeItWentOut_IsHeld()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.DraftAsync(WeatherPayloads.Watch(), WatchHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.ScheduleAsync(watch, "2026-12-02T16:00:00Z", null, WeatherDeliveryHarness.Controller);
        }

        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.SoftDeleteAsync(watch, WeatherDeliveryHarness.Controller);
        }

        var held = await harness.PublishAsync(upgrade);

        held.Outcome.Should().Be(ContentPublishOutcome.Held);
        held.Errors.Should().Equal(WeatherSupersessionPublishGate.NotPublishedMessage);
    }

    [Fact]
    public async Task ANewProduct_AndOtherKinds_AreNeverAskedAnything()
    {
        using var harness = WeatherDeliveryHarness.Create();
        using var scope = harness.InA();
        var gate = new WeatherSupersessionPublishGate(scope.Db);
        var item = ChannelRows.ContentItem(harness.ExerciseId, harness.OutletId, "tornado-warning-1");
        item.ChannelId = ChannelVocabulary.Weather;
        item.Kind = ChannelVocabulary.KindWeatherProduct;
        item.PayloadJson = WeatherPayloads.Warning().ToJsonString();
        var publish = new PublishContext { Action = PublishContext.Publish, Origin = "controller", ActingHumanId = "human" };

        (await gate.EvaluateAsync(item, publish)).Allowed.Should().BeTrue("a 'new' product supersedes nothing");

        var upgradeOfUnknown = WeatherPayloads.Warning("upgrade", Guid.NewGuid());
        item.PayloadJson = upgradeOfUnknown.ToJsonString();
        (await gate.EvaluateAsync(item, publish with { Action = PublishContext.Schedule })).Allowed.Should().BeTrue("schedule is not gated");

        item.ChannelId = ChannelVocabulary.News;
        item.Kind = "article";
        (await gate.EvaluateAsync(item, publish)).Allowed.Should().BeTrue("not a weather product");
    }

    [Fact]
    public async Task AnotherExercisesPublishedProduct_IsNeverFound_SoTheGateDecidesNothingAboutIt()
    {
        using var harness = WeatherDeliveryHarness.Create();
        Guid productOfB;
        using (var scopeB = harness.In(harness.OtherExerciseId))
        {
            var item = ChannelRows.ContentItem(harness.OtherExerciseId, harness.OtherOutletId, "tornado-watch-b");
            item.ChannelId = ChannelVocabulary.Weather;
            item.Kind = ChannelVocabulary.KindWeatherProduct;
            item.Status = ChannelVocabulary.StatusDraft;
            item.PublishedScenarioTime = null;
            scopeB.Db.ContentItems.Add(item);
            await scopeB.Db.SaveChangesAsync();
            productOfB = item.Id;
        }

        using var scope = harness.InA();
        var gate = new WeatherSupersessionPublishGate(scope.Db);
        var mine = ChannelRows.ContentItem(harness.ExerciseId, harness.OutletId, "tornado-warning-a");
        mine.ChannelId = ChannelVocabulary.Weather;
        mine.Kind = ChannelVocabulary.KindWeatherProduct;
        mine.PayloadJson = WeatherPayloads.Warning("upgrade", productOfB).ToJsonString();

        var decision = await gate.EvaluateAsync(
            mine, new PublishContext { Action = PublishContext.Publish, Origin = "controller", ActingHumanId = "human" });

        decision.Allowed.Should().BeTrue("B's never-published product is invisible from A's scope (COR-001); validation already refused the link");
    }
}
