namespace Pulse.WebApi.Tests.Features.Channels.Social;

using System;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// channels-foundation story 18 (#714): the paired social auto-post, end to end through the REAL publish funnel, the REAL
/// <see cref="PairedSocialPoster"/> and the REAL post ingest funnel (EF in-memory store with the central exercise filter and
/// write guard; no Docker). Each test names the acceptance criterion it proves. <see cref="PairedSocialPosterIsolationTests"/>
/// holds the cross-exercise suite and <see cref="PairedSocialPosterSqlTests"/> the real-SQL race.
/// </summary>
public sealed class PairedSocialPosterTests
{
    // ---- AC-1 "Posts as the outlet" -----------------------------------------------------------------------------

    [Fact]
    public async Task APairedPublish_PostsAsTheOutletsPersona_WithTheHeadlineAndThePermalink()
    {
        using var harness = PairedPostWorld.Create();
        var personaId = await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        var result = await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().BeNull("the post was made");
        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Should().ContainSingle().Which;
        post.AuthorPersonaId.Should().Be(personaId, "the outlet's paired persona is the author");
        post.Body.Should().Be($"{draft.Headline}\n{draft.Permalink}", "the headline, then the participant permalink on its own line");
        post.ExerciseId.Should().Be(harness.ExerciseId);
    }

    [Theory]
    [InlineData("controller", "controller-as-persona")]
    [InlineData("inject", "inject")]
    public async Task ThePostOrigin_FollowsThePublishCall(string callOrigin, string postOrigin)
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();
        var injectId = callOrigin == "inject" ? Guid.NewGuid() : (Guid?)null;
        var caller = new ContentCaller { Origin = callOrigin, ActingHumanId = "human-ctl", InjectId = injectId };

        (await PairedPostWorld.PublishPairedAsync(harness, draft.Id, caller: caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        post.Origin.Should().Be(postOrigin);
        post.InjectId.Should().Be(injectId?.ToString(), "only an inject-fired publish carries the inject id");
    }

    [Fact]
    public async Task TheActingHuman_IsThePublishCallers_NeverThePersonasOwner()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync(new ContentCaller { Origin = "controller", ActingHumanId = "human-drafter" });

        await PairedPostWorld.PublishPairedAsync(
            harness, draft.Id, caller: new ContentCaller { Origin = "controller", ActingHumanId = "human-publisher" });

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        post.ActingHumanId.Should().Be("human-publisher", "COR-018: the human who pressed publish, not the drafter or the persona owner");
    }

