namespace Pulse.WebApi.Tests.Features.ExerciseResolution;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Tests.Features.Realtime;

/// <summary>
/// #322 (Tier-2): two exercises on ONE API address, through the real <c>Program.cs</c> pipeline, over REST, the live feed
/// and CORS. No database: the address map and the sessions are stubs, everything between them is real. The API's own
/// address belongs to exercise A, as in UAT, so a wrong fallback to <c>Host</c> would show up as A.
/// </summary>
public class SharedApiAddressTests
{
    private const string ApiHost = "localhost";
    private const string SiteA = "site-a.example.com";
    private const string SiteB = "site-b.example.com";
    private const string OriginA = "https://" + SiteA;
    private const string OriginB = "https://" + SiteB;

    private static readonly Guid ExerciseA = Guid.NewGuid();
    private static readonly Guid ExerciseB = Guid.NewGuid();

    // ---- REST ----------------------------------------------------------------------------------------------------

    [Theory]
    [InlineData("participant-a", SiteA, true)]
    [InlineData("participant-b", SiteB, true)]
    [InlineData("readonly-b", SiteB, true)]
    [InlineData("participant-a", null, true)] // an already-open old page: no site named, Host is A
    [InlineData("staff-a", SiteB, true)] // staff are scoped by their session, on any site
    [InlineData("participant-a", SiteB, false)]
    [InlineData("participant-b", SiteA, false)]
    [InlineData("participant-b", null, false)]
    [InlineData("readonly-a", SiteB, false)]
    [InlineData("participant-a", "unknown.example.com", false)]
    [InlineData("readonly-a", "unknown.example.com", false)]
    [InlineData("participant-a", "not a host", false)]
    public async Task Rest_HonoursASession_OnlyOnItsOwnSite(string token, string? site, bool honoured)
    {
        using var api = new ApiFactory();
        using var client = api.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/test-probe/not-mapped");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (site is not null)
        {
            request.Headers.TryAddWithoutValidation(RequestedSite.HeaderName, site);
        }

        var response = await client.SendAsync(request);

        // Nothing is mapped at the path, so 404 is what a session that PASSED every check gets.
        response.StatusCode.Should().Be(honoured ? HttpStatusCode.NotFound : HttpStatusCode.Forbidden);
    }

    // ---- Live feed -----------------------------------------------------------------------------------------------

    [Fact]
    public async Task LiveFeed_TwoSitesOnOneApiAddress_EachReceivesOnlyItsOwnExercise()
    {
        using var api = new ApiFactory();
        await using var a = Listen(api, "participant-a", $"?pulse_site={SiteA}");
        await using var b = Listen(api, "readonly-b", $"?pulse_site={SiteB}");
        await a.Connection.StartAsync();
        await b.Connection.StartAsync();

        // The group join completes just after the handshake, so send until each side has heard its own exercise.
        await SendUntilAsync(api, ExerciseA, "for-a", a);
        await SendUntilAsync(api, ExerciseB, "for-b", b);
        await SendAsync(api, ExerciseA, "for-a");
        await SendAsync(api, ExerciseB, "for-b");
        await Task.Delay(TimeSpan.FromMilliseconds(250));

        a.Received.Distinct().Should().Equal("for-a");
        b.Received.Distinct().Should().Equal("for-b");
    }

    [Theory]
    [InlineData("participant-a", "?pulse_site=" + SiteB)]
    [InlineData("readonly-a", "?pulse_site=" + SiteB)]
    [InlineData("participant-a", "?pulse_site=unknown.example.com")]
    [InlineData("readonly-a", "?pulse_site=unknown.example.com")]
    [InlineData("participant-a", "?pulse_site=")]
    [InlineData("participant-a", "?pulse_site=" + SiteA + "&pulse_site=" + SiteA)]
    [InlineData("participant-b", "")]
    [InlineData("readonly-b", "")] // no site named: only the hub's own check stands between B's viewer and A's feed
    public async Task LiveFeed_SessionOfAnotherExerciseOrUnusableSite_NeverHearsAnything(string token, string query)
    {
        using var api = new ApiFactory();
        await using var listener = Listen(api, token, query);
        try
        {
            await listener.Connection.StartAsync();
        }
        catch (Exception ex) when (ex is HttpRequestException or InvalidOperationException or OperationCanceledException or System.IO.IOException)
        {
            // Refused at negotiate. The abort in OnConnectedAsync can also surface just after the handshake.
        }

        for (var i = 0; i < 20 && listener.Connection.State != HubConnectionState.Disconnected; i++)
        {
            await SendAsync(api, ExerciseA, "for-a");
            await SendAsync(api, ExerciseB, "for-b");
            await Task.Delay(TimeSpan.FromMilliseconds(50));
        }

        listener.Connection.State.Should().Be(HubConnectionState.Disconnected);
        listener.Received.Should().BeEmpty();
    }

