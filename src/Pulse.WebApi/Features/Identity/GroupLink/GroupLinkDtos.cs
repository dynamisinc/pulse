namespace Pulse.WebApi.Features.Identity.GroupLink;

using System.Text.Json.Serialization;

/// <summary>The body of every <c>/api/staff/group-link</c> answer. Holds a bearer credential: always <c>no-store</c>.</summary>
public sealed class GroupLinkStatusDto
{
    /// <summary>Whether this server allows group links at all (<c>Authentication:EasyLogin:GroupLinkEnabled</c>).</summary>
    [JsonPropertyName("enabled")]
    public required bool Enabled { get; init; }

    /// <summary>Whether a link address can be built (<c>Authentication:FrontendBaseUrl</c>).</summary>
    [JsonPropertyName("joinLinksAvailable")]
    public required bool JoinLinksAvailable { get; init; }

    /// <summary>
    /// Why the exercise itself admits no guest now, whatever the link says: <c>notOpenYet</c> (not staged) or
    /// <c>ended</c>. Omitted when it admits them.
    /// </summary>
    [JsonPropertyName("exerciseBlock")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExerciseBlock { get; init; }

    /// <summary>The link; omitted until staff create one.</summary>
    [JsonPropertyName("link")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public GroupLinkDto? Link { get; init; }
}

/// <summary>The exercise's group link, as staff see it.</summary>
public sealed class GroupLinkDto
{
    /// <summary><c>open</c>, <c>closed</c> or <c>expired</c>. A full link is <c>open</c>: the counts say so.</summary>
    [JsonPropertyName("state")]
    public required string State { get; init; }

    /// <summary>The address to share. Omitted when it cannot be built or the stored copy cannot be read.</summary>
    [JsonPropertyName("joinUrl")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? JoinUrl { get; init; }

    /// <summary>The QR code for <see cref="JoinUrl"/>, as an SVG data URI.</summary>
    [JsonPropertyName("qrSvgDataUri")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? QrSvgDataUri { get; init; }

    /// <summary>True when the stored copy cannot be read (a lost key ring): replace the link.</summary>
    [JsonPropertyName("needsReplace")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? NeedsReplace { get; init; }

    /// <summary>How many guests have joined.</summary>
    [JsonPropertyName("joinedCount")]
    public required int JoinedCount { get; init; }

    /// <summary>The most guests admitted.</summary>
    [JsonPropertyName("maxGuests")]
    public required int MaxGuests { get; init; }

    /// <summary>When the current link was made.</summary>
    [JsonPropertyName("issuedAt")]
    public required string IssuedAt { get; init; }

    /// <summary>When it stops admitting guests.</summary>
    [JsonPropertyName("expiresAt")]
    public required string ExpiresAt { get; init; }
}

/// <summary>The <c>PUT /api/staff/group-link</c> body: either or both.</summary>
public sealed class GroupLinkUpdateBody
{
    /// <summary><c>false</c> closes the link to new guests, <c>true</c> opens it again.</summary>
    [JsonPropertyName("open")]
    public bool? Open { get; init; }

    /// <summary>The new limit, 1 to 200.</summary>
    [JsonPropertyName("maxGuests")]
    public int? MaxGuests { get; init; }
}

/// <summary>The <c>POST /api/auth/guest</c> body.</summary>
public sealed class GuestJoinRequestBody
{
    /// <summary>The raw token from the SPA's <c>/join/guest/:token</c> route. Never logged.</summary>
    [JsonPropertyName("token")]
    public string? Token { get; init; }

    /// <summary>The name the guest typed.</summary>
    [JsonPropertyName("displayName")]
    public string? DisplayName { get; init; }

    /// <summary>
    /// A random value the browser keeps until it is signed in, so repeating a request whose answer was lost returns
    /// the same account. Optional; a secret for as long as it can be replayed. Never logged.
    /// </summary>
    [JsonPropertyName("joinKey")]
    public string? JoinKey { get; init; }
}
