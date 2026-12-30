namespace Pulse.WebApi.Features.CadenceLink;

using System.Collections.Generic;
using System.Text.Json.Serialization;

/// <summary>Whether the exercise has a Cadence key. Never the key.</summary>
public sealed class CadenceLinkStatusDto
{
    /// <summary>Whether this environment allows Cadence connections at all.</summary>
    [JsonPropertyName("enabled")]
    public required bool Enabled { get; init; }

    /// <summary>Whether a key exists.</summary>
    [JsonPropertyName("linked")]
    public required bool Linked { get; init; }

    /// <summary>When the key was made.</summary>
    [JsonPropertyName("createdAt")]
    public DateTimeOffset? CreatedAt { get; init; }

    /// <summary>Who made the key.</summary>
    [JsonPropertyName("createdByName")]
    public string? CreatedByName { get; init; }

    /// <summary>When Cadence last used it.</summary>
    [JsonPropertyName("lastUsedAt")]
    public DateTimeOffset? LastUsedAt { get; init; }
}

/// <summary>A new key, shown this once.</summary>
public sealed class CadenceLinkKeyDto
{
    /// <summary>The key to paste into Cadence.</summary>
    [JsonPropertyName("key")]
    public required string Key { get; init; }
}

/// <summary>What Cadence sees when it checks its key.</summary>
public sealed class CadenceLinkedExerciseDto
{
    /// <summary>The Pulse exercise the key opens.</summary>
    [JsonPropertyName("exerciseName")]
    public required string ExerciseName { get; init; }
}

/// <summary>One Cadence inject.</summary>
public sealed class CadenceInjectRequest
{
    /// <summary>Cadence's permanent id for the inject. Its Inject # changes when the MSEL is reordered.</summary>
    [JsonPropertyName("injectId")]
    public Guid InjectId { get; init; }

    /// <summary>The title shown on the run sheet.</summary>
    [JsonPropertyName("title")]
    public string? Title { get; init; }

    /// <summary>The post text.</summary>
    [JsonPropertyName("text")]
    public string? Text { get; init; }

    /// <summary>The persona's handle or display name.</summary>
    [JsonPropertyName("source")]
    public string? Source { get; init; }

    /// <summary>Notes for the controller.</summary>
    [JsonPropertyName("notes")]
    public string? Notes { get; init; }

    /// <summary>The controller responsible, by display name.</summary>
    [JsonPropertyName("responsibleController")]
    public string? ResponsibleController { get; init; }

    /// <summary>
    /// Minutes after the MSEL's first inject. Cadence works it out, because one inject on its own does not say when the
    /// MSEL starts.
    /// </summary>
    [JsonPropertyName("plannedMinute")]
    public int? PlannedMinute { get; init; }

    /// <summary>
    /// Whether Cadence holds the inject in Reserve (PDF-13). Absent (an older Cadence) leaves the item where it is.
    /// </summary>
    [JsonPropertyName("isReserve")]
    public bool? IsReserve { get; init; }
}

/// <summary>The injects to add to, or update on, the run sheet.</summary>
public sealed class CadencePushRequest
{
    /// <summary>The injects.</summary>
    [JsonPropertyName("injects")]
    public IReadOnlyList<CadenceInjectRequest?>? Injects { get; init; }
}

/// <summary>What happened to each inject that was sent.</summary>
public sealed class CadencePushResultDto
{
    /// <summary>One entry per inject, in the order sent.</summary>
    [JsonPropertyName("injects")]
    public required IReadOnlyList<CadencePushedInjectDto> Injects { get; init; }
}

/// <summary>What happened to one inject.</summary>
public sealed class CadencePushedInjectDto
{
    /// <summary>Cadence's id for the inject.</summary>
    [JsonPropertyName("injectId")]
    public required Guid InjectId { get; init; }

    /// <summary><c>created</c>, <c>updated</c>, <c>unchanged</c> or <c>failed</c>.</summary>
    [JsonPropertyName("result")]
    public required string Result { get; init; }

    /// <summary>Why it failed, or anything worth knowing about how it was read.</summary>
    [JsonPropertyName("message")]
    public string? Message { get; init; }
}

/// <summary>Where a fired inject has got to in Pulse.</summary>
public sealed class CadenceFireResultDto
{
    /// <summary>The run sheet status: <c>fired</c>, <c>firing</c> or <c>failed</c>.</summary>
    [JsonPropertyName("status")]
    public required string Status { get; init; }

    /// <summary>Why it failed.</summary>
    [JsonPropertyName("message")]
    public string? Message { get; init; }
}

/// <summary>Why Pulse would not fire an inject. Cadence decides from these whether to try again.</summary>
public static class CadenceFireRefusals
{
    /// <summary>The ProblemDetails field that carries the code.</summary>
    public const string CodeExtension = "code";

    /// <summary>The world is frozen. Trying again later can work.</summary>
    public const string Frozen = "frozen";

    /// <summary>Someone else was changing the item. Trying again can work.</summary>
    public const string Busy = "busy";

    /// <summary>The Pulse exercise has ended, so nothing more is published into it (#640).</summary>
    public const string Ended = "ended";

    /// <summary>A Pulse controller skipped the item.</summary>
    public const string Skipped = "skipped";

    /// <summary>The inject cannot be a post as written, for example because its persona is unknown.</summary>
    public const string Invalid = "invalid";
}

/// <summary>Cadence was paused or resumed.</summary>
public sealed class CadencePauseRequest
{
    /// <summary>Whether Cadence is paused now.</summary>
    [JsonPropertyName("paused")]
    public bool? Paused { get; init; }
}

/// <summary>Whether the world is frozen, after following Cadence.</summary>
public sealed class CadencePauseStateDto
{
    /// <summary>Cadence's pause froze it, so Cadence's resume lifts it.</summary>
    public const string ByCadence = "cadence";

