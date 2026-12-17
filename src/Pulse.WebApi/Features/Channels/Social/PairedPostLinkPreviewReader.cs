namespace Pulse.WebApi.Features.Channels.Social;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Social;

/// <summary>
/// The Channels side of Social's <see cref="IPostLinkPreviewReader"/> (channels-foundation story 18, Gate-1 M-2): the link
/// card of a post that shares an in-sim content item. A paired post is found through the item's
/// <c>ContentItem.PairedPostId</c>; a share being made right now is named by its content id. Either way the card is story
/// 06's: the single share goes through <see cref="IInSimLinkResolver"/>, and a page of posts applies the resolver's rules in
/// one batch (below), so both carry exactly what the participant link preview does.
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
/// <para>
/// <b>Batched for bursts (Gate-1 M-1, NFR-002).</b> A feed page with many paired posts costs one item-and-outlet query, one
/// enablement check per distinct channel, and one media load, never a resolver round trip per post. The batch applies the
/// resolver's own rules: a content channel that is enabled, an enabled outlet on the item's channel, a published item with
/// a publish instant. (They are restated, not shared: the resolver's lookup also admits retracted items for tombstones.)
/// </para>
/// </remarks>
public sealed class PairedPostLinkPreviewReader : IPostLinkPreviewReader
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IInSimLinkResolver _resolver;
    private readonly ParticipantContentProjector _projector;
    private readonly IChannelEnablement _enablement;

    /// <summary>Creates the reader over the scoped context and story 06's resolver, projector and channel enablement.</summary>
    /// <param name="dbContext">The request-scoped context (central exercise filter).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only scope source.</param>
    /// <param name="resolver">Story 06's in-sim link resolver (published, enabled channel, scoped), for one share.</param>
    /// <param name="projector">Story 06's participant projector (the card's shape), for a page in one batch.</param>
    /// <param name="enablement">The exercise's channel enablement (story 08).</param>
    public PairedPostLinkPreviewReader(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        IInSimLinkResolver resolver,
        ParticipantContentProjector projector,
        IChannelEnablement enablement)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(resolver);
        ArgumentNullException.ThrowIfNull(projector);
        ArgumentNullException.ThrowIfNull(enablement);
        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _resolver = resolver;
        _projector = projector;
        _enablement = enablement;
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
                    && outlet.Enabled
                    && outlet.ChannelId == item.ChannelId
                    && item.PairedPostId != null
                    && ids.Contains(item.PairedPostId)
                    && item.Status == ChannelVocabulary.StatusPublished
                    && item.PublishedScenarioTime != null
                select new { Item = item, Outlet = outlet })
            .ToListAsync(cancellationToken);
        if (shared.Count == 0)
        {
            return cards;
        }

        // One enablement check per distinct channel, not per post (M-1).
        var enabled = new Dictionary<string, bool>(StringComparer.Ordinal);
        var live = new List<(ContentItem Item, Outlet Outlet)>();
        foreach (var row in shared)
        {
            if (!ChannelVocabulary.ContentChannelIds.Contains(row.Item.ChannelId, StringComparer.Ordinal))
            {
                continue;
            }

            if (!enabled.TryGetValue(row.Item.ChannelId, out var isEnabled))
            {
                isEnabled = await _enablement.IsEnabledAsync(row.Item.ChannelId, cancellationToken);
                enabled[row.Item.ChannelId] = isEnabled;
            }

            if (isEnabled)
            {
                live.Add((row.Item, row.Outlet));
            }
        }

        var previews = await _projector.ToLinkPreviewsAsync(live, cancellationToken);
        foreach (var (item, _) in live)
        {
            if (previews.TryGetValue(item.Id, out var preview))
            {
                cards[item.PairedPostId!.Value] = ToCard(preview);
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
        return preview is null ? null : ToCard(preview);
    }

    /// <summary>Story 06's card mapped to the participant post's card shape.</summary>
    private static ParticipantLinkPreviewDto ToCard(LinkPreviewDto preview) =>
        new ParticipantLinkPreviewDto
        {
            Title = preview.Title,
            Domain = preview.SourceName,
            ImageUrl = preview.Image is null
                ? null
                : preview.Image.Kind == ChannelVocabulary.MediaKindImage ? preview.Image.Url : preview.Image.PosterUrl,
            Permalink = preview.Permalink,
        };

    /// <summary>The resolved exercise, or <c>null</c> when it is unresolved (fail closed).</summary>
    private Guid? Scope() =>
        _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty ? scope : null;
}
