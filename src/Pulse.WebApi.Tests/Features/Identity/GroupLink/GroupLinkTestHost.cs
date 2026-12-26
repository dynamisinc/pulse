namespace Pulse.WebApi.Tests.Features.Identity.GroupLink;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.GroupLink;
using Pulse.WebApi.Features.Identity.PersonalLinks;
using Pulse.WebApi.Features.Identity.Roster;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Pulse.WebApi.Tests.Features.Identity.DayWord;

/// <summary>
/// The real host resolution, session gate, rate limiter and group-link slice in <c>Program.cs</c>'s order, against the
/// shared SQL Server, with one exercise and its controller seeded. The wall clock is moved by hand; every log line is kept.
/// </summary>
internal sealed class GroupLinkTestHost : IAsyncDisposable
{
    public const string Site = "https://pulse.example";

    private readonly IHost _host;
    private readonly MsSqlContainerFixture _fixture;

    private GroupLinkTestHost(IHost host, MsSqlContainerFixture fixture, ManualTimeProvider clock, CapturingLoggerProvider logs)
    {
        _host = host;
        _fixture = fixture;
        Clock = clock;
        Logs = logs;
    }

    public ManualTimeProvider Clock { get; }

    public CapturingLoggerProvider Logs { get; }

    /// <summary>Exercise A: live, with one controller.</summary>
    public Venue A { get; private set; } = null!;

    public static async Task<GroupLinkTestHost> StartAsync(
        MsSqlContainerFixture fixture, bool enabled = true, string status = "live", IDictionary<string, string?>? settings = null)
    {
        var configuration = new Dictionary<string, string?>(settings ?? new Dictionary<string, string?>())
        {
            ["Authentication:FrontendBaseUrl"] = Site,
            ["Authentication:EasyLogin:GroupLinkEnabled"] = enabled ? "true" : null,
        };
        var logs = new CapturingLoggerProvider();
        var clock = new ManualTimeProvider(DateTimeOffset.UtcNow);

        var host = await new HostBuilder()
            .ConfigureAppConfiguration(builder => builder.AddInMemoryCollection(configuration))
            .ConfigureLogging(logging => logging.AddProvider(logs).SetMinimumLevel(LogLevel.Trace))
            .ConfigureWebHost(webHost => webHost
                .UseTestServer()
                .ConfigureServices((context, services) =>
                {
                    services.AddRouting();
                    services.AddSingleton<TimeProvider>(clock);
                    services.AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider());
                    services.AddDbContext<PulseDbContext>(options => options.UseSqlServer(fixture.ConnectionString));
                    services.AddExerciseScoping();
                    services.AddExerciseResolution();
                    services.AddStaffIdentity(context.Configuration);
                    services.AddSessions(context.Configuration);
                    services.AddSessionAuthorization();
                    services.AddExerciseClock();
                    services.AddEasyLoginFoundation();
                    services.AddRoster();
                    services.AddPersonalLinks();
                    services.AddGroupLink();
                })
                .Configure(app =>
                {
                    app.UseRouting();
                    app.UseExerciseResolution();
                    app.UseSessionAuthentication();
                    app.UseAuthorization();
                    app.UseRateLimiter();
                    app.UseEndpoints(endpoints =>
                    {
                        endpoints.MapGroupLinkEndpoints();
                        endpoints.MapRosterEndpoints();
                    });
                }))
            .StartAsync();

