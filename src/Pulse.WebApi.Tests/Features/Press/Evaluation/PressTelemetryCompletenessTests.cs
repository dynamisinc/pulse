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
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Approval;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 12 (#748), AC "Completeness guard" and AC "Actor shape (XC-004, COR-018)": every E5 action on this branch
/// is driven through the real services (EF in-memory, the real <c>AddPress()</c>) and must commit EXACTLY its declared events
/// (<see cref="PressActionEvents.Declared"/>): no missing event, no undeclared type, and never <c>content_published</c> for a
/// participant release (FC-6). Every PC-5 event carries wall + scenario time, the human (<c>actor.actingHumanId</c>), the org
/// (<c>actor.personaId</c>, or <c>payload.orgPersonaId</c> for the funnel's <c>press_release</c>), <c>channel: 'press'</c>, and
/// no absolute URL (FC-9.3). The approval actions are story 06's, driven through its real approval service
/// (<see cref="ApprovalWorld"/>).
/// </summary>
public sealed class PressTelemetryCompletenessTests
{
    /// <summary>The actions this file drives: every declared action.</summary>
    private static readonly string[] Driven =
    [
        PressActionEvents.CreateDraft, PressActionEvents.Autosave, PressActionEvents.SetEmbargo, PressActionEvents.CancelEmbargo,
        PressActionEvents.Publish, PressActionEvents.Revise, PressActionEvents.PublishWithCrossPost, PressActionEvents.EmbargoRefused,
        PressActionEvents.RequestApproval, PressActionEvents.Approve, PressActionEvents.ApproveWithCrossPost,
        PressActionEvents.ApproveScheduled, PressActionEvents.Return,
    ];

    [Fact]
    public void EveryDeclaredAction_IsDrivenHere_AndEveryPc5TypeBelongsToAnAction()
    {
        PressActionEvents.Declared.Keys.Should().BeEquivalentTo(Driven, "a new E5 action needs a completeness case");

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

    [Fact]
    public async Task RequestApproval_EmitsExactlyPressApprovalRequested_WithTheActorShape()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        var draft = await approval.DraftAsync();

        var (held, events) = await CapturingAsync(approval.World, () => approval.PublishAsync(Author, draft.Id, draft.Version));

        held.Outcome.Should().Be(ReleasePublishOutcome.Held, "the approval gate holds the publish and records the request");
        AssertDeclared(PressActionEvents.RequestApproval, events);
        AssertActorShape(events, approval.World, Author, draft.Id);
        Payload(events.Single())["approvalId"]!.GetValue<string>().Should().Be(held.Value!.ApprovalId);
    }

    [Fact]
    public async Task Approve_EmitsPressApprovalApproved_AndTheFunnelsPressRelease_WithALatency()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        approval.Press.Funnel.Clock.Start(approval.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var (draft, approvalId) = await approval.SubmittedAsync();
        approval.Press.Funnel.Clock.Jump(approval.ExerciseId, 20);

        var (approved, events) = await CapturingAsync(approval.World, () => approval.ApproveAsync(ApprovalWorld.Approver, draft.Id));

        approved.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", approved.Errors));
        AssertDeclared(PressActionEvents.Approve, events);
        AssertApprovalActors(events, approval.World, draft.Id);
        var decision = Payload(events.Single(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved));
        decision["approvalId"]!.GetValue<string>().Should().Be(approvalId);
        decision["approverHumanId"]!.GetValue<string>().Should().Be(ApprovalWorld.Approver);
        decision["latencySec"]!.GetValue<double>().Should().Be(1200, "twenty scenario minutes passed between request and decision");
    }

    [Fact]
    public async Task ApproveWithCrossPost_AlsoEmitsTheCrossPostOutcome()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        var (draft, _) = await approval.SubmittedAsync(crossPostText: "Shelters are open.");

        var (approved, events) = await CapturingAsync(approval.World, () => approval.ApproveAsync(ApprovalWorld.Approver, draft.Id));

        approved.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", approved.Errors));
        AssertDeclared(PressActionEvents.ApproveWithCrossPost, events);
        AssertApprovalActors(events, approval.World, draft.Id);
    }

    [Fact]
    public async Task ApproveScheduled_EmitsTheApproval_AndTheEmbargoItSets()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        approval.Press.Funnel.Clock.Start(approval.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await approval.DraftAsync();
        var held = await approval.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddHours(2));
        held.Outcome.Should().Be(ReleasePublishOutcome.Held, string.Join("; ", held.Errors));

        var (approved, events) = await CapturingAsync(approval.World, () => approval.ApproveAsync(ApprovalWorld.Approver, draft.Id));

        approved.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", approved.Errors));
        AssertDeclared(PressActionEvents.ApproveScheduled, events);
        AssertActorShape(
            events.Where(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved).ToList(), approval.World, ApprovalWorld.Approver, draft.Id);
        AssertActorShape(
            events.Where(e => e.EventType != ChannelTelemetryEventTypes.PressApprovalApproved).ToList(), approval.World, Author, draft.Id);
    }

    [Fact]
    public async Task ApprovingALapsedSchedule_PublishesNow_AndEmitsExactlyApprovesSet()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        approval.Press.Funnel.Clock.Start(approval.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await approval.DraftAsync();
        var held = await approval.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddHours(2));
        held.Outcome.Should().Be(ReleasePublishOutcome.Held, string.Join("; ", held.Errors));
        approval.Press.Funnel.Clock.Jump(approval.ExerciseId, 180);

        var (approved, events) = await CapturingAsync(approval.World, () => approval.ApproveAsync(ApprovalWorld.Approver, draft.Id));

        approved.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", approved.Errors));
        AssertDeclared(PressActionEvents.Approve, events);
        AssertApprovalActors(events, approval.World, draft.Id);
    }

    [Fact]
    public async Task Return_EmitsExactlyPressApprovalReturned_WithTheNoteLengthNotTheNote()
    {
        const string note = "Please confirm the third shelter's address before this goes out.";
        using var approval = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await approval.SubmittedAsync();

        var (returned, events) = await CapturingAsync(approval.World, () => approval.ReturnAsync(ApprovalWorld.Approver, draft.Id, note));

        returned.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", returned.Errors));
        AssertDeclared(PressActionEvents.Return, events);
        AssertActorShape(events, approval.World, ApprovalWorld.Approver, draft.Id);
        var payload = Payload(events.Single());
        payload["approvalId"]!.GetValue<string>().Should().Be(approvalId);
        payload["noteLength"]!.GetValue<int>().Should().Be(note.Length);
        payload["latencySec"]!.GetValue<double>().Should().Be(0, "no scenario time passed between the request and the return");
        events.Single().Payload.Should().NotContain("third shelter", "the note length is recorded, never the note");
    }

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

    /// <summary>
    /// An approve's actors: the decision is the approver's; the publish it releases (<c>press_release</c>, and any
    /// <c>press_crosspost_outcome</c>) stays the requesting author's, whose publish was held.
    /// </summary>
    private static void AssertApprovalActors(IReadOnlyList<TelemetryEvent> events, ReleaseAuthorWorld world, string itemId)
    {
        AssertActorShape(
            events.Where(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved).ToList(), world, ApprovalWorld.Approver, itemId);
        AssertActorShape(
            events.Where(e => e.EventType != ChannelTelemetryEventTypes.PressApprovalApproved).ToList(), world, Author, itemId);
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

    private static JsonObject Payload(TelemetryEvent e) => JsonNode.Parse(e.Payload!)!.AsObject();

    private static TelemetryEvent Event(string type) => new()
    {
        EventId = Guid.NewGuid().ToString(),
        EventType = type,
        Channel = ChannelVocabulary.Press,
        Actor = new TelemetryActor { Kind = "participant" },
        TimeZone = "UTC",
    };
}
