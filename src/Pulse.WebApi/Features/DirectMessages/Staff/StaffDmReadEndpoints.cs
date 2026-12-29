namespace Pulse.WebApi.Features.DirectMessages.Staff;

using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;

/// <summary>
/// The staff read routes (story 03, SOC-062), for controllers and evaluators:
/// <list type="bullet">
///   <item>
///     <c>GET /api/staff/dms/conversations?needsReply=&amp;personaId=&amp;before=&amp;limit=</c> —
///     <c>{items, nextBefore}</c>.
///   </item>
///   <item><c>GET /api/staff/dms/conversations/{id}/messages?before=&amp;limit=</c> — the messages with provenance.</item>
/// </list>
/// </summary>
/// <remarks>
/// <b>Gate order:</b> <see cref="EngineCockpitStaffAuthorizationFilter"/> (401 no staff session or no scope, 403 not
/// assigned) → <see cref="ExerciseRoleFilter.ControllerOrEvaluator"/> (403 for a planner, OD-4) →
/// <see cref="DirectMessagesExtensions.RequireDirectMessagesEnabled{TBuilder}"/> (404 while the switch is off) → the handler.
/// Both routes only read: an evaluator has no write route here (CTL-033), and nothing a participant sees changes.
/// </remarks>
public static class StaffDmReadEndpoints
{
    /// <summary>The list route, relative to <see cref="StaffDmRoutes.RoutePrefix"/>.</summary>
    public const string ConversationsRoute = "/conversations";

    /// <summary>The thread route, relative to <see cref="StaffDmRoutes.RoutePrefix"/>.</summary>
    public const string MessagesRoute = "/conversations/{conversationId:guid}/messages";

    /// <summary>Registers story 03's service. Idempotent.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns><paramref name="services"/>, for chaining.</returns>
    public static IServiceCollection AddStaffDmRead(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddScoped<StaffDmReadService>();
        return services;
    }

    /// <summary>Maps story 03's routes onto the <c>/api/staff/dms</c> group.</summary>
    /// <param name="staff">The <c>/api/staff/dms</c> route group.</param>
    /// <returns><paramref name="staff"/>, for chaining.</returns>
    public static RouteGroupBuilder MapStaffDmReadEndpoints(this RouteGroupBuilder staff)
    {
        ArgumentNullException.ThrowIfNull(staff);

        var observers = staff.MapGroup(string.Empty)
            .AddEndpointFilter<RouteGroupBuilder, EngineCockpitStaffAuthorizationFilter>()
            .RequireExerciseRole(ExerciseRoleFilter.ControllerOrEvaluator)
            .RequireDirectMessagesEnabled();

        observers.MapGet(ConversationsRoute, ListConversationsAsync);
        observers.MapGet(MessagesRoute, ReadMessagesAsync);

        return staff;
    }

    private static async Task<IResult> ListConversationsAsync(
        [FromQuery] bool? needsReply,
        [FromQuery] Guid? personaId,
        [FromQuery] string? before,
        [FromQuery] int? limit,
        StaffDmReadService service,
        CancellationToken cancellationToken) =>
        ToResult(await service.ListConversationsAsync(needsReply, personaId, before, limit, cancellationToken));

    private static async Task<IResult> ReadMessagesAsync(
        Guid conversationId,
        [FromQuery] long? before,
        [FromQuery] int? limit,
        StaffDmReadService service,
        CancellationToken cancellationToken) =>
        ToResult(await service.ReadMessagesAsync(conversationId, before, limit, cancellationToken));

    private static IResult ToResult<T>(StaffDmReadResult<T> result) => result.Outcome switch
    {
        StaffDmReadOutcome.Ok => Results.Ok(result.Value),
        StaffDmReadOutcome.NotFound => Results.NotFound(),
        StaffDmReadOutcome.Invalid => Results.BadRequest(new DmErrorDto { Error = result.Error! }),
        StaffDmReadOutcome.ScopeUnresolved => Results.Unauthorized(),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };
}

/// <summary>Route constants shared by the staff DM routes (stories 02 and 03).</summary>
public static class StaffDmRoutes
{
    /// <summary>
    /// The prefix of every staff DM route (a staff surface: not lifecycle-gated, like every <c>/api/staff</c> route).
    /// </summary>
    public const string RoutePrefix = "/api/staff/dms";
}
