namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 06 (#742): the hold. The release approval gate on the author's publish/schedule (202, no version bump, the
/// intent persisted), the publish-time gate the F05 runner hits, the staff bypass, and the author-side states.
/// </summary>
public sealed class ReleaseApprovalHoldTests
{
    // ---- off by default (PRS-016) ----

    [Fact]
    public async Task ApprovalOff_APublishGoesStraightThrough_AndWritesNoApprovalRecord()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var draft = await world.DraftAsync();

        var result = await world.PublishAsync(Author, draft.Id, draft.Version);

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        (await world.TrailAsync(draft.Id)).Should().BeEmpty("approval is off unless a controller turns it on");
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType.StartsWith("press_approval_", StringComparison.Ordinal));
    }

    // ---- the hold (AC: Approval gate; D4-007) ----

    [Fact]
    public async Task ApprovalOn_APublishIsHeld_202_AtTheSameVersion_WithOneRequestAndOneEvent()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var draft = await world.DraftAsync();
        var before = await world.Press.Funnel.ItemAsync(draft.Id);

        var result = await world.PublishAsync(Author, draft.Id, draft.Version, crossPostText: "Shelters are open tonight.");

        result.Outcome.Should().Be(ReleasePublishOutcome.Held);
        result.Value!.ApprovalId.Should().NotBeNullOrEmpty();
        result.Value.Release.State.Should().Be(PressVocabulary.StatePendingApproval);
        result.Value.Release.Version.Should().Be(draft.Version, "a hold never bumps the version (story 08 relies on it)");

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft, "nothing went through the funnel");
        item.Version.Should().Be(before.Version);
        world.Press.Funnel.Broadcaster.Published.Should().BeEmpty();

        var row = (await world.TrailAsync(draft.Id)).Should().ContainSingle().Subject;
        row.Kind.Should().Be(PressApprovalVocabulary.KindApprovalRequested);
        row.Id.ToString().Should().Be(result.Value.ApprovalId);
        row.ApprovalId.Should().Be(row.Id);
        row.ActingHumanId.Should().Be(Author);
        row.ActorKind.Should().Be(PressApprovalVocabulary.ActorParticipant);
        row.ReleaseVersion.Should().Be(draft.Version);
        row.OrgPersonaId.Should().Be(world.Org);
        row.SnapshotJson.Should().Contain(draft.Headline, "the content snapshot is the next diff's baseline");
        var intent = JsonNode.Parse(row.IntentJson!)!.AsObject();
        intent["action"]!.GetValue<string>().Should().Be("publish");
        intent["crossPost"]!.GetValue<bool>().Should().BeTrue();
        intent["crossPostText"]!.GetValue<string>().Should().Be("Shelters are open tonight.");
        JsonNode.Parse(row.RoutingJson!)!["personaId"]!.GetValue<string>().Should().Be(world.Counsel.ToString(), "the routing is snapshotted");

        var events = await world.EventsForAsync(draft.Id);
        var requested = events.Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalRequested).Subject;
        var payload = JsonNode.Parse(requested.Payload!)!.AsObject();
        payload["approvalId"]!.GetValue<string>().Should().Be(result.Value.ApprovalId);
        payload["latencySec"]!.GetValue<double>().Should().Be(0);
        requested.Actor.ActingHumanId.Should().Be(Author);
        events.Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease || e.EventType == ChannelTelemetryEventTypes.ContentPublished);
    }

    [Fact]
    public async Task AScheduleIsHeld_AndTheEmbargoTimeAndCrossPostArePersistedOnTheRequest()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        var embargo = FunnelHarness.ScenarioStart.AddHours(3);

        var result = await world.ScheduleAsync(Author, draft.Id, draft.Version, embargo, crossPost: true);

        result.Outcome.Should().Be(ReleasePublishOutcome.Held);
        result.Value!.Release.State.Should().Be(PressVocabulary.StatePendingApproval);
        result.Value.Release.ScheduledScenarioTime.Should().BeNull("it is not scheduled until approved");
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        var intent = JsonNode.Parse((await world.TrailAsync(draft.Id)).Single().IntentJson!)!.AsObject();
        intent["action"]!.GetValue<string>().Should().Be("schedule");
        DateTimeOffset.Parse(intent["scenarioTime"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture)
            .Should().Be(embargo);
        intent["crossPost"]!.GetValue<bool>().Should().BeTrue();
        intent["crossPostText"].Should().BeNull("no text means the headline, decided at publish");
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoSet);
    }

    [Fact]
    public async Task ConfirmingAgainWhilePending_IsTheSame202_AndChangesNothing()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync(crossPostText: "First text.");

        var again = await world.PublishAsync(OrgMate, draft.Id, draft.Version, crossPostText: "Second text.");

        again.Outcome.Should().Be(ReleasePublishOutcome.Held);
        again.Value!.ApprovalId.Should().Be(approvalId, "the release still waits on the first request");
        var row = (await world.TrailAsync(draft.Id)).Should().ContainSingle().Subject;
        JsonNode.Parse(row.IntentJson!)!["crossPostText"]!.GetValue<string>().Should().Be("First text.", "the first confirm's intent stands");
        (await world.EventsForAsync(draft.Id)).Count(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalRequested).Should().Be(1);
    }

    [Fact]
    public async Task PerOrgOverrides_WinOverTheExerciseSwitch()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var route = new PressApproverRouteDto { PersonaId = world.Counsel.ToString() };

        // Exercise off, this org on.
        (await world.SaveSettingsAsync(new PressApprovalSettingsWriteRequest
        {
            Enabled = false,
            Orgs = [new PressApprovalOrgSettingWrite { OrgPersonaId = world.Org.ToString(), Required = true, Approver = route }],
            Version = 0,
        })).Outcome.Should().Be(PressSettingsOutcome.Ok);
        var held = await world.DraftAsync();
        (await world.PublishAsync(Author, held.Id, held.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);

        // Exercise on, this org off.
        (await world.SaveSettingsAsync(new PressApprovalSettingsWriteRequest
        {
            Enabled = true,
            DefaultApprover = route,
            Orgs = [new PressApprovalOrgSettingWrite { OrgPersonaId = world.Org.ToString(), Required = false }],
            Version = 1,
        })).Outcome.Should().Be(PressSettingsOutcome.Ok);
        var straight = await world.DraftAsync("Water main repaired");
        (await world.PublishAsync(Author, straight.Id, straight.Version)).Outcome.Should().Be(ReleasePublishOutcome.Ok);
    }

    [Fact]
    public async Task ListOrgs_ReportsTheEffectiveApprovalSetting()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        using (var scope = world.Press.InA())
        {
            (await Service(scope).ListOrgsAsync(Author)).Value!.Single().ApprovalRequired.Should().BeFalse();
        }

        await world.RouteAsync(new PressApproverRouteDto { PersonaId = world.Counsel.ToString() });

        using (var scope = world.Press.InA())
        {
            (await Service(scope).ListOrgsAsync(Author)).Value!.Single().ApprovalRequired.Should().BeTrue();
        }
    }

    // ---- author-side states (AC: pending_approval / returned) ----

    [Fact]
    public async Task APendingRelease_CannotBeEditedOrDeleted()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var edit = await world.World.UpdateAsync(Author, draft.Id, Write(world.Org, "A new headline", version: draft.Version));
        edit.Outcome.Should().Be(ReleaseAuthorOutcome.Conflict);
        edit.Errors.Should().Equal(ReleaseAuthorService.PendingApprovalMessage);
        edit.Current!.State.Should().Be(PressVocabulary.StatePendingApproval);

        using var scope = world.Press.InA();
        var delete = await Service(scope).DeleteAsync(Author, Guid.Parse(draft.Id));
        delete.Outcome.Should().Be(ReleaseAuthorOutcome.Conflict);
        delete.Errors.Should().Equal(ReleaseAuthorService.PendingApprovalMessage);
    }

    [Fact]
    public async Task TheListStateFilter_FindsPendingAndReturnedReleases()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var plain = await world.DraftAsync("Plain draft");
        var (pending, _) = await world.SubmittedAsync();
        var returnedDraft = await world.DraftAsync("To be returned");
        (await world.PublishAsync(Author, returnedDraft.Id, returnedDraft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        (await world.ReturnAsync(ApprovalWorld.Approver, returnedDraft.Id, "Add the shelter addresses.")).Outcome
            .Should().Be(PressApprovalOutcome.Ok);

        using var scope = world.Press.InA();
        async Task<string[]> Ids(string state) =>
            (await Service(scope).ListAsync(Author, null, state)).Value!.Select(r => r.Id).ToArray();

        (await Ids(PressVocabulary.StatePendingApproval)).Should().Equal(pending.Id);
        (await Ids(PressVocabulary.StateReturned)).Should().Equal(returnedDraft.Id);
        (await Ids(PressVocabulary.StateDraft)).Should().Equal(plain.Id);
    }

    // ---- the publish-time gate (F05 runner; AC: approval cannot be bypassed by a participant) ----

    [Fact]
    public async Task AParticipantPublishThroughTheFunnel_OfAPendingRelease_IsHeld()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        using var scope = world.Press.InA();
        var result = await scope.Funnel.PublishAsync(
            Guid.Parse(draft.Id), null, new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = Author });

        result.Outcome.Should().Be(ContentPublishOutcome.Held);
        result.Errors.Should().Contain(ReleaseApprovalPublishGate.PendingReason);
    }

    [Fact]
    public async Task AReleaseScheduledBeforeApprovalWasSwitchedOn_IsHeldWhenTheRunnerPublishesIt_AndTheAuthorSeesADraft()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddHours(1))).Outcome
            .Should().Be(ReleasePublishOutcome.Ok);
        await world.RouteAsync(new PressApproverRouteDto { PersonaId = world.Counsel.ToString() });

        // One F05 runner tick at the embargo time: the publish-time approval gate refuses it, the runner returns it to draft.
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 90);
        await world.Runner().RunTickAsync();

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft);
        item.LastError.Should().Contain(ReleaseApprovalPublishGate.ApprovalRequiredReason, "staff read why it did not go out");
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease);

        var view = await world.AuthorViewAsync(draft.Id);
        view.State.Should().Be(PressVocabulary.StateDraft, "no approval is open; re-publishing asks for one");
        view.ReturnNote.Should().BeNull();
        ApprovalWorld.Json(view).Should().NotContain("lastError").And.NotContain(ReleaseApprovalPublishGate.ApprovalRequiredReason);
    }

    // ---- staff bypass (Q-E5-6) ----

    [Fact]
    public async Task AStaffPublishOfAPendingRelease_IsAllowed_WithTheGateNote_AndABypassedRowClosesTheApproval()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();

        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), null, FunnelHarness.Controller)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        var published = (await world.EventsForAsync(draft.Id)).Single(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished);
        JsonNode.Parse(published.Payload!)!["gateNote"]!.GetValue<string>().Should().Be(PressApprovalVocabulary.ControllerBypassNote);

        var trail = await world.TrailAsync(draft.Id);
        trail.Select(e => e.Kind).Should().Equal(PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindBypassed);
        var bypass = trail[1];
        bypass.ApprovalId.Should().Be(Guid.Parse(approvalId));
        bypass.ActorKind.Should().Be(PressApprovalVocabulary.ActorStaff);
        bypass.ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId);
        bypass.RequestedByHumanId.Should().Be(Author);

        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Should().BeEmpty("nothing is waiting any more");
        (await world.AuthorViewAsync(draft.Id)).State.Should().Be(PressVocabulary.StatePublished);
    }

    [Fact]
    public async Task AStaffPublishOfAReleaseThatIsNotPending_CarriesNoGateNote_AndNoBypassRow()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var draft = await world.DraftAsync();

        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), null, FunnelHarness.Controller)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        var published = (await world.EventsForAsync(draft.Id)).Single(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished);
        JsonNode.Parse(published.Payload!)!.AsObject().ContainsKey("gateNote").Should().BeFalse();
        (await world.TrailAsync(draft.Id)).Should().BeEmpty();
    }

    [Fact]
    public async Task ThePublishGate_IsSideEffectFree_EvaluatingAStaffPublishWritesNothing()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();
        var eventsBefore = (await world.Press.Funnel.EventsAsync()).Count;

        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            var gate = scope.Services.GetRequiredService<ReleaseApprovalPublishGate>();
            var decision = await gate.EvaluateAsync(
                item, new PublishContext { Action = PublishContext.Publish, Origin = ChannelVocabulary.OriginController, ActingHumanId = "human-ctl" });

            decision.Allowed.Should().BeTrue("controller authority");
            decision.AuditNote.Should().Be(PressApprovalVocabulary.ControllerBypassNote);
            scope.Services.GetRequiredService<PressApprovalPublishLedger>().TakeBypass(item.Id)!.ApprovalId
                .Should().Be(Guid.Parse(approvalId), "the bypass waits in request memory for the after-commit observer");
            scope.Db.ChangeTracker.Entries().Should().OnlyContain(e => e.State == EntityState.Unchanged, "the gate stages nothing");
        }

        (await world.TrailAsync(draft.Id)).Select(e => e.Kind).Should().Equal(PressApprovalVocabulary.KindApprovalRequested);
        (await world.Press.Funnel.EventsAsync()).Should().HaveCount(eventsBefore);
    }

    [Fact]
    public async Task TheBypassObserver_WritesNothing_WhenAnApproverDecidedAfterTheGateLooked()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (decided, approvalId) = await world.SubmittedAsync();
        var control = await world.DraftAsync("Second release");
        (await world.PublishAsync(Author, control.Id, control.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        var staffPublish = new PublishContext
        {
            Action = PublishContext.Publish, Origin = ChannelVocabulary.OriginController, ActingHumanId = "human-ctl",
        };

        using var scope = world.Press.InA();
        var gate = scope.Services.GetRequiredService<ReleaseApprovalPublishGate>();
        var observer = scope.Services.GetServices<IContentPublishedObserver>().OfType<ReleaseApprovalBypassObserver>().Single();
        var item = await scope.Db.ContentItems.AsNoTracking().SingleAsync(i => i.Id == Guid.Parse(decided.Id));
        var controlItem = await scope.Db.ContentItems.AsNoTracking().SingleAsync(i => i.Id == Guid.Parse(control.Id));
        (await gate.EvaluateAsync(item, staffPublish)).Allowed.Should().BeTrue();
        (await gate.EvaluateAsync(controlItem, staffPublish)).Allowed.Should().BeTrue();

        // After the gate looked, an approver approves the first release (committed in another unit of work).
        var request = (await world.TrailAsync(decided.Id)).Single();
        using (var other = world.Press.InA())
        {
            other.Db.PressReleaseEvents.Add(new PressReleaseEvent
            {
                Id = Guid.NewGuid(),
                ExerciseId = world.ExerciseId,
                ContentItemId = request.ContentItemId,
                ApprovalId = Guid.Parse(approvalId),
                Sequence = request.Sequence + 1,
                Kind = PressApprovalVocabulary.KindApproved,
                OrgPersonaId = request.OrgPersonaId,
                ActingHumanId = ApprovalWorld.Approver,
                ActorKind = PressApprovalVocabulary.ActorParticipant,
                ScenarioTime = request.ScenarioTime,
                WallClock = request.WallClock,
                RequestedByHumanId = Author,
                ReleaseVersion = request.ReleaseVersion,
            });
            await other.Db.SaveChangesAsync();
        }

        await observer.OnPublishedAsync(item);
        await observer.OnPublishedAsync(controlItem);

        (await world.TrailAsync(decided.Id)).Select(e => e.Kind).Should().Equal(
            [PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindApproved],
            "the approval is no longer the pending one, so there is nothing to close");
        (await world.TrailAsync(control.Id)).Select(e => e.Kind).Should().Equal(
            [PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindBypassed],
            "control: with no decision in between, the same observer closes the approval");
    }

    // ---- Gate-1 S-7: the staff-worded hold reason never reaches a participant ----

    [Fact]
    public async Task AParticipant409_CarriesTheParticipantSafePendingReason_NeverTheStaffWording()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var draft = await world.DraftAsync();

        // A funnel hold carrying the staff-worded reason while the release is NOT pending at re-read (the 409 fallback).
        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold(ReleaseApprovalPublishGate.PendingReason)));
        var result = await world.PublishAsync(Author, draft.Id, draft.Version);

        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        result.Errors.Should().Equal(ReleaseApprovalPublishGate.ParticipantPendingReason);
        string.Join(" ", result.Errors).Should().NotContainEquivalentOf("staff").And.NotContainEquivalentOf("bypass");
    }

    [Fact]
    public void TheLedger_ForgetsAnEarlierEvaluation()
    {
        var ledger = new PressApprovalPublishLedger();
        var id = Guid.NewGuid();
        ledger.MarkApproved(id);
        ledger.RecordBypass(id, Guid.NewGuid(), "human-ctl");

        ledger.Forget(id);

        ledger.IsApproved(id).Should().BeFalse();
        ledger.TakeBypass(id).Should().BeNull();
    }
}
