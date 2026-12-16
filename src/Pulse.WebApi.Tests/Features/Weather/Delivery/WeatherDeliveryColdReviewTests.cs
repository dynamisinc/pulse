namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Weather story 04 cold-review folds (CR-1, H-1, M-1, M-2, L-1), end to end through the real funnel, alert source,
/// weather kinds, planner and observer, with a scripted alert source that can fail or interleave (in-memory store; no
/// Docker).
/// </summary>
public sealed class WeatherDeliveryColdReviewTests
{
    private const string WatchHeadline = "Tornado Watch for Kestrel County until 7 PM";
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County until 3:15 PM";

    // ---- CR-1: the superseded alert is cleared only once the new one exists -----------------------------------

    [Fact]
    public async Task AnUpgradeWhoseAlertFails_LeavesTheWatchAlertUp_ReportsIt_AndARetryClearsIt()
    {
        var script = new AlertScript();
        using var harness = Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        script.FailRaisesFor.Add(upgrade);

        harness.Jump(TimeSpan.FromMinutes(1));
        var result = await harness.PublishAsync(upgrade);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("a stale watch is better than an empty bar");
        (await harness.ActiveAlertsForAsync(upgrade)).Should().BeEmpty();
        result.SideEffectWarnings.Should().Contain(ContentPublishService.AlertFailedMessage)
            .And.Contain(WeatherPublishedObserver.SupersededAlertKeptMessage);
        harness.Logs.Entries.Should().Contain(entry => entry.Event.Id == 7552 && entry.Level == LogLevel.Error);

        // The note's advice works: revise the warning once the alert source is back, and the bar moves over.
        script.FailRaisesFor.Clear();
        await WeatherDeliveryFunnelTests.TryReviseAsync(harness, upgrade, "correction", WarningHeadline + " (corrected)");
        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle().Which.Severity.Should().Be("emergency");
        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty();
    }

