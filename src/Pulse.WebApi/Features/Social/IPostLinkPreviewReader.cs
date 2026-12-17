namespace Pulse.WebApi.Features.Social;

/// <summary>
/// Reads the in-sim link card for posts that share a content item (channels-foundation story 18, Gate-1 M-2). Social owns
/// the seam; the Channels slice implements it, so Social never depends on the content model. Optional everywhere: without
/// an implementation no post carries a card.
/// </summary>
/// <remarks>
/// An implementation reads only inside the resolved exercise (<c>IExerciseContext</c>, COR-001) and returns a card only
/// while the shared item is published on an enabled channel. A card points only at the item's participant permalink.
/// </remarks>
public interface IPostLinkPreviewReader
{
    /// <summary>The cards for the given posts, keyed by post id. A post with no live shared item has no entry.</summary>
    /// <param name="postIds">The posts being projected (already in the resolved exercise).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The cards found, keyed by post id.</returns>
    Task<IReadOnlyDictionary<Guid, ParticipantLinkPreviewDto>> GetForPostsAsync(
        IReadOnlyCollection<Guid> postIds, CancellationToken cancellationToken = default);

    /// <summary>The card for one shared content item, or <c>null</c> when it is not live in the resolved exercise.</summary>
    /// <param name="contentItemId">The shared content item.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The card, or <c>null</c>.</returns>
    Task<ParticipantLinkPreviewDto?> GetForContentAsync(Guid contentItemId, CancellationToken cancellationToken = default);
}
