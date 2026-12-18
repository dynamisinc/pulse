namespace Pulse.WebApi.Tests.Features.Channels;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Content.Staff;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Channels.Outlets;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.ExerciseConfiguration;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Social;
using Xunit;

/// <summary>
/// Composition-root guard for the channels foundation (FC-9.10; plain <see cref="FactAttribute"/>s, no Docker): boots
/// the REAL <c>Program</c> host with no override and proves the M1 schema reaches the request-scoped
/// <see cref="PulseDbContext"/> that <c>Program.cs</c> registers — every channel entity in the model, under the central
/// exercise filter — and that the <c>AddChannels()</c> / <c>MapChannels()</c> seams are wired: story 03's outlet routes
/// are mapped exactly once, refuse an anonymous caller (never a 404, which is what an unwired slice looks like), and its
/// services resolve.
/// </summary>
/// <remarks>
/// Story 01 registered no service of its own (schema only); stories 03+ extend this file as they fill
/// <c>AddChannels()</c> / <c>MapChannels()</c> (story 03: the outlet registry; story 04: the publish funnel; story 08: the
/// enablement gate; story 10: the alert source and the <c>/api/alerts*</c> routes; story 07: the staff
/// <c>/api/content-items*</c> routes). Resolving services only needs the host
/// to BUILD, so it is fed a dummy, never-connecting connection string; the anonymous probe is answered before any database
/// work.
/// </remarks>
public sealed class ChannelsCompositionRootWiringTests
{
    [Fact]
    public void ProgramCs_ResolvesTheScopedContext_WithEveryM1EntityUnderTheExerciseFilter()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        var context = scope.ServiceProvider.GetRequiredService<PulseDbContext>();

        foreach (var type in new[]
                 {
                     typeof(Outlet), typeof(ContentItem), typeof(ContentItemRevision), typeof(ContentItemMedia),
                     typeof(ChannelAlert), typeof(PortalConfig), typeof(PortalResource), typeof(WeatherZone),
                 })
        {
            var entity = context.Model.FindEntityType(type);
            entity.Should().NotBeNull("{0} is part of the context Program.cs registers", type.Name);
            entity!.FindDeclaredQueryFilter(null).Should().NotBeNull("{0} is covered by the central exercise filter", type.Name);
        }

