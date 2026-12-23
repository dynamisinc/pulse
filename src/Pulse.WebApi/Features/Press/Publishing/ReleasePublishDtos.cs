namespace Pulse.WebApi.Features.Press.Publishing;

using System.Text.Json.Serialization;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

// Press-room story 05 (#741) wire shapes for the publish verbs (PC-3): participant world, AUTHOR-only. Requests use nullable
// scalars so a missing field is a readable 400, never a deserialization failure. Responses carry the release as the
// author view (ReleaseAuthorDto: no staff field, XC-002).

/// <summary>
/// <c>POST /api/press/releases/{id}/publish</c>. <c>confirmed</c> must be <c>true</c> (D4-002: the confirm sheet is a server
/// contract); <c>version</c> is the release version the human confirmed (stale = 409). <c>crossPost</c> present means "also
/// post to Social" (PRS-013); absent means no post.
/// </summary>
public sealed record ReleasePublishRequest
{
    /// <summary>Must be <c>true</c>.</summary>
    [JsonPropertyName("confirmed")]
    public bool? Confirmed { get; init; }

    /// <summary>The version the human confirmed (required).</summary>
    [JsonPropertyName("version")]
    public int? Version { get; init; }

    /// <summary>The cross-post decision, or null for no post.</summary>
    [JsonPropertyName("crossPost")]
    public ReleaseCrossPostRequest? CrossPost { get; init; }
}

/// <summary>
/// <c>POST /api/press/releases/{id}/schedule</c>: an embargo (PRS-003) until <c>scenarioTime</c> (ISO-8601 with an offset,
/// not earlier than the current scenario time). Otherwise as <see cref="ReleasePublishRequest"/>; the cross-post decision is
/// persisted and replayed when the embargo lifts.
/// </summary>
public sealed record ReleaseScheduleRequest
{
    /// <summary>Must be <c>true</c>.</summary>
    [JsonPropertyName("confirmed")]
    public bool? Confirmed { get; init; }

    /// <summary>The version the human confirmed (required).</summary>
    [JsonPropertyName("version")]
    public int? Version { get; init; }

    /// <summary>The embargo time, in scenario time (required).</summary>
    [JsonPropertyName("scenarioTime")]
    public string? ScenarioTime { get; init; }

    /// <summary>The cross-post decision, or null for no post.</summary>
    [JsonPropertyName("crossPost")]
    public ReleaseCrossPostRequest? CrossPost { get; init; }
}

/// <summary><c>POST /api/press/releases/{id}/unschedule</c>: cancel the embargo (back to draft).</summary>
public sealed record ReleaseUnscheduleRequest
{
    /// <summary>Must be <c>true</c>.</summary>
    [JsonPropertyName("confirmed")]
    public bool? Confirmed { get; init; }

    /// <summary>The version the human confirmed (required).</summary>
    [JsonPropertyName("version")]
    public int? Version { get; init; }
}

/// <summary>
/// <c>POST /api/press/releases/{id}/revise</c>: a visible <c>update</c> revision of a published release (PRS-005).
/// <c>fields</c> is the composer's full write (PUT-replace; its <c>version</c> is the concurrency token). <c>kind</c> may be
/// omitted or <c>update</c>; <c>correction</c> and <c>silent_rewrite</c> are staff levers (400).
/// </summary>
public sealed record ReleaseReviseRequest
{
    /// <summary>The revision kind: null or <c>update</c>.</summary>
    [JsonPropertyName("kind")]
    public string? Kind { get; init; }

    /// <summary>The optional note shown with the revision marker.</summary>
    [JsonPropertyName("note")]
    public string? Note { get; init; }

    /// <summary>The release's new fields (required).</summary>
    [JsonPropertyName("fields")]
    public ReleaseWriteRequest? Fields { get; init; }
}

/// <summary>The cross-post half of a publish or schedule (D4-004).</summary>
public sealed record ReleaseCrossPostRequest
{
    /// <summary>The post text above the link card (at most 280 code points), or null for the headline verbatim.</summary>
    [JsonPropertyName("text")]
    public string? Text { get; init; }
}

/// <summary>The answer of every publish verb: the release as it is now, plus what the verb did besides.</summary>
public sealed record ReleaseActionResultDto
{
    /// <summary>The release, author view (its <c>permalink</c> is the participant permalink).</summary>
    [JsonPropertyName("release")]
    public required ReleaseAuthorDto Release { get; init; }

    /// <summary>The cross-post outcome (publish and schedule), or null for unschedule and revise.</summary>
    [JsonPropertyName("pairedPost")]
    public ReleasePairedPostStatusDto? PairedPost { get; init; }

    /// <summary>The approval the release now waits on (a 202 from a gate hold, story 06), or null.</summary>
    [JsonPropertyName("approvalId")]
    public string? ApprovalId { get; init; }

    /// <summary>How many approvers were told of a cancelled embargo (unschedule), or null.</summary>
    [JsonPropertyName("approversNotified")]
    public int? ApproversNotified { get; init; }
}

/// <summary>What happened to the cross-post (PRS-013): a failed post never blocks the publish.</summary>
public sealed record ReleasePairedPostStatusDto
{
    /// <summary>One of <see cref="ReleasePairedPostStatuses"/>.</summary>
    [JsonPropertyName("status")]
    public required string Status { get; init; }

    /// <summary>A readable reason for <c>skipped</c> / <c>failed</c>, else null.</summary>
    [JsonPropertyName("message")]
    public string? Message { get; init; }
}

/// <summary>The cross-post statuses of <see cref="ReleasePairedPostStatusDto.Status"/>.</summary>
public static class ReleasePairedPostStatuses
{
    /// <summary>No cross-post was asked for (the default).</summary>
    public const string None = "none";

    /// <summary>The post was made.</summary>
    public const string Posted = "posted";

    /// <summary>The post was asked for but not made (no poster, or the org has no paired Social account).</summary>
    public const string Skipped = "skipped";

    /// <summary>The post was asked for and failed; the release published without it.</summary>
    public const string Failed = "failed";

    /// <summary>The decision is stored with the embargo and is made when the release publishes.</summary>
    public const string Scheduled = "scheduled";
}

/// <summary>
/// <c>POST /api/press/releases/{id}/crosspost-preview</c>: the link card the cross-post would carry, built by F06's
/// projector (<c>ParticipantContentProjector.ToLinkPreviewAsync</c>), plus the paired Social handle it would post as.
/// </summary>
public sealed record ReleaseCrossPostPreviewDto
{
    /// <summary>The card title (the headline).</summary>
    [JsonPropertyName("title")]
    public required string Title { get; init; }

    /// <summary>The card description (the dek), or null.</summary>
    [JsonPropertyName("description")]
    public string? Description { get; init; }

    /// <summary>The card image, or null.</summary>
    [JsonPropertyName("image")]
    public ContentMediaDto? Image { get; init; }

    /// <summary>The source name (the org newsroom's name).</summary>
    [JsonPropertyName("sourceName")]
    public required string SourceName { get; init; }

    /// <summary>The handle the post would be made as (<c>@handle</c>), or null when the newsroom has no paired account.</summary>
    [JsonPropertyName("handle")]
    public string? Handle { get; init; }

    /// <summary>The host-relative permalink the card links to (fixed once the release first publishes).</summary>
    [JsonPropertyName("permalink")]
    public required string Permalink { get; init; }
}
