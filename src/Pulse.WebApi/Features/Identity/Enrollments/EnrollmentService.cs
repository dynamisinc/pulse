namespace Pulse.WebApi.Features.Identity.Enrollments;

using System.Globalization;
using System.Text.Json;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// Staff-enrollment administration (identity-auth-roles/16, ADMIN-IDENTITY-MODEL §1.1): grant a staff role, change
/// or remove it, and set the exercise's lead controller. Every change revokes, in the SAME transaction, the live
/// sessions that were minted from the grant it changed (role change / removal — a LEAD change is not a grant change and
/// revokes nothing; <c>Session.isLead</c> is read live), and is recorded twice in the same unit of work — an XC-004
/// <see cref="TelemetryEvent"/> on the exercise and an <see cref="OrgAuditEvent"/> on the organization (§7.5).
/// </summary>
/// <remarks>
/// <para>
/// <b>Who may act.</b> A <c>planner</c> on THE exercise (their exercise-bound session's resolved scope) or an org
/// admin (an org-scope session, any exercise of their own organization). Anyone else is refused (403) before a target
/// is looked up, so a refusal discloses nothing about existence.
/// </para>
/// <para>
/// <b>Isolation (always-Critical).</b> A planner's reads go through the central exercise filter, so another
/// exercise's enrollment is simply invisible; an org admin's are cross-exercise by design and bounded by an
/// <c>InOrganization</c> join on <see cref="Exercise"/>. Either way a foreign id is the same bare 404 as a missing
/// one. Scope is never read from the request body.
/// </para>
/// <para>
/// A1 mapped the lead route (<c>PUT /api/staff/enrollments/{id}/lead</c>); story 20 (A2) maps grant / change / revoke
/// and the staff-list read (<see cref="EnrollmentEndpoints"/>). They enforce one-role-per-exercise (409
/// <c>conflicting-enrollment</c>), the grant-revoke rule, and the last-planner guard (409 <c>last-planner</c>).
/// </para>
/// <para>
/// <b>Losing the lead (M-002 / M-1).</b> Swamped mode lives in the in-memory engine autonomy registry, outside this
/// unit of work, so it is turned OFF only AFTER the enrollment change commits — a failed save never lowers autonomy for
/// a change that did not happen. The flip is idempotent (OFF is a fixed point), runs on every committed lead release,
/// and a failure is logged, never surfaced: the grant change has already committed. Its record is split by what each
/// half describes: the <c>enrollment.lead.released</c> event + audit are part of the enrollment change and are staged
/// in the SAME unit of work; the <c>engine.swamped-mode.turned-off</c> event + audit describe the in-memory flip, so
/// they are written after the flip (a second, small save) and are written only when the flip really turned swamped mode off. A failed flip therefore
/// leaves no "turned off" record claiming otherwise, and a failed follow-up save is logged without failing the request.
/// </para>
/// </remarks>
public sealed partial class EnrollmentService
{
    /// <summary>The 409 error code for a second enrollment of one person in one exercise.</summary>
    public const string ConflictingEnrollmentError = "conflicting-enrollment";

    /// <summary>The 409 error code for a lead target that is not a controller.</summary>
    public const string NotAControllerError = "not-a-controller";

    /// <summary>The 409 error code for a lead change that lost a race with another (the one-lead unique index).</summary>
    public const string LeadConflictError = "lead-conflict";

    /// <summary>
    /// The 409 error code for a revoke that raced a concurrent lead change (Gate-1 S-003): the row became the lead after it
    /// was read, so the soft delete was refused by <c>CK_Enrollments_DeletedAt_NotLead</c> and NOTHING was saved — and
    /// for a lead change that raced a revoke or a role change of its target (adversarial review W1 on #665). Retry.
    /// Since story 20 the last-planner guard locks and re-reads a revoke's target first, so on that path it is defence
    /// in depth.
    /// </summary>
    public const string LeadChangedRetryError = "lead-changed-retry";

    /// <summary>409: the change lost a deadlock twice to a concurrent change; nothing changed, retry.</summary>
    public const string ConcurrentChangeError = "concurrent-change";

    /// <summary>
    /// The 409 error code for a removal or role change that would leave the exercise with NO active planner (story 20,
    /// ADMIN-IDENTITY-MODEL §8.2 "cannot remove the last planner"). Counted under a lock in the same transaction as the
    /// write, so two planners removing each other concurrently can never both succeed.
    /// </summary>
    public const string LastPlannerError = "last-planner";

    /// <summary>The XC-004 event type of a lead released because its holder lost the controller grant.</summary>
    public const string LeadReleasedEventType = StaffChangeEventTypes.LeadReleased;

    /// <summary>The XC-004 event type of swamped mode turned off because the exercise lost its lead.</summary>
    public const string SwampedModeOffEventType = StaffChangeEventTypes.SwampedModeTurnedOff;

    /// <summary>The org-audit kind of a lead released because its holder lost the controller grant.</summary>
    public const string LeadReleasedAuditKind = "org.enrollment.lead-released";

    /// <summary>The org-audit kind of swamped mode turned off because the exercise lost its lead.</summary>
    public const string SwampedModeOffAuditKind = "org.engine.swamped-mode-off";

    /// <summary>The swamped-off <c>reason</c> recorded when a lead transfer demotes the previous lead.</summary>
    public const string LeadTransferredReason = "lead-transferred";

    /// <summary>The XC-004 event type of a lead change.</summary>
    public const string LeadChangedEventType = StaffChangeEventTypes.LeadChanged;

    /// <summary>The XC-004 event type of a grant.</summary>
    public const string GrantedEventType = StaffChangeEventTypes.EnrollmentGranted;

    /// <summary>The XC-004 event type of a role change.</summary>
    public const string RoleChangedEventType = StaffChangeEventTypes.EnrollmentRoleChanged;

    /// <summary>The XC-004 event type of a removal.</summary>
    public const string RevokedEventType = StaffChangeEventTypes.EnrollmentRevoked;

    /// <summary>The org-audit kind of a grant to someone else.</summary>
    public const string GrantedAuditKind = "org.enrollment.granted";

    /// <summary>The org-audit kind of a grant to oneself (ADMIN-IDENTITY-MODEL §1.1 "enroll themselves (audited)").</summary>
    public const string SelfGrantedAuditKind = "org.enrollment.self-granted";

    /// <summary>The org-audit kind of a role change.</summary>
    public const string RoleChangedAuditKind = "org.enrollment.role-changed";

    /// <summary>The org-audit kind of a removal.</summary>
    public const string RevokedAuditKind = "org.enrollment.revoked";

    /// <summary>The org-audit kind of a lead change.</summary>
    public const string LeadSetAuditKind = "org.enrollment.lead-set";

    private const string EnrollmentEntityType = "enrollment";
    private const int DuplicateKeyErrorNumber = 2601;
    private const int UniqueConstraintErrorNumber = 2627;
    private const int CheckConstraintErrorNumber = 547;
    private const string LeadNotRevokedConstraint = "CK_Enrollments_DeletedAt_NotLead";

    private readonly PulseDbContext _dbContext;

