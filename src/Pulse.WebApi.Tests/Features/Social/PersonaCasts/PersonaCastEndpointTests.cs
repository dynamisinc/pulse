namespace Pulse.WebApi.Tests.Features.Social.PersonaCasts;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaCasts.PersonaCastTestWorld;
using static Pulse.WebApi.Tests.Features.Social.PersonaLibrary.PersonaLibraryHttp;

/// <summary>
/// persona-management 02 (#54): the organization cast routes over the REAL <c>Program</c> host and SQL Server — create,
/// read, list, edit (membership replace in order), archive / restore, every refusal text, the org boundary (another
/// organization's cast is the bare 404, its template the 400) and the library gates. CI-only
/// (<see cref="RequiresDockerFactAttribute"/>).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaCastEndpointTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PersonaCastEndpointTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Create_AsOrgAdmin_Is201_WithOrderedMembers_ThenGetAndListReadItBack()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var first = await world.SeedTemplateAsync(world.OrganizationId, Handle("first"), "citizen", "nano");
        var second = await world.SeedTemplateAsync(world.OrganizationId, Handle("second"), "agency", "large", archived: true);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());

        var created = await SendAsync(client, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, new Dictionary<string, object?>
        {
            ["name"] = "City baseline",
            ["description"] = "Two outlets, six agencies.",
            ["templateIds"] = new[] { second, first },
        });

        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var dto = await ReadAsync(created);
        dto.GetProperty("name").GetString().Should().Be("City baseline");
        dto.GetProperty("description").GetString().Should().Be("Two outlets, six agencies.");
        dto.GetProperty("memberCount").GetInt32().Should().Be(2);
        dto.GetProperty("archived").GetBoolean().Should().BeFalse();
        dto.TryGetProperty("organizationId", out _).Should().BeFalse("the tenant never reaches the wire");
        var members = dto.GetProperty("members").EnumerateArray().ToList();
        members.Select(m => m.GetProperty("id").GetGuid()).Should().Equal([second, first], "the given order is kept");
        members[0].GetProperty("archived").GetBoolean().Should().BeTrue("an archived template is shown as such");
        members[1].GetProperty("personaType").GetString().Should().Be("citizen");
        members[1].GetProperty("audienceBand").GetString().Should().Be("nano");

        var castId = dto.GetProperty("id").GetGuid();
        var row = await world.ReadCastAsync(castId);
        row!.OrganizationId.Should().Be(world.OrganizationId, "the organization is the caller's own, server-resolved");
        row.CreatedByStaffUserId.Should().NotBeNull();

        var get = await SendAsync(client, HttpMethod.Get, $"/api/staff/persona-casts/{castId}");
        get.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(get)).GetProperty("members").GetArrayLength().Should().Be(2);

        var list = await SendAsync(client, HttpMethod.Get, PersonaCastEndpoints.CastsRoute);
        list.StatusCode.Should().Be(HttpStatusCode.OK);
        var summary = (await ReadAsync(list)).EnumerateArray().Single(c => c.GetProperty("id").GetGuid() == castId);
        summary.GetProperty("memberCount").GetInt32().Should().Be(2);
        summary.TryGetProperty("members", out _).Should().BeFalse("the list carries counts, not members");
    }

    [RequiresDockerFact]
    public async Task Create_ANameTakenInTheOrganization_CaseInsensitive_ArchivedIncluded_Is409_WithTheContractText()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var name = $"Baseline {Guid.NewGuid():N}"[..20];
        await world.SeedCastAsync(world.OrganizationId, [], archived: true, name: name);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());

        var response = await SendAsync(client, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, new Dictionary<string, object?>
        {
            ["name"] = name.ToUpperInvariant(),
            ["templateIds"] = Array.Empty<Guid>(),
        });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(
            $"A cast named '{name.ToUpperInvariant()}' already exists in this organization.");
    }

    [RequiresDockerFact]
    public async Task Create_SameNameAsAnotherOrganizationsCast_IsAllowed()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var other = await PersonaCastTestWorld.SeedAsync(_fixture);
        var name = $"Shared {Guid.NewGuid():N}"[..20];
        await other.SeedCastAsync(other.OrganizationId, [], name: name);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());

        var response = await SendAsync(client, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, new Dictionary<string, object?>
        {
            ["name"] = name,
            ["templateIds"] = Array.Empty<Guid>(),
        });

        response.StatusCode.Should().Be(HttpStatusCode.Created, "cast names are unique per organization only");
    }

    [RequiresDockerFact]
    public async Task Create_WithAnotherOrganizationsTemplate_OrAnUnknownId_Is400_WithTheContractText_AndWritesNothing()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var other = await PersonaCastTestWorld.SeedAsync(_fixture);
        var own = await world.SeedTemplateAsync(world.OrganizationId, Handle("own"));
        var foreign = await other.SeedTemplateAsync(other.OrganizationId, Handle("foreign"));
        var unknown = Guid.NewGuid();
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());

        foreach (var bad in new[] { foreign, unknown })
        {
            var response = await SendAsync(client, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, new Dictionary<string, object?>
            {
                ["name"] = $"Leaky {Guid.NewGuid():N}"[..20],
                ["templateIds"] = new[] { own, bad },
            });

            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(
                $"Template {bad} is not in this organization's library.",
                "another organization's template and an unknown id read the same (COR-010)");
        }

        var list = await SendAsync(client, HttpMethod.Get, PersonaCastEndpoints.CastsRoute);
        (await ReadAsync(list)).GetArrayLength().Should().Be(0, "a refused create writes nothing");
    }

    [RequiresDockerFact]
    public async Task Create_Over200Members_AndAnUnknownField_Are400_WithTheirTexts()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());

        var tooMany = await SendAsync(client, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, new Dictionary<string, object?>
        {
            ["name"] = "Too big",
            ["templateIds"] = Enumerable.Range(0, 201).Select(_ => Guid.NewGuid()).ToArray(),
        });
        tooMany.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(tooMany)).Should().Be("A cast can hold at most 200 templates.");

        var unknownField = await SendAsync(client, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, new Dictionary<string, object?>
        {
            ["name"] = "Sneaky",
            ["templateIds"] = Array.Empty<Guid>(),
            ["organizationId"] = Guid.NewGuid(),
        });
        unknownField.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(unknownField)).Should().Be(
            "Unknown field 'organizationId'. Allowed fields: name, description, templateIds.");
    }

    [RequiresDockerFact]
    public async Task Patch_ReplacesMembershipInTheGivenOrder_EditsNameAndDescription_AndRefusesATakenName()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var a = await world.SeedTemplateAsync(world.OrganizationId, Handle("a"));
        var b = await world.SeedTemplateAsync(world.OrganizationId, Handle("b"));
        var c = await world.SeedTemplateAsync(world.OrganizationId, Handle("c"));
        var castId = await world.SeedCastAsync(world.OrganizationId, [a, b]);
        var taken = $"Taken {Guid.NewGuid():N}"[..20];
        await world.SeedCastAsync(world.OrganizationId, [], name: taken);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());
        var path = $"/api/staff/persona-casts/{castId}";

        var ok = await SendAsync(client, HttpMethod.Patch, path, new Dictionary<string, object?>
        {
            ["name"] = "Renamed",
            ["description"] = null,
            ["templateIds"] = new[] { c, a },
        });

        ok.StatusCode.Should().Be(HttpStatusCode.OK);
        var dto = await ReadAsync(ok);
        dto.GetProperty("name").GetString().Should().Be("Renamed");
        dto.GetProperty("description").GetString().Should().BeEmpty("null cleared it");
        dto.GetProperty("members").EnumerateArray().Select(m => m.GetProperty("id").GetGuid())
            .Should().Equal([c, a], "templateIds replaces the membership in the given order");
        var row = await world.ReadCastAsync(castId);
        row!.Members.OrderBy(m => m.Order).Select(m => m.PersonaTemplateId).Should().Equal(c, a);

        var conflict = await SendAsync(client, HttpMethod.Patch, path, new Dictionary<string, object?> { ["name"] = taken });
        conflict.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(conflict)).Should().Be($"A cast named '{taken}' already exists in this organization.");

        var ownName = await SendAsync(client, HttpMethod.Patch, path, new Dictionary<string, object?> { ["name"] = "RENAMED" });
        ownName.StatusCode.Should().Be(HttpStatusCode.OK, "re-sending its own name in another case is not a conflict");
    }

    [RequiresDockerFact]
    public async Task ArchiveAndRestore_AreIdempotent_AndAnArchivedCastListsLast()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var castId = await world.SeedCastAsync(world.OrganizationId, [], name: "Aaa first by name");
        var other = await world.SeedCastAsync(world.OrganizationId, [], name: "Zzz last by name");
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());

        (await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-casts/{castId}/archive")).StatusCode.Should().Be(HttpStatusCode.OK);
        var again = await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-casts/{castId}/archive");
        again.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(again)).GetProperty("archived").GetBoolean().Should().BeTrue();

        var list = (await ReadAsync(await SendAsync(client, HttpMethod.Get, PersonaCastEndpoints.CastsRoute))).EnumerateArray()
            .Select(c => c.GetProperty("id").GetGuid()).ToList();
        list.Should().Equal([other, castId], "archived casts list last");

        var restored = await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-casts/{castId}/restore");
        restored.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(restored)).GetProperty("archived").GetBoolean().Should().BeFalse();
        (await world.ReadCastAsync(castId))!.ArchivedAt.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task AnotherOrganizationsCast_IsTheBare404_OnEveryRoute_AndNeverListed()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var other = await PersonaCastTestWorld.SeedAsync(_fixture);
        var foreign = await other.SeedCastAsync(other.OrganizationId, []);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = world.Library.Client(factory, await world.Library.OrgAdminTokenAsync());

        (await SendAsync(client, HttpMethod.Get, $"/api/staff/persona-casts/{foreign}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await SendAsync(client, HttpMethod.Patch, $"/api/staff/persona-casts/{foreign}", new Dictionary<string, object?> { ["name"] = "Mine now" }))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-casts/{foreign}/archive")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await SendAsync(client, HttpMethod.Post, $"/api/staff/persona-casts/{foreign}/restore")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ReadAsync(await SendAsync(client, HttpMethod.Get, PersonaCastEndpoints.CastsRoute))).EnumerateArray()
            .Should().NotContain(c => c.GetProperty("id").GetGuid() == foreign, "COR-010: another customer's casts never list");

        var row = await other.ReadCastAsync(foreign);
        row!.Name.Should().NotBe("Mine now", "the foreign cast is untouched");
        row.ArchivedAt.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task Gates_AControllerReadsButCannotWrite_AReadOnlySessionCannotWrite_AParticipantIs401()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var castId = await world.SeedCastAsync(world.OrganizationId, []);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        var body = new Dictionary<string, object?> { ["name"] = $"Gate {Guid.NewGuid():N}"[..20], ["templateIds"] = Array.Empty<Guid>() };

        using (var controller = world.Library.Client(factory, await world.Library.ExerciseStaffTokenAsync("controller")))
        {
            (await SendAsync(controller, HttpMethod.Get, PersonaCastEndpoints.CastsRoute)).StatusCode.Should().Be(HttpStatusCode.OK);
            (await SendAsync(controller, HttpMethod.Get, $"/api/staff/persona-casts/{castId}")).StatusCode.Should().Be(HttpStatusCode.OK);
            (await SendAsync(controller, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, body)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await SendAsync(controller, HttpMethod.Post, $"/api/staff/persona-casts/{castId}/archive")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using (var planner = world.Library.Client(factory, await world.Library.ExerciseStaffTokenAsync("planner")))
        {
            (await SendAsync(planner, HttpMethod.Post, PersonaCastEndpoints.CastsRoute, body)).StatusCode.Should().Be(HttpStatusCode.Created,
                "a planner of any exercise of the organization writes the library");
        }

        using (var readOnly = world.Library.Client(factory, await world.ReadOnlyTokenAsync(world.Library.ExerciseId, "planner")))
        {
            (await SendAsync(readOnly, HttpMethod.Post, $"/api/staff/persona-casts/{castId}/archive")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using (var participant = world.Library.Client(factory, await world.ParticipantTokenAsync(world.Library.ExerciseId)))
        {
            (await SendAsync(participant, HttpMethod.Get, PersonaCastEndpoints.CastsRoute)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            (await SendAsync(participant, HttpMethod.Post, $"/api/staff/persona-casts/{castId}/archive")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        (await world.ReadCastAsync(castId))!.ArchivedAt.Should().BeNull("no refused caller archived it");
    }
}
