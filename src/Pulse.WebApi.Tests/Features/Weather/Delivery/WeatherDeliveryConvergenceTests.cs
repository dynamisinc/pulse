namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Weather story 04 fresh-review folds: the alert bar CONVERGES on the site. Raise-first on every lifecycle step (CR-A), the
/// re-reconcile sweep that repairs whatever a failed, timed-out or skipped step left (CR-B), a revise that raises any missing
/// alert (M-A), and the funnel-raise retry (L-A). Real funnel, alert source, kinds, observer and sweep; in-memory store.
/// </summary>
public sealed class WeatherDeliveryConvergenceTests
{
    private const string WatchHeadline = "Tornado Watch for Kestrel County until 7 PM";
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County until 3:15 PM";

    // ---- CR-A: a revise raises first and clears second --------------------------------------------------------

    [Fact]
    public async Task AWarningRevisedWithANewHeadline_WhileRaisesFail_KeepsItsOldAlertUp_AndTheSweepFinishesTheJob()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailAllRaises = true;

        var result = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, warning, "correction", WarningHeadline + " (corrected)");

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("the old alert stays until the new one exists")
            .Which.Headline.Should().Be(WarningHeadline);
        result.SideEffectWarnings.Should().Equal(WeatherPublishedObserver.StepFailedMessage("raise", warning));

        script.FailAllRaises = false;
        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(1);
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Headline.Should().Be(WarningHeadline + " (corrected)");
    }

    [Fact]
    public async Task AnUpgradeRevised_WhileRaisesFail_NeverLeavesTheWatchAndTheUpgradeWithNoAlert()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        script.FailAllRaises = true;

        await WeatherDeliveryFunnelTests.TryReviseAsync(harness, upgrade, "correction", WarningHeadline + " (corrected)");

        var total = (await harness.ActiveAlertsForAsync(watch)).Count + (await harness.ActiveAlertsForAsync(upgrade)).Count;
        total.Should().Be(1, "the upgrade keeps its old alert while the replacement cannot be raised");
        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle().Which.Severity.Should().Be("emergency");
    }

    // ---- CR-B: the sweep repairs what a lifecycle step could not do -------------------------------------------

    [Fact]
    public async Task ARetractWhileTheGateIsHeld_IsReported_AndOneSweepGivesTheUnSupersededWarningItsAlert()
    {
        var gate = new WeatherAlertLifecycleGate { WaitTimeout = TimeSpan.FromMilliseconds(200) };
        using var harness = WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<WeatherAlertLifecycleGate>();
            services.AddSingleton(gate);
        });
        var first = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var update = await harness.IssueAsync(WeatherPayloads.Warning("update", first), "Tornado Warning extended");

        var held = gate.For(harness.ExerciseId);
        await held.WaitAsync();
        ContentPublishResult retract;
        try
        {
            using var scope = harness.InA();
            retract = await scope.Funnel.RetractAsync(update, WeatherDeliveryHarness.Controller);
        }
        finally
        {
            held.Release();
        }

        retract.SideEffectWarnings.Should().Equal(WeatherPublishedObserver.GateTimeoutMessage);
        (await harness.ActiveAlertsForAsync(first)).Should().BeEmpty("the step was skipped: this is the hole the sweep closes");

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(2, "it raises the in-force warning's alert and clears the retracted one's");
        (await harness.ActiveAlertsForAsync(first)).Should().ContainSingle().Which.Severity.Should().Be("emergency");
        (await harness.ActiveAlertsForAsync(update)).Should().BeEmpty();
    }

    [Fact]
    public async Task AFailedInitialRaise_IsRaisedByTheSweep()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var warning = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailRaisesFor.Add(warning);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(warning);
        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();

        script.FailRaisesFor.Clear();
        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(1);

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Headline.Should().Be(WarningHeadline);
    }

    [Fact]
    public async Task AfterABackwardJump_TheSweepLeavesRaisedAlertsUp()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline); // published 14:01
        harness.Clock.Start(harness.ExerciseId, WeatherDeliveryHarness.ScenarioStart, TimeZoneInfo.Utc); // back to 14:00

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(0);

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("D-03-4: the site hides it after the rewind; its alert stays");
    }

    [Fact]
    public async Task TheSweepForOneExercise_NeverTouchesAnother()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        script.FailAllRaises = true;
        var inA = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        Guid inB;
        using (var b = harness.In(harness.OtherExerciseId))
        {
            var created = await b.Funnel.CreateDraftAsync(
                harness.Request(WeatherPayloads.Warning(), WarningHeadline, harness.OtherOutletId), WeatherDeliveryHarness.Controller);
            inB = Guid.Parse(created.Item!.Id);
            (await b.Funnel.PublishAsync(inB, null, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        harness.Clock.Start(harness.OtherExerciseId, WeatherDeliveryHarness.ScenarioStart, TimeZoneInfo.Utc);
        script.FailAllRaises = false;

        (await harness.SweeperPastGrace().SweepExerciseAsync(harness.ExerciseId)).Should().Be(1);

        (await harness.ActiveAlertsForAsync(inA)).Should().ContainSingle();
        (await harness.AlertsAsync(harness.OtherExerciseId)).Should().BeEmpty("A's sweep reads and writes only A");
        (await harness.AlertsAsync()).Should().OnlyContain(alert => alert.SourceContentId == inA, "nothing of B's is raised in A");

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(1, "the full sweep repairs B, in B's own scope");
        (await harness.AlertsAsync(harness.OtherExerciseId)).Should().ContainSingle().Which.SourceContentId.Should().Be(inB);
    }

    [Fact]
    public async Task TwoSweeps_ChangeNothingTheSecondTime_AndAHealthyBarIsNeverTouched()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        script.FailRaisesFor.Add(upgrade);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(upgrade);
        script.FailRaisesFor.Clear();

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(2, "it raises the upgrade's alert, then clears the watch's");
        var events = (await harness.EventsAsync()).Count;

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(0);
        (await harness.EventsAsync()).Count.Should().Be(events, "no second alert_issued, no alert_cleared");
        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle();
        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty();
    }

    [Fact]
    public async Task WhileTheSupersedersRaiseStillFails_TheSweepKeepsTheWatchUp()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        script.FailRaisesFor.Add(upgrade);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(upgrade);

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(0);

        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("a stale watch is better than an empty bar");
    }

    // ---- M-A: a revise raises any missing alert, whatever its severity -----------------------------------------

    [Fact]
    public async Task AWatchUpdateWhoseRaiseFailed_IsFixedByRevisingIt()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var first = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var updatePayload = WeatherPayloads.Watch();
        updatePayload["action"] = "update";
        updatePayload["supersedesContentId"] = first.ToString();
        var update = await harness.DraftAsync(updatePayload, "Tornado Watch extended to 8 PM");
        script.FailRaisesFor.Add(update);
        harness.Jump(TimeSpan.FromMinutes(1));
        var published = await harness.PublishAsync(update);
        published.SideEffectWarnings.Should().Contain(WeatherPublishedObserver.SupersededAlertKeptMessage);
        (await harness.ActiveAlertsForAsync(first)).Should().ContainSingle();

        script.FailRaisesFor.Clear();
        await WeatherDeliveryFunnelTests.TryReviseAsync(harness, update, "correction", "Tornado Watch extended to 8:30 PM");

        (await harness.ActiveAlertsForAsync(update)).Should().ContainSingle().Which.Severity.Should().Be("advisory");
        (await harness.ActiveAlertsForAsync(first)).Should().BeEmpty();
    }

    // ---- L-A: the funnel's failed raise is retried once by the lifecycle ---------------------------------------

    [Fact]
    public async Task AFunnelRaiseThatFailsOnce_IsRetried_WithExactlyOneAlertIssued_AndTheTargetCleared()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), WatchHeadline);
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        var issuedBefore = (await harness.EventsAsync()).Count(e => e.EventType == "alert_issued");
        script.FailNextRaises = 1;

        harness.Jump(TimeSpan.FromMinutes(1));
        var result = await harness.PublishAsync(upgrade);

        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle();
        (await harness.ActiveAlertsForAsync(watch)).Should().BeEmpty();
        (await harness.EventsAsync()).Count(e => e.EventType == "alert_issued").Should().Be(issuedBefore + 1);
        result.SideEffectWarnings.Should().Equal(ContentPublishService.AlertFailedMessage, WeatherPublishedObserver.RaisedOnRetryMessage);
    }
}
