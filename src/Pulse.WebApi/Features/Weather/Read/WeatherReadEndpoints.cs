namespace Pulse.WebApi.Features.Weather.Read;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;

/// <summary>
/// The Weather Desk participant read routes (weather-source story 03, #754): <c>GET /api/weather/site?zone=</c> and
/// <c>GET /api/weather/summary?zone=</c>. Both GET, both read-only, both behind <c>RequireChannelEnabled("weather")</c>
/// (story F08), mapped by <c>MapWeather()</c>.
/// </summary>
/// <remarks>
/// <b>One 404.</b> A disabled weather channel, an unknown zone, another exercise's zone and an exercise with no zone are
/// the same bare <c>Results.NotFound()</c> as the gate's and the host's unknown-route 404 (XC-001). An unresolved scope is a
/// <c>401</c> (fail closed; in practice the gate's 404 answers first). The exercise is never a route, query or body value.
/// </remarks>
public static class WeatherReadEndpoints
{
    /// <summary>The site route.</summary>
    public const string SiteRoute = "/api/weather/site";

    /// <summary>The widget summary route.</summary>
    public const string SummaryRoute = "/api/weather/summary";

    /// <summary>Maps the two read routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapWeatherRead(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet(SiteRoute, SiteAsync).RequireChannelEnabled(ChannelVocabulary.Weather);
        endpoints.MapGet(SummaryRoute, SummaryAsync).RequireChannelEnabled(ChannelVocabulary.Weather);
        return endpoints;
    }

    private static async Task<IResult> SiteAsync(
        [FromQuery] string? zone,
        [FromServices] WeatherReadService reads,
        CancellationToken cancellationToken) =>
        ToResult(await reads.GetSiteAsync(zone, cancellationToken));

    private static async Task<IResult> SummaryAsync(
        [FromQuery] string? zone,
        [FromServices] WeatherReadService reads,
        CancellationToken cancellationToken) =>
        ToResult(await reads.GetSummaryAsync(zone, cancellationToken));

    /// <summary>Maps a read result onto exactly one status: fail closed, never a default/empty <c>200</c>.</summary>
    private static IResult ToResult<TValue>(ContentReadResult<TValue> result)
        where TValue : class => result.Outcome switch
        {
            ContentReadOutcome.Ok when result.Value is { } value => Results.Json(value),
            ContentReadOutcome.NotFound => Results.NotFound(),
            ContentReadOutcome.ScopeUnresolved => Results.Unauthorized(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
}
