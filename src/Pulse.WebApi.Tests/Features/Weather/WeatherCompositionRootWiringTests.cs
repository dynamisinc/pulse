namespace Pulse.WebApi.Tests.Features.Weather;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Seed;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Features.Weather.Zones;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Composition-root guard for the weather channel (FC-9.10; plain <see cref="FactAttribute"/>s, no Docker): boots the REAL
/// <c>Program</c> host and proves <c>AddWeather()</c> is wired — story 01's two kind descriptors resolve, scoped, from a
/// request scope; story 02's zone catalog and service resolve and its <c>/api/weather/zones*</c> routes are mapped once by
/// <c>MapWeather()</c> and refuse an anonymous caller (the channel gate itself is proved on the real-SQL host); story 03's
/// read service resolves and its <c>/api/weather/{site,summary}</c> routes are mapped once and refuse an anonymous caller.
/// Story 04's delivery planner is wired into the product kind and its lifecycle observer is registered.
/// Story 05's timeline service and helper resolve and its <c>/api/weather/timeline</c> and
/// <c>/api/weather/products/{id}/issue-update</c> routes are mapped once and refuse an anonymous caller.
/// Story 15's sample seed service resolves, its supersession gate is registered, and <c>/api/weather/seed-sample-timeline</c>
/// is mapped once and refuses an anonymous caller. Later weather backend stories extend this file as they fill <c>AddWeather()</c> / <c>MapWeather()</c>.
/// </summary>
public sealed class WeatherCompositionRootWiringTests
{
    [Fact]
    public void ProgramCs_ResolvesBothWeatherKindDescriptors_Scoped()
    {
        using var factory = new WiringProbeFactory();
        using var scopeA = factory.Services.CreateScope();
        using var scopeB = factory.Services.CreateScope();
        ((ExerciseContext)scopeA.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        var descriptors = scopeA.ServiceProvider.GetServices<IContentKindDescriptor>().ToList();
        var weather = descriptors.Where(d => d.ChannelId == ChannelVocabulary.Weather).ToList();

        weather.Select(d => d.Kind).Should().BeEquivalentTo(["weather_product", "forecast"]);
        weather.Should().OnlyContain(d => d.BodyPolicy == ISanitizerProfileRegistry.Plain);
        descriptors.GroupBy(d => d.Kind).Should().OnlyContain(g => g.Count() == 1, "a kind is registered once");

        scopeA.ServiceProvider.GetServices<IContentKindDescriptor>().OfType<WeatherProductDescriptor>().Single()
            .Should().BeSameAs(weather.OfType<WeatherProductDescriptor>().Single(), "descriptors are scoped");
        scopeB.ServiceProvider.GetServices<IContentKindDescriptor>().OfType<WeatherProductDescriptor>().Single()
            .Should().NotBeSameAs(weather.OfType<WeatherProductDescriptor>().Single(), "a new scope gets new descriptors");
    }

    [Fact]
    public void AddWeather_IsIdempotent()
    {
        var services = new ServiceCollection();

        services.AddWeather().AddWeather().Should().BeSameAs(services);

        services.Where(d => d.ServiceType == typeof(IContentKindDescriptor)).Select(d => d.ImplementationType)
            .Should().BeEquivalentTo([typeof(WeatherProductDescriptor), typeof(ForecastDescriptor)]);
        services.Count(d => d.ServiceType == typeof(IWeatherZoneCatalog)).Should().Be(1);
        services.Count(d => d.ServiceType == typeof(WeatherZoneService)).Should().Be(1);
        services.Count(d => d.ServiceType == typeof(WeatherReadService)).Should().Be(1);
        services.Where(d => d.ServiceType == typeof(IWeatherDeliveryPlanner)).Select(d => d.ImplementationType)
            .Should().Equal(typeof(WeatherDeliveryPlanner));
        services.Where(d => d.ServiceType == typeof(IContentPublishedObserver)).Select(d => d.ImplementationType)
            .Should().Equal(typeof(WeatherPublishedObserver));
        services.Where(d => d.ServiceType == typeof(WeatherAlertLifecycleGate)).Select(d => d.Lifetime)
            .Should().Equal(ServiceLifetime.Singleton);
        services.Where(d => d.ServiceType == typeof(IHostedService)).Select(d => d.ImplementationType)
            .Should().Equal(typeof(WeatherAlertReconcileSweeper));
        services.Count(d => d.ServiceType == typeof(WeatherTimelineService)).Should().Be(1);
        services.Count(d => d.ServiceType == typeof(WeatherIssueUpdateService)).Should().Be(1);
        services.Count(d => d.ServiceType == typeof(WeatherSampleSeedService)).Should().Be(1);
        services.Where(d => d.ServiceType == typeof(IContentPublishGate)).Select(d => d.ImplementationType)
            .Should().Equal(
                [typeof(WeatherWarningIbwPublishGate), typeof(WeatherZonePublishGate), typeof(WeatherSupersessionPublishGate)],
                "story 05 Gate 1 M-1's IBW gate, story 13's live-zone gate, then story 15's supersession gate, each once, in that order");
        services.Where(d => d.ServiceType == typeof(IContentRestoreGate)).Select(d => d.ImplementationType)
            .Should().Equal([typeof(WeatherZonePublishGate)], "story 13's live-zone check on restore, registered once");
        services.Where(d => d.ServiceType != typeof(WeatherAlertLifecycleGate) && d.ServiceType != typeof(IHostedService))
            .Should().OnlyContain(d => d.Lifetime == ServiceLifetime.Scoped);
    }

    [Fact]
    public void ProgramCs_WiresTheDeliveryPlannerIntoTheProductKind_AndTheLifecycleObserver_Scoped()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        var exerciseId = Guid.NewGuid();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = exerciseId;

        scope.ServiceProvider.GetRequiredService<IWeatherDeliveryPlanner>().Should().BeOfType<WeatherDeliveryPlanner>();
        scope.ServiceProvider.GetServices<IContentPublishedObserver>().OfType<WeatherPublishedObserver>()
            .Should().ContainSingle("story 04's lifecycle observer is registered once");

        var item = ChannelRows.ContentItem(exerciseId, Guid.NewGuid(), "tornado-warning-1");
        item.ChannelId = ChannelVocabulary.Weather;
        item.Kind = ChannelVocabulary.KindWeatherProduct;
        item.PayloadJson = WeatherPayloads.Warning().ToJsonString();
        var product = scope.ServiceProvider.GetServices<IContentKindDescriptor>().OfType<WeatherProductDescriptor>().Single();

        product.ResolvePublishOptions(item)!.Alert!.Severity.Should().Be(
            "emergency", "the descriptor resolves the planner from DI (FC-7a step 3), so a warning publishes with its alert");
    }

