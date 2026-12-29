namespace Pulse.WebApi.Features.DirectMessages.Staff;

using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;

/// <summary>
/// The staff send route (story 02, SOC-061): <c>POST /api/staff/dms/messages</c>
/// <c>{senderPersonaId, recipientPersonaId, body, clientMessageId}</c>, a controller sending as a persona through the same
/// <see cref="DmMessageWriter"/> (origin <c>controller-as-persona</c>, the controller as acting human).
/// </summary>
/// <remarks>
/// <para>
/// <b>Gate order:</b> <see cref="EngineCockpitStaffAuthorizationFilter"/> (401 no staff session or no scope, 403 not
/// assigned) → <see cref="ExerciseRoleFilter.ControllerOnly"/> (403 for an evaluator or planner) →
/// <see cref="DirectMessagesExtensions.RequireDirectMessagesEnabled{TBuilder}"/> (404 while the switch is off) → the handler.
/// Rate limited by the <c>dm-send</c> policy, which keys its buckets per session, so a controller's sends never spend a
/// participant's allowance; the request size is capped like the participant send.
/// </para>
/// <para>
/// <b>No pause or lifecycle gate.</b> <c>/api/staff</c> is not lifecycle-gated and the route carries no
/// <c>RefuseWhenWritesPaused()</c>: a controller may answer while the exercise is paused or frozen, as staff posts may.
/// </para>
/// </remarks>
public static class StaffDmSendEndpoints
{
    /// <summary>The send route, relative to <see cref="StaffDmRoutes.RoutePrefix"/>.</summary>
    public const string SendRoute = "/messages";

    /// <summary>Registers story 02's service. Idempotent.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns><paramref name="services"/>, for chaining.</returns>
    public static IServiceCollection AddStaffDmSend(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddScoped<StaffDmSendService>();
        return services;
    }

    /// <summary>Maps story 02's route onto the <c>/api/staff/dms</c> group.</summary>
    /// <param name="staff">The <c>/api/staff/dms</c> route group.</param>
    /// <returns><paramref name="staff"/>, for chaining.</returns>
    public static RouteGroupBuilder MapStaffDmSendEndpoints(this RouteGroupBuilder staff)
    {
        ArgumentNullException.ThrowIfNull(staff);

        var controllers = staff.MapGroup(string.Empty)
            .AddEndpointFilter<RouteGroupBuilder, EngineCockpitStaffAuthorizationFilter>()
            .RequireExerciseRole(ExerciseRoleFilter.ControllerOnly)
            .RequireDirectMessagesEnabled();

        controllers.MapPost(SendRoute, SendAsync)
            .RequireRateLimiting(DmRateLimiterPolicy.PolicyName)
            .WithMetadata(new RequestSizeLimitAttribute(DmEndpoints.MaxRequestBodyBytes));

        return staff;
    }

    private static async Task<IResult> SendAsync(
        StaffSendDmRequest? request,
        HttpContext httpContext,
        StaffDmSendService service,
        CancellationToken cancellationToken)
    {
        // The filters already admitted a controller; re-read the memoized caller for the acting human and session (COR-018),
        // never a body value, and fail closed if it is somehow not a controller.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        if (!caller.Holds(ExerciseRoleSets.Controller))
        {
            return caller.Refusal();
        }

        if (request is null)
        {
            return Results.BadRequest(new DmErrorDto { Error = "A request body is required." });
        }

        var result = await service.SendAsync(request, caller.PersonId, caller.SessionId, cancellationToken);
        return result.Outcome switch
        {
            StaffDmSendOutcome.Sent => Results.Ok(StaffDmMessageDto.FromMessage(result.Message!)),
            StaffDmSendOutcome.Invalid => Results.BadRequest(new DmErrorDto { Error = result.Error! }),
            StaffDmSendOutcome.ParticipantHeldPersona => Results.Json(
                new DmRefusalDto { Reason = StaffDmRefusalReasons.ParticipantHeldPersona },
                statusCode: StatusCodes.Status409Conflict),
            StaffDmSendOutcome.Removed => Results.Json(
                new DmRefusalDto { Reason = DmRefusalDto.MessageRemovedReason },
                statusCode: StatusCodes.Status409Conflict),
            StaffDmSendOutcome.ScopeUnresolved => Results.Unauthorized(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }
}
