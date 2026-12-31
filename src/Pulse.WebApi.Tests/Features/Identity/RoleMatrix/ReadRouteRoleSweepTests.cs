namespace Pulse.WebApi.Tests.Features.Identity.RoleMatrix;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Tests.Data;

/// <summary>
/// The read half of the route matrix (<see cref="RoleMatrixTests"/> covers the routes that change something). Every GET
/// route of the real host is requested as each non-staff caller. A route that lets one through must be listed here, so a
/// new staff read that forgets its gate fails the build instead of reaching a participant.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ReadRouteRoleSweepTests
{
    private static readonly MatrixRole[] SimulationRoles = [MatrixRole.Participant, MatrixRole.Pio, MatrixRole.ReadOnly];

    /// <summary>Reads anyone may make before signing in.</summary>
    private static readonly HashSet<string> Public = new(StringComparer.Ordinal)
    {
        // Only the names of the offered ways to sign in, for the sign-in page.
        "/api/auth/participant/methods",
        "/api/auth/sso/methods",
        // Sends the browser to the sign-in page with a message. Reads nothing.
        "/api/auth/sso/callback",

        // The brand name, logo and colors a planner chose for the sign-in page itself.
        "/api/auth/participant/branding",
        "/api/build",
        "/api/exercise-context",
        "/health",
        "/health/ready",
    };

    /// <summary>Reads that belong to the simulation, or to the caller's own session. A press route also needs a PIO's own organization.</summary>
    private static readonly HashSet<string> Simulation = new(StringComparer.Ordinal)
    {
        "/api/alerts",
        "/api/alerts/history",
        "/api/brand-tokens",
        "/api/channel-nav-config",
        "/api/channels/news/content/",
        "/api/channels/news/content/{outletSlug}/{contentSlug}",
        "/api/channels/press/content/",
        "/api/channels/press/content/{outletSlug}/{contentSlug}",
        "/api/channels/weather/content/",
        "/api/channels/weather/content/{outletSlug}/{contentSlug}",
        "/api/chrome-config",
        "/api/clock",
        "/api/dms/conversations",
        "/api/dms/conversations/{conversationId:guid}/messages",
        "/api/feed",
        "/api/feed/pinned",
        "/api/link-previews",
        "/api/media/documents/{id}",
        "/api/outlets",
        "/api/outlets/{slug}",
        "/api/overlay-state",
        "/api/personas",
        "/api/personas/suggestions",
        "/api/personas/{personaId:guid}/followers",
        "/api/personas/{personaId:guid}/following",
        "/api/personas/{personaId:guid}/posts",
        "/api/portal",
        "/api/portal/resources",
        "/api/portal/resources/{id:guid}",
        "/api/posts/{postId:guid}/edits",
        "/api/press/approvals",
        "/api/press/approvals/{releaseId:guid}",
        "/api/press/disclosure",
        "/api/press/orgs",
        "/api/press/releases",
        "/api/press/releases/{id:guid}",
        "/api/press/releases/{id:guid}/audit",
        "/api/press/releases/{id:guid}/revisions/{number:int}",
        "/api/session",
        "/api/shell-state",
        "/api/threads/{postId}",
        "/api/weather/site",
        "/api/weather/summary",
        "/api/weather/zones",
    };

    private readonly MsSqlContainerFixture _fixture;

    public ReadRouteRoleSweepTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task EveryReadRoute_NotListedForParticipants_RefusesEveryNonStaffCaller()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        await world.SetStatusAsync("live", DateTimeOffset.UtcNow.AddDays(-1));
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);

        var routes = host.RouteEndpoints()
            .Where(endpoint => endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods.Contains("GET") == true)
            .Select(endpoint => $"/{endpoint.RoutePattern.RawText!.TrimStart('/')}")
            .Distinct(StringComparer.Ordinal)
            .Order(StringComparer.Ordinal)
            .ToList();
        routes.Should().NotBeEmpty();
        Simulation.Except(routes).Should().BeEmpty("a listed route that is no longer mapped is stale");

        var open = new List<string>();
        foreach (var route in routes.Where(route => !Public.Contains(route)))
        {
            var roles = Simulation.Contains(route) ? [MatrixRole.Anonymous] : SimulationRoles.Append(MatrixRole.Anonymous);
            foreach (var role in roles)
            {
                using var client = world.Client(host, await world.TokenForAsync(role));
                using var response = await client.GetAsync(new Uri(PathOf(route, world), UriKind.Relative));
                if (response.StatusCode is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden))
                {
                    open.Add($"{route} as {role}: {(int)response.StatusCode}");
                }
            }
        }

        open.Should().BeEmpty("only a listed read may answer a caller who is not staff");
    }

    private static string PathOf(string route, RoleMatrixWorld world)
    {
        var path = route
            .Replace("{exerciseId:guid}", world.ExerciseId.ToString(), StringComparison.Ordinal)
            .Replace("{number}", "1", StringComparison.Ordinal);
        path = Regex.Replace(path, @"\{[^}:]+:guid\}", _ => Guid.NewGuid().ToString());
        path = Regex.Replace(path, @"\{[^}:]+:int\}", "1");
        return Regex.Replace(path, @"\{[^}]+\}", "matrix-probe");
    }
}
