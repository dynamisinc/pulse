namespace Pulse.WebApi.Features.Portal.Seed;

using System.Text.Json.Serialization;

/// <summary>
/// The <c>POST /api/portal/filler/seed</c> 200 body (exercise-portal story 21, staff world): how many pack articles this
/// call created and skipped, and how the created ones split between published now and scheduled.
/// <see cref="Published"/> + <see cref="Scheduled"/> = <see cref="Created"/>; a repeat call is <c>created: 0</c>.
/// </summary>
public sealed class FillerSeedResponse
{
    /// <summary>Pack articles this call created.</summary>
    [JsonPropertyName("created")]
    public required int Created { get; init; }

    /// <summary>Pack articles already in the exercise (live, edited, retracted or deleted), left untouched.</summary>
    [JsonPropertyName("skipped")]
    public required int Skipped { get; init; }

    /// <summary>Created articles published now.</summary>
    [JsonPropertyName("published")]
    public required int Published { get; init; }

    /// <summary>Created articles scheduled for a later scenario time.</summary>
    [JsonPropertyName("scheduled")]
    public required int Scheduled { get; init; }
}

/// <summary>How a seed call ended. Server-internal; the endpoint maps it to a status code.</summary>
public enum FillerSeedOutcome
{
    /// <summary>The seed ran (possibly creating nothing): 200.</summary>
    Ok,

    /// <summary>No exercise scope or no staff caller: 401.</summary>
    Unauthorized,

    /// <summary>The exercise has no news outlet to file the articles under: 409.</summary>
    NoNewsOutlet,

    /// <summary>The funnel refused a pack article; articles created before it are kept: 500.</summary>
    Failed,
}

/// <summary>The result of <see cref="FillerSeedService.SeedAsync"/>.</summary>
public sealed record FillerSeedResult
{
    /// <summary>The outcome.</summary>
    public required FillerSeedOutcome Outcome { get; init; }

    /// <summary>The counts (on <see cref="FillerSeedOutcome.Ok"/>).</summary>
    public FillerSeedResponse? Value { get; init; }

    /// <summary>The readable reason (on a refusal or failure).</summary>
    public string? Detail { get; init; }
}