    // ---- CORS ----------------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(OriginA, true)]
    [InlineData(OriginB, true)]
    [InlineData("https://unknown.example.com", false)]
    [InlineData("http://" + SiteB, false)]
    [InlineData(OriginB + ":8443", false)]
    [InlineData(OriginB + "/", false)]
    [InlineData("https://" + SiteB + ".evil.example", false)]
    [InlineData("null", false)]
    public async Task Preflight_AllowsOnlyProvisionedHttpsSites(string origin, bool allowed)
    {
        using var api = new ApiFactory(appOwnsCors: true);

        var response = await PreflightAsync(api, "/api/session", origin, "authorization,x-pulse-site");

        AllowedOrigin(response).Should().Be(allowed ? origin : null);
        if (allowed)
        {
            response.Headers.GetValues("Access-Control-Allow-Credentials").Should().Equal("true");
            response.Headers.GetValues("Access-Control-Allow-Headers").Single().Should().Contain("x-pulse-site");
        }
    }

    [Fact]
    public async Task ASiteThatDoesNotNameItself_IsRefused_SoItCannotShowTheHostsExercise()
    {
        using var api = new ApiFactory(appOwnsCors: true);
        using var client = api.CreateClient();

        AllowedOrigin(await PreflightAsync(api, "/api/session", OriginB, "authorization")).Should().BeNull();
        AllowedOrigin(await GetAsync(client, OriginB, site: null)).Should().BeNull();
        AllowedOrigin(await GetAsync(client, OriginB, SiteA)).Should().BeNull("it names a site other than its own");
        AllowedOrigin(await GetAsync(client, OriginB, SiteB)).Should().Be(OriginB);
    }

    [Fact]
    public async Task LiveFeedPreflight_IsAllowedByTheSiteInTheUrl()
    {
        using var api = new ApiFactory(appOwnsCors: true);
        const string Path = "/hubs/exercise/negotiate?negotiateVersion=1&pulse_site=";

        AllowedOrigin(await PreflightAsync(api, Path + SiteB, OriginB, "authorization")).Should().Be(OriginB);
        AllowedOrigin(await PreflightAsync(api, Path + SiteA, OriginB, "authorization")).Should().BeNull();
    }

    [Fact]
    public async Task TheConfiguredFrontend_IsAllowed_WithOrWithoutNamingItself()
    {
        using var api = new ApiFactory(appOwnsCors: true, frontendBaseUrl: "https://main.example.com");
        using var client = api.CreateClient();

        AllowedOrigin(await PreflightAsync(api, "/api/session", "https://main.example.com", "authorization"))
            .Should().Be("https://main.example.com");
        var response = await GetAsync(client, "https://main.example.com", site: null);
        AllowedOrigin(response).Should().Be("https://main.example.com");
        response.Headers.GetValues("Access-Control-Allow-Credentials").Should().Equal("true");
        response.Headers.GetValues("Access-Control-Expose-Headers").Should().Equal("Content-Disposition");
    }

    [Fact]
    public async Task SwitchOff_ExerciseSitesAreRefused_AndTheConfiguredAnswerIsUnchanged()
    {
        using var api = new ApiFactory(appOwnsCors: false, frontendBaseUrl: "https://main.example.com");
        using var client = api.CreateClient();

        AllowedOrigin(await PreflightAsync(api, "/api/session", OriginB, "x-pulse-site")).Should().BeNull();
        var response = await GetAsync(client, "https://main.example.com", site: null);
        AllowedOrigin(response).Should().Be("https://main.example.com");
        response.Headers.Contains("Access-Control-Allow-Credentials").Should().BeFalse(
            "App Service adds this header today; a second one from the app could make browsers refuse the answer");
    }

    // ---- Harness -------------------------------------------------------------------------------------------------

    private static string? AllowedOrigin(HttpResponseMessage response)
        => response.Headers.TryGetValues("Access-Control-Allow-Origin", out var values) ? values.Single() : null;

