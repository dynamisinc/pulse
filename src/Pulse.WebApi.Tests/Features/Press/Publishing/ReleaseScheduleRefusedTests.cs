namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// The author's "not published as scheduled" notice (<see cref="ReleaseAuthorDto.ScheduleRefused"/>): a release whose
/// scheduled publish the funnel refused comes back to the author as a draft WITH the scenario time it was due, and never the
/// reason (staff-only <c>LastError</c>, XC-002). It goes once the author schedules, unschedules or publishes again, and it
/// reaches only the author's own org in the author's own exercise. Real <see cref="ContentScheduleRunner"/> ticks over the
/// in-memory press harness.
/// </summary>
public sealed class ReleaseScheduleRefusedTests
{
    /// <summary>A refusal reason with staff detail in it: it must never reach the author view.</summary>
    private const string StaffReason = "Held by moderation: controller note 7f3a, do not release before the briefing.";

    private static readonly DateTimeOffset Due = FunnelHarness.ScenarioStart.AddMinutes(10);

    [Fact]
    public async Task ARefusedSchedule_ComesBackAsADraft_WithTheDueScenarioTime_AndNeverTheReason()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var id = await RefusedAsync(world);

        // The funnel side of the pinned format: the stored message is what the press parser reads.
        var item = await world.Press.Funnel.ItemAsync(id);
        item.LastError.Should().StartWith(ReleaseScheduleRefusal.Prefix).And.Contain(ReleaseScheduleRefusal.Infix + StaffReason);
        ReleaseScheduleRefusal.TryReadDue(item.LastError, out var parsed).Should().BeTrue();
        parsed.Should().Be(Due);

        var view = await ViewAsync(world, id);
        view.State.Should().Be(PressVocabulary.StateDraft);
        view.ScheduleRefused.Should().NotBeNull();
        view.ScheduleRefused!.DueScenarioTime.Should().Be(ContentProjector.Iso(Due), "the scenario time it was due (COR-053)");
        DateTimeOffset.Parse(view.ScheduleRefused.DueScenarioTime, CultureInfo.InvariantCulture).Should().Be(Due);

        var json = JsonSerializer.Serialize(view);
        using (var parsedJson = JsonDocument.Parse(json))
        {
            var notice = parsedJson.RootElement.GetProperty("scheduleRefused");
            notice.EnumerateObject().Select(p => p.Name).Should().Equal(["dueScenarioTime"], "a flag and a time, nothing else");
        }

        json.Should().NotContain(StaffReason)
            .And.NotContain("7f3a")
            .And.NotContain("moderation")
            .And.NotContain("was refused")
            .And.NotContainEquivalentOf("lastError");

