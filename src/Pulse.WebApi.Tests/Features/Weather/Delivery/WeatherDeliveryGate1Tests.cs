namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Weather story 04 gate-1 folds (CR-1, CR-2, H-1, M-2, M-3, L-3, L-4), end to end through the real funnel, alert source,
/// weather kinds, planner and observer (in-memory store, central exercise filter; no Docker).
/// </summary>
public sealed class WeatherDeliveryGate1Tests
{
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County until 3:15 PM";
    private const string WatchHeadline = "Tornado Watch for Kestrel County until 7 PM";
    private static readonly DateTimeOffset WarningExpiry = new(2026, 12, 2, 15, 15, 0, TimeSpan.Zero);

    // ---- CR-1: a kind that owns its publish options --------------------------------------------------------

    /// <summary>The options a caller might send with a warning's publish.</summary>
    /// <returns>Label, options JSON, and whether a requested side effect was ignored.</returns>
    public static TheoryData<string, string, bool> SuppliedOptions() => new()
    {
        { "empty object", "{}", false },
        { "both halves null (the staff shell's shape)", "{\"alert\":null,\"pairedPost\":null}", false },
        { "an info alert with other text", "{\"alert\":{\"severity\":\"info\",\"headline\":\"Something else\"}}", true },
        { "a post with other text", "{\"pairedPost\":{\"text\":\"Something else\"}}", true },
    };

    [Theory]
    [MemberData(nameof(SuppliedOptions))]
    public async Task OptionsOnThePublishCall_NeverChangeAWarningsAlert(string label, string json, bool reported)
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        var options = JsonSerializer.Deserialize<PublishOptions>(json, new JsonSerializerOptions(JsonSerializerDefaults.Web));

        ContentPublishResult result;
        using (var scope = harness.InA())
        {
            result = await scope.Funnel.PublishAsync(id, options, WeatherDeliveryHarness.Controller);
        }

