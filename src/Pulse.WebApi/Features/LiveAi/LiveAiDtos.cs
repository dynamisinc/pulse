namespace Pulse.WebApi.Features.LiveAi;

using System.Text.Json.Serialization;

/// <summary><c>GET/PUT /api/org/live-ai</c> response: the caller's own organization's switch. Staff world (XC-002).</summary>
public sealed class OrgLiveAiDto
{
    /// <summary>Whether the organization allows live AI in its exercises.</summary>
    [JsonPropertyName("enabled")]
    public required bool Enabled { get; init; }

    /// <summary>Whether this deployment has a live AI provider at all; while <c>false</c> the switch has no effect yet.</summary>
    [JsonPropertyName("available")]
    public required bool Available { get; init; }
}

/// <summary><c>GET/PUT /api/staff/live-ai</c> response: the server-resolved exercise's switch. Staff world (XC-002).</summary>
public sealed class ExerciseLiveAiDto
{
    /// <summary>The server-resolved exercise's id (echo only, never an input).</summary>
    [JsonPropertyName("exerciseId")]
    public required string ExerciseId { get; init; }

    /// <summary>This exercise's own switch.</summary>
    [JsonPropertyName("enabled")]
    public required bool Enabled { get; init; }

    /// <summary>Its organization's switch, which wins when off. Named without the tenant word: no DTO puts one on the wire.</summary>
    [JsonPropertyName("allowedByOwner")]
    public required bool AllowedByOwner { get; init; }

    /// <summary>Whether this deployment has a live AI provider at all.</summary>
    [JsonPropertyName("available")]
    public required bool Available { get; init; }

    /// <summary>The answer: whether this exercise can use live AI right now (all three of the above).</summary>
    [JsonPropertyName("effective")]
    public required bool Effective { get; init; }
}

/// <summary>The body of both PUTs. It names no organization or exercise: the target is always server-resolved.</summary>
public sealed class UpdateLiveAiRequest
{
    /// <summary>The value to store. Required: absent is a 400, never an implied <c>false</c>.</summary>
    [JsonPropertyName("enabled")]
    public bool? Enabled { get; init; }
}
