namespace Pulse.WebApi.Tests.Features.Channels.Social;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// channels-foundation story 18, Gate-1 M-2 (Docker-free): a paired post reaches participants with the shared item's link
/// card, on the read projection and on the live <c>PostReceived</c> frame. The card points only at the item's participant
/// permalink, is there only while the item is published, and never crosses an exercise.
/// </summary>
public sealed class PairedPostLinkCardTests
{
    [Fact]
    public async Task AParticipantReadOfThePairedPost_CarriesTheItemsCard()
    {
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);
        var (headline, outletName, permalink) = await ExpectedCardAsync(harness, itemId);

        var projected = await ProjectAsync(harness, postId);

        var card = projected.LinkPreview.Should().NotBeNull().And.Subject.As<ParticipantLinkPreviewDto>();
        card.Title.Should().Be(headline);
        card.Domain.Should().Be(outletName, "the readable source is the outlet's in-fiction name");
        card.Permalink.Should().Be(permalink, "the card's one link is the participant permalink");
        card.ImageUrl.Should().BeNull("the item has no hero image");
    }

    [Fact]
    public async Task TheCard_IsOnTheWire_WithOnlyParticipantFields()
    {
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);
        var (_, _, permalink) = await ExpectedCardAsync(harness, itemId);

        var json = JsonSerializer.Serialize(await ProjectAsync(harness, postId));

        var card = JsonDocument.Parse(json).RootElement.GetProperty("linkPreview");
        card.EnumerateObject().Select(property => property.Name).Should().BeEquivalentTo(["title", "domain", "permalink"]);
        card.GetProperty("permalink").GetString().Should().Be(permalink);
        json.Should().NotContainAny("origin", "actingHumanId", "createdWallClock", "injectId");
    }

    [Fact]
    public async Task TheLiveFrameOfThePairedPost_CarriesTheItemsCard()
    {
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);
        var (_, _, permalink) = await ExpectedCardAsync(harness, itemId);

        var frame = harness.Broadcaster.Posts.Should().ContainSingle().Which;
        frame.ExerciseId.Should().Be(harness.ExerciseId);
        frame.Post.Id.Should().Be(postId.ToString());
        frame.Post.LinkPreview.Should().NotBeNull();
        frame.Post.LinkPreview!.Permalink.Should().Be(permalink);
    }

    [Fact]
    public async Task ARetractedSharedItem_GivesNoCard()
    {
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);
        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller);
        }

        (await ProjectAsync(harness, postId)).LinkPreview.Should().BeNull("a card exists only while the item is published");
    }

    [Fact]
    public async Task ASoftDeletedSharedItem_GivesNoCard()
    {
        // Gate-1 L-2: deleted while published (not retracted first): the central soft-delete filter hides the item.
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);
        using (var scope = harness.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ItemAsync(itemId.ToString())).Status.Should().Be(ChannelVocabulary.StatusPublished, "deleted, not retracted");
        (await ProjectAsync(harness, postId)).LinkPreview.Should().BeNull("a deleted item gives no card");
        using var inA = harness.InA();
        var reader = inA.Services.GetRequiredService<IPostLinkPreviewReader>();
        (await reader.GetForPostsAsync([postId])).Should().BeEmpty();
        (await reader.GetForContentAsync(itemId)).Should().BeNull();
    }

    [Fact]
    public async Task APageOfSeveralPairedPosts_IsOneBatch_NotAResolverCallPerPost()
    {
        // Gate-1 M-1 (NFR-002 burst cost): one enablement check per distinct channel and no per-post resolver round trip.
        var counts = new CallCounts();
        using var harness = Create(services =>
        {
            services.AddSingleton(counts);
            services.RemoveAll<IChannelEnablement>();
            services.AddScoped<IChannelEnablement, CountingEnablement>();
            services.RemoveAll<IInSimLinkResolver>();
            services.AddScoped<IInSimLinkResolver, CountingResolver>();
        });
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var postIds = new List<Guid>();
        foreach (var headline in new[] { "Bridge closed after overnight flooding", "Shelter opens at the high school", "Boil water notice for Zone 2" })
        {
            var draft = await harness.CreateAsync(request: harness.Request(headline));
            (await PairedPostWorld.PublishPairedAsync(harness, draft.Id)).SideEffectWarnings.Should().BeNull();
            postIds.Add((await harness.ItemAsync(draft.Id)).PairedPostId!.Value);
        }

        counts.Reset();
        IReadOnlyDictionary<Guid, ParticipantLinkPreviewDto> cards;
        using (var scope = harness.InA())
        {
            cards = await scope.Services.GetRequiredService<IPostLinkPreviewReader>().GetForPostsAsync(postIds);
        }

        cards.Keys.Should().BeEquivalentTo(postIds, "every paired post on the page gets its card");
        counts.Resolver.Should().Be(0, "the page path never round-trips through the resolver per post");
        counts.Enablement.Should().Be(1, "one check for the one channel, however many posts share it");
    }

    [Fact]
    public async Task ADisabledOutlet_GivesNoCard_OnThePageOrTheShare()
    {
        // Re-review M-1: the batch's copy of the resolver's "enabled outlet" rule.
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);
        await UpdateOutletAsync(harness, itemId, outlet => outlet.Enabled = false);

        await AssertNoCardAsync(harness, itemId, postId);
    }

    [Fact]
    public async Task ADisabledChannel_GivesNoCard_OnThePageOrTheShare()
    {
        // Re-review M-1: the batch's copy of the resolver's "enabled channel" rule, through the real enablement.
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);
        using (var scope = harness.InA())
        {
            var exercise = await scope.Db.Exercises.SingleAsync(candidate => candidate.Id == harness.ExerciseId);
            exercise.EnabledChannels = "social,press,weather"; // news switched off
            await scope.Db.SaveChangesAsync();
        }

        await AssertNoCardAsync(harness, itemId, postId);
    }

    [Fact]
    public async Task APostThatSharesNothing_HasNoCard_AndTheWireOmitsIt()
    {
        using var harness = Create();
        await PublishAsync(harness);
        var plain = await AddPostAsync(harness);

        var projected = await ProjectAsync(harness, plain);

        projected.LinkPreview.Should().BeNull();
        JsonSerializer.Serialize(projected).Should().NotContain("linkPreview");
    }

    [Fact]
    public async Task TheReader_GivesAnotherExerciseNothing_AndAnUnresolvedScopeNothing()
    {
        using var harness = Create();
        var (itemId, postId) = await PublishAsync(harness);

        foreach (Guid? scopeId in new Guid?[] { harness.OtherExerciseId, Guid.Empty, null })
        {
            using var scope = harness.In(scopeId);
            var reader = scope.Services.GetRequiredService<IPostLinkPreviewReader>();
            (await reader.GetForPostsAsync([postId])).Should().BeEmpty("A's paired post never yields a card outside A");
            (await reader.GetForContentAsync(itemId)).Should().BeNull();
        }

        using var inA = harness.InA();
        (await inA.Services.GetRequiredService<IPostLinkPreviewReader>().GetForPostsAsync([postId]))
            .Should().ContainKey(postId, "the card exists, so those empties are the scope closing the door");
    }

    [Fact]
    public async Task AFailingReader_ServesThePostWithoutACard()
    {
        using var harness = Create(services =>
        {
            services.RemoveAll<IPostLinkPreviewReader>();
            services.AddScoped<IPostLinkPreviewReader, ThrowingReader>();
        });
        var (_, postId) = await PublishAsync(harness);

        var projected = await ProjectAsync(harness, postId);

        projected.Id.Should().Be(postId.ToString());
        projected.LinkPreview.Should().BeNull();
        harness.Broadcaster.Posts.Should().ContainSingle().Which.Post.LinkPreview.Should().BeNull("the live frame still goes out");
    }

    [Fact]
    public void TheHostRegistersThePairedPostReader()
    {
        var services = new ServiceCollection();
        services.AddPairedSocialPoster();

        services.Should().ContainSingle(descriptor => descriptor.ServiceType == typeof(IPostLinkPreviewReader))
            .Which.ImplementationType.Should().Be<PairedPostLinkPreviewReader>();
    }

    private static FunnelHarness Create(Action<IServiceCollection>? configure = null) =>
        PairedPostLifecycleObserverTests.Create(out _, services =>
        {
            services.TryAddPostSeamFallbacks();
            configure?.Invoke(services);
        });

    private static async Task<(Guid ItemId, Guid PostId)> PublishAsync(FunnelHarness harness)
    {
        await PairedPostWorld.EnableChannelsAsync(harness);
        return await PairedPostLifecycleObserverTests.PublishPairedAsync(harness);
    }

    private static async Task<(string Headline, string OutletName, string Permalink)> ExpectedCardAsync(FunnelHarness harness, Guid itemId)
    {
        using var scope = harness.InA();
        var item = await scope.Db.ContentItems.AsNoTracking().SingleAsync(candidate => candidate.Id == itemId);
        var outlet = await scope.Db.Outlets.AsNoTracking().SingleAsync(candidate => candidate.Id == item.OutletId);
        return (item.Headline, outlet.Name, ContentPermalinks.Build(item.ChannelId, outlet.Slug, item.Slug));
    }

    private static async Task<ParticipantPostDto> ProjectAsync(FunnelHarness harness, Guid postId)
    {
        using var scope = harness.InA();
        var post = await scope.Db.Posts.IgnoreQueryFilters().AsNoTracking().SingleAsync(candidate => candidate.Id == postId);
        return (await scope.Services.GetRequiredService<IParticipantPostProjector>()
            .ProjectAsync([post], new PostProjectionOptions(), CancellationToken.None)).Single();
    }

    private static async Task UpdateOutletAsync(FunnelHarness harness, Guid itemId, Action<Outlet> change)
    {
        using var scope = harness.InA();
        var outletId = (await scope.Db.ContentItems.AsNoTracking().SingleAsync(candidate => candidate.Id == itemId)).OutletId;
        var outlet = await scope.Db.Outlets.SingleAsync(candidate => candidate.Id == outletId);
        change(outlet);
        await scope.Db.SaveChangesAsync();
    }

    private static async Task AssertNoCardAsync(FunnelHarness harness, Guid itemId, Guid postId)
    {
        using var scope = harness.InA();
        var reader = scope.Services.GetRequiredService<IPostLinkPreviewReader>();
        (await reader.GetForPostsAsync([postId])).Should().BeEmpty("the page path applies the resolver's rules");
        (await reader.GetForContentAsync(itemId)).Should().BeNull("the share path goes through the resolver");
    }

    private static async Task<Guid> AddPostAsync(FunnelHarness harness)
    {
        using var scope = harness.InA();
        var post = new Post
        {
            Id = Guid.NewGuid(),
            ExerciseId = harness.ExerciseId,
            AuthorPersonaId = Guid.NewGuid(),
            Body = "nothing shared here",
            CreatedScenarioTime = FunnelHarness.ScenarioStart,
            Origin = "participant",
            ActingHumanId = "human-other",
            CreatedWallClock = FunnelHarness.WallStart,
        };
        scope.Db.Posts.Add(post);
        await scope.Db.SaveChangesAsync();
        return post.Id;
    }

    private sealed class CallCounts
    {
        public int Enablement { get; set; }

        public int Resolver { get; set; }

        public void Reset() => (Enablement, Resolver) = (0, 0);
    }

    private sealed class CountingEnablement(CallCounts counts) : IChannelEnablement
    {
        public Task<bool> IsEnabledAsync(string channelId, CancellationToken cancellationToken = default)
        {
            counts.Enablement++;
            return Task.FromResult(true);
        }
    }

    private sealed class CountingResolver(CallCounts counts) : IInSimLinkResolver
    {
        public Task<LinkPreviewDto?> ResolveAsync(string path, CancellationToken cancellationToken = default)
        {
            counts.Resolver++;
            return Task.FromResult<LinkPreviewDto?>(null);
        }
    }

    private sealed class ThrowingReader : IPostLinkPreviewReader
    {
        public Task<IReadOnlyDictionary<Guid, ParticipantLinkPreviewDto>> GetForPostsAsync(
            IReadOnlyCollection<Guid> postIds, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("reader down");

        public Task<ParticipantLinkPreviewDto?> GetForContentAsync(Guid contentItemId, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("reader down");
    }
}
