namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Data;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaAdmin.PersonaAdminHttp;

/// <summary>
/// <c>POST /api/staff/personas</c> end to end (persona-management 03, #55): the 201 shape (no Location header) and written
/// row (<c>Castable = false</c>, <c>CreatedByStaffUserId</c>, derived kind / magnitude), the case-insensitive per-exercise
/// handle uniqueness (409, including the unique-index race), isolation (the same handle in another exercise is free;
/// another exercise's avatar is refused with the unknown-id text), and the caller matrix (evaluator 403, read-only 403,
/// participant / shared read-only / anonymous 401). Real <c>Program</c> pipeline, real tokens, real SQL.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaAdminCreateEndpointTests
{
    private readonly PersonaAdminSeeder _seed;

    public PersonaAdminCreateEndpointTests(MsSqlContainerFixture fixture) => _seed = new PersonaAdminSeeder(fixture);

    [RequiresDockerFact]
    public async Task Controller_Creates_Returns201_WithTheSignedStaffDto_AndWritesTheContractRow()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var avatar = await _seed.SeedMediaAsync(exercise.Id);
        var staffUserId = Guid.NewGuid();
        var controller = await _seed.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "controller")], staffUserId: staffUserId);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await CreateAsync(client, new
        {
            displayName = "Kestrel <b>Water</b> Authority",
            handle = "@KestrelWater",
            personaType = "agency",
            verified = true,
            avatarMediaId = avatar.ToString(),
        });

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await ReadObjectAsync(response);
        var id = Guid.Parse(body.GetProperty("id").GetString()!);
        response.Headers.Location.Should().BeNull("there is no GET at /api/staff/personas/{id}, so no Location is advertised");

        body.GetProperty("exerciseId").GetString().Should().Be(exercise.Id.ToString());
        body.GetProperty("displayName").GetString().Should().Be("Kestrel Water Authority", "markup is stripped (NFR-004)");
        body.GetProperty("handle").GetString().Should().Be("KestrelWater", "the stored handle has no @");
        body.GetProperty("kind").GetString().Should().Be("org", "derived from agency");
        body.GetProperty("personaType").GetString().Should().Be("agency");
        body.GetProperty("audienceBand").GetString().Should().Be("large", "the agency default band");
        body.GetProperty("verified").GetBoolean().Should().BeTrue();
        body.GetProperty("createdByStaff").GetBoolean().Should().BeTrue();
        body.GetProperty("avatarUrl").GetString().Should().Be(FakeMediaUrlSigner.UrlFor(avatar), "the read-back is signed");
        body.GetProperty("castable").GetBoolean().Should().BeFalse("a staff-created persona starts out of the AI cast (#971)");
        PropertyNames(body).Should().NotContain(["createdByStaffUserId", "bio", "location", "bannerUrl"]);

        var row = await _seed.ReadPersonaAsync(id);
        row.ExerciseId.Should().Be(exercise.Id, "scope comes from the session, never the body");
        row.Castable.Should().BeFalse("a staff-created persona is never in the AI cast");
        row.CreatedByStaffUserId.Should().Be(staffUserId, "the creator comes from the server-resolved session");
        row.PersonaTemplateId.Should().BeNull();
        row.JoinedAt.Should().Be(Persona.DefaultJoinedAt, "never the wall clock (COR-053)");
        row.AudienceMagnitude.Should().Be(PersonaCastSeeder.DeriveAudienceMagnitude("large", "KestrelWater"));
        row.Bio.Should().BeNull();
        row.Location.Should().BeNull();
        row.BannerMediaId.Should().BeNull();
        row.AvatarMediaId.Should().Be(avatar);

        (await _seed.CountTelemetryAsync(exercise.Id)).Should().Be(0, "no server telemetry (DP-9); the console emits persona_create");
        var createLog = factory.Logs.Entries
            .Where(entry => entry.Category == typeof(PersonaCreateService).FullName)
            .Should().ContainSingle("one operational record per create").Subject;
        createLog.Message.Should().Contain(id.ToString()).And.Contain(staffUserId.ToString());
        createLog.Message.Should().NotContain("Kestrel", "ids only, never field values");
    }

    [RequiresDockerFact]
    public async Task Planner_MayCreate()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var planner = await _seed.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "planner")]);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, planner);

        var response = await CreateAsync(client, new { displayName = "Resident", handle = "resident_1", personaType = "citizen" });

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await ReadObjectAsync(response);
        body.GetProperty("kind").GetString().Should().Be("human");
        body.GetProperty("audienceBand").GetString().Should().Be("nano");
        body.GetProperty("verified").GetBoolean().Should().BeFalse("verified defaults to false");
    }

    [RequiresDockerFact]
    public async Task DuplicateHandle_InADifferentCase_Returns409_WithTheContractText_AndWritesNothing()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var taken = $"Kw{Guid.NewGuid():N}"[..20];
        await _seed.SeedPersonaAsync(exercise.Id, handle: taken);
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await CreateAsync(client, new { displayName = "Copy", handle = "@" + taken.ToUpperInvariant(), personaType = "agency" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be($"@{taken.ToUpperInvariant()} is already used in this exercise.");
        (await _seed.ReadPersonasAsync(exercise.Id)).Should().ContainSingle("nothing was written");
    }

    [RequiresDockerFact]
    public async Task SameHandle_InAnotherExercise_Returns201_HandlesAreUniquePerExercise()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var other = await _seed.SeedExerciseAsync();
        var handle = $"Kw{Guid.NewGuid():N}"[..20];
        var otherPersona = await _seed.SeedPersonaAsync(other.Id, handle: handle);
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await CreateAsync(client, new { displayName = "Kestrel", handle, personaType = "agency" });

        response.StatusCode.Should().Be(HttpStatusCode.Created, "another exercise's persona never blocks this one (COR-001)");
        var created = await _seed.ReadPersonasAsync(exercise.Id);
        created.Should().ContainSingle().Which.Handle.Should().Be(handle);
        (await _seed.ReadPersonaAsync(otherPersona)).ExerciseId.Should().Be(other.Id, "the other exercise is untouched");
        (await _seed.ReadPersonasAsync(other.Id)).Should().ContainSingle("nothing was written into the other exercise");
    }

    [RequiresDockerFact]
    public async Task AvatarFromAnotherExercise_Returns400_WithTheUnknownIdText()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var other = await _seed.SeedExerciseAsync();
        var foreignAvatar = await _seed.SeedMediaAsync(other.Id);
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var foreign = await CreateAsync(client, new { displayName = "X", handle = "x_foreign", personaType = "agency", avatarMediaId = foreignAvatar.ToString() });
        var unknown = await CreateAsync(client, new { displayName = "X", handle = "x_unknown", personaType = "agency", avatarMediaId = Guid.NewGuid().ToString() });

        foreign.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        unknown.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ReadMessageAsync(foreign)).Should().Be(PersonaAdminMessages.AvatarMediaNotFound)
            .And.Be(await ReadMessageAsync(unknown), "another exercise's image reads exactly like an unknown id (DP-16)");
        (await _seed.ReadPersonasAsync(exercise.Id)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task InvalidBody_Returns400_AndUnsupportedContentType_Returns415()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var unknownField = await CreateAsync(client, """{ "displayName": "X", "handle": "x", "personaType": "agency", "exerciseId": "abc" }""");
        unknownField.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ReadMessageAsync(unknownField)).Should().Be(PersonaAdminMessages.UnknownCreateField("exerciseId"));

        var malformed = await CreateAsync(client, "not json");
        malformed.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ReadMessageAsync(malformed)).Should().Be(PersonaAdminMessages.CreateBodyNotObject);

        var text = await CreateAsync(client, """{ "displayName": "X", "handle": "x", "personaType": "agency" }""", "text/plain");
        text.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType);

        (await _seed.ReadPersonasAsync(exercise.Id)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task UniqueIndexRace_Returns409_NeverA500()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);
        var racer = new ConcurrentPersonaHandleWriter(_seed.ConnectionString, "Raced_Handle");

        await using var baseFactory = _seed.CreateFactory();
        await using var factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureTestServices(
            services => services.ConfigureDbContext<PulseDbContext>(options => options.AddInterceptors(racer))));
        using var client = factory.CreateClient(new() { BaseAddress = new Uri($"http://{exercise.Host}") });
        client.DefaultRequestHeaders.Authorization = new("Bearer", controller);

        var response = await CreateAsync(client, new { displayName = "Raced", handle = "raced_handle", personaType = "agency" });

        racer.Fired.Should().BeTrue("the competing insert ran between the pre-check and the save");
        response.StatusCode.Should().Be(HttpStatusCode.Conflict, "the unique-index violation maps to the same 409");
        (await ReadMessageAsync(response)).Should().Be("@raced_handle is already used in this exercise.");
        (await _seed.ReadPersonasAsync(exercise.Id)).Should().ContainSingle().Which.Handle.Should().Be("Raced_Handle");
    }

    [RequiresDockerFact]
    public async Task Evaluator_Returns403_AndWritesNothing()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var evaluator = await _seed.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "evaluator")]);

        await AssertRefusedAsync(exercise, evaluator, HttpStatusCode.Forbidden);
    }

    [RequiresDockerFact]
    public async Task ReadOnlyStaffSession_EvenAsAnAssignedController_Returns403_AndWritesNothing()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var readOnlyController = await _seed.SeedStaffSessionAsync(
            exercise.Id, [(exercise.Id, "controller")], session => session.IsReadOnly = true);

        await AssertRefusedAsync(exercise, readOnlyController, HttpStatusCode.Forbidden);
    }

    [RequiresDockerFact]
    public async Task Participant_SharedReadOnly_AndAnonymous_Return401_AndWriteNothing()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var participant = await _seed.SeedParticipantSessionAsync(exercise.Id);
        var sharedReadOnly = await _seed.SeedReadOnlySessionAsync(exercise.Id);

        await AssertRefusedAsync(exercise, participant, HttpStatusCode.Unauthorized);
        await AssertRefusedAsync(exercise, sharedReadOnly, HttpStatusCode.Unauthorized);
        await AssertRefusedAsync(exercise, bearerToken: null, HttpStatusCode.Unauthorized);
    }

    private async Task AssertRefusedAsync(PersonaAdminExercise exercise, string? bearerToken, HttpStatusCode expected)
    {
        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, bearerToken);

        // A malformed body too: the gates run before the body is read, so a refused caller never sees a 400.
        var valid = await CreateAsync(client, new { displayName = "Refused", handle = $"r{Guid.NewGuid():N}"[..20], personaType = "agency" });
        var malformed = await CreateAsync(client, "not json");

        valid.StatusCode.Should().Be(expected);
        malformed.StatusCode.Should().Be(expected);
        (await _seed.ReadPersonasAsync(exercise.Id)).Should().BeEmpty("a refused caller writes nothing");
    }
}

