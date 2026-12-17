namespace Pulse.WebApi.Tests.Features.Social.AvatarLibrary;

using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.PersonaLibrary;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaLibrary;
using static Pulse.WebApi.Tests.Features.Social.AvatarLibrary.AvatarLibraryTestSupport;

/// <summary>
/// persona-management 05 (#57): template avatars. The organization upload (the story 01 template write gate), the template
/// avatar field (library or upload, never another organization's image), the copy into an exercise when a persona is
/// created from a template, and the copy into organization media on save-to-library.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class TemplateAvatarTests
{
    private const string TemplatesPath = "/api/staff/persona-templates";
    private const string UploadPath = "/api/staff/persona-templates/avatar";

    private readonly MsSqlContainerFixture _fixture;

    public TemplateAvatarTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Upload_ByAnOrgAdmin_StoresAnImageInTheOrganizationsOwnMedia()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        using var client = factory.ClientFor(world.Host, await world.OrgAdminTokenAsync());

        using var response = await client.PostAsync(new Uri(UploadPath, UriKind.Relative), FileForm(AvatarImageBytes.Png(500), "seal.png"));

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await ReadJsonAsync(response);
        var id = Guid.Parse(body.GetProperty("id").GetString()!);
        var row = (await OrganizationMediaAsync(_fixture, world.OrganizationId)).Should().ContainSingle().Subject;
        row.Id.Should().Be(id);
        row.ContentType.Should().Be("image/png");
        row.OriginalFileName.Should().Be("seal.png");
        row.BlobName.Should().StartWith($"org/{world.OrganizationId:D}/templates/");
        body.GetProperty("url").GetString().Should().Be(FakeOrganizationMediaUrlSigner.UrlFor(row.BlobName));
        factory.Store.Blobs[row.BlobName].Bytes.Should().Equal(AvatarImageBytes.Png(500));
    }

    [RequiresDockerFact]
    public async Task Upload_IsTheTemplateWriteGate_APlannerOnlyInAnotherOrganizationsExerciseIs403()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var foreign = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);

        // A controller of this organization's exercise whose only planner enrollment is on ANOTHER organization's exercise.
        var person = await world.SeedStaffAsync(
            null, (world.ExerciseId, EnrollmentRoles.Controller), (foreign.ExerciseId, EnrollmentRoles.Planner));
        using var crossOrg = factory.ClientFor(world.Host, await world.TokenAsync(person, world.ExerciseId, EnrollmentRoles.Controller));
        using var refused = await crossOrg.PostAsync(new Uri(UploadPath, UriKind.Relative), FileForm(AvatarImageBytes.Png()));
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        using var anonymous = factory.ClientFor(world.Host, null);
        using var unauthenticated = await anonymous.PostAsync(new Uri(UploadPath, UriKind.Relative), FileForm(AvatarImageBytes.Png()));
        unauthenticated.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        (await OrganizationMediaAsync(_fixture, world.OrganizationId)).Should().BeEmpty("a refused upload writes nothing");
        (await OrganizationMediaAsync(_fixture, foreign.OrganizationId)).Should().BeEmpty();

        // Control: a planner of this organization's exercise passes the same gate.
        using var planner = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));
        using var allowed = await planner.PostAsync(new Uri(UploadPath, UriKind.Relative), FileForm(AvatarImageBytes.Png()));
        allowed.StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [RequiresDockerFact]
    public async Task Upload_RefusesBytesThatAreNotAnImage_With415_AndWritesNothing()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        using var client = factory.ClientFor(world.Host, await world.OrgAdminTokenAsync());

        using var response = await client.PostAsync(
            new Uri(UploadPath, UriKind.Relative), FileForm(System.Text.Encoding.UTF8.GetBytes("<svg onload=alert(1)>"), "x.png"));

        response.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType);
        (await OrganizationMediaAsync(_fixture, world.OrganizationId)).Should().BeEmpty();
        factory.Store.Blobs.Keys.Should().NotContain(key => key.StartsWith($"org/{world.OrganizationId:D}/", StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task TemplateAvatar_SetFromTheLibrary_SwitchedToAnUpload_ThenCleared()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        using var client = factory.ClientFor(world.Host, await world.OrgAdminTokenAsync());

        var body = PersonaLibraryHttp.CreateBody($"av_{Guid.NewGuid():N}"[..20]);
        body["avatarLibraryId"] = AvatarLibraryWebApplicationFactory.CitizenId;
        using var created = await SendJsonAsync(client, HttpMethod.Post, TemplatesPath, body);
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var template = await ReadJsonAsync(created);
        var templateId = Guid.Parse(template.GetProperty("id").GetString()!);
        var avatar = template.GetProperty("avatar");
        avatar.GetProperty("source").GetString().Should().Be("library");
        avatar.GetProperty("libraryId").GetString().Should().Be(AvatarLibraryWebApplicationFactory.CitizenId);
        avatar.GetProperty("url").GetString().Should().Be("/api/staff/avatar-library/citizen/test-portrait");
        avatar.TryGetProperty("mediaId", out _).Should().BeFalse();

        var image = await SeedOrganizationImageAsync(_fixture, factory.Store, world.OrganizationId, AvatarImageBytes.Png());
        using var switched = await SendJsonAsync(
            client, HttpMethod.Patch, $"{TemplatesPath}/{templateId}", new { avatarLibraryId = (string?)null, avatarOrganizationMediaId = image.Id.ToString() });
        switched.StatusCode.Should().Be(HttpStatusCode.OK);
        var upload = (await ReadJsonAsync(switched)).GetProperty("avatar");
        upload.GetProperty("source").GetString().Should().Be("upload");
        upload.GetProperty("mediaId").GetString().Should().Be(image.Id.ToString());
        upload.GetProperty("url").GetString().Should().Be(FakeOrganizationMediaUrlSigner.UrlFor(image.BlobName));
        var row = await world.ReadTemplateAsync(templateId);
        row!.AvatarLibraryId.Should().BeNull("setting the upload clears the library pick (one avatar source)");
        row.AvatarOrganizationMediaId.Should().Be(image.Id);

        using var listed = await client.GetAsync(new Uri(TemplatesPath, UriKind.Relative));
        (await ReadJsonAsync(listed)).EnumerateArray().Single(t => t.GetProperty("id").GetString() == templateId.ToString())
            .GetProperty("avatar").GetProperty("source").GetString().Should().Be("upload");

        using var cleared = await SendJsonAsync(
            client, HttpMethod.Patch, $"{TemplatesPath}/{templateId}", new { avatarOrganizationMediaId = (string?)null });
        cleared.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadJsonAsync(cleared)).GetProperty("avatar").ValueKind.Should().Be(JsonValueKind.Null);
        (await world.ReadTemplateAsync(templateId))!.AvatarOrganizationMediaId.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task TemplateAvatar_AnUnknownLibraryId_AnotherOrganizationsImage_AndBothSources_Are400_WithPlainWords()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var foreign = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        using var client = factory.ClientFor(world.Host, await world.OrgAdminTokenAsync());
        var foreignImage = await SeedOrganizationImageAsync(_fixture, factory.Store, foreign.OrganizationId, AvatarImageBytes.Png());
        var ownImage = await SeedOrganizationImageAsync(_fixture, factory.Store, world.OrganizationId, AvatarImageBytes.Png());

        var unknown = PersonaLibraryHttp.CreateBody($"u_{Guid.NewGuid():N}"[..20]);
        unknown["avatarLibraryId"] = "citizen/does-not-exist";
        using var unknownResponse = await SendJsonAsync(client, HttpMethod.Post, TemplatesPath, unknown);
        unknownResponse.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ReadMessageAsync(unknownResponse)).Should().Be("Unknown avatar library item: citizen/does-not-exist.");

        var crossOrg = PersonaLibraryHttp.CreateBody($"x_{Guid.NewGuid():N}"[..20]);
        crossOrg["avatarOrganizationMediaId"] = foreignImage.Id.ToString();
        using var crossResponse = await SendJsonAsync(client, HttpMethod.Post, TemplatesPath, crossOrg);
        crossResponse.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ReadMessageAsync(crossResponse)).Should().Be("That image does not belong to this organization's library.");

        var both = PersonaLibraryHttp.CreateBody($"b_{Guid.NewGuid():N}"[..20]);
        both["avatarLibraryId"] = AvatarLibraryWebApplicationFactory.CitizenId;
        both["avatarOrganizationMediaId"] = ownImage.Id.ToString();
        using var bothResponse = await SendJsonAsync(client, HttpMethod.Post, TemplatesPath, both);
        bothResponse.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ReadMessageAsync(bothResponse)).Should().Be(PersonaTemplateMessages.AvatarSourceConflict);

        var templateId = await world.SeedTemplateAsync(world.OrganizationId, $"p_{Guid.NewGuid():N}"[..20]);
        using var patchCross = await SendJsonAsync(
            client, HttpMethod.Patch, $"{TemplatesPath}/{templateId}", new { avatarOrganizationMediaId = foreignImage.Id.ToString() });
        patchCross.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ReadMessageAsync(patchCross)).Should().Be("That image does not belong to this organization's library.");
        (await world.ReadTemplateAsync(templateId))!.AvatarOrganizationMediaId.Should().BeNull("a refused patch writes nothing");

        await using var read = _fixture.CreateContext();
        (await read.PersonaTemplates.IgnoreQueryFilters().CountAsync(t => t.OrganizationId == world.OrganizationId))
            .Should().Be(1, "only the seeded template exists; every refused create wrote nothing");
    }

    [RequiresDockerFact]
    public async Task CreatePersonaFromTemplate_CopiesTheTemplateAvatar_IntoThatExercisesMedia()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var image = await SeedOrganizationImageAsync(_fixture, factory.Store, world.OrganizationId, AvatarImageBytes.Png(777));
        var libraryTemplate = await SeedTemplateWithAvatarAsync(world, AvatarLibraryWebApplicationFactory.AgencyId, null);
        var uploadTemplate = await SeedTemplateWithAvatarAsync(world, null, image.Id);
        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));

        foreach (var (templateId, expectedBytes) in new[]
        {
            (libraryTemplate, AvatarLibraryWebApplicationFactory.MarkBytes),
            (uploadTemplate, AvatarImageBytes.Png(777)),
        })
        {
            var handle = $"c_{Guid.NewGuid():N}"[..20];
            using var response = await SendJsonAsync(client, HttpMethod.Post, "/api/staff/personas", new
            {
                displayName = "From template",
                handle,
                personaType = "agency",
                templateId = templateId.ToString(),
            });
            response.StatusCode.Should().Be(HttpStatusCode.Created);

            await using var read = _fixture.CreateContext();
            var persona = await read.Personas.IgnoreQueryFilters().AsNoTracking()
                .SingleAsync(p => p.ExerciseId == world.ExerciseId && p.Handle == handle);
            persona.AvatarMediaId.Should().NotBeNull("the template's avatar is copied when the body names none");
            var asset = (await ExerciseMediaAsync(_fixture, world.ExerciseId)).Single(row => row.Id == persona.AvatarMediaId);
            asset.BlobName.Should().StartWith($"{world.ExerciseId:D}/", "the copy is an ordinary image of THIS exercise");
            factory.Store.Blobs[asset.BlobName].Bytes.Should().Equal(expectedBytes);
        }
    }

    [RequiresDockerFact]
    public async Task CreatePersonaFromTemplate_WhoseLibraryFileIsGone_CreatesThePersonaWithoutAnAvatar_AndWarns()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var templateId = await SeedTemplateWithAvatarAsync(world, "citizen/removed-from-the-folder", null);
        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Controller));

        var handle = $"g_{Guid.NewGuid():N}"[..20];
        using var response = await SendJsonAsync(client, HttpMethod.Post, "/api/staff/personas", new
        {
            displayName = "No avatar",
            handle,
            personaType = "citizen",
            templateId = templateId.ToString(),
        });

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        await using var read = _fixture.CreateContext();
        (await read.Personas.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.ExerciseId == world.ExerciseId && p.Handle == handle))
            .AvatarMediaId.Should().BeNull();
        (await ExerciseMediaAsync(_fixture, world.ExerciseId)).Should().BeEmpty();
        factory.Logs.Entries.Should().Contain(entry =>
            entry.Level == Microsoft.Extensions.Logging.LogLevel.Warning && entry.Message.Contains(templateId.ToString(), StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task CreatePersonaFromTemplate_WithATakenHandle_Is409_AndCopiesNoImage()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var templateId = await SeedTemplateWithAvatarAsync(world, AvatarLibraryWebApplicationFactory.CitizenId, null);
        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));
        var handle = $"h_{Guid.NewGuid():N}"[..20];

        using var first = await SendJsonAsync(client, HttpMethod.Post, "/api/staff/personas", new
        {
            displayName = "First",
            handle,
            personaType = "citizen",
        });
        first.StatusCode.Should().Be(HttpStatusCode.Created);

        using var taken = await SendJsonAsync(client, HttpMethod.Post, "/api/staff/personas", new
        {
            displayName = "Second",
            handle,
            personaType = "citizen",
            templateId = templateId.ToString(),
        });

        taken.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ExerciseMediaAsync(_fixture, world.ExerciseId)).Should().BeEmpty(
            "the handle pre-check refuses before the template avatar is copied, so no orphan image is written");
        factory.Store.Blobs.Keys.Should().NotContain(key => key.StartsWith($"{world.ExerciseId:D}/", StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task CreatePersonaFromTemplate_WithItsOwnAvatar_KeepsIt_AndCopiesNothing()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var templateId = await SeedTemplateWithAvatarAsync(world, AvatarLibraryWebApplicationFactory.CitizenId, null);
        var own = await SeedExerciseImageAsync(_fixture, factory.Store, world.ExerciseId, AvatarImageBytes.Png());
        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));

        var handle = $"o_{Guid.NewGuid():N}"[..20];
        using var response = await SendJsonAsync(client, HttpMethod.Post, "/api/staff/personas", new
        {
            displayName = "Own avatar",
            handle,
            personaType = "citizen",
            templateId = templateId.ToString(),
            avatarMediaId = own.ToString(),
        });

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        (await ExerciseMediaAsync(_fixture, world.ExerciseId)).Should().ContainSingle().Which.Id.Should().Be(own);
    }

    [RequiresDockerFact]
    public async Task SaveToLibrary_CopiesThePersonasAvatar_IntoTheOrganizationsMedia()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var avatarBytes = AvatarImageBytes.Png(640);
        var avatarId = await SeedExerciseImageAsync(_fixture, factory.Store, world.ExerciseId, avatarBytes);
        var personaId = Guid.NewGuid();
        var handle = $"s_{Guid.NewGuid():N}"[..20];
        await using (var seed = _fixture.CreateContext())
        {
            seed.Personas.Add(new Persona
            {
                Id = personaId,
                ExerciseId = world.ExerciseId,
                DisplayName = "Saved persona",
                Handle = handle,
                Kind = "human",
                PersonaType = "citizen",
                AudienceBand = "nano",
                AudienceMagnitude = 40,
                Castable = false,
                VoiceNotes = "Plain and calm.",
                AvatarMediaId = avatarId,
            });
            await seed.SaveChangesAsync();
        }

        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));
        using var response = await client.PostAsync(new Uri($"/api/staff/personas/{personaId}/save-to-library", UriKind.Relative), null);

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var avatar = (await ReadJsonAsync(response)).GetProperty("avatar");
        avatar.GetProperty("source").GetString().Should().Be("upload");
        var row = (await OrganizationMediaAsync(_fixture, world.OrganizationId)).Should().ContainSingle().Subject;
        avatar.GetProperty("mediaId").GetString().Should().Be(row.Id.ToString());
        row.BlobName.Should().StartWith($"org/{world.OrganizationId:D}/templates/");
        factory.Store.Blobs[row.BlobName].Bytes.Should().Equal(avatarBytes);

        await using var read = _fixture.CreateContext();
        var template = await read.PersonaTemplates.IgnoreQueryFilters().AsNoTracking()
            .SingleAsync(t => t.OrganizationId == world.OrganizationId && t.Handle == handle);
        template.AvatarOrganizationMediaId.Should().Be(row.Id);
        (await read.Personas.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.Id == personaId))
            .AvatarMediaId.Should().Be(avatarId, "the persona keeps its own exercise image");
    }

    [RequiresDockerFact]
    public async Task TemplateReadsAndWrites_WhenOrganizationSigningIsDown_Are2xx_WithTheUploadAvatarNull()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        using var client = factory.ClientFor(world.Host, await world.OrgAdminTokenAsync());
        var image = await SeedOrganizationImageAsync(_fixture, factory.Store, world.OrganizationId, AvatarImageBytes.Png());
        var uploadTemplate = await SeedTemplateWithAvatarAsync(world, null, image.Id);
        var libraryTemplate = await SeedTemplateWithAvatarAsync(world, AvatarLibraryWebApplicationFactory.CitizenId, null);
        factory.OrganizationSignerFault.Fault = new InvalidOperationException("user delegation key unavailable");

        using var listed = await client.GetAsync(new Uri(TemplatesPath, UriKind.Relative));
        listed.StatusCode.Should().Be(HttpStatusCode.OK, "a signing outage is no avatar, never a 500");
        var rows = (await ReadJsonAsync(listed)).EnumerateArray().ToList();
        rows.Single(t => t.GetProperty("id").GetString() == uploadTemplate.ToString())
            .GetProperty("avatar").ValueKind.Should().Be(JsonValueKind.Null, "the unsigned upload reads as no avatar");
        rows.Single(t => t.GetProperty("id").GetString() == libraryTemplate.ToString())
            .GetProperty("avatar").GetProperty("source").GetString().Should().Be("library", "library avatars need no signing");

        using var patched = await SendJsonAsync(client, HttpMethod.Patch, $"{TemplatesPath}/{uploadTemplate}", new { displayName = "Renamed" });
        patched.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadJsonAsync(patched)).GetProperty("avatar").ValueKind.Should().Be(JsonValueKind.Null);
        (await world.ReadTemplateAsync(uploadTemplate))!.AvatarOrganizationMediaId.Should().Be(image.Id, "the stored avatar is untouched");

        using var cloned = await client.PostAsync(new Uri($"{TemplatesPath}/{uploadTemplate}/clone", UriKind.Relative), null);
        cloned.StatusCode.Should().Be(HttpStatusCode.Created);
        factory.Logs.Entries.Should().Contain(entry => entry.Level == Microsoft.Extensions.Logging.LogLevel.Warning
            && entry.Message.Contains(world.OrganizationId.ToString(), StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task CreatePersonaFromTemplate_WhenTheBlobReadFaults_CreatesThePersonaWithoutAnAvatar()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var image = await SeedOrganizationImageAsync(_fixture, factory.Store, world.OrganizationId, AvatarImageBytes.Png());
        var templateId = await SeedTemplateWithAvatarAsync(world, null, image.Id);
        factory.Store.ReadFault = new IOException("blob service unavailable");
        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Controller));

        var handle = $"f_{Guid.NewGuid():N}"[..20];
        using var response = await SendJsonAsync(client, HttpMethod.Post, "/api/staff/personas", new
        {
            displayName = "Blob outage",
            handle,
            personaType = "citizen",
            templateId = templateId.ToString(),
        });

        response.StatusCode.Should().Be(HttpStatusCode.Created, "the avatar copy is best effort");
        await using var read = _fixture.CreateContext();
        (await read.Personas.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.ExerciseId == world.ExerciseId && p.Handle == handle))
            .AvatarMediaId.Should().BeNull();
        (await ExerciseMediaAsync(_fixture, world.ExerciseId)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task SaveToLibrary_WhenTheBlobReadFaults_SavesTheTemplateWithoutAnAvatar()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var avatarId = await SeedExerciseImageAsync(_fixture, factory.Store, world.ExerciseId, AvatarImageBytes.Png());
        var (personaId, _) = await SeedPersonaWithAvatarAsync(world, avatarId);
        factory.Store.ReadFault = new IOException("blob service unavailable");

        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));
        using var response = await client.PostAsync(new Uri($"/api/staff/personas/{personaId}/save-to-library", UriKind.Relative), null);

        response.StatusCode.Should().Be(HttpStatusCode.Created, "the avatar copy is best effort");
        (await ReadJsonAsync(response)).GetProperty("avatar").ValueKind.Should().Be(JsonValueKind.Null);
        (await OrganizationMediaAsync(_fixture, world.OrganizationId)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task SaveToLibrary_Twice_TheSecondIs409_AndLeavesNoOrphanImage()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var avatarId = await SeedExerciseImageAsync(_fixture, factory.Store, world.ExerciseId, AvatarImageBytes.Png(640));
        var (personaId, _) = await SeedPersonaWithAvatarAsync(world, avatarId);
        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));
        var path = new Uri($"/api/staff/personas/{personaId}/save-to-library", UriKind.Relative);

        using var first = await client.PostAsync(path, null);
        using var second = await client.PostAsync(path, null);

        first.StatusCode.Should().Be(HttpStatusCode.Created);
        second.StatusCode.Should().Be(HttpStatusCode.Conflict, "the handle is taken by the first save");
        (await OrganizationMediaAsync(_fixture, world.OrganizationId)).Should().ContainSingle(
            "the handle check runs before the avatar copy, so the refused save copies nothing");
        factory.Store.Blobs.Keys.Count(name => name.StartsWith($"org/{world.OrganizationId:D}/", StringComparison.Ordinal))
            .Should().Be(1);
    }

    private async Task<(Guid PersonaId, string Handle)> SeedPersonaWithAvatarAsync(PersonaLibraryWorld world, Guid avatarId)
    {
        var personaId = Guid.NewGuid();
        var handle = $"s_{Guid.NewGuid():N}"[..20];
        await using var seed = _fixture.CreateContext();
        seed.Personas.Add(new Persona
        {
            Id = personaId,
            ExerciseId = world.ExerciseId,
            DisplayName = "Saved persona",
            Handle = handle,
            Kind = "human",
            PersonaType = "citizen",
            AudienceBand = "nano",
            AudienceMagnitude = 40,
            Castable = false,
            VoiceNotes = "Plain and calm.",
            AvatarMediaId = avatarId,
        });
        await seed.SaveChangesAsync();
        return (personaId, handle);
    }

    private async Task<Guid> SeedTemplateWithAvatarAsync(PersonaLibraryWorld world, string? libraryId, Guid? organizationMediaId)
    {
        var id = await world.SeedTemplateAsync(world.OrganizationId, $"t_{Guid.NewGuid():N}"[..20]);
        await using var db = _fixture.CreateContextForOrganization(world.OrganizationId);
        var template = await db.PersonaTemplates.SingleAsync(t => t.Id == id);
        template.AvatarLibraryId = libraryId;
        template.AvatarOrganizationMediaId = organizationMediaId;
        await db.SaveChangesAsync();
        return id;
    }
}