    // #858 review: set the moment a change commits. A deadlock surfacing AFTER that (a post-commit read or record) must
    // never re-run the committed change, so the retry only ever replays work that was rolled back.
    private bool _changeCommitted;
    private readonly StaffCallerContext _staffCaller;
    private readonly IExerciseContext _exerciseContext;
    private readonly TimeProvider _timeProvider;
    private readonly ISwampedModeSwitch _swampedMode;
    private readonly ISessionConnectionRevoker _connectionRevoker;
    private readonly ILogger<EnrollmentService> _logger;
    private readonly IExerciseClock? _clock;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="staffCaller">The resolved staff caller (role and tenant from the caller's own session).</param>
    /// <param name="exerciseContext">The resolved exercise scope (a planner's exercise).</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="swampedMode">The OFF-only swamped-mode seam used when an exercise loses its lead.</param>
    /// <param name="connectionRevoker">Cuts the live hub connections of the sessions a grant change revokes.</param>
    /// <param name="logger">Logs a post-commit swamped-mode flip that failed (never surfaced to the caller).</param>
    /// <param name="clock">
    /// The scenario clock — read only for the swamped-off record's <c>scenarioMinute</c> (omitted when absent or not
    /// started; #618 aligned the payload shape across every swamped-off path).
    /// </param>
    public EnrollmentService(
        PulseDbContext dbContext,
        StaffCallerContext staffCaller,
        IExerciseContext exerciseContext,
        TimeProvider timeProvider,
        ISwampedModeSwitch swampedMode,
        ISessionConnectionRevoker connectionRevoker,
        ILogger<EnrollmentService>? logger = null,
        IExerciseClock? clock = null)
    {
        _logger = logger ?? NullLogger<EnrollmentService>.Instance;
        _clock = clock;
        ArgumentNullException.ThrowIfNull(swampedMode);
        ArgumentNullException.ThrowIfNull(connectionRevoker);
        _swampedMode = swampedMode;
        _connectionRevoker = connectionRevoker;
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(staffCaller);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _staffCaller = staffCaller;
        _exerciseContext = exerciseContext;
        _timeProvider = timeProvider;
    }

    /// <summary>
    /// Makes enrollment <paramref name="enrollmentId"/> the exercise's lead controller and clears the previous lead in
    /// ONE statement (so the filtered unique index never sees two leads or a half-applied swap). A lead change is not a
    /// grant change: no session is revoked — <c>Session.isLead</c> is read live from the enrollment.
    /// </summary>
    /// <param name="enrollmentId">The target enrollment (route value).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public Task<EnrollmentResult> SetLeadAsync(Guid enrollmentId, CancellationToken cancellationToken = default) =>
        RetryOnDeadlockAsync(() => SetLeadOnceAsync(enrollmentId, cancellationToken));

    private async Task<EnrollmentResult> SetLeadOnceAsync(Guid enrollmentId, CancellationToken cancellationToken)
    {
        // Planners only: an org admin acts through their own (planner) enrollment, not an org-scope twin.
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return EnrollmentResult.Unauthenticated();
        }

        if (caller.IsOrgScope || !string.Equals(caller.Role, EnrollmentRoles.Planner, StringComparison.OrdinalIgnoreCase))
        {
            return EnrollmentResult.Forbidden();
        }

        var target = await FindReachableAsync(caller, enrollmentId, cancellationToken);
        if (target is null)
        {
            return EnrollmentResult.NotFound();
        }

        var (enrollment, exercise) = target.Value;
        if (!string.Equals(enrollment.Role, EnrollmentRoles.Controller, StringComparison.Ordinal))
        {
            return EnrollmentResult.Conflict(NotAControllerError);
        }

        if (enrollment.IsLead)
        {
            // Already the lead: nothing changes, so nothing is recorded.
            return EnrollmentResult.Ok(enrollment);
        }

        var now = _timeProvider.GetUtcNow();

        // org-scope-exempt(TenantChecked): exercise.Id was just resolved inside the caller's own scope and organization
        // (FindReachableAsync), so this reads only that one exercise's current lead (for the audit payload).
        var previousLeadId = await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .AsNoTracking()
            .Where(e => e.ExerciseId == exercise.Id && e.IsLead)
            .Select(e => (Guid?)e.Id)
            .FirstOrDefaultAsync(cancellationToken);

        try
        {
            await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

            // W-002 (#840): the caller's own person (still enabled) and planner grant, re-checked and locked in this
            // transaction, person row first.
            if (await LockCallerAndTargetPeopleAsync(caller, targetPersonId: null, exercise.OrganizationId, cancellationToken) is { } stalePerson)
            {
                return stalePerson;
            }

            // Then the exercise's, in the order a delete of the exercise takes them (#581).
            if (!await ExerciseRowLock.LockAsync(_dbContext, exercise.Id, exercise.OrganizationId, cancellationToken))
            {
                return EnrollmentResult.NotFound();
            }

            if (await LockCallerPlannerAsync(caller, exercise.Id, cancellationToken) is { } staleCaller)
            {
                return staleCaller;
            }

            // ONE statement: UPDATE … SET IsLead = CASE WHEN Id = @id THEN 1 ELSE 0 END
            //                WHERE ExerciseId = @exercise AND (IsLead = 1 OR Id = @id).
            // org-scope-exempt(TenantChecked): the same caller-reachable exercise as above.
            var updated = await _dbContext.Enrollments
                .IgnoreQueryFilters()
                .Active()
                .Where(e => e.ExerciseId == exercise.Id && (e.IsLead || e.Id == enrollment.Id))
                .ExecuteUpdateAsync(set => set.SetProperty(e => e.IsLead, e => e.Id == enrollment.Id), cancellationToken);

            // Adversarial review W1 (#665): a revoke that landed between FindReachableAsync and the statement above leaves
            // the target out of the Active() set, so it was NOT made lead (and, if there was a previous lead, that lead was
            // demoted). Confirm inside the transaction that the target IS now the live lead; otherwise roll everything back
            // and ask the caller to retry. Our UPDATE holds the target's row lock until commit, so a revoke cannot slip in
            // after this check.
            // org-scope-exempt(TenantChecked): keyed by the ALREADY-AUTHORIZED enrollment id (resolved inside the caller's own
            // scope and organization by FindReachableAsync) and read inside the same transaction as the UPDATE above.
            var targetIsLead = updated > 0 && await _dbContext.Enrollments
                .IgnoreQueryFilters()
                .Active()
                .AsNoTracking()
                .AnyAsync(e => e.Id == enrollment.Id && e.IsLead, cancellationToken);
            if (!targetIsLead)
            {
                await transaction.RollbackAsync(cancellationToken);
                _dbContext.ChangeTracker.Clear();
                return EnrollmentResult.Conflict(LeadChangedRetryError);
            }

            // The statement above already wrote it; mirror it on the tracked entity WITHOUT marking it modified (W1: setting
            // OriginalValue alone leaves IsModified set, which re-wrote IsLead = 1 in SaveChanges).
            var isLead = _dbContext.Entry(enrollment).Property(e => e.IsLead);
            isLead.CurrentValue = true;
            isLead.OriginalValue = true;
            isLead.IsModified = false;

            var payload = string.Create(
                CultureInfo.InvariantCulture,
                $"{{\"enrollmentId\":{JsonSerializer.Serialize(enrollment.Id.ToString())}," +
                $"\"previousLeadEnrollmentId\":{JsonSerializer.Serialize(previousLeadId?.ToString())}}}");

            Record(caller, exercise, enrollment, LeadChangedEventType, LeadSetAuditKind, payload, now);

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            _changeCommitted = true;
        }
        catch (DbUpdateException exception) when (IsUniqueKeyViolation(exception))
        {
            _dbContext.ChangeTracker.Clear();
            return EnrollmentResult.Conflict(LeadConflictError);
        }
        catch (SqlException exception) when (exception.Number is DuplicateKeyErrorNumber or UniqueConstraintErrorNumber)
        {
            // ExecuteUpdate surfaces the index violation as a raw SqlException (a concurrent lead change won the race).
            _dbContext.ChangeTracker.Clear();
            return EnrollmentResult.Conflict(LeadConflictError);
        }
        catch (DbUpdateException exception) when (IsLeadCheckViolation(exception.InnerException as SqlException))
        {
            // W1: the lead / revoke / role CHECKs refused a write that raced a concurrent change — never a 500.
            _dbContext.ChangeTracker.Clear();
            return EnrollmentResult.Conflict(LeadChangedRetryError);
        }
        catch (SqlException exception) when (IsLeadCheckViolation(exception))
        {
            // The same, surfaced raw by ExecuteUpdate (e.g. the target stopped being a controller in between).
            _dbContext.ChangeTracker.Clear();
            return EnrollmentResult.Conflict(LeadChangedRetryError);
        }

        // PROVIDER-GOVERNANCE §8: demoting the lead turns swamped mode off. A TRANSFER demotes the previous lead, and the
        // exercise still has a lead afterwards, so the no-lead heal never catches it: without this the new lead would
        // inherit timeout auto-send they never turned on (adversarial review W1 on #642).
        await TurnSwampedModeOffAfterCommitAsync(
            caller, exercise, enrollment, leadReleased: previousLeadId is not null, now, cancellationToken, reason: LeadTransferredReason);

        return EnrollmentResult.Ok(enrollment);
    }

