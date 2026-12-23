namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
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
/// Press-room story 06 (#742), the cold-review folds: concurrent decisions (CR-1), the approval covering the intent (CR-2),
/// lapsed holds (W-1), "own" for self-approval (W-2) and story 10's contract gaps.
/// </summary>
public sealed class PressApprovalColdReviewTests
{
    // ---- CR-1: one decision per request, whatever interleaves ----

    [Fact]
    public async Task AReturnLandingInsideAnInFlightApprove_Wins_AndTheReturnedReleaseNeverPublishes()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var approve = await world.InterleavedAsync(
            async () => (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Fix the phone number.")).Outcome
                .Should().Be(PressApprovalOutcome.Ok),
            s => s.ApproveAsync(ApprovalWorld.Approver, Guid.Parse(draft.Id), new PressApproveRequest { Confirmed = true, Version = draft.Version }));

        approve.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        approve.Errors.Should().Equal(PressApprovalService.NotPendingMessage);
        (await world.TrailAsync(draft.Id)).Select(e => e.Kind).Should().Equal(
            PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindReturned);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft, "a returned release never publishes");
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease)
            .And.NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved);
    }

    [Fact]
    public async Task AnApproveLandingInsideAnInFlightReturn_Wins_AndTheReturnRecordsNothing()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var returned = await world.InterleavedAsync(
            async () => (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok),
            s => s.ReturnAsync(ApprovalWorld.Approver, Guid.Parse(draft.Id), new PressReturnRequest { Note = "Too late." }));

        returned.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        (await world.TrailAsync(draft.Id)).Select(e => e.Kind).Should().Equal(
            PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindApproved);
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalReturned);
    }

    [Fact]
    public async Task TwoConcurrentApproves_RecordOneDecision_AndPublishOnce()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var second = await world.InterleavedAsync(
            async () => (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok),
            s => s.ApproveAsync(ApprovalWorld.Approver, Guid.Parse(draft.Id), new PressApproveRequest { Confirmed = true, Version = draft.Version }));

        second.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        (await world.TrailAsync(draft.Id)).Count(e => e.Kind == PressApprovalVocabulary.KindApproved).Should().Be(1);
        (await world.EventsForAsync(draft.Id)).Count(e => e.EventType == ContentTelemetry.PressRelease).Should().Be(1);
    }

    [Fact]
    public async Task TwoConcurrentConfirms_OpenOneRequest_AndTheLoserIsHeldOnTheWinners()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var draft = await world.DraftAsync();
        string? winner = null;

        var loser = await world.InterleavedConfirmAsync(draft.Id, async () =>
        {
            var held = await world.PublishAsync(Author, draft.Id, draft.Version);
            held.Outcome.Should().Be(ReleasePublishOutcome.Held);
            winner = held.Value!.ApprovalId;
        });

        loser.ApprovalId.Should().Be(Guid.Parse(winner!), "the loser waits on the request that won the slot");
        (await world.TrailAsync(draft.Id)).Should().ContainSingle().Which.Kind.Should().Be(PressApprovalVocabulary.KindApprovalRequested);
        (await world.EventsForAsync(draft.Id)).Count(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalRequested).Should().Be(1);
    }

    // ---- CR-2: the approval covers the intent ----

    [Fact]
    public async Task AnApprovedEmbargo_StaffUnscheduled_ThenPublishedWithNewText_IsHeldForANewApproval_AndNothingIsPosted()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        var at = FunnelHarness.ScenarioStart.AddHours(2);
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, at, crossPostText: "Shelters open at 6 PM.")).Outcome
            .Should().Be(ReleasePublishOutcome.Held);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Value!.ReleaseState.Should().Be(PressVocabulary.StateScheduled);
        await StaffUnscheduleAsync(world, draft.Id);

        var current = await world.AuthorViewAsync(draft.Id);
        var published = await world.PublishAsync(Author, draft.Id, current.Version, crossPostText: "Shelters are FULL, stay home.");

        published.Outcome.Should().Be(ReleasePublishOutcome.Held, "the approval covered another timing and another text");
        world.Press.Funnel.PairedPoster!.Posts.Should().BeEmpty();
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        (await world.TrailAsync(draft.Id)).Last().Kind.Should().Be(PressApprovalVocabulary.KindApprovalRequested);
    }

    [Fact]
    public async Task AnApprovedEmbargo_StaffUnscheduled_ThenRescheduledWithTheSameIntent_GoesOutOnTheApproval()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        var at = FunnelHarness.ScenarioStart.AddHours(2);
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, at, crossPostText: "Shelters open at 6 PM.")).Outcome
            .Should().Be(ReleasePublishOutcome.Held);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);
        await StaffUnscheduleAsync(world, draft.Id);

        var current = await world.AuthorViewAsync(draft.Id);
        var again = await world.ScheduleAsync(Author, draft.Id, current.Version, at, crossPostText: "Shelters open at 6 PM.");
        again.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", again.Errors));
        (await world.TrailAsync(draft.Id)).Should().HaveCount(2, "the same intent needs no new approval");

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 150);
        (await world.Runner().RunTickAsync()).Should().Be(1);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
        world.Press.Funnel.PairedPoster!.Posts.Should().ContainSingle().Which.Text.Should().Be("Shelters open at 6 PM.");
    }

    [Fact]
    public async Task TheReview_ShowsTheExactCrossPostText_TheHeadlineWhenNoneWasGiven()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var draft = await world.DraftAsync();
        (await world.PublishAsync(Author, draft.Id, draft.Version, crossPost: true)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        var (texted, _) = await world.SubmittedAsync(crossPostText: "  Shelters are open tonight.  ");

        var fallback = (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!.Approval;
        fallback.CrossPost.Should().BeTrue();
        fallback.CrossPostText.Should().Be(draft.Headline, "the poster uses the headline when no text was given");
        fallback.Timing.CrossPostText.Should().Be(draft.Headline);

        var given = (await world.DetailAsync(ApprovalWorld.Approver, texted.Id)).Value!.Approval;
        given.CrossPostText.Should().Be("Shelters are open tonight.");

        // The author reads the requested cross-post back after a reload (story 10 gap 2).
        var audit = (await world.WithServiceAsync(s => s.AuthorAuditAsync(Author, Guid.Parse(texted.Id)))).Value!;
        audit[0].Timing!.CrossPost.Should().BeTrue();
        audit[0].Timing!.CrossPostText.Should().Be("Shelters are open tonight.");
    }

    // ---- W-1: a hold nobody needs lapses ----

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WhenTheOrgNoLongerRequiresApproval_TheOpenRequestCloses_AndTheReleasePublishes(bool exemptTheOrg)
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();
        var settings = await world.SettingsAsync();

        var saved = await world.SaveSettingsAsync(new PressApprovalSettingsWriteRequest
        {
            Enabled = exemptTheOrg,
            DefaultApprover = new PressApproverRouteDto { PersonaId = world.Counsel.ToString() },
            Orgs = exemptTheOrg ? [new PressApprovalOrgSettingWrite { OrgPersonaId = world.Org.ToString(), Required = false }] : null,
            Version = settings.Version,
        });

        saved.Outcome.Should().Be(PressSettingsOutcome.Ok, string.Join("; ", saved.Errors));
        var closed = (await world.TrailAsync(draft.Id)).Last();
        closed.Kind.Should().Be(PressApprovalVocabulary.KindClosed);
        closed.ApprovalId.Should().Be(Guid.Parse(approvalId));
        closed.ActorKind.Should().Be(PressApprovalVocabulary.ActorStaff);
        var steering = (await world.Press.Funnel.EventsAsync()).Last(e => e.EventType == "steering_action");
        JsonNode.Parse(steering.Payload!)!["closedApprovals"]!.GetValue<int>().Should().Be(1);
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Should().BeEmpty();
        var audit = (await world.WithServiceAsync(s => s.AuthorAuditAsync(Author, Guid.Parse(draft.Id)))).Value!;
        audit[^1].Kind.Should().Be(PressApprovalVocabulary.AuditKindClosed);
        audit[^1].By.Should().BeNull();

        var view = await world.AuthorViewAsync(draft.Id);
        view.State.Should().Be(PressVocabulary.StateDraft);
        var published = await world.PublishAsync(Author, draft.Id, view.Version);
        published.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", published.Errors));
    }

    [Fact]
    public async Task AnOpenRequestTheSettingsSaveMissed_StillLapses_SoTheReleaseIsNeverStuck()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        // Approval switched off WITHOUT the save's closing pass (a request that raced the save).
        using (var scope = world.Press.InA())
        {
            var row = await scope.Db.PressApprovalSettings.SingleAsync();
            row.Enabled = false;
            await scope.Db.SaveChangesAsync();
        }

        var view = await world.AuthorViewAsync(draft.Id);
        view.State.Should().Be(PressVocabulary.StateDraft, "a request of an org that no longer requires approval has lapsed");
        var published = await world.PublishAsync(Author, draft.Id, view.Version);
        published.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", published.Errors));
    }

    // ---- W-2: "own" means submitted or written ----

    [Fact]
    public async Task AnApproverWhoWroteTheRelease_SinceThePreviousRequest_CannotApproveIt()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var draft = await world.DraftAsync();
        await AddRevisionAsync(world, draft.Id, ApprovalWorld.Approver, FunnelHarness.WallStart.AddMinutes(-1));
        (await world.PublishAsync(Author, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);

        var refused = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        refused.Outcome.Should().Be(PressApprovalOutcome.Forbidden);
        refused.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
        (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!.Approval.CanApprove.Should().BeFalse();
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Single().CanApprove.Should().BeFalse();

        // Return is still open to them; after a resubmit, their writing BEFORE the previous request no longer counts.
        (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Someone else should approve this.")).Outcome.Should().Be(PressApprovalOutcome.Ok);
        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);
    }

    // ---- story 10's contract gaps ----

    [Fact]
    public async Task TheInbox_SaysWhetherTheCallerIsAnApprover_EvenWithNothingWaiting()
    {
        using var world = await ApprovalWorld.CreateAsync();

        var idle = (await world.InboxAsync(ApprovalWorld.Approver)).Value!;
        idle.IsApprover.Should().BeTrue("routed by the settings in effect");
        idle.Pending.Should().BeEmpty();
        (await world.InboxAsync(OrgMate)).Value!.IsApprover.Should().BeFalse();
    }

    [Fact]
    public async Task TheInbox_SaysNoOneIsAnApprover_WhileApprovalIsOff()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);

        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.IsApprover.Should().BeFalse();
    }

    [Fact]
    public async Task WhenTheContentChangedWhilePending_TheDiffIsAgainstThisRequestsSnapshot()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();
        (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!.ContentChanged.Should().BeFalse();
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            item.Headline = "Shelters CLOSED at three county schools";
            await scope.Db.SaveChangesAsync();
        }

        var detail = (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!;

        detail.ContentChanged.Should().BeTrue();
        detail.Diff!.Baseline.ApprovalId.Should().Be(approvalId);
        detail.Diff.Baseline.Outcome.Should().Be(PressApprovalVocabulary.StatusPending);
        detail.Diff.Headline!.After.Should().Be("Shelters CLOSED at three county schools");
    }

    [Fact]
    public async Task TheReview_CarriesTheOrgLetterhead()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();

        var detail = (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!;

        detail.Release.Letterhead.Should().NotBeNull("the review renders the release on the org's letterhead, as the author does");
    }

    private static async Task StaffUnscheduleAsync(ApprovalWorld world, string id)
    {
        using var scope = world.Press.InA();
        (await scope.Funnel.UnscheduleAsync(Guid.Parse(id), FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
    }

    private static async Task AddRevisionAsync(ApprovalWorld world, string id, string humanId, DateTimeOffset wallClock)
    {
        using var scope = world.Press.InA();
        scope.Db.ContentItemRevisions.Add(new ContentItemRevision
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            ContentItemId = Guid.Parse(id),
            Number = 90,
            Kind = ChannelVocabulary.RevisionEdit,
            ScenarioTime = FunnelHarness.ScenarioStart,
            WallClock = wallClock,
            ActingHumanId = humanId,
        });
        await scope.Db.SaveChangesAsync();
    }
}
