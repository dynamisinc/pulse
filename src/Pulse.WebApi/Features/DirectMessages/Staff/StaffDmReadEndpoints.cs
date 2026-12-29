namespace Pulse.WebApi.Features.DirectMessages.Staff;

/// <summary>
/// The staff read routes (story 03, SOC-062): <c>GET /api/staff/dms/conversations</c> and
/// <c>GET /api/staff/dms/conversations/{id}/messages</c> for controllers and evaluators. EMPTY in story 01: this file exists
/// so story 03 fills it without editing <c>Program.cs</c> or <see cref="DirectMessagesExtensions"/>, which already call both
/// methods.
/// </summary>
public static class StaffDmReadEndpoints
{
    /// <summary>Registers story 03's services. Nothing yet.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns><paramref name="services"/>, for chaining.</returns>
    public static IServiceCollection AddStaffDmRead(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        return services;
    }

    /// <summary>
    /// Maps story 03's routes onto the <c>/api/staff/dms</c> group. Nothing yet. Each route must apply its staff/role filter
    /// first, then <see cref="DirectMessagesExtensions.RequireDirectMessagesEnabled{TBuilder}"/>.
    /// </summary>
    /// <param name="staff">The <c>/api/staff/dms</c> route group.</param>
    /// <returns><paramref name="staff"/>, for chaining.</returns>
    public static RouteGroupBuilder MapStaffDmReadEndpoints(this RouteGroupBuilder staff)
    {
        ArgumentNullException.ThrowIfNull(staff);
        return staff;
    }
}

/// <summary>Route constants shared by the staff DM routes (stories 02 and 03).</summary>
public static class StaffDmRoutes
{
    /// <summary>The prefix of every staff DM route (a staff surface: not lifecycle-gated, like every <c>/api/staff</c> route).</summary>
    public const string RoutePrefix = "/api/staff/dms";
}
