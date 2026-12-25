namespace Pulse.WebApi.Features.Press.Evaluation;

using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

// Press-room story 12 (#748): the evaluator read model of the press room. STAFF DTOs ONLY (evaluator / controller): they carry
// wall-clock time and acting humans next to scenario time, so they must never reach a participant surface (XC-002). Every
// instant is ISO-8601 round-trip ("O"). No absolute URL appears anywhere (FC-9.3).

/// <summary><c>GET /api/press/evaluation/releases</c>: every release of the exercise, oldest draft first.</summary>
public sealed class ReleaseEvaluationListDto
{
    /// <summary>The releases.</summary>
    [JsonPropertyName("releases")]
    public required IReadOnlyList<ReleaseEvaluationDto> Releases { get; init; }

    /// <summary>
    /// Whether approval events can be read at all. False until story 06's audit table is wired: an empty <c>approvals</c> then
    /// means "unknown", not "none".
    /// </summary>
    [JsonPropertyName("approvalsAvailable")]
    public required bool ApprovalsAvailable { get; init; }
}

/// <summary>One release, as the evaluator sees it (PRS-004, PRS-022, EVL-010 inputs).</summary>
public sealed class ReleaseEvaluationDto
{
    /// <summary>The release (content item) id.</summary>
    [JsonPropertyName("releaseId")]
    public required string ReleaseId { get; init; }

    /// <summary>The organization persona it is issued as.</summary>
    [JsonPropertyName("orgPersonaId")]
    public required string? OrgPersonaId { get; init; }

    /// <summary>The organization's name.</summary>
    [JsonPropertyName("orgName")]
    public required string? OrgName { get; init; }

    /// <summary>The current headline.</summary>
    [JsonPropertyName("headline")]
    public required string Headline { get; init; }

    /// <summary>The foundation status (<c>draft</c> | <c>scheduled</c> | <c>published</c> | <c>retracted</c>).</summary>
    [JsonPropertyName("status")]
    public required string Status { get; init; }

    /// <summary>
    /// Whether the release was soft-deleted. Deleted releases stay in the evaluation record for the AAR (XC-010); they are
    /// gone from every participant surface.
    /// </summary>
    [JsonPropertyName("deleted")]
    public required bool Deleted { get; init; }

    /// <summary>The input path: <c>rich</c> | <c>attachment</c> | <c>both</c>.</summary>
    [JsonPropertyName("inputPath")]
    public required string? InputPath { get; init; }

    /// <summary>When the first draft was created.</summary>
    [JsonPropertyName("firstDraft")]
    public required EvaluationInstantDto FirstDraft { get; init; }

    /// <summary>When a PDF was first attached, or null when none ever was.</summary>
    [JsonPropertyName("firstAttachment")]
    public required EvaluationInstantDto? FirstAttachment { get; init; }

    /// <summary>When it published, or null when it never has.</summary>
    [JsonPropertyName("published")]
    public required EvaluationInstantDto? Published { get; init; }

    /// <summary>First draft → publish, or null when unpublished.</summary>
    [JsonPropertyName("draftToPublish")]
    public required EvaluationDurationDto? DraftToPublish { get; init; }

    /// <summary>First attachment → publish, or null when there is no attachment or no publish.</summary>
    [JsonPropertyName("attachToPublish")]
    public required EvaluationDurationDto? AttachToPublish { get; init; }

    /// <summary>The number of revisions (every <c>ContentItemRevision</c> row).</summary>
    [JsonPropertyName("revisionCount")]
    public required int RevisionCount { get; init; }

    /// <summary>Each revision's kind, time and acting human, oldest first.</summary>
    [JsonPropertyName("revisions")]
    public required IReadOnlyList<ReleaseRevisionEntryDto> Revisions { get; init; }

    /// <summary>The embargo set/cancel events, oldest first.</summary>
    [JsonPropertyName("embargo")]
    public required IReadOnlyList<ReleaseEmbargoEventDto> Embargo { get; init; }