    private static async Task<HttpResponseMessage> PreflightAsync(ApiFactory api, string path, string origin, string headers)
    {
        using var client = api.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Options, path);
        request.Headers.TryAddWithoutValidation("Origin", origin);
        request.Headers.Add("Access-Control-Request-Method", "GET");
        request.Headers.Add("Access-Control-Request-Headers", headers);
        return await client.SendAsync(request);
    }

    private static async Task<HttpResponseMessage> GetAsync(HttpClient client, string origin, string? site)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/health");
        request.Headers.Add("Origin", origin);
        if (site is not null)
        {
            request.Headers.Add(RequestedSite.HeaderName, site);
        }

        return await client.SendAsync(request);
    }

    private static Listener Listen(ApiFactory api, string token, string query)
    {
        var connection = new HubConnectionBuilder()
            .WithUrl(new Uri($"http://{ApiHost}/hubs/exercise{query}"), options =>
            {
                options.HttpMessageHandlerFactory = _ => api.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
                options.AccessTokenProvider = () => Task.FromResult<string?>(token);
            })
            .Build();
        var listener = new Listener(connection);
        connection.On<ParticipantPostDto>("PostReceived", post => listener.Received.Enqueue(post.Text));
        return listener;
    }

    private static async Task SendUntilAsync(ApiFactory api, Guid exerciseId, string text, Listener listener)
    {
        for (var i = 0; i < 100 && listener.Received.IsEmpty; i++)
        {
            await SendAsync(api, exerciseId, text);
            await Task.Delay(TimeSpan.FromMilliseconds(50));
        }

        listener.Received.Should().NotBeEmpty("the connection must hear its own exercise");
    }

    private static async Task SendAsync(ApiFactory api, Guid exerciseId, string text)
    {
        await using var scope = api.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<IFeedBroadcaster>().BroadcastPostAsync(exerciseId, new ParticipantPostDto
        {
            Id = Guid.NewGuid().ToString(),
            AuthorPersonaId = Guid.NewGuid().ToString(),
            Text = text,
            ScenarioTime = "2033-09-04T14:05:00.0000000+00:00",
            Counts = new ParticipantPostCounts(0, 0, 0),
        });
    }

    private sealed record Listener(HubConnection Connection) : IAsyncDisposable
    {
        public ConcurrentQueue<string> Received { get; } = new();

        public ValueTask DisposeAsync() => Connection.DisposeAsync();
    }

    // ---- The base domain setting ---------------------------------------------------------------------------------

    [Theory]
    [InlineData("pulse.example.com", true)]
    [InlineData("https://pulse.example.com", false)]
    [InlineData(null, false)]
    public void TheBaseDomainSetting_ReachesTheRunningApp(string? configured, bool on)
    {
        using var api = new ApiFactory();
        using var host = api.WithWebHostBuilder(builder => builder.UseSetting("ExerciseAddresses:BaseDomain", configured));

        // The resolver, the CORS list and both creation paths require this instance, so none can silently run without it.
        host.Services.GetRequiredService<ExerciseBaseDomain>().LabelOf("flood.pulse.example.com")
            .Should().Be(on ? "flood" : null);
    }

    private sealed class ApiFactory : WebApplicationFactory<Program>
    {
        private static readonly string[] Variables =
            ["ConnectionStrings__DefaultConnection", "Cors__AppOwned", "Authentication__FrontendBaseUrl"];

        // Program.cs reads these while it builds, so they must be environment variables (see CorsTests).
        public ApiFactory(bool appOwnsCors = false, string? frontendBaseUrl = null)
        {
            Environment.SetEnvironmentVariable(
                Variables[0], "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;");
            Environment.SetEnvironmentVariable(Variables[1], appOwnsCors ? "true" : null);
            Environment.SetEnvironmentVariable(Variables[2], frontendBaseUrl);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
            => builder.ConfigureTestServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IHostExerciseResolver, Addresses>());
                services.RemoveAll<IExerciseSiteDirectory>();
                services.AddSingleton<IExerciseSiteDirectory, Addresses>();
                services.RemoveAll<ISessionAuthenticator>();
                services.AddSingleton<ISessionAuthenticator, Sessions>();
                services.Replace(ServiceDescriptor.Singleton(TestFeedBroadcasters.FixedStatus("live")));
            });

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            foreach (var variable in Variables)
            {
                Environment.SetEnvironmentVariable(variable, null);
            }
        }
    }

    private sealed class Addresses : IHostExerciseResolver, IExerciseSiteDirectory
    {
        private static readonly Dictionary<string, Guid> Map = new()
        {
            [ApiHost] = ExerciseA,
            [SiteA] = ExerciseA,
            [SiteB] = ExerciseB,
        };

        public Task<Guid?> ResolveExerciseIdAsync(string? rawHost, CancellationToken cancellationToken)
            => Task.FromResult<Guid?>(
                ExerciseHostName.TryNormalize(rawHost, out var host) && Map.TryGetValue(host, out var id) ? id : null);

        public ValueTask<bool> IsExerciseAddressAsync(string host, CancellationToken cancellationToken)
            => ValueTask.FromResult(Map.ContainsKey(host));
    }

    /// <summary>A token is <c>{kind}-{a|b}</c>. A session keeps ONE id, as a real one does, across its requests.</summary>
    private sealed class Sessions : ISessionAuthenticator
    {
        private readonly ConcurrentDictionary<string, AuthenticatedSession> _sessions = new();

        public Task<AuthenticatedSession?> AuthenticateAsync(string rawToken, CancellationToken cancellationToken)
            => Task.FromResult<AuthenticatedSession?>(_sessions.GetOrAdd(rawToken, token =>
            {
                var parts = token.Split('-');
                return new AuthenticatedSession
                {
                    SessionId = Guid.NewGuid(),
                    ExerciseId = parts[1] == "a" ? ExerciseA : ExerciseB,
                    Kind = parts[0],
                    StaffUserId = null,
                    PrincipalId = $"principal-{token}",
                    ActingHumanId = $"human-{token}",
                };
            }));
    }
}
