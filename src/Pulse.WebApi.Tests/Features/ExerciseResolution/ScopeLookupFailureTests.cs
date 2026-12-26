namespace Pulse.WebApi.Tests.Features.ExerciseResolution;

using System;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// #1020: a database fault while a request's scope is being worked out is answered 503, never the 401, 403 or 404 that
/// tells a signed-in person's browser it was refused. The real <c>Program</c> pipeline and the REAL host resolver (and,
/// where a test says so, the real session authenticator) run against a database that refuses connections. Docker-free.
/// </summary>
public class ScopeLookupFailureTests
{
    private static readonly Guid Exercise = Guid.NewGuid();

    [Theory]
    [InlineData("/api/session")]
    [InlineData("/api/feed")]
    public async Task HostLookupFails_ParticipantSession_Answers503_NotForbidden(string route)
    {
        using var api = new ApiFactory(new StubSessions("participant"));

        var response = await SendAsync(api, HttpMethod.Get, route, token: "t");

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        response.Headers.RetryAfter.Should().NotBeNull("the client is told that trying again is worthwhile");
    }

    [Theory]
    [InlineData("/api/session")]
    [InlineData("/api/feed")]
    public async Task SessionLookupFails_Answers503_NotUnauthorized(string route)
    {
        using var api = new ApiFactory(sessions: null);

        var response = await SendAsync(api, HttpMethod.Get, route, token: "t");

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Theory]
    [InlineData("GET", "/api/exercise-context")]
    [InlineData("POST", "/api/auth/login")]
    [InlineData("POST", "/api/auth/shared")]
    [InlineData("POST", "/api/auth/join")]
    [InlineData("POST", "/api/auth/word")]
    public async Task HostLookupFails_PreAuthRouteThatNeedsTheExercise_Answers503(string method, string route)
    {
        using var api = new ApiFactory(sessions: null);

        var response = await SendAsync(api, new HttpMethod(method), route, token: null);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Fact]
    public async Task HostLookupFails_ParticipantSession_CanStillSignOut()
    {
        using var api = new ApiFactory(new StubSessions("participant"));

        // The sign-out handler runs and meets the same dead database: anything but the middleware's 503.
        var response = await SendOrThrowAsync(api, "/api/auth/logout", new { }, token: "t");

        response.Should().NotBe(HttpStatusCode.ServiceUnavailable);
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("some-org", false)]
    public async Task HostLookupFails_StaffSignIn_IsRefusedOnlyWhenTheHostWouldDecideTheOrganization(string? slug, bool refused)
    {
        using var api = new ApiFactory(sessions: null);

        var response = await SendOrThrowAsync(
            api, "/api/auth/staff/login", new { email = "a@example.com", password = "x", orgSlug = slug }, token: null);

        (response == HttpStatusCode.ServiceUnavailable).Should().Be(refused);
    }

    [Theory]
    [InlineData("/health", null)]
    [InlineData("/health", "t")]
    [InlineData("/api/build", null)]
    [InlineData("/api/build", "t")]
    public async Task LookupsFail_RoutesThatNeedNoDatabase_StillAnswer200(string route, string? token)
    {
        using var api = new ApiFactory(sessions: null);

        (await SendAsync(api, HttpMethod.Get, route, token)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task HostLookupFails_AnonymousCallToAProtectedRoute_IsStill401()
    {
        using var api = new ApiFactory(sessions: null);

        (await SendAsync(api, HttpMethod.Get, "/api/feed", token: null)).StatusCode
            .Should().Be(HttpStatusCode.Unauthorized, "with no token there is nothing the lookup could have confirmed");
    }

    [Fact]
    public async Task HostResolvesToNoExercise_ParticipantSession_IsStill403()
    {
        using var api = new ApiFactory(new StubSessions("participant"), new NoExercise());

        (await SendAsync(api, HttpMethod.Get, "/api/session", token: "t")).StatusCode
            .Should().Be(HttpStatusCode.Forbidden, "a completed lookup that found no exercise is a real mismatch");
    }

    [Fact]
    public async Task HostResolvesToNoExercise_ExerciseContext_IsStill404()
    {
        using var api = new ApiFactory(sessions: null, new NoExercise());

        (await SendAsync(api, HttpMethod.Get, "/api/exercise-context", token: null)).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
    }

    /// <summary>The status of a POST, or <c>null</c> when its handler ran and failed on the database (TestServer rethrows).</summary>
    private static async Task<HttpStatusCode?> SendOrThrowAsync(ApiFactory api, string route, object body, string? token)
    {
        using var client = api.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, route) { Content = JsonContent.Create(body) };
        if (token is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        try
        {
            using var response = await client.SendAsync(request);
            return response.StatusCode;
        }
        catch (Microsoft.Data.SqlClient.SqlException)
        {
            return null;
        }
    }

    private static async Task<HttpResponseMessage> SendAsync(ApiFactory api, HttpMethod method, string route, string? token)
    {
        using var client = api.CreateClient();
        using var request = new HttpRequestMessage(method, route);
        if (token is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        if (method == HttpMethod.Post)
        {
            request.Content = JsonContent.Create(new { });
        }

        return await client.SendAsync(request);
    }

    private sealed class ApiFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionVariable = "ConnectionStrings__DefaultConnection";
        private readonly ISessionAuthenticator? _sessions;
        private readonly IHostExerciseResolver? _hosts;

        public ApiFactory(ISessionAuthenticator? sessions, IHostExerciseResolver? hosts = null)
        {
            _sessions = sessions;
            _hosts = hosts;

            // Port 1 refuses at once, so the lookups really fail rather than being stubbed to.
            Environment.SetEnvironmentVariable(
                ConnectionVariable,
                "Server=tcp:127.0.0.1,1;Database=x;User ID=x;Password=x;Connect Timeout=1;ConnectRetryCount=0");
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
            => builder.ConfigureTestServices(services =>
            {
                if (_sessions is not null)
                {
                    services.Replace(ServiceDescriptor.Singleton(_sessions));
                }

                if (_hosts is not null)
                {
                    services.Replace(ServiceDescriptor.Singleton(_hosts));
                }
            });

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionVariable, null);
        }
    }

    private sealed class NoExercise : IHostExerciseResolver
    {
        public Task<Guid?> ResolveExerciseIdAsync(string? rawHost, CancellationToken cancellationToken)
            => Task.FromResult<Guid?>(null);
    }

    private sealed class StubSessions(string kind) : ISessionAuthenticator
    {
        public Task<AuthenticatedSession?> AuthenticateAsync(string rawToken, CancellationToken cancellationToken)
            => Task.FromResult<AuthenticatedSession?>(new AuthenticatedSession
            {
                SessionId = Guid.NewGuid(),
                ExerciseId = Exercise,
                Kind = kind,
                PrincipalId = "principal",
                ActingHumanId = "human",
            });
    }
}
