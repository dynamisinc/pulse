namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Channels.Contracts;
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
            trail.Approvals[1].LatencySec.Should().NotBeNull();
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
        latency.Should().BeGreaterThan(0, "twenty scenario minutes passed");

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
    public void TheDerivedAttachmentRow_IsNotAMediaChange_ThePayloadDocumentIs()
    {
        var mediaId = Guid.NewGuid().ToString();
        var inline = Guid.NewGuid().ToString();
        JsonObject Snapshot(bool document, bool attachmentRow, bool inlineImage)
        {
            var media = new JsonArray();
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
    }
}