        var result = new GroupLinkTestHost(host, fixture, clock, logs);
        result.A = await result.AddVenueAsync(status);
        return result;
    }

    /// <summary>Another exercise on its own hostname, with a controller signed in.</summary>
    public async Task<Venue> AddVenueAsync(string status = "live", string role = "controller")
    {
        var hostname = $"g{Guid.NewGuid():N}.example";
        var exercise = await DayWordTestSupport.SeedExerciseAsync(_fixture, status: status, hostname: hostname);
        var staffId = await DayWordTestSupport.SeedStaffAsync(_fixture, exercise.Id, role);
        var bearer = $"staff-{Guid.NewGuid():N}";
        await using var seed = _fixture.CreateContext();
        seed.Sessions.Add(DayWordHttpTestHost.StaffSession(bearer, exercise.Id, staffId, role));
        await seed.SaveChangesAsync();
        return new Venue(this, exercise.Id, hostname, bearer);
    }

    public HttpClient Client(string hostname, string? bearer = null)
    {
        var client = _host.GetTestClient();
        client.BaseAddress = new Uri($"http://{hostname}");
        if (bearer is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }

        return client;
    }

    public PulseDbContext Db() => _fixture.CreateContext();

    public async ValueTask DisposeAsync()
    {
        await _host.StopAsync();
        _host.Dispose();
    }
}

/// <summary>One exercise as its staff and its guests reach it.</summary>
internal sealed record Venue(GroupLinkTestHost Host, Guid ExerciseId, string Hostname, string StaffBearer)
{
    public static string NewKey() => ParticipantLinkTokens.Generate();

    public async Task<JsonElement> StaffAsync(HttpMethod method, string route = GroupLinkEndpoints.StaffRoute, object? body = null)
    {
        using var response = await StaffResponseAsync(method, route, body);
        response.EnsureSuccessStatusCode();
        return JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement;
    }

    public async Task<HttpResponseMessage> StaffResponseAsync(HttpMethod method, string route, object? body = null)
    {
        using var client = Host.Client(Hostname, StaffBearer);
        using var request = new HttpRequestMessage(method, route) { Content = body is null ? null : JsonContent.Create(body) };
        return await client.SendAsync(request);
    }

    /// <summary>Creates (or reads) the link and returns its token.</summary>
    public async Task<string> CreateLinkAsync(int? maxGuests = null)
    {
        var status = await StaffAsync(HttpMethod.Post);
        if (maxGuests is not null)
        {
            await StaffAsync(HttpMethod.Put, body: new { maxGuests });
        }

        return TokenOf(status);
    }

    public static string TokenOf(JsonElement status) =>
        status.GetProperty("link").GetProperty("joinUrl").GetString()!.Split('/').Last();

    public async Task<Answer> JoinAsync(string? token, string? displayName, string? joinKey = null)
    {
        using var client = Host.Client(Hostname);
        using var response = await client.PostAsJsonAsync(GroupLinkEndpoints.GuestRoute, new { token, displayName, joinKey });
        var text = await response.Content.ReadAsStringAsync();
        return new Answer((int)response.StatusCode, text, response.Headers.CacheControl?.NoStore ?? false);
    }

    public async Task<List<Account>> AccountsAsync()
    {
        await using var db = Host.Db();
        return await db.Accounts.IgnoreQueryFilters().Include(a => a.Enrollment)
            .Where(a => a.ExerciseId == ExerciseId).ToListAsync();
    }

    public async Task<ExerciseGroupLink> LinkAsync()
    {
        await using var db = Host.Db();
        return await db.ExerciseGroupLinks.IgnoreQueryFilters().SingleAsync(l => l.ExerciseId == ExerciseId);
    }

    public Task<List<TelemetryEvent>> EventsAsync() => ReadAsync(db => db.TelemetryEvents.IgnoreQueryFilters()
        .Where(e => e.ExerciseId == ExerciseId).ToListAsync());

    public async Task<T> ReadAsync<T>(Func<PulseDbContext, Task<T>> read)
    {
        await using var db = Host.Db();
        return await read(db);
    }
}

/// <summary>A guest join's answer.</summary>
internal sealed record Answer(int Status, string Body, bool NoStore)
{
    public string? Code => Body.Length == 0 ? null
        : JsonDocument.Parse(Body).RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;

    public string? Detail => JsonDocument.Parse(Body).RootElement.GetProperty("detail").GetString();
}