    /// <summary>The approval requested/approved/returned events, oldest first (empty while approvals are unavailable).</summary>
    [JsonPropertyName("approvals")]
    public required IReadOnlyList<ReleaseApprovalEventDto> Approvals { get; init; }

    /// <summary>The cross-post decision.</summary>
    [JsonPropertyName("crossPost")]
    public required ReleaseCrossPostDecisionDto CrossPost { get; init; }

    /// <summary>Every human behind the shared org handle who acted on this release, and what they did.</summary>
    [JsonPropertyName("attribution")]
    public required IReadOnlyList<ReleaseHumanAttributionDto> Attribution { get; init; }

    /// <summary>Reader-side views, labelled session-level (NWS-030, EVL-012).</summary>
    [JsonPropertyName("views")]
    public required ReleaseViewsDto Views { get; init; }

    /// <summary>The keys E10 joins on (EVL-010). E5 computes no EVL metric itself.</summary>
    [JsonPropertyName("joinKeys")]
    public required ReleaseJoinKeysDto JoinKeys { get; init; }
}

/// <summary><c>GET /api/press/evaluation/releases/{id}</c>: one release plus its edit timeline (PRS-004).</summary>
public sealed class ReleaseEvaluationDetailDto
{
    /// <summary>The release, exactly as in the list.</summary>
    [JsonPropertyName("release")]
    public required ReleaseEvaluationDto Release { get; init; }

    /// <summary>Whether approval events can be read at all (see <see cref="ReleaseEvaluationListDto.ApprovalsAvailable"/>).</summary>
    [JsonPropertyName("approvalsAvailable")]
    public required bool ApprovalsAvailable { get; init; }

    /// <summary>Each revision with a "what changed" summary against the next state, oldest first.</summary>
    [JsonPropertyName("timeline")]
    public required IReadOnlyList<ReleaseTimelineEntryDto> Timeline { get; init; }
}

/// <summary>An instant in both clocks (staff only).</summary>
public sealed class EvaluationInstantDto
{
    /// <summary>Scenario time (COR-053), ISO-8601 round-trip.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>Server wall clock, ISO-8601 round-trip.</summary>
    [JsonPropertyName("wallClock")]
    public required string WallClock { get; init; }

    /// <summary>Builds the pair.</summary>
    /// <param name="scenario">The scenario instant.</param>
    /// <param name="wall">The wall-clock instant.</param>
    /// <returns>The DTO.</returns>
    public static EvaluationInstantDto From(DateTimeOffset scenario, DateTimeOffset wall) =>
        new() { ScenarioTime = Iso(scenario), WallClock = Iso(wall) };

    internal static string Iso(DateTimeOffset value) => value.ToString("O", CultureInfo.InvariantCulture);
}

/// <summary>A duration in both clocks, whole seconds, never negative.</summary>
public sealed class EvaluationDurationDto
{
    /// <summary>Scenario seconds.</summary>
    [JsonPropertyName("scenarioSec")]
    public required long ScenarioSec { get; init; }

    /// <summary>Wall-clock seconds.</summary>
    [JsonPropertyName("wallSec")]
    public required long WallSec { get; init; }

    /// <summary>The duration from <paramref name="start"/> to <paramref name="end"/> (scenario, wall).</summary>
    /// <param name="start">The start (scenario, wall).</param>
    /// <param name="end">The end (scenario, wall).</param>
    /// <returns>The DTO.</returns>
    public static EvaluationDurationDto Between(
        (DateTimeOffset Scenario, DateTimeOffset Wall) start, (DateTimeOffset Scenario, DateTimeOffset Wall) end) => new()
    {
        ScenarioSec = Seconds(start.Scenario, end.Scenario),
        WallSec = Seconds(start.Wall, end.Wall),
    };

