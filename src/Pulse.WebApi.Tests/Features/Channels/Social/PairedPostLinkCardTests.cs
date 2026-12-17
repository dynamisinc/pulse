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

    private sealed class ThrowingReader : IPostLinkPreviewReader
    {
        public Task<IReadOnlyDictionary<Guid, ParticipantLinkPreviewDto>> GetForPostsAsync(
            IReadOnlyCollection<Guid> postIds, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("reader down");

        public Task<ParticipantLinkPreviewDto?> GetForContentAsync(Guid contentItemId, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("reader down");
    }
}
