namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;

/// <summary>Which persona-library gate a caller must pass (persona-management 01, #53; build decision 2).</summary>
public enum PersonaLibraryGate
{
    /// <summary>Read the library: any live staff session of the organization.</summary>
    Read,

    /// <summary>
    /// Write the library (create, edit, clone, archive, restore, save-to-library): an <c>orgAdmin</c> session, or a staff
    /// user holding an active <c>planner</c> enrollment on any exercise of the caller's organization.
    /// </summary>
    Write,
}

/// <summary>Why <see cref="PersonaLibraryAccess"/> refused a caller.</summary>
public enum PersonaLibraryRefusal
{
    /// <summary>Not refused.</summary>
    None,

    /// <summary>No live staff session, or no server-resolved organization. 401.</summary>
    Unauthenticated,

    /// <summary>A live staff caller of the organization who may not write the library. 403.</summary>
    Forbidden,
}

/// <summary>
/// The server-resolved facts a library operation runs under: the caller's OWN organization and staff user id. Never
/// serialized (the organization id is a staff/platform-tier value, XC-002).
/// </summary>
/// <param name="OrganizationId">The caller's organization (from the session, never a request).</param>
/// <param name="StaffUserId">The acting staff user (the creator stamp and the log line).</param>
public sealed record PersonaLibraryCaller(Guid OrganizationId, Guid StaffUserId);

/// <summary>The decision of <see cref="PersonaLibraryAccess.ResolveAsync"/>.</summary>
/// <param name="Caller">The authorized caller, or <c>null</c> when refused.</param>
/// <param name="Refusal">Why the caller was refused (<see cref="PersonaLibraryRefusal.None"/> when authorized).</param>
public sealed record PersonaLibraryDecision(PersonaLibraryCaller? Caller, PersonaLibraryRefusal Refusal);

/// <summary>
/// The persona-library authorization rule (persona-management 01, #53; build decision 2), in ONE place so the route
/// filter, the save-to-library handler and any future caller can never disagree. Scoped (it shares the request's
/// <see cref="StaffCallerContext"/> and <see cref="PulseDbContext"/>).
/// </summary>
/// <remarks>
/// <para>
/// <b>Every fact is server-resolved.</b> The staff user, the session role and the organization come from
/// <see cref="StaffCallerContext"/> (the caller's own session row and <c>UseOrganizationResolution()</c>), never from a
/// body, route or query value. No live staff session, or no resolved tenant, is a 401 for both gates.
/// </para>
/// <para>
/// <b>Write.</b> An <c>orgAdmin</c> session (the role on the caller's own session row, as
/// <see cref="OrgAdminAuthorizationFilter.OrgAdminOnly"/> reads it), or a staff user with an ACTIVE <c>planner</c>
/// enrollment on any exercise of the caller's organization. The exercise side of that join is bounded with
/// <see cref="OrganizationScope.InOrganization{TEntity}"/>, so a planner enrollment in another organization (which the
/// staff user could not hold anyway) never counts. The session may be bound to any exercise, or to none: a controller
/// session of a person who plans another exercise of the organization may write. Revoked enrollments grant nothing.
/// </para>
/// </remarks>
public sealed class PersonaLibraryAccess
{
    private readonly StaffCallerContext _staffCallerContext;
    private readonly PulseDbContext _dbContext;

    /// <summary>Creates the resolver.</summary>
    /// <param name="staffCallerContext">The server-resolved staff caller (identity, role, tenant).</param>
    /// <param name="dbContext">The request-scoped persistence context (the planner-enrollment probe).</param>
    public PersonaLibraryAccess(StaffCallerContext staffCallerContext, PulseDbContext dbContext)
    {
        ArgumentNullException.ThrowIfNull(staffCallerContext);
        ArgumentNullException.ThrowIfNull(dbContext);

        _staffCallerContext = staffCallerContext;
        _dbContext = dbContext;
    }

