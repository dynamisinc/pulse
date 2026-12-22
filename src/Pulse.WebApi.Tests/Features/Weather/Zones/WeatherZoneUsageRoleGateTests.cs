namespace Pulse.WebApi.Tests.Features.Weather.Zones;

using System;
using System.Net;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather.Zones;
using Pulse.WebApi.Tests.Features.Identity.DayWord;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Weather story 13 fresh review U4: the usage read's role gate pinned WITHOUT Docker. A TestServer around the real
/// <see cref="WeatherZoneEndpoints.MapWeatherZones"/> (the real staff and controller filters, the real service) on EF
/// InMemory, as an evaluator: the usage read is served, a controller write is refused. The full matrix (401 / 403 / roles)
/// runs on real SQL in <c>WeatherZoneEndpointsTests</c>.
/// </summary>
public sealed class WeatherZoneUsageRoleGateTests
{
    [Fact]
    public async Task AnEvaluator_ReadsTheUsage_ButCannotCreateAZone()
    {
        var exerciseId = Guid.NewGuid();
        var evaluator = Guid.NewGuid();
        var options = new DbContextOptionsBuilder<PulseDbContext>().UseInMemoryDatabase($"zone-usage-gate-{Guid.NewGuid():N}").Options;
        var zoneId = Guid.NewGuid();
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
            seed.StaffUsers.Add(StaffTenantSeed.StaffUserFor(evaluator));
            seed.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(), PersonId = evaluator, ExerciseId = exerciseId, Role = "evaluator", CreatedAt = DateTimeOffset.UtcNow,
            });
            seed.WeatherZones.Add(new WeatherZone
            {
                Id = zoneId, ExerciseId = exerciseId, Slug = "north", Name = "North", Kind = "county", SortOrder = 1, IsDefault = true, Version = 1,
            });
            await seed.SaveChangesAsync();
        }

        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddScoped<IExerciseContext>(_ => new ExerciseContext { CurrentExerciseId = exerciseId });
        builder.Services.AddScoped(services => new PulseDbContext(options, services.GetRequiredService<IExerciseContext>()));
        builder.Services.AddSingleton<ICurrentStaffSessionAccessor>(new StubCurrentStaffSessionAccessor(
            new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = evaluator }));
        builder.Services.AddSingleton<IExerciseClock>(new StubExerciseClock(WeatherZoneHarness.ScenarioNow));
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddScoped<ExerciseFactsReader>();
        builder.Services.AddScoped<StaffAssignmentService>();
        builder.Services.AddScoped<WeatherZoneService>();
        await using var app = builder.Build();
        app.MapWeatherZones();
        await app.StartAsync();
        using var client = app.GetTestClient();

        using var usage = await client.GetAsync(new Uri($"/api/weather/zones/{zoneId}/usage", UriKind.Relative));
        using var create = await client.PostAsJsonAsync(new Uri("/api/weather/zones", UriKind.Relative), WeatherZoneHarness.Body(slug: "south"));

        usage.StatusCode.Should().Be(HttpStatusCode.OK, "any assigned staff role reads the usage (the staff list's gate)");
        create.StatusCode.Should().Be(HttpStatusCode.Forbidden, "control: the same evaluator is refused a controller write");
    }
}
