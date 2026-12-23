namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Press-room story 06 (#742) over the real pipeline and SQL Server (Docker): hold, inbox, approve, the participant/staff
/// route gates and the cross-exercise 404 (COR-001).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PressApprovalEndpointsSqlTests
{
    private static readonly string[] StaffFieldNames =
    [
        "origin", "actingHumanId", "injectId", "wallClock", "requestedWallClock", "actorKind", "exerciseId", "lastError", "gateNote",
    ];

    private readonly MsSqlContainerFixture _fixture;
    private readonly ContentReadSeeder _seed;

    public PressApprovalEndpointsSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task HoldThenApprove_EndToEnd()
    {
        var world = await WorldAsync();
        using var factory = new ApprovalApiFactory(_seed.ConnectionString);
        using var author = factory.Client(world.Host, world.AuthorToken);
        using var approver = factory.Client(world.Host, world.ApproverToken);
        var (releaseId, version) = await CreateAsync(author, world.Org);

        var held = await author.PostAsJsonAsync($"/api/press/releases/{releaseId}/publish", new { confirmed = true, version });
        held.StatusCode.Should().Be(HttpStatusCode.Accepted);
        string approvalId;
        using (var json = JsonDocument.Parse(await held.Content.ReadAsStringAsync()))
        {
            approvalId = json.RootElement.GetProperty("approvalId").GetString()!;
            json.RootElement.GetProperty("release").GetProperty("state").GetString().Should().Be(PressVocabulary.StatePendingApproval);
            json.RootElement.GetProperty("release").GetProperty("version").GetInt32().Should().Be(version, "a hold never bumps the version");
        }

        var inbox = await approver.GetStringAsync("/api/press/approvals");
        inbox.Should().Contain(approvalId);
        AssertNoStaffFields(inbox);
        (await author.GetAsync($"/api/press/approvals/{releaseId}")).StatusCode.Should().Be(HttpStatusCode.NotFound, "the author is not routed");

        var approved = await approver.PostAsJsonAsync($"/api/press/approvals/{releaseId}/approve", new { confirmed = true, version, approvalId });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await approved.Content.ReadAsStringAsync();
        AssertNoStaffFields(body);
        using (var json = JsonDocument.Parse(body))
        {
            json.RootElement.GetProperty("releaseState").GetString().Should().Be(PressVocabulary.StatePublished);
        }

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var target = releaseId.ToString();
        (await read.PressReleaseEvents.CountAsync(e => e.ContentItemId == releaseId)).Should().Be(2);
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved && e.Target!.EntityId == target))
            .Should().Be(1);
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ContentTelemetry.PressRelease && e.Target!.EntityId == target))
            .Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task AReturnLandingInsideAnInFlightApprove_OnSqlServer_LeavesOneDecision_AndNothingPublished()
    {
        var world = await WorldAsync();
        var hook = new InterleaveHook();
        using var factory = new ApprovalApiFactory(_seed.ConnectionString, hook);
        using var author = factory.Client(world.Host, world.AuthorToken);
        using var approver = factory.Client(world.Host, world.ApproverToken);
        using var returner = factory.Client(world.Host, world.ApproverToken);
        var (releaseId, version) = await CreateAsync(author, world.Org);
        var approvalId = await HeldAsync(author, releaseId, version);

        // Armed only now: the approve's clock read (after its trail read, before its save) runs a return to completion.
        hook.Action = async () =>
            (await returner.PostAsJsonAsync($"/api/press/approvals/{releaseId}/return", new { note = "Fix the phone number.", version, approvalId }))
                .StatusCode.Should().Be(HttpStatusCode.OK);
        var approved = await approver.PostAsJsonAsync($"/api/press/approvals/{releaseId}/approve", new { confirmed = true, version, approvalId });

        approved.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var kinds = await read.PressReleaseEvents.Where(e => e.ContentItemId == releaseId).OrderBy(e => e.Sequence).Select(e => e.Kind).ToListAsync();
        kinds.Should().Equal("approval_requested", "returned");
        (await read.ContentItems.SingleAsync(i => i.Id == releaseId)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        var target = releaseId.ToString();
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ContentTelemetry.PressRelease && e.Target!.EntityId == target)).Should().Be(0);
    }

    // ---- re-review S-1 / S-2 / S-6: a slot taken AFTER the pre-save check collides on the unique index ----

    [RequiresDockerFact]
    public async Task AnApproveWhoseSlotIsTakenAfterThePreSaveCheck_OnSqlServer_CollidesOnTheIndex_AndRollsBack()
    {
        var world = await WorldAsync();
        var thief = new SlotThief();
        using var factory = new ApprovalApiFactory(_seed.ConnectionString, thief: thief);
        using var author = factory.Client(world.Host, world.AuthorToken);
        using var approver = factory.Client(world.Host, world.ApproverToken);
        var (releaseId, version) = await CreateAsync(author, world.Org);
        var approvalId = await HeldAsync(author, releaseId, version);

        // A return commits at the approve's slot between its SlotTakenAsync check and its insert (another connection).
        thief.Steal = (_, staged) => CompeteAsync(staged, PressApprovalVocabulary.KindReturned);
        thief.Kind = PressApprovalVocabulary.KindApproved;
        var approved = await approver.PostAsJsonAsync($"/api/press/approvals/{releaseId}/approve", new { confirmed = true, version, approvalId });

        thief.Fired.Should().Be(1, "the interleave ran inside the approve's save");
        approved.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ErrorsAsync(approved)).Should().Equal(PressApprovalService.NotPendingMessage);
        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var kinds = await read.PressReleaseEvents.Where(e => e.ContentItemId == releaseId).OrderBy(e => e.Sequence).Select(e => e.Kind).ToListAsync();
        kinds.Should().Equal("approval_requested", "returned");
        (await read.ContentItems.SingleAsync(i => i.Id == releaseId)).Status.Should().Be(ChannelVocabulary.StatusDraft);
        var target = releaseId.ToString();
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ChannelTelemetryEventTypes.PressApprovalApproved && e.Target!.EntityId == target))
            .Should().Be(0, "the decision's event rolled back with its row");
        (await read.TelemetryEvents.CountAsync(e => e.EventType == ContentTelemetry.PressRelease && e.Target!.EntityId == target)).Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task ASettingsSaveWhoseClosingRowCollidesWithADecision_OnSqlServer_Is409_WithItsOwnMessage_AndChangesNothing()
    {
        var world = await WorldAsync();
        var thief = new SlotThief();
        using var factory = new ApprovalApiFactory(_seed.ConnectionString, thief: thief);
        using var author = factory.Client(world.Host, world.AuthorToken);
        var (releaseId, version) = await CreateAsync(author, world.Org);
        await HeldAsync(author, releaseId, version);

        // Switching approval off closes the open request; a return lands in that closing row's slot first.
        thief.Steal = (_, staged) => CompeteAsync(staged, PressApprovalVocabulary.KindReturned);
        thief.Kind = PressApprovalVocabulary.KindClosed;
        PressSettingsResult saved;
        using (var scope = factory.Services.CreateScope())
        {
            ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = world.ExerciseId;
            saved = await scope.ServiceProvider.GetRequiredService<PressApprovalSettingsService>().UpdateAsync(
                Guid.NewGuid(),
                new PressApprovalSettingsWriteRequest
                {
                    Enabled = false,
                    DefaultApprover = new PressApproverRouteDto { PersonaId = world.Counsel.ToString() },
                    Version = 1,
                });
        }

        thief.Fired.Should().Be(1);
        saved.Outcome.Should().Be(PressSettingsOutcome.Conflict);
        saved.Errors.Should().Equal(PressApprovalSettingsService.DecisionCollisionMessage);
        saved.Errors.Should().NotContain(PressApprovalSettingsService.StaleVersionMessage, "nobody else changed the settings");
        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var settings = await read.PressApprovalSettings.SingleAsync();
        settings.Version.Should().Be(1, "the save rolled back");
        settings.Enabled.Should().BeTrue();
        var kinds = await read.PressReleaseEvents.Where(e => e.ContentItemId == releaseId).OrderBy(e => e.Sequence).Select(e => e.Kind).ToListAsync();
        kinds.Should().Equal("approval_requested", "returned");
    }

    [RequiresDockerFact]
    public async Task AnUnscheduleWhoseAuditRowCollides_OnSqlServer_Is409_NotA500_AndTheReleaseStaysScheduled()
    {
        var world = await WorldAsync();
        var thief = new SlotThief();
        using var factory = new ApprovalApiFactory(_seed.ConnectionString, thief: thief);
        using var author = factory.Client(world.Host, world.AuthorToken);
        using var approver = factory.Client(world.Host, world.ApproverToken);
        var (releaseId, version) = await CreateAsync(author, world.Org);
        var schedule = await author.PostAsJsonAsync(
            $"/api/press/releases/{releaseId}/schedule", new { confirmed = true, version, scenarioTime = "2099-01-01T00:00:00Z" });
        schedule.StatusCode.Should().Be(HttpStatusCode.Accepted);
        var approvalId = await ApprovalIdOfAsync(schedule);
        (await approver.PostAsJsonAsync($"/api/press/approvals/{releaseId}/approve", new { confirmed = true, version, approvalId }))
            .StatusCode.Should().Be(HttpStatusCode.OK);
        int scheduledVersion;
        await using (var check = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId }))
        {
            var item = await check.ContentItems.SingleAsync(i => i.Id == releaseId);
            item.Status.Should().Be(ChannelVocabulary.StatusScheduled);
            scheduledVersion = item.Version;
        }

        // The funnel has already updated the release inside the unschedule's transaction, so the competitor writes on the SAME
        // connection and transaction (another connection would wait on the release row's lock): the audit row's insert collides.
        thief.Steal = (context, staged) => context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO PressReleaseEvents (Id, ExerciseId, ContentItemId, ApprovalId, Sequence, Kind, OrgPersonaId, ActingHumanId, ActorKind, ScenarioTime, WallClock, ReleaseVersion)
            VALUES ({Guid.NewGuid()}, {staged.ExerciseId}, {staged.ContentItemId}, NULL, {staged.Sequence}, {PressApprovalVocabulary.KindClosed}, {staged.OrgPersonaId}, {"competitor"}, {PressApprovalVocabulary.ActorStaff}, {staged.ScenarioTime}, {staged.WallClock}, {staged.ReleaseVersion})
            """);
        thief.Kind = PressApprovalVocabulary.KindEmbargoCancelled;
        var cancelled = await author.PostAsJsonAsync($"/api/press/releases/{releaseId}/unschedule", new { confirmed = true, version = scheduledVersion });

        thief.Fired.Should().Be(1);
        cancelled.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var stored = await read.ContentItems.SingleAsync(i => i.Id == releaseId);
        stored.Status.Should().Be(ChannelVocabulary.StatusScheduled, "the whole unschedule rolled back");
        stored.Version.Should().Be(scheduledVersion);
        var kinds = await read.PressReleaseEvents.Where(e => e.ContentItemId == releaseId).OrderBy(e => e.Sequence).Select(e => e.Kind).ToListAsync();
        kinds.Should().Equal("approval_requested", "approved");
    }

    [RequiresDockerFact]
    public async Task TheSettings_Are401WithoutASession_And403ForAParticipant()
    {
        var world = await WorldAsync();
        using var factory = new ApprovalApiFactory(_seed.ConnectionString);
        using var anonymous = factory.Client(world.Host, null);
        using var author = factory.Client(world.Host, world.AuthorToken);

        (await anonymous.GetAsync("/api/press/settings")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await author.GetAsync("/api/press/settings")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await author.PutAsJsonAsync("/api/press/settings", new { enabled = false, version = 1 })).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await author.GetAsync($"/api/press/staff/releases/{Guid.NewGuid()}/audit")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [RequiresDockerFact]
    public async Task AnotherExercisesRelease_IsTheBare404_OnEveryApprovalRoute()
    {
        var a = await WorldAsync();
        var b = await WorldAsync();
        using var factory = new ApprovalApiFactory(_seed.ConnectionString);
        using var authorA = factory.Client(a.Host, a.AuthorToken);
        var (releaseId, version) = await CreateAsync(authorA, a.Org);
        (await authorA.PostAsJsonAsync($"/api/press/releases/{releaseId}/publish", new { confirmed = true, version }))
            .StatusCode.Should().Be(HttpStatusCode.Accepted);

        using var approverB = factory.Client(b.Host, b.ApproverToken);
        var responses = new[]
        {
            await approverB.GetAsync($"/api/press/approvals/{releaseId}"),
            await approverB.PostAsJsonAsync($"/api/press/approvals/{releaseId}/approve", new { confirmed = true, version }),
            await approverB.PostAsJsonAsync($"/api/press/approvals/{releaseId}/return", new { note = "No." }),
            await approverB.GetAsync($"/api/press/releases/{releaseId}/audit"),
        };
        foreach (var response in responses)
        {
            response.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare");
        }

        (await approverB.GetStringAsync("/api/press/approvals")).Should().NotContain(releaseId.ToString());
        await using var raw = _fixture.CreateContext();
        (await raw.PressReleaseEvents.IgnoreQueryFilters().CountAsync(e => e.ContentItemId == releaseId)).Should().Be(1, "untouched");
    }

    /// <summary>A competing trail row at <paramref name="staged"/>'s slot, committed on another connection.</summary>
    private async Task CompeteAsync(PressReleaseEvent staged, string kind)
    {
        await using var other = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = staged.ExerciseId });
        other.PressReleaseEvents.Add(new PressReleaseEvent
        {
            Id = Guid.NewGuid(),
            ExerciseId = staged.ExerciseId,
            ContentItemId = staged.ContentItemId,
            ApprovalId = staged.ApprovalId,
            Sequence = staged.Sequence,
            Kind = kind,
            OrgPersonaId = staged.OrgPersonaId,
            ActingHumanId = "competitor",
            ActorKind = PressApprovalVocabulary.ActorParticipant,
            ScenarioTime = staged.ScenarioTime,
            WallClock = staged.WallClock,
            ReleaseVersion = staged.ReleaseVersion,
            Note = kind == PressApprovalVocabulary.KindReturned ? "Fix the phone number." : null,
        });
        await other.SaveChangesAsync();
    }

    /// <summary>Submits the release for approval (202) and returns the request's id.</summary>
    private static async Task<string> HeldAsync(HttpClient author, Guid releaseId, int version)
    {
        var held = await author.PostAsJsonAsync($"/api/press/releases/{releaseId}/publish", new { confirmed = true, version });
        held.StatusCode.Should().Be(HttpStatusCode.Accepted);
        return await ApprovalIdOfAsync(held);
    }

    private static async Task<string> ApprovalIdOfAsync(HttpResponseMessage held)
    {
        using var json = JsonDocument.Parse(await held.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("approvalId").GetString()!;
    }

    private static async Task<string[]> ErrorsAsync(HttpResponseMessage response)
    {
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("errors").EnumerateArray().Select(e => e.GetString()!).ToArray();
    }

    private static void AssertNoStaffFields(string json)
    {
        foreach (var field in StaffFieldNames)
        {
            json.Should().NotContain($"\"{field}\"", "XC-002: a participant approval response never carries a staff field");
        }
    }

    private static async Task<(Guid Id, int Version)> CreateAsync(HttpClient author, Guid org)
    {
        var created = await author.PostAsJsonAsync("/api/press/releases", new ReleaseWriteRequest
        {
            OrgPersonaId = org.ToString(),
            Headline = "Shelters open at three county schools",
            BodyHtml = "<p>Fulton County has opened three shelters.</p>",
            Dateline = "FULTON COUNTY, Ga. —",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var release = (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;
        return (Guid.Parse(release.Id), release.Version);
    }

    private async Task<ApprovalSqlWorld> WorldAsync()
    {
        var (exercise, _) = await _seed.ExerciseAsync();
        await _seed.OutletAsync(exercise.Id, ChannelVocabulary.Press, PressVocabulary.WireRoomSlug, name: "The Wire Room");

        var org = Guid.NewGuid();
        var counsel = Guid.NewGuid();
        var authorToken = $"press-author-{Guid.NewGuid():N}";
        var approverToken = $"press-approver-{Guid.NewGuid():N}";

        await using (var seed = _fixture.CreateContext())
        {
            seed.Personas.Add(new Persona { Id = org, ExerciseId = exercise.Id, DisplayName = "Fulton County EM", Handle = $"fultonem{org:N}"[..20], Kind = "org" });
            seed.Personas.Add(new Persona { Id = counsel, ExerciseId = exercise.Id, DisplayName = "County Counsel", Handle = $"counsel{counsel:N}"[..20], Kind = "org" });
            Enroll(seed, exercise.Id, org, EnrollmentRoles.Pio, "Jordan Alvarez", authorToken);
            Enroll(seed, exercise.Id, counsel, EnrollmentRoles.Participant, "Riley Chen", approverToken);
            seed.PressApprovalSettings.Add(new PressApprovalSettings
            {
                Id = Guid.NewGuid(),
                ExerciseId = exercise.Id,
                Enabled = true,
                DefaultApproverPersonaId = counsel,
                OrgOverridesJson = "[]",
                Version = 1,
                CreatedWallClock = DateTimeOffset.UtcNow,
                UpdatedWallClock = DateTimeOffset.UtcNow,
            });
            await seed.SaveChangesAsync();
        }

        return new ApprovalSqlWorld(exercise.Id, exercise.Host, org, counsel, authorToken, approverToken);
    }

    private static void Enroll(PulseDbContext seed, Guid exerciseId, Guid persona, string role, string name, string token)
    {
        var humanId = $"human-{Guid.NewGuid():N}";
        var enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = role, PersonaId = persona, CreatedAt = DateTimeOffset.UtcNow };
        var session = TestSessions.NewSession(token, exerciseId, persona);
        session.ActingHumanId = humanId;
        seed.Enrollments.Add(enrollment);
        seed.Accounts.Add(new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = $"u-{Guid.NewGuid():N}"[..20],
            DisplayName = name,
            EnrollmentId = enrollment.Id,
            ActingHumanId = humanId,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        seed.Sessions.Add(session);
    }

    private sealed record ApprovalSqlWorld(Guid ExerciseId, string Host, Guid Org, Guid Counsel, string AuthorToken, string ApproverToken);

    private sealed class ApprovalApiFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

        private readonly InterleaveHook? _hook;
        private readonly SlotThief? _thief;

        public ApprovalApiFactory(string connectionString, InterleaveHook? hook = null, SlotThief? thief = null)
        {
            _hook = hook;
            _thief = thief;
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, connectionString);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            if (_hook is { } hook)
            {
                builder.ConfigureTestServices(services => services.AddScoped<PressApprovalClock>(sp => new InterleavingClock(
                    sp.GetRequiredService<IExerciseClock>(),
                    sp.GetRequiredService<ExerciseFactsReader>(),
                    sp.GetRequiredService<TimeProvider>(),
                    hook)));
            }

            if (_thief is { } thief)
            {
                builder.ConfigureTestServices(services => services.ConfigureDbContext<PulseDbContext>(options => options.AddInterceptors(thief)));
            }
        }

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
