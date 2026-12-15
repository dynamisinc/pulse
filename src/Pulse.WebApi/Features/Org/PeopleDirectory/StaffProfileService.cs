namespace Pulse.WebApi.Features.Org.PeopleDirectory;

using System.Globalization;
using System.Linq;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Enrollments;

/// <summary>
/// The signed-in staff member's own profile (identity-auth-roles/31, #886): read their display name, and change it.
/// Behind <c>GET</c> / <c>PATCH /api/staff/me</c>, open to every staff-world session (planner, controller, evaluator
/// and an org admin at org scope).
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical).</b> The routes take NO person id: the only person either can ever read or write is
/// the caller's OWN, keyed by <see cref="StaffCaller.StaffUserId"/> (the staff facet shares its person's key) and bounded
/// by <c>InOrganization(<see cref="StaffCaller.OrganizationId"/>)</c>, both resolved from the caller's session. A
/// participant or shared read-only session resolves no staff caller and is refused with <c>401</c>, like every other
/// staff route (D-886-4).
/// </para>
/// <para>
/// <b>The write.</b> The name follows the one staff rule (<see cref="OrgInviteService.NormalizeDisplayName"/>: trimmed,
/// required, at most 200) and is written, as the org admin's edit writes it (#884), to the <see cref="Person"/> AND its
/// <see cref="StaffUser"/> facet (the AAR exports and staff directories read the facet), with one
/// <see cref="OrgPeopleService.DisplayNameChangedKind"/> org-audit event, actor = subject, in ONE transaction. No
/// exercise is touched, so there is no XC-004 <c>TelemetryEvent</c> (the same call as #884). A no-op writes nothing.
/// </para>
/// <para>
/// <b>No person-row lock (D-886-3).</b> <see cref="Identity.Sessions.PersonSessionLock"/> serializes a session mint
/// against a change that sweeps the person's sessions; a display name is neither read by the mint's conditional lock
/// (password hash, email, disable, org-admin grant) nor a reason to sweep anything, so a name change revokes nothing and
/// needs no part in that protocol. Instead the person's row is written by ONE conditional <c>UPDATE</c> that matches only
/// while the person is still enabled and not deleted. (The no-op test before it is ordinal, in C#: the collation is
/// case-insensitive, and a case-only correction is a real change.) A disable or delete that committed after the session
/// was resolved matches nothing and the request is <c>403</c> with nothing written; one still in flight holds the row, and this waits
/// for it and then matches nothing. The update's own row lock is held to commit, so the facet write and the audit land
/// with it or not at all.
/// </para>
/// <para>
/// <b>The Dynamis identity provider (#884 note).</b> A staff facet linked to a Dynamis subject (anything but its own
/// Pulse-local <c>pulse|{personId:N}</c>) has its facet name refreshed from the provider at each Dynamis sign-in
/// (<c>StaffLoginService</c>), so this edit can be replaced there; the person's name is not. Documented, not changed:
/// <see cref="StaffProfileDto.DynamisLinked"/> lets the dialog say so.
/// </para>
/// </remarks>
public sealed class StaffProfileService
{
    /// <summary>400: the body is missing, or carries no <c>displayName</c>.</summary>
    public const string InvalidRequestError = OrgPeopleService.InvalidRequestError;

    /// <summary>400: a blank or over-long display name (the invite's rule and code).</summary>
    public const string InvalidDisplayNameError = OrgInviteService.InvalidDisplayNameError;

    /// <summary>409: the change lost a deadlock twice; nothing changed, retry.</summary>
    public const string ConcurrentChangeError = OrgPeopleService.ConcurrentChangeError;

    private readonly PulseDbContext _dbContext;
    private readonly StaffCallerContext _staffCaller;
    private readonly TimeProvider _timeProvider;

