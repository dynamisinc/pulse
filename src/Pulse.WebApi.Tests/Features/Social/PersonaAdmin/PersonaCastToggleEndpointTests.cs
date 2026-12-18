namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Autonomy.Services;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.ReactionLoop.Models;
using Pulse.Core.Features.Storylines.Models;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Data;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaLibrary.PersonaLibraryHttp;

/// <summary>
/// Persona-management 07 (#971) over the REAL host and database: <c>PUT /api/staff/personas/{id}/castable</c> stores
/// the switch, audits the change, refuses a bound or archived persona with the contract texts, and reaches a RUNNING
/// reaction loop at once — a switched-on persona joins the cast, every storyline's participants and (for an
/// ambient-eligible type) the voiceable list; switched off, it leaves all three. Restore re-includes only a castable
/// persona.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaCastToggleEndpointTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly PersonaAdminSeeder _seeder;

    public PersonaCastToggleEndpointTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seeder = new PersonaAdminSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task SwitchOnThenOff_Is200_StoresTheValue_ProjectsIt_AndAuditsEachChange()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var on = await PutCastableAsync(client, persona, castable: true);
        on.StatusCode.Should().Be(HttpStatusCode.OK);
        (await PersonaAdminHttp.ReadObjectAsync(on)).GetProperty("castable").GetBoolean().Should().BeTrue();
        (await _seeder.ReadPersonaAsync(persona)).Castable.Should().BeTrue();

        var off = await PutCastableAsync(client, persona, castable: false);
        off.StatusCode.Should().Be(HttpStatusCode.OK);
        (await PersonaAdminHttp.ReadObjectAsync(off)).GetProperty("castable").GetBoolean().Should().BeFalse();
        (await _seeder.ReadPersonaAsync(persona)).Castable.Should().BeFalse();

        var audits = await ReadAuditsAsync(persona);
        audits.Should().HaveCount(2, "one audit row per actual change");
        audits.Should().OnlyContain(a => a.Kind == PersonaCastSwitch.AuditKind && a.ExerciseId == exercise.Id);
        audits.Should().OnlyContain(a => a.OrganizationId == Organization.DefaultOrganizationId && a.ActorPersonId != null);

        using var first = JsonDocument.Parse(audits[0].Payload);
        first.RootElement.GetProperty("personaId").GetGuid().Should().Be(persona);
        first.RootElement.GetProperty("old").GetBoolean().Should().BeFalse();
        first.RootElement.GetProperty("new").GetBoolean().Should().BeTrue();
        first.RootElement.GetProperty("reason").GetString().Should().Be(PersonaCastSwitch.ReasonToggle);
        first.RootElement.TryGetProperty("scenarioTime", out _).Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task TheSameValue_Is200_AndWritesNoAudit()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await PutCastableAsync(client, persona, castable: false);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAuditsAsync(persona)).Should().BeEmpty("nothing changed");
    }

    [RequiresDockerFact]
    public async Task SwitchOn_AParticipantBoundPersona_Is409_WithTheContractText_AndStaysOff()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await BindToParticipantAsync(exercise.Id, persona);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await PutCastableAsync(client, persona, castable: true);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.CastParticipantBound);
        (await _seeder.ReadPersonaAsync(persona)).Castable.Should().BeFalse();

        // "Off" for a bound persona is still the same-value 200: the refusals guard only switching on.
        (await PutCastableAsync(client, persona, castable: false)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAuditsAsync(persona)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task SwitchOn_AnArchivedPersona_Is409_WithTheContractText_AndStaysOff()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await using (var db = _fixture.CreateContext())
        {
            var row = await db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == persona);
            row.ArchivedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await PutCastableAsync(client, persona, castable: true);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.CastArchived);
        (await _seeder.ReadPersonaAsync(persona)).Castable.Should().BeFalse();

        // "Off" for an archived persona is still the same-value 200.
        (await PutCastableAsync(client, persona, castable: false)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task AnotherExercisesPersona_Is404_AReadOnlySessionIsDenied_AndABadBodyIs400()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var other = await _seeder.SeedExerciseAsync();
        var foreign = await _seeder.SeedPersonaAsync(other.Id);
        var own = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        (await PutCastableAsync(client, foreign, castable: true)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await _seeder.ReadPersonaAsync(foreign)).Castable.Should().BeFalse("COR-001: another exercise's persona is untouched");

        var readOnly = await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "controller")], session => session.IsReadOnly = true);
        using var readOnlyClient = factory.CreateClientFor(exercise.Host, readOnly);
        (await PutCastableAsync(readOnlyClient, own, castable: true)).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        foreach (var body in new[] { "{}", "{\"castable\":\"yes\"}", "{\"castable\":true,\"extra\":1}", "[]" })
        {
            using var content = new StringContent(body, Encoding.UTF8, "application/json");
            var response = await client.PutAsync(CastableUri(own), content);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, $"body {body} is not a castable switch");
            (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.CastBodyInvalid);
        }

        (await _seeder.ReadPersonaAsync(own)).Castable.Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task SwitchOn_AStaffCreatedAgency_JoinsTheRunningCast_AndEveryStoryline_ThenOffRemovesIt()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var agency = await _seeder.SeedPersonaAsync(exercise.Id, handle: $"agency{Guid.NewGuid():N}"[..20], createdByStaffUserId: Guid.NewGuid());
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var registration = PersonaCastTestLoops.Registration(exercise.Id);
        factory.Services.GetRequiredService<IReactionLoopRegistry>().Register(registration);

        (await PutCastableAsync(client, agency, castable: true)).StatusCode.Should().Be(HttpStatusCode.OK);

        registration.PersonasByHandle.Values.Should().Contain(p => p.InstanceId == agency && p.Dossier.Type == PersonaType.Agency);
        registration.StorylineParticipants(registration.Storylines[0]).Should().Contain(p => p.InstanceId == agency,
            "an admitted persona voices storyline bursts as well as ambient chatter");

        (await PutCastableAsync(client, agency, castable: false)).StatusCode.Should().Be(HttpStatusCode.OK);

        registration.PersonasByHandle.Values.Should().NotContain(p => p.InstanceId == agency);
        registration.StorylineParticipants(registration.Storylines[0]).Should().NotContain(p => p.InstanceId == agency);
    }

    [RequiresDockerFact]
    public async Task SwitchOn_AStaffCreatedCitizen_JoinsTheVoiceableList_ThenOffRemovesIt()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var citizen = await _seeder.SeedPersonaAsync(exercise.Id, createdByStaffUserId: Guid.NewGuid());
        await SetPersonaTypeAsync(citizen, "citizen");
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        factory.Services.GetRequiredService<IReactionLoopRegistry>().Register(PersonaCastTestLoops.Registration(exercise.Id));

        (await ReadVoiceableAsync(client)).Should().NotContain(citizen);

        (await PutCastableAsync(client, citizen, castable: true)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadVoiceableAsync(client)).Should().Contain(citizen, "a switched-on citizen is ambient-eligible at once");

        (await PutCastableAsync(client, citizen, castable: false)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadVoiceableAsync(client)).Should().NotContain(citizen);
    }

    [RequiresDockerFact]
    public async Task Restore_ReIncludesOnlyACastablePersona()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var castable = await _seeder.SeedPersonaAsync(exercise.Id);
        var notCastable = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var registration = PersonaCastTestLoops.Registration(exercise.Id);
        factory.Services.GetRequiredService<IReactionLoopRegistry>().Register(registration);

        (await PutCastableAsync(client, castable, castable: true)).StatusCode.Should().Be(HttpStatusCode.OK);
        foreach (var persona in new[] { castable, notCastable })
        {
            (await SendAsync(client, HttpMethod.Post, $"/api/staff/personas/{persona}/archive")).StatusCode.Should().Be(HttpStatusCode.OK);
        }

        registration.PersonasByHandle.Values.Should().NotContain(p => p.InstanceId == castable, "archiving withdraws it");

        foreach (var persona in new[] { castable, notCastable })
        {
            (await SendAsync(client, HttpMethod.Post, $"/api/staff/personas/{persona}/restore")).StatusCode.Should().Be(HttpStatusCode.OK);
        }

        registration.PersonasByHandle.Values.Should().Contain(p => p.InstanceId == castable, "a castable persona comes back");
        registration.PersonasByHandle.Values.Should().NotContain(p => p.InstanceId == notCastable,
            "restore never puts a switched-off persona into the cast");
    }

    [RequiresDockerFact]
    public async Task ARowBoundAndCastableFromBeforeTheSwitch_IsRefusedOn_AndRestoreKeepsItOutOfTheLoop()
    {
        // A row bound before #971 can still read Castable = true. "On" is refused (not the same-value 200), and a
        // restore never admits it to a running loop.
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await using (var db = _fixture.CreateContext())
        {
            var row = await db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == persona);
            row.Castable = true;
            row.ArchivedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        await BindToParticipantAsync(exercise.Id, persona);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var registration = PersonaCastTestLoops.Registration(exercise.Id);
        factory.Services.GetRequiredService<IReactionLoopRegistry>().Register(registration);

        var on = await PutCastableAsync(client, persona, castable: true);
        on.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(on)).Should().Be(PersonaAdminMessages.CastArchived);

        (await SendAsync(client, HttpMethod.Post, $"/api/staff/personas/{persona}/restore")).StatusCode.Should().Be(HttpStatusCode.OK);
        registration.PersonasByHandle.Values.Should().NotContain(p => p.InstanceId == persona,
            "a participant posts as it, so restore must not admit it");

        var onAfterRestore = await PutCastableAsync(client, persona, castable: true);
        onAfterRestore.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(onAfterRestore)).Should().Be(PersonaAdminMessages.CastParticipantBound);
        registration.PersonasByHandle.Values.Should().NotContain(p => p.InstanceId == persona);
    }

    [RequiresDockerFact]
    public async Task ASeededPersona_SwitchedOffThenOn_ComesBackWithItsSeededDossier()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var handle = (await _seeder.ReadPersonaAsync(persona)).Handle;
        await using (var db = _fixture.CreateContext())
        {
            (await db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == persona)).Castable = true;
            await db.SaveChangesAsync();
        }

        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var seeded = new EnginePersona(persona, new PersonaDossier
        {
            Handle = handle, DisplayName = "Seeded", Type = PersonaType.Agency, VoiceNotes = "the seeded catalog voice",
        });
        var registration = PersonaCastTestLoops.Registration(exercise.Id, seeded);
        factory.Services.GetRequiredService<IReactionLoopRegistry>().Register(registration);

        (await PutCastableAsync(client, persona, castable: false)).StatusCode.Should().Be(HttpStatusCode.OK);
        registration.PersonasByHandle.Values.Should().NotContain(p => p.InstanceId == persona);

        (await PutCastableAsync(client, persona, castable: true)).StatusCode.Should().Be(HttpStatusCode.OK);
        registration.PersonasByHandle.Values.Should().ContainSingle(p => p.InstanceId == persona)
            .Which.Dossier.VoiceNotes.Should().Be("the seeded catalog voice", "the seeded entry is re-included, not rebuilt");
        registration.StorylineParticipants(registration.Storylines[0]).Should().Contain(p => p.InstanceId == persona);
    }

    [RequiresDockerFact]
    public async Task RenamingACastablePersona_ReAdmitsItUnderTheNewHandle()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var registration = PersonaCastTestLoops.Registration(exercise.Id);
        factory.Services.GetRequiredService<IReactionLoopRegistry>().Register(registration);

        (await PutCastableAsync(client, persona, castable: true)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await PersonaAdminHttp.PatchAsync(client, persona, new { handle = "@KestrelWater" })).StatusCode.Should().Be(HttpStatusCode.OK);

        registration.PersonasByHandle.Should().ContainKey("KestrelWater")
            .WhoseValue.InstanceId.Should().Be(persona);
        registration.PersonasByHandle.Should().NotContainKey("KestrelWatr");
    }

    private static Uri CastableUri(Guid personaId) => new($"/api/staff/personas/{personaId}/castable", UriKind.Relative);

    private static Task<HttpResponseMessage> PutCastableAsync(HttpClient client, Guid personaId, bool castable) =>
        SendAsync(client, HttpMethod.Put, $"/api/staff/personas/{personaId}/castable", new { castable });

    private static async Task<IReadOnlyList<Guid>> ReadVoiceableAsync(HttpClient client)
    {
        using var settings = JsonDocument.Parse(await client.GetStringAsync(new Uri("/api/engine/settings", UriKind.Relative)));
        var voiceable = settings.RootElement.GetProperty("ambientPolicy").GetProperty("voiceablePersonaIds");
        return voiceable.ValueKind == JsonValueKind.Array
            ? voiceable.EnumerateArray().Select(e => e.GetGuid()).ToList()
            : [];
    }

    private async Task BindToParticipantAsync(Guid exerciseId, Guid personaId)
    {
        await using var seed = _fixture.CreateContext();
        seed.Accounts.Add(new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = $"u{Guid.NewGuid():N}"[..20],
            DisplayName = "Participant",
            CreatedAt = DateTimeOffset.UtcNow,
            Enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = "participant", PersonaId = personaId },
        });
        await seed.SaveChangesAsync();
    }

    private async Task SetPersonaTypeAsync(Guid personaId, string personaType)
    {
        await using var db = _fixture.CreateContext();
        var row = await db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == personaId);
        row.PersonaType = personaType;
        await db.SaveChangesAsync();
    }

    private async Task<IReadOnlyList<OrgAuditEvent>> ReadAuditsAsync(Guid personaId)
    {
        await using var read = _fixture.CreateContext();
        return await PersonaCastTestLoops.ReadCastAuditsAsync(read, personaId);
    }
}

