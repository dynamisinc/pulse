namespace Pulse.WebApi.Tests.Features.Social.PersonaCasts;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaCasts.PersonaCastTestWorld;

/// <summary>
/// persona-management 02 (#54): <c>POST /api/staff/personas/seed-cast</c> over the REAL <c>Program</c> host and SQL Server —
/// one action creates every member as an exercise-scoped persona with derived state (COR-021), re-seeding adds missing
/// personas only, archived templates are skipped, only build/staged seed, the AI-cast checkbox goes through the #971
/// switch, the org and exercise boundaries hold (COR-001, COR-010), the gates refuse read-only / participant / evaluator
/// callers, and an unexpected failure creates nothing. CI-only (<see cref="RequiresDockerFactAttribute"/>).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaCastSeedEndpointTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PersonaCastSeedEndpointTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Seed_CreatesEveryMemberInOrder_WithTheTemplatesFields_VariedPreExerciseJoinDates_AndBandMagnitudes()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var citizen = Handle("citizen");
        var agency = Handle("agency");
        var imposter = Handle("imposter");
        var t1 = await world.SeedTemplateAsync(world.OrganizationId, citizen, "citizen", "nano");
        var t2 = await world.SeedTemplateAsync(world.OrganizationId, agency, "agency", "large");
        var t3 = await world.SeedTemplateAsync(world.OrganizationId, imposter, "bad-actor", "micro");
        var castId = await world.SeedCastAsync(world.OrganizationId, [t1, t2, t3]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var response = await SeedAsync(client, castId);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await ReadAsync(response);
        body.GetProperty("skipped").GetArrayLength().Should().Be(0);
        var created = body.GetProperty("created").EnumerateArray().ToList();
        created.Select(c => c.GetProperty("handle").GetString()).Should().Equal([citizen, agency, imposter], "members run in cast order");
        created[1].GetProperty("displayName").GetString().Should().Be($"Template {agency}");

        var personas = await world.PersonasAsync(exerciseId);
        personas.Should().HaveCount(3, "one action instantiates the whole cast");
        foreach (var (handle, templateId, type, band) in new[] { (citizen, t1, "citizen", "nano"), (agency, t2, "agency", "large"), (imposter, t3, "bad-actor", "micro") })
        {
            var persona = personas.Single(p => p.Handle == handle);
            persona.Id.Should().Be(created.Single(c => c.GetProperty("handle").GetString() == handle).GetProperty("personaId").GetGuid());
            persona.PersonaTemplateId.Should().Be(templateId);
            persona.PersonaType.Should().Be(type);
            persona.AudienceBand.Should().Be(band);
            persona.AudienceMagnitude.Should().Be(PersonaCastSeeder.DeriveAudienceMagnitude(band, handle), "SOC-054: derived from the band");
            persona.JoinedAt.Should().Be(PersonaCastSeeder.DeriveJoinedAt(type, handle), "COR-021: derived, not the fixed default");
            persona.JoinedAt.Should().BeBefore(Persona.DefaultJoinedAt, "join dates predate the exercise");
            persona.Bio.Should().Be($"Bio of {handle}.");
            persona.VoiceNotes.Should().Be($"Voice of {handle}.");
            persona.Backstory.Should().Be($"Backstory of {handle}.");
            persona.Castable.Should().BeFalse("the AI-cast checkbox was off");
            persona.CreatedByStaffUserId.Should().NotBeNull();
        }

        personas.Select(p => p.JoinedAt).Distinct().Should().HaveCount(3, "join dates vary");
        personas.Select(p => p.AudienceMagnitude).Distinct().Should().HaveCount(3, "follower counts vary");
        (Persona.DefaultJoinedAt - personas.Single(p => p.Handle == imposter).JoinedAt).TotalDays.Should().BeLessThan(7,
            "a bad actor's account is days old (SOC-052)");

        var audit = (await world.AuditsAsync(exerciseId, PersonaCastSeedService.AuditKind)).Should().ContainSingle().Subject;
        audit.OrganizationId.Should().Be(world.OrganizationId);
        audit.ActorPersonId.Should().NotBeNull();
        using var payload = JsonDocument.Parse(audit.Payload);
        payload.RootElement.GetProperty("castId").GetGuid().Should().Be(castId);
        payload.RootElement.GetProperty("created").GetInt32().Should().Be(3);
        payload.RootElement.GetProperty("skipped").GetInt32().Should().Be(0);
        (await world.AuditsAsync(exerciseId, PersonaCastSwitch.AuditKind)).Should().BeEmpty("nothing joined the AI cast");
    }

    [RequiresDockerFact]
    public async Task Reseed_SkipsEveryHandleAlreadyInTheExercise_ArchivedIncluded_AndLeavesThoseRowsExactlyAsTheyAre()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("staged");
        var kept = Handle("kept");
        var archived = Handle("archived");
        var fresh = Handle("fresh");
        var t1 = await world.SeedTemplateAsync(world.OrganizationId, kept);
        var t2 = await world.SeedTemplateAsync(world.OrganizationId, archived);
        var t3 = await world.SeedTemplateAsync(world.OrganizationId, fresh);
        var castId = await world.SeedCastAsync(world.OrganizationId, [t1, t2, t3]);

        // Staff edits win: a hand-made persona holds one handle (another case), an ARCHIVED persona the other.
        var existingKept = await world.SeedPersonaAsync(exerciseId, kept.ToUpperInvariant());
        var existingArchived = await world.SeedPersonaAsync(exerciseId, archived, archived: true);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var first = await ReadAsync(await SeedAsync(client, castId));

        first.GetProperty("created").EnumerateArray().Select(c => c.GetProperty("handle").GetString()).Should().Equal(fresh);
        var skipped = first.GetProperty("skipped").EnumerateArray().ToList();
        skipped.Select(s => (s.GetProperty("templateId").GetGuid(), s.GetProperty("handle").GetString(), s.GetProperty("reason").GetString()))
            .Should().Equal((t1, kept, "already in this exercise"), (t2, archived, "already in this exercise"));

        var second = await ReadAsync(await SeedAsync(client, castId));
        second.GetProperty("created").GetArrayLength().Should().Be(0, "re-seed adds missing personas only");
        second.GetProperty("skipped").GetArrayLength().Should().Be(3);

        var personas = await world.PersonasAsync(exerciseId);
        personas.Should().HaveCount(3, "nothing is duplicated");
        var keptRow = personas.Single(p => p.Id == existingKept);
        keptRow.DisplayName.Should().Be("Hand-edited name", "a skipped persona is left exactly as it is");
        keptRow.AudienceMagnitude.Should().Be(7);
        keptRow.PersonaTemplateId.Should().BeNull();
        personas.Single(p => p.Id == existingArchived).ArchivedAt.Should().NotBeNull("an archived persona stays archived");
    }

    [RequiresDockerFact]
    public async Task Seed_SkipsAnArchivedTemplate_WithTheContractReason()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var gone = Handle("gone");
        var live = Handle("live");
        var tGone = await world.SeedTemplateAsync(world.OrganizationId, gone, archived: true);
        var tLive = await world.SeedTemplateAsync(world.OrganizationId, live);
        var castId = await world.SeedCastAsync(world.OrganizationId, [tGone, tLive]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var body = await ReadAsync(await SeedAsync(client, castId));

        var skip = body.GetProperty("skipped").EnumerateArray().Should().ContainSingle().Subject;
        skip.GetProperty("templateId").GetGuid().Should().Be(tGone);
        skip.GetProperty("handle").GetString().Should().Be(gone);
        skip.GetProperty("reason").GetString().Should().Be("template archived");
        (await world.PersonasAsync(exerciseId)).Select(p => p.Handle).Should().Equal(live);
    }

    [RequiresDockerTheory]
    [InlineData("live")]
    [InlineData("paused")]
    [InlineData("completed")]
    [InlineData("archived")]
    public async Task Seed_OutsideBuildAndStaged_Is409_WithTheContractText_AndCreatesNothing(string status)
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync(status);
        var castId = await world.SeedCastAsync(world.OrganizationId, [await world.SeedTemplateAsync(world.OrganizationId, Handle("late"))]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var response = await SeedAsync(client, castId);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(
            "Casts can be seeded while the exercise is in build or staged. Once it is live, add personas one at a time with Create persona.");
        (await world.PersonasAsync(exerciseId)).Should().BeEmpty();
        (await world.AuditsAsync(exerciseId, PersonaCastSeedService.AuditKind)).Should().BeEmpty();
    }

    [RequiresDockerTheory]
    [InlineData("build")]
    [InlineData("staged")]
    public async Task Seed_InBuildOrStaged_Is200(string status)
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync(status);
        var castId = await world.SeedCastAsync(world.OrganizationId, [await world.SeedTemplateAsync(world.OrganizationId, Handle("ok"))]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId, "controller"));

        (await SeedAsync(client, castId)).StatusCode.Should().Be(HttpStatusCode.OK, "a controller of the exercise may seed too");
        (await world.PersonasAsync(exerciseId)).Should().ContainSingle();
    }

    [RequiresDockerFact]
    public async Task IncludeInAiCast_SwitchesEveryCreatedPersonaOn_WithASeedAudit_ButNeverTouchesABoundSkippedPersona()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var bound = Handle("bound");
        var newcomer = Handle("newcomer");
        var castId = await world.SeedCastAsync(world.OrganizationId,
        [
            await world.SeedTemplateAsync(world.OrganizationId, bound),
            await world.SeedTemplateAsync(world.OrganizationId, newcomer, "citizen", "micro"),
        ]);
        var boundPersona = await world.SeedPersonaAsync(exerciseId, bound);
        await world.BindToParticipantAsync(exerciseId, boundPersona);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var response = await SeedAsync(client, castId, includeInAiCast: true);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var personas = await world.PersonasAsync(exerciseId);
        var created = personas.Single(p => p.Handle == newcomer);
        created.Castable.Should().BeTrue("the checkbox switches the seeded personas into the AI cast");
        personas.Single(p => p.Id == boundPersona).Castable.Should().BeFalse("a bound persona never joins the AI cast");

        var castAudits = await world.AuditsAsync(exerciseId, PersonaCastSwitch.AuditKind);
        var audit = castAudits.Should().ContainSingle("only the created persona changed").Subject;
        using var payload = JsonDocument.Parse(audit.Payload);
        payload.RootElement.GetProperty("personaId").GetGuid().Should().Be(created.Id);
        payload.RootElement.GetProperty("new").GetBoolean().Should().BeTrue();
        payload.RootElement.GetProperty("reason").GetString().Should().Be(PersonaCastSwitch.ReasonSeed);
    }

    [RequiresDockerFact]
    public async Task AnArchivedCast_Is409_AnotherOrganizationsOrAnUnknownCast_IsTheBare404()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var other = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var template = await world.SeedTemplateAsync(world.OrganizationId, Handle("t"));
        var archivedCast = await world.SeedCastAsync(world.OrganizationId, [template], archived: true);
        var foreignCast = await other.SeedCastAsync(other.OrganizationId, [await other.SeedTemplateAsync(other.OrganizationId, Handle("foreign"))]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var archived = await SeedAsync(client, archivedCast);
        archived.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(archived)).Should().Be("This cast is archived. Restore it before seeding.");

        var foreign = await SeedAsync(client, foreignCast);
        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound, "COR-010: another customer's cast reads exactly like an unknown one");
        (await foreign.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare");
        (await SeedAsync(client, Guid.NewGuid())).StatusCode.Should().Be(HttpStatusCode.NotFound);

        (await world.PersonasAsync(exerciseId)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task Seed_WritesOnlyTheCallersExercise_AndAHandleInAnotherExerciseIsNoSkip()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var otherExercise = await world.Library.SeedExerciseAsync("build");
        var shared = Handle("shared");
        await world.SeedPersonaAsync(otherExercise, shared);
        var castId = await world.SeedCastAsync(world.OrganizationId, [await world.SeedTemplateAsync(world.OrganizationId, shared)]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var body = await ReadAsync(await SeedAsync(client, castId));

        body.GetProperty("created").GetArrayLength().Should().Be(1, "handles are unique per exercise; another exercise never counts");
        (await world.PersonasAsync(exerciseId)).Should().ContainSingle().Which.Handle.Should().Be(shared);
        (await world.PersonasAsync(otherExercise)).Should().ContainSingle().Which.DisplayName.Should().Be(
            "Hand-edited name", "COR-001: the other exercise is untouched");
    }

    [RequiresDockerFact]
    public async Task Gates_ReadOnly_Evaluator_And_Participant_AreRefused_AndNothingIsSeeded()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var castId = await world.SeedCastAsync(world.OrganizationId, [await world.SeedTemplateAsync(world.OrganizationId, Handle("gate"))]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();

        using (var readOnly = ClientFor(factory, exerciseId, await world.ReadOnlyTokenAsync(exerciseId)))
        {
            (await SeedAsync(readOnly, castId)).StatusCode.Should().Be(HttpStatusCode.Forbidden, "COR-015: read-only sessions never write");
        }

        using (var evaluator = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId, "evaluator")))
        {
            (await SeedAsync(evaluator, castId)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using (var participant = ClientFor(factory, exerciseId, await world.ParticipantTokenAsync(exerciseId)))
        {
            (await SeedAsync(participant, castId)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        using (var anonymous = ClientFor(factory, exerciseId, token: null))
        {
            (await SeedAsync(anonymous, castId)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        (await world.PersonasAsync(exerciseId)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task AFailureMidway_RollsBackEveryCreate_AndWritesNoAudit()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var first = Handle("first");
        var boom = Handle("boom");
        var castId = await world.SeedCastAsync(world.OrganizationId,
        [
            await world.SeedTemplateAsync(world.OrganizationId, first),
            await world.SeedTemplateAsync(world.OrganizationId, boom),
        ]);
        var failer = new FailOnPersonaInsert(boom);
        var token = await world.ExerciseTokenAsync(exerciseId);

        await using var baseFactory = new PersonaAdminSeeder(_fixture).CreateFactory();
        await using var factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureTestServices(
            services => services.ConfigureDbContext<PulseDbContext>(options => options.AddInterceptors(failer))));
        using var client = factory.CreateClient(new() { BaseAddress = new Uri($"http://{HostOf(exerciseId)}") });
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);

        HttpStatusCode? status = null;
        try
        {
            status = (await SeedAsync(client, castId)).StatusCode;
        }
        catch (InvalidOperationException)
        {
            // The test server may rethrow the unhandled exception to the caller instead of answering 500.
        }

        failer.Fired.Should().BeTrue("the second create failed after the first was saved");
        status.Should().NotBe(HttpStatusCode.OK);
        (await world.PersonasAsync(exerciseId)).Should().BeEmpty("one transaction: the first create rolled back too");
        (await world.AuditsAsync(exerciseId, PersonaCastSeedService.AuditKind)).Should().BeEmpty();
    }

    /// <summary>Throws when a save would insert a persona with the given handle (a mid-seed failure).</summary>
    private sealed class FailOnPersonaInsert : SaveChangesInterceptor
    {
        private readonly string _handle;
        private int _fired;

        public FailOnPersonaInsert(string handle) => _handle = handle;

        public bool Fired => Volatile.Read(ref _fired) == 1;

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var hit = eventData.Context?.ChangeTracker.Entries<Persona>()
                .Any(entry => entry.State == EntityState.Added && string.Equals(entry.Entity.Handle, _handle, StringComparison.Ordinal));
            if (hit == true)
            {
                Interlocked.Exchange(ref _fired, 1);
                throw new InvalidOperationException("Simulated failure mid-seed.");
            }

            return base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }
}
