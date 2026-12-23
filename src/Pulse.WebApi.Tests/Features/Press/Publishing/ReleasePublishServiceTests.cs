namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 05 (#741): the publish verbs over the real funnel and the real <c>AddPress()</c> (EF in-memory; the SQL
/// + HTTP pipeline is <c>ReleasePublishEndpointsSqlTests</c>). Publish / schedule / unschedule / revise / cross-post
/// preview, the confirmation contract, the state machine and concurrency, the approval-gate seam, the cross-post decision,
/// the telemetry (one <c>press_release</c> with the PC-5 payload, never <c>content_published</c>) and the no-leak rule.
/// </summary>
public sealed class ReleasePublishServiceTests
{
    private static readonly string[] StaffFieldNames =
    [
        "origin", "actingHumanId", "injectId", "createdWallClock", "publishedWallClock", "exerciseId", "featuredRank",
        "background", "publishOptions", "lastError", "pairedPostId", "gateNote",
    ];

    // ---- publish now (AC: Publish now; COR-018) ----

    [Fact]
    public async Task Publish_GoesThroughTheFunnel_WithThePermalink_AndExactlyOnePressReleaseWithThePc5Payload()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        var result = await PublishAsync(world, OrgMate, draft.Id, Confirmed(draft.Version));

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        var published = result.Value!.Release;
        published.State.Should().Be(PressVocabulary.StatePublished);
        published.Permalink.Should().StartWith("/press/", "the response carries the participant permalink");
        result.Value.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.None, "no crossPost means no post");
        world.Press.Funnel.Broadcaster.Published.Should().ContainSingle("one ContentPublished push");
        world.Press.Funnel.Observer.Calls.Should().ContainSingle().Which.Event.Should().Be("published");

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusPublished);
        item.PublishedScenarioTime.Should().NotBeNull("the funnel stamps the exercise clock");

        var events = await EventsForAsync(world, draft.Id);
        events.Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished, "never also content_published");
        var release = events.Should().ContainSingle(e => e.EventType == ContentTelemetry.PressRelease).Subject;
        release.Actor.ActingHumanId.Should().Be(OrgMate, "the actor is the human behind the org handle (COR-018)");
        release.Origin.Should().Be(ChannelVocabulary.OriginParticipant);

        var payload = JsonNode.Parse(release.Payload!)!.AsObject();
        payload.Select(p => p.Key).Should().BeEquivalentTo(PressTelemetry.Release.PayloadKeys, "exactly the PC-5 keys");
        payload["kind"]!.GetValue<string>().Should().Be("release");
        payload["inputPath"]!.GetValue<string>().Should().Be(PressVocabulary.InputPathRich);
        payload["crossPost"]!.GetValue<bool>().Should().BeFalse();
        payload["embargoed"]!.GetValue<bool>().Should().BeFalse();
        payload["embargoBrokenEarly"]!.GetValue<bool>().Should().BeFalse("a draft published now was never under embargo");
        payload["approvalRequired"]!.GetValue<bool>().Should().BeFalse();
        payload["orgPersonaId"]!.GetValue<string>().Should().Be(world.Org.ToString());
        payload["revisionCountAtPublish"]!.GetValue<int>().Should().Be(item.RevisionCount);
        payload["draftToPublishSec"]!.GetValue<long>().Should().BeGreaterThanOrEqualTo(0);
        DateTimeOffset.Parse(payload["draftStartedScenarioTime"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture)
            .Should().Be(item.CreatedScenarioTime);
    }

    [Fact]
    public async Task AStaffPublishOfARelease_KeepsTheFunnelsContentPublishedPayload()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), null, FunnelHarness.Controller)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        var events = await EventsForAsync(world, draft.Id);
        events.Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease, "press_release is the participant publish");
        events.Single(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished).Payload.Should().Contain("\"action\":\"publish\"");
    }

    // ---- confirmation (AC: Confirmation is a server contract, D4-002) ----

    [Fact]
    public async Task EveryVerb_WithoutConfirmedTrue_Is400_AndNothingChanges()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var before = await world.Press.Funnel.ItemAsync(draft.Id);
        var eventsBefore = (await world.Press.Funnel.EventsAsync()).Count;
        var future = Iso(FunnelHarness.ScenarioStart.AddHours(2));

        using (var scope = world.Press.InA())
        {
            var service = Publisher(scope);
            var id = Guid.Parse(draft.Id);
            foreach (var confirmed in new bool?[] { null, false })
            {
                (await service.PublishAsync(Author, id, new ReleasePublishRequest { Confirmed = confirmed, Version = draft.Version }))
                    .Errors.Should().Equal(ReleasePublishService.ConfirmRequiredMessage);
                (await service.ScheduleAsync(
                    Author, id, new ReleaseScheduleRequest { Confirmed = confirmed, Version = draft.Version, ScenarioTime = future }))
                    .Errors.Should().Equal(ReleasePublishService.ConfirmRequiredMessage);
                (await service.UnscheduleAsync(Author, id, new ReleaseUnscheduleRequest { Confirmed = confirmed, Version = draft.Version }))
                    .Errors.Should().Equal(ReleasePublishService.ConfirmCancelRequiredMessage);
            }

            (await service.PublishAsync(Author, id, null)).Outcome.Should().Be(ReleasePublishOutcome.Invalid);
            (await service.PublishAsync(Author, id, new ReleasePublishRequest { Confirmed = true })).Errors
                .Should().Equal(ReleasePublishService.VersionRequiredMessage);
        }

        var after = await world.Press.Funnel.ItemAsync(draft.Id);
        after.Status.Should().Be(ChannelVocabulary.StatusDraft);
        after.Version.Should().Be(before.Version, "a refused verb writes nothing");
        (await world.Press.Funnel.EventsAsync()).Should().HaveCount(eventsBefore);
        world.Press.Funnel.Broadcaster.Published.Should().BeEmpty();
    }

    // ---- state machine and concurrency (AC) ----

    [Fact]
    public async Task IllegalTransitions_Are409_WithTheCurrentState()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var published = (await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version))).Value!.Release;

        var again = await PublishAsync(world, Author, draft.Id, Confirmed(published.Version));
        again.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        again.Current!.State.Should().Be(PressVocabulary.StatePublished, "the 409 carries the release as it is now");

        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.RetractAsync(Guid.Parse(draft.Id), FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var retracted = await world.Press.Funnel.ItemAsync(draft.Id);
        var schedule = await ScheduleAsync(world, Author, draft.Id, Scheduled(retracted.Version, FunnelHarness.ScenarioStart.AddHours(1)));
        schedule.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        schedule.Current!.State.Should().Be(PressVocabulary.StateRetracted);

        var other = await world.CreateAsync();
        var unschedule = await UnscheduleAsync(world, Author, other.Id, new ReleaseUnscheduleRequest { Confirmed = true, Version = other.Version });
        unschedule.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        unschedule.Current!.State.Should().Be(PressVocabulary.StateDraft);
    }

    [Fact]
    public async Task AStaleVersion_Is409_AndPublishesNothing()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var edited = await world.UpdateAsync(OrgMate, draft.Id, Write(world.Org, headline: "Edited by the mate", version: draft.Version));

        var stale = await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version));

        stale.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        stale.Errors.Should().Equal(ReleasePublishService.StaleVersionMessage);
        stale.Current!.Headline.Should().Be("Edited by the mate", "the human sees what they were about to publish blind");
        stale.Current.Version.Should().Be(edited.Value!.Version);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
    }

    [Fact]
    public async Task TwoSimultaneousPublishes_YieldExactlyOneContentPublished()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        // The first publish passes every press check, then parks inside the funnel (after its read, before its save) while a
        // second publish of the same version goes all the way through. The first resumes with a stale concurrency token.
        var parked = new TestGate(ContentPublishGateDecision.Allow()) { Entered = new(), Release = new() };
        world.Press.Funnel.Gates.Add(parked);
        using var first = world.Press.InA();
        var racing = Publisher(first).PublishAsync(Author, Guid.Parse(draft.Id), Confirmed(draft.Version));
        await parked.Entered.Task;

        world.Press.Funnel.Gates.Clear();
        (await PublishAsync(world, OrgMate, draft.Id, Confirmed(draft.Version))).Outcome.Should().Be(ReleasePublishOutcome.Ok);

        parked.Release.SetResult();
        var lost = await racing;

        lost.Outcome.Should().Be(ReleasePublishOutcome.Conflict, "the loser is refused by the funnel's concurrency token");
        lost.Current!.State.Should().Be(PressVocabulary.StatePublished);
        world.Press.Funnel.Broadcaster.Published.Should().ContainSingle("exactly one ContentPublished");
    }

    // ---- the approval gate (PC-4; story 06 owns the hold) ----

    [Fact]
    public async Task TheApprovalGate_IsConsultedFirst_AndAHoldIs202WithNothingPublished()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var gate = new RecordingGate(ReleaseApprovalDecision.Hold(Guid.NewGuid()));

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            result = await Publisher(scope, gate).PublishAsync(Author, Guid.Parse(draft.Id), Confirmed(draft.Version));
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.Held);
        result.Value!.ApprovalId.Should().Be(gate.Decision.ApprovalId!.Value.ToString());
        gate.Calls.Should().ContainSingle().Which.Should().Be((Guid.Parse(draft.Id), Author));
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        world.Press.Funnel.Broadcaster.Published.Should().BeEmpty();
        (await EventsForAsync(world, draft.Id)).Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease);
    }

    [Fact]
    public async Task AGateThatAnswersNoDecision_FailsClosed_AsADetailFree500_WithNothingChanged()
    {
        // Gate-1 S-2. A held decision without an approval id cannot be built (ReleaseApprovalDecision.Hold refuses an empty
        // id and IsHeld IS "has an id"), so the reachable fault is a gate that answers null. It is never read as a pass.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var before = (await EventsForAsync(world, draft.Id)).Select(e => e.EventId).ToList();

        ReleasePublishResult<ReleaseActionResultDto> published;
        ReleasePublishResult<ReleaseActionResultDto> scheduled;
        using (var scope = world.Press.InA())
        {
            var publisher = Publisher(scope, new NullDecisionGate());
            published = await publisher.PublishAsync(Author, Guid.Parse(draft.Id), Confirmed(draft.Version));
            scheduled = await publisher.ScheduleAsync(
                Author, Guid.Parse(draft.Id), Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddHours(1)));
        }

        foreach (var result in new[] { published, scheduled })
        {
            result.Outcome.Should().Be(ReleasePublishOutcome.Failed);
            result.Value.Should().BeNull();
            result.Current.Should().BeNull();
            result.Errors.Should().BeEmpty("a seam fault says nothing to the caller");
            var mapped = PressEndpoints.ToPublishResult(result);
            mapped.Should().BeOfType<Microsoft.AspNetCore.Http.HttpResults.StatusCodeHttpResult>()
                .Which.StatusCode.Should().Be(500, "a detail-free 500, never a 200 and never a 202");
        }

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft);
        item.Version.Should().Be(draft.Version, "nothing changed");
        world.Press.Funnel.Broadcaster.Published.Should().BeEmpty();
        (await EventsForAsync(world, draft.Id)).Select(e => e.EventId).Should().Equal(before, "no telemetry for a refused verb");
    }

    [Fact]
    public async Task AFunnelGateHold_IsA409_WithTheGatesReadableReason_AndTheReleaseAsItIs()
    {
        // #817 runs the funnel's publish gates first, and a hold is its own readable 409 (never a validator 400). The
        // PIO gets that reason verbatim and the release as it is; nothing is published. (IReleaseApprovalGate's 202 runs
        // before the funnel and is unaffected; a funnel-level Held becoming that 202 is a story 06 open item.)
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold("Awaiting approval.")));

        var result = await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version));

        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        result.Errors.Should().ContainSingle().Which.Should().Contain("Awaiting approval.");
        result.Current!.State.Should().Be(PressVocabulary.StateDraft);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        PressEndpoints.ToPublishResult(result).Should().BeAssignableTo<Microsoft.AspNetCore.Http.IStatusCodeHttpResult>()
            .Which.StatusCode.Should().Be(409);
    }

    // ---- cross-post (AC: Cross-post, PRS-013, D4-004) ----

    [Fact]
    public async Task CrossPost_IsOffByDefault_OnWhenAsked_WithTheHeadlineAsDefaultText_AsTheHuman()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var off = await world.CreateAsync();
        var on = await world.CreateAsync();
        var custom = await world.CreateAsync();

        (await PublishAsync(world, Author, off.Id, Confirmed(off.Version))).Value!.PairedPost!.Status
            .Should().Be(ReleasePairedPostStatuses.None);
        var posted = await PublishAsync(world, Author, on.Id, Confirmed(on.Version) with { CrossPost = new() });
        var withText = await PublishAsync(world, OrgMate, custom.Id, Confirmed(custom.Version) with { CrossPost = new() { Text = "Shelters are open." } });

        posted.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Posted);
        withText.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Posted);
        var posts = world.Press.Funnel.PairedPoster!.Posts;
        posts.Select(p => p.ItemId).Should().Equal(Guid.Parse(on.Id), Guid.Parse(custom.Id));
        posts[0].Text.Should().BeNull("no text means the headline verbatim (the poster's default)");
        posts[0].Caller.Should().Be(new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = Author });
        posts[1].Text.Should().Be("Shelters are open.");
        posts[1].Caller.ActingHumanId.Should().Be(OrgMate);

        JsonNode.Parse((await EventsForAsync(world, on.Id)).Single(e => e.EventType == ContentTelemetry.PressRelease).Payload!)!
            ["crossPost"]!.GetValue<bool>().Should().BeTrue();
    }

    [Fact]
    public async Task CrossPost_ALongHeadlineIsCutTo280CodePoints_AndLongTextIs400()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var headline = new string('a', 278) + string.Concat(Enumerable.Repeat("\U0001F6A8", 11));
        var draft = await world.CreateAsync(request: Write(world.Org, headline: headline));

        var tooLong = await PublishAsync(
            world, Author, draft.Id, Confirmed(draft.Version) with { CrossPost = new() { Text = new string('x', 281) } });
        tooLong.Errors.Should().Equal(ReleasePublishService.CrossPostTextTooLongMessage);

        (await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version) with { CrossPost = new() })).Outcome
            .Should().Be(ReleasePublishOutcome.Ok);
        var text = world.Press.Funnel.PairedPoster!.Posts.Single().Text!;
        text.EnumerateRunes().Count().Should().Be(280, "the default text is the headline, at most 280 code points");
        headline.Should().StartWith(text, "cut on a code-point boundary, verbatim");
        ReleasePublishService.CrossPostText(null, "Short headline").Should().BeNull();
    }

    [Fact]
    public async Task CrossPost_AFailedPostNeverBlocksThePublish()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.PairedPoster = new FakePairedPoster { OnPost = () => throw new InvalidOperationException("social down") };
        var draft = await world.CreateAsync();

        var result = await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version) with { CrossPost = new() });

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        result.Value!.Release.State.Should().Be(PressVocabulary.StatePublished);
        result.Value.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Failed);
        result.Value.PairedPost.Message.Should().Be(ContentPublishService.PairedPostFailedMessage);
    }

    // ---- embargo (AC: Embargo, PRS-003, R-P1) ----

    [Fact]
    public async Task Schedule_IsScheduledViaTheFunnel_OnePressEmbargoSet_HiddenFromEveryParticipantList_AndShownToTheAuthor()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var embargo = FunnelHarness.ScenarioStart.AddHours(3);

        var result = await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, embargo) with { CrossPost = new() });

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.Release.State.Should().Be(PressVocabulary.StateScheduled);
        DateTimeOffset.Parse(result.Value.Release.ScheduledScenarioTime!, System.Globalization.CultureInfo.InvariantCulture)
            .Should().Be(embargo, "the author-org view shows the scheduled scenario time");
        result.Value.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Scheduled);
        world.Press.Funnel.PairedPoster?.Posts.Should().BeEmpty("nothing is posted until the embargo lifts");

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusScheduled);
        PublishOptionsResolver.Deserialize(item.PublishOptionsJson)!.PairedPost.Should().NotBeNull(
            "the cross-post decision is persisted for the F05 runner to replay (FC-7a)");

        var events = await EventsForAsync(world, draft.Id);
        var set = events.Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoSet).Subject;
        set.Actor.ActingHumanId.Should().Be(Author);
        var payload = JsonNode.Parse(set.Payload!)!;
        DateTimeOffset.Parse(payload["scheduledScenarioTime"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture)
            .Should().Be(embargo);
        payload["orgPersonaId"]!.GetValue<string>().Should().Be(world.Org.ToString());

        // The F05 runner acts as the human it reads from the funnel's schedule event (ScheduledByReader, #817).
        var scheduledBy = events.Single(e => e.EventType == ContentTelemetry.ContentScheduled);
        scheduledBy.Origin.Should().Be(ChannelVocabulary.OriginParticipant);
        scheduledBy.Actor.ActingHumanId.Should().Be(Author, "the scheduling human is what the runner publishes as");

        // Every participant list: the channel-wide one, the org's newsroom (outlet-filtered) and The Wire Room (Gate-1 S-3). A
        // published release in the same newsroom proves each list reads the rows, so a miss is the embargo, not an empty list.
        var control = await world.CreateAsync();
        (await PublishAsync(world, Author, control.Id, Confirmed(control.Version))).Outcome.Should().Be(ReleasePublishOutcome.Ok);
        using var scope = world.Press.InA();
        var newsroom = await scope.Db.Outlets.AsNoTracking().SingleAsync(outlet => outlet.Id == item.OutletId);
        var wireRoom = await scope.Db.Outlets.AsNoTracking().SingleAsync(outlet => outlet.Id == world.Press.WireRoomId);
        newsroom.Id.Should().NotBe(wireRoom.Id, "releases are filed under the org's own newsroom");
        var reader = scope.Services.GetRequiredService<ContentReadService>();
        foreach (var slug in new string?[] { null, newsroom.Slug })
        {
            var list = await reader.ListAsync(ChannelVocabulary.Press, slug, null, false, null, null);
            list.Value!.Items.Should().Contain(i => i.Id == control.Id, $"the {slug ?? "channel"} list lists published releases");
            list.Value.Items.Should().NotContain(i => i.Id == draft.Id, $"the {slug ?? "channel"} list never lists an embargoed release");
        }

        var wire = await reader.ListAsync(ChannelVocabulary.Press, wireRoom.Slug, null, false, null, null);
        wire.Value?.Items.Should().NotContain(i => i.Id == draft.Id, "The Wire Room never lists an embargoed release");
    }

    [Fact]
    public async Task Schedule_RefusesAPastOrMalformedTime_With400()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(30));
        var draft = await world.CreateAsync();

        (await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddMinutes(5)))).Errors
            .Should().Equal(ReleasePublishService.ScenarioTimePastMessage);
        foreach (var bad in new[] { null, "tomorrow", "2033-09-04T15:00:00" })
        {
            (await ScheduleAsync(world, Author, draft.Id, new ReleaseScheduleRequest { Confirmed = true, Version = draft.Version, ScenarioTime = bad }))
                .Errors.Should().Equal(ReleasePublishService.ScenarioTimeMessage);
        }

        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
    }

    [Fact]
    public async Task TheRunnerContract_ReplaysThePersistedCrossPost_AsTheSchedulingHuman_AndPressReleaseSaysEmbargoed()
    {
        // F05 (#817) publishes a due item through the funnel with options: null and the caller it reads from the schedule
        // event. This drives exactly that call, so the press half of "F05 publishes it with the scheduling human as actor"
        // is pinned here; the runner's own tick is tested in #817.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        (await ScheduleAsync(world, OrgMate, draft.Id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddMinutes(10)) with
        {
            CrossPost = new() { Text = "Embargo lifted." },
        })).Outcome.Should().Be(ReleasePublishOutcome.Ok);
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(11));

        var schedulingHuman = new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = OrgMate };
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), null, schedulingHuman)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        world.Press.Funnel.PairedPoster!.Posts.Should().ContainSingle().Which.Should().Be((Guid.Parse(draft.Id), "Embargo lifted.", schedulingHuman));
        var release = (await EventsForAsync(world, draft.Id)).Single(e => e.EventType == ContentTelemetry.PressRelease);
        release.Actor.ActingHumanId.Should().Be(OrgMate);
        var payload = JsonNode.Parse(release.Payload!)!;
        payload["embargoed"]!.GetValue<bool>().Should().BeTrue("the embargo released it: the options came from the persisted schedule");
        payload["embargoBrokenEarly"]!.GetValue<bool>().Should().BeFalse();
        payload["crossPost"]!.GetValue<bool>().Should().BeTrue();
    }

    [Fact]
    public async Task APublishNowAfterAnEmbargo_NeverReplaysTheEarlierCrossPostDecision()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var scheduled = (await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddHours(1)) with
        {
            CrossPost = new(),
        })).Value!.Release;

        var published = await PublishAsync(world, Author, draft.Id, Confirmed(scheduled.Version));

        published.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.None);
        world.Press.Funnel.PairedPoster?.Posts.Should().BeEmpty("absent crossPost means no post, whatever was stored");
    }

    [Fact]
    public async Task APublishNowOfAScheduledRelease_IsNotEmbargoed_ButBrokenEarly()
    {
        // Gate-1 S-1: embargoed means the embargo released it (the runner, options from the persisted schedule). A human
        // publishing the scheduled release now broke the embargo early, whatever its scheduled time was.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var scheduled = (await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddHours(1))))
            .Value!.Release;

        (await PublishAsync(world, OrgMate, draft.Id, Confirmed(scheduled.Version) with { CrossPost = new() }))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok);

        var release = (await EventsForAsync(world, draft.Id)).Should().ContainSingle(e => e.EventType == ContentTelemetry.PressRelease).Subject;
        var payload = JsonNode.Parse(release.Payload!)!.AsObject();
        payload.Select(p => p.Key).Should().BeEquivalentTo(PressTelemetry.Release.PayloadKeys);
        payload["embargoed"]!.GetValue<bool>().Should().BeFalse("a human published it, not the embargo");
        payload["embargoBrokenEarly"]!.GetValue<bool>().Should().BeTrue();
        payload["crossPost"]!.GetValue<bool>().Should().BeTrue();
    }

    // ---- cancel embargo (AC: Cancel embargo, D4-002 sign-off #2) ----

    [Fact]
    public async Task Unschedule_ReturnsToDraft_RecordsTheAudit_AndEmitsPressEmbargoCancelled_WithNoApproversByDefault()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var embargo = FunnelHarness.ScenarioStart.AddHours(2);
        var scheduled = (await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, embargo))).Value!.Release;
        var audit = new RecordingAudit();
        var notifier = new RecordingNotifier(notified: 3);

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            result = await Publisher(scope, audit, notifier, new ApprovalOffPressApprovalSettings())
                .UnscheduleAsync(OrgMate, Guid.Parse(draft.Id), new ReleaseUnscheduleRequest { Confirmed = true, Version = scheduled.Version });
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.Release.State.Should().Be(PressVocabulary.StateDraft);
        result.Value.Release.ScheduledScenarioTime.Should().BeNull();
        result.Value.ApproversNotified.Should().Be(0);
        notifier.Calls.Should().BeEmpty("approvers are told only when approval is on for the org");
        var recorded = audit.Calls.Should().ContainSingle().Subject;
        recorded.ActingHumanId.Should().Be(OrgMate);
        recorded.ScheduledScenarioTime.Should().Be(embargo);
        recorded.OrgPersonaId.Should().Be(world.Org);

        var cancelled = (await EventsForAsync(world, draft.Id))
            .Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoCancelled).Subject;
        cancelled.Actor.ActingHumanId.Should().Be(OrgMate);
        JsonNode.Parse(cancelled.Payload!)!["approversNotified"]!.GetValue<int>().Should().Be(0);
    }

    [Fact]
    public async Task Unschedule_AScheduledRowWithoutItsTime_RecordsTheScenarioClock_NotTheCreationTime()
    {
        // Cold review S-2: never misdate the cancelled embargo with the draft's creation time.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var scheduled = (await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddHours(2))))
            .Value!.Release;
        using (var scope = world.Press.InA())
        {
            var row = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            row.ScheduledScenarioTime = null;
            await scope.Db.SaveChangesAsync();
        }

        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(40));
        var cancelled = await UnscheduleAsync(
            world, Author, draft.Id, new ReleaseUnscheduleRequest { Confirmed = true, Version = scheduled.Version });

        cancelled.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", cancelled.Errors));
        var created = (await world.Press.Funnel.ItemAsync(draft.Id)).CreatedScenarioTime;
        var cancel = (await EventsForAsync(world, draft.Id)).Single(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoCancelled);
        var recorded = DateTimeOffset.Parse(
            JsonNode.Parse(cancel.Payload!)!["scheduledScenarioTime"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture);
        recorded.Should().Be(FunnelHarness.ScenarioStart.AddMinutes(40), "the scenario clock at the cancel");
        recorded.Should().NotBe(created);
    }

    [Fact]
    public async Task Unschedule_WhenApprovalIsOnForTheOrg_NotifiesTheApprovers_AndReportsHowMany()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var scheduled = (await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddHours(2))))
            .Value!.Release;
        var notifier = new RecordingNotifier(notified: 2);

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            result = await Publisher(scope, new ApprovalOnSettings(), notifier)
                .UnscheduleAsync(Author, Guid.Parse(draft.Id), new ReleaseUnscheduleRequest { Confirmed = true, Version = scheduled.Version });
        }

        result.Value!.ApproversNotified.Should().Be(2);
        notifier.Calls.Should().ContainSingle().Which.ContentItemId.Should().Be(Guid.Parse(draft.Id));
        JsonNode.Parse((await EventsForAsync(world, draft.Id))
                .Single(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoCancelled).Payload!)!
            ["approversNotified"]!.GetValue<int>().Should().Be(2);
    }

    // ---- revise own (AC: Revise own, PRS-005, Q6) ----

    [Fact]
    public async Task Revise_RecordsAVisibleUpdate_KeepsThePriorContent_AndEmitsOneContentRevised()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var image = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Image, Author, "shelter.jpg");
        var draft = await world.CreateAsync(request: Write(world.Org) with { Images = [new() { MediaId = image.ToString(), Alt = "Shelter" }] });
        var published = (await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version))).Value!.Release;
        var countBefore = (await world.Press.Funnel.ItemAsync(draft.Id)).RevisionCount;

        // The org-mate revises, re-sending the author's image by id (an org-mate may keep media already attached).
        var result = await ReviseAsync(world, OrgMate, draft.Id, new ReleaseReviseRequest
        {
            Note = "Adds a fourth shelter.",
            Fields = Write(world.Org, headline: "Shelters open at four county schools", version: published.Version) with
            {
                ImageMediaIds = [image.ToString()],
            },
        });

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        var revised = result.Value!.Release;
        revised.Headline.Should().Be("Shelters open at four county schools");
        revised.State.Should().Be(PressVocabulary.StatePublished);
        revised.Media.Should().ContainSingle();
        revised.Revisions.Should().ContainSingle(r => r.Kind == ChannelVocabulary.RevisionUpdate)
            .Which.Note.Should().Be("Adds a fourth shelter.");

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.RevisionCount.Should().Be(countBefore + 1, "RevisionCount increments");
        var update = (await world.Press.Funnel.RevisionsAsync(draft.Id)).Single(r => r.Kind == ChannelVocabulary.RevisionUpdate);
        update.Visible.Should().BeTrue();
        update.ActingHumanId.Should().Be(OrgMate);
        update.SnapshotJson.Should().Contain("Shelters open at three county schools", "the prior content is preserved in the snapshot");
        world.Press.Funnel.Broadcaster.Revised.Should().ContainSingle("one ContentRevised push");
        (await EventsForAsync(world, draft.Id)).Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.ContentRevised);
    }

    [Fact]
    public async Task Revise_CorrectionAndSilentRewriteAreStaffLevers_400_AndADraftIs409()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        foreach (var kind in new[] { ChannelVocabulary.RevisionCorrection, ChannelVocabulary.RevisionSilentRewrite, "edit", "nonsense" })
        {
            (await ReviseAsync(world, Author, draft.Id, new ReleaseReviseRequest { Kind = kind, Fields = Write(world.Org, version: draft.Version) }))
                .Errors.Should().Equal(ReleasePublishService.ReviseKindMessage);
        }

        (await ReviseAsync(world, Author, draft.Id, new ReleaseReviseRequest())).Errors
            .Should().Equal(ReleasePublishService.ReviseFieldsRequiredMessage);
        var notPublished = await ReviseAsync(world, Author, draft.Id, new ReleaseReviseRequest { Fields = Write(world.Org, version: draft.Version) });
        notPublished.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        notPublished.Current!.State.Should().Be(PressVocabulary.StateDraft);

        var published = (await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version))).Value!.Release;
        var stale = await ReviseAsync(world, Author, draft.Id, new ReleaseReviseRequest
        {
            Kind = ChannelVocabulary.RevisionUpdate, Fields = Write(world.Org, version: published.Version - 1),
        });
        stale.Outcome.Should().Be(ReleasePublishOutcome.Conflict, "a stale fields.version is a 409");
    }

    // ---- cross-post preview (AC) ----

    [Fact]
    public async Task CrossPostPreview_IsF06sLinkCard_PlusTheHandle_EvenForADraft_AndOnlyForOrgMembers()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var newsroom = await world.NewsroomAsync();
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, "human-redcross");

        using var scope = world.Press.InA();
        var service = Publisher(scope);
        var preview = await service.PreviewCrossPostAsync(OrgMate, Guid.Parse(draft.Id));

        preview.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        var card = await scope.Services.GetRequiredService<ParticipantContentProjector>().ToLinkPreviewAsync(item, newsroom);
        preview.Value!.Title.Should().Be(card.Title);
        preview.Value.Description.Should().Be(card.Description);
        preview.Value.SourceName.Should().Be(card.SourceName).And.Be(newsroom.Name);
        preview.Value.Permalink.Should().Be(card.Permalink);
        preview.Value.Handle.Should().Be("@fultonem", "the post goes out as the org's paired handle");

        (await service.PreviewCrossPostAsync(Outsider, Guid.Parse(draft.Id))).Outcome.Should().Be(ReleasePublishOutcome.NotFound);
        (await service.PreviewCrossPostAsync("human-redcross", Guid.Parse(draft.Id))).Outcome.Should().Be(ReleasePublishOutcome.NotFound);
        (await service.PreviewCrossPostAsync(Author, Guid.NewGuid())).Outcome.Should().Be(ReleasePublishOutcome.NotFound);
    }

    [Fact]
    public async Task CrossPostPreview_NamesThePersonaTheRealPosterPostsAs_AndNoHandleMeansTheCrossPostIsSkipped()
    {
        // Cold review S-4: the preview's handle and F18's paired poster read the same thing (the newsroom's paired persona,
        // in this exercise), so what the composer shows is who posts. With no paired persona the preview has no handle, and
        // that is the composer's signal that a cross-post would be skipped (the response has no separate flag).
        using var world = await ReleaseAuthorWorld.CreateAsync(realPairedPoster: true);
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var newsroom = await world.NewsroomAsync();

        var preview = await PreviewAsync(world, draft.Id);
        var published = await PublishAsync(world, Author, draft.Id, Confirmed(draft.Version) with { CrossPost = new() });

        published.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Posted);
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.AsNoTracking().SingleAsync(i => i.Id == Guid.Parse(draft.Id));
            var post = await scope.Db.Posts.AsNoTracking().SingleAsync(p => p.Id == item.PairedPostId);
            post.AuthorPersonaId.Should().Be(newsroom.PairedPersonaId!.Value);
            var handle = await scope.Db.Personas.AsNoTracking().Where(p => p.Id == post.AuthorPersonaId).Select(p => p.Handle).SingleAsync();
            preview.Handle.Should().Be("@" + handle, "the preview names the persona the post actually goes out as");
            post.Body.Should().Contain(preview.Permalink, "and the card it links is the preview's");
        }

        // No paired persona: no handle in the preview, and the real poster skips the cross-post.
        var second = await world.CreateAsync(request: Write(world.Org, headline: "Shelter list updated"));
        using (var scope = world.Press.InA())
        {
            var row = await scope.Db.Outlets.SingleAsync(o => o.Id == newsroom.Id);
            row.PairedPersonaId = null;
            await scope.Db.SaveChangesAsync();
        }

        (await PreviewAsync(world, second.Id)).Handle.Should().BeNull("no paired persona: nobody to post as");
        var unpaired = await PublishAsync(world, Author, second.Id, Confirmed(second.Version) with { CrossPost = new() });
        unpaired.Outcome.Should().Be(ReleasePublishOutcome.Ok, "a skipped cross-post never blocks the publish");
        unpaired.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Skipped);
    }

    // ---- isolation and no leaks (AC: XC-001, XC-002) ----

    [Fact]
    public async Task EveryVerb_IsTheOne404_ForAnUnknownOtherOrgOrOtherExerciseRelease_And401WithoutScope()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, "human-redcross");
        var orgB = await world.Press.AddOrgAsync(world.OtherExercise(), "Fulton County EM", "fultonem", pio: false);
        await world.Press.AddAuthorAsync(world.OtherExercise(), orgB, Author);

        foreach (var (exercise, human) in new (Guid?, string)[]
        {
            (world.ExerciseId, Outsider), (world.ExerciseId, "human-redcross"), (world.OtherExercise(), Author),
        })
        {
            using var scope = world.Press.In(exercise);
            var service = Publisher(scope);
            (await service.PublishAsync(human, id, Confirmed(draft.Version))).Outcome.Should().Be(ReleasePublishOutcome.NotFound);
            (await service.ScheduleAsync(human, id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddYears(1)))).Outcome
                .Should().Be(ReleasePublishOutcome.NotFound);
            (await service.UnscheduleAsync(human, id, new ReleaseUnscheduleRequest { Confirmed = true, Version = draft.Version })).Outcome
                .Should().Be(ReleasePublishOutcome.NotFound);
            (await service.ReviseAsync(human, id, new ReleaseReviseRequest { Fields = Write(world.Org, version: draft.Version) })).Outcome
                .Should().Be(ReleasePublishOutcome.NotFound);
            (await service.PreviewCrossPostAsync(human, id)).Outcome.Should().Be(ReleasePublishOutcome.NotFound);
        }

        using (var noScope = world.Press.In(null))
        {
            (await Publisher(noScope).PublishAsync(Author, id, Confirmed(draft.Version))).Outcome.Should().Be(ReleasePublishOutcome.Unauthorized);
            (await Publisher(noScope).PreviewCrossPostAsync(Author, id)).Outcome.Should().Be(ReleasePublishOutcome.Unauthorized);
        }

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft, "the zero is the door closing: the release exists, untouched");
        item.Version.Should().Be(draft.Version);
    }

    [Theory]
    [InlineData(ChannelVocabulary.OriginController, false)]
    [InlineData(ChannelVocabulary.OriginController, true)]
    [InlineData(ChannelVocabulary.OriginInject, false)]
    [InlineData(ChannelVocabulary.OriginInject, true)]
    public async Task EveryVerb_IsTheOne404_ForAStaffOrInjectRelease_FiledAsTheOrg(string origin, bool published)
    {
        // Story 04's AuthorVisible rule (participant origin only), inherited through ResolveReleaseAsync: a staff or inject
        // release filed under the org's newsroom is not the org's to publish, embargo, cancel, revise or preview.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        await world.CreateAsync(); // the org's own draft provisions its newsroom
        var newsroom = await world.NewsroomAsync();
        var caller = origin == ChannelVocabulary.OriginInject
            ? new ContentCaller { Origin = origin, ActingHumanId = "cadence", InjectId = Guid.NewGuid() }
            : FunnelHarness.Controller;
        Guid id;
        using (var scope = world.Press.InA())
        {
            var created = await scope.Funnel.CreateDraftAsync(
                new ContentWriteRequest
                {
                    Kind = ChannelVocabulary.KindRelease,
                    OutletId = newsroom.Id.ToString(),
                    Headline = "Queued: county declares a local emergency",
                    BodyHtml = "<p>Scripted for 14:30.</p>",
                    Payload = PressHarness.Payload(world.Org),
                },
                caller);
            created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
            id = Guid.Parse(created.Item!.Id);
            if (published)
            {
                (await scope.Funnel.PublishAsync(id, null, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
            }
        }

        var before = await world.Press.Funnel.ItemAsync(id.ToString());
        foreach (var human in new[] { Author, OrgMate })
        {
            using var scope = world.Press.InA();
            var service = Publisher(scope);
            (await service.PublishAsync(human, id, Confirmed(before.Version))).Outcome.Should().Be(ReleasePublishOutcome.NotFound);
            (await service.ScheduleAsync(human, id, Scheduled(before.Version, FunnelHarness.ScenarioStart.AddHours(1)))).Outcome
                .Should().Be(ReleasePublishOutcome.NotFound);
            (await service.UnscheduleAsync(human, id, new ReleaseUnscheduleRequest { Confirmed = true, Version = before.Version })).Outcome
                .Should().Be(ReleasePublishOutcome.NotFound);
            (await service.ReviseAsync(human, id, new ReleaseReviseRequest { Fields = Write(world.Org, version: before.Version) })).Outcome
                .Should().Be(ReleasePublishOutcome.NotFound);
            (await service.PreviewCrossPostAsync(human, id)).Outcome.Should().Be(ReleasePublishOutcome.NotFound);
        }

        var after = await world.Press.Funnel.ItemAsync(id.ToString());
        after.Status.Should().Be(before.Status, "the release exists and is untouched");
        after.Version.Should().Be(before.Version);
    }

    [Fact]
    public async Task Responses_NeverCarryStaffFields()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var scheduled = await ScheduleAsync(world, Author, draft.Id, Scheduled(draft.Version, FunnelHarness.ScenarioStart.AddHours(1)));
        var published = await PublishAsync(world, Author, draft.Id, Confirmed(scheduled.Value!.Release.Version) with { CrossPost = new() });
        var conflict = await PublishAsync(world, Author, draft.Id, Confirmed(published.Value!.Release.Version));
        ReleasePublishResult<ReleaseCrossPostPreviewDto> preview;
        using (var scope = world.Press.InA())
        {
            preview = await Publisher(scope).PreviewCrossPostAsync(Author, Guid.Parse(draft.Id));
        }

        foreach (var json in new[]
        {
            JsonSerializer.Serialize(scheduled.Value), JsonSerializer.Serialize(published.Value), JsonSerializer.Serialize(conflict.Current),
            JsonSerializer.Serialize(preview.Value),
        })
        {
            foreach (var field in StaffFieldNames)
            {
                json.Should().NotContain($"\"{field}\"", "XC-002: an author response never carries a staff field");
            }
        }
    }

    // ---- helpers ----

    private static ReleasePublishRequest Confirmed(int version) => new() { Confirmed = true, Version = version };

    private static ReleaseScheduleRequest Scheduled(int version, DateTimeOffset at) =>
        new() { Confirmed = true, Version = version, ScenarioTime = Iso(at) };

    private static string Iso(DateTimeOffset value) => value.ToString("o", System.Globalization.CultureInfo.InvariantCulture);

    private static ReleasePublishService Publisher(FunnelHarness.Scope scope, params object[] seams) =>
        seams.Length == 0
            ? scope.Services.GetRequiredService<ReleasePublishService>()
            : ActivatorUtilities.CreateInstance<ReleasePublishService>(scope.Services, seams);

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> PublishAsync(
        ReleaseAuthorWorld world, string human, string id, ReleasePublishRequest request)
    {
        using var scope = world.Press.InA();
        return await Publisher(scope).PublishAsync(human, Guid.Parse(id), request);
    }

    private static async Task<ReleaseCrossPostPreviewDto> PreviewAsync(ReleaseAuthorWorld world, string id)
    {
        using var scope = world.Press.InA();
        var preview = await Publisher(scope).PreviewCrossPostAsync(Author, Guid.Parse(id));
        preview.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        return preview.Value!;
    }

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> ScheduleAsync(
        ReleaseAuthorWorld world, string human, string id, ReleaseScheduleRequest request)
    {
        using var scope = world.Press.InA();
        return await Publisher(scope).ScheduleAsync(human, Guid.Parse(id), request);
    }

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> UnscheduleAsync(
        ReleaseAuthorWorld world, string human, string id, ReleaseUnscheduleRequest request)
    {
        using var scope = world.Press.InA();
        return await Publisher(scope).UnscheduleAsync(human, Guid.Parse(id), request);
    }

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> ReviseAsync(
        ReleaseAuthorWorld world, string human, string id, ReleaseReviseRequest request)
    {
        using var scope = world.Press.InA();
        return await Publisher(scope).ReviseAsync(human, Guid.Parse(id), request);
    }

    private static async Task<List<TelemetryEvent>> EventsForAsync(ReleaseAuthorWorld world, string id) =>
        (await world.Press.Funnel.EventsAsync()).Where(e => e.Target?.EntityId == id).ToList();

    private sealed class RecordingGate : IReleaseApprovalGate
    {
        public RecordingGate(ReleaseApprovalDecision decision) => Decision = decision;

        public ReleaseApprovalDecision Decision { get; }

        public List<(Guid ItemId, string HumanId)> Calls { get; } = [];

        public Task<ReleaseApprovalDecision> EvaluateAsync(ContentItem release, string humanId, CancellationToken cancellationToken = default)
        {
            Calls.Add((release.Id, humanId));
            return Task.FromResult(Decision);
        }
    }

    /// <summary>A faulty gate: answers no decision at all.</summary>
    private sealed class NullDecisionGate : IReleaseApprovalGate
    {
        public Task<ReleaseApprovalDecision> EvaluateAsync(ContentItem release, string humanId, CancellationToken cancellationToken = default) =>
            Task.FromResult<ReleaseApprovalDecision>(null!);
    }

    private sealed class RecordingAudit : IPressAuditTrail
    {
        public List<EmbargoCancelled> Calls { get; } = [];

        public Task RecordEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default)
        {
            Calls.Add(cancelled);
            return Task.CompletedTask;
        }
    }

    private sealed class RecordingNotifier : IApprovalNotifier
    {
        private readonly int _notified;

        public RecordingNotifier(int notified) => _notified = notified;

        public List<EmbargoCancelled> Calls { get; } = [];

        public Task<int> NotifyEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default)
        {
            Calls.Add(cancelled);
            return Task.FromResult(_notified);
        }
    }

    private sealed class ApprovalOnSettings : IPressApprovalSettings
    {
        public Task<bool> IsApprovalRequiredAsync(Guid orgPersonaId, CancellationToken cancellationToken = default) => Task.FromResult(true);
    }
}

/// <summary>Story 05 test sugar over <see cref="ReleaseAuthorWorld"/>.</summary>
internal static class ReleasePublishWorldExtensions
{
    /// <summary>Exercise B of the harness (another exercise).</summary>
    public static Guid OtherExercise(this ReleaseAuthorWorld world) => world.Press.OtherExerciseId;
}
