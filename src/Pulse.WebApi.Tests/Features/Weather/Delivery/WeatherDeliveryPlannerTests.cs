namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Text.Json.Nodes;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.DayWord;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Weather story 04: the planner that turns a product's stored <c>delivery</c> block into the funnel's publish options
/// (FC-7a step 3), including the forced warning alert, the headline-verbatim post default and the stale-on-jump guard.
/// Pure (a stub clock); the funnel-level behaviour is <see cref="WeatherDeliveryFunnelTests"/>.
/// </summary>
public sealed class WeatherDeliveryPlannerTests
{
    private const string Headline = "Tornado Warning for northern Kestrel County until 3:15 PM";

    private static readonly DateTimeOffset BeforeExpiry = new(2026, 12, 2, 14, 30, 0, TimeSpan.Zero);

    // The Warning() fixture expires at 2026-12-02T15:15:00Z.
    private static readonly DateTimeOffset AtExpiry = new(2026, 12, 2, 15, 15, 0, TimeSpan.Zero);

    [Fact]
    public void AWarning_RaisesEmergency_WithItsExpiry_AndLeavesTheHeadlineToTheFunnel()
    {
        var options = Plan(WeatherPayloads.Warning(), BeforeExpiry);

        options!.Alert.Should().NotBeNull();
        options.Alert!.Severity.Should().Be("emergency");
        options.Alert.ExpiresScenarioTime.Should().Be("2026-12-02T15:15:00-00:00", "the product's expiry, as stored");
        options.Alert.Headline.Should().BeNull("the funnel then raises with ContentItem.Headline itself, verbatim (no paraphrase)");
        options.SkippedSideEffects.Should().BeNull();
    }

    [Fact]
    public void AStoredWarningWithItsAlertSwitchedOff_StillRaises_ThroughTheDescriptor()
    {
        var stored = WeatherPayloads.Warning();
        stored["delivery"]!["raiseAlert"] = false;
        var descriptor = new WeatherProductDescriptor(new WeatherDeliveryPlanner(new StubExerciseClock(BeforeExpiry)));

        var options = descriptor.ResolvePublishOptions(Item(stored));

        options!.Alert!.Severity.Should().Be("emergency", "a warning always raises its alert (D4-010), whatever the row says");
    }

    [Fact]
    public void AWatchWithNoDeliveryBlock_DefaultsToRaisingAnAdvisory()
    {
        var watch = WeatherPayloads.Watch();
        watch.Remove("delivery");

        var options = Plan(watch, BeforeExpiry);

        options!.Alert!.Severity.Should().Be("advisory");
        options.PairedPost.Should().BeNull("the stored default is no post (the editor pre-fills its own, Q2)");
    }

    [Fact]
    public void AnAdvisory_RaisesInfo()
    {
        var advisory = WeatherPayloads.Watch();
        advisory["productType"] = "advisory";

        Plan(advisory, BeforeExpiry)!.Alert!.Severity.Should().Be("info");
    }

    [Fact]
    public void AWatchThatOptedOut_RaisesNoAlert()
    {
        var watch = WeatherPayloads.Watch();
        watch["delivery"]!["raiseAlert"] = false;

        var options = Plan(watch, BeforeExpiry);

        options!.Alert.Should().BeNull("only watch/advisory may opt out, and this one did");
        options.PairedPost.Should().NotBeNull();
    }

    [Fact]
    public void ACancel_RaisesNoAlert_EvenForAWarning()
    {
        var cancel = WeatherPayloads.Warning("cancel", Guid.NewGuid());
        cancel["delivery"]!["raiseAlert"] = true;

        Plan(cancel, BeforeExpiry)!.Alert.Should().BeNull("a cancel clears the earlier alert and raises none (D-03-1)");
    }

    [Fact]
    public void AnEnabledPostWithNoText_IsTheHeadlineVerbatim()
    {
        var options = Plan(WeatherPayloads.Watch(), BeforeExpiry);

        options!.PairedPost!.Text.Should().Be(Headline, "D4-011 #10: the post defaults to the product headline verbatim");
    }

    [Fact]
    public void AnEnabledPostWithEditedText_UsesTheText()
    {
        Plan(WeatherPayloads.Warning(), BeforeExpiry)!.PairedPost!.Text.Should().Be("Take shelter now.");
    }

    [Fact]
    public void ADisabledPost_MakesNoPost()
    {
        var watch = WeatherPayloads.Watch();
        watch["delivery"]!["post"]!["enabled"] = false;

        Plan(watch, BeforeExpiry)!.PairedPost.Should().BeNull();
    }

    [Fact]
    public void AStaleProduct_RaisesNoAlertAndMakesNoPost_AndSaysSo()
    {
        var options = Plan(WeatherPayloads.Warning(), AtExpiry);

        options!.Alert.Should().BeNull("expires <= scenario now: the stale-on-jump guard");
        options.PairedPost.Should().BeNull();
        options.SkippedSideEffects.Should().Equal(
            WeatherDeliveryPlanner.AlertSkippedStaleMessage, WeatherDeliveryPlanner.PostSkippedStaleMessage);
        WeatherDeliveryPlanner.AlertSkippedStaleMessage.Should().StartWith("alert: skipped_stale");
        WeatherDeliveryPlanner.PostSkippedStaleMessage.Should().StartWith("post: skipped_stale");
    }

    [Fact]
    public void AStaleProduct_ReportsOnlyWhatItWouldHaveDone()
    {
        var watch = WeatherPayloads.Watch();
        watch["delivery"]!["raiseAlert"] = false;
        watch["expiresScenarioTime"] = "2026-12-02T14:00:00Z";

        Plan(watch, BeforeExpiry)!.SkippedSideEffects.Should().Equal(WeatherDeliveryPlanner.PostSkippedStaleMessage);
    }

    [Fact]
    public void AnUnstartedClock_JudgesNothingStale_NeverTheWallClock()
    {
        Plan(WeatherPayloads.Warning(), now: null)!.Alert.Should().NotBeNull("with no scenario now nothing is decided stale (COR-053)");
    }

    [Fact]
    public void NothingRequested_IsNoOptions()
    {
        var watch = WeatherPayloads.Watch();
        watch["delivery"] = new JsonObject { ["raiseAlert"] = false, ["post"] = new JsonObject { ["enabled"] = false } };

        Plan(watch, BeforeExpiry).Should().BeNull();
    }

    private static PublishOptions? Plan(JsonObject payload, DateTimeOffset? now)
    {
        var product = WeatherPayloadReader.ReadProduct(payload, fromStore: true, []);
        product.Should().NotBeNull("the fixture is a valid stored product");
        return new WeatherDeliveryPlanner(new StubExerciseClock(now)).Plan(Item(payload), product!);
    }

    private static ContentItem Item(JsonObject payload)
    {
        var item = ChannelRows.ContentItem(Guid.NewGuid(), Guid.NewGuid(), "tornado-warning-1");
        item.ChannelId = ChannelVocabulary.Weather;
        item.Kind = ChannelVocabulary.KindWeatherProduct;
        item.Headline = Headline;
        item.PayloadJson = payload.ToJsonString();
        return item;
    }
}
