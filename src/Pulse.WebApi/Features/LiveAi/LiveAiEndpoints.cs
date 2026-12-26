namespace Pulse.WebApi.Features.LiveAi;

using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.RoleMatrix;

/// <summary>
/// The live-AI switches' composition and HTTP surface (autonomy-safety story 08): the organization's
/// (<c>/api/org/live-ai</c>, org admin only) and the exercise's (<c>/api/staff/live-ai</c>, read by any assigned staff,
/// written by a planner like every other exercise setting).
/// </summary>
/// <remarks>
/// No route, query or body names an organization or exercise; both come from the session (COR-001 / COR-010). Status
/// contract: <c>200</c> with the state, <c>400</c> when <c>enabled</c> is missing (nothing stored), <c>401</c> without a
/// staff session or scope, <c>403</c> for the wrong role.
/// </remarks>
public static class LiveAiEndpoints
{
    /// <summary>The organization switch.</summary>
    public const string OrganizationRoute = "/api/org/live-ai";

    /// <summary>The exercise switch.</summary>
    public const string ExerciseRoute = "/api/staff/live-ai";

    private const string EnabledRequired = "enabled is required (true or false).";

    /// <summary>Registers the switches, replacing <c>AddEngineGeneration</c>'s fail-closed default policy.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddLiveAiControls(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddSingleton(TimeProvider.System);
        services.AddScoped<LiveAiService>();
        services.Replace(ServiceDescriptor.Singleton<ILiveAiPolicy, StoredLiveAiPolicy>());
        return services;
    }

    /// <summary>Maps the four endpoints.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapLiveAiEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet(OrganizationRoute, async ([FromServices] LiveAiService service, CancellationToken cancellationToken) =>
                ToResult(await service.OrganizationAsync(enabled: null, cancellationToken)))
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        endpoints.MapPut(OrganizationRoute, async (
                [FromBody] UpdateLiveAiRequest? request, [FromServices] LiveAiService service, CancellationToken cancellationToken) =>
                request?.Enabled is { } enabled
                    ? ToResult(await service.OrganizationAsync(enabled, cancellationToken))
                    : Results.BadRequest(EnabledRequired))
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        endpoints.MapGet(ExerciseRoute, async ([FromServices] LiveAiService service, CancellationToken cancellationToken) =>
                ToResult(await service.ExerciseAsync(enabled: null, cancellationToken)))
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>();

        endpoints.MapPut(ExerciseRoute, async (
                [FromBody] UpdateLiveAiRequest? request, [FromServices] LiveAiService service, CancellationToken cancellationToken) =>
                request?.Enabled is { } enabled
                    ? ToResult(await service.ExerciseAsync(enabled, cancellationToken))
                    : Results.BadRequest(EnabledRequired))
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOnly);

        return endpoints;
    }

    /// <summary>Fails closed: an unresolved tenant, scope or row is a 401, never a default 200.</summary>
    private static IResult ToResult(object? state) => state is null ? Results.Unauthorized() : Results.Ok(state);
}
