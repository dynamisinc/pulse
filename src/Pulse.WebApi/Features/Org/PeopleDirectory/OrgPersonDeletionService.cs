namespace Pulse.WebApi.Features.Org.PeopleDirectory;

using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.Enrollments;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// Deletes a person of the caller's organization (#885, identity-auth-roles/30): <c>DELETE /api/org/people/{personId}</c>,
/// org admin only, on an org-scope session.
/// </summary>
/// <remarks>
/// <para>
/// <b>A soft delete, history kept (D-885-1, D-885-2).</b> The row stays, so every history row that names the person stays
/// attributable, and the display name is KEPT (on the person and the staff facet: the AAR exports read it). Only the
/// sign-in identity goes: <see cref="Person.DeletedAt"/> is set, <see cref="Person.DisabledAt"/> too (so every existing
/// sign-in, refresh and mint check refuses them), the email and password hash are nulled (the address can be invited
/// again as a NEW person), every invite / reset link is voided, every org-sign-in choice removed, every session (any
/// scope) revoked, and every live staff enrollment soft-deleted exactly as a single removal does (last-planner guard,
/// lead released, XC-004 + org audit per exercise). There is no hard delete, even of a never-used person.
/// </para>
/// <para>
/// <b>Refusals.</b> A missing, foreign-org or already-deleted person is the bare 404. An admin may not delete
/// themselves (<c>409 cannot-delete-self</c>); another org admin is <c>409 target-is-org-admin</c> until their admin
/// grant is revoked (D-885-3, W5). Those two make the last-org-admin rule unreachable here: the caller is re-checked under
/// lock as an enabled org admin and is never the target, so a delete can never leave the organization without one. An
/// exercise's last planner is <c>409 last-planner</c>, and nothing is written.
/// </para>
/// <para>
/// <b>Locks.</b> The caller (the #840 conditional re-check) and the target are locked one statement each in
/// <see cref="PersonSessionLock.InLockOrder"/>, before anything is read or swept; then each exercise's planner rows, in
/// exercise-id order. A deadlock is retried once from the top, then answered <c>409 concurrent-change</c>; never after
/// the commit. Hub connections are cut and swamped mode turned off after the commit.
/// </para>
/// <para>
/// <b>Audit.</b> One <see cref="OrgAuditEvent"/> <see cref="DeletedKind"/> (counts only: no name, no address), plus the
/// per-exercise enrollment-removal records, all in the same unit of work.
/// </para>
/// </remarks>
public sealed partial class OrgPersonDeletionService
{
    /// <summary>Org-audit kind: a person was deleted.</summary>
    public const string DeletedKind = "org.person.deleted";

    /// <summary>409: an org admin may not delete themselves.</summary>
    public const string CannotDeleteSelfError = "cannot-delete-self";

    private readonly PulseDbContext _dbContext;
    private readonly StaffCallerContext _staffCaller;
    private readonly EnrollmentService _enrollments;
    private readonly ISessionConnectionRevoker _connectionRevoker;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<OrgPersonDeletionService> _logger;

    // Set the moment the delete commits: a deadlock surfacing after it must never re-run the committed delete.
    private bool _changeCommitted;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="staffCaller">The resolved staff caller.</param>
    /// <param name="enrollments">Stages the enrollment removals in this unit of work (same scoped context).</param>
    /// <param name="connectionRevoker">Cuts the live hub connections of the revoked sessions.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Logs a post-commit connection cut that failed.</param>
    public OrgPersonDeletionService(
        PulseDbContext dbContext,
        StaffCallerContext staffCaller,
        EnrollmentService enrollments,
        ISessionConnectionRevoker connectionRevoker,
        TimeProvider timeProvider,
        ILogger<OrgPersonDeletionService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(staffCaller);
        ArgumentNullException.ThrowIfNull(enrollments);
        ArgumentNullException.ThrowIfNull(connectionRevoker);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _staffCaller = staffCaller;
        _enrollments = enrollments;
        _connectionRevoker = connectionRevoker;
        _timeProvider = timeProvider;
        _logger = logger ?? NullLogger<OrgPersonDeletionService>.Instance;
    }