        // The list carries the same notice (the composer and the wire read the same DTO), and so does an org-mate's read.
        (await ListAsync(world, Author)).Single(r => r.Id == id).ScheduleRefused.Should().BeEquivalentTo(view.ScheduleRefused);
        (await ViewAsync(world, id, OrgMate)).ScheduleRefused.Should().BeEquivalentTo(view.ScheduleRefused);
        JsonSerializer.Serialize(await ListAsync(world, Author)).Should().NotContain(StaffReason);
    }

    [Fact]
    public async Task WithNoApprovalTrail_TheNoticeNeedsNoTelemetryRead()
    {
        // W-1: TelemetryEvents is indexed on ExerciseId only, so the refusal-event read runs only when an approval-trail row
        // exists to order against. With none, removing the refusal's event changes nothing: it was never read.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var id = await RefusedAsync(world);
        await DeleteRefusalEventsAsync(world, id);

        (await ViewAsync(world, id)).ScheduleRefused.Should().NotBeNull("no trail row, so no telemetry read decides it");
    }

    [Fact]
    public async Task AnEditAfterTheRefusal_KeepsTheNotice()
    {
        // The notice asks the author to check the draft and send it again: editing it is the first half of that.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var id = await RefusedAsync(world);
        var view = await ViewAsync(world, id);

        var edited = await world.UpdateAsync(Author, id, Write(world.Org, headline: "Checked after the refusal", version: view.Version));
        edited.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        edited.Value!.ScheduleRefused.Should().NotBeNull("the PUT answer carries it, so the composer keeps the notice");
        JsonSerializer.Serialize(edited.Value).Should().NotContain(StaffReason);
    }

    [Fact]
    public async Task Rescheduling_ClearsTheNotice_AndUnschedulingAfterwardsDoesNotBringItBack()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var id = await RefusedAsync(world);
        var view = await ViewAsync(world, id);

        var rescheduled = await ScheduleAsync(world, id, view.Version, FunnelHarness.ScenarioStart.AddMinutes(90));
        rescheduled.Release.State.Should().Be(PressVocabulary.StateScheduled);
        rescheduled.Release.ScheduleRefused.Should().BeNull("a new schedule supersedes the refusal");
        (await ViewAsync(world, id)).ScheduleRefused.Should().BeNull();

        using (var scope = world.Press.InA())
        {
            var unscheduled = await scope.Services.GetRequiredService<ReleasePublishService>().UnscheduleAsync(
                Author, Guid.Parse(id), new ReleaseUnscheduleRequest { Confirmed = true, Version = rescheduled.Release.Version });
            unscheduled.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", unscheduled.Errors));
            unscheduled.Value!.Release.State.Should().Be(PressVocabulary.StateDraft);
            unscheduled.Value.Release.ScheduleRefused.Should().BeNull("a draft again, but the refusal is no longer the latest news");
        }

        (await ViewAsync(world, id)).ScheduleRefused.Should().BeNull();
    }

    [Fact]
    public async Task PublishingAfterTheRefusal_ClearsTheNotice()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var id = await RefusedAsync(world);
        var view = await ViewAsync(world, id);

        using (var scope = world.Press.InA())
        {
            var published = await scope.Services.GetRequiredService<ReleasePublishService>().PublishAsync(
                Author, Guid.Parse(id), new ReleasePublishRequest { Confirmed = true, Version = view.Version });
            published.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", published.Errors));
            published.Value!.Release.State.Should().Be(PressVocabulary.StatePublished);
            published.Value.Release.ScheduleRefused.Should().BeNull();
        }

        (await ViewAsync(world, id)).ScheduleRefused.Should().BeNull();
    }

    [Fact]
    public async Task ADraftThatWasNeverRefused_HasNoNotice_EvenAfterAScheduleAndUnschedule()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        (await ViewAsync(world, draft.Id)).ScheduleRefused.Should().BeNull();

        var scheduled = await ScheduleAsync(world, draft.Id, draft.Version, Due);
        scheduled.Release.ScheduleRefused.Should().BeNull();
        using (var scope = world.Press.InA())
        {
            var unscheduled = await scope.Services.GetRequiredService<ReleasePublishService>().UnscheduleAsync(
                Author, Guid.Parse(draft.Id), new ReleaseUnscheduleRequest { Confirmed = true, Version = scheduled.Release.Version });
            unscheduled.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        }

        var view = await ViewAsync(world, draft.Id);
        view.State.Should().Be(PressVocabulary.StateDraft);
        view.ScheduleRefused.Should().BeNull();

        // A schedule the runner PUBLISHED is no refusal either.
        var other = await world.CreateAsync(request: Write(world.Org, headline: "Published by the runner"));
        await ScheduleAsync(world, other.Id, other.Version, Due);
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        (await Runner(world).RunTickAsync()).Should().Be(1);
        (await ViewAsync(world, other.Id)).ScheduleRefused.Should().BeNull();
    }

    [Fact]
    public async Task AnotherOrgsPio_AnOutsider_AndAnotherExercise_NeverSeeTheRefusedRelease()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Atlanta Water", "atlwater", pio: false);
        const string otherPio = "human-other-org-pio";
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, otherPio, "Casey Morgan");
        var id = await RefusedAsync(world);
        (await ViewAsync(world, id)).ScheduleRefused.Should().NotBeNull("the positive control: the author's own read has it");

        using (var scope = world.Press.InA())
        {
            var service = Service(scope);
            (await service.GetAsync(otherPio, Guid.Parse(id))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound, "another org's draft is the one 404");
            var theirs = await service.ListAsync(otherPio, org: null, state: null);
            theirs.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
            theirs.Value.Should().NotContain(r => r.Id == id);
            theirs.Value.Should().NotContain(r => r.ScheduleRefused != null);
            (await service.ListAsync(otherPio, org: world.Org.ToString(), state: null)).Value.Should().BeEmpty("naming the org lists nothing");

            (await service.GetAsync(Outsider, Guid.Parse(id))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound, "no grant: the one 404");
            (await service.ListAsync(Outsider, org: null, state: null)).Outcome.Should().Be(ReleaseAuthorOutcome.Forbidden);
        }

        using (var other = world.Press.In(world.Press.OtherExerciseId))
        {
            (await Service(other).GetAsync(Author, Guid.Parse(id))).Outcome.Should().Be(
                ReleaseAuthorOutcome.NotFound, "exercise A's release from exercise B is the one 404, the same human included");
        }
    }

    [Theory]
    [InlineData("Scheduled publish for 2033-09-04T08:10:00Z was refused: Awaiting approval.", true)]
    [InlineData("Scheduled publish for 2033-09-04T08:10:00Z was refused: ", true)]
    [InlineData("Awaiting approval.", false)]
    [InlineData("Scheduled publish for 2033-09-04 08:10 was refused: x", false)]
    [InlineData("Scheduled publish for 2033-13-04T08:10:00Z was refused: x", false)]
    [InlineData("Note: Scheduled publish for 2033-09-04T08:10:00Z was refused: x", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void TheParser_ReadsOnlyTheFunnelsRefusalFormat(string? lastError, bool reads)
    {
        // The press side of the pinned format (the funnel side is the first test: the real stored message parses).
        ReleaseScheduleRefusal.TryReadDue(lastError, out var due).Should().Be(reads);
        if (reads)
        {
            due.Should().Be(new DateTimeOffset(2033, 9, 4, 8, 10, 0, TimeSpan.Zero));
            due.Offset.Should().Be(TimeSpan.Zero);
        }
    }

    [Fact]
    public void TheParserConstants_SpellTheFunnelsMessage()
    {
        var message = string.Create(
            CultureInfo.InvariantCulture,
            $"{ReleaseScheduleRefusal.Prefix}{Due.UtcDateTime.ToString(ReleaseScheduleRefusal.DueFormat, CultureInfo.InvariantCulture)}{ReleaseScheduleRefusal.Infix}r");
        message.Should().Be("Scheduled publish for 2033-09-04T08:10:00Z was refused: r");
        ReleaseScheduleRefusal.TryReadDue(message, out var due).Should().BeTrue();
        due.Should().Be(Due);
    }

    /// <summary>
    /// A draft scheduled for <see cref="Due"/> whose due publish a funnel gate holds, so ONE runner tick records the refusal
    /// (the path the approval gate takes); then the wall clock moves on, as it does between requests.
    /// </summary>
    internal static async Task<string> RefusedAsync(ReleaseAuthorWorld world, string headline = "Shelters open at three county schools")
    {
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync(request: Write(world.Org, headline: headline));
        await ScheduleAsync(world, draft.Id, draft.Version, Due);

        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold(StaffReason)));
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        await Runner(world).RunTickAsync();
        world.Press.Funnel.Gates.Clear();
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft, "the funnel returned the refused release to draft");
        return draft.Id;
    }

    /// <summary>Removes the item's <c>content_schedule_failed</c> events (telemetry pruned).</summary>
    internal static async Task DeleteRefusalEventsAsync(ReleaseAuthorWorld world, string id)
    {
        using var scope = world.Press.InA();
        var events = scope.Db.TelemetryEvents
            .Where(e => e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed && e.Target != null && e.Target.EntityId == id)
            .ToList();
        events.Should().NotBeEmpty("the refusal recorded its event");
        scope.Db.TelemetryEvents.RemoveRange(events);
        await scope.Db.SaveChangesAsync();
    }

    internal static async Task<ReleaseAuthorDto> ViewAsync(ReleaseAuthorWorld world, string id, string human = Author)
    {
        using var scope = world.Press.InA();
        var read = await Service(scope).GetAsync(human, Guid.Parse(id));
        read.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        return read.Value!;
    }

    private static async Task<System.Collections.Generic.IReadOnlyList<ReleaseAuthorDto>> ListAsync(ReleaseAuthorWorld world, string human)
    {
        using var scope = world.Press.InA();
        var read = await Service(scope).ListAsync(human, org: null, state: null);
        read.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        return read.Value!;
    }

    private static async Task<ReleaseActionResultDto> ScheduleAsync(ReleaseAuthorWorld world, string id, int version, DateTimeOffset at)
    {
        using var scope = world.Press.InA();
        var scheduled = await scope.Services.GetRequiredService<ReleasePublishService>().ScheduleAsync(
            Author,
            Guid.Parse(id),
            new ReleaseScheduleRequest
            {
                Confirmed = true,
                Version = version,
                ScenarioTime = at.ToString("o", CultureInfo.InvariantCulture),
            });
        scheduled.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", scheduled.Errors));
        return scheduled.Value!;
    }

    private static ContentScheduleRunner Runner(ReleaseAuthorWorld world) => new(
        world.Press.Funnel.ScopeFactory,
        new PauseTierRegistry(world.Press.Funnel.Clock, new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance),
        world.Press.Funnel.Clock,
        world.Press.Funnel.Time,
        new ContentScheduleSignal(),
        new ContentScheduleRunnerOptions(),
        NullLogger<ContentScheduleRunner>.Instance);
}