    /// <summary>
    /// Grants <paramref name="personId"/> a STAFF role in <paramref name="exerciseId"/>. A second enrollment of the same
    /// person in the same exercise (any role) is refused with 409 <see cref="ConflictingEnrollmentError"/> — by this
    /// check and, under a race, by the database's unique index. Creates the person's staff facet if they have none.
    /// </summary>
    /// <param name="exerciseId">The exercise (a planner's own resolved exercise, or one of an org admin's org).</param>
    /// <param name="personId">
    /// The person to enroll (must belong to the exercise's organization and be enabled — a disabled person is the same bare
    /// 404 as a missing one, so the refusal reveals nothing new); <c>null</c> (a request that omitted it) is a 400, judged
    /// only after the caller is authorized.
    /// </param>
    /// <param name="role">The staff role: planner, controller or evaluator.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public Task<EnrollmentResult> GrantAsync(
        Guid exerciseId,
        Guid? personId,
        string? role,
        CancellationToken cancellationToken = default) =>
        RetryOnDeadlockAsync(() => GrantOnceAsync(exerciseId, personId, role, cancellationToken));

    private async Task<EnrollmentResult> GrantOnceAsync(
        Guid exerciseId,
        Guid? personId,
        string? role,
        CancellationToken cancellationToken)
    {
        var authorization = await AuthorizeAsync(cancellationToken);
        if (authorization.Refusal is { } refusal)
        {
            return refusal;
        }

        var caller = authorization.Caller!;
        if (!EnrollmentRoles.TryNormalizeStaffRole(role, out var staffRole))
        {
            // Participant-role enrollments are created with their account (roster / account provisioning) — a
            // participant enrollment always has an account, a staff one never does.
            return EnrollmentResult.Invalid("role must be a staff role: planner, controller or evaluator.");
        }

        if (personId is not { } requestedPersonId)
        {
            return EnrollmentResult.Invalid("personId is required.");
        }

        var exercise = await FindReachableExerciseAsync(caller, exerciseId, cancellationToken);
        if (exercise is null)
        {
            return EnrollmentResult.NotFound();
        }

        // W-002 (#840): the grant commits in one transaction that first re-checks (and locks) the caller's own planner
        // grant, so a planner demoted or removed while this request is in flight cannot still grant. #885: the TARGET's
        // person row is locked too, before it is read, so a concurrent disable or delete either committed first (the
        // read below sees it: 404) or waits until this grant commits (and then removes the enrollment it made).
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        if (await LockCallerAndTargetPeopleAsync(caller, requestedPersonId, exercise.OrganizationId, cancellationToken) is { } stalePerson)
        {
            return stalePerson;
        }

        // The exercise may have been deleted since the read above (#581).
        if (!await ExerciseRowLock.LockAsync(_dbContext, exercise.Id, exercise.OrganizationId, cancellationToken))
        {
            return EnrollmentResult.NotFound();
        }

        if (await LockCallerPlannerAsync(caller, exercise.Id, cancellationToken) is { } staleCaller)
        {
            return staleCaller;
        }

        // The person must belong to the exercise's own organization — a cross-tenant person is the bare 404 — and must be
        // enabled: a disabled person cannot sign in, so granting them a role is refused with that SAME bare 404 (no new
        // signal about who exists or is disabled), matching their absence from the Staff tab's candidates.
        var person = await _dbContext.People
            .InOrganization(exercise.OrganizationId)
            .FirstOrDefaultAsync(p => p.Id == requestedPersonId && p.DisabledAt == null && p.DeletedAt == null, cancellationToken);
        if (person is null)
        {
            return EnrollmentResult.NotFound();
        }

        // org-scope-exempt(TenantChecked): the exercise was just resolved inside the caller's own organization (or
        // scope) and the person inside the exercise's organization; this only asks whether the pair is enrolled.
        var alreadyEnrolled = await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .AnyAsync(e => e.ExerciseId == exercise.Id && e.PersonId == person.Id, cancellationToken);
        if (alreadyEnrolled)
        {
            return EnrollmentResult.Conflict(ConflictingEnrollmentError);
        }

        var now = _timeProvider.GetUtcNow();
        var enrollment = new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = exercise.Id,
            PersonId = person.Id,
            Role = staffRole,
            CreatedAt = now,
        };
        _dbContext.Enrollments.Add(enrollment);

        // The staff facet exists once the person holds any staff enrollment (shared key, §1.1).
        var hasFacet = await _dbContext.StaffUsers
            .InOrganization(exercise.OrganizationId)
            .AnyAsync(u => u.Id == person.Id, cancellationToken);
        if (!hasFacet)
        {
            _dbContext.StaffUsers.Add(new StaffUser
            {
                Id = person.Id,
                OrganizationId = person.OrganizationId,
                ExternalSubject = $"pulse|{person.Id:N}",
                DisplayName = person.DisplayName,
                CreatedAt = now,
            });
        }

        var auditKind = person.Id == caller.StaffUserId ? SelfGrantedAuditKind : GrantedAuditKind;
        Record(caller, exercise, enrollment, GrantedEventType, auditKind, RolePayload(staffRole, previousRole: null), now);

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            _changeCommitted = true;
        }
        catch (DbUpdateException exception) when (IsUniqueKeyViolation(exception))
        {
            _dbContext.ChangeTracker.Clear();
            return EnrollmentResult.Conflict(ConflictingEnrollmentError);
        }

        return EnrollmentResult.Ok(enrollment);
    }

    /// <summary>
    /// Changes a STAFF enrollment's role, revoking the person's live sessions on that exercise in the same unit of
    /// work (the grant they were minted from changed). A lead controller moved off <c>controller</c> loses the lead.
    /// Moving the exercise's ONLY active planner off <c>planner</c> (including oneself) is refused with 409
    /// <see cref="LastPlannerError"/>, counted under a lock in the same transaction as the write.
    /// </summary>
    /// <param name="enrollmentId">The target enrollment.</param>
    /// <param name="role">The new staff role.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public Task<EnrollmentResult> ChangeRoleAsync(Guid enrollmentId, string? role, CancellationToken cancellationToken = default) =>
        RetryOnDeadlockAsync(() => ChangeRoleOnceAsync(enrollmentId, role, cancellationToken));

    private async Task<EnrollmentResult> ChangeRoleOnceAsync(Guid enrollmentId, string? role, CancellationToken cancellationToken)
    {
        var authorization = await AuthorizeAsync(cancellationToken);
        if (authorization.Refusal is { } refusal)
        {
            return refusal;
        }

        var caller = authorization.Caller!;
        if (!EnrollmentRoles.TryNormalizeStaffRole(role, out var staffRole))
        {
            return EnrollmentResult.Invalid("role must be a staff role: planner, controller or evaluator.");
        }

        var target = await FindReachableAsync(caller, enrollmentId, cancellationToken);
        if (target is null || !EnrollmentRoles.IsStaffRole(target.Value.Enrollment.Role))
        {
            // A participant enrollment's role belongs to the roster, never to this staff seam.
            return EnrollmentResult.NotFound();
        }

        var (enrollment, exercise) = target.Value;
        if (string.Equals(enrollment.Role, staffRole, StringComparison.Ordinal))
        {
            return EnrollmentResult.Ok(enrollment);
        }

        var now = _timeProvider.GetUtcNow();
        bool leadReleased;
        IReadOnlyList<Guid> revoked;
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            // #839 + #858 review: the caller's and the target's person rows first — the caller only while still enabled
            // (and, at org scope, still an org admin), the target to serialize this sweep against a concurrent sign-in or
            // exercise switch.
            if (await LockCallerAndTargetPeopleAsync(caller, enrollment.PersonId, exercise.OrganizationId, cancellationToken) is { } stalePerson)
            {
                return stalePerson;
            }

            // Then the exercise's, in the order a delete of the exercise takes them (#581).
            if (!await ExerciseRowLock.LockAsync(_dbContext, exercise.Id, exercise.OrganizationId, cancellationToken))
            {
                return EnrollmentResult.NotFound();
            }

            // Story 20: lock the exercise's planner set (and the target), re-read the target, and refuse the last planner —
            // all inside the transaction the write commits in.
            if (await LockAndGuardLastPlannerAsync(caller, enrollment, newRole: staffRole, cancellationToken) is { } refused)
            {
                return refused;
            }

            if (string.Equals(enrollment.Role, staffRole, StringComparison.Ordinal))
            {
                // A concurrent change already put the target in this role: nothing to do.
                return EnrollmentResult.Ok(enrollment);
            }

            var previousRole = enrollment.Role;
            leadReleased = ReleaseLeadIfLost(caller, exercise, enrollment, newRole: staffRole, now);
            enrollment.Role = staffRole;

            revoked = await RevokeExerciseSessionsAsync(exercise.Id, [enrollment.PersonId], now, cancellationToken);
            Record(caller, exercise, enrollment, RoleChangedEventType, RoleChangedAuditKind, RolePayload(staffRole, previousRole), now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            _changeCommitted = true;
        }

        await TurnSwampedModeOffAfterCommitAsync(caller, exercise, enrollment, leadReleased, now, cancellationToken);
        await CutRevokedConnectionsAfterCommitAsync(revoked, cancellationToken);

        return EnrollmentResult.Ok(enrollment);
    }

    /// <summary>
    /// Removes a STAFF enrollment, revoking the person's live sessions on that exercise in the same unit of work. The
    /// removal is a SOFT delete (XC-010, identity-auth-roles/21): the row keeps its history with
    /// <see cref="Enrollment.DeletedAt"/> set, every enrollment read excludes it (<see cref="ActiveEnrollments.Active"/>),
    /// and the filtered unique indexes ignore it, so the same person can be enrolled again. A second revoke of the same
    /// id is the bare 404 (the revoked row is no longer reachable). Removing the exercise's ONLY active planner (including
    /// oneself) is refused with 409 <see cref="LastPlannerError"/>, counted under a lock in the same transaction as the write.
    /// </summary>
    /// <param name="enrollmentId">The target enrollment.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public Task<EnrollmentResult> RevokeAsync(Guid enrollmentId, CancellationToken cancellationToken = default) =>
        RetryOnDeadlockAsync(() => RevokeOnceAsync(enrollmentId, cancellationToken));

    private async Task<EnrollmentResult> RevokeOnceAsync(Guid enrollmentId, CancellationToken cancellationToken)
    {
        var authorization = await AuthorizeAsync(cancellationToken);
        if (authorization.Refusal is { } refusal)
        {
            return refusal;
        }

        var caller = authorization.Caller!;
        var target = await FindReachableAsync(caller, enrollmentId, cancellationToken);
        if (target is null || !EnrollmentRoles.IsStaffRole(target.Value.Enrollment.Role))
        {
            return EnrollmentResult.NotFound();
        }

        var (enrollment, exercise) = target.Value;
        var now = _timeProvider.GetUtcNow();
        bool leadReleased;
        IReadOnlyList<Guid> revoked;
        try
        {
            await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

            // #839 + #858 review: the caller's and the target's person rows first — the caller only while still enabled
            // (and, at org scope, still an org admin), the target to serialize this sweep against a concurrent sign-in or
            // exercise switch.
            if (await LockCallerAndTargetPeopleAsync(caller, enrollment.PersonId, exercise.OrganizationId, cancellationToken) is { } stalePerson)
            {
                return stalePerson;
            }

            // Then the exercise's, in the order a delete of the exercise takes them (#581).
            if (!await ExerciseRowLock.LockAsync(_dbContext, exercise.Id, exercise.OrganizationId, cancellationToken))
            {
                return EnrollmentResult.NotFound();
            }

            // Story 20: the last-planner guard, counted under a lock in THIS transaction (see LockAndGuardLastPlannerAsync).
            if (await LockAndGuardLastPlannerAsync(caller, enrollment, newRole: null, cancellationToken) is { } refused)
            {
                return refused;
            }

            // The lead (if held) is released BEFORE the row is marked revoked: CK_Enrollments_DeletedAt_NotLead refuses a
            // revoked lead, so the order is load-bearing as well as the policy.
            leadReleased = ReleaseLeadIfLost(caller, exercise, enrollment, newRole: null, now);
            enrollment.DeletedAt = now;
            revoked = await RevokeExerciseSessionsAsync(exercise.Id, [enrollment.PersonId], now, cancellationToken);
            Record(caller, exercise, enrollment, RevokedEventType, RevokedAuditKind, RolePayload(role: null, enrollment.Role), now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            _changeCommitted = true;
        }
        catch (DbUpdateException exception) when (IsCheckViolation(exception, LeadNotRevokedConstraint))
        {
            // Gate-1 S-003, now defence in depth: the guard above X-locks and re-reads the target, so a concurrent SetLead
            // either landed before it (and its lead is released here) or blocks until this commits. Should the database
            // still refuse a revoked lead, the whole unit of work rolled back, no lead was released — so there is nothing
            // to turn swamped mode off for — and the caller retries.
            _dbContext.ChangeTracker.Clear();
            return EnrollmentResult.Conflict(LeadChangedRetryError);
        }

        await TurnSwampedModeOffAfterCommitAsync(caller, exercise, enrollment, leadReleased, now, cancellationToken);
        await CutRevokedConnectionsAfterCommitAsync(revoked, cancellationToken);

        return EnrollmentResult.Ok(enrollment);
    }

    /// <summary>
    /// Stages (does NOT save or commit) the removal of EVERY live staff enrollment of <paramref name="personId"/> in the
    /// caller's organization — the person delete (#885, identity-auth-roles/30). Runs inside the CALLER's open
    /// transaction, after the caller has taken the caller's and the person's row locks (<see cref="PersonSessionLock"/>).
    /// Each removal is exactly <see cref="RevokeAsync"/>'s, exercise by exercise in exercise-id order: the last-planner
    /// guard under its lock (409 <see cref="LastPlannerError"/>, refusing the whole delete), the lead released first
    /// (<see cref="ReleaseLeadIfLost"/>), the soft delete, and the XC-004 + org-audit record. Sessions are NOT swept here:
    /// the delete revokes every session of the person itself.
    /// </summary>
    /// <param name="caller">The authorized org-admin caller.</param>
    /// <param name="personId">The person being deleted (already locked by the caller).</param>
    /// <param name="organizationId">The caller's (server-resolved) organization.</param>
    /// <param name="now">The change's wall-clock instant.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The refusal (nothing staged must be saved), or the removals to finish after commit.</returns>
    public async Task<(EnrollmentResult? Refusal, IReadOnlyList<StagedEnrollmentRemoval> Removed)> StageRemoveAllStaffEnrollmentsAsync(
        StaffCaller caller,
        Guid personId,
        Guid organizationId,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        // org-scope-exempt(TenantChecked): Enrollment is exercise-scoped and a person's enrollments span the organization's
        // exercises, so the exercise filter is bypassed explicitly; every row must inner-join an Exercise of the caller's
        // OWN server-resolved organization (InOrganization) below, so no enrollment across a tenant boundary is touched.
        var liveEnrollments = _dbContext.Enrollments.IgnoreQueryFilters().Active();
        var targets = await (
            from enrollment in liveEnrollments
            join exercise in _dbContext.Exercises.InOrganization(organizationId) on enrollment.ExerciseId equals exercise.Id
            where enrollment.PersonId == personId
            orderby exercise.Id
            select new { enrollment, exercise })
            .ToListAsync(cancellationToken);

        var removed = new List<StagedEnrollmentRemoval>();
        foreach (var target in targets.Where(t => EnrollmentRoles.IsStaffRole(t.enrollment.Role)))
        {
            var refusal = await LockAndGuardLastPlannerAsync(caller, target.enrollment, newRole: null, cancellationToken);
            if (refusal is { Outcome: EnrollmentOutcome.NotFound })
            {
                // Removed by a concurrent request after it was read: nothing left to remove here.
                continue;
            }

            if (refusal is not null)
            {
                return (refusal, []);
            }

            var role = target.enrollment.Role;
            var leadReleased = ReleaseLeadIfLost(caller, target.exercise, target.enrollment, newRole: null, now);
            target.enrollment.DeletedAt = now;
            Record(caller, target.exercise, target.enrollment, RevokedEventType, RevokedAuditKind, RolePayload(role: null, role), now);
            removed.Add(new StagedEnrollmentRemoval(target.exercise, target.enrollment, leadReleased));
        }

        return (null, removed);
    }

    /// <summary>
    /// Finishes <see cref="StageRemoveAllStaffEnrollmentsAsync"/> once the caller's transaction has COMMITTED: turns
    /// swamped mode off on every exercise whose lead was released (recorded, as a single revoke does). Never fails: the
    /// removal has committed, and a failed flip is logged.
    /// </summary>
    /// <param name="caller">The caller that staged the removals.</param>
    /// <param name="removed">The committed removals.</param>
    /// <param name="now">The change's wall-clock instant.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    public async Task FinishRemovalsAfterCommitAsync(
        StaffCaller caller,
        IReadOnlyList<StagedEnrollmentRemoval> removed,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(removed);
        foreach (var removal in removed)
        {
            await TurnSwampedModeOffAfterCommitAsync(caller, removal.Exercise, removal.Enrollment, removal.LeadReleased, now, cancellationToken);
        }
    }

    /// <summary>
    /// THE last-planner guard (story 20, ADMIN-IDENTITY-MODEL §8.2), run inside the caller's open transaction BEFORE it
    /// stages any change. One statement X-locks every active planner row of the exercise plus the target row (a no-op
    /// <c>SET Role = Role</c>; the locks are held to commit), so every concurrent removal / role change on the same
    /// exercise — each of which runs this same statement first — waits for this one to commit and then counts what it
    /// committed. The target is then re-read under that lock (its role / lead / revoked state may have moved since it
    /// was first read) and synced onto the tracked entity. Two planners removing each other concurrently therefore
    /// serialize: the second sees one planner left and is refused.
    /// </summary>
    /// <remarks>
    /// <b>The caller's own authority is re-checked under the same lock (#840).</b> An exercise-scope caller was authorized
    /// as a planner before this transaction opened. Their own enrollment row is part of the lock and the re-read, so a
    /// concurrent demotion or removal of the caller either commits first (and the caller, no longer an active planner, is
    /// refused with 403) or waits behind this transaction. An org-scope admin acts on exercises through the org grant,
    /// not an enrollment, so no row of theirs is checked.
    /// </remarks>
    /// <param name="caller">The authorized caller.</param>
    /// <param name="enrollment">The tracked target (already resolved inside the caller's scope / organization).</param>
    /// <param name="newRole">The role it is moving to, or <c>null</c> for a removal.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>
    /// <c>null</c> to proceed; otherwise the refusal (403 for an exercise-scope caller who is no longer an active planner,
    /// 409 <c>last-planner</c>, or the bare 404 for a target revoked meanwhile).
    /// </returns>
    private async Task<EnrollmentResult?> LockAndGuardLastPlannerAsync(
        StaffCaller caller,
        Enrollment enrollment,
        string? newRole,
        CancellationToken cancellationToken)
    {
        var exerciseId = enrollment.ExerciseId;
        var targetId = enrollment.Id;

        // An exercise-scope caller's own person; null for an org-scope admin, whose rows are never part of the check.
        Guid? callerPersonId = caller.IsOrgScope ? null : caller.StaffUserId;

        // org-scope-exempt(TenantChecked): exerciseId is the target's exercise, just resolved by FindReachableAsync inside
        // the caller's own scope and an InOrganization exercise; this only locks that one exercise's planners, the target
        // and the caller's own row.
        await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .Where(e => e.ExerciseId == exerciseId
                && (e.Role == EnrollmentRoles.Planner || e.Id == targetId || (callerPersonId != null && e.PersonId == callerPersonId)))
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.Role, e => e.Role), cancellationToken);

        // org-scope-exempt(TenantChecked): the same caller-reachable exercise as the lock above; read under that lock.
        var rows = await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .AsNoTracking()
            .Where(e => e.ExerciseId == exerciseId
                && (e.Role == EnrollmentRoles.Planner || e.Id == targetId || (callerPersonId != null && e.PersonId == callerPersonId)))
            .Select(e => new { e.Id, e.PersonId, e.Role, e.IsLead })
            .ToListAsync(cancellationToken);

        // #840: the caller's own authority, re-read under the lock, answered before anything about the target.
        if (callerPersonId is { } callerId
            && !rows.Any(row => row.PersonId == callerId && string.Equals(row.Role, EnrollmentRoles.Planner, StringComparison.Ordinal)))
        {
            return EnrollmentResult.Forbidden();
        }

        var fresh = rows.FirstOrDefault(row => row.Id == targetId);
        if (fresh is null || !EnrollmentRoles.IsStaffRole(fresh.Role))
        {
            // Revoked by a concurrent request after it was first read: the same bare 404 as a second revoke.
            return EnrollmentResult.NotFound();
        }

        // Sync the committed state onto the tracked entity WITHOUT marking it modified (the change below is then the
        // only thing written, and is judged against the current role and lead).
        var entry = _dbContext.Entry(enrollment);
        entry.Property(e => e.Role).OriginalValue = fresh.Role;
        entry.Property(e => e.Role).CurrentValue = fresh.Role;
        entry.Property(e => e.IsLead).OriginalValue = fresh.IsLead;
        entry.Property(e => e.IsLead).CurrentValue = fresh.IsLead;

        var losesPlanner = string.Equals(fresh.Role, EnrollmentRoles.Planner, StringComparison.Ordinal)
            && !string.Equals(newRole, EnrollmentRoles.Planner, StringComparison.Ordinal);
        if (losesPlanner && !rows.Any(row => row.Id != targetId && string.Equals(row.Role, EnrollmentRoles.Planner, StringComparison.Ordinal)))
        {
            return EnrollmentResult.Conflict(LastPlannerError);
        }

        return null;
    }

    /// <summary>
    /// THE last-lead policy, isolated here so it is one edit to change (Tom, 2026-10-16, Option A): when the lead's
    /// enrollment is removed (<paramref name="newRole"/> <c>null</c>) or moved off <c>controller</c>, the change is
    /// ALLOWED — the lead flag is cleared (so the check constraint never fires) and the release is recorded (XC-004 +
    /// org audit) in the caller's unit of work. Swamped mode is NOT touched here: the caller turns it off only after the
    /// save commits (<see cref="TurnSwampedModeOffAfterCommitAsync"/>). The exercise then has no lead until a planner
    /// sets one. A no-op for any other enrollment or change.
    /// </summary>
    /// <returns>Whether the lead was released, i.e. whether swamped mode must be turned off once the change commits.</returns>
    private bool ReleaseLeadIfLost(StaffCaller caller, Exercise exercise, Enrollment enrollment, string? newRole, DateTimeOffset now)
    {
        if (!enrollment.IsLead || string.Equals(newRole, EnrollmentRoles.Controller, StringComparison.Ordinal))
        {
            return false;
        }

        enrollment.IsLead = false;

        var leadPayload = string.Create(
            CultureInfo.InvariantCulture,
            $"{{\"enrollmentId\":{JsonSerializer.Serialize(enrollment.Id.ToString())}," +
            $"\"newRole\":{JsonSerializer.Serialize(newRole)}}}");
        Record(caller, exercise, enrollment, LeadReleasedEventType, LeadReleasedAuditKind, leadPayload, now);
        return true;
    }

    /// <summary>
    /// Turns the exercise's swamped mode OFF after a committed lead release (M-002): idempotent, so it is simply called
    /// for every committed release. Then records the flip (XC-004 + org audit) only when it really turned swamped mode off in a small
    /// follow-up save. Neither the flip nor its record can fail the request — the enrollment change has already
    /// committed — so a failure of either is logged and swallowed.
    /// </summary>
    private async Task TurnSwampedModeOffAfterCommitAsync(
        StaffCaller caller,
        Exercise exercise,
        Enrollment enrollment,
        bool leadReleased,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        string reason = EngineSteeringLeverRecords.LeadReleasedReason)
    {
        if (!leadReleased)
        {
            return;
        }

        bool swampedWasOn;
        try
        {
            swampedWasOn = _swampedMode.TurnOff(exercise.Id, caller.StaffUserId.ToString());
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // The grant change has committed; a failed in-memory flip must never fail it.
            LogSwampedModeOffFailed(exercise.Id, exception);
            return;
        }

        if (!swampedWasOn)
        {
            // Swamped mode was already off: the flip changed nothing, so it records nothing — for a transfer (delta
            // review: audit noise) and, since #618 S-A, for a release too (only real changes are recorded).
            return;
        }

        // #618: the ONE swamped-off shape {reason, wasOn, isOn, scenarioMinute?} every path records.
        var swampedPayload = EngineSteeringLeverRecords.SwampedModePayload(
            reason,
            swampedWasOn,
            isOn: false,
            EngineSteeringLeverRecords.ScenarioMinuteOrNull(_clock, exercise.Id));
        Record(caller, exercise, enrollment, SwampedModeOffEventType, SwampedModeOffAuditKind, swampedPayload, now);

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            LogSwampedModeRecordFailed(exercise.Id, exception);
        }
    }

    /// <summary>
    /// Cuts the live hub connections of the sessions the committed change revoked. Runs after the swamped-mode flip so
    /// a failure here can never skip it, and never fails the request: the sessions are already revoked in the database,
    /// so a connection that survives is refused on its next authenticated call.
    /// </summary>
    private async Task CutRevokedConnectionsAfterCommitAsync(IReadOnlyCollection<Guid> revoked, CancellationToken cancellationToken)
    {
        try
        {
            await _connectionRevoker.RevokeAsync(revoked, cancellationToken);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            LogConnectionCutFailed(revoked.Count, exception);
        }
    }

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Error,
        Message = "{Count} revoked session(s) could not have their live connections cut; the enrollment change has committed.")]
    private partial void LogConnectionCutFailed(int count, Exception exception);

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "Swamped mode could not be turned off for exercise {ExerciseId} after its lead was released; the enrollment change has committed.")]
    private partial void LogSwampedModeOffFailed(Guid exerciseId, Exception exception);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "Swamped mode was turned off for exercise {ExerciseId}, but its telemetry/audit record could not be saved.")]
    private partial void LogSwampedModeRecordFailed(Guid exerciseId, Exception exception);

    private static string RolePayload(string? role, string? previousRole) => string.Create(
        CultureInfo.InvariantCulture,
        $"{{\"role\":{JsonSerializer.Serialize(role)},\"previousRole\":{JsonSerializer.Serialize(previousRole)}}}");

    /// <summary>
    /// Sonnet L6: an enrollment change locks several rows (the person, the exercise's planners, the target), so two
    /// concurrent changes can deadlock. SQL Server rolls the victim back whole, so nothing changed: it is retried ONCE
    /// from the top (re-authorizing and re-reading everything), then answered with a clean 409
    /// <see cref="ConcurrentChangeError"/> instead of an unhandled 500.
    /// </summary>
    private async Task<EnrollmentResult> RetryOnDeadlockAsync(Func<Task<EnrollmentResult>> operation)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await operation();
            }
            catch (Exception exception) when (SqlDeadlock.IsDeadlock(exception) && !_changeCommitted)
            {
                _dbContext.ChangeTracker.Clear();
                if (attempt >= 2)
                {
                    return EnrollmentResult.Conflict(ConcurrentChangeError);
                }
            }
        }
    }

    /// <summary>
    /// Locks the caller's person row — only while the caller is still enabled and, for an org-scope caller, still an
    /// org admin (#858 review: an org-scope caller's whole authority is that grant) — and the target's person row (#839:
    /// serializing a session sweep against a concurrent sign-in or exercise switch; see <see cref="PersonSessionLock"/>).
    /// One statement per row, in the global lock order (<see cref="PersonSessionLock.InLockOrder"/>), so two changes that
    /// name the same two people the other way round take them in the same order and cannot deadlock on them.
    /// </summary>
    /// <param name="caller">The authorized caller.</param>
    /// <param name="targetPersonId">The person whose sessions the change sweeps, or <c>null</c> when it sweeps none.</param>
    /// <param name="organizationId">The exercise's organization (the caller's own, already bounded).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>null</c> to proceed; otherwise the 403 for a caller who no longer holds their authority.</returns>
    private async Task<EnrollmentResult?> LockCallerAndTargetPeopleAsync(
        StaffCaller caller,
        Guid? targetPersonId,
        Guid organizationId,
        CancellationToken cancellationToken)
    {
        var callerId = caller.StaffUserId;
        var people = targetPersonId is { } targetId
            ? PersonSessionLock.InLockOrder(callerId, targetId)
            : PersonSessionLock.InLockOrder(callerId);

        foreach (var personId in people)
        {
            if (personId == callerId)
            {
                if (!await PersonSessionLock.LockIfAuthorizedAsync(
                        _dbContext, callerId, organizationId, requireOrgAdmin: caller.IsOrgScope, cancellationToken))
                {
                    return EnrollmentResult.Forbidden();
                }
            }
            else
            {
                await PersonSessionLock.LockAsync(_dbContext, personId, organizationId, cancellationToken);
            }
        }

        return null;
    }

    /// <summary>
    /// W-002 (#840): for an exercise-scope caller, re-checks INSIDE the open transaction that they still hold an active
    /// planner enrollment on <paramref name="exerciseId"/>, and locks it (a no-op <c>SET Role = Role</c>, held to commit),
    /// so a concurrent demotion or removal of the caller either committed first (403 here) or waits behind this change.
    /// Org-scope admins act through the org grant and are not checked here.
    /// </summary>
    /// <returns><c>null</c> to proceed; otherwise the 403.</returns>
    private async Task<EnrollmentResult?> LockCallerPlannerAsync(StaffCaller caller, Guid exerciseId, CancellationToken cancellationToken)
    {
        if (caller.IsOrgScope)
        {
            return null;
        }

        var callerId = caller.StaffUserId;

        // org-scope-exempt(TenantChecked): exerciseId was just resolved inside the caller's own scope and organization,
        // and the row is the caller's OWN enrollment (PersonId is their session-carried id).
        var held = await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .Where(e => e.ExerciseId == exerciseId && e.PersonId == callerId && e.Role == EnrollmentRoles.Planner)
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.Role, e => e.Role), cancellationToken);

        return held > 0 ? null : EnrollmentResult.Forbidden();
    }

    private static bool IsLeadCheckViolation(SqlException? exception) =>
        exception is { Number: CheckConstraintErrorNumber }
        && (exception.Message.Contains(LeadNotRevokedConstraint, StringComparison.Ordinal)
            || exception.Message.Contains("CK_Enrollments_IsLead_ControllerOnly", StringComparison.Ordinal));

    /// <summary>
    /// #885: whether a save was refused because it would leave a removed enrollment marked lead (defence in depth; the
    /// staged removal releases the lead under its lock first). The person delete answers it as a concurrent change.
    /// </summary>
    internal static bool IsRevokedLeadViolation(DbUpdateException exception) =>
        IsCheckViolation(exception, LeadNotRevokedConstraint);

    private static bool IsCheckViolation(DbUpdateException exception, string constraint) =>
        exception.InnerException is SqlException { Number: CheckConstraintErrorNumber } sql
        && sql.Message.Contains(constraint, StringComparison.Ordinal);

    private static bool IsUniqueKeyViolation(DbUpdateException exception) =>
        exception.InnerException is SqlException
        {
            Number: DuplicateKeyErrorNumber or UniqueConstraintErrorNumber,
        };

    /// <summary>Resolves the caller and admits only a planner or an org admin.</summary>
    private async Task<(StaffCaller? Caller, EnrollmentResult? Refusal)> AuthorizeAsync(CancellationToken cancellationToken)
    {
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return (null, EnrollmentResult.Unauthenticated());
        }

        var admitted = (ExerciseAdminRoles.IsOrgAdmin(caller.Role) && caller.IsOrgScope)
            || (string.Equals(caller.Role, EnrollmentRoles.Planner, StringComparison.OrdinalIgnoreCase) && !caller.IsOrgScope);

        return admitted ? (caller, null) : (null, EnrollmentResult.Forbidden());
    }

    /// <summary>
    /// The exercise the caller may administer by this id: a planner's own resolved exercise only; any exercise of an
    /// org admin's own organization. <c>null</c> (→ bare 404) otherwise.
    /// </summary>
    private async Task<Exercise?> FindReachableExerciseAsync(StaffCaller caller, Guid exerciseId, CancellationToken cancellationToken)
    {
        if (!caller.IsOrgScope && _exerciseContext.CurrentExerciseId != exerciseId)
        {
            return null;
        }

        return await _dbContext.Exercises
            .AsNoTracking()
            .InOrganization(caller.OrganizationId)
            .FirstOrDefaultAsync(e => e.Id == exerciseId, cancellationToken);
    }

    /// <summary>
    /// The enrollment the caller may administer by this id, with its exercise; <c>null</c> (→ bare 404) when it is
    /// missing, in another exercise (planner), or in another organization (both).
    /// </summary>
    private async Task<(Enrollment Enrollment, Exercise Exercise)?> FindReachableAsync(
        StaffCaller caller,
        Guid enrollmentId,
        CancellationToken cancellationToken)
    {
        Enrollment? enrollment;
        if (caller.IsOrgScope)
        {
            // An org admin works across the org's exercises: bypass the exercise filter, bound by the tenant join.
            enrollment = await (
                // org-scope-exempt(TenantChecked): the row must inner-join an Exercise of the caller's OWN
                // server-resolved organization, so another customer's enrollment is the same bare 404 as a missing one.
                // NO AsNoTracking anywhere in this query (identity-auth-roles/21): it is a query-level switch in EF Core, so on
                // the joined Exercises it made the whole query untracked and the org admin's role change, lead release and
                // soft-delete revoke were silently never saved. Only `e` is projected, so no exercise row is tracked.
                from e in _dbContext.Enrollments.IgnoreQueryFilters().Active()
                join x in _dbContext.Exercises.InOrganization(caller.OrganizationId) on e.ExerciseId equals x.Id
                where e.Id == enrollmentId
                select e).FirstOrDefaultAsync(cancellationToken);
        }
        else
        {
            // A planner: the central exercise filter confines this to the resolved exercise.
            enrollment = await _dbContext.Enrollments.Active().FirstOrDefaultAsync(e => e.Id == enrollmentId, cancellationToken);
        }

        if (enrollment is null)
        {
            return null;
        }

        var exercise = await _dbContext.Exercises
            .AsNoTracking()
            .InOrganization(caller.OrganizationId)
            .FirstOrDefaultAsync(x => x.Id == enrollment.ExerciseId, cancellationToken);

        return exercise is null ? null : (enrollment, exercise);
    }

    /// <summary>
    /// Stages the revocation of every live session (access AND refresh: <c>RevokedAt</c> stops both) that the given
    /// people hold on <paramref name="exerciseId"/> — the sessions minted from the grant being changed — and returns their
    /// ids so the caller can cut their live hub connections once the revocation is committed.
    /// </summary>
    private async Task<IReadOnlyList<Guid>> RevokeExerciseSessionsAsync(
        Guid exerciseId,
        IEnumerable<Guid?> personIds,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var people = personIds.OfType<Guid>().Distinct().ToList();
        if (people.Count == 0)
        {
            return [];
        }

        // Session is unscoped (looked up pre-scope); the exercise + person predicates are the confinement. Staff
        // sessions minted before the person column existed carry the person only as StaffUserId (shared key).
        var sessions = await _dbContext.Sessions
            .Where(s => s.ExerciseId == exerciseId
                && s.RevokedAt == null
                && ((s.PersonId != null && people.Contains(s.PersonId.Value))
                    || (s.StaffUserId != null && people.Contains(s.StaffUserId.Value))))
            .ToListAsync(cancellationToken);

        foreach (var session in sessions)
        {
            session.RevokedAt = now;
        }

        return sessions.Select(session => session.Id).ToList();
    }

    /// <summary>
    /// Stages the XC-004 event (exercise) and the org-audit record (organization) for one change, through the shared
    /// <see cref="StaffChangeRecorder"/>.
    /// </summary>
    private void Record(
        StaffCaller caller,
        Exercise exercise,
        Enrollment enrollment,
        string eventType,
        string auditKind,
        string payload,
        DateTimeOffset now) =>
        StaffChangeRecorder.Stage(
            _dbContext,
            StaffChangeExercise.From(exercise),
            new StaffChangeActor(caller.StaffUserId, caller.Role, caller.SessionId),
            new TelemetryTarget { EntityType = EnrollmentEntityType, EntityId = enrollment.Id.ToString() },
            enrollment.PersonId,
            eventType,
            auditKind,
            payload,
            now);
}

