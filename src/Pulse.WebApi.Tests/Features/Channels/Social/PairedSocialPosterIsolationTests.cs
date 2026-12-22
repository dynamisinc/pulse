namespace Pulse.WebApi.Tests.Features.Channels.Social;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// channels-foundation story 18, AC "Isolation" (COR-001, always Critical): the paired post is made only inside the item's
/// own exercise, by a persona of that exercise; every cross-exercise attempt FAILS CLOSED and reads exactly like an unknown
/// id. Exercise A is the caller's, B another. Docker-free (EF in-memory with the central filter and write guard).
/// </summary>
public sealed class PairedSocialPosterIsolationTests
{
    [Fact]
    public async Task APersonaFromAnotherExercise_IsRejectedLikeAnUnknownId_AndNothingIsPostedAnywhere()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId, personaExercise: harness.OtherExerciseId);
        var draft = await harness.CreateAsync();

        var result = await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok, "the publish itself is never blocked");
        result.SideEffectWarnings.Should().Equal(
            [ContentPublishService.NoPairedPersonaMessage], "a foreign persona reads exactly like no persona");
        (await PairedPostWorld.AllPostsAsync(harness)).Should().BeEmpty("no post in A, and none in B");
        (await PairedPostWorld.AllEventsAsync(harness)).Should().NotContain(e => e.EventType == "post" || e.EventType == "content_share");
    }

    [Fact]
    public async Task ThePoster_InAnotherExercisesScope_OrWithNoScope_PostsNothing()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();
        using (var publish = harness.InA())
        {
            await publish.Funnel.PublishAsync(Guid.Parse(draft.Id), null, FunnelHarness.Controller); // published, not shared
        }

        var item = await harness.ItemAsync(draft.Id);
        foreach (var scopeId in new Guid?[] { harness.OtherExerciseId, null, Guid.Empty })
        {
            using var scope = harness.In(scopeId);
            var posted = await scope.Services.GetRequiredService<IPairedSocialPoster>()
                .PostLinkCardAsync(item, "Shared from elsewhere", FunnelHarness.Controller);
            posted.Should().BeNull("scope {0}: an item outside the resolved scope is an unknown id", scopeId);
        }

        (await PairedPostWorld.AllPostsAsync(harness)).Should().BeEmpty("fail closed: nothing written in any exercise");
    }

    [Fact]
    public async Task ThePost_ItsEvents_AndItsBroadcast_StayInTheItemsExercise()
    {
        using var harness = PairedPostWorld.Create();
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();

        await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        var inA = (await PairedPostWorld.PostsAsync(harness, harness.ExerciseId)).Should().ContainSingle().Which;
        (await PairedPostWorld.PostsAsync(harness, harness.OtherExerciseId)).Should().BeEmpty("B never sees A's post");
        (await PairedPostWorld.AllPostsAsync(harness)).Should().ContainSingle("the row exists, so B's zero is the filter closing the door")
            .Which.ExerciseId.Should().Be(harness.ExerciseId);
        (await PairedPostWorld.AllEventsAsync(harness))
            .Where(e => e.EventType is "post" or "content_share")
            .Should().HaveCount(2).And.OnlyContain(e => e.ExerciseId == harness.ExerciseId);
        harness.Broadcaster.Posts.Should().ContainSingle().Which.ExerciseId.Should().Be(harness.ExerciseId);

        using var b = harness.In(harness.OtherExerciseId);
        (await b.Db.Posts.FirstOrDefaultAsync(post => post.Id == inA.Id)).Should().BeNull("IDOR: A's post by id is unknown in B");
        (await b.Db.Posts.CountAsync()).Should().Be(0, "an aggregate count does not leak A's size");
    }

    [Fact]
    public async Task TheIngestShare_NamingAnotherExercisesItem_IsAnUnknownId_AndWritesNothing()
    {
        using var harness = PairedPostWorld.Create();
        var personaId = await PairedPostWorld.AddPersonaAsync(harness, harness.ExerciseId);
        var foreignItem = ChannelRows.ContentItem(harness.OtherExerciseId, harness.OtherOutletId);
        using (var b = harness.In(harness.OtherExerciseId))
        {
            b.Db.ContentItems.Add(foreignItem);
            await b.Db.SaveChangesAsync();
        }

        using var scope = harness.InA();
        var ingest = scope.Services.GetRequiredService<PostIngestService>();
        var request = new CreatePostRequest { Text = "Look at this", ScenarioTime = "2033-09-04T08:00:00Z", TimeZone = "UTC" };
        var attribution = new PostAttribution { AuthorPersonaId = personaId, Origin = "controller-as-persona", ActingHumanId = "human-ctl" };

        var foreign = await ingest.IngestAsync(
            request, attribution, new SharedContentReference { ContentItemId = foreignItem.Id, ChannelId = "news" });
        var unknown = await ingest.IngestAsync(
            request, attribution, new SharedContentReference { ContentItemId = Guid.NewGuid(), ChannelId = "news" });

        foreign.Outcome.Should().Be(PostIngestOutcome.Invalid);
        foreign.ValidationError.Should().Be(PostIngestService.SharedContentNotFoundMessage);
        unknown.ValidationError.Should().Be(foreign.ValidationError, "another exercise's item reads exactly like an unknown one");
        (await PairedPostWorld.AllPostsAsync(harness)).Should().BeEmpty();
        (await PairedPostWorld.AllEventsAsync(harness)).Should().NotContain(e => e.EventType == "post" || e.EventType == "content_share");
    }

    [Fact]
    public async Task APlainPost_IsUnchanged_NoSharePayload_AndNoContentShare()
    {
        using var harness = PairedPostWorld.Create();
        var personaId = await PairedPostWorld.AddPersonaAsync(harness, harness.ExerciseId);

        using (var scope = harness.InA())
        {
            var result = await scope.Services.GetRequiredService<PostIngestService>().IngestAsync(
                new CreatePostRequest { Text = "Plain post", ScenarioTime = "2033-09-04T08:00:00Z", TimeZone = "UTC" },
                new PostAttribution { AuthorPersonaId = personaId, Origin = "controller-as-persona", ActingHumanId = "human-ctl" });
            result.Outcome.Should().Be(PostIngestOutcome.Created);
        }

        var events = await harness.EventsAsync();
        events.Should().ContainSingle(e => e.EventType == "post").Which.Payload.Should().BeNull("a plain post's event is byte-identical");
        events.Should().NotContain(e => e.EventType == "content_share");
    }
}
