namespace Pulse.WebApi.Features.EngineRuntime.Scenario;

using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.EngineRuntime.Persistence;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.RoleMatrix;

/// <summary>
/// The AI scenario slice (engine-content-seed story 04): any assigned staff read it, planners and controllers write it.
/// Also registers what brings the engine back after a restart (engine-runtime story 07).
/// </summary>
public static class ScenarioEndpoints
{
    /// <summary>The scenario route.</summary>
    public const string Route = "/api/staff/scenario";

    /// <summary>
    /// Registers the slice. Call it after <c>AddExerciseRuntimePersistence</c> and before <c>AddReactionLoopHost</c>: hosted
    /// services start in registration order, and the safety controls must be back before the loop ticks.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddScenario(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddSingleton(TimeProvider.System);
        services.AddSingleton<EngineSafetyStateStore>();
        services.TryAddSingleton<ScenarioLoopStarter>();
        services.AddScoped<ScenarioService>();
        services.TryAddEnumerable(
            ServiceDescriptor.Singleton<IExerciseLifecycleTransitionObserver, ScenarioLifecycleObserver>());
        services.AddHostedService<EngineStateRehydrator>();
        return services;
    }

    /// <summary>Maps <c>GET</c> and <c>PUT /api/staff/scenario</c>.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapScenario(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet(Route, async ([FromServices] ScenarioService service, CancellationToken cancellationToken) =>
                ToResult(await service.GetAsync(cancellationToken)))
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>();

        endpoints.MapPut(Route, async (
                [FromBody] UpdateScenarioRequest? request,
                [FromServices] ScenarioService service,
                CancellationToken cancellationToken) =>
                request is null
                    ? Results.BadRequest("A JSON scenario body is required.")
                    : ToResult(await service.SaveAsync(request, cancellationToken)))
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOrController);

        return endpoints;
    }

    private static IResult ToResult(ScenarioResult result) =>
        result.Error is { } error ? Results.BadRequest(error)
        : result.Scenario is { } scenario ? Results.Ok(scenario)
        : Results.Unauthorized();
}
