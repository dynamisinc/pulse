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
using Pulse.WebApi.Features.Press.Authoring;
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

    private const string ThirdPio = "human-pio-3";

    // ---- CR-1: one decision per request, whatever interleaves ----

    [Fact]
    public async Task AReturnLandingInsideAnInFlightApprove_Wins_AndTheReturnedReleaseNeverPublishes()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();

        var approve = await world.InterleavedAsync(
            async () => (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Fix the phone number.")).Outcome
                .Should().Be(PressApprovalOutcome.Ok),
            s => s.ApproveAsync(ApprovalWorld.Approver, Guid.Parse(draft.Id), new PressApproveRequest { Confirmed = true, Version = draft.Version, ApprovalId = approvalId }));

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
        var (draft, approvalId) = await world.SubmittedAsync();

        var returned = await world.InterleavedAsync(
            async () => (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok),
            s => s.ReturnAsync(ApprovalWorld.Approver, Guid.Parse(draft.Id), new PressReturnRequest { Note = "Too late.", ApprovalId = approvalId }));

        returned.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        (await world.TrailAsync(draft.Id)).Select(e => e.Kind).Should().Equal(
            PressApprovalVocabulary.KindApprovalRequested, PressApprovalVocabulary.KindApproved);
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalReturned);
    }

    [Fact]
    public async Task TwoConcurrentApproves_RecordOneDecision_AndPublishOnce()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();

        var second = await world.InterleavedAsync(
            async () => (await world.ApproveAsync(ApprovalWorld.Approver, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok),
            s => s.ApproveAsync(ApprovalWorld.Approver, Guid.Parse(draft.Id), new PressApproveRequest { Confirmed = true, Version = draft.Version, ApprovalId = approvalId }));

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
        closed.ActorKind.Should().Be(PressApprovalVocabulary.ActorSystem, "no human closed it (re-review WR-1)");
        closed.ActingHumanId.Should().Be(PressApprovalVocabulary.SystemActingHumanId);
        closed.Note.Should().Be(PressApprovalVocabulary.LapsedNote);
        var staffAudit = (await world.WithServiceAsync(s => s.StaffAuditAsync(Guid.Parse(draft.Id)))).Value!;
        staffAudit[^1].ActorKind.Should().Be(PressApprovalVocabulary.ActorSystem);
        staffAudit[^1].ActorDisplayName.Should().BeNull("the system has no name");
        staffAudit[^1].Note.Should().Be(PressApprovalVocabulary.LapsedNote);
        var authorAudit = (await world.WithServiceAsync(s => s.AuthorAuditAsync(Author, Guid.Parse(draft.Id)))).Value!;
        authorAudit[^1].Kind.Should().Be(PressApprovalVocabulary.AuditKindClosed);
        authorAudit[^1].By.Should().BeNull();
        authorAudit[^1].Note.Should().BeNull("a participant reads a note on a return only");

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
    [InlineData(30, ApprovalWorld.Approver, ChannelVocabulary.RevisionEdit, true, false)] // their edit could have folded in
    [InlineData(300, ApprovalWorld.Approver, ChannelVocabulary.RevisionEdit, true, true)] // outside the 60-second window
    [InlineData(30, OrgMate, ChannelVocabulary.RevisionEdit, true, true)] // WR-2: someone else wrote the mark revision
    [InlineData(30, ApprovalWorld.Approver, ChannelVocabulary.RevisionUpdate, true, true)] // WR-2: only an edit folds
    [InlineData(30, ApprovalWorld.Approver, ChannelVocabulary.RevisionCorrection, true, true)]
    [InlineData(30, ApprovalWorld.Approver, ChannelVocabulary.RevisionEdit, false, true)] // WR-2: nothing changed since
    public async Task TheRevisionAtTheApprovalMark_CountsAsWriting_OnlyWhenAnEditOfTheirsCouldHaveFoldedIntoIt(
        int secondsBeforeApproval, string markAuthor, string markKind, bool changedSince, bool canApprove)
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Counsel, SecondApprover, "Sam Ortiz", role: EnrollmentRoles.Participant);
        var draft = await world.DraftAsync();

        // The mark revision is the latest when someone ELSE approves (the publish is refused, so it stays a draft).
        await AddRevisionAsync(world, draft.Id, markAuthor, FunnelHarness.WallStart.AddSeconds(-secondsBeforeApproval), kind: markKind);
        (await world.PublishAsync(Author, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        await ApprovedButRefusedAsync(world, draft.Id, SecondApprover);

        if (changedSince)
        {
            // An edit that wrote no revision: inside story 04's 60-second window, a same-human edit folds into the latest
            // edit revision (no new number, no new time).
            using var scope = world.Press.InA();
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            item.Headline = "Shelters open at FOUR county schools";
            item.Version++;
            await scope.Db.SaveChangesAsync();
        }

        // Resubmitted: after the edit as a publish; with no edit, as a schedule (another timing, at the SAME version).
        var view = await world.AuthorViewAsync(draft.Id);
        var resubmitted = changedSince
            ? await world.PublishAsync(Author, draft.Id, view.Version)
            : await world.ScheduleAsync(Author, draft.Id, view.Version, FunnelHarness.ScenarioStart.AddHours(2));
        resubmitted.Outcome.Should().Be(ReleasePublishOutcome.Held, "the approval does not cover it");
        if (!changedSince)
        {
            view.Version.Should().Be(draft.Version, "nothing edited it since the approval");
        }

        var decision = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        if (canApprove)
        {
            decision.Outcome.Should().Be(PressApprovalOutcome.Ok, "no edit of theirs can hide in the mark revision");
        }
        else
        {
            decision.Outcome.Should().Be(PressApprovalOutcome.Forbidden, "an edit coalesced into the mark revision is hidden behind its earlier number and time");
            decision.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
        }
    }

    [Fact]
    public async Task AnAutosaveFoldedIntoTheirRevisionJustAfterAnApproval_StillCountsAsWriting()
    {
        // Story 04's REAL autosave coalescing (SG-4): the PIOs approve each other (route: role pio).
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Org, ThirdPio, "Casey Lin");
        await world.RouteAsync(new PressApproverRouteDto { Role = EnrollmentRoles.Pio });
        var draft = await world.DraftAsync();

        // OrgMate edits (a revision of theirs), the author submits, a third PIO approves; the publish is refused.
        var edited = await world.World.UpdateAsync(OrgMate, draft.Id, Write(world.Org, "Shelters open at three county schools tonight", version: draft.Version));
        edited.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", edited.Errors));
        (await world.PublishAsync(Author, draft.Id, edited.Value!.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        await ApprovedButRefusedAsync(world, draft.Id, ThirdPio);
        var revisionsAtApproval = await RevisionCountAsync(world, draft.Id);

        // 20 seconds later OrgMate edits again: the autosave folds it into their revision, writing none.
        world.Press.Funnel.Time.Advance(TimeSpan.FromSeconds(20));
        var current = await world.AuthorViewAsync(draft.Id);
        var folded = await world.World.UpdateAsync(OrgMate, draft.Id, Write(world.Org, "Shelters are FULL, stay home", version: current.Version));
        folded.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", folded.Errors));
        (await RevisionCountAsync(world, draft.Id)).Should().Be(revisionsAtApproval, "the edit coalesced into the earlier revision");

        (await world.PublishAsync(Author, draft.Id, folded.Value!.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        var decision = await world.ApproveAsync(OrgMate, draft.Id);

        decision.Outcome.Should().Be(PressApprovalOutcome.Forbidden, "OrgMate wrote words no one else has approved");
        decision.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
        (await world.ApproveAsync(ThirdPio, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);
    }

    [Fact]
    public async Task AnApproverWhoEditedTheReleaseInTheStaffConsole_AsTheStaffUserTheirPersonIs_CannotApproveIt()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var person = Guid.NewGuid();
        using (var scope = world.Press.InA())
        {
            var enrollment = await scope.Db.Enrollments.SingleAsync(e => e.PersonaId == world.Counsel);
            enrollment.PersonId = person;
            await scope.Db.SaveChangesAsync();
        }

        // The staff console writes the staff user's id, which is the person's id (shared key), as the revision's acting human.
        var draft = await world.DraftAsync();
        await AddRevisionAsync(world, draft.Id, person.ToString(), FunnelHarness.WallStart.AddMinutes(-1));
        (await world.PublishAsync(Author, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);

        var decision = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        decision.Outcome.Should().Be(PressApprovalOutcome.Forbidden, "their staff-console edit is their writing too (SG-5)");
        decision.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
    }

    [Fact]
    public async Task AStaffConsoleEditPastTheApprovalMark_AsTheStaffUserTheirPersonIs_CountsAsWriting()
    {
        // SG-B: the post-approval branch of "own" matches the approver's person id too.
        using var world = await ApprovalWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Counsel, SecondApprover, "Sam Ortiz", role: EnrollmentRoles.Participant);
        var person = await GivePersonAsync(world, ApprovalWorld.Approver);
        var draft = await world.DraftAsync();
        (await world.PublishAsync(Author, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        await ApprovedButRefusedAsync(world, draft.Id);

        // After the approval, a staff-console edit as the staff user their person is (a revision past the mark), then a resubmit.
        await AddRevisionAsync(world, draft.Id, person.ToString(), FunnelHarness.WallStart.AddMinutes(5), number: 95);
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            item.Headline = "Shelters open at FOUR county schools";
            item.Version++;
            await scope.Db.SaveChangesAsync();
        }

        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);

        var decision = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);

        decision.Outcome.Should().Be(PressApprovalOutcome.Forbidden, "they edited it in the staff console after the approval");
        decision.Errors.Should().Equal(PressApprovalService.SelfApprovalMessage);
        (await world.ApproveAsync(SecondApprover, draft.Id)).Outcome.Should().Be(PressApprovalOutcome.Ok);
    }

    [Fact]
    public async Task AStaffConsoleEditAtTheApprovalMark_ThatAnEditCouldHaveFoldedInto_CountsAsWriting()
    {
        // SG-B, the at-mark branch: the mark revision is their staff-console edit, 30 seconds before someone else approved.
        using var world = await ApprovalWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Counsel, SecondApprover, "Sam Ortiz", role: EnrollmentRoles.Participant);
        var person = await GivePersonAsync(world, ApprovalWorld.Approver);
        var draft = await world.DraftAsync();
        await AddRevisionAsync(world, draft.Id, person.ToString(), FunnelHarness.WallStart.AddSeconds(-30));
        (await world.PublishAsync(Author, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Held);
        await ApprovedButRefusedAsync(world, draft.Id, SecondApprover);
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
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheStaffAudit_NamesAStaffActorOnlyFromTheExercisesOwnOrganization(bool sameOrganization)
    {
        // StaffUser has no global filter: the name read is bounded .InOrganization(the exercise's organization), so a staff
        // user of ANOTHER customer that happens to carry the same id is never named.
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        (await world.SaveSettingsAsync(new PressApprovalSettingsWriteRequest
        {
            Enabled = false,
            DefaultApprover = new PressApproverRouteDto { PersonaId = world.Counsel.ToString() },
            Version = (await world.SettingsAsync()).Version,
        })).Outcome.Should().Be(PressSettingsOutcome.Ok);
        using (var scope = world.Press.InA())
        {
            var exercise = await scope.Db.Exercises.SingleAsync(e => e.Id == world.ExerciseId);
            scope.Db.StaffUsers.Add(new StaffUser
            {
                Id = world.StaffUserId,
                OrganizationId = sameOrganization ? exercise.OrganizationId : Guid.NewGuid(),
                ExternalSubject = $"sub-{Guid.NewGuid():N}",
                DisplayName = "Jane Controller",
                CreatedAt = FunnelHarness.WallStart,
            });
            await scope.Db.SaveChangesAsync();
        }

        var closed = (await world.WithServiceAsync(s => s.StaffAuditAsync(Guid.Parse(draft.Id)))).Value!.Last();

        closed.ActorKind.Should().Be(PressApprovalVocabulary.ActorStaff);
        closed.ActingHumanId.Should().Be(world.StaffUserId.ToString());
        if (sameOrganization)
        {
            closed.ActorDisplayName.Should().Be("Jane Controller");
        }
        else
        {
            closed.ActorDisplayName.Should().BeNull("another customer's staff user is never named");
        }
    }

    [Fact]
    public async Task ASystemLapseRow_NamesNoOne_EvenWhenAnAccountsActingIdIsLiterallySystem()
    {
        // SG-A: a participant account whose acting id is "system" is never credited with the gate's lapse row.
        using var world = await ApprovalWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Org, PressApprovalVocabulary.SystemActingHumanId, "Sneaky Sam");
        var (draft, _) = await world.SubmittedAsync();
        await SwitchApprovalWithoutASaveAsync(world, enabled: false);
        var paused = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."));
        world.Press.Funnel.Gates.Add(paused);
        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        world.Press.Funnel.Gates.Remove(paused);

        var staffAudit = (await world.WithServiceAsync(s => s.StaffAuditAsync(Guid.Parse(draft.Id)))).Value!;

        staffAudit[^1].ActorKind.Should().Be(PressApprovalVocabulary.ActorSystem);
        staffAudit[^1].ActorDisplayName.Should().BeNull("a system row names no one");
    }

    // ---- story 10 cold review: approve and return name the request the approver reviewed ----

    [Fact]
    public async Task AnApproveOfARequestThatWasReturnedAndResubmitted_Is409_AndNothingIsPosted()
    {
        using var world = await ApprovalWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Counsel, SecondApprover, "Sam Ortiz", role: EnrollmentRoles.Participant);
        var (draft, reviewed) = await world.SubmittedAsync(crossPostText: "Shelters are open tonight.");
        var opened = (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!;
        opened.Approval.ApprovalId.Should().Be(reviewed);
        var resubmitted = await ReturnedAndResubmittedUnseenAsync(world, draft);

        var approve = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id, version: opened.Release.Version, approvalId: reviewed);

        approve.Outcome.Should().Be(PressApprovalOutcome.Conflict, "the approver never saw the resubmitted cross-post");
        approve.Errors.Should().Equal(PressApprovalService.ResubmittedMessage);
        var last = (await world.TrailAsync(draft.Id)).Last();
        last.Kind.Should().Be(PressApprovalVocabulary.KindApprovalRequested);
        last.Id.Should().Be(Guid.Parse(resubmitted));
        world.Press.Funnel.PairedPoster!.Posts.Should().BeEmpty();
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        (await world.EventsForAsync(draft.Id)).Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved);

        // Opened again, the new request is approvable: the approver has now seen what goes out.
        var again = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id, approvalId: resubmitted);
        again.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", again.Errors));
        world.Press.Funnel.PairedPoster!.Posts.Should().ContainSingle().Which.Text.Should().Be("NEVER SEEN");
    }

    [Fact]
    public async Task AReturnOfARequestThatWasReturnedAndResubmitted_Is409_AndRecordsNothing()
    {
        using var world = await ApprovalWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Counsel, SecondApprover, "Sam Ortiz", role: EnrollmentRoles.Participant);
        var (draft, reviewed) = await world.SubmittedAsync(crossPostText: "Shelters are open tonight.");
        var resubmitted = await ReturnedAndResubmittedUnseenAsync(world, draft);

        var returned = await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Fix the phone number.", approvalId: reviewed);

        returned.Outcome.Should().Be(PressApprovalOutcome.Conflict);
        returned.Errors.Should().Equal(PressApprovalService.ResubmittedMessage);
        var trail = await world.TrailAsync(draft.Id);
        trail.Last().Id.Should().Be(Guid.Parse(resubmitted), "nothing was recorded");
        trail.Count(e => e.Kind == PressApprovalVocabulary.KindReturned).Should().Be(1);
        (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Fix the phone number.", approvalId: resubmitted)).Outcome
            .Should().Be(PressApprovalOutcome.Ok);
    }

    [Fact]
    public async Task AnApproveOrAReturn_NamingNoRequestOfThisRelease_Is400_AndWritesNothing()
    {
        // SG-D: a request of ANOTHER release, or no request at all, is a client fault (400); an EARLIER request of this release
        // is the 409 above.
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        var (other, otherRequest) = await world.SubmittedAsync();
        var id = Guid.Parse(draft.Id);

        foreach (var named in new[] { otherRequest, Guid.NewGuid().ToString() })
        {
            var approve = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id, approvalId: named);
            var returned = await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Fix the phone number.", approvalId: named);

            approve.Outcome.Should().Be(PressApprovalOutcome.Invalid);
            approve.Errors.Should().Equal(PressApprovalService.UnknownApprovalMessage);
            returned.Outcome.Should().Be(PressApprovalOutcome.Invalid);
            returned.Errors.Should().Equal(PressApprovalService.UnknownApprovalMessage);
        }

        (await world.TrailAsync(draft.Id)).Should().ContainSingle("a refused decision records nothing");
        (await world.TrailAsync(other.Id)).Should().ContainSingle("the other release is untouched");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not-a-guid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public async Task AnApproveOrAReturn_WithoutAValidApprovalId_Is400_AndWritesNothing(string? approvalId)
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        var id = Guid.Parse(draft.Id);

        var approve = await world.WithServiceAsync(s => s.ApproveAsync(
            ApprovalWorld.Approver, id, new PressApproveRequest { Confirmed = true, Version = draft.Version, ApprovalId = approvalId }));
        var returned = await world.WithServiceAsync(s => s.ReturnAsync(
            ApprovalWorld.Approver, id, new PressReturnRequest { Note = "Fix the phone number.", ApprovalId = approvalId }));

        approve.Outcome.Should().Be(PressApprovalOutcome.Invalid);
        approve.Errors.Should().Equal(PressApprovalService.ApprovalIdRequiredMessage);
        returned.Outcome.Should().Be(PressApprovalOutcome.Invalid);
        returned.Errors.Should().Equal(PressApprovalService.ApprovalIdRequiredMessage);
        (await world.TrailAsync(draft.Id)).Should().ContainSingle("a refused decision records nothing");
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
    private static async Task ApprovedButRefusedAsync(ApprovalWorld world, string id, string approver = ApprovalWorld.Approver)
    {
        var paused = new TestGate(ContentPublishGateDecision.Hold("Writes are paused."));
        world.Press.Funnel.Gates.Add(paused);
        (await world.ApproveAsync(approver, id)).Errors.Should().StartWith(PressApprovalService.PublishRefusedMessage);
        world.Press.Funnel.Gates.Remove(paused);
    }

    /// <summary>
    /// The story 10 reviewer's sequence: another approver returns the request, and the author resubmits it with NO content edit
    /// (the version does not move) but a new cross-post text. Returns the new request's id.
    /// </summary>
    private static async Task<string> ReturnedAndResubmittedUnseenAsync(ApprovalWorld world, ReleaseAuthorDto draft)
    {
        (await world.ReturnAsync(SecondApprover, draft.Id, "Check the cross-post.")).Outcome.Should().Be(PressApprovalOutcome.Ok);
        var view = await world.AuthorViewAsync(draft.Id);
        view.Version.Should().Be(draft.Version, "a return does not bump the version");
        var held = await world.PublishAsync(Author, draft.Id, view.Version, crossPostText: "NEVER SEEN");
        held.Outcome.Should().Be(ReleasePublishOutcome.Held, string.Join("; ", held.Errors));
        return held.Value!.ApprovalId!;
    }

    /// <summary>Gives <paramref name="humanId"/>'s enrollment a person (the staff user id their staff-console edits carry).</summary>
    private static async Task<Guid> GivePersonAsync(ApprovalWorld world, string humanId)
    {
        using var scope = world.Press.InA();
        var enrollmentId = await scope.Db.Accounts.Where(a => a.ActingHumanId == humanId).Select(a => a.EnrollmentId).SingleAsync();
        var enrollment = await scope.Db.Enrollments.SingleAsync(e => e.Id == enrollmentId);
        enrollment.PersonId = Guid.NewGuid();
        await scope.Db.SaveChangesAsync();
        return enrollment.PersonId.Value;
    }

    private static async Task<int> RevisionCountAsync(ApprovalWorld world, string id)
    {
        using var scope = world.Press.InA();
        return await scope.Db.ContentItemRevisions.CountAsync(r => r.ContentItemId == Guid.Parse(id));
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

    private static async Task AddRevisionAsync(
        ApprovalWorld world, string id, string humanId, DateTimeOffset wallClock, int number = 90, string kind = ChannelVocabulary.RevisionEdit)
    {
        using var scope = world.Press.InA();
        scope.Db.ContentItemRevisions.Add(new ContentItemRevision
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            ContentItemId = Guid.Parse(id),
            Number = number,
            Kind = kind,
            ScenarioTime = FunnelHarness.ScenarioStart,
            WallClock = wallClock,
            ActingHumanId = humanId,
        });
        await scope.Db.SaveChangesAsync();
    }
}
