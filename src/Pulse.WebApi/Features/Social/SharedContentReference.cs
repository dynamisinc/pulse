namespace Pulse.WebApi.Features.Social;

/// <summary>
/// The published channel content item a post shares (channels-foundation story 18, FC-6): stated by a trusted in-process
/// caller and handed to <see cref="PostIngestService"/>, which then writes the post's <c>payload.sharedContentId</c> and ONE
/// <c>content_share</c> event in the post's own unit of work. It is never read from a request body: no HTTP field carries it.
/// </summary>
public sealed record SharedContentReference
{
    /// <summary>The FC-6 event type of a share (the server constant is <c>ChannelTelemetryEventTypes.ContentShare</c>).</summary>
    public const string ShareEventType = "content_share";

    /// <summary>The FC-6 target entity type of a share (the content item, as for <c>article_view</c>).</summary>
    public const string ShareTargetEntityType = "content_item";

    /// <summary>The shared content item. It must exist in the resolved exercise (COR-001).</summary>
    public required Guid ContentItemId { get; init; }

    /// <summary>The content item's channel (<c>news</c> / <c>press</c> / <c>weather</c>): the share event's <c>channel</c>.</summary>
    public required string ChannelId { get; init; }
}
