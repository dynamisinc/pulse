namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 12 (#748), AC "Completeness guard" and AC "Actor shape (XC-004, COR-018)": every E5 action on this branch
/// is driven through the real services (EF in-memory, the real <c>AddPress()</c>) and must commit EXACTLY its declared events
/// (<see cref="PressActionEvents.Declared"/>): no missing event, no undeclared type, and never <c>content_published</c> for a
/// participant release (FC-6). Every PC-5 event carries wall + scenario time, the human (<c>actor.actingHumanId</c>), the org
/// (<c>actor.personaId</c>, or <c>payload.orgPersonaId</c> for the funnel's <c>press_release</c>), <c>channel: 'press'</c>, and
/// no absolute URL (FC-9.3). The approval actions are story 06's: their cases are written and skipped until it lands.
/// </summary>
public sealed class PressTelemetryCompletenessTests
{
    private const string Story06Skip =
        "Story 06 (#742, approval gate) is not on this branch: the request/approve/return verbs and their press_approval_* events land with it. Un-skip when 06 merges.";

    /// <summary>The actions this file drives (live), and the ones it skips for story 06. Together: every declared action.</summary>
    private static readonly string[] Driven =
    [
        PressActionEvents.CreateDraft, PressActionEvents.Autosave, PressActionEvents.SetEmbargo, PressActionEvents.CancelEmbargo,
        PressActionEvents.Publish, PressActionEvents.Revise, PressActionEvents.PublishWithCrossPost, PressActionEvents.EmbargoRefused,
    ];

    private static readonly string[] SkippedForStory06 =
        [PressActionEvents.RequestApproval, PressActionEvents.Approve, PressActionEvents.Return];

    [Fact]
    public void EveryDeclaredAction_IsDrivenHere_OrSkippedForStory06_AndEveryPc5TypeBelongsToAnAction()
    {
        PressActionEvents.Declared.Keys.Should().BeEquivalentTo(Driven.Concat(SkippedForStory06), "a new E5 action needs a completeness case");

        var declared = PressActionEvents.Declared.Values.SelectMany(v => v).ToHashSet(StringComparer.Ordinal);
        PressTelemetry.All.Select(s => s.EventType).Should().OnlyContain(
            type => declared.Contains(type), "every PC-5 event type is some action's declared event");
        declared.Should().NotContain(ChannelTelemetryEventTypes.ContentPublished, "a participant release never emits content_published (FC-6)");
    }

    [Fact]
    public async Task CreateDraft_EmitsExactlyPressDraftCreated_WithTheActorShape()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();

        // The org's newsroom is provisioned on its first orgs read (F03's outlet_action): that is the grant's, not the create's.
        using (var scope = world.Press.InA())
        {
            (await Service(scope).ListOrgsAsync(Author)).Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        }

        var (draft, events) = await CapturingAsync(world, () => world.CreateAsync());

        AssertDeclared(PressActionEvents.CreateDraft, events);
        AssertActorShape(events, world, Author, draft.Id);
    }

    [Fact]
    public async Task Autosave_EmitsNothing_TheTimelineIsTheRevisionRows()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        var (_, events) = await CapturingAsync(world, () => world.UpdateAsync(
            OrgMate, draft.Id, Write(world.Org, body: "<p>Edited.</p>", version: draft.Version)));

        AssertDeclared(PressActionEvents.Autosave, events);
        (await world.Press.Funnel.RevisionsAsync(draft.Id)).Should().ContainSingle(r => r.Kind == "edit" && r.ActingHumanId == OrgMate);
    }

    [Fact]
    public async Task SetAndCancelEmbargo_EmitExactlyTheirDeclaredEvents_WithTheActorShape()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();

        var (scheduled, setEvents) = await CapturingAsync(world, () => WithPublisher(world, p => p.ScheduleAsync(
            Author,
            Guid.Parse(draft.Id),
            new ReleaseScheduleRequest
            {
                Confirmed = true, Version = draft.Version, ScenarioTime = FunnelHarness.ScenarioStart.AddHours(2).ToString("o"),
            })));
        scheduled.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        AssertDeclared(PressActionEvents.SetEmbargo, setEvents);
        AssertActorShape(setEvents, world, Author, draft.Id);

        var (cancelled, cancelEvents) = await CapturingAsync(world, () => WithPublisher(world, p => p.UnscheduleAsync(
            OrgMate, Guid.Parse(draft.Id), new ReleaseUnscheduleRequest { Confirmed = true, Version = scheduled.Value!.Release.Version })));
        cancelled.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        AssertDeclared(PressActionEvents.CancelEmbargo, cancelEvents);
        AssertActorShape(cancelEvents, world, OrgMate, draft.Id);
    }

    [Fact]
    public async Task PublishNow_EmitsExactlyPressRelease_NeverContentPublished_WithTheActorShape()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        var (result, events) = await CapturingAsync(world, () => WithPublisher(world, p => p.PublishAsync(
            OrgMate, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version })));

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        AssertDeclared(PressActionEvents.Publish, events);
        AssertActorShape(events, world, OrgMate, draft.Id);
    }

    [Fact]
    public async Task TheEmbargoReleasingIt_IsAPublishToo_ExactlyPressRelease()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        (await WithPublisher(world, p => p.ScheduleAsync(Author, Guid.Parse(draft.Id), new ReleaseScheduleRequest
        {
            Confirmed = true, Version = draft.Version, ScenarioTime = FunnelHarness.ScenarioStart.AddHours(1).ToString("o"),
        }))).Outcome.Should().Be(ReleasePublishOutcome.Ok);

        // The F05 runner: the funnel's publish with no options of its own, acting as the scheduling human.
        var (_, events) = await CapturingAsync(world, async () =>
        {
            using var scope = world.Press.InA();
            return await scope.Funnel.PublishAsync(
                Guid.Parse(draft.Id), null, new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = Author });
        });

        AssertDeclared(PressActionEvents.Publish, events);
        AssertActorShape(events, world, Author, draft.Id);
        JsonNode.Parse(events.Single().Payload!)!["embargoed"]!.GetValue<bool>().Should().BeTrue();
    }

    [Fact]
    public async Task Revise_EmitsExactlyContentRevised()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var published = await WithPublisher(world, p => p.PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version }));

        var (revised, events) = await CapturingAsync(world, () => WithPublisher(world, p => p.ReviseAsync(
            OrgMate,
            Guid.Parse(draft.Id),
            new ReleaseReviseRequest { Fields = Write(world.Org, body: "<p>Revised.</p>", version: published.Value!.Release.Version) })));

        revised.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", revised.Errors));
        AssertDeclared(PressActionEvents.Revise, events);
        AssertActorShape(events, world, OrgMate, draft.Id);
    }

    [Fact]
    public async Task ACrossPostPublish_EmitsPressReleaseAndTheCrossPostOutcome_NowAndOnEmbargo()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var now = await world.CreateAsync();

        var (published, nowEvents) = await CapturingAsync(world, () => WithPublisher(world, p => p.PublishAsync(
            OrgMate, Guid.Parse(now.Id), new ReleasePublishRequest { Confirmed = true, Version = now.Version, CrossPost = new() })));
        published.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        AssertDeclared(PressActionEvents.PublishWithCrossPost, nowEvents);
        AssertActorShape(nowEvents, world, OrgMate, now.Id);

        // The same action released by ONE real F05 runner tick.
        var embargoed = await world.CreateAsync();
        await ReleaseCrossPostAndRefusalTests.ScheduleAsync(world, embargoed, FunnelHarness.ScenarioStart.AddMinutes(10), crossPost: true);
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        var (_, runnerEvents) = await CapturingAsync(world, () => ReleaseCrossPostAndRefusalTests.Runner(world).RunTickAsync());
        AssertDeclared(PressActionEvents.PublishWithCrossPost, runnerEvents);
        AssertActorShape(runnerEvents, world, Author, embargoed.Id);
    }

    [Fact]
    public async Task ARefusedRunnerPublish_EmitsExactlyTheFunnelsContentScheduleFailed_AndNoPressEvent()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        await ReleaseCrossPostAndRefusalTests.ScheduleAsync(world, draft, FunnelHarness.ScenarioStart.AddMinutes(10), crossPost: true);
        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold("Awaiting approval.")));
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);

        var (_, events) = await CapturingAsync(world, () => ReleaseCrossPostAndRefusalTests.Runner(world).RunTickAsync());
        world.Press.Funnel.Gates.Clear();

        AssertDeclared(PressActionEvents.EmbargoRefused, events);
        AssertActorShape(events, world, Author, draft.Id);
    }

    [Fact(Skip = Story06Skip)]
    public Task RequestApproval_EmitsExactlyPressApprovalRequested() =>
        throw new NotImplementedException("Drive story 06's request (a publish held by the approval gate); assert PressActionEvents.RequestApproval.");

    [Fact(Skip = Story06Skip)]
    public Task Approve_EmitsPressApprovalApproved_AndTheFunnelsPressRelease() =>
        throw new NotImplementedException("Drive story 06's approve (POST /api/press/approvals/{id}/approve); assert PressActionEvents.Approve, actor = approver, latencySec > 0.");

    [Fact(Skip = Story06Skip)]
    public Task Return_EmitsExactlyPressApprovalReturned_WithTheNoteLengthNotTheNote() =>
        throw new NotImplementedException("Drive story 06's return with a note; assert PressActionEvents.Return and payload.noteLength, never the note text.");

    [Fact]
    public void TheGuard_FailsOnAMissingEvent_AnUndeclaredType_OrAContentPublishedRelease()
    {
        // The guard itself must bite: each of these is a broken action.
        var act = () => AssertDeclared(PressActionEvents.Publish, []);
        act.Should().Throw<Exception>("a publish that emitted nothing is missing its event");

        act = () => AssertDeclared(PressActionEvents.Publish, [Event(ContentTelemetry.PressRelease), Event("press_mystery")]);
        act.Should().Throw<Exception>("an undeclared type");

        act = () => AssertDeclared(PressActionEvents.Publish, [Event(ContentTelemetry.PressRelease), Event(ChannelTelemetryEventTypes.ContentPublished)]);
        act.Should().Throw<Exception>("content_published for a participant release");
    }

    // ---- the guard ----

    private static void AssertDeclared(string action, IReadOnlyList<TelemetryEvent> events)
    {
        var declared = PressActionEvents.Declared[action];
        var emitted = events.Select(e => e.EventType).ToList();

        emitted.Should().NotContain(ChannelTelemetryEventTypes.ContentPublished, "{0}: FC-6, a participant release is press_release only", action);
        emitted.Where(type => !declared.Contains(type, StringComparer.Ordinal)).Should().BeEmpty("{0} emitted a type it does not declare", action);
        emitted.Should().BeEquivalentTo(declared, "{0} must emit exactly its declared events, each once", action);
    }

    private static void AssertActorShape(IReadOnlyList<TelemetryEvent> events, ReleaseAuthorWorld world, string human, string itemId)
    {
        var pc5 = PressTelemetry.All.Select(s => s.EventType).ToHashSet(StringComparer.Ordinal);
        foreach (var e in events)
        {
            e.Channel.Should().Be(ChannelVocabulary.Press, "{0}: channel 'press'", e.EventType);
            e.WallClockTime.Should().NotBe(default, "{0}: wall time", e.EventType);
            e.ScenarioTime.Should().NotBe(default, "{0}: scenario time", e.EventType);
            e.Actor.ActingHumanId.Should().Be(human, "{0}: the human behind the shared org account (COR-018)", e.EventType);
            e.Target!.EntityType.Should().Be("content_item");
            e.Target.EntityId.Should().Be(itemId);
            foreach (var text in new[] { e.Payload, e.Actor.PersonaId, e.Actor.ParticipantId, e.Target.EntityId, e.InjectId, e.Source })
            {
                (text ?? string.Empty).Should().NotContain("://", "{0}: no absolute URL (FC-9.3)", e.EventType);
            }

            if (!pc5.Contains(e.EventType))
            {
                continue; // The funnel's own event for the same state change (content_scheduled / content_revised): no org on it.
            }

            if (e.EventType == ContentTelemetry.PressRelease)
            {
                // The funnel builds press_release's actor from the caller (no persona): the org is payload.orgPersonaId (W-5).
                JsonNode.Parse(e.Payload!)!["orgPersonaId"]!.GetValue<string>().Should().Be(world.Org.ToString());
            }
            else
            {
                e.Actor.PersonaId.Should().Be(world.Org.ToString(), "{0}: actor.orgPersonaId, the shared org handle", e.EventType);
            }
        }
    }

    private static async Task<(T Result, List<TelemetryEvent> Events)> CapturingAsync<T>(ReleaseAuthorWorld world, Func<Task<T>> action)
    {
        var before = (await world.Press.Funnel.EventsAsync()).Select(e => e.EventId).ToHashSet(StringComparer.Ordinal);
        var result = await action();
        var events = (await world.Press.Funnel.EventsAsync()).Where(e => !before.Contains(e.EventId)).ToList();
        return (result, events);
    }

    private static async Task<T> WithPublisher<T>(ReleaseAuthorWorld world, Func<ReleasePublishService, Task<T>> call)
    {
        using var scope = world.Press.InA();
        return await call(scope.Services.GetRequiredService<ReleasePublishService>());
    }

    private static TelemetryEvent Event(string type) => new()
    {
        EventId = Guid.NewGuid().ToString(),
        EventType = type,
        Channel = ChannelVocabulary.Press,
        Actor = new TelemetryActor { Kind = "participant" },
        TimeZone = "UTC",
    };
}