    /// <summary>Deletes one person of the caller's organization.</summary>
    /// <param name="personId">The person (route value).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome (<see cref="OrgPeopleOutcome.Ok"/> carries no body: the endpoint answers 204).</returns>
    public async Task<OrgPersonDeletionResult> DeleteAsync(Guid personId, CancellationToken cancellationToken = default)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await DeleteOnceAsync(personId, cancellationToken);
            }
            catch (Exception exception) when (SqlDeadlock.IsDeadlock(exception) && !_changeCommitted)
            {
                _dbContext.ChangeTracker.Clear();
                if (attempt >= 2)
                {
                    return OrgPersonDeletionResult.Conflict(OrgPeopleService.ConcurrentChangeError);
                }
            }
        }
    }

    private async Task<OrgPersonDeletionResult> DeleteOnceAsync(Guid personId, CancellationToken cancellationToken)
    {
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return OrgPersonDeletionResult.Unauthenticated();
        }

        if (!ExerciseAdminRoles.IsOrgAdmin(caller.Role) || !caller.IsOrgScope)
        {
            return OrgPersonDeletionResult.Forbidden();
        }

        var tenant = caller.OrganizationId;
        var now = _timeProvider.GetUtcNow();
        var actor = new StaffChangeActor(caller.StaffUserId, caller.Role, caller.SessionId);
        List<Guid> revokedSessionIds;
        IReadOnlyList<StagedEnrollmentRemoval> removed;

        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            _ = await _dbContext.People.FirstOrDefaultAsync(p => p.Id == personId, cancellationToken); // MUTATION M2: pre-lock read
            // The caller (#840: only while still an enabled org admin of this organization) and the target, one
            // statement each in the global order, before anything is read or swept (#839: serializes against a mint).
            foreach (var lockedId in PersonSessionLock.InLockOrder(caller.StaffUserId, personId))
            {
                if (lockedId == caller.StaffUserId)
                {
                    await PersonSessionLock.LockAsync(_dbContext, lockedId, tenant, cancellationToken); // MUTATION M3
                    if (lockedId == Guid.Empty)
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPersonDeletionResult.Forbidden();
                    }
                }
                else
                {
                    // MUTATION M1: the target is not locked.
                }
            }

            // The bare-404 pattern: another customer's person, a missing id and an already-deleted person are alike.
            var person = await _dbContext.People
                .InOrganization(tenant)
                .FirstOrDefaultAsync(p => p.Id == personId && p.DeletedAt == null, cancellationToken);
            if (person is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return OrgPersonDeletionResult.NotFound();
            }

            if (person.Id == caller.StaffUserId)
            {
                await transaction.RollbackAsync(cancellationToken);
                return OrgPersonDeletionResult.Conflict(CannotDeleteSelfError);
            }

            // D-885-3 / W5: another org admin (enabled or not) is deleted only once their grant has been revoked.
            if (Person.IsOrgAdmin(person.OrgRole))
            {
                await transaction.RollbackAsync(cancellationToken);
                return OrgPersonDeletionResult.Conflict(OrgPeopleService.TargetIsOrgAdminError);
            }

            // Every live staff enrollment, as a single removal does it; the last-planner guard refuses the whole delete.
            var (refusal, staged) = await _enrollments.StageRemoveAllStaffEnrollmentsAsync(caller, person.Id, tenant, now, cancellationToken);
            if (refusal is not null)
            {
                await transaction.RollbackAsync(cancellationToken);
                _dbContext.ChangeTracker.Clear();
                return refusal.Outcome == EnrollmentOutcome.Forbidden
                    ? OrgPersonDeletionResult.Forbidden()
                    : OrgPersonDeletionResult.Conflict(refusal.Error ?? EnrollmentService.LastPlannerError);
            }

            removed = staged;

            // The sign-in identity goes; the name (and so every history row's attribution) stays (D-885-1).
            person.DeletedAt = now;
            person.DisabledAt ??= now;
            person.Email = null;
            person.PasswordHash = null;
            person.LockedOutUntil = null;
            person.FailedLoginCount = 0;

            var voided = await CredentialTokenService.StageCredentialChangeInvalidationAsync(
                _dbContext, CredentialSubject.ForPerson(person.Id), tenant, now, cancellationToken);
            await OrgStaffLoginService.StageCredentialChangeInvalidationAsync(_dbContext, person.Id, cancellationToken);
            revokedSessionIds = await PersonSessionRevoker.StageRevokeAsync(
                _dbContext, person.Id, PersonSessionScope.All, now, cancellationToken);

            StaffChangeRecorder.Stage(
                _dbContext,
                tenant,
                actor,
                person.Id,
                DeletedKind,
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"{{\"actorRole\":{JsonSerializer.Serialize(caller.Role)},\"sessionsRevoked\":{revokedSessionIds.Count}," +
                    $"\"tokensVoided\":{voided},\"enrollmentsRemoved\":{removed.Count}}}"),
                now);

            try
            {
                await _dbContext.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateException exception) when (EnrollmentService.IsRevokedLeadViolation(exception))
            {
                // Defence in depth, as the single removal does: the guard X-locks and re-reads each enrollment and
                // releases its lead first, so this should not happen. If the database still refuses a removed lead,
                // nothing was written: a 409 the admin can retry, never a 500.
                await transaction.RollbackAsync(cancellationToken);
                _dbContext.ChangeTracker.Clear();
                return OrgPersonDeletionResult.Conflict(OrgPeopleService.ConcurrentChangeError);
            }

            await transaction.CommitAsync(cancellationToken);
            _changeCommitted = true;
        }

        // After the commit, on CancellationToken.None: a committed delete is never half-applied to the engine or the hub.
        await _enrollments.FinishRemovalsAfterCommitAsync(caller, removed, now, CancellationToken.None);
        await CutRevokedConnectionsAfterCommitAsync(revokedSessionIds);
        return OrgPersonDeletionResult.Deleted();
    }

    private async Task CutRevokedConnectionsAfterCommitAsync(List<Guid> revoked)
    {
        if (revoked.Count == 0)
        {
            return;
        }

        try
        {
            await _connectionRevoker.RevokeAsync(revoked, CancellationToken.None);
        }
        catch (Exception exception)
        {
            LogConnectionCutFailed(revoked.Count, exception);
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "{Count} revoked session(s) could not have their live connections cut; the person delete has committed.")]
    private partial void LogConnectionCutFailed(int count, Exception exception);
}

