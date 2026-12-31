namespace Pulse.WebApi.Tests.Features.ReadyScenarios;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ReadyScenarios;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>
/// The ready-made scenario routes over the REAL <c>Program</c> host, real sessions and real SQL (exercise-build-golive
/// story 13): a load fills the exercise through the services staff use, repeats safely, keeps what staff changed and never
/// reaches another exercise.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ReadyScenarioLoadTests
{
    private readonly MsSqlContainerFixture _fixture;

    public ReadyScenarioLoadTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    public static TheoryData<string> Keys => ReadyScenarioPackTests.Keys;

    [RequiresDockerTheory, MemberData(nameof(Keys))]
    public async Task Load_EmptyExercise_AddsEverything_AndNothingTheSecondTime(string key)
    {
        var pack = ReadyScenarioPacks.Find(key)!;
        await using var run = await Run.StartAsync(_fixture);

        var first = await run.LoadAsync(key);
        var second = await run.LoadAsync(key);

        first.GetProperty("personasAdded").GetInt32().Should().Be(pack.Personas.Count);
        first.GetProperty("postsAdded").GetInt32().Should().Be(pack.OpeningPosts.Count);
        first.GetProperty("storiesPublished").GetInt32().Should().Be(pack.Articles.Count(a => a.PublishOnLoad));
        first.GetProperty("storiesDrafted").GetInt32().Should().Be(pack.Articles.Count(a => !a.PublishOnLoad));
        first.GetProperty("aiScenarioSet").GetBoolean().Should().BeTrue();
        second.GetProperty("personasAdded").GetInt32().Should().Be(0);
        second.GetProperty("postsAdded").GetInt32().Should().Be(0);
        second.GetProperty("storiesPublished").GetInt32().Should().Be(0);
        second.GetProperty("storiesDrafted").GetInt32().Should().Be(0);

        await using var db = run.Db();
        var handles = pack.Personas.Select(p => p.Handle).ToList();
        var personas = await db.Personas.AsNoTracking().Where(p => handles.Contains(p.Handle)).ToListAsync();
        personas.Should().HaveCount(pack.Personas.Count).And.OnlyContain(p => p.AvatarMediaId != null);
        personas.Where(p => p.Castable).Select(p => p.Handle)
            .Should().BeEquivalentTo(pack.Personas.Where(p => p.InAiCast).Select(p => p.Handle));
        (await db.Posts.CountAsync(p => p.IsSetupContent)).Should().Be(pack.OpeningPosts.Count);

        var stories = await db.ContentItems.AsNoTracking().Where(i => i.ExternalSource == pack.ExternalSource).ToListAsync();
        stories.Where(i => i.Status == "published").Select(i => i.ExternalRef)
            .Should().BeEquivalentTo(pack.Articles.Where(a => a.PublishOnLoad).Select(a => a.Ref));
        stories.Should().HaveCount(pack.Articles.Count).And.OnlyContain(i => i.PairedPostId == null && i.AlertId == null);

        var scenario = await db.ExerciseScenarios.AsNoTracking().SingleAsync();
        scenario.Situation.Should().Be(pack.AiScenario.Situation);
        var exercise = await db.Exercises.AsNoTracking().SingleAsync(e => e.Id == run.World.ExerciseId);
        exercise.WorldName.Should().Be(pack.WorldName);
        exercise.ParticipantName.Should().Be(pack.WorldName, "participants see a place, not a scenario title");
        exercise.EnabledChannels.Should().Contain("social").And.Contain("news");
    }

    [RequiresDockerFact]
    public async Task Load_StaffAlreadyChangedThings_KeepsTheirWork()
    {
        await using var run = await Run.StartAsync(_fixture);
        await run.LoadAsync("dark-switch");
        string removedPostAuthor;
        Guid? logo;
        await using (var db = run.Db())
        {
            var official = await db.Personas.SingleAsync(p => p.Handle == "LarkmoorEM");
            official.Bio = "Edited by staff";
            logo = official.AvatarMediaId;
            var post = await db.Posts.FirstAsync(p => p.IsSetupContent);
            post.DeletedAt = post.CreatedScenarioTime;
            removedPostAuthor = post.AuthorPersonaId.ToString();
            (await db.ExerciseScenarios.SingleAsync()).Situation = "Typed by staff";
            var settings = await db.Exercises.SingleAsync(e => e.Id == run.World.ExerciseId);
            (settings.WorldName, settings.BrandLogoMediaId) = ("Staff Town", logo);
            await db.SaveChangesAsync();
        }

        var again = await run.LoadAsync("dark-switch");

        again.GetProperty("postsAdded").GetInt32().Should().Be(0, "a removed post must not come back ({0})", removedPostAuthor);
        again.GetProperty("aiScenarioSet").GetBoolean().Should().BeFalse();
        await using var after = run.Db();
        (await after.Personas.SingleAsync(p => p.Handle == "LarkmoorEM")).Bio.Should().Be("Edited by staff");
        (await after.ExerciseScenarios.SingleAsync()).Situation.Should().Be("Typed by staff");
        var kept = await after.Exercises.SingleAsync(e => e.Id == run.World.ExerciseId);
        kept.WorldName.Should().Be("Staff Town");
        kept.BrandLogoMediaId.Should().Be(logo);
    }

    [RequiresDockerFact]
    public async Task Load_InterruptedBeforePublishing_IsFinishedByLoadingAgain()
    {
        var pack = ReadyScenarioPacks.Find("quiet-line")!;
        await using var run = await Run.StartAsync(_fixture);
        await run.LoadAsync(pack.Key);
        var reference = pack.Articles.First(a => a.PublishOnLoad).Ref;
        await using (var db = run.Db())
        {
            // What a stopped load leaves: the story exists, still the draft it was created as.
            await db.ContentItems.Where(i => i.ExternalRef == reference).ExecuteUpdateAsync(set => set
                .SetProperty(i => i.Status, "draft")
                .SetProperty(i => i.Version, 1)
                .SetProperty(i => i.PublishedScenarioTime, (DateTimeOffset?)null));
        }

        var again = await run.LoadAsync(pack.Key);

        again.GetProperty("storiesPublished").GetInt32().Should().Be(1);
        await using var after = run.Db();
        (await after.ContentItems.CountAsync(i => i.ExternalRef == reference)).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task Load_SecondScenarioInTheSameExercise_IsRefusedAndWritesNothing()
    {
        await using var run = await Run.StartAsync(_fixture);
        await run.LoadAsync("dark-switch");

        using var response = await run.PostAsync("red-signal");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await response.Content.ReadAsStringAsync()).Should().Contain("already has Operation Dark Switch");
        await using var db = run.Db();
        (await db.Personas.AnyAsync(p => p.Handle == "TarrowCountyEM")).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task Load_TwoAtTheSameTime_AddsEverythingOnce()
    {
        await using var run = await Run.StartAsync(_fixture);
        var pack = ReadyScenarioPacks.Find("dark-switch")!;

        var responses = await Task.WhenAll(run.PostAsync(pack.Key), run.PostAsync(pack.Key), run.PostAsync("red-signal"));

        try
        {
            responses.Count(r => r.StatusCode == HttpStatusCode.OK).Should().BeGreaterThanOrEqualTo(1);
            responses.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.OK || r.StatusCode == HttpStatusCode.Conflict);
            await using var db = run.Db();
            (await db.Posts.CountAsync(p => p.IsSetupContent)).Should().Be(pack.OpeningPosts.Count);
            var handles = await db.Personas.Select(p => p.Handle).ToListAsync();
            new[] { "LarkmoorEM", "TarrowCountyEM" }.Count(handles.Contains).Should().Be(1, "an exercise holds one scenario");
        }
        finally
        {
            foreach (var response in responses)
            {
                response.Dispose();
            }
        }
    }

    [RequiresDockerFact]
    public async Task Load_LiveExercise_IsRefused()
    {
        await using var run = await Run.StartAsync(_fixture, status: "live");

        using var response = await run.PostAsync("dark-switch");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var db = run.Db();
        (await db.Personas.AnyAsync(p => p.Handle == "LarkmoorEM")).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task Load_ExerciseStartsPartWay_StopsAndSaysSo()
    {
        var pack = ReadyScenarioPacks.Find("dark-switch")!;
        Run? started = null;
        var hook = new BeforePersonaInsert(pack.Personas[3].Handle, async () =>
        {
            await using var db = started!.Db();
            await db.Exercises.Where(e => e.Id == started.World.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(e => e.Status, "live"));
        });
        await using var run = started = await Run.StartAsync(_fixture, interceptor: hook);

        using var response = await run.PostAsync(pack.Key);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("detail").GetString()
            .Should().Be(ReadyScenarioService.StartedMessage);
        await using var after = run.Db();
        var handles = pack.Personas.Select(p => p.Handle).ToList();
        (await after.Personas.CountAsync(p => handles.Contains(p.Handle))).Should().Be(4, "only the account being written lands");
        (await after.Posts.AnyAsync(p => p.IsSetupContent)).Should().BeFalse();
        (await after.ContentItems.AnyAsync()).Should().BeFalse();
        (await after.ExerciseScenarios.AnyAsync()).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task Load_HandleTakenMeanwhile_KeepsTheirAccount_AndLeavesNoUnusedPicture()
    {
        var pack = ReadyScenarioPacks.Find("dark-switch")!;
        var taken = pack.Personas[3].Handle;
        Run? started = null;
        var hook = new BeforePersonaInsert(taken, () => started!.AddPersonaAsync(taken));
        await using var run = started = await Run.StartAsync(_fixture, interceptor: hook);

        var result = await run.LoadAsync(pack.Key);

        result.GetProperty("personasAdded").GetInt32().Should().Be(pack.Personas.Count - 1);
        await using var db = run.Db();
        (await db.Personas.SingleAsync(p => p.Handle == taken)).DisplayName.Should().Be("Made by staff");
        (await db.MediaAssets.CountAsync()).Should().Be(pack.Personas.Count - 1, "the unused picture's row went with its file");
    }

    [RequiresDockerFact]
    public async Task Load_StaffMadeOneAccountWithAScenarioHandle_IsNotALoadedScenario()
    {
        await using var run = await Run.StartAsync(_fixture);
        await run.AddPersonaAsync("LarkmoorEM");

        (await run.ListAsync()).GetProperty("loadedKey").ValueKind.Should().Be(JsonValueKind.Null);
        await run.LoadAsync("red-signal");
        (await run.ListAsync()).GetProperty("loadedKey").GetString().Should().Be("red-signal");
    }

    [RequiresDockerFact]
    public async Task List_LoadStoppedBeforeItsStories_StillNamesTheScenario()
    {
        await using var run = await Run.StartAsync(_fixture);
        foreach (var persona in ReadyScenarioPacks.Find("dark-switch")!.Personas.Take(10))
        {
            await run.AddPersonaAsync(persona.Handle);
        }

        (await run.ListAsync()).GetProperty("loadedKey").GetString().Should().Be("dark-switch");
    }

    [RequiresDockerFact]
    public async Task Load_NeverReachesAnotherExercise()
    {
        await using var run = await Run.StartAsync(_fixture);
        await using var other = await Run.StartAsync(_fixture);

        await run.LoadAsync("quiet-line");

        await using var db = other.Db();
        (await db.Personas.AnyAsync(p => p.Handle == "AldermereEM")).Should().BeFalse();
        (await db.ContentItems.AnyAsync()).Should().BeFalse();
        (await db.ExerciseScenarios.AnyAsync()).Should().BeFalse();
        (await other.ListAsync()).GetProperty("loadedKey").ValueKind.Should().Be(JsonValueKind.Null);
        (await run.ListAsync()).GetProperty("loadedKey").GetString().Should().Be("quiet-line");
    }

    [RequiresDockerTheory]
    [InlineData(MatrixRole.Planner, true)]
    [InlineData(MatrixRole.Controller, false)]
    [InlineData(MatrixRole.Evaluator, false)]
    [InlineData(MatrixRole.OrgAdmin, false)]
    [InlineData(MatrixRole.Participant, false)]
    [InlineData(MatrixRole.ReadOnly, false)]
    [InlineData(MatrixRole.Anonymous, false)]
    public async Task List_AnswersOnlyThePlanner(MatrixRole role, bool allowed)
    {
        await using var run = await Run.StartAsync(_fixture, role: role);

        using var response = await run.Client.GetAsync(new Uri(ReadyScenarioEndpoints.Route, UriKind.Relative));

        response.IsSuccessStatusCode.Should().Be(allowed);
        if (!allowed)
        {
            response.StatusCode.Should().BeOneOf(HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden);
        }
    }

    /// <summary>One exercise, a host and a signed-in client.</summary>
    private sealed class Run : IAsyncDisposable
    {
        private readonly MsSqlContainerFixture _fixture;
        private readonly RoleMatrixHost _host;

        private Run(MsSqlContainerFixture fixture, RoleMatrixWorld world, RoleMatrixHost host, HttpClient client)
        {
            _fixture = fixture;
            World = world;
            _host = host;
            Client = client;
        }

        public RoleMatrixWorld World { get; }

        public HttpClient Client { get; }

        public static async Task<Run> StartAsync(
            MsSqlContainerFixture fixture,
            string status = "build",
            MatrixRole role = MatrixRole.Planner,
            IInterceptor? interceptor = null)
        {
            var world = await RoleMatrixWorld.SeedAsync(fixture, status);
            var host = new RoleMatrixHost(fixture.ConnectionString!);

            // Disposing the host disposes the one built from it.
            var serving = interceptor is null
                ? host
                : host.WithWebHostBuilder(builder => builder.ConfigureTestServices(
                    services => services.ConfigureDbContext<PulseDbContext>(options => options.AddInterceptors(interceptor))));
            return new Run(fixture, world, host, world.Client(serving, await world.TokenForAsync(role)));
        }

        public Task<HttpResponseMessage> PostAsync(string key) =>
            Client.PostAsync(new Uri($"{ReadyScenarioEndpoints.Route}/{key}/load", UriKind.Relative), content: null);

        public async Task<JsonElement> LoadAsync(string key)
        {
            using var response = await PostAsync(key);
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }

        public Task<JsonElement> ListAsync() =>
            Client.GetFromJsonAsync<JsonElement>(new Uri(ReadyScenarioEndpoints.Route, UriKind.Relative));

        public async Task AddPersonaAsync(string handle)
        {
            await using var db = Db();
            db.Personas.Add(new Persona
            {
                Id = Guid.NewGuid(),
                ExerciseId = World.ExerciseId,
                Handle = handle,
                DisplayName = "Made by staff",
                Kind = "npc",
                PersonaType = "resident",
                AudienceBand = "local",
            });
            await db.SaveChangesAsync();
        }

        public PulseDbContext Db() => _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = World.ExerciseId });

        public async ValueTask DisposeAsync()
        {
            Client.Dispose();
            await _host.DisposeAsync();
        }
    }

    /// <summary>Runs an action once, just before the account with the given handle is saved.</summary>
    private sealed class BeforePersonaInsert(string handle, Func<Task> action) : SaveChangesInterceptor
    {
        private int _fired;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context!.ChangeTracker.Entries<Persona>().Any(e => e.State == EntityState.Added && e.Entity.Handle == handle)
                && Interlocked.Exchange(ref _fired, 1) == 0)
            {
                await action();
            }

            return result;
        }
    }
}