    private static long Seconds(DateTimeOffset from, DateTimeOffset to) => Math.Max(0, (long)Math.Floor((to - from).TotalSeconds));
}

/// <summary>One revision: kind, time and the acting human.</summary>
public sealed class ReleaseRevisionEntryDto
{
    /// <summary>The 1-based revision number.</summary>
    [JsonPropertyName("number")]
    public required int Number { get; init; }

    /// <summary><c>edit</c> | <c>update</c> | <c>correction</c> | <c>silent_rewrite</c>.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>When (both clocks).</summary>
    [JsonPropertyName("at")]
    public required EvaluationInstantDto At { get; init; }

    /// <summary>The human who made it (COR-018).</summary>
    [JsonPropertyName("actingHumanId")]
    public required string ActingHumanId { get; init; }
}

/// <summary>One revision on the edit timeline, with what changed (PRS-004).</summary>
public sealed class ReleaseTimelineEntryDto
{
    /// <summary>The 1-based revision number.</summary>
    [JsonPropertyName("number")]
    public required int Number { get; init; }

    /// <summary><c>edit</c> | <c>update</c> | <c>correction</c> | <c>silent_rewrite</c>.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>When (both clocks).</summary>
    [JsonPropertyName("at")]
    public required EvaluationInstantDto At { get; init; }

    /// <summary>The human who made it (COR-018).</summary>
    [JsonPropertyName("actingHumanId")]
    public required string ActingHumanId { get; init; }

    /// <summary>Whether participants see it in <c>revisions[]</c>.</summary>
    [JsonPropertyName("visible")]
    public required bool Visible { get; init; }

    /// <summary>The revision note (an update's or correction's), or null.</summary>
    [JsonPropertyName("note")]
    public required string? Note { get; init; }

    /// <summary>What this revision changed.</summary>
    [JsonPropertyName("change")]
    public required ReleaseChangeSummaryDto Change { get; init; }
}

/// <summary>What one revision changed: body text length and the fields that differ. The full diff is on demand.</summary>
public sealed class ReleaseChangeSummaryDto
{
    /// <summary>The body's plain-text length before the revision.</summary>
    [JsonPropertyName("textLengthBefore")]
    public required int TextLengthBefore { get; init; }

    /// <summary>The body's plain-text length after it.</summary>
    [JsonPropertyName("textLengthAfter")]
    public required int TextLengthAfter { get; init; }

    /// <summary>After minus before.</summary>
    [JsonPropertyName("textLengthDelta")]
    public required int TextLengthDelta { get; init; }

    /// <summary>The fields that differ (for example <c>headline</c>, <c>bodyHtml</c>, <c>contact</c>, <c>document</c>).</summary>
    [JsonPropertyName("changedFields")]
    public required IReadOnlyList<string> ChangedFields { get; init; }
}

/// <summary><c>GET /api/press/evaluation/releases/{id}/revisions/{number}</c>: the full before/after snapshots of one revision.</summary>
public sealed class ReleaseRevisionDiffDto
{
    /// <summary>The release.</summary>
    [JsonPropertyName("releaseId")]
    public required string ReleaseId { get; init; }

    /// <summary>The revision number.</summary>
    [JsonPropertyName("number")]
    public required int Number { get; init; }

    /// <summary>The revision kind.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>When (both clocks).</summary>
    [JsonPropertyName("at")]
    public required EvaluationInstantDto At { get; init; }

    /// <summary>The human who made it.</summary>
    [JsonPropertyName("actingHumanId")]
    public required string ActingHumanId { get; init; }

    /// <summary>The summary (as on the timeline).</summary>
    [JsonPropertyName("change")]
    public required ReleaseChangeSummaryDto Change { get; init; }

    /// <summary>The release's fields before the revision (the F04 snapshot).</summary>
    [JsonPropertyName("before")]
    public required JsonObject Before { get; init; }

