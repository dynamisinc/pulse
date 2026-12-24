namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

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
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Press-room story 12 (#748), AC "Isolation and role (XC-001)" and AC "Capture disclosure", against the REAL <c>Program</c>
/// pipeline and real SQL (Docker only): the evaluation routes admit an evaluator or a controller of the exercise; a planner, a
/// participant (PIO) and a read-only session get 403 and an anonymous caller 401; another exercise's release id is the bare
/// 404 on every evaluation route and never listed; the disclosure is served to the composer's participant session only; and
/// a held publish (story 06's approval gate) comes back in the list as a requested approval with its id and latency.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PressEvaluationEndpointsSqlTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly ContentReadSeeder _seed;

    public PressEvaluationEndpointsSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task TheEvaluationRoutes_AdmitEvaluatorsAndControllers_AndRefuseEveryoneElse()
    {
        var world = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        var releaseId = await PublishedReleaseAsync(factory, world);
        var routes = new[]
        {
            PressEvaluationEndpoints.ReleasesRoute,
            $"/api/press/evaluation/releases/{releaseId}",
            $"/api/press/evaluation/releases/{releaseId}/revisions/1",
        };

        foreach (var role in new[] { EnrollmentRoles.Evaluator, EnrollmentRoles.Controller })
        {
            using var staff = factory.Client(world.Host, await _seed.Moderation.SeedStaffSessionAsync(world.ExerciseId, [(world.ExerciseId, role)]));
            foreach (var route in routes)
            {
                (await staff.GetAsync(route)).StatusCode.Should().Be(HttpStatusCode.OK, $"an assigned {role} reads {route}");
            }
        }

        var refused = new (string Who, string? Token, HttpStatusCode Status)[]
        {
            ("planner", await _seed.Moderation.SeedStaffSessionAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Planner)]), HttpStatusCode.Forbidden),
            ("an evaluator of another exercise", await OtherExerciseStaffAsync(world), HttpStatusCode.Forbidden),
            ("the PIO (participant)", world.AuthorToken, HttpStatusCode.Forbidden),
            ("a read-only session", await _seed.Moderation.SeedReadOnlySessionAsync(world.ExerciseId), HttpStatusCode.Forbidden),
            ("anonymous", null, HttpStatusCode.Unauthorized),
        };
        foreach (var (who, token, status) in refused)
        {
            using var client = factory.Client(world.Host, token);
            foreach (var route in routes)
            {
                var response = await client.GetAsync(route);
                response.StatusCode.Should().Be(status, $"{who} on {route}");
                (await response.Content.ReadAsStringAsync()).Should().NotContain(releaseId, "a refusal discloses nothing");
            }
        }
    }

    [RequiresDockerFact]
    public async Task TheList_IsTheStaffReadModel_InBothClocks_ForThisExerciseOnly()
    {
        var a = await WorldAsync();
        var b = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        var releaseA = await PublishedReleaseAsync(factory, a);
        var releaseB = await PublishedReleaseAsync(factory, b);

        using var evaluatorA = factory.Client(a.Host, await _seed.Moderation.SeedStaffSessionAsync(a.ExerciseId, [(a.ExerciseId, EnrollmentRoles.Evaluator)]));
        var body = await evaluatorA.GetStringAsync(PressEvaluationEndpoints.ReleasesRoute);
        using var json = JsonDocument.Parse(body);
        var releases = json.RootElement.GetProperty("releases").EnumerateArray().ToList();

        releases.Select(r => r.GetProperty("releaseId").GetString()).Should().Equal([releaseA], "exercise A's evaluator sees only A's releases");
        body.Should().NotContain(releaseB);
        var release = releases.Single();
        release.GetProperty("firstDraft").GetProperty("scenarioTime").GetString().Should().NotBeNullOrEmpty();
        release.GetProperty("firstDraft").GetProperty("wallClock").GetString().Should().NotBeNullOrEmpty("staff DTO: wall + scenario");
        release.GetProperty("published").GetProperty("wallClock").GetString().Should().NotBeNullOrEmpty();
        release.GetProperty("views").GetProperty("level").GetString().Should().Be("session");
        release.GetProperty("joinKeys").GetProperty("releaseId").GetString().Should().Be(releaseA);
        json.RootElement.GetProperty("approvalsAvailable").GetBoolean().Should().BeTrue("the reader reads story 06's approval events");
        release.GetProperty("approvals").GetArrayLength().Should().Be(0, "this release was never sent for approval");
        body.Should().NotContain("http://").And.NotContain("https://");
    }

    [RequiresDockerFact]
    public async Task AHeldPublish_ComesBackAsARequestedApproval_WithItsIdAndLatency()
    {
        var world = await WorldAsync();
        await RouteApprovalsAsync(world);
        using var factory = new PressApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);
        var created = await author.PostAsJsonAsync("/api/press/releases", new ReleaseWriteRequest
        {
            OrgPersonaId = world.Org.ToString(),
            Headline = "Shelters open at three county schools",
            BodyHtml = "<p>Fulton County has opened three shelters.</p>",
            Dateline = "FULTON COUNTY, Ga. —",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var release = (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;

        var held = await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/publish", new { confirmed = true, version = release.Version });
        held.StatusCode.Should().Be(HttpStatusCode.Accepted, "approval is on: the publish is held and the request recorded");
        string approvalId;
        using (var heldJson = JsonDocument.Parse(await held.Content.ReadAsStringAsync()))
        {
            approvalId = heldJson.RootElement.GetProperty("approvalId").GetString()!;
        }

        using var evaluator = factory.Client(world.Host, await _seed.Moderation.SeedStaffSessionAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)]));
        using var json = JsonDocument.Parse(await evaluator.GetStringAsync(PressEvaluationEndpoints.ReleasesRoute));
        var approvals = json.RootElement.GetProperty("releases").EnumerateArray()
            .Single(r => r.GetProperty("releaseId").GetString() == release.Id)
            .GetProperty("approvals").EnumerateArray().ToList();
        var request = approvals.Should().ContainSingle("one request, no decision yet").Subject;
        request.GetProperty("kind").GetString().Should().Be(ReleaseAuditKinds.ApprovalRequested);
        request.GetProperty("approvalId").GetString().Should().Be(approvalId);
        request.GetProperty("latencySec").GetDouble().Should().Be(0, "a request's latency is 0");
    }

    [RequiresDockerFact]
    public async Task AnotherExercisesReleaseId_IsTheBare404_OnEveryEvaluationRoute()
    {
        var a = await WorldAsync();
        var b = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);
        var releaseA = await PublishedReleaseAsync(factory, a);

        using var evaluatorB = factory.Client(b.Host, await _seed.Moderation.SeedStaffSessionAsync(b.ExerciseId, [(b.ExerciseId, EnrollmentRoles.Evaluator)]));
        foreach (var route in new[]
        {
            $"/api/press/evaluation/releases/{releaseA}",
            $"/api/press/evaluation/releases/{releaseA}/revisions/1",
            $"/api/press/evaluation/releases/{Guid.NewGuid()}",
            $"/api/press/evaluation/releases/{releaseA}/revisions/not-a-number",
        })
        {
            var response = await evaluatorB.GetAsync(route);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, route);
            (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare: nothing confirms the id exists");
        }

        using var json = JsonDocument.Parse(await evaluatorB.GetStringAsync(PressEvaluationEndpoints.ReleasesRoute));
        json.RootElement.GetProperty("releases").GetArrayLength().Should().Be(0, "B has no releases, and A's are invisible");
    }

    [RequiresDockerFact]
    public async Task TheDisclosure_IsServedToTheComposersParticipantSession_WithTheDefaultText()
    {
        var world = await WorldAsync();
        using var factory = new PressApiFactory(_seed.ConnectionString);

        using var author = factory.Client(world.Host, world.AuthorToken);
        var response = await author.GetAsync(PressEvaluationEndpoints.DisclosureRoute);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync()))
        {
            json.RootElement.GetProperty("text").GetString().Should().Be(PressDisclosure.DefaultText);
        }

        using var staff = factory.Client(world.Host, await _seed.Moderation.SeedStaffSessionAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)]));
        (await staff.GetAsync(PressEvaluationEndpoints.DisclosureRoute)).StatusCode.Should().Be(
            HttpStatusCode.Forbidden, "the composer route is a participant press route");

        await _seed.SetEnabledChannelsAsync(world.ExerciseId, "social,news");
        (await author.GetAsync(PressEvaluationEndpoints.DisclosureRoute)).StatusCode.Should().Be(
            HttpStatusCode.NotFound, "press off: the bare 404 like every press participant route");
    }

    private async Task<string> OtherExerciseStaffAsync(PressWorld world)
    {
        var (other, _) = await _seed.ExerciseAsync();
        return await _seed.Moderation.SeedStaffSessionAsync(world.ExerciseId, [(other.Id, EnrollmentRoles.Evaluator)]);
    }

    private static async Task<string> PublishedReleaseAsync(PressApiFactory factory, PressWorld world)
    {
        using var author = factory.Client(world.Host, world.AuthorToken);
        var created = await author.PostAsJsonAsync("/api/press/releases", new ReleaseWriteRequest
        {
            OrgPersonaId = world.Org.ToString(),
            Headline = "Shelters open at three county schools",
            BodyHtml = "<p>Fulton County has opened three shelters.</p>",
            Dateline = "FULTON COUNTY, Ga. —",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var release = (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;

        var edited = await author.PutAsJsonAsync($"/api/press/releases/{release.Id}", new ReleaseWriteRequest
        {
            OrgPersonaId = world.Org.ToString(),
            Headline = "Shelters open at three county schools",
            BodyHtml = "<p>Fulton County has opened three shelters. More may open.</p>",
            Dateline = "FULTON COUNTY, Ga. —",
            Version = release.Version,
        });
        edited.StatusCode.Should().Be(HttpStatusCode.OK);
        var version = (await edited.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!.Version;

        (await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/publish", new { confirmed = true, version }))
            .StatusCode.Should().Be(HttpStatusCode.OK);
        return release.Id;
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

    /// <summary>Turns approval on for every org, routed to a County Counsel persona played by an enrolled approver.</summary>
    private async Task RouteApprovalsAsync(PressWorld world)
    {
        var counsel = Guid.NewGuid();
        var humanId = $"human-{Guid.NewGuid():N}";
        var enrollment = new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            Role = EnrollmentRoles.Participant,
            PersonaId = counsel,
            CreatedAt = DateTimeOffset.UtcNow,
        };

        await using var seed = _fixture.CreateContext();
        seed.Personas.Add(new Persona
        {
            Id = counsel,
            ExerciseId = world.ExerciseId,
            DisplayName = "County Counsel",
            Handle = $"counsel{counsel:N}"[..20],
            Kind = "org",
        });
        seed.Enrollments.Add(enrollment);
        seed.Accounts.Add(new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            Username = $"apr-{Guid.NewGuid():N}"[..20],
            DisplayName = "Riley Chen",
            EnrollmentId = enrollment.Id,
            ActingHumanId = humanId,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        seed.PressApprovalSettings.Add(new PressApprovalSettings
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            Enabled = true,
            DefaultApproverPersonaId = counsel,
            OrgOverridesJson = "[]",
            Version = 1,
            CreatedWallClock = DateTimeOffset.UtcNow,
            UpdatedWallClock = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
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