    /// <summary>Pulse staff froze it, so only they can lift it.</summary>
    public const string ByPulse = "pulse";

    /// <summary>Whether the world is frozen.</summary>
    [JsonPropertyName("frozen")]
    public required bool Frozen { get; init; }

    /// <summary><see cref="ByCadence"/> or <see cref="ByPulse"/>, or null when it is not frozen.</summary>
    [JsonPropertyName("frozenBy")]
    public required string? FrozenBy { get; init; }
}

/// <summary>Why Pulse did not follow a pause or resume. It can also be <see cref="CadenceFireRefusals.Busy"/>.</summary>
public static class CadencePauseRefusals
{
    /// <summary>The Pulse exercise has not been started, so there is no running world.</summary>
    public const string NotLive = "not-live";

    /// <summary>The Pulse exercise has ended.</summary>
    public const string Ended = CadenceFireRefusals.Ended;
}

/// <summary>Cadence asks to open Pulse for one of its users.</summary>
public sealed class CadenceSignOnRequest
{
    /// <summary>The signed statement that names the user.</summary>
    [JsonPropertyName("statement")]
    public string? Statement { get; init; }
}

/// <summary>Where to send the user's browser.</summary>
public sealed class CadenceSignOnDto
{
    /// <summary>The address, with its one-time code. A credential: never log it.</summary>
    [JsonPropertyName("url")]
    public required string Url { get; init; }
}

/// <summary>A browser exchanges its one-time code for a session.</summary>
public sealed class CadenceSignOnCodeRequest
{
    /// <summary>The code.</summary>
    [JsonPropertyName("code")]
    public string? Code { get; init; }
}

/// <summary>How players answered the published Cadence injects.</summary>
public sealed class CadenceResponsesDto
{
    /// <summary>An answer counts for this many scenario minutes after the inject's first post.</summary>
    [JsonPropertyName("windowMinutes")]
    public required int WindowMinutes { get; init; }

    /// <summary>One entry per published inject, answered or not.</summary>
    [JsonPropertyName("injects")]
    public required IReadOnlyList<CadenceInjectResponseDto> Injects { get; init; }
}

/// <summary>How players answered one inject.</summary>
public sealed class CadenceInjectResponseDto
{
    /// <summary>The Cadence inject.</summary>
    [JsonPropertyName("injectId")]
    public required Guid InjectId { get; init; }

    /// <summary>How many player posts answered it.</summary>
    [JsonPropertyName("count")]
    public required int Count { get; init; }

    /// <summary>The first answer, or null when nobody has answered.</summary>
    [JsonPropertyName("first")]
    public required CadenceFirstResponseDto? First { get; init; }
}

/// <summary>The first player post that answered an inject.</summary>
public sealed class CadenceFirstResponseDto
{
    /// <summary>The account's display name.</summary>
    [JsonPropertyName("name")]
    public required string Name { get; init; }

    /// <summary>The account's handle, without the @.</summary>
    [JsonPropertyName("handle")]
    public required string Handle { get; init; }

    /// <summary>What it said, or null when the post was taken down since.</summary>
    [JsonPropertyName("text")]
    public required string? Text { get; init; }

    /// <summary>Scenario minutes after the inject's first post.</summary>
    [JsonPropertyName("minutes")]
    public required double Minutes { get; init; }

    /// <summary>The real time it was posted.</summary>
    [JsonPropertyName("respondedAt")]
    public required DateTimeOffset RespondedAt { get; init; }
}

/// <summary>One page of what happened in the exercise, newest first, for Cadence's replay and after-action report.</summary>
public sealed class CadenceTimelineDto
{
    /// <summary>The rows, newest first.</summary>
    [JsonPropertyName("items")]
    public required IReadOnlyList<CadenceTimelineItemDto> Items { get; init; }

    /// <summary>Pass this as <c>before</c> to read the next (older) page. Null on the last page.</summary>
    [JsonPropertyName("nextBefore")]
    public required string? NextBefore { get; init; }
}

/// <summary>
/// One thing that happened. It names the account that players saw and never the person behind it (COR-018): Cadence's
/// readers are not Pulse staff.
/// </summary>
public sealed class CadenceTimelineItemDto
{
    /// <summary>The stable row id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>What happened (<see cref="Evaluation.TimelineVocabulary"/> kinds).</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary><c>social</c>, <c>news</c>, <c>press</c>, <c>weather</c> or <c>system</c>.</summary>
    [JsonPropertyName("channel")]
    public required string Channel { get; init; }

    /// <summary><c>participant</c>, <c>persona</c>, <c>inject</c> or <c>engine</c>.</summary>
    [JsonPropertyName("origin")]
    public required string Origin { get; init; }

    /// <summary>The scenario time (COR-053), ISO 8601.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>The real time, ISO 8601 UTC, or null where Pulse keeps none (takedowns, retractions and alerts).</summary>
    [JsonPropertyName("wallClockTime")]
    public required string? WallClockTime { get; init; }

    /// <summary>The name players saw, or null when it is not known.</summary>
    [JsonPropertyName("name")]
    public required string? Name { get; init; }

    /// <summary>The account's handle, without the @, or null when it is not an account.</summary>
    [JsonPropertyName("handle")]
    public required string? Handle { get; init; }

    /// <summary>What it said, shortened, or null when it was taken down or retracted since.</summary>
    [JsonPropertyName("text")]
    public required string? Text { get; init; }

    /// <summary>The post or item the row is about.</summary>
    [JsonPropertyName("targetId")]
    public required string TargetId { get; init; }

    /// <summary>The post that a reply answers, or null.</summary>
    [JsonPropertyName("parentId")]
    public required string? ParentId { get; init; }
}
