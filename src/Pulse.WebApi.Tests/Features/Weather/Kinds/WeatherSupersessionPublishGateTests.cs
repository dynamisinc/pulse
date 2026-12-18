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
/// target has not gone out (or went out under another permalink, or cannot be found at all), and changes nothing for a chain that names a product already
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

    [Theory]
    [InlineData("unschedule")]
    [InlineData("delete")]
    public async Task ASuperseder_WhoseTargetWasUnscheduled_OrDeletedBeforeItWentOut_IsHeld(string planner)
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
            var undone = planner == "unschedule"
                ? await scope.Funnel.UnscheduleAsync(watch, WeatherDeliveryHarness.Controller)
                : await scope.Funnel.SoftDeleteAsync(watch, WeatherDeliveryHarness.Controller);
            undone.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", undone.Errors));
        }

        var held = await harness.PublishAsync(upgrade);

        held.Outcome.Should().Be(ContentPublishOutcome.Held);
        held.Errors.Should().Equal(WeatherSupersessionPublishGate.NotPublishedMessage);
        (await harness.ItemAsync(upgrade)).Status.Should().Be(ChannelVocabulary.StatusDraft, "state unchanged");
    }

    [Fact]
    public async Task APublishedSuperseder_CannotBeRevised_ToRelinkToAScheduledProduct()
    {
        // Gate 1 (W-4): story 15 lets only a draft or scheduled write name a scheduled product; a revise is a published write.
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        (await harness.PublishAsync(upgrade)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        var scheduledWatch = await harness.DraftAsync(WeatherPayloads.Watch(), "Tornado Watch for southern Kestrel County");
        using (var scope = harness.InA())
        {
            (await scope.Funnel.ScheduleAsync(scheduledWatch, "2026-12-02T18:00:00Z", null, WeatherDeliveryHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var before = await harness.ItemAsync(upgrade);
        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(
            harness, upgrade, "correction", WarningHeadline, payload => payload["supersedesContentId"] = scheduledWatch.ToString());

        revised.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        revised.Errors.Should().Contain("payload.supersedesContentId: must name a published weather product in this exercise");
        var after = await harness.ItemAsync(upgrade);
        after.PayloadJson.Should().Be(before.PayloadJson, "the published link is untouched");
        after.Version.Should().Be(before.Version);
    }

    [Fact]
    public async Task ASuperseder_ThatHasAlreadyExpired_MayBeScheduled_ButItsPublishIsHeld_AndTheWatchKeepsItsAlert()
    {
        // Story 15 Gate 2 (CR-1), for every chain: going out expired it would raise nothing (story 04's stale guard) yet still
        // retire the in-force watch on the site and the bar.
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        harness.Jump(TimeSpan.FromMinutes(90)); // past the upgrade's expiry, inside the watch's
        using (var scope = harness.InA())
        {
            (await scope.Funnel.ScheduleAsync(upgrade, "2026-12-02T16:00:00Z", null, WeatherDeliveryHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok, "only the publish is gated");
        }

        var held = await harness.PublishAsync(upgrade);

        held.Outcome.Should().Be(ContentPublishOutcome.Held);
        held.Errors.Should().Equal(WeatherSupersessionPublishGate.ExpiredMessage);
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle();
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
        var unknown = await gate.EvaluateAsync(item, publish);
        unknown.Allowed.Should().BeFalse("a link that cannot be checked is held, never let out unverified (Gate 1, S-1)");
        unknown.Reason.Should().Be(WeatherSupersessionPublishGate.UnknownTargetMessage);

        item.ChannelId = ChannelVocabulary.News;
        item.Kind = "article";
        (await gate.EvaluateAsync(item, publish)).Allowed.Should().BeTrue("not a weather product");
    }

    [Fact]
    public async Task AnotherExercisesProduct_IsNeverFound_SoThePublishIsHeld_FailClosed()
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

        decision.Allowed.Should().BeFalse("B's product is invisible from A's scope (COR-001), so the link cannot be checked and is held");
        decision.Reason.Should().Be(WeatherSupersessionPublishGate.UnknownTargetMessage, "the reason never names or describes B's product");
    }
}
