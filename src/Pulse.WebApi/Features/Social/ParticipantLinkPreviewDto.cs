namespace Pulse.WebApi.Features.Social;

using System.Text.Json.Serialization;

/// <summary>
/// The in-sim link card on a participant post (channels-foundation story 18, Gate-1 M-2): the server-side mirror of the
/// frontend <c>PostLinkPreview</c> (<c>features/social/types/post.ts</c>). Participant-safe by construction: the shared
/// item's headline, the outlet's in-fiction name, its hero image URL and its participant permalink. Nothing staff-only.
/// </summary>
public sealed class ParticipantLinkPreviewDto
{
    /// <summary>The shared item's headline.</summary>
    [JsonPropertyName("title")]
    public required string Title { get; init; }

    /// <summary>The outlet's in-fiction name (the card's readable source line). Never a real external domain.</summary>
    [JsonPropertyName("domain")]
    public required string Domain { get; init; }

    /// <summary>The shared item's hero image URL, when it has one; OMITTED from the wire otherwise.</summary>
    [JsonPropertyName("imageUrl")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ImageUrl { get; init; }

    /// <summary>The shared item's participant permalink (<c>/{channel}/{outletSlug}/{contentSlug}</c>), the card's one link.</summary>
    [JsonPropertyName("permalink")]
    public required string Permalink { get; init; }
}