    /// <summary>The release's fields after it (the next snapshot, or the release as it is now).</summary>
    [JsonPropertyName("after")]
    public required JsonObject After { get; init; }
}

/// <summary>One embargo event.</summary>
public sealed class ReleaseEmbargoEventDto
{
    /// <summary><c>set</c> | <c>cancelled</c> | <c>refused</c> (the runner's publish at the embargo time was refused).</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The embargo time set or cancelled (scenario time), when known.</summary>
    [JsonPropertyName("scheduledScenarioTime")]
    public required string? ScheduledScenarioTime { get; init; }

    /// <summary>When it happened (both clocks).</summary>
    [JsonPropertyName("at")]
    public required EvaluationInstantDto At { get; init; }

    /// <summary>The human behind it.</summary>
    [JsonPropertyName("actingHumanId")]
    public required string? ActingHumanId { get; init; }

    /// <summary>How many approvers a cancel notified, when known.</summary>
    [JsonPropertyName("approversNotified")]
    public required int? ApproversNotified { get; init; }

    /// <summary>
    /// Why the runner's publish was refused (the funnel's staff-only <c>lastError</c> text), for a <c>refused</c> entry;
    /// otherwise null. Staff-only: never on a participant or author surface (XC-002).
    /// </summary>
    [JsonPropertyName("reason")]
    public required string? Reason { get; init; }
}

/// <summary>One approval event (story 06).</summary>
public sealed class ReleaseApprovalEventDto
{
    /// <summary><c>requested</c> | <c>approved</c> | <c>returned</c>.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The approval record.</summary>
    [JsonPropertyName("approvalId")]
    public required string ApprovalId { get; init; }

    /// <summary>When it happened (both clocks).</summary>
    [JsonPropertyName("at")]
    public required EvaluationInstantDto At { get; init; }

    /// <summary>The human behind it.</summary>
    [JsonPropertyName("actingHumanId")]
    public required string? ActingHumanId { get; init; }

    /// <summary>The approver, for a decision.</summary>
    [JsonPropertyName("approverHumanId")]
    public required string? ApproverHumanId { get; init; }

    /// <summary>Seconds since the request (0 for the request itself).</summary>
    [JsonPropertyName("latencySec")]
    public required double? LatencySec { get; init; }

    /// <summary>The return note's length (never the note), for a return.</summary>
    [JsonPropertyName("noteLength")]
    public required int? NoteLength { get; init; }
}

/// <summary>The cross-post decision (PRS-013).</summary>
public sealed class ReleaseCrossPostDecisionDto
{
    /// <summary>Whether the publish asked for a cross-post (from <c>press_release</c>), or null when unknown (a staff publish).</summary>
    [JsonPropertyName("requested")]
    public required bool? Requested { get; init; }

    /// <summary>Whether a paired Social post exists.</summary>
    [JsonPropertyName("posted")]
    public required bool Posted { get; init; }

    /// <summary>
    /// What became of the cross-post at publish (<c>press_crosspost_outcome</c>): <c>posted</c> | <c>skipped</c> |
    /// <c>failed</c>, the same for publish-now and the embargo runner; null when none was asked for, or none is recorded.
    /// </summary>
    [JsonPropertyName("outcome")]
    public required string? Outcome { get; init; }

    /// <summary>The funnel's staff-facing reason for a skip or failure; null when posted or unknown.</summary>
    [JsonPropertyName("reason")]
    public required string? Reason { get; init; }
}

/// <summary>One human behind the org handle and what they did to the release (COR-018).</summary>
public sealed class ReleaseHumanAttributionDto
{
    /// <summary>The acting human.</summary>
    [JsonPropertyName("actingHumanId")]
    public required string ActingHumanId { get; init; }

    /// <summary>Their account's display name in this exercise, when known.</summary>
    [JsonPropertyName("displayName")]
    public required string? DisplayName { get; init; }

