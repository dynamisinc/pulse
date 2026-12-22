namespace Pulse.WebApi.Features.Press.Approval;

using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// The press staff routes' gate (press-room story 06): the approval settings (controller) and the full audit (any assigned
/// staff role). No session = 401; a session that is not a staff session (a participant or shared read-only one) = 403; an
/// unresolved scope = 401; a staff user not assigned to the resolved exercise, or without the required role, = 403. The
/// scope is the session's, server-resolved (COR-001), and the assignment is re-checked explicitly (COR-005).
/// </summary>
public sealed class PressStaffFilter : IEndpointFilter
{
    private const string ItemKey = "pulse:press-staff-user";

    private readonly bool _requireController;

    /// <summary>Creates the filter.</summary>
    /// <param name="requireController">Whether only a controller may pass (the settings), or any assigned staff role.</param>
    public PressStaffFilter(bool requireController)
    {
        _requireController = requireController;
    }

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
            || (_requireController && !string.Equals(assignment.Role, EnrollmentRoles.Controller, StringComparison.OrdinalIgnoreCase)))
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        httpContext.Items[ItemKey] = staffSession.StaffUserId;
        return await next(context);
    }
}
