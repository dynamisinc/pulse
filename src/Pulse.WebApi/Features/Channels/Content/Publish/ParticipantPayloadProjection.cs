namespace Pulse.WebApi.Features.Channels.Content.Publish;

using System.Text.Json.Nodes;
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
/// payload that is not a JSON object (or not JSON) is read as <c>{}</c> before projection.
/// </para>
/// <para>
/// <b>One instance per call.</b> Every call parses the stored JSON afresh and deep-clones the descriptor's result, so each
/// DTO gets its own <see cref="JsonObject"/> (a <see cref="JsonNode"/> can have only one parent). In memory only: no
/// database read.
/// </para>
/// </remarks>
public static class ParticipantPayloadProjection
{
    /// <summary>Projects <paramref name="item"/>'s stored payload to its participant-safe form.</summary>
    /// <param name="descriptors">The registered content kinds.</param>
    /// <param name="item">The item (its <c>Kind</c>, <c>ChannelId</c> and <c>PayloadJson</c> are read).</param>
    /// <returns>A new, participant-safe object; <c>{}</c> when the kind has no descriptor.</returns>
    public static JsonObject Project(IEnumerable<IContentKindDescriptor> descriptors, ContentItem item)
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

        // Deep-clone the projection: a descriptor returning (part of) its input must not tie the DTO to a parsed tree
        // anything else holds.
        return descriptor.ProjectPayload(stored).DeepClone() as JsonObject ?? [];
    }
}