    [Fact]
    public void ProgramCs_ResolvesTheZoneCatalogAndService_Scoped()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();

        scope.ServiceProvider.GetRequiredService<IWeatherZoneCatalog>().Should().BeOfType<WeatherZoneCatalog>(
            "without it story 01's validators fail closed with zone_catalog_unavailable");
        scope.ServiceProvider.GetRequiredService<WeatherZoneService>().Should().NotBeNull();
    }

    [Fact]
    public void ProgramCs_ResolvesTheSiteReadService_Scoped()
    {
        using var factory = new WiringProbeFactory();
        using var scopeA = factory.Services.CreateScope();
        using var scopeB = factory.Services.CreateScope();

        var service = scopeA.ServiceProvider.GetRequiredService<WeatherReadService>();

        service.Should().BeSameAs(scopeA.ServiceProvider.GetRequiredService<WeatherReadService>());
        service.Should().NotBeSameAs(scopeB.ServiceProvider.GetRequiredService<WeatherReadService>(), "scoped, like its PulseDbContext");
    }

    /// <summary>Story 03: the two participant read routes, mapped by <c>MapWeather()</c>.</summary>
    /// <returns>The method and raw route pattern of each route.</returns>
    public static TheoryData<string, string> ReadRoutes() => new()
    {
        { "GET", "/api/weather/site" },
        { "GET", "/api/weather/summary" },
    };

    [Fact]
    public void ProgramCs_MapsEveryReadRoute_ExactlyOnce()
    {
        using var factory = new WiringProbeFactory();
        var dataSource = factory.Services.GetRequiredService<EndpointDataSource>();

        foreach (var route in ReadRoutes())
        {
            var (method, pattern) = ((string)route[0], (string)route[1]);
            var endpoints = dataSource.Endpoints
                .OfType<RouteEndpoint>()
                .Where(endpoint =>
                    string.Equals(endpoint.RoutePattern.RawText, pattern, StringComparison.OrdinalIgnoreCase)
                    && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) ?? false))
                .ToList();

            endpoints.Should().ContainSingle("{0} {1} must be wired exactly once (MapWeather -> MapWeatherRead)", method, pattern);
        }
    }

    [Theory]
    [InlineData("/api/weather/site")]
    [InlineData("/api/weather/site?zone=kestrel-county-north")]
    [InlineData("/api/weather/summary")]
    [InlineData("/api/weather/summary?zone=kestrel-county-north")]
    public async Task AnAnonymousCallToAReadRoute_IsRefused_NeverA404(string path)
    {
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var response = await client.GetAsync(new Uri(path, UriKind.Relative));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "{0}: an anonymous caller is refused before any handler (an unwired route would 404)", path);
    }

    /// <summary>Story 02: every <c>/api/weather/zones*</c> route, mapped by <c>MapWeather()</c>.</summary>
    /// <returns>The method and raw route pattern of each route.</returns>
    public static TheoryData<string, string> ZoneRoutes() => new()
    {
        { "GET", "/api/weather/zones" },
        { "GET", "/api/weather/zones/staff" },
        { "POST", "/api/weather/zones" },
        { "PUT", "/api/weather/zones/{id:guid}" },
        { "DELETE", "/api/weather/zones/{id:guid}" },
    };

    [Fact]
    public void ProgramCs_MapsEveryZoneRoute_ExactlyOnce()
    {
        using var factory = new WiringProbeFactory();
        var dataSource = factory.Services.GetRequiredService<EndpointDataSource>();

        foreach (var route in ZoneRoutes())
        {
            var (method, pattern) = ((string)route[0], (string)route[1]);
            dataSource.Endpoints
                .OfType<RouteEndpoint>()
                .Count(endpoint =>
                    string.Equals(endpoint.RoutePattern.RawText, pattern, StringComparison.OrdinalIgnoreCase)
                    && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) ?? false))
                .Should().Be(1, "{0} {1} must be wired into Program.cs exactly once (MapWeather -> MapWeatherZones)", method, pattern);
        }
    }

    [Theory]
    [InlineData("GET", "/api/weather/zones")]
    [InlineData("GET", "/api/weather/zones/staff")]
    [InlineData("POST", "/api/weather/zones")]
    [InlineData("PUT", "/api/weather/zones/00000000-0000-0000-0000-000000000001")]
    [InlineData("DELETE", "/api/weather/zones/00000000-0000-0000-0000-000000000001?version=1")]
    public async Task AnAnonymousCallToAZoneRoute_IsRefused_NeverA404(string method, string path)
    {
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        using var response = await client.SendAsync(request);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "{0} {1}: an anonymous caller is refused before any handler (an unwired route would 404)", method, path);
    }

    [Fact]
    public void ProgramCs_ResolvesTheTimelineServiceAndTheIssueUpdateHelper_Scoped()
    {
        using var factory = new WiringProbeFactory();
        using var scopeA = factory.Services.CreateScope();
        using var scopeB = factory.Services.CreateScope();

        var timeline = scopeA.ServiceProvider.GetRequiredService<WeatherTimelineService>();
        var helper = scopeA.ServiceProvider.GetRequiredService<WeatherIssueUpdateService>();

        timeline.Should().NotBeSameAs(scopeB.ServiceProvider.GetRequiredService<WeatherTimelineService>(), "scoped, like its PulseDbContext");
        helper.Should().NotBeSameAs(scopeB.ServiceProvider.GetRequiredService<WeatherIssueUpdateService>(), "scoped, like the funnel it calls");
    }

    [Fact]
    public void ProgramCs_HandsTheFunnelTheIbwAndLiveZoneGates_Once()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();

        scope.ServiceProvider.GetServices<IContentPublishGate>().OfType<WeatherWarningIbwPublishGate>()
            .Should().ContainSingle("a warning's publish / schedule is held until its IBW is filled in (Gate 1 M-1)");
        scope.ServiceProvider.GetServices<IContentPublishGate>().OfType<WeatherZonePublishGate>()
            .Should().ContainSingle("a weather item is published or scheduled only while its zones are live (story 13 H-2)");
        scope.ServiceProvider.GetServices<IContentRestoreGate>().OfType<WeatherZonePublishGate>()
            .Should().ContainSingle("a weather item is restored only while its zones are live (story 13 cold review)");
        scope.ServiceProvider.GetServices<IContentPublishGate>().OfType<WeatherSupersessionPublishGate>()
            .Should().ContainSingle("a superseder publishes only after the product it names (story 15)");
    }

    [Fact]
    public void ProgramCs_ResolvesTheSampleSeedService_Scoped()
    {
        using var factory = new WiringProbeFactory();
        using var scopeA = factory.Services.CreateScope();
        using var scopeB = factory.Services.CreateScope();

        var seed = scopeA.ServiceProvider.GetRequiredService<WeatherSampleSeedService>();

        seed.Should().NotBeSameAs(scopeB.ServiceProvider.GetRequiredService<WeatherSampleSeedService>(), "scoped, like the funnel it calls");
    }

    [Fact]
    public void ProgramCs_MapsTheSampleSeedRoute_ExactlyOnce_AsAPost()
    {
        using var factory = new WiringProbeFactory();
        var dataSource = factory.Services.GetRequiredService<EndpointDataSource>();

        dataSource.Endpoints
            .OfType<RouteEndpoint>()
            .Count(endpoint =>
                string.Equals(endpoint.RoutePattern.RawText, WeatherSampleSeedEndpoints.SeedRoute, StringComparison.OrdinalIgnoreCase)
                && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains("POST") ?? false))
            .Should().Be(1, "POST {0} must be wired exactly once (MapWeather -> MapWeatherSampleSeed)", WeatherSampleSeedEndpoints.SeedRoute);
    }

    [Fact]
    public async Task AnAnonymousCallToTheSampleSeedRoute_IsRefused_NeverA404()
    {
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var content = new StringContent("{}", System.Text.Encoding.UTF8, "application/json");
        using var response = await client.PostAsync(new Uri(WeatherSampleSeedEndpoints.SeedRoute, UriKind.Relative), content);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the staff filter refuses a participant or anonymous caller (an unwired route would 404)");
    }

    /// <summary>Story 05: the staff timeline and issue-update routes, mapped by <c>MapWeather()</c>.</summary>
    /// <returns>The method and raw route pattern of each route.</returns>
    public static TheoryData<string, string> TimelineRoutes() => new()
    {
        { "GET", "/api/weather/timeline" },
        { "POST", "/api/weather/products/{id:guid}/issue-update" },
    };

    [Fact]
    public void ProgramCs_MapsEveryTimelineRoute_ExactlyOnce()
    {
        using var factory = new WiringProbeFactory();
        var dataSource = factory.Services.GetRequiredService<EndpointDataSource>();

        foreach (var route in TimelineRoutes())
        {
            var (method, pattern) = ((string)route[0], (string)route[1]);
            dataSource.Endpoints
                .OfType<RouteEndpoint>()
                .Count(endpoint =>
                    string.Equals(endpoint.RoutePattern.RawText, pattern, StringComparison.OrdinalIgnoreCase)
                    && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) ?? false))
                .Should().Be(1, "{0} {1} must be wired exactly once (MapWeather -> MapWeatherTimeline)", method, pattern);
        }
    }

    [Theory]
    [InlineData("GET", "/api/weather/timeline")]
    [InlineData("GET", "/api/weather/timeline?zone=kestrel-county-north&from=2026-12-02T14:00:00Z")]
    [InlineData("POST", "/api/weather/products/00000000-0000-0000-0000-000000000001/issue-update")]
    public async Task AnAnonymousCallToATimelineRoute_IsRefused_NeverA404(string method, string path)
    {
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (method == "POST")
        {
            request.Content = new StringContent("{\"action\":\"update\"}", System.Text.Encoding.UTF8, "application/json");
        }

        using var response = await client.SendAsync(request);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "{0} {1}: a participant or anonymous caller is refused by the staff filter (an unwired route would 404)", method, path);
    }

    [Fact]
    public void ProgramCs_MapsTheZoneUsageRoute_ExactlyOnce_AsAGet()
    {
        using var factory = new WiringProbeFactory();
        var dataSource = factory.Services.GetRequiredService<EndpointDataSource>();

        dataSource.Endpoints
            .OfType<RouteEndpoint>()
            .Count(endpoint =>
                string.Equals(endpoint.RoutePattern.RawText, WeatherZoneEndpoints.UsageRoute, StringComparison.OrdinalIgnoreCase)
                && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains("GET") ?? false))
            .Should().Be(1, "GET {0} must be wired exactly once (MapWeather -> MapWeatherZones)", WeatherZoneEndpoints.UsageRoute);
    }

    [Fact]
    public async Task AnAnonymousCallToTheZoneUsageRoute_IsRefused_NeverA404()
    {
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var response = await client.GetAsync(new Uri("/api/weather/zones/00000000-0000-0000-0000-000000000001/usage", UriKind.Relative));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the staff filter refuses an anonymous caller (an unwired route would 404)");
    }

    /// <summary>Boots the real <c>Program</c> host with a dummy, never-connecting connection string. Overrides nothing else.</summary>
    private sealed class WiringProbeFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";
        private const string DummyConnectionString =
            "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

        public WiringProbeFactory()
        {
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, DummyConnectionString);
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }
}
