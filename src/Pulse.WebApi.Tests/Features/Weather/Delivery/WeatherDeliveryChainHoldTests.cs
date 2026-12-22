namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Weather story 04, the second fresh-review fold: the CR-1 hold along a whole supersession chain (one rule for the observer
/// and the sweep), the sweep's gate wait, a disabled outlet, the commit-then-throw raise, the sweep's exercise-state skip and
/// its one-instance switch (W-2). Real funnel, alert source, kinds, observer and sweep; in-memory store.
/// </summary>
public sealed class WeatherDeliveryChainHoldTests
{
    private const string WarningHeadline = "Tornado Warning for northern Kestrel County until 3:15 PM";

    // ---- CR-1: the hold walks the chain to its in-force head ---------------------------------------------------

    [Fact]
    public async Task AThreeLinkChain_WhoseLastTwoRaisesFail_KeepsTheFirstAlertUp_ThroughTheSweep()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var chain = await ChainAsync(harness, script, links: 3, failFrom: 1);

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(0, "the head's raise still fails, so nothing may be cleared");

        (await harness.ActiveAlertsForAsync(chain[0])).Should().ContainSingle("it is the last alert the chain has");
        (await ActiveAsync(harness)).Should().ContainSingle("no product of the chain lost the bar's only warning");
    }

    [Fact]
    public async Task AFourLinkChain_KeepsTheFirstAlertUpWhileTheHeadLacksIts_ThenTheSweepFinishesTheJob()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var chain = await ChainAsync(harness, script, links: 4, failFrom: 1);

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(0);
        (await harness.ActiveAlertsForAsync(chain[0])).Should().ContainSingle();
        (await ActiveAsync(harness)).Should().ContainSingle();

        script.FailRaisesFor.Clear();
        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(2, "it raises the head's alert, then clears the first link's");
        (await harness.ActiveAlertsForAsync(chain[3])).Should().ContainSingle().Which.Headline.Should().Be("Tornado Warning link 4");
        (await ActiveAsync(harness)).Should().ContainSingle("only the head carries an alert now");
    }

    [Fact]
    public async Task WhenTheHeadCarriesItsAlert_TheOlderLinksAreCleared()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);

        // Link 2 fails (so link 1 is kept), link 3 is raised.
        var chain = await ChainAsync(harness, script, links: 3, failFrom: 1, failTo: 1);
        (await harness.ActiveAlertsForAsync(chain[2])).Should().ContainSingle();

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(1, "the head has its alert, so the first link's is cleared");

        (await harness.ActiveAlertsForAsync(chain[0])).Should().BeEmpty();
        (await ActiveAsync(harness)).Should().ContainSingle().Which.SourceContentId.Should().Be(chain[2]);
    }

    [Fact]
    public async Task RevisingAMiddleLink_WhileTheHeadLacksItsAlert_NeverClearsTheFirstLinksAlert()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var chain = await ChainAsync(harness, script, links: 3, failFrom: 1);

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, chain[1], "correction", "Tornado Warning link 2 (corrected)");

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(chain[0])).Should().ContainSingle("the observer walks the same chain the sweep does");
        revised.SideEffectWarnings.Should().Contain(WeatherPublishedObserver.SupersededAlertKeptMessage);
    }

    [Fact]
    public async Task AChainLongerThanTheSnapshotFollows_KeepsTheFirstAlertUp_WhenAMiddleLinkIsRevised()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var chain = await ChainAsync(harness, script, links: 20, failFrom: 1);
        (await harness.ActiveAlertsForAsync(chain[0])).Should().ContainSingle();

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, chain[1], "correction", "Tornado Warning link 2 (corrected)");

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(chain[0])).Should().ContainSingle(
            "the head is beyond the snapshot's reach and cannot be judged, so the chain's only alert stays");
        harness.Logs.Entries.Should().Contain(entry => entry.Event.Id == 7555 && entry.Level == LogLevel.Warning);
    }

    [Fact]
    public async Task AChainBeyondTheSnapshot_WhoseHeadCarriesItsAlert_IsNotReportedAsAFailedRaise_AndIsLoggedOnce()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);

        // Links 2..19 fail; the head (link 20) is raised.
        var chain = await ChainAsync(harness, script, links: 20, failFrom: 1, failTo: 18);
        (await harness.ActiveAlertsForAsync(chain[19])).Should().ContainSingle();
        var keptBefore = harness.Logs.Entries.Count(entry => entry.Event.Id == 7552); // the failed links' own, while building
        var capBefore = harness.Logs.Entries.Count(entry => entry.Event.Id == 7555);

        var first = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, chain[1], "correction", "Tornado Warning link 2 (corrected)");
        var second = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, chain[1], "correction", "Tornado Warning link 2 (again)");

        (first.SideEffectWarnings ?? []).Should().NotContain(WeatherPublishedObserver.SupersededAlertKeptMessage,
            "nothing is known to have failed: the chain only runs past the snapshot");
        (second.SideEffectWarnings ?? []).Should().NotContain(WeatherPublishedObserver.SupersededAlertKeptMessage);
        harness.Logs.Entries.Count(entry => entry.Event.Id == 7552).Should().Be(keptBefore, "no failed raise is reported");
        harness.Logs.Entries.Count(entry => entry.Event.Id == 7555).Should().Be(capBefore + 1, "logged once per product per process");
        (await harness.ActiveAlertsForAsync(chain[0])).Should().ContainSingle(
            "kept (fail safe): no sweep can judge a head this far away either, so it stays until a controller clears it or it expires");
    }

    // ---- M-1: a raise from the preloaded set re-reads first -----------------------------------------------------

    [Fact]
    public async Task AFunnelRaiseLandingAfterThePreload_IsNotRaisedAgainByTheSweep()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var first = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        var second = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailAllRaises = true;
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(first);
        await harness.PublishAsync(second);
        script.FailAllRaises = false;
        (await ActiveAsync(harness)).Should().BeEmpty();

        // While the sweep raises the first product it converges, the OTHER product's alert lands from outside the gate (as
        // the funnel's own raise does): after the sweep's preload, before the sweep reaches that product.
        var landed = false;
        script.BeforeRaise = async raise =>
        {
            if (landed)
            {
                return;
            }

            landed = true;
            var other = raise.SourceContentId == first ? second : first;
            using var scope = harness.InA();
            await scope.Services.GetRequiredService<AlertService>().RaiseAsync(
                new AlertRaise
                {
                    Severity = raise.Severity,
                    Headline = raise.Headline,
                    Href = raise.Href,
                    SourceChannel = raise.SourceChannel,
                    SourceContentId = other,
                    ExpiresScenarioTime = raise.ExpiresScenarioTime,
                },
                WeatherDeliveryHarness.Controller);
        };
        var issuedBefore = (await harness.EventsAsync()).Count(e => e.EventType == "alert_issued");

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(1, "only the product without an alert is raised");

        landed.Should().BeTrue();
        (await harness.ActiveAlertsForAsync(first)).Should().ContainSingle();
        (await harness.ActiveAlertsForAsync(second)).Should().ContainSingle("the landed alert is seen, never doubled");
        (await harness.EventsAsync()).Count(e => e.EventType == "alert_issued").Should().Be(issuedBefore + 2);
    }

    // ---- M-1: the sweep's raise grace window ------------------------------------------------------------------

    [Fact]
    public async Task AProductPublishedJustNow_IsLeftToTheFunnel_AndRaisedByTheSweepOnceItIsPastTheWindow()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var warning = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailRaisesFor.Add(warning);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(warning);
        script.FailRaisesFor.Clear();

        (await harness.Sweeper.SweepAsync()).Should().Be(0, "its publish committed within the window: the funnel owns the raise");
        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();

        harness.Time.Advance(WeatherAlertReconcileSweeper.RaiseGrace + TimeSpan.FromSeconds(1));
        (await harness.Sweeper.SweepAsync()).Should().Be(1, "past the window the sweep repairs it");
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle();
    }

    [Fact]
    public async Task AnUpgradePublishedJustNow_WithoutItsAlert_HoldsTheWatchsAlert()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch for Kestrel County until 7 PM");
        harness.Time.Advance(WeatherAlertReconcileSweeper.RaiseGrace + TimeSpan.FromSeconds(1)); // the watch is settled
        var upgrade = await harness.DraftAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
        script.FailRaisesFor.Add(upgrade);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(upgrade);

        (await harness.Sweeper.SweepAsync()).Should().Be(0);

        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle("a product inside the window that lacks its alert holds");
    }

    [Fact]
    public async Task ASupersededProductPublishedJustNow_KeepsItsAlertInsideTheWindow_AndIsClearedAfter()
    {
        var gate = new WeatherAlertLifecycleGate { WaitTimeout = TimeSpan.FromMilliseconds(200) };
        using var harness = WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<WeatherAlertLifecycleGate>();
            services.AddSingleton(gate);
        });
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch for Kestrel County until 7 PM");
        harness.Time.Advance(WeatherAlertReconcileSweeper.RaiseGrace + TimeSpan.FromSeconds(1)); // the watch is settled

        // An upgrade and then an update of it, both inside the window, with the lifecycle hook skipped (gate held): the
        // funnel raised both alerts and nothing cleared the upgrade's, which is no longer in force.
        Guid upgrade;
        Guid update;
        var held = gate.For(harness.ExerciseId);
        await held.WaitAsync();
        try
        {
            upgrade = await harness.IssueAsync(WeatherPayloads.Warning("upgrade", watch), WarningHeadline);
            update = await harness.IssueAsync(WeatherPayloads.Warning("update", upgrade), "Tornado Warning extended");
        }
        finally
        {
            held.Release();
        }

        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle();
        (await harness.ActiveAlertsForAsync(update)).Should().ContainSingle();

        await harness.Sweeper.SweepAsync();
        (await harness.ActiveAlertsForAsync(upgrade)).Should().ContainSingle("inside the window the sweep never clears it");

        await harness.SweeperPastGrace().SweepAsync();
        (await harness.ActiveAlertsForAsync(upgrade)).Should().BeEmpty("past the window it is superseded and its head has its alert");
        (await harness.ActiveAlertsForAsync(update)).Should().ContainSingle();
    }

    // ---- W-3: the sweep waits on a held gate, and leaves a disabled outlet alone --------------------------------

    [Fact]
    public async Task TheSweep_WaitsWhileTheGateIsHeld_ActsOnlyAfterItIsReleased_AndReleasesItAfterwards()
    {
        var gate = new WeatherAlertLifecycleGate { WaitTimeout = TimeSpan.FromSeconds(30) };
        var script = new AlertScript();
        using var harness = WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<WeatherAlertLifecycleGate>();
            services.AddSingleton(gate);
            services.RemoveAll<IAlertRaiser>();
            services.AddScoped<IAlertRaiser>(provider =>
                new ScriptedAlertRaiser(provider.GetRequiredService<AlertService>(), script));
        });
        var warning = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailRaisesFor.Add(warning);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(warning);
        script.FailRaisesFor.Clear();

        var held = gate.For(harness.ExerciseId);
        await held.WaitAsync();
        Task<int> sweep;
        try
        {
            sweep = harness.SweeperPastGrace().SweepExerciseAsync(harness.ExerciseId);
            await Task.Delay(300);

            sweep.IsCompleted.Should().BeFalse("the sweep waits for the lifecycle step holding the gate");
            (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty("nothing is raised while the gate is held");
        }
        finally
        {
            held.Release();
        }

        (await sweep).Should().Be(1);
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle();
        (await held.WaitAsync(0)).Should().BeTrue("the sweep released the gate when it was done");
        held.Release();
    }

    [Fact]
    public async Task AProductInADisabledOutlet_IsLeftAloneByTheSweep()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var carrying = await harness.IssueAsync(WeatherPayloads.Warning(), WarningHeadline);
        var lacking = await harness.DraftAsync(WeatherPayloads.Warning(), "Tornado Warning for southern Kestrel County");
        script.FailRaisesFor.Add(lacking);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(lacking);
        script.FailRaisesFor.Clear();

        using (var scope = harness.InA())
        {
            var outlet = await scope.Db.Outlets.SingleAsync(row => row.Id == harness.OutletId);
            outlet.Enabled = false;
            await scope.Db.SaveChangesAsync();
        }

        var events = (await harness.EventsAsync()).Count;
        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(0, "the site cannot see either product (D-03-4)");

        (await harness.ActiveAlertsForAsync(carrying)).Should().ContainSingle("a hidden product's alert is never cleared");
        (await harness.ActiveAlertsForAsync(lacking)).Should().BeEmpty("a hidden product's alert is never raised");
        (await harness.EventsAsync()).Count.Should().Be(events);
    }

    // ---- The raise retry re-reads before it tries again -------------------------------------------------------

    [Fact]
    public async Task ARaiseThatCommitsAndThenThrows_IsNotRaisedAgain()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var warning = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailRaisesFor.Add(warning);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(warning);
        script.FailRaisesFor.Clear();
        var issuedBefore = (await harness.EventsAsync()).Count(e => e.EventType == "alert_issued");

        script.ThrowAfterNextRaises = 1;
        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(1);

        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle("the first attempt landed; the retry saw it");
        (await harness.EventsAsync()).Count(e => e.EventType == "alert_issued").Should().Be(issuedBefore + 1);
    }

    // ---- Query cost: an exercise that is over is not swept -----------------------------------------------------

    [Theory]
    [InlineData("completed")]
    [InlineData("archived")]
    [InlineData("not-a-state")]
    public async Task AnExerciseThatIsOver_IsNotSwept(string status)
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var warning = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailRaisesFor.Add(warning);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(warning);
        script.FailRaisesFor.Clear();
        await SetStatusAsync(harness, status);

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(0);

        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty("the run is over; its bar stays as it ended");
    }

    [Theory]
    [InlineData("build")]
    [InlineData("staged")]
    [InlineData("paused")]
    [InlineData("active")]
    public async Task AnExerciseThatIsNotOver_IsSwept(string status)
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var warning = await harness.DraftAsync(WeatherPayloads.Warning(), WarningHeadline);
        script.FailRaisesFor.Add(warning);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(warning);
        script.FailRaisesFor.Clear();
        await SetStatusAsync(harness, status);

        (await harness.SweeperPastGrace().SweepAsync()).Should().Be(1);
    }

    // ---- W-2: the sweep runs on exactly one instance -----------------------------------------------------------

    [Fact]
    public async Task SwitchedOff_TheBackgroundSweepNeverRuns()
    {
        using var harness = WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<IConfiguration>();
            services.AddSingleton<IConfiguration>(new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { [WeatherAlertReconcileSweeper.EnabledKey] = "false" })
                .Build());
        });
        var sweeper = harness.Sweeper;

        await sweeper.StartAsync(CancellationToken.None);
        try
        {
            sweeper.ExecuteTask.Should().NotBeNull();
            await sweeper.ExecuteTask!.WaitAsync(TimeSpan.FromSeconds(10));
            sweeper.ExecuteTask.IsCompletedSuccessfully.Should().BeTrue("a switched-off instance never loops");
            harness.Logs.Entries.Should().Contain(entry => entry.Event.Id == 7564);
        }
        finally
        {
            await sweeper.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ByDefault_TheBackgroundSweepRuns()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var sweeper = harness.Sweeper;

        await sweeper.StartAsync(CancellationToken.None);
        try
        {
            sweeper.ExecuteTask.Should().NotBeNull();
            await Task.Delay(300);
            sweeper.ExecuteTask!.IsCompleted.Should().BeFalse("enabled unless configured off: it waits for its next sweep");
        }
        finally
        {
            await sweeper.StopAsync(CancellationToken.None);
        }
    }

    // ---- helpers ------------------------------------------------------------------------------------------------

    /// <summary>
    /// Issues a chain of warning updates (link n+1 updates link n). Links with index in [failFrom, failTo] have every raise
    /// failing (they stay failing until the script is cleared).
    /// </summary>
    private static async Task<List<Guid>> ChainAsync(
        WeatherDeliveryHarness harness, AlertScript script, int links, int failFrom, int failTo = int.MaxValue)
    {
        var chain = new List<Guid> { await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning link 1") };
        for (var index = 1; index < links; index++)
        {
            var link = await harness.DraftAsync(WeatherPayloads.Warning("update", chain[^1]), $"Tornado Warning link {index + 1}");
            if (index >= failFrom && index <= failTo)
            {
                script.FailRaisesFor.Add(link);
            }

            harness.Jump(TimeSpan.FromMinutes(1));
            await harness.PublishAsync(link);
            chain.Add(link);
        }

        return chain;
    }

    private static async Task<List<Pulse.WebApi.Data.Entities.ChannelAlert>> ActiveAsync(WeatherDeliveryHarness harness) =>
        [.. (await harness.AlertsAsync()).Where(alert => alert.ClearedScenarioTime is null)];

    private static async Task SetStatusAsync(WeatherDeliveryHarness harness, string status)
    {
        using var scope = harness.InA();
        var exercise = await scope.Db.Exercises.SingleAsync(row => row.Id == harness.ExerciseId);
        exercise.Status = status;
        await scope.Db.SaveChangesAsync();
    }
}
