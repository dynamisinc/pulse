namespace Pulse.WebApi.Features.Press.Contracts;

// Press-room story 05 (#741): the seams the publish verbs call that story 06 (approval, #742) implements. Each has a default
// registered by AddPress() with TryAdd, so story 06 replaces it by registering its own (before AddPress(), or with
// RemoveAll + add). Each runs in the request's exercise scope; none takes an exercise id (XC-001).

/// <summary>
/// Whether release approval is on for an org (PRS-016; story 06's per-exercise routing and per-org defaults). The ONE read
/// story 05 needs from the approval settings: cancel-embargo notifies approvers only when it is on. Default: off for every
/// org (<see cref="ApprovalOffPressApprovalSettings"/>).
/// </summary>
public interface IPressApprovalSettings
{
    /// <summary>Whether releases issued as <paramref name="orgPersonaId"/> need approval in the resolved exercise.</summary>
    /// <param name="orgPersonaId">The organization persona.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>True when approval is on for the org; false when it is off or the org is unknown.</returns>
    Task<bool> IsApprovalRequiredAsync(Guid orgPersonaId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Which of <paramref name="orgPersonaIds"/> need approval (story 06: one settings read for a list). The default asks
    /// <see cref="IsApprovalRequiredAsync"/> once per org.
    /// </summary>
    /// <param name="orgPersonaIds">The organization personas.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The orgs that need approval.</returns>
    async Task<IReadOnlySet<Guid>> RequiredOrgsAsync(IEnumerable<Guid> orgPersonaIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(orgPersonaIds);
        var required = new HashSet<Guid>();
        foreach (var org in orgPersonaIds.Distinct())
        {
            if (await IsApprovalRequiredAsync(org, cancellationToken))
            {
                required.Add(org);
            }
        }

        return required;
    }
}

/// <summary>
/// Tells an org's approvers about a release event, wire-internally (D4-007 #3: a wire inbox badge, not a platform push).
/// Story 05 calls it when an embargo is cancelled on an org whose approval is on; story 06 implements it (and may add the
/// approval-request notices it needs). Default: tells no one (<see cref="NoOpApprovalNotifier"/>).
/// </summary>
/// <remarks>
/// Any rows it writes are STAGED on the request's scoped <c>PulseDbContext</c>, never saved: the caller saves them in the
/// same unit of work as the cancel's telemetry event.
/// </remarks>
public interface IApprovalNotifier
{
    /// <summary>Notifies the org's approvers that an embargo was cancelled.</summary>
    /// <param name="cancelled">What was cancelled, by whom, when.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How many approvers were notified (the <c>approversNotified</c> of <c>press_embargo_cancelled</c>).</returns>
    Task<int> NotifyEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default);
}

/// <summary>
/// The release audit trail (D4-002 sign-off #2): story 06's <c>PressReleaseEvent</c> rows (migration M2). Story 05 records a
/// cancelled embargo ("embargo cancelled by {human} at {scenario time}"). Default: records nothing
/// (<see cref="NoOpPressAuditTrail"/>) until story 06 lands the entity.
/// </summary>
/// <remarks>
/// The row is STAGED on the request's scoped <c>PulseDbContext</c>, never saved: the caller saves it in the same unit of work
/// as the cancel's telemetry event, so the audit row and the event land together or not at all.
/// </remarks>
public interface IPressAuditTrail
{
    /// <summary>Stages the audit row for a cancelled embargo.</summary>
    /// <param name="cancelled">What was cancelled, by whom, when.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task that completes when the row is staged.</returns>
    Task RecordEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default);
}

/// <summary>A cancelled embargo, as the audit trail and the approval notifier see it. Ids and times only.</summary>
/// <param name="ExerciseId">The resolved exercise (from the release, never the client).</param>
/// <param name="ContentItemId">The release, now back to <c>draft</c>.</param>
/// <param name="OrgPersonaId">The org it is issued as.</param>
/// <param name="ActingHumanId">The human who cancelled it (COR-018).</param>
/// <param name="ScheduledScenarioTime">The embargo time that was cancelled.</param>
/// <param name="ScenarioTime">When it was cancelled, in scenario time (COR-053).</param>
/// <param name="WallClock">When it was cancelled, server wall clock (staff audit only).</param>
public sealed record EmbargoCancelled(
    Guid ExerciseId,
    Guid ContentItemId,
    Guid OrgPersonaId,
    string ActingHumanId,
    DateTimeOffset ScheduledScenarioTime,
    DateTimeOffset ScenarioTime,
    DateTimeOffset WallClock);
