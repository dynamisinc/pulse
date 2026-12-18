namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Weather story 04 (#755), end to end through the REAL funnel, alert source, weather kinds, planner and observer (in-memory
/// store with the central exercise filter; no Docker). Each test maps to an acceptance criterion; the paired poster is the
/// recording seam here; <see cref="WeatherDeliveryRealPosterTests"/> re-proves the post ACs with F18's real poster.
/// </summary>
public sealed class WeatherDeliveryFunnelTests
{
    private const string WatchHeadline = "Tornado Watch for Kestrel County until 7 PM";
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County until 3:15 PM";

    // ---- AC "Raise through IAlertRaiser" ----------------------------------------------------------------------

    [Fact]
    public async Task PublishingAWarning_RaisesOneEmergencyAlert_HeadlineVerbatim_LinkedByAlertId()
    {
        using var harness = WeatherDeliveryHarness.Create();

        var id = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        var item = await harness.ItemAsync(id);
        var alert = (await harness.AlertsAsync()).Should().ContainSingle("exactly one alert per issuance").Which;
        alert.Severity.Should().Be("emergency");
        alert.Headline.Should().Be(item.Headline, "the alert message is ContentItem.Headline verbatim");
        alert.Href.Should().Be($"/weather/weather-desk/{item.Slug}");
        alert.SourceChannel.Should().Be("weather");
        alert.SourceContentId.Should().Be(id);
        alert.ExpiresScenarioTime.Should().Be(new DateTimeOffset(2026, 12, 2, 15, 15, 0, TimeSpan.Zero));
        item.AlertId.Should().Be(alert.Id, "the funnel links the alert on the item");
    }

    [Theory]
    [InlineData("tornado")]
    [InlineData("dense_fog")]
    [InlineData("extreme_heat")]
    [InlineData("other")]
    public async Task AWarning_ForAnyHazard_RaisesEmergency(string hazard)
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = WeatherPayloads.Warning();
        warning["hazard"] = hazard;

        await harness.IssueAsync(warning, WarningHeadline);

        (await harness.AlertsAsync()).Should().ContainSingle().Which.Severity.Should().Be("emergency");
    }

    [Fact]
    public async Task AHeadlineWithMarkup_IsTheSameStoredStringOnTheAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();

        var id = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning: <b>take cover</b> now — Kestrel “North”");

        var item = await harness.ItemAsync(id);
        (await harness.AlertsAsync()).Single().Headline.Should().Be(item.Headline, "one stored string, never transformed");
    }

    [Fact]
    public async Task AWarningWithItsAlertSwitchedOff_IsRejectedByTheServer()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = WeatherPayloads.Warning();
        warning["delivery"]!["raiseAlert"] = false;

        using var scope = harness.InA();
        var result = await scope.Funnel.CreateDraftAsync(harness.Request(warning, WarningHeadline), WeatherDeliveryHarness.Controller);

        result.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        result.Errors.Should().Contain(error => error.Contains("delivery.raiseAlert", StringComparison.Ordinal));
    }

    [Fact]
    public async Task AWatch_RaisesAnAdvisoryByDefault_AndAnOptedOutWatchRaisesNone()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var optedOut = WeatherPayloads.Watch();
        optedOut["delivery"]!["raiseAlert"] = false;

        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var quiet = await harness.IssueAsync(optedOut, "Tornado Watch for the south county");

        (await harness.AlertsAsync()).Should().ContainSingle().Which.Should().Match<ChannelAlert>(
            alert => alert.SourceContentId == watch && alert.Severity == "advisory");
        (await harness.ItemAsync(quiet)).AlertId.Should().BeNull();
    }

    // ---- AC "Lifecycle replaces, never stacks duplicates" ----------------------------------------------------

    [Fact]
    public async Task AnUpgrade_ClearsTheWatchAlert_AndRaisesTheWarning()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);

        var warning = await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);

        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty("the superseded watch's alert is cleared");
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Severity.Should().Be("emergency");
        (await harness.AlertsAsync()).Count(alert => alert.ClearedScenarioTime is null).Should().Be(1, "replaced, never stacked");
    }

    [Fact]
    public async Task AnUpdate_ReplacesTheWarningAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var first = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        var update = await harness.IssueAsync(WeatherPayloads.Warning("update", first), "Tornado Warning extended for northern Kestrel County");

        (await harness.ActiveAlertsForAsync(first)).Should().BeEmpty();
        (await harness.ActiveAlertsForAsync(update)).Should().ContainSingle();
        (await harness.AlertsAsync()).Count(alert => alert.ClearedScenarioTime is null).Should().Be(1);
    }

    [Fact]
    public async Task ACancel_ClearsItsTargetsAlert_AndRaisesNone()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var cancelPayload = WeatherPayloads.Warning("cancel", warning);
        cancelPayload["delivery"]!["raiseAlert"] = false;

        var cancel = await harness.IssueAsync(cancelPayload, "Tornado Warning cancelled for northern Kestrel County");

        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty("D-03-1: a cancel clears its target's alert");
        (await harness.AlertsAsync()).Should().NotContain(alert => alert.SourceContentId == cancel, "and raises none");
        (await harness.ItemAsync(cancel)).AlertId.Should().BeNull();
    }

    [Fact]
    public async Task RetractingAProduct_ClearsItsAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();
        (await harness.EventsAsync()).Count(e => e.EventType == "alert_cleared").Should().Be(1);
    }

    [Fact]
    public async Task SoftDeletingAPublishedProduct_ClearsItsAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        using (var scope = harness.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(warning, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();
    }

    [Fact]
    public async Task RetractingTheUpgrade_UnSupersedesTheWatch_AndItsAlertComesBack()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var warning = await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();
        var back = (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("D-03-2: a retracted superseder un-supersedes").Which;
        back.Severity.Should().Be("advisory");
        back.Headline.Should().Be(WatchHeadline);
    }

    [Fact]
    public async Task RetractingACancel_GivesTheWarningItsAlertBack()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var cancelPayload = WeatherPayloads.Warning("cancel", warning);
        cancelPayload["delivery"]!["raiseAlert"] = false;
        var cancel = await harness.IssueAsync(cancelPayload, "Tornado Warning cancelled");

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(cancel, WeatherDeliveryHarness.Controller);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("an active warning is never dropped")
            .Which.Severity.Should().Be("emergency");
    }

    [Fact]
    public async Task RestoringARetractedWarning_RaisesItsAlertAgain_Once()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller);
        }

        using (var scope = harness.InA())
        {
            (await scope.Funnel.RestoreAsync(warning, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("the site shows it again, so the bar does");
    }

    [Fact]
    public async Task ACorrectionThatChangesTheHeadline_ReplacesTheAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var before = (await harness.ActiveAlertsForAsync(warning)).Single();

        await ReviseAsync(harness, warning, "correction", "Tornado Warning for northern Kestrel County until 3:30 PM");

        var item = await harness.ItemAsync(warning);
        var now = (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("replaced, never stacked").Which;
        now.Id.Should().NotBe(before.Id);
        now.Headline.Should().Be(item.Headline, "the alert and the headline never diverge");
        now.Severity.Should().Be("emergency");
    }

    [Fact]
    public async Task ARevisionThatKeepsTheHeadline_KeepsTheAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var before = (await harness.ActiveAlertsForAsync(warning)).Single();

        await ReviseAsync(harness, warning, "correction", WarningHeadline);

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Id.Should().Be(before.Id);
    }

    [Fact]
    public async Task ABackwardJump_ClearsNothing_AndASupersederOlderThanItsTarget_RetiresNothing()
    {
        using var harness = WeatherDeliveryHarness.Create();
        harness.Jump(TimeSpan.FromMinutes(30)); // 14:30
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var raised = (await harness.ActiveAlertsForAsync(warning)).Single();

        // Backward jump (the clock restarted earlier, 14:00): D-03-4, alerts already raised stay.
        harness.Clock.Start(harness.ExerciseId, WeatherDeliveryHarness.ScenarioStart, TimeZoneInfo.Utc);
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("a backward jump never clears an alert");

        // An update published at 14:00 names the 14:30 warning: OLDER than its target, so it supersedes nothing (D-03-11).
        await harness.IssueAsync(WeatherPayloads.Warning("update", warning), "Tornado Warning update");
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle();

        // Once both are visible again, the lifecycle still treats the warning as in force (a revise keeps its alert).
        harness.Jump(TimeSpan.FromMinutes(45)); // 14:45
        await ReviseAsync(harness, warning, "correction", WarningHeadline);

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("a superseder must be newer than its target")
            .Which.Id.Should().Be(raised.Id);
    }

    // ---- AC "Stale-on-jump guard" -----------------------------------------------------------------------------

    [Fact]
    public async Task AScheduledProductCarriedPastItsExpiry_PublishesWithNoAlertAndNoPost_AndSaysSo()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        using (var scope = harness.InA())
        {
            (await scope.Funnel.ScheduleAsync(id, "2026-12-02T14:30:00Z", null, WeatherDeliveryHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        harness.Jump(TimeSpan.FromMinutes(90)); // 15:30, past the 15:15 expiry
        var result = await RunnerPublishAsync(harness, id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ItemAsync(id)).Status.Should().Be("published", "it still reaches the site and its history");
        (await harness.AlertsAsync()).Should().BeEmpty();
        harness.Poster.Posts.Should().BeEmpty();
        result.SideEffectWarnings.Should().BeEquivalentTo(
            [WeatherDeliveryPlanner.AlertSkippedStaleMessage, WeatherDeliveryPlanner.PostSkippedStaleMessage]);
    }

    // ---- AC "@WeatherDesk post" -------------------------------------------------------------------------------

    [Fact]
    public async Task AnEnabledPost_IsTheHeadlineVerbatim_AndLinkedByPairedPostId()
    {
        using var harness = WeatherDeliveryHarness.Create();

        var id = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);

        var item = await harness.ItemAsync(id);
        harness.Poster.Posts.Should().ContainSingle().Which.Text.Should().Be(item.Headline);
        item.PairedPostId.Should().Be(harness.Poster.Returns);
    }

    [Fact]
    public async Task AnEditedPost_IsSanitizedOnIngest_AndPostedAsStored()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = WeatherPayloads.Watch();
        watch["delivery"]!["post"]!["text"] = "<script>alert(1)</script>Review your <b>shelter</b> plan.";

        await harness.IssueAsync(watch, WatchHeadline);

        var text = harness.Poster.Posts.Single().Text;
        text.Should().NotContain("<").And.NotContain("alert(1)");
        text.Should().Contain("Review your shelter plan.");
    }

    [Fact]
    public async Task APostText_IsBoundedIn280CodePoints()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var fits = WeatherPayloads.Watch();
        fits["delivery"]!["post"]!["text"] = string.Concat(Enumerable.Repeat("\U0001F32A", 280));
        var over = WeatherPayloads.Watch();
        over["delivery"]!["post"]!["text"] = string.Concat(Enumerable.Repeat("\U0001F32A", 281));

        using var scope = harness.InA();
        (await scope.Funnel.CreateDraftAsync(harness.Request(fits, WatchHeadline), WeatherDeliveryHarness.Controller))
            .Outcome.Should().Be(ContentPublishOutcome.Ok, "280 code points fit, though they are 560 UTF-16 units");
        var refused = await scope.Funnel.CreateDraftAsync(harness.Request(over, WatchHeadline), WeatherDeliveryHarness.Controller);
        refused.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        refused.Errors.Should().Contain(error => error.Contains("delivery.post.text", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ADisabledPost_IsNeverMade()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = WeatherPayloads.Watch();
        watch["delivery"]!["post"]!["enabled"] = false;

        await harness.IssueAsync(watch, WatchHeadline);

        harness.Poster.Posts.Should().BeEmpty();
    }

    [Fact]
    public async Task NoPairedPersona_NeverBlocksThePublish()
    {
        using var harness = WeatherDeliveryHarness.Create();
        harness.Poster.Returns = null;
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        var result = await harness.PublishAsync(id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().Equal(ContentPublishService.NoPairedPersonaMessage);
        var item = await harness.ItemAsync(id);
        item.PairedPostId.Should().BeNull();
        item.AlertId.Should().NotBeNull("the alert is unaffected by the post outcome");
    }

    [Fact]
    public async Task APosterFailure_NeverBlocksThePublish_AndLogsOneLine()
    {
        using var harness = WeatherDeliveryHarness.Create();
        harness.PosterThrows = true;
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        var result = await harness.PublishAsync(id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().Equal(ContentPublishService.PairedPostFailedMessage);
        var item = await harness.ItemAsync(id);
        item.Status.Should().Be("published");
        item.AlertId.Should().NotBeNull();
        harness.ThrowingPoster.Calls.Should().Be(1, "never retried silently");
        harness.Logs.Entries.Count(entry => entry.Level >= LogLevel.Warning).Should().Be(1, "one log line for the failed post");
    }

    // ---- AC "Scheduled options survive" -----------------------------------------------------------------------

    [Fact]
    public async Task AScheduledProduct_GetsItsAlertAndPostAtPublish_FromTheStoredPayload()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        using (var scope = harness.InA())
        {
            await scope.Funnel.ScheduleAsync(id, "2026-12-02T14:20:00Z", null, WeatherDeliveryHarness.Controller);
        }

        (await harness.ItemAsync(id)).PublishOptionsJson.Should().BeNull("no dialog: the payload's delivery block is the decision");
        harness.Jump(TimeSpan.FromMinutes(20));

        var result = await RunnerPublishAsync(harness, id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().BeNull();
        var item = await harness.ItemAsync(id);
        var alert = (await harness.AlertsAsync()).Should().ContainSingle().Which;
        item.AlertId.Should().Be(alert.Id);
        item.PairedPostId.Should().Be(harness.Poster.Returns);
        harness.Poster.Posts.Single().Text.Should().Be("Take shelter now.");
    }

    [Fact]
    public async Task AnInjectFire_GetsTheSameDeliveryAsAStaffPublish()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        var injectId = Guid.NewGuid();

        var result = await RunnerPublishAsync(
            harness, id, new ContentCaller { Origin = "inject", ActingHumanId = "human-controller", InjectId = injectId });

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        var alert = (await harness.AlertsAsync()).Should().ContainSingle().Which;
        alert.Origin.Should().Be("inject");
        (await harness.ItemAsync(id)).AlertId.Should().Be(alert.Id);
    }

    // ---- AC "Telemetry, isolation" ----------------------------------------------------------------------------

    [Theory]
    [InlineData("controller", null)]
    [InlineData("inject", "inject")]
    public async Task AnIssuance_EmitsExactlyOneContentPublishedAndOneAlertIssued_WithTheActingHumanAndOrigin(
        string origin, string? envelopeOrigin)
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        var injectId = origin == "inject" ? Guid.NewGuid() : (Guid?)null;

        var result = await harness.PublishAsync(id, new ContentCaller { Origin = origin, ActingHumanId = "human-forecaster", InjectId = injectId });

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        var events = await harness.EventsAsync();
        var published = events.Should().ContainSingle(e => e.EventType == "content_published").Which;
        var issued = events.Should().ContainSingle(e => e.EventType == "alert_issued").Which;
        foreach (var telemetry in new[] { published, issued })
        {
            telemetry.Actor.ActingHumanId.Should().Be("human-forecaster", "{0}: the acting human of the publish call", telemetry.EventType);

            // The v0 envelope maps a controller action to NO origin (the system actor + acting human say staff did it).
            telemetry.Origin.Should().Be(envelopeOrigin, "{0}: origin is the publish call's, on the v0 union", telemetry.EventType);
            telemetry.InjectId.Should().Be(injectId?.ToString());
        }
    }

    [Fact]
    public async Task TheParticipantAlert_NeverSaysWhoIssuedIt()
    {
        using var harness = WeatherDeliveryHarness.Create();
        await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        using var scope = harness.InA();
        var active = await scope.Services.GetRequiredService<AlertReader>().GetActiveAsync();

        var wire = JsonSerializer.Serialize(active);
        active!.Alerts.Should().ContainSingle();
        wire.Should().NotContain("human-forecaster").And.NotContain("controller", "XC-002: no issuer, no origin on the participant alert");
    }

    [Fact]
    public async Task TheSchedulerBackgroundScope_RunsTheSideEffectsInsideTheExercise()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        await RunnerPublishAsync(harness, id);

        (await harness.AlertsAsync()).Should().ContainSingle().Which.ExerciseId.Should().Be(harness.ExerciseId);
        (await harness.AlertsAsync(harness.OtherExerciseId)).Should().BeEmpty("nothing reaches another exercise");
    }

    [Fact]
    public async Task AnotherExercise_CannotPublishThisProduct_OrRaiseItsAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        using (var other = harness.In(harness.OtherExerciseId))
        {
            (await other.Funnel.PublishAsync(id, null, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.NotFound);
        }

        using (var none = harness.In(null))
        {
            (await none.Funnel.PublishAsync(id, null, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.NotFound, "fail closed");
        }

        (await harness.AlertsAsync()).Should().BeEmpty();
        (await harness.AlertsAsync(harness.OtherExerciseId)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheLifecycle_NeverTouchesAnotherExercisesAlerts()
    {
        using var harness = WeatherDeliveryHarness.Create();
        Guid otherAlert;
        using (var other = harness.In(harness.OtherExerciseId))
        {
            var raised = await other.Services.GetRequiredService<IAlertRaiser>().RaiseAsync(
                new AlertRaise { Severity = "emergency", Headline = "B's warning", SourceChannel = "weather", SourceContentId = Guid.NewGuid() },
                WeatherDeliveryHarness.Controller);
            otherAlert = Guid.Parse(raised.Id);
        }

        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        await harness.IssueAsync(WeatherPayloads.Warning("update", warning), "Tornado Warning update");
        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller);
        }

        (await harness.AlertsAsync(harness.OtherExerciseId)).Should().ContainSingle(alert => alert.Id == otherAlert)
            .Which.ClearedScenarioTime.Should().BeNull();
    }

    [Fact]
    public async Task TheObserver_InAScopeThatIsNotTheItemsExercise_DoesNothing_AndInItsOwnScope_Clears()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        // Retract the row IN THE DATABASE (not a detached copy), without the funnel, so only the observer can clear.
        using (var a = harness.InA())
        {
            var row = await a.Db.ContentItems.SingleAsync(item => item.Id == warning);
            row.Status = "retracted";
            row.RetractedScenarioTime = WeatherDeliveryHarness.ScenarioStart.AddHours(1);
            await a.Db.SaveChangesAsync();
        }

        var retracted = await harness.ItemAsync(warning);
        using (var other = harness.In(harness.OtherExerciseId))
        {
            await other.Services.GetServices<IContentPublishedObserver>().OfType<WeatherPublishedObserver>().Single()
                .OnRetractedAsync(retracted);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("fail closed: another exercise's scope changes nothing");

        // Control: the same call from the item's own exercise clears it.
        using (var own = harness.InA())
        {
            await own.Services.GetServices<IContentPublishedObserver>().OfType<WeatherPublishedObserver>().Single()
                .OnRetractedAsync(retracted);
        }

        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();
    }

    [Fact]
    public async Task WithNoAlertSource_APublishIsReported_NeverFailed()
    {
        using var harness = WeatherDeliveryHarness.Create(withAlertRaiser: false);
        var id = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);

        var result = await harness.PublishAsync(id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().Contain(ContentPublishService.NoAlertSourceMessage);
    }

    /// <summary>The way the scheduled runner (F05) and inject fire call the funnel: a fresh background scope, scope set first, no options.</summary>
    private static async Task<ContentPublishResult> RunnerPublishAsync(WeatherDeliveryHarness harness, Guid id, ContentCaller? caller = null)
    {
        using var scope = harness.In(harness.ExerciseId);
        return await scope.Funnel.PublishAsync(id, null, caller ?? WeatherDeliveryHarness.Controller);
    }

    private static async Task ReviseAsync(WeatherDeliveryHarness harness, Guid id, string kind, string headline)
    {
        var result = await TryReviseAsync(harness, id, kind, headline);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
    }

    /// <summary>Revises a published product: its stored payload (optionally edited) and a new headline.</summary>
    internal static async Task<ContentPublishResult> TryReviseAsync(
        WeatherDeliveryHarness harness, Guid id, string kind, string headline, Action<JsonObject>? edit = null)
    {
        var item = await harness.ItemAsync(id);
        var payload = JsonNode.Parse(item.PayloadJson)!.AsObject();
        payload.Remove("supersedesPermalink");
        edit?.Invoke(payload);
        using var scope = harness.InA();
        return await scope.Funnel.ReviseAsync(
            id,
            new ReviseOptions
            {
                Kind = kind,
                Note = "Corrected the expiry time.",
                Fields = harness.Request(payload, headline) with { Version = item.Version },
            },
            WeatherDeliveryHarness.Controller);
    }
}
