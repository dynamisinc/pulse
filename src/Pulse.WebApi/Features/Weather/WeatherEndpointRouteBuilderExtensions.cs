namespace Pulse.WebApi.Features.Weather;

using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Seed;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Features.Weather.Zones;

/// <summary>
/// The weather channel's one route entry point (weather-source, E6), called once from the orchestrator-owned
/// <c>Program.cs</c> as <c>app.MapWeather()</c>.
/// </summary>
/// <remarks>
/// Story 02 maps the zone API (<c>/api/weather/zones*</c>), story 03 the site read (<c>/api/weather/{site,summary}</c>).
/// Later weather backend stories (05 timeline, 15 sample seed) added their <c>Map*</c> calls HERE, guarded by <c>WeatherCompositionRootWiringTests</c>; none edits
/// <c>Program.cs</c>.
/// </remarks>
public static class WeatherEndpointRouteBuilderExtensions
{
    /// <summary>Maps the weather channel's routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapWeather(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapWeatherZones(); // story 02: /api/weather/zones*
        endpoints.MapWeatherRead(); // story 03: /api/weather/site, /api/weather/summary
        endpoints.MapWeatherTimeline(); // story 05: /api/weather/timeline, /api/weather/products/{id}/issue-update
        endpoints.MapWeatherSampleSeed(); // story 15: /api/weather/seed-sample-timeline

        return endpoints;
    }
}
