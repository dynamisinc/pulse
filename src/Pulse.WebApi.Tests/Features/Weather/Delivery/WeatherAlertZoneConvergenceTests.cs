namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// Weather story 13 fresh review C-1 (amends story 04 deviation 12): the alert converger is zone-aware. A product whose
/// <c>zoneSlugs</c> names no live zone carries no alert, because the site lists products only under live zones; a product
/// naming at least one live zone keeps its alert. The REAL funnel, alert source, observer and sweep (in-memory, no Docker).
/// </summary>
public sealed class WeatherAlertZoneConvergenceTests
{
    private const string North = "kestrel-county-north";
    private const string South = "kestrel-county-south";

    private static readonly DateTimeOffset Start = WeatherDeliveryHarness.ScenarioStart; // 14:00

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task C1_AnExpiredWarningWhoseZoneWasDeleted_PutBackInForceByABackwardJump_GetsNoAlert(bool clearedAtExpiry)
    {
        using var harness = WeatherDeliveryHarness.Create();
        harness.Jump(TimeSpan.FromMinutes(30));
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning"); // 14:31, in force 14:20-15:15
        var raised = (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Subject;

        // The warning's alert is cleared as it ends (15:14), or merely lapses; then the warning has expired (16:00).
        if (clearedAtExpiry)
        {
            harness.Clock.Start(harness.ExerciseId, Start.AddMinutes(74), TimeZoneInfo.Utc);
            using var scope = harness.InA();
            (await scope.Services.GetRequiredService<IAlertRaiser>().ClearAsync(raised.Id, WeatherDeliveryHarness.Controller))
                .Should().BeTrue();
        }

        harness.Clock.Start(harness.ExerciseId, Start.AddHours(2), TimeZoneInfo.Utc);

        // The zone is deleted (the guard allows it: the product is expired), then the clock jumps back to 14:45.
        await DeleteZoneAsync(harness, harness.ExerciseId, North);
        harness.Clock.Start(harness.ExerciseId, Start.AddMinutes(45), TimeZoneInfo.Utc);
        var rowsBefore = (await harness.AlertsAsync()).Count;

        await harness.SweeperPastGrace().SweepAsync();

        (await harness.AlertsAsync()).Should().HaveCount(rowsBefore, "no alert is raised for a product the site cannot show");
        (await ShowingAsync(harness, warning, Start.AddMinutes(45))).Should().BeEmpty(
            "the bar follows the site: nothing for a warning with no live zone, even the old unexpired alert is cleared");
    }

    [Fact]
    public async Task AWarningInForce_WhoseOnlyZoneIsDeletedAroundTheGuard_LosesItsAlert_OnTheNextSweep()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning");
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle();
        await DeleteZoneAsync(harness, harness.ExerciseId, North); // the publish-versus-delete window, simulated

        var changed = await harness.SweeperPastGrace().SweepAsync();

        changed.Should().Be(1);
        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheLifecycleObserver_AppliesTheSameRule_InTheSameRequest()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning");
        await DeleteZoneAsync(harness, harness.ExerciseId, North);

        // A correction of the warning in force (its slug is grandfathered): the observer converges it at once.
        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, warning, "correction", "Tornado Warning (corrected)");

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", revised.Errors));
        (await harness.ActiveAlertsForAsync(warning)).Should().BeEmpty("no sweep needed: the bar follows the site");
    }

    [Fact]
    public async Task AProductNamingOneLiveAndOneDeletedZone_KeepsItsAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var watch = await harness.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch"); // north and south
        var raised = (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle().Subject;
        await DeleteZoneAsync(harness, harness.ExerciseId, South);

        var changed = await harness.SweeperPastGrace().SweepAsync();

        changed.Should().Be(0, "the site still shows it under the live zone");
        (await harness.ActiveAlertsForAsync(watch)).Should().ContainSingle().Which.Id.Should().Be(raised.Id);
    }

    [Fact]
    public async Task AnotherExercisesDeletedZone_WithTheSameSlug_NeverClearsThisExercisesAlert()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var warning = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning");
        var raised = (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Subject;
        await DeleteZoneAsync(harness, harness.OtherExerciseId, North);

        var changed = await harness.SweeperPastGrace().SweepAsync();

        changed.Should().Be(0, "only the exercise's own zones decide (XC-001)");
        (await harness.ActiveAlertsForAsync(warning)).Should().ContainSingle().Which.Id.Should().Be(raised.Id);
    }

    // ---- fresh review M-1: the hold path is zone-aware too --------------------------------------------

    [Fact]
    public async Task ASuperseder_WhoseOnlyZoneIsGone_HoldsNothing_SoTheSweepClearsTheOlderAlert_AndRaisesNoneForIt()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var (older, head) = await HeadWithoutItsAlertAsync(harness, script);

        await harness.SweeperPastGrace().SweepAsync();

        (await harness.ActiveAlertsForAsync(older)).Should().BeEmpty(
            "the head names no live zone, so it lacks nothing and holds nothing: the superseded product's alert goes");
        (await harness.ActiveAlertsForAsync(head)).Should().BeEmpty("nothing is raised for a product the site cannot show");
    }

    [Fact]
    public async Task ASuperseder_InsideItsRaiseGraceWindow_WhoseOnlyZoneIsGone_HoldsNothing_ForTheSweep()
    {
        // The sweep's grace branch is where it asks LacksAlertAsync (past the window it converges the head itself).
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var (older, head) = await HeadWithoutItsAlertAsync(harness, script, settleOlder: true);

        await harness.Sweeper.SweepAsync(); // the head was published just now: the funnel owns it

        (await harness.ActiveAlertsForAsync(older)).Should().BeEmpty("a head with no live zone lacks nothing, so holds nothing");
        (await harness.ActiveAlertsForAsync(head)).Should().BeEmpty("the sweep never raises inside the grace window");
    }

    [Fact]
    public async Task ASuperseder_WhoseOnlyZoneIsGone_HoldsNothing_ForTheObserverEither()
    {
        var script = new AlertScript();
        using var harness = ScriptedAlerts.Create(script);
        var (older, head) = await HeadWithoutItsAlertAsync(harness, script);

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, head, "correction", "Tornado Warning for Harbor Point (corrected)");

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", revised.Errors));
        (await harness.ActiveAlertsForAsync(older)).Should().BeEmpty("the observer walks the same zone-aware chain, in the same request");
        (await harness.ActiveAlertsForAsync(head)).Should().BeEmpty();
    }

    /// <summary>
    /// P (north) is in force with its alert. H supersedes P and names only <c>harbor-point</c>; H's first raise fails, so P
    /// keeps its alert (CR-1 hold). Then <c>harbor-point</c> is soft-deleted (the publish-versus-delete race, simulated).
    /// </summary>
    /// <param name="harness">The harness.</param>
    /// <param name="script">The alert script.</param>
    /// <param name="settleOlder">Move the server clock past P's raise grace window before H is published.</param>
    private static async Task<(Guid Older, Guid Head)> HeadWithoutItsAlertAsync(
        WeatherDeliveryHarness harness, AlertScript script, bool settleOlder = false)
    {
        var older = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning for northern Kestrel County");
        if (settleOlder)
        {
            harness.Time.Advance(WeatherAlertReconcileSweeper.RaiseGrace + TimeSpan.FromSeconds(1));
        }

        var payload = WeatherPayloads.Warning("update", older);
        payload["zoneSlugs"] = new System.Text.Json.Nodes.JsonArray("harbor-point");
        var head = await harness.DraftAsync(payload, "Tornado Warning for Harbor Point");
        script.FailRaisesFor.Add(head);
        harness.Jump(TimeSpan.FromMinutes(1));
        await harness.PublishAsync(head);
        script.FailRaisesFor.Clear();
        (await harness.ActiveAlertsForAsync(older)).Should().ContainSingle("setup: the head lacks its alert, so the older one is held");
        (await harness.ActiveAlertsForAsync(head)).Should().BeEmpty("setup: the head's raise failed");

        await DeleteZoneAsync(harness, harness.ExerciseId, "harbor-point");
        return (older, head);
    }

    /// <summary>The product's alerts the bar would show at <paramref name="now"/>: uncleared and not yet expired.</summary>
    private static async Task<List<ChannelAlert>> ShowingAsync(WeatherDeliveryHarness harness, Guid productId, DateTimeOffset now) =>
        [.. (await harness.AlertsAsync()).Where(alert => alert.SourceContentId == productId
            && alert.ClearedScenarioTime is null
            && (alert.ExpiresScenarioTime is null || alert.ExpiresScenarioTime > now))];

    private static async Task DeleteZoneAsync(WeatherDeliveryHarness harness, Guid exerciseId, string slug)
    {
        using var scope = harness.In(exerciseId);
        var zone = await scope.Db.WeatherZones.SingleAsync(z => z.Slug == slug);
        scope.Db.WeatherZones.Remove(zone); // a soft delete (XC-010)
        await scope.Db.SaveChangesAsync();
    }
}
