namespace Pulse.WebApi.Features.ExerciseConfiguration.Branding;

using System.Text.Json.Serialization;

/// <summary>
/// <c>GET /api/auth/participant/branding</c> response (pre-auth): how the host's exercise dresses its participant sign-in
/// pages. Every field is <c>null</c> when a planner has not set it, and the page then keeps its standard look.
/// </summary>
/// <remarks>
/// Only values a participant sees anyway once signed in. Never the internal exercise name, an id, or the logo's file name
/// (XC-002): anyone can read this.
/// </remarks>
public sealed class SignInBrandingDto
{
    /// <summary>The participant-visible brand name.</summary>
    [JsonPropertyName("name")]
    public string? Name { get; init; }

    /// <summary>A read URL for the logo, and only the logo.</summary>
    [JsonPropertyName("logoUrl")]
    public string? LogoUrl { get; init; }

    /// <summary>The brand primary color, CSS hex.</summary>
    [JsonPropertyName("primary")]
    public string? Primary { get; init; }

    /// <summary>The brand accent color, CSS hex.</summary>
    [JsonPropertyName("accent")]
    public string? Accent { get; init; }

    /// <summary>The brand surface color, CSS hex.</summary>
    [JsonPropertyName("surface")]
    public string? Surface { get; init; }
}
