namespace Pulse.WebApi.Features.Portal.Seed;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Portal.Contracts;

/// <summary>
/// <c>POST /api/portal/filler/seed</c> (exercise-portal story 21, PRT-030): seeds the evergreen starter pack into the
/// session's exercise. No body; no exercise id in the route (XC-001).
/// </summary>
/// <remarks>
/// <para>
/// <b>Gate.</b> Exactly the portal config write's (story 03): the shipped <see cref="EngineCockpitStaffAuthorizationFilter"/>
/// (staff assigned to the exercise) and <see cref="ExerciseRoleFilter.PlannerOrController"/> (an evaluator is <c>403</c>).
/// Not channel-gated: with the News channel off the pack is still seeded, so it is ready when staff turn News on.
/// </para>
/// <para>
/// <b>Answers.</b> <c>200 { created, skipped, published, scheduled }</c>; <c>409</c> problem details when the exercise has
/// no news outlet; <c>500</c> problem details when the funnel refused a pack article (articles added before it are kept,
/// and a repeat call adds the rest). Two calls at once are safe: each pack article is created by exactly one of them and
/// is a skip for the other.
/// </para>
/// </remarks>
public static class FillerSeedEndpoints
{
    /// <summary>The route.</summary>
    public const string Route = "/api/portal/filler/seed";

    /// <summary>Maps the starter-pack seed route.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapPortalFillerSeed(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .MapGroup(string.Empty)
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOrController)
            .MapPost(Route, SeedAsync);

        return endpoints;
    }

    private static async Task<IResult> SeedAsync(
        [FromServices] ICurrentStaffSessionAccessor staffSession,
        [FromServices] FillerSeedService service,
        CancellationToken cancellationToken)
    {
        var staff = await staffSession.GetCurrentStaffSessionAsync(cancellationToken);
        if (staff is null)
        {
            return Results.Unauthorized();
        }

        var caller = new PortalStaffCaller { ActingHumanId = staff.StaffUserId.ToString() };
        var result = await service.SeedAsync(caller, cancellationToken);
        return result.Outcome switch
        {
            FillerSeedOutcome.Ok when result.Value is { } value => Results.Json(value),
            FillerSeedOutcome.Unauthorized => Results.Unauthorized(),
            FillerSeedOutcome.NoNewsOutlet => Results.Problem(
                detail: result.Detail,
                statusCode: StatusCodes.Status409Conflict),
            FillerSeedOutcome.Failed => Results.Problem(
                detail: result.Detail,
                statusCode: StatusCodes.Status500InternalServerError),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }
}
