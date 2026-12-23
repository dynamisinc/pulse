namespace Pulse.WebApi.Tests.Features.Weather.Seed;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Weather;
using Pulse.WebApi.Features.Weather.Seed;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.DayWord;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Weather story 15 AC-4 over HTTP without Docker: a TestServer around the real <c>AddChannels()</c> + <c>AddWeather()</c> and
/// <c>MapWeather()</c> (so the SHIPPED staff and controller filters guard the route) on EF InMemory with the central exercise
/// filter. A participant or anonymous caller (no staff session) is 401; a staff user with another role, or not assigned to the
/// exercise, is 403; a controller seeds (200) and a repeat is 200 with nothing created. The service ACs are
/// <see cref="WeatherSampleSeedServiceTests"/>; the real <c>Program</c> wiring is <c>WeatherCompositionRootWiringTests</c>.
/// </summary>
public sealed class WeatherSampleSeedEndpointsTests
{
    private static readonly DateTimeOffset ScenarioNow = new(2027, 1, 12, 15, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task AC4_AParticipantOrAnonymousCaller_Is401_AndNothingIsWritten()
    {
        await using var host = await Host.StartAsync();
        host.StaffUserId = null; // a participant session carries no staff session

        using var response = await host.PostAsync("{}");

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await host.CountItemsAsync()).Should().Be(0);
    }

    [Theory]
    [InlineData("evaluator")]
    [InlineData("observer")]
    public async Task AC4_AStaffUserWhoIsNotAController_Is403(string role)
    {
        await using var host = await Host.StartAsync(role);

        using var response = await host.PostAsync("{}");

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await host.CountItemsAsync()).Should().Be(0);
    }

    [Fact]
    public async Task AC4_AStaffUserNotAssignedToTheExercise_Is403()
    {
        await using var host = await Host.StartAsync();
        host.StaffUserId = Guid.NewGuid();

        using var response = await host.PostAsync("{}");

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task AC1_AController_Seeds_200_AndARepeatIs200WithNothingCreated()
    {
        await using var host = await Host.StartAsync();

        using var first = await host.PostAsync("{\"startScenarioTime\":\"2027-01-12T09:00:00-06:00\"}");
        using var second = await host.PostAsync(null);

        first.StatusCode.Should().Be(HttpStatusCode.OK, await first.Content.ReadAsStringAsync());
        using var body = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
        var root = body.RootElement;
        root.EnumerateObject().Select(p => p.Name).Should().Equal("startScenarioTime", "zone", "items", "createdCount", "notes");
        root.GetProperty("createdCount").GetInt32().Should().Be(3);
        root.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("status").GetString())
            .Should().OnlyContain(status => status == ChannelVocabulary.StatusScheduled);
        root.GetProperty("items")[0].EnumerateObject().Select(p => p.Name).Should().Equal(
            "step", "id", "externalRef", "kind", "status", "scheduledScenarioTime", "created", "deleted");

        second.StatusCode.Should().Be(HttpStatusCode.OK, "an empty body seeds from scenario now; here everything already exists");
        using var again = JsonDocument.Parse(await second.Content.ReadAsStringAsync());
        again.RootElement.GetProperty("createdCount").GetInt32().Should().Be(0);
        (await host.CountItemsAsync()).Should().Be(3);
    }

    [Fact]
    public async Task AC1_AMalformedStart_Is400_ProblemDetails()
    {
        await using var host = await Host.StartAsync();

        using var response = await host.PostAsync("{\"startScenarioTime\":\"soon\"}");

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.GetProperty("detail").GetString().Should().Be(WeatherSampleSeedService.StartFormatMessage);
    }

    private sealed class Host : IAsyncDisposable
    {
        private readonly WebApplication _app;
        private readonly DbContextOptions<PulseDbContext> _options;

        private Host(WebApplication app, DbContextOptions<PulseDbContext> options, Guid exerciseId)
        {
            _app = app;
            _options = options;
            ExerciseId = exerciseId;
            Client = app.GetTestClient();
        }

        public Guid ExerciseId { get; }

        public Guid? StaffUserId { get; set; }

        public HttpClient Client { get; }

        public static async Task<Host> StartAsync(string role = "controller")
        {
            var exerciseId = Guid.NewGuid();
            var staffUserId = Guid.NewGuid();
            var options = new DbContextOptionsBuilder<PulseDbContext>().UseInMemoryDatabase($"weather-seed-{Guid.NewGuid():N}").Options;
            await using (var seed = new PulseDbContext(options, new ExerciseContext { CurrentExerciseId = exerciseId }))
            {
                seed.Exercises.Add(new Exercise
                {
                    OrganizationId = Organization.DefaultOrganizationId,
                    Id = exerciseId,
                    Name = "Kestrel County storm",
                    TimeZone = "America/Chicago",
                    Status = "live",
                });
                seed.StaffUsers.Add(StaffTenantSeed.StaffUserFor(staffUserId));
                seed.Enrollments.Add(new Enrollment
                {
                    Id = Guid.NewGuid(), PersonId = staffUserId, ExerciseId = exerciseId, Role = role, CreatedAt = DateTimeOffset.UtcNow,
                });
                seed.Outlets.Add(ChannelRows.Outlet(exerciseId, "weather-desk", ChannelVocabulary.Weather));
                seed.WeatherZones.Add(new WeatherZone
                {
                    Id = Guid.NewGuid(), ExerciseId = exerciseId, Slug = "kestrel-county-north", Name = "Kestrel County (North)",
                    Kind = "county", SortOrder = 1, IsDefault = true, Version = 1,
                });
                await seed.SaveChangesAsync();
            }

            Host? host = null;
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            builder.Services.AddScoped<IExerciseContext>(_ => new ExerciseContext { CurrentExerciseId = exerciseId });
            builder.Services.AddScoped<IOrganizationContext>(_ => new OrganizationContext { CurrentOrganizationId = Organization.DefaultOrganizationId });
            builder.Services.AddScoped(services => new PulseDbContext(options, services.GetRequiredService<IExerciseContext>()));
            builder.Services.AddScoped<ICurrentStaffSessionAccessor>(_ => new StubCurrentStaffSessionAccessor(
                host!.StaffUserId is { } staff ? new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = staff } : null));
            builder.Services.AddSingleton<IExerciseClock>(new StubExerciseClock(ScenarioNow));
            builder.Services.AddSingleton(TimeProvider.System);
            builder.Services.AddSingleton<IFeedBroadcaster, NoOpFeedBroadcaster>();
            builder.Services.AddScoped<StaffAssignmentService>();
            builder.Services.AddChannels();
            builder.Services.AddWeather();
            builder.Services.RemoveAll<Microsoft.Extensions.Hosting.IHostedService>(); // no background sweeps in this probe

            var app = builder.Build();
            app.MapWeather();
            await app.StartAsync();
            host = new Host(app, options, exerciseId) { StaffUserId = staffUserId };
            return host;
        }

        public Task<HttpResponseMessage> PostAsync(string? json)
        {
            var request = new HttpRequestMessage(HttpMethod.Post, WeatherSampleSeedEndpoints.SeedRoute);
            if (json is not null)
            {
                request.Content = new StringContent(json, Encoding.UTF8, "application/json");
            }

            return Client.SendAsync(request);
        }

        public async Task<int> CountItemsAsync()
        {
            await using var db = new PulseDbContext(_options, new ExerciseContext { CurrentExerciseId = ExerciseId });
            return await db.IncludingSoftDeleted<ContentItem>().CountAsync();
        }

        public async ValueTask DisposeAsync()
        {
            Client.Dispose();
            await _app.DisposeAsync();
        }
    }
}
