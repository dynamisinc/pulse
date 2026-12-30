namespace Pulse.WebApi.Tests.Features.Identity.Roster;

using System;
using System.Linq;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Roster;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.PersonalLinks;
using Xunit;

/// <summary>
/// Changing a participant's persona from the roster (#1099) over real SQL Server: the CSV import's rules, the way back
/// to the same citizen persona, open sessions that move instead of ending, exercise isolation, and an audit event that
/// carries ids only.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class RosterPersonaChangeTests
{
    private readonly MsSqlContainerFixture _fixture;

    public RosterPersonaChangeTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task ToAnOrgPersona_MovesOpenSessions_LeavesTheCast_AndBackIsTheSameCitizen()
    {
        var world = await RosterSeed.ExerciseAsync(_fixture, staffRole: "planner");
        var orgId = await RosterSeed.PersonaAsync(_fixture, world.ExerciseId, "FulcoEM");
        var entry = await AddAsync(world, "Dana Whitfield");
        var accountId = Guid.Parse(entry.Id);
        var citizenId = Guid.Parse(entry.Persona!.Id);
        var live = await PersonalLinkSeed.ParticipantSessionAsync(_fixture, world.ExerciseId, accountId);
        var ended = await PersonalLinkSeed.ParticipantSessionAsync(
            _fixture, world.ExerciseId, accountId, revokedAt: DateTimeOffset.UtcNow.AddMinutes(-5));

        await using (var harness = RosterHarness.For(_fixture, world))
        {
            var result = await harness.Service.ChangePersonaAsync(accountId, new RosterPersonaChangeBody { PersonaHandle = "@fulcoem" });

            result.Outcome.Should().Be(RosterOutcome.Ok, result.Error);
            result.Body!.Persona.Should().BeEquivalentTo(new { Id = orgId.ToString(), Kind = "org", AutoCreated = false });
            result.Body.SessionsMoved.Should().Be(1);
            result.Body.Warnings.Should().Equal(PersonaAdminMessages.CastRemovedByBinding("FulcoEM"));
        }

        var moved = await PersonalLinkSeed.ReadSessionAsync(_fixture, live.Id);
        moved.RevokedAt.Should().BeNull("the participant is not signed out");
        (moved.PersonaId, moved.Role).Should().Be((orgId, "pio"), "a post is attributed from the session");
        (await PersonalLinkSeed.ReadSessionAsync(_fixture, ended.Id)).PersonaId.Should().BeNull("an ended session is history");

        await using (var read = _fixture.CreateContext(Scope(world)))
        {
            (await read.Personas.SingleAsync(p => p.Id == orgId)).Castable.Should().BeFalse();
            var changed = await read.TelemetryEvents.SingleAsync(
                e => e.EventType == EasyLoginTelemetry.ParticipantPersonaChangedEventType);
            changed.Target!.EntityId.Should().Be(entry.Id);
            changed.Actor.ActingHumanId.Should().Be(world.StaffUserId.ToString());
            changed.Payload.Should().Contain(orgId.ToString()).And.Contain(citizenId.ToString());
            changed.Payload.Should().NotContainAny("FulcoEM", "Dana", "dana_whitfield");
            (await PersonaAdminQueries.IsParticipantBoundAsync(read, world.ExerciseId, citizenId, default))
                .Should().BeTrue("the citizen account still carries a real participant's name");
        }

        await using (var harness = RosterHarness.For(_fixture, world))
        {
            var back = await harness.Service.ChangePersonaAsync(accountId, new RosterPersonaChangeBody { OwnCitizen = true });

            back.Body!.Persona.Should().BeEquivalentTo(new { Id = citizenId.ToString(), Kind = "human", AutoCreated = true });
        }

        await using var after = _fixture.CreateContext(Scope(world));
        (await after.Personas.CountAsync()).Should().Be(2, "no second citizen persona is made");
        (await after.Enrollments.SingleAsync(e => e.PersonaId == citizenId)).Role.Should().Be("participant");
        (await PersonalLinkSeed.ReadSessionAsync(_fixture, live.Id)).PersonaId.Should().Be(citizenId);
    }

    [RequiresDockerFact]
    public async Task OwnCitizen_IsMade_ForSomeoneWhoNeverHadOne_AndAnOrgPersonaMayBeShared()
    {
        var world = await RosterSeed.ExerciseAsync(_fixture);
        var orgId = await RosterSeed.PersonaAsync(_fixture, world.ExerciseId, "FulcoEM");
        var first = await RosterSeed.AccountAsync(_fixture, world.ExerciseId, "dwhitfield", "Dana Whitfield", role: "pio", personaId: orgId);
        var second = await RosterSeed.AccountAsync(_fixture, world.ExerciseId, "rchen", "Riley Chen");

        await using (var harness = RosterHarness.For(_fixture, world))
        {
            (await harness.Service.ChangePersonaAsync(second.Id, new RosterPersonaChangeBody { PersonaHandle = "FulcoEM" }))
                .Outcome.Should().Be(RosterOutcome.Ok, "several participants may share an organization persona");
            (await harness.Service.ChangePersonaAsync(first.Id, new RosterPersonaChangeBody { OwnCitizen = true }))
                .Body!.Persona.Handle.Should().Be("dana_whitfield");
        }

        await using var read = _fixture.CreateContext(Scope(world));
        var citizen = await read.Personas.SingleAsync(p => p.Handle == "dana_whitfield");
        citizen.Castable.Should().BeFalse("the AI must never post under a participant's name");
        (await read.Accounts.SingleAsync(a => a.Id == first.Id)).CitizenPersonaId.Should().Be(citizen.Id);
        (await read.Enrollments.SingleAsync(e => e.PersonaId == orgId)).Id.Should().Be(second.EnrollmentId);
    }

    [RequiresDockerFact]
    public async Task ARepeat_RecordsNoChange_ButStillLeavesTheCastAndMovesASessionLeftBehind()
    {
        var world = await RosterSeed.ExerciseAsync(_fixture);
        var orgId = await RosterSeed.PersonaAsync(_fixture, world.ExerciseId, "FulcoEM");
        var account = await RosterSeed.AccountAsync(_fixture, world.ExerciseId, "rchen", "Riley Chen", role: "pio", personaId: orgId);
        var behind = await PersonalLinkSeed.ParticipantSessionAsync(_fixture, world.ExerciseId, account.Id);

        await using var harness = RosterHarness.For(_fixture, world);
        var result = await harness.Service.ChangePersonaAsync(account.Id, new RosterPersonaChangeBody { PersonaHandle = "FulcoEM" });

        result.Body!.SessionsMoved.Should().Be(1);
        result.Body.Warnings.Should().Equal(PersonaAdminMessages.CastRemovedByBinding("FulcoEM"));
        (await PersonalLinkSeed.ReadSessionAsync(_fixture, behind.Id)).PersonaId.Should().Be(orgId);
        await using var read = _fixture.CreateContext(Scope(world));
        (await read.Personas.SingleAsync(p => p.Id == orgId)).Castable.Should().BeFalse("the AI never posts as someone's persona");
        (await read.TelemetryEvents.CountAsync(e => e.EventType == EasyLoginTelemetry.ParticipantPersonaChangedEventType))
            .Should().Be(0, "the persona did not change");
    }

    /// <summary>The sign-in read the account, then staff changed the persona, then the session was saved.</summary>
    [RequiresDockerFact]
    public async Task ASignInThatReadTheOldPersona_StillEndsUpOnTheNewOne()
    {
        var world = await RosterSeed.ExerciseAsync(_fixture);
        var orgId = await RosterSeed.PersonaAsync(_fixture, world.ExerciseId, "FulcoEM");
        var account = await RosterSeed.AccountAsync(_fixture, world.ExerciseId, "rchen", "Riley Chen");
        await using var signIn = _fixture.CreateContext(Scope(world));
        var stale = await signIn.Accounts.Include(a => a.Enrollment).SingleAsync(a => a.Id == account.Id);

        await using (var harness = RosterHarness.For(_fixture, world))
        {
            (await harness.Service.ChangePersonaAsync(account.Id, new RosterPersonaChangeBody { PersonaHandle = "FulcoEM" }))
                .Body!.SessionsMoved.Should().Be(0);
        }

        var issuer = new SessionIssuer(
            signIn,
            Options.Create(new SessionOptions()),
            new ExerciseFactsReader(signIn),
            Options.Create(new EasyLoginOptions()),
            TimeProvider.System,
            NullLogger<SessionIssuer>.Instance);
        var issued = await issuer.IssueAsync(ParticipantSessionRequests.For(stale, world.ExerciseId));

        (issued.Session.PersonaId, issued.Session.Role).Should().Be((orgId, "pio"));
        (await PersonalLinkSeed.ReadSessionAsync(_fixture, issued.Session.Id)).PersonaId.Should().Be(orgId);
    }

    /// <summary>Whichever of several changes at once lasts, the roster and the open session name the same persona.</summary>
    [RequiresDockerFact]
    public async Task ChangesAtTheSameMoment_LeaveTheSessionOnThePersonaTheRosterShows()
    {
        var world = await RosterSeed.ExerciseAsync(_fixture);
        string[] handles = ["FulcoEM", "KestrelWater", "HarborNews", "CityHall"];
        foreach (var handle in handles)
        {
            await RosterSeed.PersonaAsync(_fixture, world.ExerciseId, handle);
        }

        var account = await RosterSeed.AccountAsync(_fixture, world.ExerciseId, "rchen", "Riley Chen");
        var live = await PersonalLinkSeed.ParticipantSessionAsync(_fixture, world.ExerciseId, account.Id);

        for (var round = 0; round < 5; round++)
        {
            var results = await Task.WhenAll(handles.Select(async handle =>
            {
                await using var harness = RosterHarness.For(_fixture, world);
                return await harness.Service.ChangePersonaAsync(account.Id, new RosterPersonaChangeBody { PersonaHandle = handle });
            }));
            results.Should().OnlyContain(result => result.Outcome == RosterOutcome.Ok);

            await using var read = _fixture.CreateContext(Scope(world));
            var held = (await read.Enrollments.SingleAsync(e => e.Id == account.EnrollmentId)).PersonaId;
            (await PersonalLinkSeed.ReadSessionAsync(_fixture, live.Id)).PersonaId.Should().Be(held);
        }
    }

    [RequiresDockerFact]
    public async Task Http_RefusesEveryBadTarget_AndNeverCrossesExercises()
    {
        var world = await RosterSeed.ExerciseAsync(_fixture);
        var elsewhere = await RosterSeed.ExerciseAsync(_fixture);
        await RosterSeed.PersonaAsync(_fixture, world.ExerciseId, "Resident", kind: "human");
        await RosterSeed.PersonaAsync(_fixture, elsewhere.ExerciseId, "OtherOrg");
        var archivedId = await RosterSeed.PersonaAsync(_fixture, world.ExerciseId, "OldOrg");
        await using (var archive = _fixture.CreateContext(Scope(world)))
        {
            (await archive.Personas.SingleAsync(p => p.Id == archivedId)).ArchivedAt = DateTimeOffset.UtcNow;
            await archive.SaveChangesAsync();
        }

        var account = await RosterSeed.AccountAsync(_fixture, world.ExerciseId, "rchen", "Riley Chen");
        var stranger = await RosterSeed.AccountAsync(_fixture, elsewhere.ExerciseId, "tbecker", "Tom Becker");
        using var host = await RosterHttpHost.StartAsync(_fixture, world.ExerciseId, world.StaffSession);
        using var client = host.GetTestClient();

        foreach (var (body, reason) in new (object Body, string Reason)[]
        {
            (new { }, RosterService.PersonaTargetMessage),
            (new { personaHandle = "FulcoEM", ownCitizen = true }, RosterService.PersonaTargetMessage),
            (new { personaHandle = "Resident" }, RosterWorkspace.UnknownPersonaMessage),
            (new { personaHandle = "OtherOrg" }, RosterWorkspace.UnknownPersonaMessage),
            (new { personaHandle = "OldOrg" }, PersonaAdminMessages.PersonaArchived("OldOrg")),
        })
        {
            var refused = await client.PutAsJsonAsync(Route(account.Id), body);
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest, reason);
            using var problem = JsonDocument.Parse(await refused.Content.ReadAsStringAsync());
            problem.RootElement.GetProperty("detail").GetString().Should().Be(reason);
        }

        foreach (var id in new[] { stranger.Id, Guid.NewGuid() })
        {
            (await client.PutAsJsonAsync(Route(id), new { ownCitizen = true })).StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await using var read = _fixture.CreateContext(Scope(world));
        (await read.Enrollments.SingleAsync(e => e.Id == account.EnrollmentId)).PersonaId.Should().BeNull("nothing was changed");
    }

    [RequiresDockerFact]
    public async Task Http_AnEvaluatorIs403()
    {
        var world = await RosterSeed.ExerciseAsync(_fixture, staffRole: "evaluator");
        var account = await RosterSeed.AccountAsync(_fixture, world.ExerciseId, "rchen", "Riley Chen");
        using var host = await RosterHttpHost.StartAsync(_fixture, world.ExerciseId, world.StaffSession);
        using var client = host.GetTestClient();

        (await client.PutAsJsonAsync(Route(account.Id), new { ownCitizen = true })).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    private static string Route(Guid accountId) => $"/api/staff/roster/{accountId}/persona";

    private static ExerciseContext Scope(RosterWorld world) => new() { CurrentExerciseId = world.ExerciseId };

    private async Task<RosterEntryDto> AddAsync(RosterWorld world, string name)
    {
        await using var harness = RosterHarness.For(_fixture, world);
        return (await harness.Service.AddAsync(new RosterRowWrite { Name = name })).Entry!;
    }
}
