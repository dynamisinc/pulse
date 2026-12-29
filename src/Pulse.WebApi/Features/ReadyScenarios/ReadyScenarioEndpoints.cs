namespace Pulse.WebApi.Features.ReadyScenarios;

using Microsoft.AspNetCore.Mvc;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;

/// <summary>
/// The ready-made scenario routes (exercise-build-golive story 13). Planner role only, because a load writes everything a
/// planner sets up by hand. The exercise comes from the session, never the route (COR-001).
/// </summary>
public static class ReadyScenarioEndpoints
{
    /// <summary>The list route. A load is <c>POST {Route}/{key}/load</c>.</summary>
    public const string Route = "/api/staff/ready-scenarios";

    /// <summary>Registers the slice.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddReadyScenarios(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.AddScoped<ReadyScenarioService>();
        return services;
    }

    /// <summary>Maps the routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapReadyScenarios(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup(Route)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOnly);

        group.MapGet(string.Empty, async ([FromServices] ReadyScenarioService service, CancellationToken cancellationToken) =>
            await service.ListAsync(cancellationToken) is { } list ? Results.Ok(list) : Results.Unauthorized());

        group.MapPost("/{key}/load", async (
            string key, [FromServices] ReadyScenarioService service, CancellationToken cancellationToken) =>
        {
            var result = await service.LoadAsync(key, cancellationToken);
            return result.Outcome switch
            {
                ReadyScenarioOutcome.Ok => Results.Ok(result.Value),
                ReadyScenarioOutcome.NotFound => Results.NotFound(),
                ReadyScenarioOutcome.Unauthorized => Results.Unauthorized(),
                ReadyScenarioOutcome.Conflict => Results.Problem(result.Detail, statusCode: StatusCodes.Status409Conflict),
                _ => Results.Problem(result.Detail, statusCode: StatusCodes.Status500InternalServerError),
            };
        });

        return endpoints;
    }
}
