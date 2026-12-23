namespace Pulse.WebApi.Features.Portal.Config;

using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Portal.Contracts;

/// <summary>
/// The portal config routes (exercise-portal story 03, PC-4): <c>GET /api/portal</c> (participant) and
/// <c>GET|PUT /api/portal/config</c> (staff).
/// </summary>
/// <remarks>
/// <para>
/// <b>Participant.</b> <c>GET /api/portal</c> sits behind <c>RequireChannelEnabled('portal')</c> (F08): with the channel
/// disabled a participant gets the same bare 404 as an unknown route. The gate also answers an unresolved scope with that
/// 404 before the handler runs; the handler's own <c>401</c> on an unresolved scope is defence in depth.
/// </para>
/// <para>
/// <b>Staff.</b> On empty-prefix groups, as <c>InjectEndpoints</c>: both routes behind the shipped
/// <see cref="EngineCockpitStaffAuthorizationFilter"/> (any staff role assigned to the exercise may read), and the
/// <c>PUT</c> also behind <see cref="ExerciseRoleFilter.PlannerOrController"/> (an evaluator is <c>403</c>). Neither is
/// channel-gated: planners prepare the portal before enabling it, as with F08. The <c>PUT</c> body is read inside the
/// handler, after both filters (story 04's <c>PortalResourceEndpoints</c> pattern), so a refused caller gets
/// <c>401</c>/<c>403</c>, never a binding <c>400</c>/<c>415</c>.
/// </para>
/// <para>
/// No route or body carries an exercise id (XC-001); the scope is the session's.
/// </para>
/// </remarks>
public static class PortalConfigEndpoints
{
    /// <summary>
    /// The largest <c>PUT /api/portal/config</c> body, in bytes (the roster/link endpoints' pattern). Generous: the stored
    /// JSON columns are capped at 4 KB each and the text fields are short; a bigger body is refused with <c>413</c> while
    /// it is read.
    /// </summary>
    public const int MaxRequestBodyBytes = 32 * 1024;

    /// <summary>Maps the portal config routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapPortalConfig(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet("/api/portal", GetPortalAsync).RequireChannelEnabled(ChannelVocabulary.Portal);

        var staff = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>();

        var plannerOrController = staff
            .MapGroup(string.Empty)
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOrController);

        staff.MapGet("/api/portal/config", GetConfigAsync);
        plannerOrController.MapPut("/api/portal/config", PutConfigAsync)
            .WithMetadata(new RequestSizeLimitAttribute(MaxRequestBodyBytes));

        return endpoints;
    }

    private static async Task<IResult> GetPortalAsync(
        [FromServices] IExerciseContext exerciseContext,
        [FromServices] IPortalConfigService service,
        CancellationToken cancellationToken)
    {
        if (exerciseContext.CurrentExerciseId is not { } scope || scope == Guid.Empty)
        {
            return Results.Unauthorized();
        }

        return Results.Json(await service.GetParticipantPortalAsync(cancellationToken));
    }

    private static async Task<IResult> GetConfigAsync(
        [FromServices] IPortalConfigService service,
        CancellationToken cancellationToken) =>
        Results.Json(await service.GetStaffConfigAsync(cancellationToken));

    private static async Task<IResult> PutConfigAsync(
        HttpContext httpContext,
        [FromServices] ICurrentStaffSessionAccessor staffSession,
        [FromServices] IPortalConfigService service,
        CancellationToken cancellationToken)
    {
        var staff = await staffSession.GetCurrentStaffSessionAsync(cancellationToken);
        if (staff is null)
        {
            return Results.Unauthorized();
        }

        if (await ReadBodyAsync(httpContext, cancellationToken) is not { } request)
        {
            return Results.Problem(
                detail: "A valid JSON config body is required.",
                statusCode: StatusCodes.Status400BadRequest);
        }

        var caller = new PortalStaffCaller { ActingHumanId = staff.StaffUserId.ToString() };
        var result = await service.UpdateConfigAsync(request, caller, cancellationToken);
        return result.Outcome switch
        {
            PortalWriteOutcome.Ok when result.Value is { } value => Results.Json(value),
            PortalWriteOutcome.Invalid => Results.Problem(
                detail: string.Join(" ", result.Errors),
                statusCode: StatusCodes.Status400BadRequest),
            PortalWriteOutcome.Conflict => Results.Problem(
                detail: string.Join(" ", result.Errors),
                statusCode: StatusCodes.Status409Conflict),
            PortalWriteOutcome.NotFound => Results.NotFound(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>
    /// Reads the write body INSIDE the handler, after the staff and role filters: parameter binding runs before endpoint
    /// filters, so a bound body (the contract's <c>required</c> members, a malformed or non-JSON body) would answer a
    /// refused caller with <c>400</c>/<c>415</c> instead of <c>401</c>/<c>403</c>. A missing or malformed body is
    /// <c>null</c>, as is an unsupported <c>charset</c> (the reader throws an <see cref="InvalidOperationException"/>
    /// wrapping the encoding lookup's <see cref="ArgumentException"/>; any other <see cref="InvalidOperationException"/>
    /// is a server bug and stays a <c>500</c>); an oversized one still surfaces as the server's <c>413</c>.
    /// </summary>
    internal static async Task<PortalConfigWriteRequest?> ReadBodyAsync(
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (!httpContext.Request.HasJsonContentType())
        {
            return null;
        }

        try
        {
            return await httpContext.Request.ReadFromJsonAsync<PortalConfigWriteRequest>(cancellationToken);
        }
        catch (Exception ex) when (ex is JsonException
            or InvalidOperationException { InnerException: ArgumentException }
            or BadHttpRequestException { StatusCode: not StatusCodes.Status413PayloadTooLarge })
        {
            return null;
        }
    }
}
