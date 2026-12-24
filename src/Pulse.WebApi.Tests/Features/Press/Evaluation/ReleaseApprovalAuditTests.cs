namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Approval;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 12 (#748), the approval half of AC "Evaluator read model" and AC "Latency joins": the default
/// <see cref="TelemetryReleaseAuditReader"/> reads story 06's <c>press_approval_*</c> events from the telemetry store, only in
/// its own exercise (XC-001), and the evaluator read model shows a real request → approve with its latency, also as
/// <c>joinKeys.approvalLatencySec</c>. Also the edit diff's media rule (S-1): the attachment row derived from
/// <c>payload.document</c> is not reported as a <c>media</c> change. EF in-memory, the real <c>AddPress()</c> and story 06's
/// real approval service (<see cref="ApprovalWorld"/>).
/// </summary>
public sealed class ReleaseApprovalAuditTests
{
    [Fact]
    public async Task TheDefaultAuditReader_ReadsApprovals_OnlyFromItsOwnExercise()
    {
        const string note = "Confirm the address first.";
        using var approval = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await approval.SubmittedAsync();
        (await approval.ReturnAsync(ApprovalWorld.Approver, draft.Id, note)).Outcome.Should().Be(PressApprovalOutcome.Ok);
        var id = Guid.Parse(draft.Id);

        using (var scope = approval.Press.InA())
        {
            var reader = scope.Services.GetRequiredService<IReleaseAuditReader>();
            reader.Should().BeOfType<TelemetryReleaseAuditReader>();
            reader.ApprovalsAvailable.Should().BeTrue("the reader sees story 06's approval events");

            var trail = (await reader.ReadAsync([id]))[id];
            trail.Approvals.Select(a => a.Kind).Should().Equal(ReleaseAuditKinds.ApprovalRequested, ReleaseAuditKinds.ApprovalReturned);
            trail.Approvals.Should().OnlyContain(a => a.ApprovalId == Guid.Parse(approvalId));
            trail.Approvals[0].ActingHumanId.Should().Be(Author, "the request is the author's (envelope actor)");
            trail.Approvals[1].ActingHumanId.Should().Be(ApprovalWorld.Approver);
            trail.Approvals[1].ApproverHumanId.Should().Be(ApprovalWorld.Approver, "from the payload");
            trail.Approvals[1].NoteLength.Should().Be(note.Length, "the note length, never the note");
            trail.Approvals[1].LatencySec.Should().Be(0, "no time passed between the request and the return");
            trail.Embargo.Should().BeEmpty("approval rows are never read as embargo entries");
        }

        using (var scope = approval.Press.In(approval.Press.OtherExerciseId))
        {
            (await scope.Services.GetRequiredService<IReleaseAuditReader>().ReadAsync([id]))
                .Should().BeEmpty("another exercise's approval events are invisible (XC-001)");
            (await scope.Db.TelemetryEvents.IgnoreQueryFilters().CountAsync(
                    e => e.Target!.EntityId == draft.Id && e.EventType.StartsWith("press_approval_")))
                .Should().Be(2, "the rows exist: B's empty trail is the scope closing the door");
        }

        using (var scope = approval.Press.In(Guid.Empty))
        {
            (await scope.Services.GetRequiredService<IReleaseAuditReader>().ReadAsync([id]))
                .Should().BeEmpty("an unset scope fails closed");
        }
    }

    [Fact]
    public async Task TheReadModel_ShowsARealRequestThenApprove_WithItsLatency_InTheJoinKeysToo()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        approval.Press.Funnel.Clock.Start(approval.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var (draft, approvalId) = await approval.SubmittedAsync();
        approval.Press.Funnel.Clock.Jump(approval.ExerciseId, 20);
        (await approval.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);

        var approvedEvent = (await approval.EventsForAsync(draft.Id))
            .Single(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved);
        var latency = JsonNode.Parse(approvedEvent.Payload!)!["latencySec"]!.GetValue<double>();
        latency.Should().Be(1200, "twenty scenario minutes passed between the request and the decision");

        using var scope = approval.Press.InA();
        var list = (await scope.Services.GetRequiredService<ReleaseEvaluationService>().ListAsync()).Value!;
        list.ApprovalsAvailable.Should().BeTrue();
        var release = list.Releases.Single(r => r.ReleaseId == draft.Id);
        release.Approvals.Select(a => (a.Kind, a.ApprovalId)).Should().Equal(
            (ReleaseAuditKinds.ApprovalRequested, approvalId), (ReleaseAuditKinds.ApprovalApproved, approvalId));
        release.Approvals[1].LatencySec.Should().Be(latency);
        release.Approvals[1].ApproverHumanId.Should().Be(ApprovalWorld.Approver);
        release.JoinKeys.ApprovalLatencySec.Should().Be(latency, "E10's join key is the approving decision's latency (EVL-010)");
        release.Attribution.Single(a => a.ActingHumanId == ApprovalWorld.Approver).Actions.Should().Contain("approval");
    }

    [Fact]
    public async Task ARequestReturnedThenRequestedAgainAndApproved_ReadsInOrder_AndTheLatencyIsTheSecondCycles()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        var funnel = approval.Press.Funnel;
        funnel.Clock.Start(approval.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);

        // Cycle 1: request, then return at once.
        var (draft, firstApproval) = await approval.SubmittedAsync();
        (await approval.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Check the address.")).Outcome.Should().Be(PressApprovalOutcome.Ok);

        // Cycle 2: later, the author edits and requests again; one running minute plus a twenty-minute jump after that (1260
        // scenario seconds), the approver approves.
        funnel.Time.Advance(TimeSpan.FromMinutes(1));
        funnel.Clock.Jump(approval.ExerciseId, 5);
        var current = await funnel.ItemAsync(draft.Id);
        var edited = await approval.World.UpdateAsync(
            Author, draft.Id, Write(approval.Org, body: "<p>Fulton County has opened three shelters at the schools.</p>", version: current.Version));
        edited.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        var held = await approval.PublishAsync(Author, draft.Id, edited.Value!.Version);
        held.Outcome.Should().Be(Pulse.WebApi.Features.Press.Publishing.ReleasePublishOutcome.Held);
        var secondApproval = held.Value!.ApprovalId!;
        secondApproval.Should().NotBe(firstApproval, "a new request is a new approval");

        funnel.Time.Advance(TimeSpan.FromMinutes(1));
        funnel.Clock.Jump(approval.ExerciseId, 20);
        (await approval.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);
        var secondCycleLatency = JsonNode.Parse((await approval.EventsForAsync(draft.Id))
            .Single(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved).Payload!)!["latencySec"]!.GetValue<double>();

        using var scope = approval.Press.InA();
        var release = (await scope.Services.GetRequiredService<ReleaseEvaluationService>().ListAsync()).Value!.Releases
            .Single(r => r.ReleaseId == draft.Id);
        release.Approvals.Select(a => a.Kind).Should().Equal(
            [ReleaseAuditKinds.ApprovalRequested, ReleaseAuditKinds.ApprovalReturned, ReleaseAuditKinds.ApprovalRequested, ReleaseAuditKinds.ApprovalApproved],
            "the trail is oldest first");
        release.Approvals.Select(a => a.ApprovalId).Should().Equal(firstApproval, firstApproval, secondApproval, secondApproval);
        release.Approvals[1].LatencySec.Should().Be(0, "the first cycle was returned at once");
        release.Approvals[3].ApprovalId.Should().Be(secondApproval, "the approve decided the second request");
        secondCycleLatency.Should().Be(1260, "a running minute and a twenty-minute jump from the second request to the approve");
        release.JoinKeys.ApprovalLatencySec.Should().Be(secondCycleLatency, "the approving decision's latency, not the first cycle's");
    }

    [Fact]
    public async Task AnApprovalRow_WithNoReadableApprovalId_IsSkipped_TheGoodOneIsRead()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        var draft = await approval.DraftAsync();
        var good = Guid.NewGuid();
        using (var scope = approval.Press.InA())
        {
            scope.Db.TelemetryEvents.AddRange(
                ApprovalRow(approval.ExerciseId, draft.Id, "{\"latencySec\":0}"),
                ApprovalRow(approval.ExerciseId, draft.Id, "{\"approvalId\":\"not-a-guid\",\"latencySec\":0}"),
                ApprovalRow(approval.ExerciseId, draft.Id, "{\"approvalId\":\"" + good + "\",\"latencySec\":0}"));
            await scope.Db.SaveChangesAsync();
        }

        using (var scope = approval.Press.InA())
        {
            var id = Guid.Parse(draft.Id);
            var trail = (await scope.Services.GetRequiredService<IReleaseAuditReader>().ReadAsync([id]))[id];
            trail.Approvals.Should().ContainSingle("a row with no readable approval id is skipped, never an error")
                .Which.ApprovalId.Should().Be(good);
        }
    }

    [Fact]
    public async Task EqualInstants_ReadByScenarioTimeThenRequestFirstThenEventId_NotByInsertionOrder()
    {
        using var approval = await ApprovalWorld.CreateAsync();
        var draft = await approval.DraftAsync();
        var (first, second) = (Guid.NewGuid(), Guid.NewGuid());
        var wall = FunnelHarness.WallStart;
        var scenario = FunnelHarness.ScenarioStart;
        using (var scope = approval.Press.InA())
        {
            // All approval rows share ONE wall instant and are inserted newest first, with event ids against the true order.
            // Scenario time separates cycle 1 from cycle 2; inside cycle 2 both clocks tie and the request reads first. The
            // two embargo rows tie on everything: the event id decides.
            scope.Db.TelemetryEvents.AddRange(
                Row(ChannelTelemetryEventTypes.PressEmbargoCancelled, "bbbbbbbb-0000-0000-0000-000000000000", wall.AddMinutes(1), scenario.AddMinutes(3), "{}"),
                Row(ChannelTelemetryEventTypes.PressEmbargoSet, "aaaaaaaa-0000-0000-0000-000000000000", wall.AddMinutes(1), scenario.AddMinutes(3), "{}"),
                Row(ChannelTelemetryEventTypes.PressApprovalApproved, "00000000-0000-0000-0000-000000000001", wall, scenario.AddMinutes(2), Decision(second)),
                Row(ChannelTelemetryEventTypes.PressApprovalRequested, "11111111-0000-0000-0000-000000000000", wall, scenario.AddMinutes(2), Decision(second)),
                Row(ChannelTelemetryEventTypes.PressApprovalReturned, "eeeeeeee-0000-0000-0000-000000000000", wall, scenario.AddMinutes(1), Decision(first)),
                Row(ChannelTelemetryEventTypes.PressApprovalRequested, "ffffffff-0000-0000-0000-000000000000", wall, scenario, Decision(first)));
            await scope.Db.SaveChangesAsync();
        }

        using (var scope = approval.Press.InA())
        {
            var id = Guid.Parse(draft.Id);
            var trail = (await scope.Services.GetRequiredService<IReleaseAuditReader>().ReadAsync([id]))[id];
            trail.Approvals.Select(a => (a.Kind, a.ApprovalId)).Should().Equal(
                [
                    (ReleaseAuditKinds.ApprovalRequested, first),
                    (ReleaseAuditKinds.ApprovalReturned, first),
                    (ReleaseAuditKinds.ApprovalRequested, second),
                    (ReleaseAuditKinds.ApprovalApproved, second),
                ],
                "wall clock, then scenario time, then a request before its decision: never the insertion or event-id order");
            trail.Embargo.Select(e => e.Kind).Should().Equal(
                [ReleaseAuditKinds.EmbargoSet, ReleaseAuditKinds.EmbargoCancelled], "a full tie falls to the event id, never the insertion order");
        }

        TelemetryEvent Row(string eventType, string eventId, DateTimeOffset at, DateTimeOffset scenarioAt, string payload) =>
            ApprovalRow(approval.ExerciseId, draft.Id, payload, eventType, eventId, at, scenarioAt);

        static string Decision(Guid approvalId) => "{\"approvalId\":\"" + approvalId + "\",\"latencySec\":0}";
    }

    [Fact]
    public void TheDerivedAttachmentRow_IsNotAMediaChange_ThePayloadDocumentIs()
    {
        var mediaId = Guid.NewGuid().ToString();
        var inline = Guid.NewGuid().ToString();
        var attachedImage = Guid.NewGuid().ToString();
        JsonObject Snapshot(bool document, bool attachmentRow, bool inlineImage, bool imageAsAttachment = false)
        {
            var media = new JsonArray();
            if (imageAsAttachment)
            {
                media.Add(new JsonObject { ["mediaId"] = attachedImage, ["role"] = ChannelVocabulary.MediaRoleAttachment, ["alt"] = "A map" });
            }

            if (inlineImage)
            {
                media.Add(new JsonObject { ["mediaId"] = inline, ["role"] = ChannelVocabulary.MediaRoleInline, ["alt"] = "A shelter" });
            }

            if (attachmentRow)
            {
                media.Add(new JsonObject { ["mediaId"] = mediaId, ["role"] = ChannelVocabulary.MediaRoleAttachment, ["alt"] = null });
            }

            var payload = new JsonObject { ["kind"] = "release" };
            if (document)
            {
                payload["document"] = new JsonObject { ["mediaId"] = mediaId };
            }

            return new JsonObject { ["headline"] = "Shelters open", ["bodyHtml"] = "<p>Open.</p>", ["media"] = media, ["payload"] = payload };
        }

        ReleaseEditDiff.Summarize(Snapshot(false, false, false), Snapshot(true, true, false)).ChangedFields
            .Should().Equal(["document"], "a PDF attach is the document, not also media");
        ReleaseEditDiff.Summarize(Snapshot(true, false, false), Snapshot(true, true, false)).ChangedFields
            .Should().BeEmpty("a pre-fix release's healing save (the row appearing) changes nothing the author did");
        ReleaseEditDiff.Summarize(Snapshot(true, true, false), Snapshot(true, true, true)).ChangedFields
            .Should().Equal(["media"], "any other media change still counts");
        ReleaseEditDiff.Summarize(Snapshot(true, true, false), Snapshot(true, true, false, imageAsAttachment: true)).ChangedFields
            .Should().Equal(["media"], "an image a staff, inject or engine writer attached is a real media change, not the derived row");
    }

    [Fact]
    public void EachSnapshot_DropsTheRowDerivedFromItsOwnDocument()
    {
        var (docA, docB, image) = (Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), Guid.NewGuid().ToString());
        static JsonObject Snap(string? document, params (string MediaId, string Role)[] rows)
        {
            var media = new JsonArray();
            foreach (var (mediaId, role) in rows)
            {
                media.Add(new JsonObject { ["mediaId"] = mediaId, ["role"] = role, ["alt"] = null });
            }

            var payload = new JsonObject { ["kind"] = "release" };
            if (document is not null)
            {
                payload["document"] = new JsonObject { ["mediaId"] = document };
            }

            return new JsonObject { ["headline"] = "Shelters open", ["bodyHtml"] = "<p>Open.</p>", ["media"] = media, ["payload"] = payload };
        }

        var inline = (image, ChannelVocabulary.MediaRoleInline);
        ReleaseEditDiff.Summarize(
                Snap(docA, inline, (docA, ChannelVocabulary.MediaRoleAttachment)),
                Snap(docB, inline, (docB, ChannelVocabulary.MediaRoleAttachment)))
            .ChangedFields.Should().Equal(["document"], "a PDF swap: each snapshot drops the row derived from its OWN document");
        ReleaseEditDiff.Summarize(
                Snap(docA, inline, (docA, ChannelVocabulary.MediaRoleAttachment)),
                Snap(null, inline))
            .ChangedFields.Should().Equal(["document"], "a detach: the before snapshot's derived row goes with its document");
    }

    private static TelemetryEvent ApprovalRow(
        Guid exerciseId,
        string itemId,
        string payload,
        string? eventType = null,
        string? eventId = null,
        DateTimeOffset? wall = null,
        DateTimeOffset? scenario = null) => new()
    {
        EventId = eventId ?? Guid.NewGuid().ToString(),
        SchemaVersion = "v0",
        ExerciseId = exerciseId,
        EventType = eventType ?? ChannelTelemetryEventTypes.PressApprovalRequested,
        Channel = ChannelVocabulary.Press,
        Actor = new TelemetryActor { Kind = "participant", ParticipantId = $"acct-{Guid.NewGuid():N}", ActingHumanId = Author },
        WallClockTime = wall ?? FunnelHarness.WallStart,
        ScenarioTime = scenario ?? FunnelHarness.ScenarioStart,
        TimeZone = "UTC",
        Target = new TelemetryTarget { EntityType = "content_item", EntityId = itemId },
        Payload = payload,
        EmittedAt = wall ?? FunnelHarness.WallStart,
    };
}
