namespace Pulse.WebApi.Features.Channels.Social;

using Pulse.WebApi.Features.Social.Moderation;

/// <summary>
/// The paired post lifecycle's single takedown call (channels-foundation story 18, Gate-1 decision 1). Production is
/// <see cref="ModerationPairedPostTakedown"/>, which IS Social's <see cref="PostTakedownService"/>; the seam exists so the
/// observer's rules can be exercised Docker-free (the takedown's atomic update needs a relational store). The
/// composition-root test pins that the real host resolves the moderation takedown, never a substitute.
/// </summary>
public interface IPairedPostTakedown
{
    /// <summary>Takes one post down in the resolved exercise, through Social's takedown path.</summary>
    /// <param name="postId">The paired post.</param>
    /// <param name="staffUserId">
    /// The staff user of the session that made the change, recorded as the person who took the post down (the
    /// takedown's <c>post_taken_down</c> event and log line). <c>null</c> when no staff session made it; never the item's
    /// publisher or other provenance.
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The takedown's outcome.</returns>
    Task<PostTakedownResult> TakeDownAsync(Guid postId, Guid? staffUserId, CancellationToken cancellationToken = default);
}

/// <summary>
/// The production <see cref="IPairedPostTakedown"/>: Social's own takedown (XC-010 soft delete in scenario time, the
/// participant <c>PostRemoved</c> push, idempotent under a race), always with the <c>other</c> category.
/// </summary>
public sealed class ModerationPairedPostTakedown : IPairedPostTakedown
{
    private readonly PostTakedownService _takedown;

    /// <summary>Creates the adapter over Social's takedown.</summary>
    /// <param name="takedown">Social's takedown service.</param>
    public ModerationPairedPostTakedown(PostTakedownService takedown)
    {
        ArgumentNullException.ThrowIfNull(takedown);
        _takedown = takedown;
    }

    /// <inheritdoc />
    public Task<PostTakedownResult> TakeDownAsync(Guid postId, Guid? staffUserId, CancellationToken cancellationToken = default) =>
        _takedown.TakeDownAsync(postId, TakedownCategories.Other, staffUserId, cancellationToken);
}
