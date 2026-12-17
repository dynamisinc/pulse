namespace Pulse.WebApi.Features.Channels.Social;

using Pulse.WebApi.Features.Social;

/// <summary>
/// The paired poster's single publish call (channels-foundation story 18). Production is
/// <see cref="FunnelPairedPostPublisher"/>, which IS <see cref="PostIngestService"/>'s share overload; the seam exists so
/// the "the post funnel refused this post" path can be exercised (the <c>IInjectPostPublisher</c> pattern). The
/// composition-root test pins that the real host resolves the funnel publisher, never a substitute.
/// </summary>
public interface IPairedPostPublisher
{
    /// <summary>Publishes one paired post through the ingest funnel.</summary>
    /// <param name="request">The funnel input (text with the permalink, scenario time, time zone, inject id).</param>
    /// <param name="attribution">The trusted, server-stated attribution (the outlet's persona and the publish call's human).</param>
    /// <param name="share">The shared content item (the post event's <c>payload.sharedContentId</c> and the <c>content_share</c> event).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The funnel's result.</returns>
    Task<PostIngestResult> PublishAsync(
        CreatePostRequest request,
        PostAttribution attribution,
        SharedContentReference share,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// The production <see cref="IPairedPostPublisher"/>: a direct, in-process call to the ONE post ingest funnel, so a paired
/// post is sanitized, stamped, persisted with its own telemetry, broadcast participant-safe and seen by the post observers
/// exactly like a live persona post. Scoped, sharing the request's <c>PulseDbContext</c> unit of work.
/// </summary>
public sealed class FunnelPairedPostPublisher : IPairedPostPublisher
{
    private readonly PostIngestService _ingest;

    /// <summary>Creates the publisher over the funnel.</summary>
    /// <param name="ingest">The ingest funnel.</param>
    public FunnelPairedPostPublisher(PostIngestService ingest)
    {
        ArgumentNullException.ThrowIfNull(ingest);
        _ingest = ingest;
    }

    /// <inheritdoc />
    public Task<PostIngestResult> PublishAsync(
        CreatePostRequest request,
        PostAttribution attribution,
        SharedContentReference share,
        CancellationToken cancellationToken = default) =>
        _ingest.IngestAsync(request, attribution, share, cancellationToken);
}
