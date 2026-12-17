namespace Pulse.WebApi.Tests.Features.Social.PersonaLibrary;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaLibrary;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaLibrary.PersonaLibraryHttp;

/// <summary>
/// persona-management 01 (#53), the persona side over REAL SQL: create-from-template (own organization only), the new
/// voice notes / backstory fields, persona archive / restore (participant-bound 409, the staff list's
/// <c>includeArchived</c>, the participant projection kept), save-to-library, the seeder's voice-notes backfill and
/// archived exclusion, and the template handle unique-index race. CI-only (<see cref="RequiresDockerFactAttribute"/>).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaArchiveAndLibraryLinkTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly PersonaAdminSeeder _seeder;

    public PersonaArchiveAndLibraryLinkTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seeder = new PersonaAdminSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task Create_FromOwnOrganizationsTemplate_LinksIt_AndStoresTheAuthoringFields()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var template = await SeedDefaultOrgTemplateAsync();
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await PersonaAdminHttp.CreateAsync(client, new Dictionary<string, object?>
        {
            ["displayName"] = "County EM",
            ["handle"] = $"c_{Guid.NewGuid():N}"[..20],
            ["personaType"] = "agency",
            ["templateId"] = template,
            ["bio"] = "Official <b>updates</b>.",
            ["voiceNotes"] = "Calm.",
            ["backstory"] = "Founded 1971.",
        });

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var dto = await PersonaAdminHttp.ReadObjectAsync(response);
        dto.GetProperty("voiceNotes").GetString().Should().Be("Calm.");
        dto.GetProperty("backstory").GetString().Should().Be("Founded 1971.");
        var row = await _seeder.ReadPersonaAsync(Guid.Parse(dto.GetProperty("id").GetString()!));
        row.PersonaTemplateId.Should().Be(template);
        row.Bio.Should().NotContain("<b>", "NFR-004");
    }

    [RequiresDockerFact]
    public async Task Create_FromAnotherOrganizationsTemplate_Is400_WithTheUnknownIdText_AndWritesNothing()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var other = await PersonaLibraryWorld.SeedAsync(_fixture);
        var foreign = await other.SeedTemplateAsync(other.OrganizationId, $"f_{Guid.NewGuid():N}"[..20]);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        foreach (var templateId in new[] { foreign, Guid.NewGuid() })
        {
            var response = await PersonaAdminHttp.CreateAsync(client, new Dictionary<string, object?>
            {
                ["displayName"] = "X",
                ["handle"] = $"x_{Guid.NewGuid():N}"[..20],
                ["personaType"] = "citizen",
                ["templateId"] = templateId,
            });

            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, "another organization's template reads exactly like an unknown id");
            (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.TemplateNotFound);
        }

        (await _seeder.ReadPersonasAsync(exercise.Id)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task Patch_SetsAndClearsVoiceNotesAndBackstory()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        (await PersonaAdminHttp.PatchAsync(client, persona, new { voiceNotes = "Terse.\nNo emoji.", backstory = "Ex-reporter." }))
            .StatusCode.Should().Be(HttpStatusCode.OK);
        var set = await _seeder.ReadPersonaAsync(persona);
        set.VoiceNotes.Should().Be("Terse.\nNo emoji.");
        set.Backstory.Should().Be("Ex-reporter.");

        var cleared = await PersonaAdminHttp.PatchAsync(client, persona, new Dictionary<string, object?> { ["voiceNotes"] = null, ["backstory"] = null });
        cleared.StatusCode.Should().Be(HttpStatusCode.OK);
        var dto = await PersonaAdminHttp.ReadObjectAsync(cleared);
        dto.TryGetProperty("voiceNotes", out _).Should().BeFalse();
        (await _seeder.ReadPersonaAsync(persona)).Backstory.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task Archive_HidesFromTheStaffListUnlessAsked_KeepsTheParticipantProjection_AndRestoreUndoesIt()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var staff = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        using var participant = factory.CreateClientFor(exercise.Host, await _seeder.SeedParticipantSessionAsync(exercise.Id));
        var handleBefore = (await _seeder.ReadPersonaAsync(persona)).Handle;

        var archived = await SendAsync(staff, HttpMethod.Post, $"/api/staff/personas/{persona}/archive");
        archived.StatusCode.Should().Be(HttpStatusCode.OK);
        (await PersonaAdminHttp.ReadObjectAsync(archived)).GetProperty("archived").GetBoolean().Should().BeTrue();
        (await SendAsync(staff, HttpMethod.Post, $"/api/staff/personas/{persona}/archive")).StatusCode.Should().Be(HttpStatusCode.OK, "idempotent");

        var row = await _seeder.ReadPersonaAsync(persona);
        row.ArchivedAt.Should().NotBeNull();
        row.Handle.Should().Be(handleBefore, "an archived persona keeps its handle");

        (await PersonaAdminHttp.ReadPersonaFromListAsync(staff, persona)).Should().BeNull("the staff list hides archived personas by default");
        (await StaffListIdsAsync(staff, "?includeArchived=true")).Should().Contain(persona.ToString());

        var projected = await PersonaAdminHttp.ReadPersonaFromListAsync(participant, persona);
        projected.Should().NotBeNull("posts by an archived persona still render for participants");
        PersonaAdminHttp.PropertyNames(projected!.Value).Should().NotContain(["archived", "voiceNotes", "backstory"]);

        (await SendAsync(staff, HttpMethod.Post, $"/api/staff/personas/{persona}/restore")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await _seeder.ReadPersonaAsync(persona)).ArchivedAt.Should().BeNull();
        (await PersonaAdminHttp.ReadPersonaFromListAsync(staff, persona)).Should().NotBeNull();
    }

    [RequiresDockerFact]
    public async Task Archive_ParticipantBoundPersona_Is409_WithTheContractText()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await using (var seed = _fixture.CreateContext())
        {
            seed.Accounts.Add(new Account
            {
                Id = Guid.NewGuid(),
                ExerciseId = exercise.Id,
                Username = $"u{Guid.NewGuid():N}"[..20],
                DisplayName = "Participant",
                CreatedAt = DateTimeOffset.UtcNow,
                Enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exercise.Id, Role = "participant", PersonaId = persona },
            });
            await seed.SaveChangesAsync();
        }

        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await SendAsync(client, HttpMethod.Post, $"/api/staff/personas/{persona}/archive");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be("This persona is a participant's account and cannot be archived.");
        (await _seeder.ReadPersonaAsync(persona)).ArchivedAt.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task ArchiveAndRestore_AnotherExercisesPersona_Is404_AndAReadOnlySessionIsDenied()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var other = await _seeder.SeedExerciseAsync();
        var foreign = await _seeder.SeedPersonaAsync(other.Id);
        var own = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        (await SendAsync(client, HttpMethod.Post, $"/api/staff/personas/{foreign}/archive")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await SendAsync(client, HttpMethod.Post, $"/api/staff/personas/{foreign}/restore")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await _seeder.ReadPersonaAsync(foreign)).ArchivedAt.Should().BeNull("COR-001: another exercise's persona is untouched");

        var readOnly = await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "controller")], session => session.IsReadOnly = true);
        using var readOnlyClient = factory.CreateClientFor(exercise.Host, readOnly);
        (await SendAsync(readOnlyClient, HttpMethod.Post, $"/api/staff/personas/{own}/archive")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await _seeder.ReadPersonaAsync(own)).ArchivedAt.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task SaveToLibrary_AsPlanner_Is201_InTheOrganization_ThenATakenHandleIs409_AndAControllerIs403()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var persona = await _seeder.SeedPersonaAsync(exercise.Id, handle: $"lib_{Guid.NewGuid():N}"[..24]); // fits the 30-character library rule
        await using (var db = _fixture.CreateContext())
        {
            var row = await db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == persona);
            row.VoiceNotes = "Measured and official.";
            row.Backstory = "Est. 1971.";
            await db.SaveChangesAsync();
        }

        using var factory = _seeder.CreateFactory();
        using var planner = factory.CreateClientFor(exercise.Host, await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "planner")]));
        using var controller = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var path = $"/api/staff/personas/{persona}/save-to-library";

        (await SendAsync(controller, HttpMethod.Post, path)).StatusCode.Should().Be(HttpStatusCode.Forbidden, "saving needs the template write gate");

        var saved = await SendAsync(planner, HttpMethod.Post, path);
        saved.StatusCode.Should().Be(HttpStatusCode.Created);
        var dto = await PersonaAdminHttp.ReadObjectAsync(saved);
        dto.GetProperty("voiceNotes").GetString().Should().Be("Measured and official.");
        dto.GetProperty("backstory").GetString().Should().Be("Est. 1971.");
        var template = await ReadTemplateAsync(Guid.Parse(dto.GetProperty("id").GetString()!));
        template!.OrganizationId.Should().Be(Organization.DefaultOrganizationId, "the exercise's own organization");

        var again = await SendAsync(planner, HttpMethod.Post, path);
        again.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(again)).Should().EndWith(" is already used in this organization's library.");
    }

    [RequiresDockerFact]
    public async Task SaveToLibrary_APersonaWhoseHandleBreaksTheLibraryRule_Is400_InPlainWords_AndWritesNothing()
    {
        // A seeded catalog persona with a legacy handle (from before the 30-character rule).
        var exercise = await _seeder.SeedExerciseAsync();
        var seeded = (await SeedCastAsync(exercise.Id))[0].InstanceId;
        var legacyHandle = $"Fairhaven-Water-{Guid.NewGuid():N}";
        await using (var db = _fixture.CreateContext())
        {
            var row = await db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == seeded);
            row.Handle = legacyHandle;
            await db.SaveChangesAsync();
        }

        using var factory = _seeder.CreateFactory();
        using var planner = factory.CreateClientFor(exercise.Host, await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "planner")]));

        var response = await SendAsync(planner, HttpMethod.Post, $"/api/staff/personas/{seeded}/save-to-library");

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.SaveToLibraryHandleUnfit(legacyHandle));
        await using var read = _fixture.CreateContext();
        (await read.PersonaTemplates.IgnoreQueryFilters().AnyAsync(t => t.Handle == legacyHandle)).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task SaveToLibrary_AnotherExercisesPersona_IsTheBare404_AndWritesNothing()
    {
        var exercise = await _seeder.SeedExerciseAsync();
        var other = await _seeder.SeedExerciseAsync();
        var foreign = await _seeder.SeedPersonaAsync(other.Id);
        await using (var db = _fixture.CreateContext())
        {
            var row = await db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == foreign);
            row.VoiceNotes = "Would be saved.";
            await db.SaveChangesAsync();
        }

        var foreignHandle = (await _seeder.ReadPersonaAsync(foreign)).Handle;
        using var factory = _seeder.CreateFactory();
        using var planner = factory.CreateClientFor(exercise.Host, await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "planner")]));

        var response = await SendAsync(planner, HttpMethod.Post, $"/api/staff/personas/{foreign}/save-to-library");

        response.StatusCode.Should().Be(HttpStatusCode.NotFound, "COR-001: another exercise's persona reads exactly like an unknown id");
        await using var read = _fixture.CreateContext();
        (await read.PersonaTemplates.IgnoreQueryFilters().AnyAsync(t => t.Handle == foreignHandle)).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task Seeder_BackfillsCatalogVoiceNotesOnlyWhenNull_VoicesStaffNotes_AndNeverCastsAnArchivedPersona()
    {
        var exerciseId = (await _seeder.SeedExerciseAsync()).Id;
        var first = await SeedCastAsync(exerciseId);
        var castable = first.Where(p => p.Castable).Select(p => p.Dossier.Handle).ToList();
        castable.Should().HaveCountGreaterThanOrEqualTo(3);
        var (authored, nulled, archived) = (castable[0], castable[1], castable[2]);

        await using (var db = _fixture.CreateContext())
        {
            var rows = await db.Personas.IgnoreQueryFilters().Where(p => p.ExerciseId == exerciseId).ToListAsync();
            rows.Should().OnlyContain(p => !string.IsNullOrWhiteSpace(p.VoiceNotes), "a fresh seed writes the catalog notes");
            rows.Single(p => p.Handle == authored).VoiceNotes = "Staff-authored voice.";
            rows.Single(p => p.Handle == nulled).VoiceNotes = null;
            rows.Single(p => p.Handle == archived).ArchivedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        var second = await SeedCastAsync(exerciseId);

        second.Single(p => p.Dossier.Handle == authored).Dossier.VoiceNotes.Should().Be("Staff-authored voice.");
        second.Single(p => p.Dossier.Handle == archived).Castable.Should().BeFalse("an archived persona is never cast");
        await using var read = _fixture.CreateContext();
        var after = await read.Personas.IgnoreQueryFilters().Where(p => p.ExerciseId == exerciseId).ToListAsync();
        after.Single(p => p.Handle == authored).VoiceNotes.Should().Be("Staff-authored voice.", "a staff edit is never overwritten");
        after.Single(p => p.Handle == nulled).VoiceNotes.Should().Be(
            second.Single(p => p.Dossier.Handle == nulled).Dossier.VoiceNotes, "a null is backfilled from the catalog");
    }

    [RequiresDockerFact]
    public async Task TemplateCreate_LosingTheUniqueIndexRace_Is409_NotA500()
    {
        var organizationId = Organization.DefaultOrganizationId;
        var handle = $"race_{Guid.NewGuid():N}"[..20];
        var options = new DbContextOptionsBuilder<PulseDbContext>()
            .UseSqlServer(_fixture.ConnectionString!)
            .AddInterceptors(new InsertRivalBeforeSave(_fixture, organizationId, handle))
            .Options;
        await using var db = new PulseDbContext(options, exerciseContext: null, new OrganizationContext { CurrentOrganizationId = organizationId });
        var service = new PersonaTemplateService(db, TimeProvider.System, NullLogger<PersonaTemplateService>.Instance);

        var result = await service.CreateAsync(
            new PersonaLibraryCaller(organizationId, Guid.NewGuid()),
            new PersonaTemplateInput { DisplayName = "Racer", Handle = handle, PersonaType = "citizen", VoiceNotes = "notes" });

        result.Outcome.Should().Be(PersonaTemplateOutcome.Conflict, "the pre-check passed, the index refused the second writer");
        result.Error.Should().Be($"@{handle} is already used in this organization's library.");
    }

    private async Task<Guid> SeedDefaultOrgTemplateAsync()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        return await world.SeedTemplateAsync(Organization.DefaultOrganizationId, $"t_{Guid.NewGuid():N}"[..20]);
    }

    private async Task<PersonaTemplate?> ReadTemplateAsync(Guid id)
    {
        await using var read = _fixture.CreateContext();
        return await read.PersonaTemplates.IgnoreQueryFilters().AsNoTracking().SingleOrDefaultAsync(t => t.Id == id);
    }

    private async Task<IReadOnlyList<SeededPersona>> SeedCastAsync(Guid exerciseId)
    {
        await using var db = _fixture.CreateContext();
        var result = await new PersonaCastSeeder(db).SeedAsync(exerciseId);
        await db.SaveChangesAsync();
        return result.Personas;
    }

    private static async Task<IReadOnlyList<string>> StaffListIdsAsync(HttpClient client, string query)
    {
        var response = await client.GetAsync(new Uri("/api/personas" + query, UriKind.Relative));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.EnumerateArray().Select(entry => entry.GetProperty("id").GetString()!).ToList();
    }

    /// <summary>Commits a rival template with the same handle through ANOTHER connection just before the first save.</summary>
    private sealed class InsertRivalBeforeSave(MsSqlContainerFixture fixture, Guid organizationId, string handle) : SaveChangesInterceptor
    {
        private bool _done;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (!_done)
            {
                _done = true;
                await using var rival = fixture.CreateContext();
                rival.PersonaTemplates.Add(new PersonaTemplate
                {
                    Id = Guid.NewGuid(),
                    OrganizationId = organizationId,
                    DisplayName = "Rival",
                    Handle = handle.ToUpperInvariant(),
                    VoiceNotes = "rival",
                });
                await rival.SaveChangesAsync(cancellationToken);
            }

            return result;
        }
    }
}
