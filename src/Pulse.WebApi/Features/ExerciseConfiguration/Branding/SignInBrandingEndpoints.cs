namespace Pulse.WebApi.Features.ExerciseConfiguration.Branding;

using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>The pre-auth read the participant sign-in pages take their branding from.</summary>
public static class SignInBrandingEndpoints
{
    /// <summary>The route.</summary>
    public const string Route = "/api/auth/participant/branding";

    /// <summary>
    /// Maps the read. PRE-AUTH (PreAuthAllowlist): the page asks before anyone has a session. The exercise is the
    /// host-resolved one, and an unknown host is the same bare 404 as /api/exercise-context.
    /// </summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapSignInBrandingEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet(Route, GetAsync)
            .RequireScopeLookup()
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AllowAnonymousPreAuth();

        return endpoints;
    }

    private static async Task<IResult> GetAsync(
        [FromServices] SignInBrandingService service,
        CancellationToken cancellationToken) =>
        await service.ReadAsync(cancellationToken) is { } branding ? Results.Ok(branding) : Results.NotFound();
}