    /// <summary>What they did, in a fixed order (<see cref="ReleaseAttributionActions"/>).</summary>
    [JsonPropertyName("actions")]
    public required IReadOnlyList<string> Actions { get; init; }
}

/// <summary>The attribution action literals, in display order.</summary>
public static class ReleaseAttributionActions
{
    /// <summary>Created the draft.</summary>
    public const string Drafted = "drafted";

    /// <summary>Made at least one pre-publish edit.</summary>
    public const string Edited = "edited";

    /// <summary>Set or cancelled an embargo.</summary>
    public const string Embargoed = "embargoed";

    /// <summary>Requested approval, or decided one.</summary>
    public const string Approval = "approval";

    /// <summary>Published it.</summary>
    public const string Published = "published";

    /// <summary>Revised it after publish (update, correction or silent rewrite).</summary>
    public const string Revised = "revised";

    /// <summary>Restored it after a retraction (staff; the funnel's <c>content_published</c> with <c>action: restore</c>).</summary>
    public const string Restored = "restored";

    /// <summary>Every action, in display order.</summary>
    public static IReadOnlyList<string> Ordered { get; } = [Drafted, Edited, Embargoed, Approval, Published, Revised, Restored];
}

/// <summary>Reader-side views of a release (F15 <c>article_view</c>), labelled session-level (NWS-030, EVL-012).</summary>
public sealed class ReleaseViewsDto
{
    /// <summary>The level the metric is measured at: always <c>session</c>.</summary>
    public const string SessionLevel = "session";

    /// <summary>The standing label.</summary>
    public const string SessionLevelLabel = "Session-level: one view per reader session, not per person (shared screens are common).";

    /// <summary>Always <see cref="SessionLevel"/>.</summary>
    [JsonPropertyName("level")]
    public string Level { get; init; } = SessionLevel;

    /// <summary>Always <see cref="SessionLevelLabel"/>.</summary>
    [JsonPropertyName("label")]
    public string Label { get; init; } = SessionLevelLabel;

    /// <summary>
    /// The <c>article_view</c> events for the release from reader sessions acting as themselves (participant actors; the
    /// client sends one per session and item).
    /// </summary>
    [JsonPropertyName("sessionViews")]
    public required int SessionViews { get; init; }

    /// <summary>
    /// The <c>article_view</c> events for the release from shared read-only observer sessions (COR-015: stored as
    /// <c>actor.kind: system</c>, with <c>actor.sessionId</c> stamped by the ingest and resolving to a <c>readonly</c> session
    /// bound to this exercise; the client's own fields are never trusted for this), counted the same way as
    /// <see cref="SessionViews"/> and kept apart from it. Staff evaluation DTO only.
    /// </summary>
    [JsonPropertyName("observerSessionViews")]
    public required int ObserverSessionViews { get; init; }
}

/// <summary>The keys E10 joins a release on (EVL-010): E10 owns the expected response and every metric.</summary>
public sealed class ReleaseJoinKeysDto
{
    /// <summary>The release id.</summary>
    [JsonPropertyName("releaseId")]
    public required string ReleaseId { get; init; }

    /// <summary>The org persona.</summary>
    [JsonPropertyName("orgPersonaId")]
    public required string? OrgPersonaId { get; init; }

    /// <summary>The scenario publish time, or null when unpublished.</summary>
    [JsonPropertyName("publishedScenarioTime")]
    public required string? PublishedScenarioTime { get; init; }

    /// <summary>The approving decision's latency in seconds, separately (null without an approval).</summary>
    [JsonPropertyName("approvalLatencySec")]
    public required double? ApprovalLatencySec { get; init; }

    /// <summary>
    /// The inject (MSEL) the release was published for, or null for a release no inject drove. Staff-only: E10 joins a
    /// release to the exercise's inject timeline on it.
    /// </summary>
    [JsonPropertyName("injectId")]
    public required string? InjectId { get; init; }
}
