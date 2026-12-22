namespace Pulse.WebApi.Tests.Features.Identity.RateLimits;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.DayWord;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.PersonalLinks;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// The shared pieces of the #934 single-venue suites: the routes, the limits the deployment REALLY sets (read from the
/// committed <c>infrastructure/modules/webapp.bicep</c>, so lowering one there fails a test) and a host whose every
/// request comes from one public IP.
/// </summary>
internal static class SingleVenueHost
{
    public const int People = 100;
    public const string JoinRoute = "/api/auth/join";
    public const string WordRoute = "/api/auth/word";
    public const string LoginRoute = "/api/auth/login";
    public const string SharedRoute = "/api/auth/shared";
    public const string SessionRoute = "/api/session";
    public const string JoinKey = "Authentication:EasyLogin:JoinPermitPerMinute";
    public const string WordKey = "Authentication:EasyLogin:WordPermitPerMinute";
    public const string LoginKey = "Authentication:RateLimits:ParticipantLoginPerMinute";
    public const string SharedKey = "Authentication:RateLimits:SharedLoginPerMinute";
    public const string SessionKey = "Authentication:RateLimits:SessionPerMinute";
    public const string StaffKey = "Authentication:RateLimits:StaffLoginPerMinute";

    /// <summary>The per-minute limits <c>webapp.bicep</c> sets, as configuration keys.</summary>
    public static Dictionary<string, string?> DeployedLimits()
    {
        var bicep = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "ConfigFixtures", "webapp.bicep"));
        var limits = Regex.Matches(bicep, @"name:\s*'(Authentication__\w+PerMinute)'\s*value:\s*'([^']*)'")
            .ToDictionary(m => m.Groups[1].Value.Replace("__", ":", StringComparison.Ordinal), m => (string?)m.Groups[2].Value);

        limits.Keys.Should().Contain([JoinKey, WordKey, LoginKey, SharedKey, SessionKey], "the deployment sizes every participant limit");
        return limits;
    }

    public static HttpClient Client(IHost host, string hostname)
    {
        var client = host.GetTestClient();
        client.BaseAddress = new Uri($"http://{hostname}");
        return client;
    }

    /// <summary>
    /// The real sign-in and session slices in <c>Program.cs</c> order, every request from one public IP. With no
    /// <paramref name="connectionString"/> the database never connects, and host resolution, session authentication and
    /// default-deny are left out so a request with no session reaches the limiter.
    /// </summary>
    public static async Task<IHost> StartAsync(Dictionary<string, string?> settings, string? connectionString = null)
    {
        return await new HostBuilder()
            .ConfigureAppConfiguration(configuration => configuration.AddInMemoryCollection(settings))
            .ConfigureWebHost(web => web
                .UseTestServer()
                .ConfigureServices((context, services) =>
                {
                    services.AddRouting();
                    services.AddDbContext<PulseDbContext>(options => options.UseSqlServer(
                        connectionString ?? "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;"));
                    services.AddExerciseScoping();
                    services.AddExerciseResolution();
                    services.AddStaffIdentity(context.Configuration);
                    services.AddSessions(context.Configuration);
                    services.AddSessionAuthorization();
                    services.AddParticipantAccounts();
                    services.AddSharedReadOnly();
                    services.AddExerciseClock();
                    services.AddEasyLoginFoundation();
                    services.AddPersonalLinks();
                    services.AddDayWord();
                })
                .Configure(app =>
                {
                    app.Use((context, next) =>
                    {
                        context.Connection.RemoteIpAddress = IPAddress.Parse("203.0.113.50");
                        return next(context);
                    });
                    app.UseRouting();
                    if (connectionString is not null)
                    {
                        app.UseExerciseResolution();
                        app.UseSessionAuthentication();
                        app.UseAuthorization();
                    }

                    app.UseRateLimiter();
                    app.UseEndpoints(endpoints =>
                    {
                        endpoints.MapPersonalLinkEndpoints();
                        endpoints.MapDayWordEndpoints();
                        endpoints.MapAccountEndpoints();
                        endpoints.MapSharedReadOnlyEndpoints();
                        endpoints.MapSessionEndpoints();
                    });
                }))
            .StartAsync();
    }
}