/// <summary>The outcome kind of an <see cref="EnrollmentService"/> call.</summary>
public enum EnrollmentOutcome
{
    /// <summary>The change was applied (or was already in place).</summary>
    Ok,

    /// <summary>The request was malformed — 400.</summary>
    Invalid,

    /// <summary>No live staff session or no resolved tenant — 401.</summary>
    Unauthenticated,

    /// <summary>The caller is neither a planner nor an org admin — 403.</summary>
    Forbidden,

    /// <summary>Missing, foreign-exercise or foreign-org target — the bare 404.</summary>
    NotFound,

    /// <summary>A rule refused the change — 409 with an error code.</summary>
    Conflict,
}

/// <summary>The result of an <see cref="EnrollmentService"/> call.</summary>
public sealed class EnrollmentResult
{
    private EnrollmentResult(EnrollmentOutcome outcome, Enrollment? enrollment, string? error)
    {
        Outcome = outcome;
        Enrollment = enrollment;
        Error = error;
    }

    /// <summary>Which outcome occurred.</summary>
    public EnrollmentOutcome Outcome { get; }

    /// <summary>The affected enrollment on <see cref="EnrollmentOutcome.Ok"/>.</summary>
    public Enrollment? Enrollment { get; }

    /// <summary>The validation message (400) or error code (409).</summary>
    public string? Error { get; }

