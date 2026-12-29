namespace Pulse.WebApi.Features.ReadyScenarios;

using System.Text.Json.Serialization;

/// <summary><c>GET /api/staff/ready-scenarios</c>: the scenarios, and which one this exercise already holds.</summary>
public sealed class ReadyScenarioListDto
{
    /// <summary>Whether the exercise is still being set up, so a scenario can be loaded.</summary>
    [JsonPropertyName("canLoad")]
    public required bool CanLoad { get; init; }

    /// <summary>The key of the scenario already in this exercise, or null.</summary>
    [JsonPropertyName("loadedKey")]
    public string? LoadedKey { get; init; }

    /// <summary>The scenarios.</summary>
    [JsonPropertyName("scenarios")]
    public required IReadOnlyList<ReadyScenarioDto> Scenarios { get; init; }
}

/// <summary>One scenario as the planner sees it.</summary>
public sealed class ReadyScenarioDto
{
    /// <summary>The key shared with Cadence.</summary>
    [JsonPropertyName("key")]
    public required string Key { get; init; }

    /// <summary>The display name.</summary>
    [JsonPropertyName("name")]
    public required string Name { get; init; }

    /// <summary>The kind of incident.</summary>
    [JsonPropertyName("theme")]
    public required string Theme { get; init; }

    /// <summary>The fictional place.</summary>
    [JsonPropertyName("place")]
    public required string Place { get; init; }

    /// <summary>One or two sentences.</summary>
    [JsonPropertyName("summary")]
    public required string Summary { get; init; }

    /// <summary>How many accounts it adds.</summary>
    [JsonPropertyName("personaCount")]
    public required int PersonaCount { get; init; }

    /// <summary>How many opening posts it adds.</summary>
    [JsonPropertyName("postCount")]
    public required int PostCount { get; init; }

    /// <summary>How many news stories it publishes.</summary>
    [JsonPropertyName("publishedStoryCount")]
    public required int PublishedStoryCount { get; init; }

    /// <summary>The headlines it leaves as drafts for staff to publish.</summary>
    [JsonPropertyName("draftHeadlines")]
    public required IReadOnlyList<string> DraftHeadlines { get; init; }
}

/// <summary><c>POST /api/staff/ready-scenarios/{key}/load</c>: what this call added. A second call adds nothing.</summary>
public sealed class ReadyScenarioLoadedDto
{
    /// <summary>The scenario.</summary>
    [JsonPropertyName("key")]
    public required string Key { get; init; }

    /// <summary>Accounts added.</summary>
    [JsonPropertyName("personasAdded")]
    public required int PersonasAdded { get; init; }

    /// <summary>Accounts whose handle was already in the exercise; they were left as they are.</summary>
    [JsonPropertyName("personasKept")]
    public required int PersonasKept { get; init; }

    /// <summary>Opening posts added.</summary>
    [JsonPropertyName("postsAdded")]
    public required int PostsAdded { get; init; }

    /// <summary>News stories published.</summary>
    [JsonPropertyName("storiesPublished")]
    public required int StoriesPublished { get; init; }

    /// <summary>News stories left as drafts.</summary>
    [JsonPropertyName("storiesDrafted")]
    public required int StoriesDrafted { get; init; }

    /// <summary>False when the exercise already had an AI scenario of its own, which was kept.</summary>
    [JsonPropertyName("aiScenarioSet")]
    public required bool AiScenarioSet { get; init; }
}
