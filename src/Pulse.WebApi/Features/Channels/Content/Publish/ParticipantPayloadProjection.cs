namespace Pulse.WebApi.Features.Channels.Content.Publish;

using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;

/// <summary>
/// The ONE rule for the <c>payload</c> a participant shape carries (XC-002): the stored payload reaches a participant only
/// through its kind's <see cref="IContentKindDescriptor.ProjectPayload"/>. Shared by <see cref="ContentProjector"/> (the
/// <c>ContentPublished</c> / <c>ContentRevised</c> frames) and the read path's <c>ParticipantContentProjector</c> (the
/// permalink read and the list rows), so every participant <c>payload</c> is the same value.
/// </summary>
/// <remarks>
/// <para>
/// <b>Fail closed.</b> A kind with no registered descriptor projects to <c>{}</c>, never the raw stored payload. A stored
/// payload that is not a JSON object (or not JSON) is read as <c>{}</c> before projection. A descriptor whose
/// <c>ProjectPayload</c> throws also yields <c>{}</c> (logged as a warning with the item id and kind, never the payload),
/// so one bad item cannot fail a whole list page or drop a post-commit frame. Cancellation and out-of-memory still propagate.
/// Descriptor implementations must keep payload values out of their exception messages: the exception is logged.
/// </para>
/// <para>
/// <b>One instance per call.</b> Every call parses the stored JSON afresh and deep-clones the descriptor's result, so each
/// DTO gets its own <see cref="JsonObject"/> (a <see cref="JsonNode"/> can have only one parent). In memory only: no
/// database read.
/// </para>
/// </remarks>
public static partial class ParticipantPayloadProjection
{
    /// <summary>Projects <paramref name="item"/>'s stored payload to its participant-safe form.</summary>
    /// <param name="descriptors">The registered content kinds.</param>
    /// <param name="item">The item (its <c>Kind</c>, <c>ChannelId</c> and <c>PayloadJson</c> are read).</param>
    /// <param name="logger">Where a throwing descriptor is reported; optional.</param>
    /// <returns>A new, participant-safe object; <c>{}</c> when the kind has no descriptor or its projection throws.</returns>
    public static JsonObject Project(IEnumerable<IContentKindDescriptor> descriptors, ContentItem item, ILogger? logger = null)
    {
        ArgumentNullException.ThrowIfNull(descriptors);
        ArgumentNullException.ThrowIfNull(item);

        var descriptor = descriptors.FirstOrDefault(d =>
            string.Equals(d.Kind, item.Kind, StringComparison.Ordinal)
            && string.Equals(d.ChannelId, item.ChannelId, StringComparison.Ordinal));
        if (descriptor is null)
        {
            return [];
        }

        JsonObject stored;
        try
        {
            stored = JsonNode.Parse(item.PayloadJson) as JsonObject ?? [];
        }
        catch (System.Text.Json.JsonException)
        {
            stored = [];
        }

        try
        {
            // Deep-clone the projection: a descriptor returning (part of) its input must not tie the DTO to a parsed tree
            // anything else holds.
            return descriptor.ProjectPayload(stored).DeepClone() as JsonObject ?? [];
        }
#pragma warning disable CA1031 // Any projection fault but cancellation/OOM fails closed to {} (the DocumentReadService pattern).
        catch (Exception ex) when (ex is not OperationCanceledException and not OutOfMemoryException)
#pragma warning restore CA1031
        {
            // Any other projection fault fails closed to {}: never the stored payload, never a failed page. The exception
            // is logged, so a descriptor's exceptions must NOT embed payload values in their message (XC-002: the log is
            // not a participant surface, but staff-only payload content does not belong in it either).
            if (logger is not null)
            {
                LogProjectionFailed(logger, ex, item.Id, item.Kind);
            }

            return [];
        }
    }

    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "The payload projection of content item {ItemId} (kind {Kind}) threw; it projects to an empty payload.")]
    private static partial void LogProjectionFailed(ILogger logger, Exception exception, Guid itemId, string kind);
}