/// <summary>
/// Simulates a concurrent writer for the handle race (persona-management 03): the first time a save carries an Added or
/// Modified <see cref="Persona"/> whose handle equals <c>handle</c> case-insensitively, a SEPARATE connection inserts a
/// persona holding <c>competingHandle</c> in the same exercise, so the real save hits
/// <c>IX_Personas_ExerciseId_Handle</c>. Shape of the outlet suite's <c>ConcurrentSlugWriter</c>.
/// </summary>
internal sealed class ConcurrentPersonaHandleWriter : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
{
    private readonly string _connectionString;
    private readonly string _competingHandle;
    private int _fired;

    /// <summary>Creates the writer.</summary>
    /// <param name="connectionString">The shared database.</param>
    /// <param name="competingHandle">The handle the competing insert writes (matched case-insensitively against the save).</param>
    public ConcurrentPersonaHandleWriter(string connectionString, string competingHandle)
    {
        _connectionString = connectionString;
        _competingHandle = competingHandle;
    }

    /// <summary>Whether the competing insert ran.</summary>
    public bool Fired => Volatile.Read(ref _fired) == 1;

    /// <inheritdoc />
    public override async ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
        Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
        Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result,
        System.Threading.CancellationToken cancellationToken = default)
    {
        var raced = eventData.Context?.ChangeTracker.Entries<Persona>()
            .FirstOrDefault(entry => entry.State is EntityState.Added or EntityState.Modified
                && string.Equals(entry.Entity.Handle, _competingHandle, StringComparison.OrdinalIgnoreCase));
        if (raced is not null && Interlocked.Exchange(ref _fired, 1) == 0)
        {
            var options = new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(_connectionString).Options;
            await using var competitor = new PulseDbContext(options);
            competitor.Personas.Add(new Persona
            {
                Id = Guid.NewGuid(),
                ExerciseId = raced.Entity.ExerciseId,
                DisplayName = "Competitor",
                Handle = _competingHandle,
                Kind = "org",
                Castable = false,
            });
            await competitor.SaveChangesAsync(cancellationToken);
        }

        return await base.SavingChangesAsync(eventData, result, cancellationToken);
    }
}