    [Fact]
    public async Task AParticipantCrossPost_FromAChildOrgOutlet_AttributesToTheParticipantWhoPublished()
    {
        // press FU-8: a participant publishes a release from an org newsroom whose paired persona is the org persona. The
        // participant's own options are ignored by the funnel (a staff lever), so the kind supplies the request (FC-7a).
        using var harness = PairedPostWorld.Create();
        var orgPersona = await PairedPostWorld.PairAsync(harness, harness.PressOutletId, handle: "@countyoem");
        harness.Release.Derive = _ => new PublishOptions { PairedPost = new PairedPostOptions() };
        var release = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));

        using (var scope = harness.InA())
        {
            (await scope.Funnel.PublishAsync(Guid.Parse(release.Id), null, FunnelHarness.Participant))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        post.AuthorPersonaId.Should().Be(orgPersona);
        post.Origin.Should().Be("participant");
        post.ActingHumanId.Should().Be(FunnelHarness.Participant.ActingHumanId);
    }

    [Fact]
    public async Task ThePostsScenarioTime_IsThePublishInstant_FromTheExerciseClock()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        harness.Clock.Start(harness.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        harness.Time.Advance(TimeSpan.FromMinutes(42));
        var draft = await harness.CreateAsync();

        await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        var item = await harness.ItemAsync(draft.Id);
        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        item.PublishedScenarioTime.Should().Be(FunnelHarness.ScenarioStart.AddMinutes(42));
        post.CreatedScenarioTime.Should().Be(item.PublishedScenarioTime!.Value, "COR-053: the publish's scenario time, never the wall clock");
        post.CreatedScenarioTime.Should().NotBe(post.CreatedWallClock);
    }

    [Fact]
    public async Task WithTheClockNotStarted_ThePostsScenarioTime_IsStillThePublishInstant()
    {
        // Gate-1 L-2: with no running clock the ingest funnel keeps the poster's stated time, so this pins the poster
        // itself (a poster that stated the wall clock would pass the started-clock test above, never this one).
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        var item = await harness.ItemAsync(draft.Id);
        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        item.PublishedScenarioTime.Should().NotBeNull();
        post.CreatedScenarioTime.Should().Be(item.PublishedScenarioTime!.Value, "COR-053: the publish's scenario time, never the wall clock");
    }

    // ---- AC-2 "Default text" ------------------------------------------------------------------------------------

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("<script>alert(1)</script>")]
    public async Task NoText_DefaultsToTheHeadlineVerbatim(string? text)
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync(request: harness.Request("Mayor's office: \"Stay off Route 9\" & avoid the bridge"));

        await PairedPostWorld.PublishPairedAsync(harness, draft.Id, text);

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        post.Body.Split('\n')[0].Should().Be("Mayor's office: \"Stay off Route 9\" & avoid the bridge", "D4-011: verbatim, never encoded");
    }

    [Fact]
    public async Task SuppliedText_IsSanitizedOnIngest_AndPostedAboveThePermalink()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        await PairedPostWorld.PublishPairedAsync(harness, draft.Id, "<script>steal()</script>Read the <b>full</b> story.");

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        post.Body.Should().Be($"Read the full story.\n{draft.Permalink}");
    }

    [Fact]
    public async Task SuppliedText_Of280CodePoints_Posts_And281_FailsWithoutBlockingThePublish()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var fits = await harness.CreateAsync(request: harness.Request("First headline"));
        var over = await harness.CreateAsync(request: harness.Request("Second headline"));

        var ok = await PairedPostWorld.PublishPairedAsync(harness, fits.Id, string.Concat(Enumerable.Repeat("\U0001F32A", 280)));
        var refused = await PairedPostWorld.PublishPairedAsync(harness, over.Id, string.Concat(Enumerable.Repeat("\U0001F32A", 281)));

        ok.SideEffectWarnings.Should().BeNull("280 code points fit, though they are 560 UTF-16 units");
        refused.Outcome.Should().Be(ContentPublishOutcome.Ok, "a refused post never blocks the publish");
        refused.Item!.Status.Should().Be("published");
        refused.SideEffectWarnings.Should().Equal(ContentPublishService.PairedPostFailedMessage);
        (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Should().ContainSingle("only the 280-code-point post was made");
        (await harness.ItemAsync(over.Id)).PairedPostId.Should().BeNull();
    }

    [Fact]
    public void ComposeLead_IsTheHeadlineForNoText_AndRefusesOver280CodePoints()
    {
        PairedSocialPoster.ComposeLead(null, "Headline & more").Should().Be("Headline & more");
        PairedSocialPoster.ComposeLead("  <b>Bold</b> claim ", "Headline").Should().Be("Bold claim");
        PairedSocialPoster.ComposeLead(new string('a', 280), "Headline").Should().HaveLength(280);
        var over = () => PairedSocialPoster.ComposeLead(new string('a', 281), "Headline");
        over.Should().Throw<PairedPostRefusedException>().WithMessage(PairedSocialPoster.TextTooLongMessage);
    }

    // ---- AC-3 "Link card" ---------------------------------------------------------------------------------------

    [Fact]
    public async Task ThePostsPermalink_IsHostRelative_AndResolvesToTheItemsLinkCard()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        await PairedPostWorld.EnableChannelsAsync(harness);
        var draft = await harness.CreateAsync();

        await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        var link = post.Body.Split('\n')[^1];
        link.Should().Be(draft.Permalink).And.StartWith("/news/newsline-7/").And.NotContain("://", "FC-9.3: never an absolute URL");
        InSimLinkResolver.TryParse(link, out _, out _, out _).Should().BeTrue("the exact shape the resolver accepts");

        using var scope = harness.InA();
        var card = await scope.Services.GetRequiredService<IInSimLinkResolver>().ResolveAsync(link);
        card.Should().NotBeNull("the link-preview route turns the post's permalink into a card");
        card!.Title.Should().Be(draft.Headline);
        card.Permalink.Should().Be(draft.Permalink, "the card points only at the participant URL");
    }

    // ---- AC-4 "Discussion link (NWS-031)" -----------------------------------------------------------------------

    [Fact]
    public async Task ThePostId_IsStoredAsPairedPostId_AndReturnedToStaffAndParticipants()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        await PairedPostWorld.EnableChannelsAsync(harness);
        var draft = await harness.CreateAsync();

        var result = await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        (await harness.ItemAsync(draft.Id)).PairedPostId.Should().Be(post.Id);
        result.Item!.PairedPostId.Should().Be(post.Id.ToString());

        using var scope = harness.InA();
        var slug = draft.Permalink.Split('/')[^1];
        var read = await scope.Services.GetRequiredService<ContentReadService>().GetPermalinkAsync("news", "newsline-7", slug);
        var participant = read.Value.Should().BeOfType<ChannelContentDto>().Which;
        participant.PairedPostId.Should().Be(post.Id.ToString(), "\"Join the discussion on Pulse\" deep links to the post");
    }

    // ---- AC-5 "Failure never blocks publish" --------------------------------------------------------------------

    [Fact]
    public async Task NoPairedPersona_PublishesAnyway_AndReportsIt()
    {
        using var harness = PairedPostWorld.Create();
        var draft = await harness.CreateAsync();

        var result = await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.Item!.Status.Should().Be("published");
        result.SideEffectWarnings.Should().Equal(ContentPublishService.NoPairedPersonaMessage);
        result.Item.PairedPostId.Should().BeNull();
        (await PairedPostWorld.AllPostsAsync(harness)).Should().BeEmpty();
    }

    [Fact]
    public async Task AnUnresolvablePersona_PublishesAnyway_AndReadsLikeNoPersona()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.SetPairedPersonaAsync(harness, harness.OutletId, Guid.NewGuid());
        var draft = await harness.CreateAsync();

        var result = await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.SideEffectWarnings.Should().Equal(ContentPublishService.NoPairedPersonaMessage);
        (await PairedPostWorld.AllPostsAsync(harness)).Should().BeEmpty();
    }

    [Fact]
    public async Task AFunnelRefusal_PublishesAnyway_ReportsAFailure_AndIsNeverRetried()
    {
        var refusing = new RefusingPairedPostPublisher();
        using var harness = PairedPostWorld.CreateRefusing(refusing);
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        var result = await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        result.Item!.Status.Should().Be("published");
        result.SideEffectWarnings.Should().Equal(ContentPublishService.PairedPostFailedMessage);
        refusing.Calls.Should().Be(1, "nothing is retried silently");
        (await harness.ItemAsync(draft.Id)).PairedPostId.Should().BeNull();
    }

    [Fact]
    public async Task NoPairedPostRequested_MakesNoPost()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        using (var scope = harness.InA())
        {
            (await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), null, FunnelHarness.Controller)).SideEffectWarnings.Should().BeNull();
        }

        (await PairedPostWorld.AllPostsAsync(harness)).Should().BeEmpty("a post is made only when the publish asks for one");
    }

    // ---- AC-6 "No double post" ----------------------------------------------------------------------------------

    [Fact]
    public async Task ARetriedPublish_IsAConflict_AndMakesNoSecondPost()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        (await PairedPostWorld.PublishPairedAsync(harness, draft.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        var retry = await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        retry.Outcome.Should().Be(ContentPublishOutcome.Conflict);
        (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Should().ContainSingle();
    }

    [Fact]
    public async Task TwoSimultaneousPublishes_MakeExactlyOnePost()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();
        var id = Guid.Parse(draft.Id);
        var options = new PublishOptions { PairedPost = new PairedPostOptions() };

        // The first publish parks after its read, a second goes all the way through, the first resumes with a stale token.
        var parked = new TestGate(ContentPublishGateDecision.Allow()) { Entered = new(), Release = new() };
        harness.Gates.Add(parked);
        using var first = harness.InA();
        var racing = first.Funnel.PublishAsync(id, options, FunnelHarness.Controller);
        await parked.Entered.Task;
        harness.Gates.Clear();
        using (var second = harness.InA())
        {
            (await second.Funnel.PublishAsync(id, options, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        parked.Release.SetResult();
        (await racing).Outcome.Should().Be(ContentPublishOutcome.Conflict, "the loser never reaches the side effects");

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Should().ContainSingle().Which;
        (await harness.ItemAsync(draft.Id)).PairedPostId.Should().Be(post.Id);
    }

    [Fact]
    public async Task RetractThenRestore_MakesNoSecondPost_AndNeverRewritesThePost()
    {
        using var harness = PairedPostLifecycleObserverTests.Create(out _);
        var (itemId, postId) = await PairedPostLifecycleObserverTests.PublishPairedAsync(harness);
        var before = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();

        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
            (await scope.Funnel.RestoreAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        // Gate-1 decision 1: the retract hid the post (PairedPostLifecycleObserverTests). A restore leaves it hidden for
        // now (Tom, 2026-12-17; re-showing is story 18's follow-up), so its visibility after the restore is not pinned here.
        var after = (await PairedPostWorld.AllPostsAsync(harness)).Should().ContainSingle("a restore never posts again").Which;
        after.Id.Should().Be(postId);
        after.Body.Should().Be(before.Body, "the post's text is never rewritten");
        (await harness.ItemAsync(itemId.ToString())).PairedPostId.Should().Be(postId);
    }

    [Fact]
    public async Task AnItemThatAlreadyHasAPairedPost_ReturnsIt_AndPostsNothing()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();
        await PairedPostWorld.PublishPairedAsync(harness, draft.Id);
        var item = await harness.ItemAsync(draft.Id);

        using var scope = harness.InA();
        var again = await scope.Services.GetRequiredService<IPairedSocialPoster>()
            .PostLinkCardAsync(item, null, FunnelHarness.Controller);

        again.Should().Be(item.PairedPostId!.Value);
        (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Should().ContainSingle();
    }

    // ---- AC-7 "Share-out telemetry" -----------------------------------------------------------------------------

    [Fact]
    public async Task ThePostEvent_CarriesOriginAndSharedContentId_AndOneContentShareIsEmitted_WithTheActingHuman()
    {
        using var harness = PairedPostWorld.Create();
        var personaId = await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        var post = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Single();
        var events = await harness.EventsAsync();
        var postEvent = events.Should().ContainSingle(e => e.EventType == "post", "exactly one post event per post").Which;
        postEvent.Origin.Should().Be("controller-as-persona");
        postEvent.Actor.ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId);
        postEvent.Actor.PersonaId.Should().Be(personaId.ToString());
        postEvent.Target!.EntityId.Should().Be(post.Id.ToString());
        JsonDocument.Parse(postEvent.Payload!).RootElement.GetProperty("sharedContentId").GetString().Should().Be(draft.Id);

        var share = events.Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.ContentShare).Which;
        share.Channel.Should().Be("news", "FC-6: the content item's channel");
        share.Target!.EntityType.Should().Be("content_item");
        share.Target.EntityId.Should().Be(draft.Id);
        share.Actor.ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId);
        share.Origin.Should().Be("controller-as-persona");
        share.ScenarioTime.Should().Be(post.CreatedScenarioTime);
        JsonDocument.Parse(share.Payload!).RootElement.GetProperty("postId").GetString().Should().Be(post.Id.ToString());
        events.Should().ContainSingle(e => e.EventType == "content_published", "the publish keeps its own one event");
    }

    [Fact]
    public async Task AnInjectFiredShare_CarriesTheInjectIdOnBothEvents()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();
        var injectId = Guid.NewGuid();

        await PairedPostWorld.PublishPairedAsync(
            harness, draft.Id, caller: new ContentCaller { Origin = "inject", ActingHumanId = "human-ctl", InjectId = injectId });

        var events = await harness.EventsAsync();
        foreach (var type in new[] { "post", ChannelTelemetryEventTypes.ContentShare })
        {
            var telemetry = events.Single(e => e.EventType == type);
            telemetry.Origin.Should().Be("inject", type);
            telemetry.InjectId.Should().Be(injectId.ToString(), type);
        }
    }

    // ---- AC-8 "Participant-safe" --------------------------------------------------------------------------------

    [Fact]
    public async Task TheBroadcast_IsTheParticipantSafeProjection_WithNothingMarkingItAutoGenerated()
    {
        using var harness = PairedPostWorld.Create();
        var personaId = await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync(new ContentCaller { Origin = "controller", ActingHumanId = "human-secret-staffer" });

        await PairedPostWorld.PublishPairedAsync(
            harness, draft.Id, caller: new ContentCaller { Origin = "controller", ActingHumanId = "human-secret-staffer" });

        var (exerciseId, wire) = harness.Broadcaster.Posts.Should().ContainSingle().Which;
        exerciseId.Should().Be(harness.ExerciseId, "the exercise group of the item, and no other");
        wire.AuthorPersonaId.Should().Be(personaId.ToString());
        var json = JsonSerializer.Serialize(wire);
        json.Should().NotContain("human-secret-staffer").And.NotContain("controller")
            .And.NotContain("origin").And.NotContain("actingHumanId").And.NotContain("sharedContentId")
            .And.NotContain("paired", "XC-002 / SOC-002: no provenance, no auto-post marker");
    }
}