    // Set the moment the change commits: a deadlock surfacing after that never re-runs it.
    private bool _changeCommitted;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="staffCaller">The resolved staff caller (identity, role and tenant from the caller's own session).</param>
    /// <param name="timeProvider">The server wall clock.</param>
    public StaffProfileService(PulseDbContext dbContext, StaffCallerContext staffCaller, TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(staffCaller);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _staffCaller = staffCaller;
        _timeProvider = timeProvider;
    }

    /// <summary>Reads the caller's own profile.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<StaffProfileResult> GetAsync(CancellationToken cancellationToken = default)
    {
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return StaffProfileResult.Unauthenticated();
        }

        var profile = await ReadAsync(caller, cancellationToken);
        return profile is null ? StaffProfileResult.Forbidden() : StaffProfileResult.Ok(profile);
    }

    /// <summary>Changes the caller's own display name.</summary>
    /// <param name="request">The body (may be <c>null</c>).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<StaffProfileResult> UpdateAsync(UpdateStaffProfileRequest? request, CancellationToken cancellationToken = default)
    {
        // A concurrent change of the same rows (an org admin's edit, a sign-in refreshing the facet) can deadlock; SQL
        // Server rolls the victim back whole. Retried ONCE, then a clean 409.
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await UpdateOnceAsync(request, cancellationToken);
            }
            catch (Exception exception) when (SqlDeadlock.IsDeadlock(exception) && !_changeCommitted)
            {
                _dbContext.ChangeTracker.Clear();
                if (attempt >= 2)
                {
                    return StaffProfileResult.Conflict(ConcurrentChangeError);
                }
            }
        }
    }

    private async Task<StaffProfileResult> UpdateOnceAsync(UpdateStaffProfileRequest? request, CancellationToken cancellationToken)
    {
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return StaffProfileResult.Unauthenticated();
        }

        if (request?.DisplayName is null)
        {
            return StaffProfileResult.Invalid(InvalidRequestError);
        }

        var newName = OrgInviteService.NormalizeDisplayName(request.DisplayName);
        if (newName is null)
        {
            return StaffProfileResult.Invalid(InvalidDisplayNameError);
        }

        var tenant = caller.OrganizationId;
        var personId = caller.StaffUserId;
        var now = _timeProvider.GetUtcNow();

        // Read before the write, so the answer never needs a read AFTER the commit (code review S-005: a deadlock there
        // would 500 a change that was saved). The facet's subject does not change here.
        var before = await ReadAsync(caller, cancellationToken);
        if (before is null)
        {
            return StaffProfileResult.Forbidden();
        }

        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            // The no-op test is ORDINAL and in C#, never in SQL: the database collation is case-insensitive, so a SQL
            // comparison would swallow a case-only correction ("tom bull" -> "Tom Bull") as "no change" (Sonnet review 1).
            var current = await _dbContext.People
                .AsNoTracking()
                .InOrganization(tenant)
                .Where(p => p.Id == personId && p.DisabledAt == null && p.DeletedAt == null)
                .Select(p => p.DisplayName)
                .FirstOrDefaultAsync(cancellationToken);

            // The conditional write (see the type remarks): the caller's OWN person, in their OWN organization, only while
            // still enabled and not deleted. 0 rows means the person is disabled, deleted or missing (now, under the row
            // lock this statement takes): refused, nothing written.
            var written = current is null || string.Equals(current, newName, StringComparison.Ordinal)
                ? -1
                : await _dbContext.People
                    .InOrganization(tenant)
                    .Where(p => p.Id == personId && p.DisabledAt == null && p.DeletedAt == null)
                    .ExecuteUpdateAsync(set => set.SetProperty(p => p.DisplayName, newName), cancellationToken);

            if (written <= 0)
            {
                await transaction.RollbackAsync(cancellationToken);

                // -1 with a live person: the same name, a no-op answered with the profile. Anything else is refused.
                if (current is null || written == 0)
                {
                    return StaffProfileResult.Forbidden();
                }
            }
            else
            {
                // The facet moves with the person (the AAR exports and the staff directories read it), as in #884.
                await _dbContext.StaffUsers
                    .InOrganization(tenant)
                    .Where(u => u.Id == personId)
                    .ExecuteUpdateAsync(set => set.SetProperty(u => u.DisplayName, newName), cancellationToken);

                StaffChangeRecorder.Stage(
                    _dbContext,
                    tenant,
                    new StaffChangeActor(personId, caller.Role, caller.SessionId),
                    personId,
                    OrgPeopleService.DisplayNameChangedKind,
                    Payload(caller.Role),
                    now);
                await _dbContext.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                _changeCommitted = true;
            }
        }

        return StaffProfileResult.Ok(new StaffProfileDto { DisplayName = newName, DynamisLinked = before.DynamisLinked });
    }

    /// <summary>
    /// The audit payload: the acting role and that the person changed their own name. Never the name itself (the same rule
    /// as the admin edit's payload).
    /// </summary>
    private static string Payload(string actorRole) => string.Create(
        CultureInfo.InvariantCulture,
        $"{{\"actorRole\":{JsonSerializer.Serialize(actorRole)},\"selfService\":true,\"sessionsRevoked\":0,\"tokensVoided\":0}}");

    private async Task<StaffProfileDto?> ReadAsync(StaffCaller caller, CancellationToken cancellationToken)
    {
        var personId = caller.StaffUserId;
        var person = await _dbContext.People
            .AsNoTracking()
            .InOrganization(caller.OrganizationId)
            .Where(p => p.Id == personId && p.DeletedAt == null)
            .Select(p => new { p.DisplayName })
            .FirstOrDefaultAsync(cancellationToken);
        if (person is null)
        {
            return null;
        }

        var subject = await _dbContext.StaffUsers
            .AsNoTracking()
            .InOrganization(caller.OrganizationId)
            .Where(u => u.Id == personId)
            .Select(u => u.ExternalSubject)
            .FirstOrDefaultAsync(cancellationToken);

        return new StaffProfileDto
        {
            DisplayName = person.DisplayName,
            DynamisLinked = subject is not null
                && !string.Equals(subject, $"pulse|{personId:N}", StringComparison.Ordinal),
        };
    }
}