        context.Model.FindEntityType(typeof(InjectItem))!.FindProperty(nameof(InjectItem.ContentItemId))
            .Should().NotBeNull("the folded inject column is mapped");
        context.Database.HasPendingModelChanges().Should().BeFalse("the deployed migrations describe the registered model");
    }

    [Fact]
    public void AddChannels_IsIdempotent_AndRegistersTheOutletRegistry()
    {
        var once = new ServiceCollection().AddChannels();
        var twice = new ServiceCollection().AddChannels().AddChannels();

        twice.Should().HaveCount(once.Count, "every registration is a TryAdd, so a second call adds nothing");
        once.Should().ContainSingle(d => d.ServiceType == typeof(ISkinOverridesValidator) && d.Lifetime == ServiceLifetime.Singleton);
        once.Should().ContainSingle(d => d.ServiceType == typeof(OutletService) && d.Lifetime == ServiceLifetime.Scoped);
        once.Should().ContainSingle(d => d.ServiceType == typeof(OutletDefaultsCatalog));

        // Story 10: the alert source registers once however often AddChannels() runs.
        twice.Count(d => d.ServiceType == typeof(IAlertRaiser)).Should().Be(1);
        twice.Count(d => d.ServiceType == typeof(AlertService)).Should().Be(1);
        twice.Count(d => d.ServiceType == typeof(AlertReader)).Should().Be(1);
        twice.Count(d => d.ServiceType == typeof(IPlatformAlertNotifier)).Should().Be(1);
        twice.Count(d => d.ServiceType == typeof(IHostedService) && d.ImplementationType == typeof(AlertExpirySweeper))
            .Should().Be(1, "story 10's expiry sweep runs once per host");

        // Story 18: the real paired poster and its funnel call register once, scoped (the publish's unit of work).
        twice.Should().ContainSingle(d => d.ServiceType == typeof(IPairedSocialPoster))
            .Which.Should().Match<ServiceDescriptor>(d => d.ImplementationType == typeof(PairedSocialPoster) && d.Lifetime == ServiceLifetime.Scoped);
        twice.Should().ContainSingle(d => d.ServiceType == typeof(IPairedPostPublisher))
            .Which.ImplementationType.Should().Be<FunnelPairedPostPublisher>();
        twice.Count(d => d.ServiceType == typeof(PostIngestService)).Should().Be(1);

        // Story 18 Gate-1: the paired post's lifecycle observer, its takedown and the link card reader register once.
        twice.Count(d => d.ServiceType == typeof(IContentPublishedObserver) && d.ImplementationType == typeof(PairedPostLifecycleObserver))
            .Should().Be(1, "a retract must hide the paired post once, not once per AddChannels() call");
        twice.Should().ContainSingle(d => d.ServiceType == typeof(IPairedPostTakedown))
            .Which.ImplementationType.Should().Be<ModerationPairedPostTakedown>();
        twice.Count(d => d.ServiceType == typeof(Pulse.WebApi.Features.Social.Moderation.PostTakedownService)).Should().Be(1);
        twice.Should().ContainSingle(d => d.ServiceType == typeof(IPostLinkPreviewReader))
            .Which.ImplementationType.Should().Be<PairedPostLinkPreviewReader>();
    }

    [Fact]
    public void AHostThatRegisteredItsOwnPairedPoster_KeepsIt()
    {
        // TryAdd: a test seam (or a host) registered before AddChannels() wins, so the weather/funnel harness fakes survive.
        var services = new ServiceCollection();
        services.AddScoped<IPairedSocialPoster, Publish.FakePairedPoster>();
        services.AddChannels();

        services.Should().ContainSingle(d => d.ServiceType == typeof(IPairedSocialPoster))
            .Which.ImplementationType.Should().Be<Publish.FakePairedPoster>();
    }

    [Fact]
    public void ProgramCs_ResolvesTheRealPairedPoster_OverThePostIngestFunnel()
    {
        // Story 18: the funnel's paired-post seam is no longer empty in the REAL host. The poster resolves, its funnel call
        // is the production publisher (never a substitute), and it posts through the SAME PostIngestService the
        // POST /api/posts route uses (AddSocialPostWrite); no Program.cs edit.
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        scope.ServiceProvider.GetRequiredService<IPairedSocialPoster>().Should().BeOfType<PairedSocialPoster>();
        scope.ServiceProvider.GetRequiredService<IPairedPostPublisher>().Should().BeOfType<FunnelPairedPostPublisher>();
        scope.ServiceProvider.GetRequiredService<PostIngestService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<IContentPublishService>().Should().BeOfType<ContentPublishService>();

        // Gate-1: the retract/delete hide goes through Social's real takedown, and Social's reads get the real card reader.
        scope.ServiceProvider.GetRequiredService<IPairedPostTakedown>().Should().BeOfType<ModerationPairedPostTakedown>();
        scope.ServiceProvider.GetServices<IContentPublishedObserver>().OfType<PairedPostLifecycleObserver>().Should().ContainSingle();
        scope.ServiceProvider.GetRequiredService<IPostLinkPreviewReader>().Should().BeOfType<PairedPostLinkPreviewReader>();
        scope.ServiceProvider.GetRequiredService<IParticipantPostProjector>().Should().BeOfType<ParticipantPostProjector>();
    }

    [Fact]
    public void ProgramCs_ResolvesThePublishFunnel_AndItsSeams()
    {
        // Story 04: the funnel, its projector, the profile registry and the startup check reach the REAL host through
        // AddChannels(); no Program.cs edit.
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        scope.ServiceProvider.GetRequiredService<IContentPublishService>().Should().BeOfType<ContentPublishService>();
        scope.ServiceProvider.GetRequiredService<ContentProjector>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<IContentPermalinks>().Should().BeSameAs(ContentPermalinks.Instance);
        var profiles = factory.Services.GetRequiredService<ISanitizerProfileRegistry>();
        profiles.Contains(ISanitizerProfileRegistry.Plain).Should().BeTrue();
        profiles.Contains(ISanitizerProfileRegistry.RichBasic).Should().BeTrue();
        profiles.Contains(ISanitizerProfileRegistry.RichTables).Should().BeTrue();
        factory.Services.GetServices<IHostedService>().OfType<ContentKindStartupCheck>().Should().ContainSingle();
    }

    [Fact]
    public void AKindNamingAnUnregisteredProfile_FailsHostStart()
    {
        using var factory = new WiringProbeFactory(services =>
            services.AddScoped<IContentKindDescriptor>(_ => new Publish.TestKindDescriptor("probe_kind", "news", "no-such-profile")));

        var start = () => factory.Services;

        // news 01 now ships `article` + `article-rich`, so the probe uses a kind and profile no channel registers.
        start.Should().Throw<InvalidOperationException>().WithMessage("*no-such-profile*not registered*");
    }

    [Theory]
    [InlineData("00:00:00")]
    [InlineData("-00:00:01")]
    public void AlertOptions_ANonPositiveBroadcastTimeout_IsRefused(string timeout)
    {
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [$"{ChannelAlertOptions.SectionName}:BroadcastTimeout"] = timeout,
            })
            .Build());
        services.AddChannelAlerts();
        using var provider = services.BuildServiceProvider();

        var read = () => provider.GetRequiredService<IOptions<ChannelAlertOptions>>().Value;

        read.Should().Throw<OptionsValidationException>().WithMessage("*BroadcastTimeout*");
    }

    [Fact]
    public void ProgramCs_WiresTheAlertSource_AndItsRoutes()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        scope.ServiceProvider.GetRequiredService<IAlertRaiser>().Should().BeOfType<AlertService>();
        scope.ServiceProvider.GetRequiredService<IPlatformAlertNotifier>().Should().BeOfType<NullPlatformAlertNotifier>(
            "the SOC-072 bridge is a no-op until notifications story 03 replaces it");
        scope.ServiceProvider.GetRequiredService<ParticipantShellConfigService>().Should().NotBeNull(
            "GET /api/alerts delegates to the alert source, so the shell config service must still resolve");
        factory.Services.GetServices<IHostedService>().OfType<AlertExpirySweeper>().Should().ContainSingle();

        var routes = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .SelectMany(e => (e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? [])
                .Select(method => $"{method} {e.RoutePattern.RawText}"))
            .ToList();

        routes.Should().Contain(new[]
        {
            "GET /api/alerts",
            "GET /api/alerts/history",
            "POST /api/alerts",
            "POST /api/alerts/{id:guid}/clear",
        });
    }

    /// <summary>Story 03: every <c>/api/outlets*</c> route, mapped by <c>MapChannels()</c>.</summary>
    /// <returns>The method and raw route pattern of each route.</returns>
    public static TheoryData<string, string> OutletRoutes() => new()
    {
        { "GET", "/api/outlets" },
        { "GET", "/api/outlets/{slug}" },
        { "GET", "/api/outlets/staff" },
        { "POST", "/api/outlets" },
        { "PUT", "/api/outlets/{id:guid}" },
        { "DELETE", "/api/outlets/{id:guid}" },
        { "POST", "/api/outlets/reorder" },
        { "POST", "/api/outlets/defaults" },
    };

    [Fact]
    public void ProgramCs_MapsEveryOutletRoute_ExactlyOnce()
    {
        using var factory = new WiringProbeFactory();
        var dataSource = factory.Services.GetRequiredService<EndpointDataSource>();

        foreach (var route in OutletRoutes())
        {
            var (method, pattern) = ((string)route[0], (string)route[1]);
            dataSource.Endpoints
                .OfType<RouteEndpoint>()
                .Count(endpoint =>
                    string.Equals(endpoint.RoutePattern.RawText, pattern, StringComparison.OrdinalIgnoreCase)
                    && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) ?? false))
                .Should().Be(1, "{0} {1} must be wired into Program.cs exactly once (MapChannels -> MapOutlets)", method, pattern);
        }
    }

    [Fact]
    public void ProgramCs_ResolvesTheOutletServices()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();

        scope.ServiceProvider.GetRequiredService<OutletService>().Should().NotBeNull();
        factory.Services.GetRequiredService<ISkinOverridesValidator>().Should().BeOfType<SkinOverridesValidator>();
        factory.Services.GetRequiredService<OutletDefaultsCatalog>().ForChannel("weather").Should().ContainSingle();
    }

    [Theory]
    [MemberData(nameof(OutletRoutes))]
    public async Task AnAnonymousCall_IsRefused_NeverA404(string method, string pattern)
    {
        using var factory = new WiringProbeFactory(resolveExercise: true);
        using var client = factory.CreateClient();

        using var request = new HttpRequestMessage(
            new HttpMethod(method),
            pattern
                .Replace("{id:guid}", "00000000-0000-0000-0000-000000000001", StringComparison.Ordinal)
                .Replace("{slug}", "metro-desk-9", StringComparison.Ordinal));
        using var response = await client.SendAsync(request);

        response.StatusCode.Should().Be(
            HttpStatusCode.Unauthorized,
            "{0} {1}: an anonymous caller is refused before any handler or database work (an unwired route would 404)",
            method,
            pattern);
    }

    [Fact]
    public void ProgramCs_ResolvesTheChannelEnablementGate_ThroughAddChannels()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();

        scope.ServiceProvider.GetRequiredService<IChannelEnablement>().Should().BeOfType<ChannelEnablement>(
            "story 08 registers the gate RequireChannelEnabled resolves per request; a missing line 500s every gated route");
    }

    [Fact]
    public void ProgramCs_RegistersTheContentScheduleRunner_ThroughAddChannels()
    {
        // Story 05: the runner is a hosted service on the REAL host; no Program.cs edit. Its wake-up wiring (#673) is
        // guarded beside the other sleepers in IdleBackgroundWorkCompositionRootTests.
        using var factory = new WiringProbeFactory();
        factory.Services.GetServices<IHostedService>().OfType<ContentScheduleRunner>().Should().ContainSingle()
            .Which.IsActive.Should().BeTrue("Program.cs composes the pause tiers and the exercise clock the runner needs");

        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();
        scope.ServiceProvider.GetRequiredService<IScheduledContentPublisher>().Should().BeOfType<ContentPublishService>();
        scope.ServiceProvider.GetRequiredService<ScheduledByReader>().Should().NotBeNull();

        var twice = new ServiceCollection().AddChannels().AddChannels();
        twice.Count(d => d.ServiceType == typeof(IHostedService)
                && d.ImplementationFactory?.Method.ReturnType == typeof(ContentScheduleRunner))
            .Should().Be(1, "the runner runs once per host however often AddChannels() is called");

        // A slice host that composes no pause tiers or clock still starts, with an inert runner (#817 CI: the outlet hosts).
        using var slice = new ServiceCollection()
            .AddLogging()
            .AddSingleton<IConfiguration>(new ConfigurationBuilder().Build())
            .AddChannels()
            .BuildServiceProvider();
        slice.GetServices<IHostedService>().OfType<ContentScheduleRunner>().Should().ContainSingle()
            .Which.IsActive.Should().BeFalse();
    }

    /// <summary>Story 07: every <c>/api/content-items*</c> route, mapped by <c>MapChannels()</c>.</summary>
    /// <returns>The method and raw route pattern of each route.</returns>
    public static TheoryData<string, string> StaffContentRoutes() => new()
    {
        { "GET", "/api/content-items" },
        { "GET", "/api/content-items/{id:guid}" },
        { "GET", "/api/content-items/{id:guid}/preview" },
        { "POST", "/api/content-items" },
        { "PUT", "/api/content-items/{id:guid}" },
        { "DELETE", "/api/content-items/{id:guid}" },
        { "POST", "/api/content-items/{id:guid}/publish" },
        { "POST", "/api/content-items/{id:guid}/schedule" },
        { "POST", "/api/content-items/{id:guid}/unschedule" },
        { "POST", "/api/content-items/{id:guid}/retract" },
        { "POST", "/api/content-items/{id:guid}/restore" },
        { "POST", "/api/content-items/{id:guid}/revise" },
        { "POST", "/api/content-items/{id:guid}/feature" },
        { "POST", "/api/content-items/feature/reorder" },
    };

    [Fact]
    public void ProgramCs_MapsEveryStaffContentRoute_ExactlyOnce_WithTheSharedPublishBucketOnTheFourPublishingRoutes()
    {
        using var factory = new WiringProbeFactory();
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();
        string[] limited = ["publish", "schedule", "revise", "retract"];

        foreach (var route in StaffContentRoutes())
        {
            var (method, pattern) = ((string)route[0], (string)route[1]);
            var matches = endpoints
                .Where(endpoint =>
                    string.Equals(endpoint.RoutePattern.RawText, pattern, StringComparison.OrdinalIgnoreCase)
                    && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) ?? false))
                .ToList();
            matches.Should().ContainSingle("{0} {1} must be wired into Program.cs exactly once (MapChannels -> MapStaffContent)", method, pattern);

            var policy = matches[0].Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName;
            var shouldLimit = limited.Any(action => pattern.EndsWith("/" + action, StringComparison.Ordinal));
            policy.Should().Be(
                shouldLimit ? ContentPublishRateLimiterPolicy.PolicyName : null,
                "{0} {1}: publish/schedule/revise/retract share one per-staff bucket; reads and draft edits are unlimited",
                method,
                pattern);
        }
    }

    [Theory]
    [MemberData(nameof(StaffContentRoutes))]
    public async Task AnAnonymousStaffContentCall_IsRefused_NeverA404(string method, string pattern)
    {
        using var factory = new WiringProbeFactory(resolveExercise: true);
        using var client = factory.CreateClient();

        using var request = new HttpRequestMessage(
            new HttpMethod(method), pattern.Replace("{id:guid}", "00000000-0000-0000-0000-000000000001", StringComparison.Ordinal));
        using var response = await client.SendAsync(request);

        response.StatusCode.Should().Be(
            HttpStatusCode.Unauthorized,
            "{0} {1}: an anonymous caller is refused before any handler or database work (an unwired route would 404)",
            method,
            pattern);
    }

    [Fact]
    public void ProgramCs_ResolvesTheStaffContentService_OverTheRealFunnel()
    {
        // Story 07: the endpoints' service, and both funnel seams it calls, resolve to the REAL funnel through AddChannels().
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        scope.ServiceProvider.GetRequiredService<StaffContentService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<IContentPublishService>().Should().BeOfType<ContentPublishService>();
        scope.ServiceProvider.GetRequiredService<IContentFeaturing>().Should().BeOfType<ContentPublishService>(
            "feature and reorder go through the funnel too; nothing else writes ContentItem rows");

        var once = new ServiceCollection().AddChannels();
        var twice = new ServiceCollection().AddChannels().AddChannels();
        twice.Count(d => d.ServiceType == typeof(StaffContentService)).Should().Be(1);
        twice.Should().HaveCount(once.Count, "AddStaffContent() is idempotent (a second AddPolicy would throw at startup)");
    }

    /// <summary>Story 06: the participant content read routes, mapped by <c>MapChannels()</c>.</summary>
    /// <returns>The raw route pattern of each GET route.</returns>
    public static TheoryData<string> ContentReadRoutes() => new()
    {
        "/api/channels/news/content",
        "/api/channels/news/content/{outletSlug}/{contentSlug}",
        "/api/channels/press/content",
        "/api/channels/press/content/{outletSlug}/{contentSlug}",
        "/api/channels/weather/content",
        "/api/channels/weather/content/{outletSlug}/{contentSlug}",
        "/api/link-previews",
    };

    [Fact]
    public void ProgramCs_WiresTheContentReadApi_ExactlyOnce()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        scope.ServiceProvider.GetRequiredService<IInSimLinkResolver>().Should().BeOfType<InSimLinkResolver>();
        scope.ServiceProvider.GetRequiredService<ContentReadService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<ParticipantContentProjector>().Should().NotBeNull();

        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();
        foreach (string pattern in ContentReadRoutes())
        {
            var matches = endpoints
                .Where(endpoint => string.Equals(endpoint.RoutePattern.RawText?.TrimEnd('/'), pattern, StringComparison.OrdinalIgnoreCase)
                    && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains("GET") ?? false))
                .ToList();
            matches.Should().ContainSingle(
                "GET {0} is wired exactly once (MapChannels -> MapContentRead); mapped: {1}",
                pattern,
                string.Join(", ", endpoints.Select(e => e.RoutePattern.RawText).Where(p => p?.Contains("content", StringComparison.Ordinal) ?? false)));
        }

        new ServiceCollection().AddChannels().AddChannels()
            .Count(d => d.ServiceType == typeof(IInSimLinkResolver)).Should().Be(1, "AddContentRead is idempotent");
    }

    [Theory]
    [MemberData(nameof(ContentReadRoutes))]
    public async Task ContentRead_AnAnonymousCall_IsRefused_NeverA404(string pattern)
    {
        using var factory = new WiringProbeFactory(resolveExercise: true);
        using var client = factory.CreateClient();

        using var response = await client.GetAsync(pattern
            .Replace("{outletSlug}", "newsline-7", StringComparison.Ordinal)
            .Replace("{contentSlug}", "a-story", StringComparison.Ordinal));

        response.StatusCode.Should().Be(
            HttpStatusCode.Unauthorized,
            "GET {0}: an anonymous caller is refused before any handler or database work (an unwired route would 404)",
            pattern);
    }

    /// <summary>
    /// Boots the real <c>Program</c> host with a dummy, never-connecting connection string. When asked, every request
    /// resolves to a fixed exercise (a scope from the bare Host header, and still no session). Overrides nothing else.
    /// </summary>
    private sealed class WiringProbeFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";
        private const string DummyConnectionString =
            "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

        private readonly Action<IServiceCollection>? _configure;
        private readonly bool _resolveExercise;

        public WiringProbeFactory(Action<IServiceCollection>? configure = null, bool resolveExercise = false)
        {
            _configure = configure;
            _resolveExercise = resolveExercise;
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, DummyConnectionString);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            ArgumentNullException.ThrowIfNull(builder);
            if (_configure is not null)
            {
                builder.ConfigureServices(_configure);
            }

            if (_resolveExercise)
            {
                builder.ConfigureTestServices(services =>
                    services.AddSingleton<IHostExerciseResolver>(new FixedHostExerciseResolver()));
            }
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }

    private sealed class FixedHostExerciseResolver : IHostExerciseResolver
    {
        private static readonly Guid ExerciseId = Guid.Parse("cccccccc-0000-4000-8000-0000000000c3");

        public Task<Guid?> ResolveExerciseIdAsync(string? rawHost, CancellationToken cancellationToken) =>
            Task.FromResult<Guid?>(ExerciseId);
    }
}
