namespace Pulse.WebApi.Features.Identity.RoleMatrix;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// The write gate for channel content (ADMIN-IDENTITY-MODEL §8.2, COR-040): outlets, news, press and weather items, weather
/// zones and timeline, Top Stories and the starter stories. While the exercise is in <c>build</c> a planner or a controller
/// may write; from <c>staged</c> onward only a controller may. An evaluator is refused in every state (#61).
/// </summary>
/// <remarks>
/// <para>
/// <b>Fail closed.</b> No staff session or no resolved scope → <c>401</c>; not enrolled, or a role the state does not admit →
/// <c>403</c>. An unreadable lifecycle state admits controllers only. The role and the state are read live on every request
/// (<see cref="ExerciseCallerRole"/>), so staging the exercise ends a planner's write access on their next request.
/// </para>
/// <para>
/// <b>Unlike <see cref="StaffAuthoringRoleFilter"/></b>, a non-staff caller never passes through: these routes are staff-only.
/// A planner refused because the exercise has left <c>build</c> gets a ProblemDetails that says so, because a page they
/// opened during set-up can still show the controls.
/// </para>
/// </remarks>
public sealed class ChannelContentRoleFilter : IEndpointFilter
{
    /// <summary>What a planner is told once the exercise has left <c>build</c>.</summary>
    public const string PlannerAfterBuildMessage =
        "Planners can change channel content only until the exercise is staged. A controller can make this change.";

    private ChannelContentRoleFilter()
    {
    }

    /// <summary>The shared, immutable instance.</summary>
    public static ChannelContentRoleFilter Instance { get; } = new();

    /// <summary>The roles admitted when the exercise is in <paramref name="lifecycleState"/>.</summary>
    /// <param name="lifecycleState">The canonical lifecycle state, or <c>null</c> when unreadable.</param>
    /// <returns>The admitted set.</returns>
    public static IReadOnlySet<string> AdmittedIn(string? lifecycleState) =>
        string.Equals(lifecycleState, ExerciseLifecycleStates.Build, StringComparison.Ordinal)
            ? ExerciseRoleSets.PlannerOrController
            : ExerciseRoleSets.Controller;

    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var caller = await ExerciseCallerRole.ResolveAsync(context.HttpContext);
        if (caller.Holds(AdmittedIn(caller.LifecycleState)))
        {
            return await next(context);
        }

        return caller.Holds(ExerciseRoleSets.Planner)
            ? Results.Problem(detail: PlannerAfterBuildMessage, statusCode: StatusCodes.Status403Forbidden)
            : caller.Refusal();
    }
}

/// <summary>The mapping-site helper for <see cref="ChannelContentRoleFilter"/>.</summary>
public static class ChannelContentRoleEndpointExtensions
{
    /// <summary>Attaches the channel content write gate to a route or group.</summary>
    /// <typeparam name="TBuilder">The endpoint convention builder.</typeparam>
    /// <param name="builder">The route or group.</param>
    /// <returns>The same builder.</returns>
    public static TBuilder RequireChannelContentWriter<TBuilder>(this TBuilder builder)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.AddEndpointFilter(ChannelContentRoleFilter.Instance);
    }
}
