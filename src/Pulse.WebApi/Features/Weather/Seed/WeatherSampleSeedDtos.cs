namespace Pulse.WebApi.Features.Weather.Seed;

using System.Text.Json.Serialization;

/// <summary>
/// The body of <c>POST /api/weather/seed-sample-timeline</c> (weather-source story 15). Optional as a whole and in every field,
/// so an empty body seeds from the exercise's scenario now. It carries no exercise and no acting human: both come from the
/// staff session.
/// </summary>
public sealed record WeatherSampleSeedRequest
{
    /// <summary>StartEx for the script, an ISO-8601 scenario instant with an offset; null = the exercise's scenario now.</summary>
    [JsonPropertyName("startScenarioTime")]
    public string? StartScenarioTime { get; init; }
}

/// <summary>The seed's staff-only answer: what it created or found, and what the planner still has to do.</summary>
public sealed record WeatherSampleSeedDto
{
    /// <summary>The StartEx instant the script was laid out from (scenario time, round-trip ISO).</summary>
    [JsonPropertyName("startScenarioTime")]
    public required string StartScenarioTime { get; init; }

    /// <summary>The zone the created items name, or null when nothing needed creating.</summary>
    [JsonPropertyName("zone")]
    public required WeatherSampleSeedZoneDto? Zone { get; init; }

    /// <summary>The three script items, in script order (forecast, watch, warning).</summary>
    [JsonPropertyName("items")]
    public required IReadOnlyList<WeatherSampleSeedItemDto> Items { get; init; }

    /// <summary>How many items this call created (0 on a repeat run).</summary>
    [JsonPropertyName("createdCount")]
    public required int CreatedCount { get; init; }

    /// <summary>Readable notes for the planner (the empty imagery slot, an unpaired outlet).</summary>
    [JsonPropertyName("notes")]
    public required IReadOnlyList<string> Notes { get; init; }
}

/// <summary>The zone the seed used.</summary>
public sealed record WeatherSampleSeedZoneDto
{
    /// <summary>The zone slug.</summary>
    [JsonPropertyName("slug")]
    public required string Slug { get; init; }

    /// <summary>The zone name.</summary>
    [JsonPropertyName("name")]
    public required string Name { get; init; }

    /// <summary>Whether this call created it (the exercise had no zone).</summary>
    [JsonPropertyName("created")]
    public required bool Created { get; init; }
}

/// <summary>One script item.</summary>
public sealed record WeatherSampleSeedItemDto
{
    /// <summary>The script step: <c>forecast</c>, <c>watch</c> or <c>warning</c>.</summary>
    [JsonPropertyName("step")]
    public required string Step { get; init; }

    /// <summary>The content item id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The idempotency key (<c>ExternalRef</c> under <c>ExternalSource: pulse-sample</c>).</summary>
    [JsonPropertyName("externalRef")]
    public required string ExternalRef { get; init; }

    /// <summary>The content kind.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The item's status now (<c>scheduled</c> when created here).</summary>
    [JsonPropertyName("status")]
    public required string Status { get; init; }

    /// <summary>The scheduled scenario instant, or null when the item is not scheduled.</summary>
    [JsonPropertyName("scheduledScenarioTime")]
    public required string? ScheduledScenarioTime { get; init; }

    /// <summary>Whether this call created it (false = an earlier run did; nothing was changed).</summary>
    [JsonPropertyName("created")]
    public required bool Created { get; init; }

    /// <summary>Whether the existing item has been deleted since (it is left deleted).</summary>
    [JsonPropertyName("deleted")]
    public required bool Deleted { get; init; }
}