/// <summary>The outcome of a <see cref="StaffProfileService"/> call.</summary>
public enum StaffProfileOutcome
{
    /// <summary>200 with the profile.</summary>
    Ok,

    /// <summary>400 with an error code.</summary>
    Invalid,

    /// <summary>401: no live staff session.</summary>
    Unauthenticated,

    /// <summary>403: the caller's person is disabled, deleted or missing.</summary>
    Forbidden,

    /// <summary>409 with an error code.</summary>
    Conflict,
}

/// <summary>The result of a <see cref="StaffProfileService"/> call.</summary>
public sealed class StaffProfileResult
{
    private StaffProfileResult(StaffProfileOutcome outcome, StaffProfileDto? profile, string? error)
    {
        Outcome = outcome;
        Profile = profile;
        Error = error;
    }

    /// <summary>The outcome.</summary>
    public StaffProfileOutcome Outcome { get; }

    /// <summary>The profile, on <see cref="StaffProfileOutcome.Ok"/>.</summary>
    public StaffProfileDto? Profile { get; }

    /// <summary>The error code, on <see cref="StaffProfileOutcome.Invalid"/> / <see cref="StaffProfileOutcome.Conflict"/>.</summary>
    public string? Error { get; }

    /// <summary>200.</summary>
    /// <param name="profile">The profile.</param>
    /// <returns>The result.</returns>
    public static StaffProfileResult Ok(StaffProfileDto profile) => new(StaffProfileOutcome.Ok, profile, null);

    /// <summary>400.</summary>
    /// <param name="error">The error code.</param>
    /// <returns>The result.</returns>
    public static StaffProfileResult Invalid(string error) => new(StaffProfileOutcome.Invalid, null, error);

    /// <summary>401.</summary>
    /// <returns>The result.</returns>
    public static StaffProfileResult Unauthenticated() => new(StaffProfileOutcome.Unauthenticated, null, null);

    /// <summary>403.</summary>
    /// <returns>The result.</returns>
    public static StaffProfileResult Forbidden() => new(StaffProfileOutcome.Forbidden, null, null);

    /// <summary>409.</summary>
    /// <param name="error">The error code.</param>
    /// <returns>The result.</returns>
    public static StaffProfileResult Conflict(string error) => new(StaffProfileOutcome.Conflict, null, error);
}
