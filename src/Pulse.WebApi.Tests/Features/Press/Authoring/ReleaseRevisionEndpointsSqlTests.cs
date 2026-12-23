namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Press-room story 11 (#747) against the REAL <c>Program</c> pipeline and real SQL (Docker only):
/// <c>GET /api/press/releases/{id}/revisions/{number}</c> end to end. An org member reads the wording an update replaced,
/// with the reviser's display name; another exercise's author, a participant of the same exercise outside the org (the
/// public) and an unknown id get the same bare 404, which fails closed (XC-001); no session is 401.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ReleaseRevisionEndpointsSqlTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly ContentReadSeeder _seed;

    public ReleaseRevisionEndpointsSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task ARevisionRead_IsForOrgMembersOnly_AndAnotherExerciseIsTheSameBare404()
    {
        var a = await WorldAsync();
        var b = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(a.Host, a.AuthorToken);

        var created = await author.PostAsJsonAsync("/api/press/releases", new ReleaseWriteRequest
        {
            OrgPersonaId = a.Org.ToString(),
            Headline = "Shelters open at three county schools",
            BodyHtml = "<p>Fulton County has opened three shelters.</p>",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var draft = (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;
        var published = await author.PostAsJsonAsync(
            $"/api/press/releases/{draft.Id}/publish", new { confirmed = true, version = draft.Version });
        published.StatusCode.Should().Be(HttpStatusCode.OK);
        int version;
        using (var json = JsonDocument.Parse(await published.Content.ReadAsStringAsync()))
        {
            version = json.RootElement.GetProperty("release").GetProperty("version").GetInt32();
        }

        var revised = await author.PostAsJsonAsync($"/api/press/releases/{draft.Id}/revise", new
        {
            note = "Adds a fourth shelter.",
            fields = new ReleaseWriteRequest
            {
                OrgPersonaId = a.Org.ToString(), Headline = "Shelters open at four county schools",
                BodyHtml = "<p>Four shelters are open.</p>", Version = version,
            },
        });
        revised.StatusCode.Should().Be(HttpStatusCode.OK);
        int number;
        using (var json = JsonDocument.Parse(await revised.Content.ReadAsStringAsync()))
        {
            var entry = json.RootElement.GetProperty("release").GetProperty("revisions")[0];
            entry.GetProperty("revisedBy").GetProperty("displayName").GetString().Should().Be("Jordan Alvarez");
            number = entry.GetProperty("number").GetInt32();
        }

        var route = $"/api/press/releases/{draft.Id}/revisions/{number}";
        var read = await author.GetAsync(route);
        read.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await read.Content.ReadAsStringAsync();
        using (var json = JsonDocument.Parse(body))
        {
            json.RootElement.GetProperty("headline").GetString().Should().Be("Shelters open at three county schools");
            json.RootElement.GetProperty("note").GetString().Should().Be("Adds a fourth shelter.");
            json.RootElement.GetProperty("revisedBy").GetProperty("displayName").GetString().Should().Be("Jordan Alvarez");
        }

        body.Should().NotContain(a.AuthorHumanId, "the reviser is a display name, never the acting human id (XC-002)");

        using var otherExercise = factory.Client(b.Host, b.AuthorToken);
        using var publicReader = factory.Client(a.Host, a.PublicToken);
        foreach (var (client, path) in new[]
        {
            (otherExercise, route), (publicReader, route), (author, $"/api/press/releases/{Guid.NewGuid()}/revisions/{number}"),
            (author, $"/api/press/releases/{draft.Id}/revisions/999"),
        })
        {
            var response = await client.GetAsync(path);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
            (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare: nothing confirms the id exists");
        }

        using var anonymous = factory.Client(a.Host, null);
        (await anonymous.GetAsync(route)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        await using var raw = _fixture.CreateContext();
        (await raw.ContentItemRevisions.IgnoreQueryFilters().CountAsync(r => r.ContentItemId == Guid.Parse(draft.Id) && r.Visible))
            .Should().Be(1, "the 404 is the scope closing the door, not a missing row");
    }

    /// <summary>An exercise with press on, an org persona, its PIO author's session and a participant session outside the org.</summary>
    private async Task<PressWorld> WorldAsync()
    {
        var (exercise, _) = await _seed.ExerciseAsync();
        await _seed.OutletAsync(exercise.Id, ChannelVocabulary.Press, PressVocabulary.WireRoomSlug, name: "The Wire Room");

        var org = Guid.NewGuid();
        var humanId = $"human-{Guid.NewGuid():N}";
        var token = $"press-author-{Guid.NewGuid():N}";
        var publicToken = $"press-public-{Guid.NewGuid():N}";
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
            seed.Sessions.Add(TestSessions.NewSession(publicToken, exercise.Id));
            await seed.SaveChangesAsync();
        }

        return new PressWorld(exercise.Host, org, token, humanId, publicToken);
    }

    private sealed record PressWorld(string Host, Guid Org, string AuthorToken, string AuthorHumanId, string PublicToken);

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
