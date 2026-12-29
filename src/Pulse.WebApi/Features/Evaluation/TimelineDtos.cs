namespace Pulse.WebApi.Features.Evaluation;

using System.Text.Json.Serialization;

/// <summary>
/// The response of <c>GET /api/evaluation/timeline</c> (evaluation-timeline story 05): one page of the exercise's history,
/// newest first. A STAFF DTO (evaluator and controller only): it carries wall-clock times and acting humans (COR-018) and
/// must never be projected onto any participant surface (XC-002).
/// </summary>
public sealed class TimelinePageDto
{
    /// <summary>The exercise's IANA time zone (<c>UTC</c> when unset); <see cref="TimelineItemDto.ScenarioTime"/> carries its offset.</summary>
    [JsonPropertyName("timeZone")]
    public required string TimeZone { get; init; }

    /// <summary>The rows, newest first by <c>(scenarioTime, wallClockTime (null first), id descending)</c>.</summary>
    [JsonPropertyName("items")]
    public required IReadOnlyList<TimelineItemDto> Items { get; init; }

    /// <summary>The cursor for the next (older) page, or <c>null</c> when this is the last page.</summary>
    [JsonPropertyName("nextBefore")]
    public required string? NextBefore { get; init; }
}

/// <summary>One timeline row.</summary>
public sealed class TimelineItemDto
{
    /// <summary>The stable row id, <c>{kind}:{entityId}</c>.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The row kind (<see cref="TimelineVocabulary"/>).</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary><c>social</c>, <c>news</c>, <c>press</c>, <c>weather</c> or <c>system</c>.</summary>
    [JsonPropertyName("channel")]
    public required string Channel { get; init; }

    /// <summary>The stored scenario instant (COR-053), ISO 8601 in the exercise's zone offset. Never a wall-clock time.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>The server wall-clock instant, ISO 8601 UTC, or <c>null</c> where the source keeps none.</summary>
    [JsonPropertyName("wallClockTime")]
    public required string? WallClockTime { get; init; }

    /// <summary>The display name: persona, outlet, alert severity or inject label; <c>null</c> when it does not resolve in this exercise.</summary>
    [JsonPropertyName("actorName")]
    public required string? ActorName { get; init; }

    /// <summary>The persona handle (without <c>@</c>), or <c>null</c> for a non-persona row.</summary>
    [JsonPropertyName("personaHandle")]
    public required string? PersonaHandle { get; init; }

    /// <summary><c>participant</c>, <c>persona</c>, <c>inject</c>, <c>engine</c> or <c>noise</c>.</summary>
    [JsonPropertyName("origin")]
    public required string Origin { get; init; }

    /// <summary>
    /// The human behind the row's action (COR-018, staff-only); <c>null</c> when unknown. Engine and noise content never
    /// names one, except on its own staff actions: a visible revision, and a <c>takedown</c> row, which names the staff user
    /// from the server's <c>post_taken_down</c> record (evaluation-timeline story 07; <c>null</c> for older takedowns).
    /// </summary>
    [JsonPropertyName("actingHumanName")]
    public required string? ActingHumanName { get; init; }

    /// <summary>
    /// On a <c>takedown</c> row with a server <c>post_taken_down</c> record (evaluation-timeline story 07): the takedown
    /// category, one of <c>inappropriate</c>, <c>pii</c>, <c>real-world-reference</c> or <c>other</c>. Omitted from the
    /// JSON on every other row, and on takedowns with no record (older ones). Additive and optional.
    /// </summary>
    [JsonPropertyName("takedownCategory")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TakedownCategory { get; init; }

    /// <summary>A plain-text excerpt, at most 500 characters.</summary>
    [JsonPropertyName("text")]
    public required string Text { get; init; }

    /// <summary>The attached media count on post and reply rows; <c>null</c> on every other row.</summary>
    [JsonPropertyName("mediaCount")]
    public required int? MediaCount { get; init; }

    /// <summary>The row's flags.</summary>
    [JsonPropertyName("flags")]
    public required TimelineFlagsDto Flags { get; init; }

    /// <summary>The entity the row is about.</summary>
    [JsonPropertyName("target")]
    public required TimelineTargetDto Target { get; init; }
}

/// <summary>A row's flags; all six are always present.</summary>
public sealed class TimelineFlagsDto
{
    /// <summary>A post or reply that was later taken down (its text is the original).</summary>
    [JsonPropertyName("takenDown")]
    public required bool TakenDown { get; init; }

    /// <summary>A published content item that is now retracted (its headline is the original).</summary>
    [JsonPropertyName("retracted")]
    public required bool Retracted { get; init; }

    /// <summary>A post edited after posting (its text is as first posted).</summary>
    [JsonPropertyName("edited")]
    public required bool Edited { get; init; }

    /// <summary>A published content item with at least one participant-visible revision.</summary>
    [JsonPropertyName("revised")]
    public required bool Revised { get; init; }

    /// <summary>Setup content (backdated pre-exercise history).</summary>
    [JsonPropertyName("setup")]
    public required bool Setup { get; init; }

    /// <summary>Created before the exercise first went live (see the story's pre-start rule).</summary>
    [JsonPropertyName("preStart")]
    public required bool PreStart { get; init; }
}

/// <summary>The entity a row is about.</summary>
public sealed class TimelineTargetDto
{
    /// <summary><c>post</c>, <c>contentItem</c>, <c>alert</c> or <c>injectItem</c>.</summary>
    [JsonPropertyName("type")]
    public required string Type { get; init; }

    /// <summary>The entity id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>A reply's parent post id, when the parent is in this exercise; omitted otherwise.</summary>
    [JsonPropertyName("parentId")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ParentId { get; init; }
}

/// <summary>The <see cref="TimelineTargetDto.Type"/> values.</summary>
public static class TimelineTargetTypes
{
    /// <summary>A social post or reply.</summary>
    public const string Post = "post";

    /// <summary>A content item.</summary>
    public const string ContentItem = "contentItem";

    /// <summary>A channel alert.</summary>
    public const string Alert = "alert";

    /// <summary>An inject queue item.</summary>
    public const string InjectItem = "injectItem";
}