    /// <summary>Decides whether the current caller passes <paramref name="gate"/>.</summary>
    /// <param name="gate">The gate.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The authorized caller, or the refusal.</returns>
    public async Task<PersonaLibraryDecision> ResolveAsync(PersonaLibraryGate gate, CancellationToken cancellationToken = default)
    {
        var caller = await _staffCallerContext.ResolveAsync(cancellationToken);
        if (caller is null || caller.OrganizationId == Guid.Empty || caller.StaffUserId == Guid.Empty)
        {
            return new PersonaLibraryDecision(null, PersonaLibraryRefusal.Unauthenticated);
        }

        var libraryCaller = new PersonaLibraryCaller(caller.OrganizationId, caller.StaffUserId);
        if (gate == PersonaLibraryGate.Read || ExerciseAdminRoles.IsOrgAdmin(caller.Role))
        {
            return new PersonaLibraryDecision(libraryCaller, PersonaLibraryRefusal.None);
        }

        // The library belongs to the organization, and a session opened from Cadence administers only its exercise.
        return !caller.IsFixedToExercise
            && await HoldsPlannerInOrganizationAsync(caller.StaffUserId, caller.OrganizationId, cancellationToken)
            ? new PersonaLibraryDecision(libraryCaller, PersonaLibraryRefusal.None)
            : new PersonaLibraryDecision(null, PersonaLibraryRefusal.Forbidden);
    }

    /// <summary>
    /// Whether <paramref name="staffUserId"/> holds an ACTIVE planner enrollment on any exercise of
    /// <paramref name="organizationId"/>.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <c>IgnoreQueryFilters()</c> drops every global filter in the query, including on the <c>Exercises</c> subquery.
    /// Today that removes nothing there: <see cref="Exercise"/> is org-owned but not org-scoped, so it has no global
    /// filter, and it has no soft delete. Exercises are never deleted. The predicates that matter are explicit here:
    /// <c>.Active()</c> (a revoked or soft-deleted enrollment grants nothing), the caller's own person id, and the
    /// <c>InOrganization</c> bound on the exercise ids. If <see cref="Exercise"/> ever gains a soft delete, add its
    /// predicate to the subquery explicitly, because this query will not pick up a new filter.
    /// </para>
    /// <para>
    /// Exercise status does not matter. A planner of a <c>completed</c> or <c>archived</c> exercise still writes the
    /// library: the library belongs to the organization and outlives any one exercise.
    /// </para>
    /// </remarks>
    private Task<bool> HoldsPlannerInOrganizationAsync(Guid staffUserId, Guid organizationId, CancellationToken cancellationToken)
    {
        var organizationExercises = _dbContext.Exercises.InOrganization(organizationId).Select(exercise => exercise.Id);

        // The enrollment read spans exercises by design (a planner of ANY exercise of the organization), so it leaves
        // the request's exercise filter.
        // org-scope-exempt(TenantChecked): own-only (PersonId == the session's staff user) and confined to exercises of the caller's OWN organization (the InOrganization-bounded id subquery above).
        return _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .AsNoTracking()
            .AnyAsync(
                enrollment => enrollment.PersonId == staffUserId
                    && enrollment.Role == EnrollmentRoles.Planner
                    && organizationExercises.Contains(enrollment.ExerciseId),
                cancellationToken);
    }
}

/// <summary>
/// The route filter over <see cref="PersonaLibraryAccess"/>: 401 for no staff session or tenant, 403 for a staff caller
/// who fails the write gate. Two shared, stateless instances; attached with <c>AddEndpointFilter(filter)</c>.
/// </summary>
public sealed class PersonaLibraryAuthorizationFilter : IEndpointFilter
{
    private readonly PersonaLibraryGate _gate;

    private PersonaLibraryAuthorizationFilter(PersonaLibraryGate gate) => _gate = gate;

    /// <summary>The read gate: any live staff session of the organization.</summary>
    public static PersonaLibraryAuthorizationFilter Readers { get; } = new(PersonaLibraryGate.Read);

    /// <summary>The write gate: an org admin, or a planner of any exercise of the organization.</summary>
    public static PersonaLibraryAuthorizationFilter Writers { get; } = new(PersonaLibraryGate.Write);

    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var access = context.HttpContext.RequestServices.GetRequiredService<PersonaLibraryAccess>();
        var decision = await access.ResolveAsync(_gate, context.HttpContext.RequestAborted);
        return decision.Refusal switch
        {
            PersonaLibraryRefusal.None => await next(context),
            PersonaLibraryRefusal.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
            _ => Results.Unauthorized(),
        };
    }
}