/// <summary>Reaction-loop registrations for the cast-toggle suites (#971): only the cast views are read, never ticked.</summary>
public static class PersonaCastTestLoops
{
    private static readonly DateTimeOffset ScenarioStart = new(2033, 9, 4, 13, 0, 0, TimeSpan.Zero);

    /// <summary>A registration whose seeded cast is <c>@rosa</c> plus <paramref name="seededCast"/>, in one storyline.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="seededCast">More seeded cast members (e.g. a persona a binding test expects to be withdrawn).</param>
    /// <returns>The registration (not registered).</returns>
    public static ReactionLoopRegistration Registration(Guid exerciseId, params EnginePersona[] seededCast)
    {
        var cast = new Dictionary<string, EnginePersona>(StringComparer.Ordinal)
        {
            ["@rosa"] = new(Guid.NewGuid(), new PersonaDossier { Handle = "@rosa", DisplayName = "rosa", Type = PersonaType.Resident }),
        };
        foreach (var member in seededCast)
        {
            cast[member.Dossier.Handle] = member;
        }

        // A long silence window: the loop is only a registration here; the assertions read its cast views.
        var storyline = Storyline.Create(
            exerciseId,
            title: "Water main contamination fears",
            expectation: "an official statement from the county",
            responseWindowMin: 600,
            participatingPersonas: cast.Keys.ToList(),
            hashtags: ["#WaterIssues"]);
        storyline.Seed(0);

        return new ReactionLoopRegistration
        {
            ExerciseId = exerciseId,
            ExerciseBrief = "A fictional water-utility incident in the town of Cedar Falls.",
            TimeZone = "UTC",
            ScenarioStart = ScenarioStart,
            TimeZoneInfo = TimeZoneInfo.Utc,
            Storylines = [storyline],
            PersonasByHandle = cast,
            Autonomy = EngineAutonomyState.Create(exerciseId, AutonomyLevel.Suggest),
            ControllerDeskId = Guid.NewGuid(),
        };
    }

    /// <summary>Every <c>org.persona.castable-changed</c> row about <paramref name="personaId"/>, oldest first.</summary>
    /// <param name="read">A context (query filters are ignored).</param>
    /// <param name="personaId">The persona.</param>
    /// <returns>The rows, untracked.</returns>
    public static async Task<IReadOnlyList<OrgAuditEvent>> ReadCastAuditsAsync(PulseDbContext read, Guid personaId)
    {
        var rows = await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(a => a.Kind == PersonaCastSwitch.AuditKind)
            .OrderBy(a => a.OccurredAt)
            .ToListAsync();
        return rows.Where(a => a.Payload.Contains(personaId.ToString(), StringComparison.OrdinalIgnoreCase)).ToList();
    }

    /// <summary>The reason recorded in a cast audit row's payload.</summary>
    /// <param name="audit">The row.</param>
    /// <returns>The reason.</returns>
    public static string? ReasonOf(OrgAuditEvent audit)
    {
        using var payload = JsonDocument.Parse(audit.Payload);
        return payload.RootElement.GetProperty("reason").GetString();
    }
}
