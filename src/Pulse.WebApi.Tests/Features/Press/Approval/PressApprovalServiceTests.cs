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
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 06 (#742): approve (applies the author's intent as the author), return with a note, the draft diff, the
/// self-approval rule, the C-1 controller record, and the embargo-cancel audit and notices.
/// </summary>
public sealed class PressApprovalServiceTests
{
    // ---- approve (AC: Approve publishes as the author) ----

    [Fact]
    public async Task Approve_PublishesAsTheAuthor_WithTheCrossPost_AndApprovalRequiredTrue_AndOneApprovedEvent()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync(crossPostText: "Shelters are open tonight.");

        var result = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id, draft.Version);

        result.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", result.Errors));
        var decision = result.Value!;
        decision.Decision.Should().Be("approved");
        decision.ApprovalId.Should().Be(approvalId);
        decision.ReleaseState.Should().Be(PressVocabulary.StatePublished);
        decision.EmbargoLapsed.Should().BeFalse();
        decision.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Posted);
        world.Press.Funnel.PairedPoster!.Posts.Should().ContainSingle().Which.Text.Should().Be("Shelters are open tonight.");

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusPublished);
        item.Version.Should().Be(draft.Version + 1, "approve publishes through the funnel, which bumps the version once");

        var events = await world.EventsForAsync(draft.Id);
        var release = events.Should().ContainSingle(e => e.EventType == ContentTelemetry.PressRelease).Subject;
        release.Actor.ActingHumanId.Should().Be(Author, "the release goes out as the author (D4-007)");
        var payload = JsonNode.Parse(release.Payload!)!.AsObject();
        payload["approvalRequired"]!.GetValue<bool>().Should().BeTrue();
        payload["crossPost"]!.GetValue<bool>().Should().BeTrue();

        var approved = events.Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved).Subject;
        approved.Actor.ActingHumanId.Should().Be(ApprovalWorld.Approver);
        var facts = JsonNode.Parse(approved.Payload!)!.AsObject();
        facts["approvalId"]!.GetValue<string>().Should().Be(approvalId);
        facts["approverHumanId"]!.GetValue<string>().Should().Be(ApprovalWorld.Approver);
        facts["latencySec"]!.GetValue<double>().Should().BeGreaterThanOrEqualTo(0);

        var trail = await world.TrailAsync(draft.Id);
        trail.Select(e => e.Kind).Should().Equal(PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindApproved);
        trail[1].Fingerprint.Should().HaveLength(64);
        trail[1].RequestedByHumanId.Should().Be(Author);
    }

    [Fact]
    public async Task Approve_AScheduleIntent_EmbargoesAsTheAuthor_AndTheRunnerPublishIsAllowedOnTheApproval()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        var embargo = FunnelHarness.ScenarioStart.AddHours(2);
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, embargo, crossPost: true)).Outcome.Should().Be(ReleasePublishOutcome.Held);

        var result = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        result.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.ReleaseState.Should().Be(PressVocabulary.StateScheduled);
        DateTimeOffset.Parse(result.Value.ScheduledScenarioTime!, System.Globalization.CultureInfo.InvariantCulture).Should().Be(embargo);
        result.Value.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Scheduled);
        var set = (await world.EventsForAsync(draft.Id)).Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoSet).Subject;
        set.Actor.ActingHumanId.Should().Be(Author);

        // One F05 runner tick at the embargo time publishes it as the author, on the standing approval.
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 150);
        (await world.Runner().RunTickAsync()).Should().Be(1);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);

        var payload = JsonNode.Parse((await world.EventsForAsync(draft.Id)).Single(e => e.EventType == ContentTelemetry.PressRelease).Payload!)!;
        payload["approvalRequired"]!.GetValue<bool>().Should().BeTrue();
        payload["embargoed"]!.GetValue<bool>().Should().BeTrue();
    }

    [Fact]
    public async Task Approve_AfterTheEmbargoTimeHasPassed_PublishesNow_WithEmbargoLapsed()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddMinutes(30))).Outcome
            .Should().Be(ReleasePublishOutcome.Held);
        world.Press.Funnel.Time.Advance(TimeSpan.FromHours(1));

        var result = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        result.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.ReleaseState.Should().Be(PressVocabulary.StatePublished);
        result.Value.EmbargoLapsed.Should().BeTrue();
        result.Value.ScheduledScenarioTime.Should().BeNull();
    }

    [Fact]
    public async Task Approve_Refusals_400_409_AndTheSubmitter403()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        var id = Guid.Parse(draft.Id);

        (await world.WithServiceAsync(s => s.ApproveAsync(ApprovalWorld.Approver, id, null))).Errors
            .Should().Equal(PressApprovalService.BodyRequiredMessage);
        (await world.WithServiceAsync(s => s.ApproveAsync(ApprovalWorld.Approver, id, new PressApproveRequest { Confirmed = false })))
            .Errors.Should().Equal(PressApprovalService.ConfirmRequiredMessage);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id, draft.Version + 5)).Errors
            .Should().Equal(PressApprovalService.StaleVersionMessage);

        // The author is not routed (the route is the Counsel persona): the one 404, never a 403 that confirms the release.
        (await world.ApproveAsync(Author, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.NotFound);

        (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Fix the phone number.")).Outcome.Should().Be(PressApprovalOutcome.Ok);
        var late = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);
        late.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        late.Errors.Should().Equal(PressApprovalService.NotPendingMessage);
        (await world.TrailAsync(draft.Id)).Should().HaveCount(2, "a refused decision writes nothing");
    }

    // ---- Gate-1 W-1: an approval names the content it covers ----

    [Fact]
    public async Task Approve_WithoutAVersion_Is400_AndWritesNothing()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var result = await world.WithServiceAsync(s => s.ApproveAsync(
            ApprovalWorld.Approver, Guid.Parse(draft.Id), new PressApproveRequest { Confirmed = true }));

        result.Outcome.Should().Be(PressApprovalOutcome.Invalid);
        result.Errors.Should().Equal(PressApprovalService.VersionRequiredMessage);
        (await world.TrailAsync(draft.Id)).Should().ContainSingle("a refused approve records nothing");
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
    }

    [Fact]
    public async Task Approve_WhenTheContentChangedWhilePending_WithoutAVersionChange_Is409_AndNothingIsPublished()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        // A staff-side change of the pending release that the version does not record (a direct edit or a restore).
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            item.Headline = "Shelters CLOSED at three county schools";
            await scope.Db.SaveChangesAsync();
        }

        // The approver names the version they see now; the content is still not what the author submitted.
        var result = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        result.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        result.Errors.Should().Equal(PressApprovalService.ContentChangedMessage);
        (await world.TrailAsync(draft.Id)).Should().ContainSingle("nothing is recorded");
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease)
            .And.NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved);
    }

    // ---- Gate-1 S-2: an unreadable intent never falls back to publishing now ----

    [Theory]
    [InlineData("{\"action\":\"schedule\",\"scenarioTime\":\"not-a-time\",\"crossPost\":false}")]
    [InlineData("{\"action\":\"schedule\",\"scenarioTime\":null,\"crossPost\":false}")]
    [InlineData("{\"action\":\"teleport\",\"crossPost\":false}")]
    [InlineData(null)]
    public async Task Approve_WhenTheStoredIntentCannotBeRead_Is409_RecordsNothing_AndNeverPublishesNow(string? intentJson)
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddHours(2))).Outcome
            .Should().Be(ReleasePublishOutcome.Held);
        using (var scope = world.Press.InA())
        {
            var request = await scope.Db.PressReleaseEvents.SingleAsync(e => e.ContentItemId == Guid.Parse(draft.Id));
            request.IntentJson = intentJson;
            await scope.Db.SaveChangesAsync();
        }

        var result = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        result.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        result.Errors.Should().Equal(PressApprovalService.IntentUnreadableMessage);
        (await world.TrailAsync(draft.Id)).Should().ContainSingle("the intent is read before the decision is recorded");
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft, "never published now");
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease);
    }

    // ---- Gate-1 W-3: approved, then the publish is refused ----

    [Fact]
    public async Task Approve_ThenThePublishIsRefused_TheApprovalStands_AndTheAuthorCanPublishWithoutANewApproval()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        var paused = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."));
        world.Press.Funnel.Gates.Add(paused);

        var result = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        result.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        result.Errors.Should().Equal(PressApprovalService.PublishRefusedMessage, "Writes are paused.");
        (await world.TrailAsync(draft.Id)).Select(e => e.Kind).Should().Equal(
            PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindApproved);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);

        // The message is true: once the funnel lets it through, the author publishes on the standing approval.
        world.Press.Funnel.Gates.Remove(paused);
        var current = await world.AuthorViewAsync(draft.Id);
        var published = await world.PublishAsync(Author, draft.Id, current.Version);
        published.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", published.Errors));
        published.Value!.Release.State.Should().Be(PressVocabulary.StatePublished);
        (await world.TrailAsync(draft.Id)).Should().HaveCount(2, "no new approval was asked for");
    }

    [Fact]
    public async Task Approve_ThenThePublishIsRefused_AfterTheContentChanged_SaysTheApprovalNoLongerCoversIt()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        var gate = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."))
        {
            Entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously),
            Release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously),
        };
        world.Press.Funnel.Gates.Add(gate);

        // The decision commits; while the funnel is evaluating, a staff edit changes the content.
        var approving = world.ApproveAsync(ApprovalWorld.Approver, draft.Id);
        await gate.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            item.Headline = "Shelters open at FOUR county schools";
            await scope.Db.SaveChangesAsync();
        }

        gate.Release.SetResult();
        var result = await approving.WaitAsync(TimeSpan.FromSeconds(10));

        result.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        result.Errors.Should().Equal(PressApprovalService.PublishRefusedChangedMessage, "Writes are paused.");
        result.Errors.Should().NotContain(PressApprovalService.PublishRefusedMessage, "the author can NOT publish on this approval");
    }

    // ---- Gate-1 S-3: the participant world never reads "bypassed" ----

    [Fact]
    public async Task AStaffBypass_ReadsAsClosed_WithNoActor_OnEveryParticipantView_AndTheStaffAuditKeepsBypassed()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), null, FunnelHarness.Controller)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        var audit = (await world.WithServiceAsync(s => s.AuthorAuditAsync(OrgMate, Guid.Parse(draft.Id)))).Value!;
        audit.Select(e => e.Kind).Should().Equal(PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.AuditKindClosed);
        audit[1].By.Should().BeNull("no staff actor is shown in the fiction");
        ApprovalWorld.Json(audit).Should().NotContain("bypass").And.NotContain(FunnelHarness.Controller.ActingHumanId!);

        var detail = (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!;
        detail.Approval.ApprovalId.Should().Be(approvalId);
        detail.Approval.Status.Should().Be(PressApprovalVocabulary.StatusClosed);
        ApprovalWorld.Json(detail).Should().NotContain("bypass");

        var staff = (await world.WithServiceAsync(s => s.StaffAuditAsync(Guid.Parse(draft.Id)))).Value!;
        staff.Select(e => e.Kind).Should().Equal(PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindBypassed);
        staff[1].ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId);
    }

    // ---- self-approval (AC: sole-approver flag) ----

    [Fact]
    public async Task TheSubmitter_CannotApproveTheirOwnRelease_UnlessTheFlagIsOnAndTheyAreTheOnlyApprover()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var solo = await world.Press.AddOrgAsync(world.ExerciseId, "Duty Officer", "dutyofficer", pio: false);

        // The author also plays the Duty Officer (a second account of the same human).
        await world.Press.AddAuthorAsync(world.ExerciseId, solo, Author, "Jordan Alvarez", role: EnrollmentRoles.Participant);
        await world.RouteAsync(new PressApproverRouteDto { PersonaId = solo.ToString() }, allowSelfApproval: false);
        var (first, _) = await world.SubmittedAsync();

        var refused = await world.ApproveAsync(Author, first.Id);
        refused.Outcome.Should().Be(PressApprovalOutcome.Forbidden);
        refused.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
        (await world.DetailAsync(Author, first.Id)).Value!.Approval.CanApprove.Should().BeFalse();

        // Return is open to every routed approver, the submitter included.
        (await world.ReturnAsync(Author, first.Id, "Withdrawn: wrong shelter list.")).Outcome.Should().Be(PressApprovalOutcome.Ok);

        await world.RouteAsync(new PressApproverRouteDto { PersonaId = solo.ToString() }, allowSelfApproval: true);
        var second = await world.DraftAsync("Second release");
        (await world.PublishAsync(Author, second.Id, second.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        (await world.DetailAsync(Author, second.Id)).Value!.Approval.CanApprove.Should().BeTrue();
        (await world.ApproveAsync(Author, second.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok, "the sole approver may self-approve");

        // A second approver for the same persona: no longer the sole approver.
        await world.Press.AddAuthorAsync(world.ExerciseId, solo, "human-second-duty", "Casey Ford", role: EnrollmentRoles.Participant);
        var third = await world.DraftAsync("Third release");
        (await world.PublishAsync(Author, third.Id, third.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        (await world.ApproveAsync(Author, third.Id)).Outcome.Should().Be(PressApprovalOutcome.Forbidden);
    }

    // ---- C-1: a controller through a participant route ----

    [Fact]
    public async Task AControllerApprovingThroughAParticipantSession_IsRecordedAsController()
    {
        using var world = await ApprovalWorld.CreateAsync();
        const string controllerHuman = "human-controller-acting";
        using (var scope = world.Press.InA())
        {
            var personId = Guid.NewGuid();
            var participant = new Enrollment
            {
                Id = Guid.NewGuid(), ExerciseId = world.ExerciseId, Role = EnrollmentRoles.Participant, PersonaId = world.Counsel,
                PersonId = personId, CreatedAt = FunnelHarness.WallStart,
            };
            scope.Db.Enrollments.Add(participant);
            scope.Db.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(), ExerciseId = world.ExerciseId, Role = EnrollmentRoles.Controller, PersonId = personId,
                CreatedAt = FunnelHarness.WallStart,
            });
            scope.Db.Accounts.Add(new Account
            {
                Id = Guid.NewGuid(), ExerciseId = world.ExerciseId, Username = "ctl-" + Guid.NewGuid().ToString("N")[..6],
                DisplayName = "Morgan Lee", EnrollmentId = participant.Id, ActingHumanId = controllerHuman, CreatedAt = FunnelHarness.WallStart,
            });
            await scope.Db.SaveChangesAsync();
        }

        var (draft, _) = await world.SubmittedAsync();
        (await world.ApproveAsync(controllerHuman, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);

        (await world.TrailAsync(draft.Id)).Last().ActorKind.Should().Be(PressApprovalVocabulary.ActorController);
    }

    // ---- return (AC: Return requires a note) ----

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("<b></b>")]
    public async Task Return_WithoutANote_Is400_AndWritesNothing(string? note)
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var result = await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, note);

        result.Outcome.Should().Be(PressApprovalOutcome.Invalid);
        result.Errors.Should().Equal(PressApprovalService.NoteRequiredMessage);
        (await world.TrailAsync(draft.Id)).Should().ContainSingle();
    }

    [Fact]
    public async Task Return_WithATooLongNote_Is400()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var result = await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, new string('x', PressApprovalVocabulary.MaxNoteLength + 1));

        result.Errors.Should().Equal(PressApprovalService.NoteTooLongMessage);
    }

    [Fact]
    public async Task Return_RecordsTheNote_WithoutAVersionBump_AndTheFirstSavedEditClearsIt_AndResubmitShowsTheDiff()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();

        var result = await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "  Add the <script>x</script>shelter addresses.  ");

        result.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.ReleaseState.Should().Be(PressVocabulary.StateReturned);
        var returned = (await world.EventsForAsync(draft.Id)).Single(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalReturned);
        var facts = JsonNode.Parse(returned.Payload!)!.AsObject();
        facts["approvalId"]!.GetValue<string>().Should().Be(approvalId);
        facts["noteLength"]!.GetValue<int>().Should().Be("Add the shelter addresses.".Length, "the note is sanitized, stripped and trimmed first");

        var view = await world.AuthorViewAsync(draft.Id);
        view.State.Should().Be(PressVocabulary.StateReturned);
        view.Version.Should().Be(draft.Version, "a return never bumps the version");
        view.ReturnNote!.Text.Should().Be("Add the shelter addresses.");
        view.ReturnNote.ByDisplayName.Should().Be(ApprovalWorld.ApproverName);

        // Editable like a draft; the first saved edit clears the return.
        var edit = await world.World.UpdateAsync(
            Author, draft.Id, Write(world.Org, body: "<p>Fulton County has opened three shelters: Northside, Eastside and Westview.</p>", version: draft.Version));
        edit.Outcome.Should().Be(Pulse.WebApi.Features.Press.Authoring.ReleaseAuthorOutcome.Ok, string.Join("; ", edit.Errors));
        edit.Value!.State.Should().Be(PressVocabulary.StateDraft);
        edit.Value.ReturnNote.Should().BeNull();

        // Resubmit: held again on a NEW approval, and the review diffs against what the approver last saw.
        var again = await world.PublishAsync(Author, draft.Id, edit.Value.Version);
        again.Outcome.Should().Be(ReleasePublishOutcome.Held);
        again.Value!.ApprovalId.Should().NotBe(approvalId);

        var detail = (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!;
        detail.Diff.Should().NotBeNull();
        detail.Diff!.Baseline.ApprovalId.Should().Be(approvalId);
        detail.Diff.Baseline.Outcome.Should().Be(PressApprovalVocabulary.StatusReturned);
        detail.Diff.BodyChanged.Should().BeTrue();
        detail.Diff.Body.Should().Contain(r => r.Op == "added" && r.Text.Contains("Northside", StringComparison.Ordinal));
        detail.Diff.Headline.Should().BeNull("the headline did not change");
        detail.Audit.Select(a => a.Kind).Should().Equal("approval_requested", "returned", "approval_requested");
        detail.Audit[1].Note.Should().Be("Add the shelter addresses.");
        detail.Audit[1].By!.DisplayName.Should().Be(ApprovalWorld.ApproverName);
    }

    [Fact]
    public async Task TheFirstReview_HasNoDiff()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync(crossPostText: "Shelters are open.");

        var detail = await world.DetailAsync(ApprovalWorld.Approver, draft.Id);

        detail.Outcome.Should().Be(PressApprovalOutcome.Ok);
        detail.Value!.Diff.Should().BeNull();
        detail.Value.Approval.ApprovalId.Should().Be(approvalId);
        detail.Value.Approval.Status.Should().Be(PressApprovalVocabulary.StatusPending);
        detail.Value.Approval.CanApprove.Should().BeTrue();
        detail.Value.Approval.CrossPost.Should().BeTrue();
        detail.Value.Approval.OrgName.Should().Be(OrgName);
        detail.Value.Approval.RequestedBy!.DisplayName.Should().Be("Jordan Alvarez");
        detail.Value.Release.State.Should().Be(PressVocabulary.StatePendingApproval);
        detail.Value.Release.Payload.Org.Name.Should().Be(OrgName);
    }

    // ---- inbox (AC: approvers see their routed orgs only) ----

    [Fact]
    public async Task TheInbox_ListsTheRequestsRoutedToTheCaller_AndNothingForAnyoneElse()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();

        var inbox = (await world.InboxAsync(ApprovalWorld.Approver)).Value!;
        inbox.Pending.Should().ContainSingle().Which.ApprovalId.Should().Be(approvalId);
        inbox.Pending[0].ReleaseId.Should().Be(draft.Id);

        (await world.InboxAsync(OrgMate)).Value!.Pending.Should().BeEmpty("the org's PIOs are not routed (the route is Counsel)");
        (await world.DetailAsync(OrgMate, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.NotFound);
    }

    [Fact]
    public async Task ASettingsChange_DoesNotReRouteAnOpenRequest()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        await world.RouteAsync(new PressApproverRouteDto { Role = EnrollmentRoles.Pio });

        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Should().ContainSingle("the snapshot taken at the hold decides");
        (await world.InboxAsync(OrgMate)).Value!.Pending.Should().BeEmpty();
    }

    // ---- embargo cancel (story 05 seams: audit trail + approver notice) ----

    [Fact]
    public async Task CancellingAnApprovedEmbargo_RecordsTheAudit_NotifiesTheApprovers_AndClosesTheApproval()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddHours(2))).Outcome
            .Should().Be(ReleasePublishOutcome.Held);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Value!.ReleaseState.Should().Be(PressVocabulary.StateScheduled);
        var scheduled = await world.AuthorViewAsync(draft.Id);

        ReleasePublishResult<ReleaseActionResultDto> cancel;
        using (var scope = world.Press.InA())
        {
            cancel = await scope.Services.GetRequiredService<ReleasePublishService>().UnscheduleAsync(
                OrgMate, Guid.Parse(draft.Id), new ReleaseUnscheduleRequest { Confirmed = true, Version = scheduled.Version });
        }

        cancel.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", cancel.Errors));
        cancel.Value!.ApproversNotified.Should().Be(1, "the one routed approver");
        var row = (await world.TrailAsync(draft.Id)).Last();
        row.Kind.Should().Be(PressApprovalVocabulary.KindEmbargoCancelled);
        row.ActingHumanId.Should().Be(OrgMate);
        row.ApprovalId.Should().BeNull();

        var notice = (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Notices.Should().ContainSingle().Subject;
        notice.ReleaseId.Should().Be(draft.Id);
        notice.By!.DisplayName.Should().Be("Sam Okafor");

        // The approval no longer stands: re-scheduling asks for a new one.
        var draftAgain = await world.AuthorViewAsync(draft.Id);
        draftAgain.State.Should().Be(PressVocabulary.StateDraft);
        (await world.ScheduleAsync(Author, draft.Id, draftAgain.Version, FunnelHarness.ScenarioStart.AddHours(3))).Outcome
            .Should().Be(ReleasePublishOutcome.Held);
    }

    [Fact]
    public async Task AnEditAfterApproval_VoidsIt_SoTheNextPublishIsHeldAgain()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddHours(2))).Outcome
            .Should().Be(ReleasePublishOutcome.Held);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);

        // A staff edit of the scheduled release changes the content the approval covered.
        using (var scope = world.Press.InA())
        {
            var edited = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            edited.Headline = "Shelters open at FOUR county schools";
            await scope.Db.SaveChangesAsync();
        }

        // One F05 runner tick at the embargo time: the approval no longer covers the content, so it is refused.
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 150);
        await world.Runner().RunTickAsync();

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft, "the runner returns a refused release to draft");
        item.LastError.Should().Contain(ReleaseApprovalPublishGate.ApprovalRequiredReason);
        (await world.AuthorViewAsync(draft.Id)).State.Should().Be(PressVocabulary.StateDraft);
    }

    // ---- the author org's audit ----

    [Fact]
    public async Task TheAuthorAudit_ShowsTheTrailToTheOrg_WithNamesAndScenarioTimeOnly()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Check the dateline.")).Outcome.Should().Be(PressApprovalOutcome.Ok);

        var audit = await world.WithServiceAsync(s => s.AuthorAuditAsync(OrgMate, Guid.Parse(draft.Id)));

        audit.Outcome.Should().Be(PressApprovalOutcome.Ok);
        var entries = audit.Value!;
        entries.Select(e => e.Kind).Should().Equal("approval_requested", "returned");
        entries[0].Timing!.Action.Should().Be("publish");
        entries[1].Note.Should().Be("Check the dateline.");
        (await world.WithServiceAsync(s => s.AuthorAuditAsync(ApprovalWorld.Approver, Guid.Parse(draft.Id)))).Outcome
            .Should().Be(PressApprovalOutcome.NotFound, "the author audit follows story 04's org visibility");
    }
}
