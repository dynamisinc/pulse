namespace Pulse.WebApi.Tests.Features.Social.PersonaLibrary;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Features.Social.PersonaLibrary;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaLibrary.PersonaLibraryHttp;

/// <summary>
/// persona-management 01 (#53): the org persona library API over the REAL <c>Program</c> host and SQL Server — CRUD,
/// clone, archive/restore, the org boundary (COR-010: another organization's template is the bare 404, handles are unique
/// per organization only) and the read / write gates (build decision 2). CI-only (<see cref="RequiresDockerFactAttribute"/>).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaTemplateEndpointTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PersonaTemplateEndpointTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Create_AsOrgAdmin_Returns201_WithEveryField_InTheCallersOrganization()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.OrgAdminTokenAsync());

        var body = CreateBody($"@cem_{Guid.NewGuid():N}"[..20]);
        body["voiceNotes"] = "Calm.<script>alert(1)</script> Factual.";
        var response = await SendAsync(client, HttpMethod.Post, PersonaLibraryEndpoints.TemplatesRoute, body);

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var dto = await ReadAsync(response);
        dto.GetProperty("handle").GetString().Should().NotStartWith("@");
        dto.GetProperty("kind").GetString().Should().Be("org", "kind is derived from the agency type");
        dto.GetProperty("personaType").GetString().Should().Be("agency");
        dto.GetProperty("verified").GetBoolean().Should().BeTrue("agency is verified by default");
        dto.GetProperty("audienceBand").GetString().Should().Be("large");
        dto.GetProperty("bio").GetString().Should().Be("Official updates.");
        dto.GetProperty("voiceNotes").GetString().Should().NotContain("<script", "NFR-004: stripped on ingest");
        dto.GetProperty("backstory").GetString().Should().Be("Formed after the 2019 flood.");
        dto.GetProperty("archived").GetBoolean().Should().BeFalse();
        dto.TryGetProperty("organizationId", out _).Should().BeFalse("the tenant never reaches the wire");

        var row = await world.ReadTemplateAsync(Guid.Parse(dto.GetProperty("id").GetString()!));
        row!.OrganizationId.Should().Be(world.OrganizationId, "the organization is the caller's own, server-resolved");
        row.CreatedByStaffUserId.Should().NotBeNull();
    }

    [RequiresDockerFact]
    public async Task Create_HandleTakenInTheOrganization_CaseInsensitive_ArchivedIncluded_Returns409_WithTheContractText()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var handle = $"dup_{Guid.NewGuid():N}"[..20];
        await world.SeedTemplateAsync(world.OrganizationId, handle, archived: true);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.OrgAdminTokenAsync());

        var response = await SendAsync(client, HttpMethod.Post, PersonaLibraryEndpoints.TemplatesRoute, CreateBody(handle.ToUpperInvariant()));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(
            $"@{handle.ToUpperInvariant()} is already used in this organization's library.");
    }

    [RequiresDockerFact]
    public async Task Create_SameHandleAsAnotherOrganizationsTemplate_IsAllowed()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var other = await PersonaLibraryWorld.SeedAsync(_fixture);
        var handle = $"shared_{Guid.NewGuid():N}"[..20];
        await other.SeedTemplateAsync(other.OrganizationId, handle);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.OrgAdminTokenAsync());

        var response = await SendAsync(client, HttpMethod.Post, PersonaLibraryEndpoints.TemplatesRoute, CreateBody(handle));

        response.StatusCode.Should().Be(HttpStatusCode.Created, "handle uniqueness is per organization only");
    }

    [RequiresDockerFact]
    public async Task Patch_MergesFields_ReDerivesKind_AndRefusesAHandleTakenByAnotherTemplate()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var handle = $"edit_{Guid.NewGuid():N}"[..20];
        var taken = $"taken_{Guid.NewGuid():N}"[..20];
        var id = await world.SeedTemplateAsync(world.OrganizationId, handle);
        await world.SeedTemplateAsync(world.OrganizationId, taken);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.OrgAdminTokenAsync());
        var path = $"/api/staff/persona-templates/{id}";

        var ok = await SendAsync(client, HttpMethod.Patch, path, new Dictionary<string, object?>
        {
            ["personaType"] = "citizen",
            ["voiceNotes"] = "Worried parent.",
            ["backstory"] = null,
            ["handle"] = handle.ToUpperInvariant(),
        });

        ok.StatusCode.Should().Be(HttpStatusCode.OK, "re-sending its own handle in another case is not a conflict");
        var dto = await ReadAsync(ok);
        dto.GetProperty("kind").GetString().Should().Be("human");
        dto.GetProperty("voiceNotes").GetString().Should().Be("Worried parent.");
        dto.TryGetProperty("backstory", out _).Should().BeFalse("null cleared it");
        dto.GetProperty("bio").GetString().Should().Be("Template bio.", "absent fields are unchanged");

        var conflict = await SendAsync(client, HttpMethod.Patch, path, new Dictionary<string, object?> { ["handle"] = taken });
        conflict.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(conflict)).Should().Be($"@{taken} is already used in this organization's library.");
    }

    [RequiresDockerFact]
    public async Task Clone_OfAnArchivedSource_IsAnActiveCopy_WithCopyThenCopy2Handles()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var handle = $"src_{Guid.NewGuid():N}"[..18];
        var id = await world.SeedTemplateAsync(world.OrganizationId, handle, archived: true);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.OrgAdminTokenAsync());

        var first = await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-templates/{id}/clone");
        var second = await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-templates/{id}/clone");

        first.StatusCode.Should().Be(HttpStatusCode.Created);
        second.StatusCode.Should().Be(HttpStatusCode.Created);
        var copy = await ReadAsync(first);
        copy.GetProperty("handle").GetString().Should().Be(handle + "_copy");
        copy.GetProperty("archived").GetBoolean().Should().BeFalse("a clone is active even when its source is archived");
        copy.GetProperty("voiceNotes").GetString().Should().Be("Template voice notes.");
        (await ReadAsync(second)).GetProperty("handle").GetString().Should().Be(handle + "_copy2");
    }

    [RequiresDockerFact]
    public async Task ArchiveAndRestore_AreIdempotent_AndTheListHidesArchivedUnlessAsked()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var id = await world.SeedTemplateAsync(world.OrganizationId, $"arc_{Guid.NewGuid():N}"[..20]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.OrgAdminTokenAsync());

        (await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-templates/{id}/archive")).StatusCode.Should().Be(HttpStatusCode.OK);
        var firstArchivedAt = (await world.ReadTemplateAsync(id))!.ArchivedAt;
        var again = await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-templates/{id}/archive");
        again.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(again)).GetProperty("archived").GetBoolean().Should().BeTrue();
        (await world.ReadTemplateAsync(id))!.ArchivedAt.Should().Be(firstArchivedAt, "a repeat archive changes nothing");

        (await ListIdsAsync(client, includeArchived: false)).Should().NotContain(id.ToString());
        (await ListIdsAsync(client, includeArchived: true)).Should().Contain(id.ToString());

        var restored = await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-templates/{id}/restore");
        restored.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(restored)).GetProperty("archived").GetBoolean().Should().BeFalse();
        (await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-templates/{id}/restore")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ListIdsAsync(client, includeArchived: false)).Should().Contain(id.ToString());
    }

    [RequiresDockerFact]
    public async Task AnotherOrganizationsTemplate_IsTheBare404_OnEveryByIdRoute_AndNeverListed()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var other = await PersonaLibraryWorld.SeedAsync(_fixture);
        var foreign = await other.SeedTemplateAsync(other.OrganizationId, $"for_{Guid.NewGuid():N}"[..20]);
        var before = await world.ReadTemplateAsync(foreign);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.OrgAdminTokenAsync());

        foreach (var (method, path) in new[]
        {
            (HttpMethod.Patch, $"/api/staff/persona-templates/{foreign}"),
            (HttpMethod.Post, $"/api/staff/persona-templates/{foreign}/clone"),
            (HttpMethod.Post, $"/api/staff/persona-templates/{foreign}/archive"),
            (HttpMethod.Post, $"/api/staff/persona-templates/{foreign}/restore"),
        })
        {
            var response = await SendAsync(client, method, path, method == HttpMethod.Patch ? new { displayName = "Stolen" } : null);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, "{0} {1}: a foreign id reads exactly like an unknown one", method, path);
            (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the bare 404 carries no body");
        }

        (await ListIdsAsync(client, includeArchived: true)).Should().NotContain(foreign.ToString());
        var after = await world.ReadTemplateAsync(foreign);
        after.Should().BeEquivalentTo(before, "nothing about another organization's template changed");
    }

    [RequiresDockerFact]
    public async Task WriteGate_OrgAdminAndPlannerAnywhereAllowed_ControllerOnlyAndEvaluator403_EveryStaffMayRead()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var otherExercise = await world.SeedExerciseAsync();
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();

        // A controller here who PLANS another exercise of the organization may write, from this controller session.
        var plannerElsewhere = await world.SeedStaffAsync(null, (world.ExerciseId, "controller"), (otherExercise, "planner"));
        var plannerElsewhereToken = await world.TokenAsync(plannerElsewhere, world.ExerciseId, "controller");

        var cases = new (string Who, string? Token, HttpStatusCode Write, HttpStatusCode Read)[]
        {
            ("org admin (org scope)", await world.OrgAdminTokenAsync(), HttpStatusCode.Created, HttpStatusCode.OK),
            ("planner of this exercise", await world.ExerciseStaffTokenAsync("planner"), HttpStatusCode.Created, HttpStatusCode.OK),
            ("controller who plans another exercise", plannerElsewhereToken, HttpStatusCode.Created, HttpStatusCode.OK),
            ("controller only", await world.ExerciseStaffTokenAsync("controller"), HttpStatusCode.Forbidden, HttpStatusCode.OK),
            ("evaluator", await world.ExerciseStaffTokenAsync("evaluator"), HttpStatusCode.Forbidden, HttpStatusCode.OK),
            ("anonymous", null, HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized),
        };

        foreach (var (who, token, write, read) in cases)
        {
            using var client = world.Client(factory, token);
            var created = await SendAsync(
                client, HttpMethod.Post, PersonaLibraryEndpoints.TemplatesRoute, CreateBody($"g_{Guid.NewGuid():N}"[..20]));
            created.StatusCode.Should().Be(write, "{0} writing the library", who);
            (await SendAsync(client, HttpMethod.Get, PersonaLibraryEndpoints.TemplatesRoute)).StatusCode.Should().Be(read, "{0} reading it", who);
        }
    }

    [RequiresDockerTheory]
    [InlineData("completed")]
    [InlineData("archived")]
    public async Task PlannerOfAFinishedExercise_StillWritesTheLibrary(string status)
    {
        // The library belongs to the organization, so a planner enrollment counts whatever the exercise's status.
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var finished = await world.SeedExerciseAsync(status);
        var person = await world.SeedStaffAsync(null, (world.ExerciseId, "controller"), (finished, "planner"));
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.TokenAsync(person, world.ExerciseId, "controller"));

        var response = await SendAsync(client, HttpMethod.Post, PersonaLibraryEndpoints.TemplatesRoute, CreateBody($"f_{Guid.NewGuid():N}"[..20]));

        response.StatusCode.Should().Be(HttpStatusCode.Created, "a {0} exercise's planner still writes the library", status);
    }

    [RequiresDockerFact]
    public async Task PlannerOfAnotherOrganizationsExercise_GrantsNoWrite()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var other = await PersonaLibraryWorld.SeedAsync(_fixture);
        var person = await world.SeedStaffAsync(null, (world.ExerciseId, "controller"), (other.ExerciseId, "planner"));
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Client(factory, await world.TokenAsync(person, world.ExerciseId, "controller"));

        var response = await SendAsync(client, HttpMethod.Post, PersonaLibraryEndpoints.TemplatesRoute, CreateBody($"x_{Guid.NewGuid():N}"[..20]));

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden, "only a planner enrollment in the caller's own organization counts");
    }

    [RequiresDockerFact]
    public async Task RevokedPlannerEnrollment_GrantsNoWrite_AndAParticipantSessionIs401()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var otherExercise = await world.SeedExerciseAsync();
        var person = await world.SeedStaffAsync(null, (world.ExerciseId, "controller"), (otherExercise, "planner"));
        await using (var db = _fixture.CreateContext())
        {
            var enrollment = await db.Enrollments.IgnoreQueryFilters()
                .SingleAsync(row => row.PersonId == person && row.ExerciseId == otherExercise);
            enrollment.DeletedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var revoked = world.Client(factory, await world.TokenAsync(person, world.ExerciseId, "controller"));
        (await SendAsync(revoked, HttpMethod.Post, PersonaLibraryEndpoints.TemplatesRoute, CreateBody("revoked_x")))
            .StatusCode.Should().Be(HttpStatusCode.Forbidden, "a revoked planner enrollment grants nothing");

        var participant = await new PersonaAdminSeeder(_fixture).SeedParticipantSessionAsync(world.ExerciseId);
        using var participantClient = world.Client(factory, participant);
        (await SendAsync(participantClient, HttpMethod.Get, PersonaLibraryEndpoints.TemplatesRoute))
            .StatusCode.Should().Be(HttpStatusCode.Unauthorized, "templates are staff-world data");
    }

    private static async Task<JsonElement> ReadAsync(HttpResponseMessage response) => await PersonaAdminHttp.ReadObjectAsync(response);

    private static async Task<IReadOnlyList<string>> ListIdsAsync(HttpClient client, bool includeArchived)
    {
        var response = await SendAsync(
            client, HttpMethod.Get, PersonaLibraryEndpoints.TemplatesRoute + (includeArchived ? "?includeArchived=true" : string.Empty));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.EnumerateArray().Select(item => item.GetProperty("id").GetString()!).ToList();
    }
}