/// <summary>The result of <see cref="OrgPersonDeletionService.DeleteAsync"/>.</summary>
public sealed class OrgPersonDeletionResult
{
    private OrgPersonDeletionResult(OrgPeopleOutcome outcome, string? error)
    {
        Outcome = outcome;
        Error = error;
    }

    /// <summary>Which outcome occurred (<see cref="OrgPeopleOutcome.Ok"/> = deleted, 204).</summary>
    public OrgPeopleOutcome Outcome { get; }

    /// <summary>The 409 error code.</summary>
    public string? Error { get; }

    /// <summary>Deleted (204).</summary>
    /// <returns>The result.</returns>
    public static OrgPersonDeletionResult Deleted() => new(OrgPeopleOutcome.Ok, null);

    /// <summary>A 401.</summary>
    /// <returns>The result.</returns>
    public static OrgPersonDeletionResult Unauthenticated() => new(OrgPeopleOutcome.Unauthenticated, null);

    /// <summary>A 403.</summary>
    /// <returns>The result.</returns>
    public static OrgPersonDeletionResult Forbidden() => new(OrgPeopleOutcome.Forbidden, null);

    /// <summary>The bare 404.</summary>
    /// <returns>The result.</returns>
    public static OrgPersonDeletionResult NotFound() => new(OrgPeopleOutcome.NotFound, null);

    /// <summary>A 409.</summary>
    /// <param name="error">The error code.</param>
    /// <returns>The result.</returns>
    public static OrgPersonDeletionResult Conflict(string error) => new(OrgPeopleOutcome.Conflict, error);
}
