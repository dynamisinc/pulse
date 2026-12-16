namespace Pulse.WebApi.Tests.Features.Weather.Timeline;

using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Weather.Zones;

/// <summary>
/// Story 05's HTTP host: story 02's <see cref="WeatherZoneTestHost"/> plus the one edge the issue-update helper adds. The helper
/// drafts through the REAL funnel (<c>ContentPublishService</c>), which needs an <see cref="IFeedBroadcaster"/>. In
/// <c>Program.cs</c> that is <c>AddSocialRealtimeHub()</c>'s SignalR broadcaster; the zone host does not wire realtime (its
/// zone and read routes never touch the funnel), so this host doubles it with the shared <see cref="NoOpFeedBroadcaster"/>,
/// as the other funnel hosts do. A draft broadcasts nothing anyway.
/// </summary>
internal static class WeatherTimelineTestHost
{
    /// <summary>Starts the host against <paramref name="connectionString"/>.</summary>
    /// <param name="connectionString">The test database (any string when no request reaches SQL).</param>
    /// <returns>The started host.</returns>
    public static Task<WeatherZoneTestHost> StartAsync(string connectionString) =>
        WeatherZoneTestHost.StartAsync(connectionString, services => services.TryAddSingleton<IFeedBroadcaster, NoOpFeedBroadcaster>());
}
