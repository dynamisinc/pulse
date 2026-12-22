namespace Pulse.WebApi.Features.Press.Evaluation;

using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The role gate on the press evaluation routes (press-room story 12, #748; XC-001): only an evaluator or a controller
/// enrolled on the server-resolved exercise reads them. Reuses the role matrix's live read (<see cref="ExerciseCallerRole"/>).
/// </summary>
/// <remarks>
/// Fail closed, in order: a participant or shared read-only session (authenticated, with no staff identity) → <c>403</c>,
/// mirroring the press participant filter that answers a staff session <c>403</c>; no session, a staff principal whose staff
/// session does not resolve, or a staff session with no resolved scope (an org-scope session) → <c>401</c>; a staff session not enrolled on the exercise, or enrolled as a planner → <c>403</c>.
/// The gate reads no route value, so it can never disclose whether an id exists; the bare 404 runs behind it.
/// </remarks>
public sealed class PressEvaluatorRoleFilter : IEndpointFilter
{
    /// <summary>The admitted in-exercise roles.</summary>
    public static IReadOnlySet<string> Admitted { get; } =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase) { EnrollmentRoles.Evaluator, EnrollmentRoles.Controller };

    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var caller = await ExerciseCallerRole.ResolveAsync(context.HttpContext);
        if (caller.Holds(Admitted))
        {
            return await next(context);
        }

        // An authenticated session that is not staff (participant, PIO, shared read-only) is forbidden, not unauthenticated.
        // A staff principal whose staff session did not resolve (revoked, expired, its person gone) falls through to 401,
        // so its client re-authenticates rather than reading the 403 as "not your role".
        if (caller.Outcome == ExerciseCallerOutcome.NoStaffSession && IsNonStaffIdentity(SessionPrincipal.Read(context.HttpContext.User)))
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        return caller.Refusal();
    }

    /// <summary>Whether <paramref name="identity"/> is an authenticated session that is not, and does not claim to be, staff.</summary>
    internal static bool IsNonStaffIdentity(SessionIdentity? identity) =>
        identity is not null
        && identity.StaffUserId is null
        && !string.Equals(identity.Kind, StaffSessionKind, StringComparison.Ordinal);

    /// <summary>The <c>Session.Kind</c> of a staff console session.</summary>
    private const string StaffSessionKind = "staff";
}
