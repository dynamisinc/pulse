namespace Pulse.WebApi.Tests.Features.LiveAi;

using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.LiveAi;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>
/// autonomy-safety story 08: the organization and exercise live-AI switches over the real host and SQL Server. Who may
/// write them is pinned by <see cref="RoleMatrixTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class LiveAiControlsTests
{
    private readonly MsSqlContainerFixture _fixture;

    public LiveAiControlsTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerTheory]
    [InlineData(true, true, true)]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    [InlineData(false, false, false)]
    public async Task Policy_NeedsBothSwitches(bool organization, bool exercise, bool expected)
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        await SetAsync(world, organization, exercise);

        (await Policy("AzureOpenAI").IsGenerationAllowedAsync(world.ExerciseId)).Should().Be(expected);
    }

    [RequiresDockerFact]
    public async Task Policy_RefusesAnUnknownExercise_AndNeverBlocksTheOfflineProvider()
    {
        (await Policy("AzureOpenAI").IsGenerationAllowedAsync(Guid.NewGuid())).Should().BeFalse();
        (await Policy("AzureOpenAI").IsGenerationAllowedAsync(Guid.Empty)).Should().BeFalse();
        (await Policy("Fake").IsGenerationAllowedAsync(Guid.NewGuid())).Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task Host_WiresTheStoredPolicy()
    {
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);

        host.Services.GetRequiredService<ILiveAiPolicy>().Should().BeOfType<StoredLiveAiPolicy>();
        await Task.CompletedTask;
    }

    [RequiresDockerFact]
    public async Task OrgAdmin_TurnsTheOrganizationOn_OnceAudited_AndOnlyTheirOwn()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        var other = await RoleMatrixWorld.SeedAsync(_fixture);
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var admin = world.Client(host, await world.TokenForAsync(MatrixRole.OrgAdmin));

        (await admin.GetFromJsonAsync<JsonElement>(LiveAiEndpoints.OrganizationRoute))
            .GetProperty("enabled").GetBoolean().Should().BeFalse("a new organization starts with live AI off");

        for (var i = 0; i < 2; i++)
        {
            using var response = await admin.PutAsJsonAsync(LiveAiEndpoints.OrganizationRoute, new { enabled = true });
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using var read = _fixture.CreateContext();
        (await read.Organizations.SingleAsync(o => o.Id == world.OrganizationId)).LiveAiEnabled.Should().BeTrue();
        (await read.Organizations.SingleAsync(o => o.Id == other.OrganizationId)).LiveAiEnabled.Should().BeFalse();
        var audit = await read.OrgAuditEvents.IgnoreQueryFilters()
            .Where(e => e.Kind == LiveAiService.OrgLiveAiUpdatedKind && e.OrganizationId == world.OrganizationId)
            .ToListAsync();
        audit.Should().ContainSingle("the second, unchanged write records nothing")
            .Which.ActorPersonId.Should().Be(world.PersonOf(MatrixRole.OrgAdmin));
    }

    [RequiresDockerFact]
    public async Task Planner_TurnsTheExerciseOff_AndOthersSeeIt_WithoutTouchingASibling()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        var sibling = await RoleMatrixWorld.SeedAsync(_fixture, organizationId: world.OrganizationId);
        await SetAsync(world, organization: true, exercise: true);
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var planner = world.Client(host, await world.TokenForAsync(MatrixRole.Planner));
        using var evaluator = world.Client(host, await world.TokenForAsync(MatrixRole.Evaluator));

        using (var missing = await planner.PutAsJsonAsync(LiveAiEndpoints.ExerciseRoute, new { }))
        {
            missing.StatusCode.Should().Be(HttpStatusCode.BadRequest, "an absent value is never an implied off");
        }

        using (var response = await planner.PutAsJsonAsync(LiveAiEndpoints.ExerciseRoute, new { enabled = false }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var seen = await evaluator.GetFromJsonAsync<JsonElement>(LiveAiEndpoints.ExerciseRoute);
        seen.GetProperty("enabled").GetBoolean().Should().BeFalse();
        seen.GetProperty("allowedByOwner").GetBoolean().Should().BeTrue();
        seen.GetProperty("available").GetBoolean().Should().BeFalse("the test host runs the offline provider");
        seen.GetProperty("effective").GetBoolean().Should().BeFalse();

        (await Policy("AzureOpenAI").IsGenerationAllowedAsync(world.ExerciseId)).Should().BeFalse();
        (await Policy("AzureOpenAI").IsGenerationAllowedAsync(sibling.ExerciseId)).Should().BeTrue();

        await using var read = _fixture.CreateContext();
        (await read.TelemetryEvents.IgnoreQueryFilters()
                .Where(e => e.EventType == LiveAiService.ExerciseLiveAiUpdatedEventType && e.ExerciseId == world.ExerciseId)
                .ToListAsync())
            .Should().ContainSingle().Which.Actor.ActingHumanId.Should().Be(world.PersonOf(MatrixRole.Planner).ToString());
    }

    [RequiresDockerFact]
    public async Task Migration_KeepsAiOnForACustomerWithExercises_AndOffForAnEmptyOne()
    {
        var database = await _fixture.CreateIsolatedDatabaseAsync();
        await using var context = database.CreateContext();
        var migrator = context.GetService<IMigrator>();
        var migrations = context.Database.GetMigrations().ToList();
        var index = migrations.FindIndex(name => name.EndsWith("_LiveAiSwitches", StringComparison.Ordinal));
        var withExercise = Guid.NewGuid();
        var empty = Guid.NewGuid();
        var exerciseId = Guid.NewGuid();
        foreach (var id in new[] { withExercise, empty })
        {
            context.Organizations.Add(new Organization { Id = id, Name = $"Org {id:N}", Slug = $"o-{id:N}", CreatedAt = DateTimeOffset.UtcNow });
        }

        context.Exercises.Add(new Exercise { Id = exerciseId, OrganizationId = withExercise, Name = "Existing" });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();

        await migrator.MigrateAsync(migrations[index - 1]);
        await migrator.MigrateAsync(migrations[index]);

        (await context.Organizations.Where(o => o.Id == withExercise).Select(o => o.LiveAiEnabled).SingleAsync()).Should().BeTrue();
        (await context.Organizations.Where(o => o.Id == empty).Select(o => o.LiveAiEnabled).SingleAsync()).Should().BeFalse();
        (await context.Exercises.Where(e => e.Id == exerciseId).Select(e => e.LiveAiEnabled).SingleAsync()).Should().BeTrue();
    }

    private StoredLiveAiPolicy Policy(string provider)
    {
        var services = new ServiceCollection();
        services.AddScoped(_ => _fixture.CreateContext());
        return new StoredLiveAiPolicy(
            services.BuildServiceProvider().GetRequiredService<IServiceScopeFactory>(),
            Options.Create(new GenerationOptions { Provider = provider }));
    }

    private async Task SetAsync(RoleMatrixWorld world, bool organization, bool exercise)
    {
        await using var context = _fixture.CreateContext();
        await context.Organizations.Where(o => o.Id == world.OrganizationId)
            .ExecuteUpdateAsync(set => set.SetProperty(o => o.LiveAiEnabled, organization));
        await context.Exercises.Where(e => e.Id == world.ExerciseId)
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.LiveAiEnabled, exercise));
    }
}
