namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Press-room story 04 (#740) against the REAL <c>Program</c> pipeline and real SQL (Docker only): the authorization
/// matrix of the <c>/api/press</c> routes, the cross-exercise 404 that fails closed (XC-001), the 409 shape, the channel
/// gate, and create → autosave → delete end to end.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PressEndpointsSqlTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly ContentReadSeeder _seed;

    public PressEndpointsSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task TheAuthorizationMatrix_401_403_AndTheGrantedAuthor()
    {
        var world = await WorldAsync();
        var staff = await _seed.Moderation.SeedControllerSessionAsync(world.ExerciseId);
        var readOnly = await _seed.Moderation.SeedReadOnlySessionAsync(world.ExerciseId);
        using var factory = new PressApiFactory(_seed.ConnectionString);

        using (var anonymous = factory.Client(world.Host, null))
        {
            (await anonymous.GetAsync("/api/press/orgs")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        foreach (var (token, why) in new[] { (staff, "a staff session"), (readOnly, "a read-only session") })
        {
            using var client = factory.Client(world.Host, token);
            (await client.GetAsync("/api/press/orgs")).StatusCode.Should().Be(HttpStatusCode.Forbidden, why);
            (await client.PostAsJsonAsync("/api/press/releases", Write(world.Org))).StatusCode
                .Should().Be(HttpStatusCode.Forbidden, why);
        }

        using (var ungranted = factory.Client(world.Host, world.OutsiderToken))
        {
            (await ungranted.GetAsync("/api/press/orgs")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await ungranted.GetAsync("/api/press/releases")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await ungranted.PostAsJsonAsync("/api/press/releases", Write(world.Org))).StatusCode
                .Should().Be(HttpStatusCode.Forbidden);
        }

        using var author = factory.Client(world.Host, world.AuthorToken);
        using var orgs = JsonDocument.Parse(await (await author.GetAsync("/api/press/orgs")).Content.ReadAsStringAsync());
        orgs.RootElement.EnumerateArray().Select(o => o.GetProperty("personaId").GetString()).Should().Equal(world.Org.ToString());
    }

    [RequiresDockerFact]
    public async Task CreateAutosaveDelete_EndToEnd_WithThe409Shape()
    {
        var world = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);

        var created = await author.PostAsJsonAsync("/api/press/releases", Write(world.Org));
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var release = (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;

        var saved = await author.PutAsJsonAsync($"/api/press/releases/{release.Id}", Write(world.Org, "Edited", release.Version));
        saved.StatusCode.Should().Be(HttpStatusCode.OK);

        var stale = await author.PutAsJsonAsync($"/api/press/releases/{release.Id}", Write(world.Org, "Stale", release.Version));
        stale.StatusCode.Should().Be(HttpStatusCode.Conflict);
        using (var problem = JsonDocument.Parse(await stale.Content.ReadAsStringAsync()))
        {
            problem.RootElement.GetProperty("item").GetProperty("headline").GetString().Should().Be("Edited");
            problem.RootElement.GetProperty("errors").GetArrayLength().Should().BeGreaterThan(0);
        }

        (await author.DeleteAsync($"/api/press/releases/{release.Id}")).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await author.GetAsync($"/api/press/releases/{release.Id}")).StatusCode.Should().Be(HttpStatusCode.NotFound);

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated))
            .Should().Be(1, "one press_draft_created, committed with the draft");
    }

    [RequiresDockerFact]
    public async Task AnotherExercisesRelease_IsTheSame404_AsAnUnknownId()
    {
        var a = await WorldAsync();
        var b = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var authorA = factory.Client(a.Host, a.AuthorToken);
        var release = (await (await authorA.PostAsJsonAsync("/api/press/releases", Write(a.Org))).Content
            .ReadFromJsonAsync<ReleaseAuthorDto>())!;

        using var authorB = factory.Client(b.Host, b.AuthorToken);
        var crossGet = await authorB.GetAsync($"/api/press/releases/{release.Id}");
        var crossPut = await authorB.PutAsJsonAsync($"/api/press/releases/{release.Id}", Write(b.Org, "Hijack", release.Version));
        var crossDelete = await authorB.DeleteAsync($"/api/press/releases/{release.Id}");
        var unknown = await authorB.GetAsync($"/api/press/releases/{Guid.NewGuid()}");
        using var listB = JsonDocument.Parse(await (await authorB.GetAsync("/api/press/releases")).Content.ReadAsStringAsync());

        foreach (var response in new[] { crossGet, crossPut, crossDelete, unknown })
        {
            response.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare: nothing confirms the id exists");
        }

        listB.RootElement.GetArrayLength().Should().Be(0, "exercise B's list never carries exercise A's release");

        await using var raw = _fixture.CreateContext();
        var row = await raw.ContentItems.IgnoreQueryFilters().SingleAsync(i => i.Id == Guid.Parse(release.Id));
        row.Headline.Should().NotBe("Hijack", "the zero is the filter closing the door, and the row is untouched");
        row.DeletedAt.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task APressDisabledExercise_IsTheBare404()
    {
        var world = await WorldAsync();
        await _seed.SetEnabledChannelsAsync(world.ExerciseId, "social,news");
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);

        (await author.GetAsync("/api/press/orgs")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await author.PostAsJsonAsync("/api/press/releases", Write(world.Org))).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [RequiresDockerFact]
    public async Task ACreateWithAnInvalidOrForeignDocument_LeavesNoReleaseAndNoTelemetry()
    {
        var world = await WorldAsync();
        var foreignPdf = ChannelRows.MediaAsset(world.ExerciseId);
        foreignPdf.Kind = MediaKinds.Document;
        foreignPdf.ContentType = "application/pdf";
        foreignPdf.OriginalFileName = "someone-elses.pdf";
        foreignPdf.UploadedByHumanId = $"human-{Guid.NewGuid():N}";
        await using (var seed = _fixture.CreateContext())
        {
            seed.MediaAssets.Add(foreignPdf);
            await seed.SaveChangesAsync();
        }

        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);

        foreach (var documentMediaId in new[] { "not-an-id", Guid.NewGuid().ToString(), foreignPdf.Id.ToString() })
        {
            var response = await author.PostAsJsonAsync("/api/press/releases", Write(world.Org) with { DocumentMediaId = documentMediaId });
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, documentMediaId);
        }

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        (await read.ContentItems.IgnoreQueryFilters().CountAsync(i => i.ExerciseId == world.ExerciseId))
            .Should().Be(0, "a refused attach leaves no draft behind");
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated))
            .Should().Be(0, "and no press_draft_created");
    }

    [RequiresDockerFact]
    public async Task AStaffSession_OnAPressDisabledExercise_Is403_TheSessionFilterRunsFirst()
    {
        var world = await WorldAsync();
        await _seed.SetEnabledChannelsAsync(world.ExerciseId, "social,news");
        var staff = await _seed.Moderation.SeedControllerSessionAsync(world.ExerciseId);
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, staff);

        (await client.GetAsync("/api/press/orgs")).StatusCode.Should().Be(
            HttpStatusCode.Forbidden, "a staff session never reaches the channel gate on a participant route");
        (await client.PostAsJsonAsync("/api/press/releases", Write(world.Org))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [RequiresDockerFact]
    public async Task AParticipantSessionOfExerciseA_OnExerciseBsHost_Is403()
    {
        var a = await WorldAsync();
        var b = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var client = factory.Client(b.Host, a.AuthorToken);

        (await client.GetAsync("/api/press/orgs")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await client.GetAsync("/api/press/releases")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await client.PostAsJsonAsync("/api/press/releases", Write(b.Org))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    private static ReleaseWriteRequest Write(Guid org, string headline = "Shelters open at three county schools", int version = 0) => new()
    {
        OrgPersonaId = org.ToString(),
        Headline = headline,
        BodyHtml = "<p>Fulton County has opened three shelters.</p>",
        Dateline = "FULTON COUNTY, Ga. —",
        Version = version,
    };

    /// <summary>An exercise with press on, The Wire Room, an org persona, its PIO author's session, and an outsider's.</summary>
    private async Task<PressWorld> WorldAsync()
    {
        var (exercise, outsiderToken) = await _seed.ExerciseAsync();
        await _seed.OutletAsync(exercise.Id, ChannelVocabulary.Press, PressVocabulary.WireRoomSlug, name: "The Wire Room");

        var org = Guid.NewGuid();
        var humanId = $"human-{Guid.NewGuid():N}";
        var token = $"press-author-{Guid.NewGuid():N}";
        var enrollment = new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = exercise.Id,
            Role = EnrollmentRoles.Pio,
            PersonaId = org,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        var session = TestSessions.NewSession(token, exercise.Id, org);
        session.ActingHumanId = humanId;

        await using (var seed = _fixture.CreateContext())
        {
            seed.Personas.Add(new Persona
            {
                Id = org,
                ExerciseId = exercise.Id,
                DisplayName = "Fulton County EM",
                Handle = $"fultonem{org:N}"[..20],
                Kind = "org",
            });
            seed.Enrollments.Add(enrollment);
            seed.Accounts.Add(new Account
            {
                Id = Guid.NewGuid(),
                ExerciseId = exercise.Id,
                Username = $"pio-{Guid.NewGuid():N}"[..20],
                DisplayName = "Jordan Alvarez",
                EnrollmentId = enrollment.Id,
                ActingHumanId = humanId,
                CreatedAt = DateTimeOffset.UtcNow,
            });
            seed.Sessions.Add(session);
            await seed.SaveChangesAsync();
        }

        return new PressWorld(exercise.Id, exercise.Host, org, token, outsiderToken);
    }

    private sealed record PressWorld(Guid ExerciseId, string Host, Guid Org, string AuthorToken, string OutsiderToken);

    /// <summary>The REAL <c>Program</c> host over the fixture database; nothing doubled.</summary>
    private sealed class PressApiFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

        public PressApiFactory(string connectionString) =>
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, connectionString);

        public HttpClient Client(string host, string? token)
        {
            var client = CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{host}") });
            if (token is not null)
            {
                client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }

            return client;
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }
}
