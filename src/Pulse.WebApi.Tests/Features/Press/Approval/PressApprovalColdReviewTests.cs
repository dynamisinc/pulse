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
using Pulse.WebApi.Features.Identity.EasyLogin;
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
    private const string SecondApprover = "human-approver-2";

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

    // ---- re-review W-2: each CR-2 comparison is load-bearing ----

    [Fact]
    public async Task TheApprovedPublishNow_WithADifferentCrossPostText_IsHeldForANewApproval_AndNothingIsPosted()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync(crossPostText: "Shelters are open tonight.");
        await ApprovedButRefusedAsync(world, draft.Id);

        var current = await world.AuthorViewAsync(draft.Id);
        var published = await world.PublishAsync(Author, draft.Id, current.Version, crossPostText: "Shelters are FULL, stay home.");

        published.Outcome.Should().Be(ReleasePublishOutcome.Held, "the approval covered another cross-post text");
        published.Value!.ApprovalId.Should().NotBe(approvalId, "a NEW approval is asked for");
        world.Press.Funnel.PairedPoster!.Posts.Should().BeEmpty();
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheApprovedPublishNow_WithTheCrossPostSwitched_IsHeldForANewApproval(bool approvedWithCrossPost)
    {
        using var world = await ApprovalWorld.CreateAsync();
        var draft = await world.DraftAsync();
        (await world.PublishAsync(Author, draft.Id, draft.Version, crossPost: approvedWithCrossPost)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        await ApprovedButRefusedAsync(world, draft.Id);

        var current = await world.AuthorViewAsync(draft.Id);
        var published = await world.PublishAsync(Author, draft.Id, current.Version, crossPost: !approvedWithCrossPost);

        published.Outcome.Should().Be(ReleasePublishOutcome.Held, "the approval covered the other cross-post decision");
        world.Press.Funnel.PairedPoster!.Posts.Should().BeEmpty();
        (await world.TrailAsync(draft.Id)).Last().Kind.Should().Be(PressApprovalVocabulary.KindApprovalRequested);
    }

    [Theory]
    [InlineData("time")]
    [InlineData("text")]
    [InlineData("off")]
    public async Task AnApprovedSchedule_ChangedInTheStoreAfterApproval_IsHeldByTheRunner_AndReturnedToDraft(string change)
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        (await world.ScheduleAsync(Author, draft.Id, draft.Version, FunnelHarness.ScenarioStart.AddHours(2), crossPostText: "Shelters open at 6 PM."))
            .Outcome.Should().Be(ReleasePublishOutcome.Held);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Value!.ReleaseState.Should().Be(PressVocabulary.StateScheduled);

        // A write that skips the press verbs (and so the approval gate): the scheduled time or the persisted cross-post moves.
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            var options = PublishOptionsResolver.Deserialize(item.PublishOptionsJson)!;
            switch (change)
            {
                case "time":
                    item.ScheduledScenarioTime = FunnelHarness.ScenarioStart.AddHours(1);
                    break;
                case "text":
                    item.PublishOptionsJson = PublishOptionsResolver.Serialize(
                        options with { PairedPost = new PairedPostOptions { Text = "Shelters are FULL, stay home." } });
                    break;
                default:
                    item.PublishOptionsJson = PublishOptionsResolver.Serialize(options with { PairedPost = null });
                    break;
            }

            await scope.Db.SaveChangesAsync();
        }

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 150);
        await world.Runner().RunTickAsync();

        var stored = await world.Press.Funnel.ItemAsync(draft.Id);
        stored.Status.Should().Be(ChannelVocabulary.StatusDraft, "the approval covered another time or cross-post");
        stored.LastError.Should().Contain(ReleaseApprovalPublishGate.ApprovalRequiredReason);
        world.Press.Funnel.PairedPoster!.Posts.Should().BeEmpty();
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease);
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

    // ---- re-review S-3: a lapsed request never revives ----

    [Fact]
    public async Task ALapsedRequest_TheSaveThatSwitchesApprovalBackOn_ClosesIt_SoItDoesNotRevive()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();
        await SwitchApprovalWithoutASaveAsync(world, enabled: false);
        (await world.AuthorViewAsync(draft.Id)).State.Should().Be(PressVocabulary.StateDraft, "lapsed (the backstop)");

        await world.RouteAsync(new PressApproverRouteDto { PersonaId = world.Counsel.ToString() });

        var closed = (await world.TrailAsync(draft.Id)).Last();
        closed.Kind.Should().Be(PressApprovalVocabulary.KindClosed);
        closed.ApprovalId.Should().Be(Guid.Parse(approvalId));
        closed.ActingHumanId.Should().Be(world.StaffUserId.ToString());
        (await world.AuthorViewAsync(draft.Id)).State.Should().Be(PressVocabulary.StateDraft, "the lapsed request stays closed");
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Should().BeEmpty();
    }

    [Fact]
    public async Task ALapsedRequest_TheAuthorsNextConfirmClosesIt_SoItDoesNotReviveEvenWithoutASave()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();
        await SwitchApprovalWithoutASaveAsync(world, enabled: false);

        // The author's confirm passes the (lapsed) approval gate, which records the lapse; the funnel then refuses the publish.
        var paused = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."));
        world.Press.Funnel.Gates.Add(paused);
        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        world.Press.Funnel.Gates.Remove(paused);

        var closed = (await world.TrailAsync(draft.Id)).Last();
        closed.Kind.Should().Be(PressApprovalVocabulary.KindClosed);
        closed.ApprovalId.Should().Be(Guid.Parse(approvalId));
        closed.ActorKind.Should().Be(PressApprovalVocabulary.ActorStaff, "the lapse is the settings editor's doing");
        closed.ActingHumanId.Should().Be(world.StaffUserId.ToString());

        await SwitchApprovalWithoutASaveAsync(world, enabled: true);
        (await world.AuthorViewAsync(draft.Id)).State.Should().Be(PressVocabulary.StateDraft, "the lapsed request stays closed");
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Should().BeEmpty();
    }

    // ---- W-2 / re-review W-1: "own" means submitted or written since the last APPROVAL ----

    [Fact]
    public async Task AnApproverWhoWroteTheRelease_CannotApproveIt_EvenAfterAReturnAndAResubmit()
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

        // Re-review W-1: return is open to them, but a return and an unchanged resubmit never launder their words. Only an
        // approval moves the boundary.
        (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Someone else should approve this.")).Outcome.Should().Be(PressApprovalOutcome.Ok);
        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);

        var again = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        again.Outcome.Should().Be(PressApprovalOutcome.Forbidden, "nothing they wrote has been approved by anyone else yet");
        again.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Single().CanApprove.Should().BeFalse();
    }

    [Theory]
    [InlineData(30, false)]
    [InlineData(300, true)]
    public async Task AnEditCoalescedIntoTheRevisionAtTheApprovalMark_StillCountsAsWriting(int secondsBeforeApproval, bool canApprove)
    {
        using var world = await ApprovalWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Counsel, SecondApprover, "Sam Ortiz", role: EnrollmentRoles.Participant);
        var draft = await world.DraftAsync();

        // The approver's edit is the latest revision when someone ELSE approves (the publish is refused, so it stays a draft).
        await AddRevisionAsync(world, draft.Id, ApprovalWorld.Approver, FunnelHarness.WallStart.AddSeconds(-secondsBeforeApproval));
        (await world.PublishAsync(Author, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        var paused = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."));
        world.Press.Funnel.Gates.Add(paused);
        (await world.ApproveAsync(SecondApprover, draft.Id)).Errors.Should().StartWith(PressApprovalService.PublishRefusedMessage);
        world.Press.Funnel.Gates.Remove(paused);

        // Then the approver edits again: inside story 04's 60-second window this folds into their revision (no new number,
        // no new timestamp); outside it, it would have written a new revision, so the mark revision was approved as is.
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            item.Headline = "Shelters open at FOUR county schools";
            item.Version++;
            await scope.Db.SaveChangesAsync();
        }

        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held, "the content changed");

        var decision = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        if (canApprove)
        {
            decision.Outcome.Should().Be(PressApprovalOutcome.Ok, "their only revision was approved by someone else and could not have absorbed an edit");
        }
        else
        {
            decision.Outcome.Should().Be(PressApprovalOutcome.Forbidden, "an edit coalesced into the mark revision is hidden behind its earlier number and time");
            decision.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
        }
    }

    [Fact]
    public async Task ARevisionPastTheApprovalMark_CountsAsWriting_WhateverItsTimestamp()
    {
        using var world = await ApprovalWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Counsel, SecondApprover, "Sam Ortiz", role: EnrollmentRoles.Participant);
        var draft = await world.DraftAsync();
        (await world.PublishAsync(Author, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        var paused = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."));
        world.Press.Funnel.Gates.Add(paused);
        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Errors.Should().StartWith(PressApprovalService.PublishRefusedMessage);
        world.Press.Funnel.Gates.Remove(paused);

        // A revision numbered past the mark, stamped (as a coalesced or skewed write could be) BEFORE the approval.
        await AddRevisionAsync(world, draft.Id, ApprovalWorld.Approver, FunnelHarness.WallStart.AddHours(-1), number: 95);
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            item.Headline = "Shelters open at FOUR county schools";
            item.Version++;
            await scope.Db.SaveChangesAsync();
        }

        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);

        (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Forbidden);
        (await world.ApproveAsync(SecondApprover, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok, "someone who wrote nothing since may approve");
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
    public async Task TheInbox_IsApprover_IgnoresAnOverrideRouteThatDoesNotRequireApproval()
    {
        using var world = await ApprovalWorld.CreateAsync();
        await world.RouteAsync(
            new PressApproverRouteDto { PersonaId = world.Counsel.ToString() },
            orgs: [new PressApprovalOrgSettingWrite { OrgPersonaId = world.Org.ToString(), Required = false, Approver = new PressApproverRouteDto { PersonaId = world.Org.ToString() } }]);

        (await world.InboxAsync(OrgMate)).Value!.IsApprover.Should().BeFalse("that override does not require approval");
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.IsApprover.Should().BeFalse("the only org that can publish is exempt");
    }

    [Fact]
    public async Task TheInbox_IsApprover_DropsTheDefaultRoute_WhenEveryOrgHasItsOwnApprover()
    {
        using var world = await ApprovalWorld.CreateAsync();
        await world.RouteAsync(
            new PressApproverRouteDto { PersonaId = world.Counsel.ToString() },
            orgs: [new PressApprovalOrgSettingWrite { OrgPersonaId = world.Org.ToString(), Approver = new PressApproverRouteDto { PersonaId = world.Org.ToString() } }]);

        (await world.InboxAsync(OrgMate)).Value!.IsApprover.Should().BeTrue("the org's own route is in use");
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.IsApprover.Should().BeFalse("no org inherits the default route");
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

    /// <summary>Approves the open request while the funnel refuses the publish, so the release stays a draft on a standing approval.</summary>
    private static async Task ApprovedButRefusedAsync(ApprovalWorld world, string id)
    {
        var paused = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."));
        world.Press.Funnel.Gates.Add(paused);
        (await world.ApproveAsync(ApprovalWorld.Approver, id)).Errors.Should().StartWith(PressApprovalService.PublishRefusedMessage);
        world.Press.Funnel.Gates.Remove(paused);
    }

    /// <summary>Flips the exercise switch in the store WITHOUT a settings save (no closing pass: a lapse the save missed).</summary>
    private static async Task SwitchApprovalWithoutASaveAsync(ApprovalWorld world, bool enabled)
    {
        using var scope = world.Press.InA();
        var row = await scope.Db.PressApprovalSettings.SingleAsync();
        row.Enabled = enabled;
        await scope.Db.SaveChangesAsync();
    }

    private static async Task StaffUnscheduleAsync(ApprovalWorld world, string id)
    {
        using var scope = world.Press.InA();
        (await scope.Funnel.UnscheduleAsync(Guid.Parse(id), FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
    }

    private static async Task AddRevisionAsync(ApprovalWorld world, string id, string humanId, DateTimeOffset wallClock, int number = 90)
    {
        using var scope = world.Press.InA();
        scope.Db.ContentItemRevisions.Add(new ContentItemRevision
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            ContentItemId = Guid.Parse(id),
            Number = number,
            Kind = ChannelVocabulary.RevisionEdit,
            ScenarioTime = FunnelHarness.ScenarioStart,
            WallClock = wallClock,
            ActingHumanId = humanId,
        });
        await scope.Db.SaveChangesAsync();
    }
}