    [Fact]
    public async Task AnUpgradeWhoseAlertIsRaised_ClearsTheWatchAfterwards_WithNoNoteAndNoErrorLog()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);

        harness.Jump(TimeSpan.FromMinutes(1));
        var result = await harness.PublishAsync(upgrade);

        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty();
        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle();
        (result.SideEffectWarnings ?? []).Should().NotContain(
            WeatherPublishedObserver.SupersededAlertKeptMessage, "the target is looked at only after the new alert exists");
        harness.Logs.Entries.Should().NotContain(entry => entry.Level >= LogLevel.Error);
    }

    [Fact]
    public async Task AnUpdateWhoseAlertFails_LeavesThePreviousWarningsAlertUp()
    {
        var script = new AlertScript();
        using var harness = Create(script);
        var first = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var update = await harness.DraftAsync(WeatherPayloads.Warning("update", first), "Tornado Warning extended to 3:45 PM");
        script.FailRaisesFor.Add(update);

        harness.Jump(TimeSpan.FromMinutes(1));
        var result = await harness.PublishAsync(update);

        (await harness.ActiveAlertsForAsync(first)).Should().ContainSingle();
        (await harness.ActiveAlertsForAsync(update)).Should().BeEmpty();
        result.SideEffectWarnings.Should().Contain(WeatherPublishedObserver.SupersededAlertKeptMessage);
    }

    [Fact]
    public async Task ACancel_StillClearsWhatItCancels_EvenWithEveryRaiseFailing()
    {
        var script = new AlertScript();
        using var harness = Create(script);
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailAllRaises = true;

        var cancelPayload = WeatherPayloads.Warning("cancel", warning);
        cancelPayload["delivery"]!["raiseAlert"] = false;
        var cancel = await harness.DraftAsync(cancelPayload, "Tornado Warning cancelled");
        harness.Jump(TimeSpan.FromMinutes(1));
        var result = await harness.PublishAsync(cancel);

        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty("a cancel raises none, so clearing is right (D-03-1)");
        (await harness.ActiveAlertsForAsync(cancel)).Should().BeEmpty();
        (result.SideEffectWarnings ?? []).Should().NotContain(WeatherPublishedObserver.SupersededAlertKeptMessage);
    }

    [Fact]
    public async Task AStaleUpgrade_RaisesNone_AndClearsTheWatch_BecauseTheSiteShowsNeitherInForce()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline); // in force until 19:00
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline); // expires 15:15
        harness.Jump(TimeSpan.FromMinutes(90)); // 15:31: the upgrade is already expired when it publishes

        var result = await harness.PublishAsync(upgrade);

        result.SideEffectWarnings.Should().Contain(WeatherDeliveryPlanner.AlertSkippedStaleMessage)
            .And.NotContain(WeatherPublishedObserver.SupersededAlertKeptMessage);
        (await harness.ActiveAlertsForAsync(upgrade)).Should().BeEmpty();
        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty(
            "the newer upgrade retires the watch on the site and is itself expired, so the bar is empty like the site");
    }

    // ---- H-1: a restore the site cannot see yet never retires its target -----------------------------------

    [Fact]
    public async Task ARestoreBeforeItsPublishTime_RaisesItsOwnAlert_AndLeavesTheWatchTheSiteStillShows()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline); // published 14:01
        var upgrade = await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline); // 14:02
        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(upgrade, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("the retract un-superseded the watch");

        // Back to 14:01: the site shows the watch in force and cannot see the upgrade.
        harness.Clock.Start(harness.ExerciseId, WeatherDeliveryHarness.ScenarioStart, TimeZoneInfo.Utc);
        harness.Jump(TimeSpan.FromMinutes(1));
        using (var scope = harness.InA())
        {
            (await scope.Funnel.RestoreAsync(upgrade, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("the site still shows the watch in force (D-03-4)");
        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle("the warning's own alert comes back (M-3)");
    }

    // ---- M-1: a retract between the publish commit and the funnel's raise -------------------------------------

    [Fact]
    public async Task ARetractThatLandsBeforeThePublishRaise_LeavesNoAlertForTheRetractedProduct()
    {
        var script = new AlertScript();
        using var harness = Create(script);
        var warning = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.BeforeRaise = async raise =>
        {
            if (raise.SourceContentId != warning)
            {
                return;
            }

            script.BeforeRaise = null;
            using var other = harness.InA();
            (await other.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        };

        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(warning);

        (await harness.ItemAsync(warning)).Status.Should().Be("retracted");
        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty(
            "the after-side-effects reconcile runs inside the gate, sees the retract, and clears the late alert");
    }

    // ---- M-2: failed lifecycle steps are retried once, then reported -------------------------------------------

    [Fact]
    public async Task ARetractsReRaise_IsRetriedOnce()
    {
        var script = new AlertScript();
        using var harness = Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        script.FailNextRaises = 1;

        ContentPublishResult result;
        using (var scope = harness.InA())
        {
            result = await scope.Funnel.RetractAsync(upgrade, WeatherDeliveryHarness.Controller);
        }

        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("the second attempt raised it");
        result.SideEffectWarnings.Should().BeNull();
        harness.Logs.Entries.Should().Contain(entry => entry.Event.Id == 7554 && entry.Level == LogLevel.Warning);
    }

    [Fact]
    public async Task ARetractsReRaise_ThatFailsTwice_IsLoggedAtError_AndReportedOnTheResult()
    {
        var script = new AlertScript();
        using var harness = Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        script.FailNextRaises = 2;

        ContentPublishResult result;
        using (var scope = harness.InA())
        {
            result = await scope.Funnel.RetractAsync(upgrade, WeatherDeliveryHarness.Controller);
        }

        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty();
        result.SideEffectWarnings.Should().Equal(WeatherPublishedObserver.StepFailedMessage("raise", watch));
        harness.Logs.Entries.Should().Contain(entry => entry.Event.Id == 7551 && entry.Level == LogLevel.Error);
    }

    // ---- L-1: the gate wait is bounded ---------------------------------------------------------------------------

    [Fact]
    public async Task AHeldGate_TimesOut_SkipsTheStep_AndReportsIt_NeverDeadlocks()
    {
        var gate = new WeatherAlertLifecycleGate { WaitTimeout = TimeSpan.FromMilliseconds(200) };
        using var harness = WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<WeatherAlertLifecycleGate>();
            services.AddSingleton(gate);
        });
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);

        var held = gate.For(harness.ExerciseId);
        (await held.WaitAsync(TimeSpan.FromSeconds(5))).Should().BeTrue();
        ContentPublishResult result;
        try
        {
            using var scope = harness.InA();
            var retract = scope.Funnel.RetractAsync(warning, WeatherDeliveryHarness.Controller);
            (await Task.WhenAny(retract, Task.Delay(TimeSpan.FromSeconds(10)))).Should().BeSameAs(retract, "the wait is bounded");
            result = await retract;
        }
        finally
        {
            held.Release();
        }

        result.Outcome.Should().Be(ContentPublishOutcome.Ok, "the retract itself committed");
        result.SideEffectWarnings.Should().Equal(WeatherPublishedObserver.GateTimeoutMessage);
        harness.Logs.Entries.Should().Contain(entry => entry.Event.Id == 7553 && entry.Level == LogLevel.Error);
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("the skipped step changed nothing");
    }

    private static WeatherDeliveryHarness Create(AlertScript script) =>
        WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<IAlertRaiser>();
            services.AddScoped<IAlertRaiser>(provider => new ScriptedAlertRaiser(provider.GetRequiredService<AlertService>(), script));
        });

    /// <summary>What the scripted alert source does; shared by every scope (the funnel's and the observer's).</summary>
    private sealed class AlertScript
    {
        public HashSet<Guid> FailRaisesFor { get; } = [];

        public bool FailAllRaises { get; set; }

        public int FailNextRaises { get; set; }

        public Func<AlertRaise, Task>? BeforeRaise { get; set; }
    }

    /// <summary>The real alert source, failing or interleaving raises as scripted.</summary>
    private sealed class ScriptedAlertRaiser(IAlertRaiser inner, AlertScript script) : IAlertRaiser
    {
        public async Task<AlertDto> RaiseAsync(AlertRaise raise, ContentCaller caller, CancellationToken cancellationToken = default)
        {
            if (script.BeforeRaise is { } before)
            {
                await before(raise);
            }

            if (script.FailAllRaises || (raise.SourceContentId is { } source && script.FailRaisesFor.Contains(source)))
            {
                throw new InvalidOperationException("alert store down");
            }

            if (script.FailNextRaises > 0)
            {
                script.FailNextRaises--;
                throw new InvalidOperationException("alert store blip");
            }

            return await inner.RaiseAsync(raise, caller, cancellationToken);
        }

        public Task<bool> ClearAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.ClearAsync(id, caller, cancellationToken);
    }
}
