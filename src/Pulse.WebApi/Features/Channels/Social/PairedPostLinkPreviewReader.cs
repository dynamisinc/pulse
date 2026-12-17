namespace Pulse.WebApi.Features.Channels.Social;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Social;

/// <summary>
/// The Channels side of Social's <see cref="IPostLinkPreviewReader"/> (channels-foundation story 18, Gate-1 M-2): the link
/// card of a post that shares an in-sim content item. A paired post is found through the item's
/// <c>ContentItem.PairedPostId</c>; a share being made right now is named by its content id. Either way the card comes from
/// story 06's <see cref="IInSimLinkResolver"/>, so it carries exactly what the participant link preview does.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-001).</b> The exercise comes only from <see cref="IExerciseContext"/>; an unresolved scope reads
/// nothing. Every read goes through the central exercise filter and restates <c>ExerciseId == scope</c>, so another
/// exercise's item never yields a card.
/// </para>
/// <para>
/// <b>Live items only.</b> The resolver answers only for a published item on an enabled channel, so a retracted, draft,
/// scheduled or deleted item gives no card. The card's one link is the item's participant permalink (XC-002: nothing
/// staff-only, no provenance).
/// </para>
/// </remarks>
public sealed class PairedPostLinkPreviewReader : IPostLinkPreviewReader
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IInSimLinkResolver _resolver;

    /// <summary>Creates the reader over the scoped context and story 06's resolver.</summary>
    /// <param name="dbContext">The request-scoped context (central exercise filter).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only scope source.</param>
    /// <param name="resolver">Story 06's in-sim link resolver (published, enabled channel, scoped).</param>
    public PairedPostLinkPreviewReader(PulseDbContext dbContext, IExerciseContext exerciseContext, IInSimLinkResolver resolver)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(resolver);
        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _resolver = resolver;
    }

    /// <inheritdoc />
    public async Task<IReadOnlyDictionary<Guid, ParticipantLinkPreviewDto>> GetForPostsAsync(
        IReadOnlyCollection<Guid> postIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(postIds);

        var cards = new Dictionary<Guid, ParticipantLinkPreviewDto>();
        if (postIds.Count == 0 || Scope() is not { } exerciseId)
        {
            return cards;
        }

        var ids = postIds.Distinct().Select(id => (Guid?)id).ToArray();
        var shared = await (
                from item in _dbContext.ContentItems.AsNoTracking()
                join outlet in _dbContext.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
                where item.ExerciseId == exerciseId
                    && outlet.ExerciseId == exerciseId
                    && item.PairedPostId != null
                    && ids.Contains(item.PairedPostId)
                    && item.Status == ChannelVocabulary.StatusPublished
                select new { PostId = item.PairedPostId!.Value, item.ChannelId, OutletSlug = outlet.Slug, item.Slug })
            .ToListAsync(cancellationToken);

        foreach (var row in shared)
        {
            if (await ResolveAsync(row.ChannelId, row.OutletSlug, row.Slug, cancellationToken) is { } card)
            {
                cards[row.PostId] = card;
            }
        }

        return cards;
    }

    /// <inheritdoc />
    public async Task<ParticipantLinkPreviewDto?> GetForContentAsync(Guid contentItemId, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId)
        {
            return null;
        }

        var row = await (
                from item in _dbContext.ContentItems.AsNoTracking()
                join outlet in _dbContext.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
                where item.Id == contentItemId && item.ExerciseId == exerciseId && outlet.ExerciseId == exerciseId
                select new { item.ChannelId, OutletSlug = outlet.Slug, item.Slug })
            .FirstOrDefaultAsync(cancellationToken);

        return row is null ? null : await ResolveAsync(row.ChannelId, row.OutletSlug, row.Slug, cancellationToken);
    }

    /// <summary>
    /// The card for one permalink, through story 06's resolver (published, enabled channel, scoped), mapped to the
    /// participant post's card shape: headline, outlet name, hero image (a video's poster) and the permalink.
    /// </summary>
    private async Task<ParticipantLinkPreviewDto?> ResolveAsync(
        string channelId, string outletSlug, string contentSlug, CancellationToken cancellationToken)
    {
        var preview = await _resolver.ResolveAsync(ContentPermalinks.Build(channelId, outletSlug, contentSlug), cancellationToken);
        if (preview is null)
        {
            return null;
        }

        return new ParticipantLinkPreviewDto
        {
            Title = preview.Title,
            Domain = preview.SourceName,
            ImageUrl = preview.Image is null
                ? null
                : preview.Image.Kind == ChannelVocabulary.MediaKindImage ? preview.Image.Url : preview.Image.PosterUrl,
            Permalink = preview.Permalink,
        };
    }

    /// <summary>The resolved exercise, or <c>null</c> when it is unresolved (fail closed).</summary>
    private Guid? Scope() =>
        _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty ? scope : null;
}
