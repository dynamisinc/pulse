namespace Pulse.WebApi.Tests.Features.Press.Publishing;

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
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Press-room story 05 (#741) against the REAL <c>Program</c> pipeline and real SQL (Docker only): publish and the
/// confirmation 400 end to end with exactly one <c>press_release</c> committed (and no <c>content_published</c>), embargo
/// and cancel with their events, the cross-exercise 404 that fails closed on every verb (XC-001), the channel gate, and no
/// staff field on any response (XC-002).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ReleasePublishEndpointsSqlTests
{
    private const string FarFuture = "2099-01-01T00:00:00Z";

    private static readonly string[] StaffFieldNames =
    [
        "origin", "actingHumanId", "injectId", "createdWallClock", "publishedWallClock", "exerciseId", "featuredRank",
        "background", "publishOptions", "lastError", "pairedPostId",
    ];

    private readonly MsSqlContainerFixture _fixture;
    private readonly ContentReadSeeder _seed;

    public ReleasePublishEndpointsSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task Publish_NeedsConfirmation_ThenCommitsOnePressRelease_AndNoContentPublished()
    {
        var world = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);
        var release = await CreateAsync(author, world.Org);

        var unconfirmed = await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/publish", new { version = release.Version });
        unconfirmed.StatusCode.Should().Be(HttpStatusCode.BadRequest, "confirmation is a server contract (D4-002)");

        var published = await author.PostAsJsonAsync(
            $"/api/press/releases/{release.Id}/publish", new { confirmed = true, version = release.Version });
        published.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await published.Content.ReadAsStringAsync();
        using (var json = JsonDocument.Parse(body))
        {
            json.RootElement.GetProperty("release").GetProperty("state").GetString().Should().Be(PressVocabulary.StatePublished);
            json.RootElement.GetProperty("release").GetProperty("permalink").GetString().Should().StartWith("/press/");
            json.RootElement.GetProperty("pairedPost").GetProperty("status").GetString().Should().Be("none");
        }

        AssertNoStaffFields(body);

        var again = await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/publish", new { confirmed = true, version = release.Version });
        again.StatusCode.Should().Be(HttpStatusCode.Conflict);
        AssertNoStaffFields(await again.Content.ReadAsStringAsync());

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var target = release.Id;
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ContentTelemetry.PressRelease && e.Target!.EntityId == target))
            .Should().Be(1, "exactly one press_release per publish");
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished && e.Target!.EntityId == target))
            .Should().Be(0, "never also content_published");
    }

    [RequiresDockerFact]
    public async Task ScheduleThenUnschedule_EndToEnd_WithOneEventEach()
    {
        var world = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);
        var release = await CreateAsync(author, world.Org);

        var scheduled = await author.PostAsJsonAsync(
            $"/api/press/releases/{release.Id}/schedule",
            new { confirmed = true, version = release.Version, scenarioTime = FarFuture, crossPost = new { text = (string?)null } });
        scheduled.StatusCode.Should().Be(HttpStatusCode.OK);
        int version;
        using (var json = JsonDocument.Parse(await scheduled.Content.ReadAsStringAsync()))
        {
            json.RootElement.GetProperty("release").GetProperty("state").GetString().Should().Be(PressVocabulary.StateScheduled);
            json.RootElement.GetProperty("pairedPost").GetProperty("status").GetString().Should().Be("scheduled");
            version = json.RootElement.GetProperty("release").GetProperty("version").GetInt32();
        }

        var cancelled = await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/unschedule", new { confirmed = true, version });
        cancelled.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var json = JsonDocument.Parse(await cancelled.Content.ReadAsStringAsync()))
        {
            json.RootElement.GetProperty("release").GetProperty("state").GetString().Should().Be(PressVocabulary.StateDraft);
            json.RootElement.GetProperty("approversNotified").GetInt32().Should().Be(0);
        }

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var target = release.Id;
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoSet && e.Target!.EntityId == target))
            .Should().Be(1);
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoCancelled && e.Target!.EntityId == target))
            .Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task AnotherExercisesRelease_IsTheSame404_OnEveryVerb_AndTheRowIsUntouched()
    {
        var a = await WorldAsync();
        var b = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var authorA = factory.Client(a.Host, a.AuthorToken);
        var release = await CreateAsync(authorA, a.Org);

        using var authorB = factory.Client(b.Host, b.AuthorToken);
        foreach (var verb in new[] { "publish", "schedule", "unschedule", "revise", "crosspost-preview" })
        {
            var cross = await authorB.PostAsJsonAsync(
                $"/api/press/releases/{release.Id}/{verb}",
                new { confirmed = true, version = release.Version, scenarioTime = FarFuture });
            var unknown = await authorB.PostAsJsonAsync(
                $"/api/press/releases/{Guid.NewGuid()}/{verb}",
                new { confirmed = true, version = release.Version, scenarioTime = FarFuture });
            foreach (var response in new[] { cross, unknown })
            {
                response.StatusCode.Should().Be(HttpStatusCode.NotFound, verb);
                (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare: nothing confirms the id exists");
            }
        }

        await using var raw = _fixture.CreateContext();
        var row = await raw.ContentItems.IgnoreQueryFilters().SingleAsync(i => i.Id == Guid.Parse(release.Id));
        row.Status.Should().Be(ChannelVocabulary.StatusDraft, "the zero is the filter closing the door, and the row is untouched");
        row.Version.Should().Be(release.Version);
    }

    [RequiresDockerFact]
    public async Task APressDisabledExercise_IsTheBare404_OnThePublishVerbs()
    {
        var world = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);
        var release = await CreateAsync(author, world.Org);
        await _seed.SetEnabledChannelsAsync(world.ExerciseId, "social,news");

        (await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/publish", new { confirmed = true, version = release.Version }))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/crosspost-preview", new { }))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    private static void AssertNoStaffFields(string json)
    {
        foreach (var field in StaffFieldNames)
        {
            json.Should().NotContain($"\"{field}\"", "XC-002: an author response never carries a staff field");
        }
    }

    private static async Task<ReleaseAuthorDto> CreateAsync(HttpClient author, Guid org)
    {
        var created = await author.PostAsJsonAsync("/api/press/releases", new ReleaseWriteRequest
        {
            OrgPersonaId = org.ToString(),
            Headline = "Shelters open at three county schools",
            BodyHtml = "<p>Fulton County has opened three shelters.</p>",
            Dateline = "FULTON COUNTY, Ga. —",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;
    }

    /// <summary>An exercise with press on, The Wire Room, an org persona and its PIO author's session.</summary>
    private async Task<PressWorld> WorldAsync()
    {
        var (exercise, _) = await _seed.ExerciseAsync();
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

        return new PressWorld(exercise.Id, exercise.Host, org, token);
    }

    private sealed record PressWorld(Guid ExerciseId, string Host, Guid Org, string AuthorToken);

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
