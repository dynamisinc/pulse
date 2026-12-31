namespace Pulse.WebApi.Features.Weather.Seed;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Weather.Timeline;

/// <summary>
/// The scripted-storm sample seed route (weather-source story 15, #766), mapped by <c>MapWeather()</c>:
/// <c>POST /api/weather/seed-sample-timeline</c> with an optional <c>{ startScenarioTime? }</c>.
/// </summary>
/// <remarks>
/// <b>Staff only</b> (planners in build, controllers always), exactly as story 05's issue-update route: the SHIPPED
/// <see cref="EngineCockpitStaffAuthorizationFilter"/> (no staff session or unresolved scope → <c>401</c>, so a participant is
/// refused; a staff user not assigned to the exercise → <c>403</c>) then <see cref="ChannelContentRoleFilter"/> (any
/// other staff role → <c>403</c>). The exercise is never a route, query or body value. Success is <c>200</c> with
/// <see cref="WeatherSampleSeedDto"/> on the first run and on every repeat; errors are ProblemDetails with a readable
/// <c>detail</c> and an <c>errors</c> array.
/// </remarks>
public static class WeatherSampleSeedEndpoints
{
    /// <summary>The seed route.</summary>
    public const string SeedRoute = "/api/weather/seed-sample-timeline";

    /// <summary>Maps the seed route.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapWeatherSampleSeed(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .MapGroup(string.Empty)
            .RequireChannelContentWriter()
            .MapPost(SeedRoute, SeedAsync);
        return endpoints;
    }

    private static async Task<IResult> SeedAsync(
        WeatherSampleSeedRequest? request,
        [FromServices] WeatherSampleSeedService seed,
        CancellationToken cancellationToken)
    {
        var result = await seed.SeedAsync(request, cancellationToken);
        return result.Outcome switch
        {
            WeatherTimelineOutcome.Ok when result.Value is { } value => Results.Json(value),
            WeatherTimelineOutcome.Invalid => Problem(result.Errors, StatusCodes.Status400BadRequest),
            WeatherTimelineOutcome.Conflict => Problem(result.Errors, StatusCodes.Status409Conflict),
            WeatherTimelineOutcome.Unauthorized => Results.Unauthorized(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static IResult Problem(IReadOnlyList<string> errors, int statusCode) =>
        Results.Problem(
            detail: string.Join(" ", errors),
            statusCode: statusCode,
            extensions: new Dictionary<string, object?> { [WeatherTimelineEndpoints.ErrorsExtension] = errors });
}
