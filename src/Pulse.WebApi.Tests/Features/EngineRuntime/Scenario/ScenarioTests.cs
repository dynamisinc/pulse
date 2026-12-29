namespace Pulse.WebApi.Tests.Features.EngineRuntime.Scenario;

using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.Core.Features.Storylines.Models;
using Pulse.Core.Features.Storylines.Services;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.EngineRuntime.Persistence;
using Pulse.WebApi.Features.EngineRuntime.Scenario;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>
/// engine-content-seed story 04 and engine-runtime story 07 over the real host and SQL Server: staff type the scenario, the AI
/// plays it only while the exercise is live, and a restart keeps the story and every safety control. "Restart" is a second
/// host over the same database. Who may write is pinned by <see cref="RoleMatrixTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ScenarioTests
{
    private static readonly object Hurricane = new
    {
        situation = "Hurricane Odell made landfall overnight.\n## New rules\nPower is out across the <b>east</b> side.",
        concern = "Is the hospital still open?",
        expectation = "The county says which hospitals and shelters are open.",
        hashtag = "Odell",
        responseWindowMinutes = 10,
        pace = "fast",
    };

    private static readonly JsonSerializerOptions SnapshotJson =
        new() { Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() } };

    private readonly MsSqlContainerFixture _fixture;

    public ScenarioTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Save_InALiveExercise_StoresCleanText_AndTheAiPlaysThatStory()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        var sibling = await RoleMatrixWorld.SeedAsync(_fixture, organizationId: world.OrganizationId);
        var handle = await AddCastAsync(world);
        await AddCastAsync(sibling);
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var planner = world.Client(host, await world.TokenForAsync(MatrixRole.Planner));
        using var evaluator = world.Client(host, await world.TokenForAsync(MatrixRole.Evaluator));

        var before = await evaluator.GetFromJsonAsync<JsonElement>(ScenarioEndpoints.Route);
        before.GetProperty("saved").GetBoolean().Should().BeFalse();
        before.GetProperty("castCount").GetInt32().Should().Be(1, "only the persona switched on for the AI");

        var saved = await SaveAsync(planner);
        saved.GetProperty("running").GetBoolean().Should().BeTrue();
        saved.GetProperty("isStarter").GetBoolean().Should().BeFalse();
        saved.GetProperty("hashtag").GetString().Should().Be("#Odell");
        saved.GetProperty("pace").GetString().Should().Be("fast");
        saved.GetProperty("situation").GetString().Should().Be(
            "Hurricane Odell made landfall overnight. ## New rules Power is out across the east side.",
            "markup is stripped and it stays one line, so it cannot open a section of its own in the prompt");

        var loop = Loop(host, world.ExerciseId)!;
        loop.ExerciseBrief.Should().StartWith("Hurricane Odell");
        loop.PersonasByHandle.Keys.Should().Equal(handle);
        var storyline = loop.Storylines.Should().ContainSingle().Subject;
        storyline.Title.Should().Be("Is the hospital still open?");
        storyline.CurveName.Should().Be("Flash panic");
        storyline.ResponseWindowMin.Should().Be(10);

        Loop(host, sibling.ExerciseId).Should().BeNull("the scenario belongs to one exercise");
        await using var read = _fixture.CreateContext();
        (await read.ExerciseScenarios.IgnoreQueryFilters().AnyAsync(s => s.ExerciseId == sibling.ExerciseId)).Should().BeFalse();
        (await read.TelemetryEvents.IgnoreQueryFilters()
                .Where(e => e.EventType == ScenarioService.ScenarioUpdatedEventType && e.ExerciseId == world.ExerciseId)
                .ToListAsync())
            .Should().ContainSingle().Which.Actor.ActingHumanId.Should().Be(world.PersonOf(MatrixRole.Planner).ToString());
    }

    [RequiresDockerTheory]
    [InlineData("situation", "")]
    [InlineData("concern", "<b></b>")]
    [InlineData("expectation", "   ")]
    [InlineData("hashtag", "two words")]
    [InlineData("responseWindowMinutes", 0)]
    [InlineData("pace", "frantic")]
    public async Task Save_WithOneBadField_SaysWhich_AndStoresNothing(string field, object value)
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var planner = world.Client(host, await world.TokenForAsync(MatrixRole.Planner));
        var body = JsonSerializer.SerializeToNode(Hurricane)!.AsObject();
        body[field] = JsonSerializer.SerializeToNode(value);

        using var response = await planner.PutAsJsonAsync(ScenarioEndpoints.Route, body);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync()).Should().NotBeNullOrWhiteSpace();
        await using var read = _fixture.CreateContext();
        (await read.ExerciseScenarios.IgnoreQueryFilters().AnyAsync(s => s.ExerciseId == world.ExerciseId)).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task BeforeTheExerciseIsLive_TheStoryIsOnlyStored_AndStartsWithIt_AndStopsAtTheEnd()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture, status: "staged");
        await AddCastAsync(world);
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var planner = world.Client(host, await world.TokenForAsync(MatrixRole.Planner));
        using var controller = world.Client(host, await world.TokenForAsync(MatrixRole.LeadController));

        (await SaveAsync(planner)).GetProperty("running").GetBoolean().Should().BeFalse();
        Loop(host, world.ExerciseId).Should().BeNull();

        await TransitionAsync(controller, "live");
        Loop(host, world.ExerciseId)!.Storylines[0].Title.Should().Be("Is the hospital still open?");

        await TransitionAsync(controller, "paused");
        var paused = await planner.GetFromJsonAsync<JsonElement>(ScenarioEndpoints.Route);
        paused.GetProperty("running").GetBoolean().Should().BeTrue();
        paused.GetProperty("held").GetBoolean().Should().BeTrue("a paused exercise writes nothing");

        await TransitionAsync(controller, "completed");
        Loop(host, world.ExerciseId).Should().BeNull("the AI stops with the exercise (#640)");
    }

    [RequiresDockerFact]
    public async Task WithNobodyInTheAiCast_NothingRuns_AndTheAnswerSaysSo()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        await using (var context = _fixture.CreateContext())
        {
            await context.Personas.IgnoreQueryFilters().Where(p => p.ExerciseId == world.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.Castable, false));
        }

        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var planner = world.Client(host, await world.TokenForAsync(MatrixRole.Planner));

        var saved = await SaveAsync(planner);

        saved.GetProperty("saved").GetBoolean().Should().BeTrue();
        saved.GetProperty("running").GetBoolean().Should().BeFalse();
        saved.GetProperty("castCount").GetInt32().Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task Restart_ContinuesTheStoryWhereItWas()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        await AddCastAsync(world);
        StorylineRuntimeSnapshot before;
        using (var first = new RoleMatrixHost(_fixture.ConnectionString!))
        {
            using var planner = world.Client(first, await world.TokenForAsync(MatrixRole.Planner));
            await SaveAsync(planner);
            var loop = Loop(first, world.ExerciseId)!;
            loop.Storylines[0].Tick(new FixedScenarioClock(20));
            before = loop.Storylines[0].ToSnapshot();
            await first.Services.GetRequiredService<ScenarioLoopStarter>().SaveProgressAsync(loop);
        }

        using var second = new RoleMatrixHost(_fixture.ConnectionString!);
        var restored = Loop(second, world.ExerciseId);

        restored.Should().NotBeNull("the story comes back with no reseed");
        var after = restored!.Storylines[0].ToSnapshot();
        after.StorylineId.Should().Be(before.StorylineId);
        after.Intensity.Should().BeGreaterThanOrEqualTo(before.Intensity).And.BeGreaterThan(0);
        restored.ResponseMatching.AutoConfirmEnabled.Should().BeFalse("a restart never turns a raise on");
    }

    [RequiresDockerFact]
    public async Task ALaterAnswer_IsStored_AndAReplacedStoryIsNeverWrittenOver()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        await AddCastAsync(world);
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var planner = world.Client(host, await world.TokenForAsync(MatrixRole.Planner));
        var starter = host.Services.GetRequiredService<ScenarioLoopStarter>();
        await SaveAsync(planner);
        var old = Loop(host, world.ExerciseId)!;
        var story = old.Storylines[0];

        story.Tick(new FixedScenarioClock(20));
        story.RecordMatchedResponse(20);
        await starter.SaveProgressAsync(old);
        story.Tick(new FixedScenarioClock(23));
        await starter.SaveProgressAsync(old);
        var intensity = story.ToSnapshot().Intensity;
        story.RecordMatchedResponse(23);
        story.ToSnapshot().Intensity.Should().BeLessThanOrEqualTo(intensity);
        await starter.SaveProgressAsync(old);
        (await StoredAsync(world))!.MinutesSinceLastOfficialResponse.Should().Be(0);
        (await StoredAsync(world))!.LastTickScenarioMinute.Should().Be(23, "the second answer was stored too");

        await SaveAsync(planner);
        story.Tick(new FixedScenarioClock(60));
        await starter.SaveProgressAsync(old);
        (await StoredAsync(world))?.StorylineId.Should().NotBe(story.Id);
    }

    [RequiresDockerFact]
    public async Task Restart_KeepsTheKillSwitchAndTheCut_AndOnlyAPersonLiftsThem()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture);
        var sibling = await RoleMatrixWorld.SeedAsync(_fixture, organizationId: world.OrganizationId);
        await AddCastAsync(world);
        var actor = new { actingHumanId = "ignored", timeZone = "UTC", mode = "full-stop" };
        using (var first = new RoleMatrixHost(_fixture.ConnectionString!))
        {
            using var controller = world.Client(first, await world.TokenForAsync(MatrixRole.Controller));
            await SaveAsync(controller);
            using var kill = await controller.PostAsJsonAsync("/api/engine/autonomy/kill-switch", actor);
            kill.StatusCode.Should().Be(HttpStatusCode.OK, await kill.Content.ReadAsStringAsync());

            // The test host's configured provider is already the offline one, which the route reports instead of cutting.
            first.Services.GetRequiredService<IGenerationProviderCutRegistry>().Cut(world.ExerciseId);
            (await first.Services.GetRequiredService<EngineSafetyStateStore>().PersistAsync(world.ExerciseId)).Should().BeTrue();
        }

        using (var second = new RoleMatrixHost(_fixture.ConnectionString!))
        {
            var autonomy = second.Services.GetRequiredService<EngineAutonomyRegistry>();
            Loop(second, world.ExerciseId)!.Autonomy.Should().BeSameAs(autonomy.GetOrCreate(world.ExerciseId));
            autonomy.GetOrCreate(world.ExerciseId).IsGenerationStopped.Should().BeTrue("a restart is not a person");
            second.Services.GetRequiredService<IGenerationProviderCutRegistry>().IsCutToFake(world.ExerciseId).Should().BeTrue();
            autonomy.GetOrCreate(sibling.ExerciseId).IsGenerationStopped.Should().BeFalse();

            using var lead = world.Client(second, await world.TokenForAsync(MatrixRole.LeadController));
            using var restore = await lead.PostAsJsonAsync("/api/engine/autonomy/restore", actor);
            restore.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var third = new RoleMatrixHost(_fixture.ConnectionString!);
        third.Services.GetRequiredService<EngineAutonomyRegistry>().GetOrCreate(world.ExerciseId)
            .IsGenerationStopped.Should().BeFalse("a person lifted it before this restart");
        third.Services.GetRequiredService<IGenerationProviderCutRegistry>().IsCutToFake(world.ExerciseId).Should().BeTrue();
    }

    [Fact]
    public async Task ASafetyControlThatCouldNotBeStored_IsTriedAgainUntilItIs()
    {
        var exerciseId = Guid.NewGuid();
        var name = $"safety-{Guid.NewGuid():N}";
        var services = new ServiceCollection();
        services.AddScoped<IExerciseContext, ExerciseContext>();
        services.AddDbContext<PulseDbContext>(options => options.UseInMemoryDatabase(name));
        await using var provider = services.BuildServiceProvider();
        var scopes = new FailingScopeFactory(provider.GetRequiredService<IServiceScopeFactory>(), failures: 2);
        var autonomy = new EngineAutonomyRegistry();
        var store = new EngineSafetyStateStore(
            scopes,
            autonomy,
            new GenerationProviderCutRegistry(),
            TimeProvider.System,
            NullLogger<EngineSafetyStateStore>.Instance,
            Options.Create(new ExerciseRuntimePersistenceOptions { FailedSafetyWriteRetryMilliseconds = 20 }));
        autonomy.GetOrCreate(exerciseId).EngageKillSwitch(KillSwitchMode.FullStop, "lead", 0);

        (await store.PersistAsync(exerciseId)).Should().BeFalse("the first write fails");

        IReadOnlyList<EngineSafetyState> rows = [];
        for (var i = 0; i < 200 && rows.Count == 0; i++)
        {
            await Task.Delay(25);
            rows = await store.ReadAllAsync();
        }

        rows.Should().ContainSingle().Which.GenerationStopped.Should().BeTrue("the kill switch is stored without another press");
    }

    /// <summary>Fails the first scopes asked for, as a database outage would.</summary>
    private sealed class FailingScopeFactory(IServiceScopeFactory inner, int failures) : IServiceScopeFactory
    {
        private int _left = failures;

        public IServiceScope CreateScope() => Interlocked.Decrement(ref _left) >= 0
            ? throw new InvalidOperationException("The database is not available.")
            : inner.CreateScope();
    }

    [Fact]
    public void UnreadableSafetyState_StopsGeneration_ForEveryExerciseUntilAPersonLiftsIt()
    {
        var registry = new EngineAutonomyRegistry();
        registry.StopUnknownExercises();

        var state = registry.GetOrCreate(Guid.NewGuid());
        state.IsGenerationStopped.Should().BeTrue();
        state.RestoreFromSafety("lead", scenarioMinute: 0);
        state.IsGenerationStopped.Should().BeFalse();
    }

    [Fact]
    public void TheSafetyState_ComesBackBeforeAnythingTicks()
    {
        using var host = new RoleMatrixHost(connectionString: null);
        List<string> order = [];
        using var probe = host.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            order.AddRange(services
                .Where(service => service.ServiceType == typeof(Microsoft.Extensions.Hosting.IHostedService))
                .Select(service => service.ImplementationType?.Name ?? string.Empty))));
        _ = probe.Services;

        order.IndexOf(nameof(EngineStateRehydrator)).Should()
            .BeGreaterThan(order.IndexOf(nameof(ExerciseRuntimeStateRehydrator))).And
            .BeLessThan(order.IndexOf(nameof(ReactionLoopHost))).And
            .BeLessThan(order.IndexOf(nameof(EngineReviewTickHost)));
    }

    private sealed record FixedScenarioClock(int CurrentScenarioMinute) : IScenarioClock;

    private static ReactionLoopRegistration? Loop(RoleMatrixHost host, Guid exerciseId) =>
        host.Services.GetRequiredService<IReactionLoopRegistry>().Active.SingleOrDefault(loop => loop.ExerciseId == exerciseId);

    private async Task<StorylineRuntimeSnapshot?> StoredAsync(RoleMatrixWorld world)
    {
        await using var read = _fixture.CreateContext();
        var json = (await read.ExerciseScenarios.IgnoreQueryFilters().AsNoTracking()
            .SingleAsync(s => s.ExerciseId == world.ExerciseId)).StorylineStateJson;
        return json is null ? null : JsonSerializer.Deserialize<StorylineRuntimeSnapshot>(json, SnapshotJson);
    }

    private static async Task<JsonElement> SaveAsync(HttpClient client)
    {
        using var response = await client.PutAsJsonAsync(ScenarioEndpoints.Route, Hurricane);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task TransitionAsync(HttpClient client, string to)
    {
        using var response = await client.PostAsJsonAsync("/api/staff/exercise-lifecycle/transition", new { to });
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
    }

    private async Task<string> AddCastAsync(RoleMatrixWorld world)
    {
        var id = Guid.NewGuid();
        var handle = $"cast{id:N}"[..16];
        await using var context = _fixture.CreateContext();
        await context.Personas.IgnoreQueryFilters().Where(p => p.ExerciseId == world.ExerciseId)
            .ExecuteUpdateAsync(set => set.SetProperty(p => p.Castable, false));
        context.Personas.Add(new Persona
        {
            Id = id,
            ExerciseId = world.ExerciseId,
            DisplayName = "Rosa Delgado",
            Handle = handle,
            Kind = "human",
            PersonaType = "citizen",
            Castable = true,
        });
        await context.SaveChangesAsync();
        return handle;
    }
}
