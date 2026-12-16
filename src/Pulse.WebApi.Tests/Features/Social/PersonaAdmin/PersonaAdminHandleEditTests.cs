namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin;

using System;
using System.Net;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Data;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaAdmin.PersonaAdminHttp;

/// <summary>
/// The persona PATCH's <c>handle</c> field (persona-management 03, decision 4): a staff-created persona's handle may be
/// corrected until the persona is first used, and never otherwise. Covers the 200 + re-derived magnitude, the 409 for a
/// used persona and for a seeded one, the case-insensitive uniqueness (its own handle in another case allowed), and the
/// unique-index race. Real <c>Program</c> pipeline, real tokens, real SQL.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaAdminHandleEditTests
{
    private readonly PersonaAdminSeeder _seed;

    public PersonaAdminHandleEditTests(MsSqlContainerFixture fixture) => _seed = new PersonaAdminSeeder(fixture);

    [RequiresDockerFact]
    public async Task UnusedStaffCreatedPersona_HandleEdit_Returns200_AndReDerivesTheMagnitude()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "@KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await ReadObjectAsync(response);
        body.GetProperty("handle").GetString().Should().Be("KestrelWater");
        body.GetProperty("createdByStaff").GetBoolean().Should().BeTrue();

        var row = await _seed.ReadPersonaAsync(personaId);
        row.Handle.Should().Be("KestrelWater");
        row.AudienceMagnitude.Should().Be(
            PersonaCastSeeder.DeriveAudienceMagnitude("large", "KestrelWater"), "the magnitude is re-derived from the band and the new handle");
    }

    [RequiresDockerFact]
    public async Task UnusedStaffCreatedPersona_MayChangeOnlyTheCaseOfItsOwnHandle()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "kestrelwater", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.OK, "its own handle in another case is not a collision");
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("KestrelWater");
    }

    [RequiresDockerFact]
    public async Task UsedStaffCreatedPersona_HandleEdit_Returns409_AndChangesNothing()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        await _seed.SeedPostAsync(exercise.Id, personaId);
        var before = await _seed.ReadPersonaAsync(personaId);
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { displayName = "Should not apply", handle = "KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.HandleLocked);
        var after = await _seed.ReadPersonaAsync(personaId);
        after.Handle.Should().Be(before.Handle);
        after.DisplayName.Should().Be(before.DisplayName, "the whole patch is refused, nothing half-applied");
        after.AudienceMagnitude.Should().Be(before.AudienceMagnitude);
    }

    [RequiresDockerFact]
    public async Task SeededPersona_HandleEdit_Returns409_EvenWhenUnused()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "SeededAgency");
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "SeededAgency2" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.HandleLocked);
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("SeededAgency");
    }

    [RequiresDockerFact]
    public async Task SeededPersona_ResendingItsExactHandle_IsNotAChange()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "SeededAgency");
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { displayName = "Renamed", handle = "@SeededAgency" });

        response.StatusCode.Should().Be(HttpStatusCode.OK, "the stored handle does not change, so nothing is refused");
        (await _seed.ReadPersonaAsync(personaId)).DisplayName.Should().Be("Renamed");
    }

    [RequiresDockerFact]
    public async Task HandleTakenByAnotherPersona_InAnotherCase_Returns409_WithTheContractText()
    {
        var exercise = await _seed.SeedExerciseAsync();
        await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWater");
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "kestrelwater" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be("@kestrelwater is already used in this exercise.");
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("KestrelWatr");
    }

    [RequiresDockerFact]
    public async Task HandleUsedInAnotherExercise_IsFree()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var other = await _seed.SeedExerciseAsync();
        await _seed.SeedPersonaAsync(other.Id, handle: "KestrelWater");
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.OK, "handles are unique per exercise (COR-001)");
    }

    [RequiresDockerFact]
    public async Task UniqueIndexRace_OnAHandleEdit_Returns409_NeverA500()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "BeforeRace", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);
        var racer = new ConcurrentPersonaHandleWriter(_seed.ConnectionString, "Raced_Edit");

        await using var baseFactory = _seed.CreateFactory();
        await using var factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureTestServices(
            services => services.ConfigureDbContext<PulseDbContext>(options => options.AddInterceptors(racer))));
        using var client = factory.CreateClient(new() { BaseAddress = new Uri($"http://{exercise.Host}") });
        client.DefaultRequestHeaders.Authorization = new("Bearer", controller);

        var response = await PatchAsync(client, personaId, new { handle = "raced_edit" });

        racer.Fired.Should().BeTrue();
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be("@raced_edit is already used in this exercise.");
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("BeforeRace");
    }
}
