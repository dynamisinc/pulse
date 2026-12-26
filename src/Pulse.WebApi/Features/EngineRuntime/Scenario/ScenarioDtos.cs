namespace Pulse.WebApi.Features.EngineRuntime.Scenario;

using System.Text.Json.Serialization;

/// <summary>An exercise's AI scenario as staff see it (<c>/api/staff/scenario</c>).</summary>
public sealed class ScenarioDto
{
    /// <summary>The exercise.</summary>
    [JsonPropertyName("exerciseId")]
    public required string ExerciseId { get; init; }

    /// <summary>Whether a scenario is stored. When not, the text fields are empty and the numbers are the defaults.</summary>
    [JsonPropertyName("saved")]
    public required bool Saved { get; init; }

    /// <summary>Whether the stored scenario is the built-in starter story rather than one staff typed.</summary>
    [JsonPropertyName("isStarter")]
    public required bool IsStarter { get; init; }

    /// <summary>What is happening.</summary>
    [JsonPropertyName("situation")]
    public required string Situation { get; init; }

    /// <summary>What the public is worried about.</summary>
    [JsonPropertyName("concern")]
    public required string Concern { get; init; }

    /// <summary>What officials are expected to say.</summary>
    [JsonPropertyName("expectation")]
    public required string Expectation { get; init; }

    /// <summary>The story's hashtag with its leading <c>#</c>, or null.</summary>
    [JsonPropertyName("hashtag")]
    public string? Hashtag { get; init; }

    /// <summary>Scenario minutes officials have before the public reacts to silence.</summary>
    [JsonPropertyName("responseWindowMinutes")]
    public required int ResponseWindowMinutes { get; init; }

    /// <summary>How fast worry grows: <c>slow</c>, <c>standard</c> or <c>fast</c>.</summary>
    [JsonPropertyName("pace")]
    public required string Pace { get; init; }

    /// <summary>Whether the AI is playing the story now.</summary>
    [JsonPropertyName("running")]
    public required bool Running { get; init; }

    /// <summary>
    /// Whether a running story writes nothing right now: the exercise or the engine is paused, or the kill switch stopped it.
    /// </summary>
    [JsonPropertyName("held")]
    public required bool Held { get; init; }

    /// <summary>Whether the exercise is in a state where the story can run (live or paused).</summary>
    [JsonPropertyName("exerciseLive")]
    public required bool ExerciseLive { get; init; }

    /// <summary>How many personas the AI may post as.</summary>
    [JsonPropertyName("castCount")]
    public required int CastCount { get; init; }

    /// <summary>When the text was last saved (server wall clock); null when nothing is stored.</summary>
    [JsonPropertyName("updatedAt")]
    public DateTimeOffset? UpdatedAt { get; init; }
}

/// <summary>The body of <c>PUT /api/staff/scenario</c>. The exercise is never named here (COR-001).</summary>
public sealed class UpdateScenarioRequest
{
    /// <summary>What is happening. Required.</summary>
    [JsonPropertyName("situation")]
    public string? Situation { get; init; }

    /// <summary>What the public is worried about. Required.</summary>
    [JsonPropertyName("concern")]
    public string? Concern { get; init; }

    /// <summary>What officials are expected to say. Required.</summary>
    [JsonPropertyName("expectation")]
    public string? Expectation { get; init; }

    /// <summary>An optional hashtag, with or without the <c>#</c>.</summary>
    [JsonPropertyName("hashtag")]
    public string? Hashtag { get; init; }

    /// <summary>1 to 180 scenario minutes; the default when absent.</summary>
    [JsonPropertyName("responseWindowMinutes")]
    public int? ResponseWindowMinutes { get; init; }

    /// <summary><c>slow</c>, <c>standard</c> or <c>fast</c>; <c>standard</c> when absent.</summary>
    [JsonPropertyName("pace")]
    public string? Pace { get; init; }
}
