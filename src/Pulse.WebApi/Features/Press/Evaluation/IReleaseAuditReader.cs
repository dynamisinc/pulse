namespace Pulse.WebApi.Features.Press.Evaluation;

/// <summary>
/// The read seam behind the evaluator read model's release audit trail (press-room story 12, #748): the embargo set/cancel
/// events and the approval requested/approved/returned events with their latencies. Story 06's <c>PressReleaseEvent</c> table
/// (migration M2) is the authority for both; until it lands, the default (<see cref="TelemetryReleaseAuditReader"/>) reads
/// what the telemetry store already holds (the embargo events story 05 emits) and reports approvals as unavailable.
/// </summary>
/// <remarks>
/// Resolved in the request's exercise scope; it takes no exercise id (XC-001), so it can never read another exercise's rows.
/// Story 06 (or the orchestrator) registers the <c>PressReleaseEvent</c>-backed implementation before <c>AddPress()</c>, or
/// with <c>Replace</c>; the read model needs no change.
/// </remarks>
public interface IReleaseAuditReader
{
    /// <summary>Reads the audit trail of each release in <paramref name="releaseIds"/> (unknown ids are simply absent).</summary>
    /// <param name="releaseIds">The releases, all already resolved in the current exercise.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The trail per release id; a release with no events maps to <see cref="ReleaseAuditTrail.Empty"/> or is absent.</returns>
    Task<IReadOnlyDictionary<Guid, ReleaseAuditTrail>> ReadAsync(
        IReadOnlyCollection<Guid> releaseIds, CancellationToken cancellationToken = default);

    /// <summary>
    /// Whether this reader can see approval events at all. False for the default reader (story 06 not wired), so the read model
    /// says approvals are unavailable rather than implying none happened.
    /// </summary>
    bool ApprovalsAvailable { get; }
}

/// <summary>One release's audit trail, oldest first.</summary>
/// <param name="Embargo">The embargo set/cancel events.</param>
/// <param name="Approvals">The approval requested/approved/returned events.</param>
public sealed record ReleaseAuditTrail(IReadOnlyList<ReleaseEmbargoEntry> Embargo, IReadOnlyList<ReleaseApprovalEntry> Approvals)
{
    /// <summary>A trail with no events.</summary>
    public static ReleaseAuditTrail Empty { get; } = new([], []);
}

/// <summary>One embargo event.</summary>
/// <param name="Kind"><see cref="ReleaseAuditKinds.EmbargoSet"/> or <see cref="ReleaseAuditKinds.EmbargoCancelled"/>.</param>
/// <param name="ScheduledScenarioTime">The embargo time that was set or cancelled, when known.</param>
/// <param name="ScenarioTime">When it happened, in scenario time.</param>
/// <param name="WallClock">When it happened, server wall clock.</param>
/// <param name="ActingHumanId">The human behind it (COR-018), when known.</param>
/// <param name="ApproversNotified">How many approvers a cancel notified, when known.</param>
public sealed record ReleaseEmbargoEntry(
    string Kind,
    DateTimeOffset? ScheduledScenarioTime,
    DateTimeOffset ScenarioTime,
    DateTimeOffset WallClock,
    string? ActingHumanId,
    int? ApproversNotified);

/// <summary>One approval event (story 06).</summary>
/// <param name="Kind"><see cref="ReleaseAuditKinds.ApprovalRequested"/>, <see cref="ReleaseAuditKinds.ApprovalApproved"/> or <see cref="ReleaseAuditKinds.ApprovalReturned"/>.</param>
/// <param name="ApprovalId">The approval record.</param>
/// <param name="ScenarioTime">When it happened, in scenario time.</param>
/// <param name="WallClock">When it happened, server wall clock.</param>
/// <param name="ActingHumanId">The human behind it (the requester, or the approver for a decision).</param>
/// <param name="ApproverHumanId">The approver, for a decision.</param>
/// <param name="LatencySec">Seconds since the approval was requested (0 for the request).</param>
/// <param name="NoteLength">The return note's length (never the note), for a return.</param>
public sealed record ReleaseApprovalEntry(
    string Kind,
    Guid ApprovalId,
    DateTimeOffset ScenarioTime,
    DateTimeOffset WallClock,
    string? ActingHumanId,
    string? ApproverHumanId,
    double? LatencySec,
    int? NoteLength);

/// <summary>The audit entry kinds (wire literals of the evaluator DTO).</summary>
public static class ReleaseAuditKinds
{
    /// <summary>An embargo was set.</summary>
    public const string EmbargoSet = "set";

    /// <summary>An embargo was cancelled.</summary>
    public const string EmbargoCancelled = "cancelled";

    /// <summary>
    /// The embargo came due and the runner's publish was refused; the release went back to draft. Read by the evaluation
    /// service itself from the funnel's <c>content_schedule_failed</c>, never by an <see cref="IReleaseAuditReader"/>, so it
    /// survives story 06 replacing the reader.
    /// </summary>
    public const string EmbargoRefused = "refused";

    /// <summary>Approval was requested.</summary>
    public const string ApprovalRequested = "requested";

    /// <summary>The release was approved.</summary>
    public const string ApprovalApproved = "approved";

    /// <summary>The release was returned with a note.</summary>
    public const string ApprovalReturned = "returned";
}
