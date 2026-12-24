namespace Pulse.WebApi.Features.Press.Contracts;

// Press-room story 06 (#742): the read the author view needs from the approval records. Story 04's author service and story
// 05's publish verbs depend on this interface, never on story 06's implementation. Resolved in the request's exercise scope;
// it takes no exercise id (XC-001).

/// <summary>
/// The approval phase of each release, derived from its <c>PressReleaseEvent</c> rows (the latest approval-lifecycle row
/// decides). <c>pending_approval</c> and <c>returned</c> are E5 states on a foundation <c>draft</c>, never new
/// <c>ContentStatus</c> values (PC-2).
/// </summary>
public interface IReleaseApprovalStates
{
    /// <summary>The approval state of each of <paramref name="releaseIds"/> that has one, in the resolved exercise.</summary>
    /// <param name="releaseIds">The release ids.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Release id to state; a release with no approval history is absent.</returns>
    Task<IReadOnlyDictionary<Guid, ReleaseApprovalState>> ReadAsync(
        IReadOnlyCollection<Guid> releaseIds, CancellationToken cancellationToken = default);
}

/// <summary>Where a release stands in the approval flow.</summary>
public enum ReleaseApprovalPhase
{
    /// <summary>No open approval (never requested, or closed by an embargo cancel or a staff bypass).</summary>
    None,

    /// <summary>Requested and waiting for an approver.</summary>
    Pending,

    /// <summary>Returned to the author with a note.</summary>
    Returned,

    /// <summary>Approved (the approval stays valid only while the content is unchanged).</summary>
    Approved,
}

/// <summary>A release's approval state, participant-safe facts only (no wall clock, no human ids).</summary>
/// <param name="Phase">The phase.</param>
/// <param name="ApprovalId">The approval the phase belongs to, or null for <see cref="ReleaseApprovalPhase.None"/>.</param>
/// <param name="ReleaseVersion">The release version when the deciding row was written.</param>
/// <param name="ReturnNote">The return note while <see cref="ReleaseApprovalPhase.Returned"/>, else null.</param>
public sealed record ReleaseApprovalState(
    ReleaseApprovalPhase Phase, Guid? ApprovalId, int ReleaseVersion, ReleaseReturnNoteDto? ReturnNote)
{
    /// <summary>No approval history.</summary>
    public static ReleaseApprovalState None { get; } = new(ReleaseApprovalPhase.None, null, 0, null);
}
