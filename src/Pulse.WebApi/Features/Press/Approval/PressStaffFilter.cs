namespace Pulse.WebApi.Features.Press.Approval;

using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// The press staff routes' gate (press-room story 06): the approval settings (PUT: controller; GET: controller, planner or
/// evaluator, for story 14's console) and the full audit (any assigned staff role). No session = 401; a session that is not a staff session (a participant or shared read-only one) = 403; an
/// unresolved scope = 401; a staff user not assigned to the resolved exercise, or without the required role, = 403. The
/// scope is the session's, server-resolved (COR-001), and the assignment is re-checked explicitly (COR-005).
/// </summary>
public sealed class PressStaffFilter : IEndpointFilter
{
    private const string ItemKey = "pulse:press-staff-user";

    private readonly HashSet<string>? _roles;

    /// <summary>Creates the filter.</summary>
    /// <param name="requireController">Whether only a controller may pass (the settings PUT), or any assigned staff role.</param>
    public PressStaffFilter(bool requireController)
        : this(requireController ? [EnrollmentRoles.Controller] : [])
    {
    }

    /// <summary>Creates the filter for an explicit set of assignment roles.</summary>
    /// <param name="roles">The assignment roles that may pass; empty for any assigned staff role.</param>
    public PressStaffFilter(IReadOnlyCollection<string> roles)
    {
        ArgumentNullException.ThrowIfNull(roles);
        _roles = roles.Count == 0 ? null : new HashSet<string>(roles, StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>The roles that read the approval settings (story 14: the console shows them read-only to these).</summary>
    public static IReadOnlyList<string> SettingsReaderRoles { get; } =
        [EnrollmentRoles.Controller, EnrollmentRoles.Planner, EnrollmentRoles.Evaluator];

    /// <summary>The staff user the filter admitted, or null outside a press staff route.</summary>
    /// <param name="httpContext">The request.</param>
    /// <returns>The staff user id.</returns>
    public static Guid? StaffUserOf(HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        return httpContext.Items.TryGetValue(ItemKey, out var value) && value is Guid id && id != Guid.Empty ? id : null;
    }

    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var httpContext = context.HttpContext;
        var services = httpContext.RequestServices;
        var cancellationToken = httpContext.RequestAborted;

        if (SessionPrincipal.Read(httpContext.User) is null)
        {
            return Results.Unauthorized();
        }

        var staffSession = await services.GetRequiredService<ICurrentStaffSessionAccessor>().GetCurrentStaffSessionAsync(cancellationToken);
        if (staffSession is null)
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        if (services.GetRequiredService<IExerciseContext>().CurrentExerciseId is not { } scope || scope == Guid.Empty)
        {
            return Results.Unauthorized();
        }

        var assignments = await services.GetRequiredService<StaffAssignmentService>().GetAssignmentsAsync(cancellationToken);
        var assignment = assignments?.FirstOrDefault(a => Guid.TryParse(a.ExerciseId, out var id) && id == scope);
        if (assignment is null
            || (_roles is not null && (assignment.Role is null || !_roles.Contains(assignment.Role))))
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        httpContext.Items[ItemKey] = staffSession.StaffUserId;
        return await next(context);
    }
}
