namespace Pulse.WebApi.Features.Portal;

using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.Portal.Config;
using Pulse.WebApi.Features.Portal.Seed;

/// <summary>
/// The exercise portal's one route entry point (E3, PC-4), called once from the orchestrator-owned <c>Program.cs</c> as
/// <c>app.MapPortal()</c>. Story 04's <c>/api/portal/resources*</c> stays on its own <c>MapPortalResources()</c> line;
/// later portal backend stories (21 filler) add their <c>Map*</c> calls HERE.
/// </summary>
public static class PortalEndpointRouteBuilderExtensions
{
    /// <summary>Maps the exercise portal's routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapPortal(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapPortalConfig(); // story 03: GET /api/portal; GET|PUT /api/portal/config
        endpoints.MapPortalFillerSeed(); // story 21: POST /api/portal/filler/seed

        return endpoints;
    }
}
