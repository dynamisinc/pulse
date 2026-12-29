namespace Pulse.WebApi.Features.DirectMessages.Staff;

/// <summary>
/// The staff send route (story 02, SOC-061): <c>POST /api/staff/dms/messages</c>, a controller sending as a persona through
/// the same <see cref="DmMessageWriter"/> (origin <c>controller-as-persona</c>). EMPTY in story 01: this file exists so
/// story 02 fills it without editing <c>Program.cs</c> or <see cref="DirectMessagesExtensions"/>, which already call both
/// methods.
/// </summary>
public static class StaffDmSendEndpoints
{
    /// <summary>Registers story 02's services. Nothing yet.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns><paramref name="services"/>, for chaining.</returns>
    public static IServiceCollection AddStaffDmSend(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        return services;
    }

    /// <summary>
    /// Maps story 02's route onto the <c>/api/staff/dms</c> group. Nothing yet. Each route must apply its staff/role filter
    /// first, then <see cref="DirectMessagesExtensions.RequireDirectMessagesEnabled{TBuilder}"/>.
    /// </summary>
    /// <param name="staff">The <c>/api/staff/dms</c> route group.</param>
    /// <returns><paramref name="staff"/>, for chaining.</returns>
    public static RouteGroupBuilder MapStaffDmSendEndpoints(this RouteGroupBuilder staff)
    {
        ArgumentNullException.ThrowIfNull(staff);
        return staff;
    }
}