        result.Outcome.Should().Be(ContentPublishOutcome.Ok, label);
        AssertTheOneEmergencyAlert(await harness.AlertsAsync(), (await harness.ItemAsync(id)).Headline, label);
        harness.Poster.Posts.Should().ContainSingle(label).Which.Text.Should().Be("Take shelter now.", "the payload's post, not the call's");
        if (reported)
        {
            result.SideEffectWarnings.Should().Contain(ContentPublishService.OwnedOptionsIgnoredMessage, label);
        }
        else
        {
            (result.SideEffectWarnings ?? []).Should().NotContain(ContentPublishService.OwnedOptionsIgnoredMessage, "{0} asks for nothing", label);
        }
    }

    [Fact]
    public async Task OptionsOnAScheduleCall_AreNeverStored_AndCannotSuppressTheAlertAtPublish()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        ContentPublishResult scheduled;
        using (var scope = harness.InA())
        {
            scheduled = await scope.Funnel.ScheduleAsync(
                id, "2026-12-02T14:20:00Z", new PublishOptions { Alert = new PublishAlertOptions { Severity = "info" } }, WeatherDeliveryHarness.Controller);
        }

        scheduled.Outcome.Should().Be(ContentPublishOutcome.Ok);
        scheduled.SideEffectWarnings.Should().Equal(ContentPublishService.OwnedOptionsIgnoredMessage);
        (await harness.ItemAsync(id)).PublishOptionsJson.Should().BeNull("an owning kind never persists supplied options");

        harness.Jump(TimeSpan.FromMinutes(20));
        (await harness.PublishAsync(id)).Outcome.Should().Be(ContentPublishOutcome.Ok);

        AssertTheOneEmergencyAlert(await harness.AlertsAsync(), (await harness.ItemAsync(id)).Headline, "scheduled");
    }

    [Theory]
    [InlineData("{}", false)]
    [InlineData("{\"alert\":null,\"pairedPost\":null}", false)]
    [InlineData("{\"alert\":{\"severity\":\"info\",\"headline\":\"Something else\"},\"pairedPost\":null}", true)]
    public async Task AStoredOptionOnAScheduledWarning_CannotSuppressItsAlert(string stored, bool reported)
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.ScheduleAsync(id, "2026-12-02T14:20:00Z", null, WeatherDeliveryHarness.Controller);
            var row = await scope.Db.ContentItems.SingleAsync(item => item.Id == id);
            row.PublishOptionsJson = stored; // as an inject attach or an earlier build might have left it
            await scope.Db.SaveChangesAsync();
        }

        harness.Jump(TimeSpan.FromMinutes(20));
        var result = await harness.PublishAsync(id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        AssertTheOneEmergencyAlert(await harness.AlertsAsync(), (await harness.ItemAsync(id)).Headline, stored);
        (result.SideEffectWarnings ?? []).Contains(ContentPublishService.OwnedOptionsIgnoredMessage).Should().Be(reported);
    }

    // ---- CR-2: a revise can never drop or hide an active warning --------------------------------------------

    [Fact]
    public async Task ACancelRevisedToTargetAnotherProduct_IsRefused_IssueANewProduct()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var first = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var second = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning for southern Kestrel County");
        var cancelPayload = WeatherPayloads.Warning("cancel", first);
        cancelPayload["delivery"]!["raiseAlert"] = false;
        var cancel = await harness.IssueAsync(cancelPayload, "Tornado Warning cancelled");

        var result = await WeatherDeliveryFunnelTests.TryReviseAsync(
            harness, cancel, "correction", "Tornado Warning cancelled", payload => payload["supersedesContentId"] = second.ToString());

        result.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        result.Errors.Should().Contain(error => error.Contains("supersedesContentId", StringComparison.Ordinal)
            && error.Contains("issue a new product", StringComparison.Ordinal));
        (await harness.ActiveAlertsForAsync(first)).Should().BeEmpty("the cancel still cancels what it named");
        (await harness.ActiveAlertsForAsync(second)).Should().ContainSingle("the other warning keeps its alert");
    }

    [Fact]
    public async Task AnUpdateRevisedToNew_IsRefused_SoItsTargetIsNeverLeftInForceWithNoAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var first = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var update = await harness.IssueAsync(WeatherPayloads.Warning("update", first), "Tornado Warning extended");

        var result = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, update, "correction", "Tornado Warning extended", payload =>
        {
            payload["action"] = "new";
            payload.Remove("supersedesContentId");
        });

        result.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        result.Errors.Should().Contain(error => error.StartsWith("payload.action", StringComparison.Ordinal)
            && error.Contains("issue a new product", StringComparison.Ordinal));
        (await harness.ActiveAlertsForAsync(update)).Should().ContainSingle();
    }

    [Fact]
    public async Task AnOptedOutWatchRevisedIntoAWarning_GetsItsEmergencyAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watchPayload = WeatherPayloads.Watch();
        watchPayload["delivery"]!["raiseAlert"] = false;
        var watch = await harness.IssueAsync(watchPayload, WatchHeadline);
        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty();

        var result = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, watch, "update", "Tornado Warning for Kestrel County", payload =>
        {
            payload["productType"] = "warning";
            payload["ibw"] = WeatherPayloads.Warning()["ibw"]!.DeepClone();
            payload["delivery"]!["raiseAlert"] = true;
        });

        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
        var alert = (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("a non-cancel warning always carries its alert").Which;
        alert.Severity.Should().Be("emergency");
        alert.Headline.Should().Be((await harness.ItemAsync(watch)).Headline);
    }

    [Fact]
    public async Task AWatchRevised_CarriesAnAlertExactlyWhenItNowAsksForOne()
    {
        // Fresh-review M-A: the bar converges on the product. A revise that switches the watch's alert on raises it; one that
        // switches it off clears it.
        using var harness = WeatherDeliveryHarness.Create();
        var watchPayload = WeatherPayloads.Watch();
        watchPayload["delivery"]!["raiseAlert"] = false;
        var watch = await harness.IssueAsync(watchPayload, WatchHeadline);

        var on = await WeatherDeliveryFunnelTests.TryReviseAsync(
            harness, watch, "correction", "Tornado Watch for Kestrel County until 8 PM", payload => payload["delivery"]!["raiseAlert"] = true);
        on.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle().Which.Severity.Should().Be("advisory");

        var off = await WeatherDeliveryFunnelTests.TryReviseAsync(
            harness, watch, "correction", "Tornado Watch for Kestrel County until 8 PM", payload => payload["delivery"]!["raiseAlert"] = false);
        off.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty();
    }

    // ---- H-1: the headline an alert can carry verbatim -------------------------------------------------------

    [Fact]
    public async Task AWeatherProductHeadline_IsHeldTo200CodePoints_OnCreateAndRevise()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var at200 = new string('W', 200);
        var at201 = new string('W', 201);

        using (var scope = harness.InA())
        {
            (await scope.Funnel.CreateDraftAsync(harness.Request(WeatherPayloads.Warning(), at200), WeatherDeliveryHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
            var refused = await scope.Funnel.CreateDraftAsync(harness.Request(WeatherPayloads.Warning(), at201), WeatherDeliveryHarness.Controller);
            refused.Outcome.Should().Be(ContentPublishOutcome.Invalid);
            refused.Errors.Should().Contain(error => error.StartsWith("headline", StringComparison.Ordinal) && error.Contains("200", StringComparison.Ordinal));
        }

        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), at200);
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Headline.Should().Be(at200, "200 fits the alert verbatim");
        harness.Poster.Posts.Should().OnlyContain(post => post.Text!.Length <= 280);

        (await WeatherDeliveryFunnelTests.TryReviseAsync(harness, warning, "correction", at201)).Outcome.Should().Be(ContentPublishOutcome.Invalid);
        (await WeatherDeliveryFunnelTests.TryReviseAsync(harness, warning, "correction", new string('V', 200))).Outcome.Should().Be(ContentPublishOutcome.Ok);
    }

    [Fact]
    public async Task AnOverLongHeadline_CanNoLongerClearASupersededAlertAndRaiseNone()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsyncOrNull(WeatherPayloads.Warning("upgrade", watch), new string('U', 250));

        upgrade.Should().BeNull("the 250-character upgrade is refused at write, before anything is cleared");
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("the watch keeps its alert");
    }

    // ---- M-2: concurrent lifecycle steps -----------------------------------------------------------------------

    [Fact]
    public async Task TwoConcurrentLifecycleSteps_NeverStackAlerts()
    {
        using var harness = WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<IAlertRaiser>();
            services.AddScoped<IAlertRaiser>(provider => new SlowAlertRaiser(provider.GetRequiredService<AlertService>()));
        });
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller);
            var row = await scope.Db.ContentItems.SingleAsync(item => item.Id == warning);
            row.Status = "published"; // as a restore leaves it (RetractedScenarioTime kept)
            await scope.Db.SaveChangesAsync();
        }

        var restored = await harness.ItemAsync(warning);
        using var first = harness.InA();
        using var second = harness.InA();
        await Task.WhenAll(
            Observer(first).OnPublishedAsync(restored),
            Observer(second).OnPublishedAsync(restored));

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("the per-exercise gate serializes read-then-raise");
    }

    // ---- M-3: a restore before the site can see the product again -------------------------------------------

    [Fact]
    public async Task ARestoreAfterABackwardJump_StillGivesTheWarningItsAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        harness.Jump(TimeSpan.FromMinutes(30));
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline); // published 14:31
        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller);
        }

        harness.Clock.Start(harness.ExerciseId, WeatherDeliveryHarness.ScenarioStart, TimeZoneInfo.Utc); // back to 14:00
        using (var scope = harness.InA())
        {
            (await scope.Funnel.RestoreAsync(warning, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle(
            "like D-03-4, a warning's alert stays through a backward jump, so a restore brings it back even before the site shows it");
    }

    // ---- L-3: publish order decides; the paused-clock tie-break is pinned -----------------------------------

    [Fact]
    public async Task OnAPausedClock_TheSlugTieBreakDecides_ExactlyAsOnTheSite()
    {
        // Same publish AND creation instant: story 03's NewestFirst falls to the slug (ordinal; the smaller is "newer").
        using var retires = WeatherDeliveryHarness.Create();
        retires.AdvanceBetweenIssuances = false;
        var watchA = await retires.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch for Kestrel County");
        await retires.IssueAsync(WeatherPayloads.Warning("upgrade", watchA), "A tornado warning upgrade"); // "a-..." < "tornado-..."
        (await retires.ActiveAlertsForAsync(watchA)).Should().BeEmpty("the upgrade's slug sorts first, so it is the newer");

        using var keeps = WeatherDeliveryHarness.Create();
        keeps.AdvanceBetweenIssuances = false;
        var watchB = await keeps.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch for Kestrel County");
        await keeps.IssueAsync(WeatherPayloads.Warning("upgrade", watchB), "Zulu tornado warning upgrade"); // "zulu-..." > "tornado-..."
        (await keeps.ActiveAlertsForAsync(watchB)).Should().ContainSingle("the upgrade's slug sorts last, so it is not newer (D-03-11)");
    }

    [Fact]
    public async Task WithTheClockMoving_PublishOrderDecides_WhateverTheSlugs()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch for Kestrel County");
        await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), "Zulu tornado warning upgrade");

        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty("published a minute later, the upgrade is the newer");
    }

    // ---- L-4: an inject-origin item with no inject id -------------------------------------------------------

    [Fact]
    public async Task AnInjectOriginItemWithNoInjectId_StillHasItsAlertCleared()
    {
        using var harness = WeatherDeliveryHarness.Create();
        Guid id;
        using (var scope = harness.InA())
        {
            var created = await scope.Funnel.CreateDraftAsync(
                harness.Request(WeatherPayloads.Warning(), WarningHeadline),
                new ContentCaller { Origin = "inject", ActingHumanId = "human-controller", InjectId = Guid.NewGuid() });
            id = Guid.Parse(created.Item!.Id);
        }

        (await harness.PublishAsync(id)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        using (var scope = harness.InA())
        {
            var row = await scope.Db.ContentItems.SingleAsync(item => item.Id == id);
            row.InjectId = null;
            await scope.Db.SaveChangesAsync();
            await scope.Funnel.RetractAsync(id, WeatherDeliveryHarness.Controller);
        }

        (await harness.ActiveAlertsForAsync(id)).Should().BeEmpty("the fallback attribution is one the alert source accepts");
        (await harness.EventsAsync()).Single(e => e.EventType == "alert_cleared").Actor.ActingHumanId.Should().Be("human-controller");
    }

    private static WeatherPublishedObserver Observer(WeatherDeliveryHarness.Scope scope) =>
        scope.Services.GetServices<IContentPublishedObserver>().OfType<WeatherPublishedObserver>().Single();

    private static void AssertTheOneEmergencyAlert(System.Collections.Generic.IReadOnlyList<Pulse.WebApi.Data.Entities.ChannelAlert> alerts, string headline, string because)
    {
        var alert = alerts.Should().ContainSingle("exactly one alert ({0})", because).Which;
        alert.Severity.Should().Be("emergency", because);
        alert.Headline.Should().Be(headline, "the headline verbatim ({0})", because);
        alert.ExpiresScenarioTime.Should().Be(WarningExpiry, because);
    }

    /// <summary>The real alert source, with a pause before each raise so two lifecycle steps can interleave.</summary>
    private sealed class SlowAlertRaiser(IAlertRaiser inner) : IAlertRaiser
    {
        public async Task<AlertDto> RaiseAsync(AlertRaise raise, ContentCaller caller, CancellationToken cancellationToken = default)
        {
            await Task.Delay(50, cancellationToken);
            return await inner.RaiseAsync(raise, caller, cancellationToken);
        }

        public Task<bool> ClearAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.ClearAsync(id, caller, cancellationToken);
    }
}