    /// <summary>A success.</summary>
    /// <param name="enrollment">The affected enrollment.</param>
    /// <returns>The result.</returns>
    public static EnrollmentResult Ok(Enrollment enrollment) => new(EnrollmentOutcome.Ok, enrollment, null);

    /// <summary>A 400.</summary>
    /// <param name="error">The reason.</param>
    /// <returns>The result.</returns>
    public static EnrollmentResult Invalid(string error) => new(EnrollmentOutcome.Invalid, null, error);

    /// <summary>A 401.</summary>
    /// <returns>The result.</returns>
    public static EnrollmentResult Unauthenticated() => new(EnrollmentOutcome.Unauthenticated, null, null);

    /// <summary>A 403.</summary>
    /// <returns>The result.</returns>
    public static EnrollmentResult Forbidden() => new(EnrollmentOutcome.Forbidden, null, null);

    /// <summary>The bare 404.</summary>
    /// <returns>The result.</returns>
    public static EnrollmentResult NotFound() => new(EnrollmentOutcome.NotFound, null, null);

    /// <summary>A 409 carrying <paramref name="error"/>.</summary>
    /// <param name="error">The error code.</param>
    /// <returns>The result.</returns>
    public static EnrollmentResult Conflict(string error) => new(EnrollmentOutcome.Conflict, null, error);
}

/// <summary>One staff enrollment a person delete removed (#885), finished after the delete commits.</summary>
/// <param name="Exercise">The enrollment's exercise.</param>
/// <param name="Enrollment">The removed (soft-deleted) enrollment.</param>
/// <param name="LeadReleased">Whether its lead flag was released (swamped mode is then turned off after commit).</param>
public sealed record StagedEnrollmentRemoval(Exercise Exercise, Enrollment Enrollment, bool LeadReleased);
