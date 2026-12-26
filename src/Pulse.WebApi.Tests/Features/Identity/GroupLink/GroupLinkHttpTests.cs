namespace Pulse.WebApi.Tests.Features.Identity.GroupLink;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.GroupLink;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;

/// <summary>easy-login/15 over HTTP against real SQL Server: the staff panel's routes and the guest join.</summary>
[Collection(MsSqlCollection.Name)]
public sealed class GroupLinkHttpTests(MsSqlContainerFixture fixture)
{
    private static readonly HttpMethod Post = HttpMethod.Post;
    private static readonly HttpMethod Put = HttpMethod.Put;

    [RequiresDockerFact]
    public async Task Staff_CreateTheLink_ReadItAgain_AndNoneExistsBefore()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);

        var before = await host.A.StaffAsync(HttpMethod.Get);
        before.GetProperty("enabled").GetBoolean().Should().BeTrue();
        before.TryGetProperty("link", out var none).Should().Be(none.ValueKind != JsonValueKind.Undefined);
        (none.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null).Should().BeTrue("no link exists until staff create one");

        var created = (await host.A.StaffAsync(Post)).GetProperty("link");
        created.GetProperty("state").GetString().Should().Be("open");
        created.GetProperty("joinedCount").GetInt32().Should().Be(0);
        created.GetProperty("maxGuests").GetInt32().Should().Be(60);
        created.GetProperty("joinUrl").GetString().Should().StartWith($"{GroupLinkTestHost.Site}/join/guest/");
        created.GetProperty("qrSvgDataUri").GetString().Should().StartWith("data:image/svg+xml");

        var again = (await host.A.StaffAsync(Post)).GetProperty("link");
        again.GetProperty("joinUrl").GetString().Should().Be(created.GetProperty("joinUrl").GetString(), "create is idempotent");
        (await host.A.StaffAsync(HttpMethod.Get)).GetProperty("link").GetProperty("joinUrl").GetString()
            .Should().Be(created.GetProperty("joinUrl").GetString(), "staff can see it again");

        var row = await host.A.LinkAsync();
        var token = created.GetProperty("joinUrl").GetString()!.Split('/').Last();
        row.TokenHash.Should().NotContain(token);
        row.ProtectedToken.Should().NotContain(token, "only a hash and an encrypted copy are stored");
        (row.ExpiresAt - row.IssuedAt).Should().Be(TimeSpan.FromDays(30));
    }

    [RequiresDockerFact]
    public async Task AGuest_GetsAnAccount_ACitizenPersona_AndTheLoginEnvelope()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var token = await host.A.CreateLinkAsync();

        var answer = await host.A.JoinAsync(token, "  Maria   Lopez ", Venue.NewKey());

        answer.Status.Should().Be(200, answer.Body);
        answer.NoStore.Should().BeTrue();
        var envelope = JsonDocument.Parse(answer.Body).RootElement;
        envelope.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            ["token", "refreshToken", "session"], "it is the /api/auth/login envelope and no more");

        var account = (await host.A.AccountsAsync()).Should().ContainSingle().Subject;
        account.DisplayName.Should().Be("Maria Lopez");
        account.CredentialHash.Should().BeNull();
        account.GuestJoinKeyHash.Should().NotBeNull();
        account.LastLoginAt.Should().NotBeNull();
        account.Enrollment!.Role.Should().Be("participant");

        var persona = await host.A.ReadAsync(db => db.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == account.Enrollment.PersonaId));
        persona.DisplayName.Should().Be("Maria Lopez");
        persona.Verified.Should().BeFalse("a guest never carries the badge");
        persona.ExerciseId.Should().Be(host.A.ExerciseId);

        (await host.A.LinkAsync()).JoinedCount.Should().Be(1);
        (await host.A.StaffAsync(HttpMethod.Get)).GetProperty("link").GetProperty("joinedCount").GetInt32().Should().Be(1);

        using var roster = await host.A.StaffResponseAsync(HttpMethod.Get, "/api/staff/roster");
        var text = await roster.Content.ReadAsStringAsync();
        roster.StatusCode.Should().Be(HttpStatusCode.OK, text);
        text.Should().Contain("Maria Lopez").And.Contain("\"joinedByGroupLink\":true");
    }

    [RequiresDockerFact]
    public async Task TheSameKey_SignsTheSameGuestInAgain_EvenOnceTheLinkIsFull_ThenStops()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var token = await host.A.CreateLinkAsync(maxGuests: 1);
        var key = Venue.NewKey();

        (await host.A.JoinAsync(token, "Maria Lopez", key)).Status.Should().Be(200);
        (await host.A.JoinAsync(token, "Maria Lopez", key)).Status.Should().Be(200, "a lost answer is repeated, not refused as taken");
        (await host.A.AccountsAsync()).Should().ContainSingle();
        (await host.A.LinkAsync()).JoinedCount.Should().Be(1);

        host.Clock.Advance(GuestJoinService.ReplayWindow + TimeSpan.FromMinutes(1));
        (await host.A.JoinAsync(token, "Maria Lopez", key)).Code.Should().Be("link-full", "the key is not a lasting credential");
    }

    [RequiresDockerFact]
    public async Task AKeyPastItsWindow_StillJoinsAsANewGuest_UnderAnotherName()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var token = await host.A.CreateLinkAsync(maxGuests: 5);
        var key = Venue.NewKey();
        (await host.A.JoinAsync(token, "Maria Lopez", key)).Status.Should().Be(200);

        // The answer was lost, and the browser comes back late with the key it still holds.
        host.Clock.Advance(GuestJoinService.ReplayWindow + TimeSpan.FromMinutes(1));
        (await host.A.JoinAsync(token, "Maria Lopez", key)).Status.Should().Be(409, "the name is taken");
        (await host.A.JoinAsync(token, "Maria Lopez R", key)).Status.Should().Be(200, "the used key must not block a new name");

        var accounts = await host.A.AccountsAsync();
        accounts.Should().HaveCount(2);
        accounts.Select(a => a.GuestJoinKeyHash).Should().OnlyHaveUniqueItems();
        (await host.A.LinkAsync()).JoinedCount.Should().Be(2);
    }

    [RequiresDockerFact]
    public async Task ADisabledGuest_CannotReturnWithTheKey()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var token = await host.A.CreateLinkAsync(maxGuests: 1);
        var key = Venue.NewKey();
        await host.A.JoinAsync(token, "Maria Lopez", key);
        await host.A.ReadAsync(db => db.Accounts.IgnoreQueryFilters().Where(a => a.ExerciseId == host.A.ExerciseId)
            .ExecuteUpdateAsync(s => s.SetProperty(a => a.DisabledAt, DateTimeOffset.UtcNow)));

        (await host.A.JoinAsync(token, "Maria Lopez", key)).Status.Should().Be(409);
    }

    [RequiresDockerFact]
    public async Task ATakenName_IsRefused_ForAPersonaHandleAPersonAStaffMemberAndAnotherGuest()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        await using (var db = host.Db())
        {
            db.Personas.Add(new Persona
            {
                Id = Guid.NewGuid(), ExerciseId = host.A.ExerciseId, DisplayName = "Fulton County EMA", Handle = "FulcoEM",
                Kind = "agency", Verified = true,
            });
            await db.SaveChangesAsync();
        }

        var token = await host.A.CreateLinkAsync();
        (await host.A.JoinAsync(token, "Maria Lopez")).Status.Should().Be(200);

        foreach (var name in new[] { "fulton county ema", "Fulton-County E.M.A.", "Fulco EM", "MAR\u00CDA L\u00D3PEZ", "Test Staff User" })
        {
            var answer = await host.A.JoinAsync(token, name);
            answer.Status.Should().Be(409, name);
            answer.Code.Should().Be("name-taken");
            answer.Detail.Should().Be("That name is taken. Try adding an initial.");
        }

        (await host.A.AccountsAsync()).Should().ContainSingle("a refused name makes nothing");
        (await host.A.LinkAsync()).JoinedCount.Should().Be(1, "and gives its place back");
        (await host.A.JoinAsync(token, "Maria Lopez B.")).Status.Should().Be(200, "the advice in the message works");

        var personas = await host.A.ReadAsync(db => db.Personas.IgnoreQueryFilters().Where(p => p.ExerciseId == host.A.ExerciseId).ToListAsync());
        personas.Should().HaveCount(3);
        personas.Count(p => p.Verified).Should().Be(1, "only the seeded agency");
    }

    [RequiresDockerFact]
    public async Task ABadName_IsA400WithItsReason_AndCostsNoPlace()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var token = await host.A.CreateLinkAsync();

        var answer = await host.A.JoinAsync(token, "Mar\u200Bia");
        answer.Status.Should().Be(400);
        answer.Code.Should().Be("name-invalid");
        answer.Detail.Should().Be(GuestDisplayName.CharactersMessage);
        (await host.A.JoinAsync(token, null)).Detail.Should().Be(GuestDisplayName.RequiredMessage);
        (await host.A.LinkAsync()).JoinedCount.Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task ClosedFullExpiredAndReplaced_AreToldApart_AndExistingGuestsKeepTheirSession()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var token = await host.A.CreateLinkAsync(maxGuests: 1);
        (await host.A.JoinAsync(token, "First Guest")).Status.Should().Be(200);

        (await host.A.JoinAsync(token, "Second Guest")).Code.Should().Be("link-full");
        await host.A.StaffAsync(Put, body: new { maxGuests = 5 });
        (await host.A.JoinAsync(token, "Second Guest")).Status.Should().Be(200, "raising the limit lets the next one in");

        var closed = await host.A.StaffAsync(Put, body: new { open = false });
        closed.GetProperty("link").GetProperty("state").GetString().Should().Be("closed");
        (await host.A.JoinAsync(token, "Third Guest")).Code.Should().Be("link-closed");
        (await host.A.ReadAsync(db => db.Sessions.IgnoreQueryFilters().CountAsync(
            s => s.ExerciseId == host.A.ExerciseId && s.Kind == "participant" && s.RevokedAt == null)))
            .Should().Be(2, "closing affects new guests only");

        await host.A.StaffAsync(Put, body: new { open = true });
        (await host.A.JoinAsync(token, "Third Guest")).Status.Should().Be(200);

        var replaced = await host.A.StaffAsync(Post, GroupLinkEndpoints.ReplaceRoute);
        replaced.GetProperty("link").GetProperty("joinedCount").GetInt32().Should().Be(3, "a new address is not a new allowance");
        var old = await host.A.JoinAsync(token, "Fourth Guest");
        old.Status.Should().Be(401);
        old.Body.Should().BeEmpty("a replaced link looks like any wrong one");
        var fresh = Venue.TokenOf(replaced);
        fresh.Should().NotBe(token);
        (await host.A.JoinAsync(fresh, "Fourth Guest")).Status.Should().Be(200);

        await host.A.ReadAsync(db => db.ExerciseGroupLinks.IgnoreQueryFilters().Where(l => l.ExerciseId == host.A.ExerciseId)
            .ExecuteUpdateAsync(s => s.SetProperty(l => l.ExpiresAt, host.Clock.GetUtcNow().AddMinutes(-1))));
        (await host.A.JoinAsync(fresh, "Fifth Guest")).Code.Should().Be("link-expired");
        var reopened = await host.A.StaffAsync(Put, body: new { open = true });
        reopened.GetProperty("link").GetProperty("state").GetString().Should().Be("open", "reopening an expired link renews it");
        (await host.A.JoinAsync(fresh, "Fifth Guest")).Status.Should().Be(200);
    }

    [RequiresDockerFact]
    public async Task UnknownTokens_AreOneBodylessRefusal()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        await host.A.CreateLinkAsync();

        foreach (var token in new[] { "nope", ParticipantLinkTokens.Generate(), new string('x', 5000) })
        {
            var answer = await host.A.JoinAsync(token, "Maria Lopez");
            answer.Status.Should().Be(401);
            answer.Body.Should().BeEmpty();
        }

        (await host.A.JoinAsync(" ", "Maria Lopez")).Status.Should().Be(400);
        (await host.A.AccountsAsync()).Should().BeEmpty();
    }

    [RequiresDockerTheory]
    [InlineData("build", "exercise-not-open", "notOpenYet")]
    [InlineData("completed", "exercise-ended", "ended")]
    [InlineData("archived", null, null)]
    public async Task AnExerciseThatIsNotRunning_AdmitsNobody(string status, string? code, string? block)
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var token = await host.A.CreateLinkAsync();
        await host.A.ReadAsync(db => db.Exercises.IgnoreQueryFilters().Where(e => e.Id == host.A.ExerciseId)
            .ExecuteUpdateAsync(s => s.SetProperty(e => e.Status, status)));

        var answer = await host.A.JoinAsync(token, "Maria Lopez");

        answer.Status.Should().NotBe(200);
        (await host.A.AccountsAsync()).Should().BeEmpty();
        if (code is not null)
        {
            answer.Code.Should().Be(code);
            (await host.A.StaffAsync(HttpMethod.Get)).GetProperty("exerciseBlock").GetString().Should().Be(block);
        }
    }

    [RequiresDockerFact]
    public async Task ExerciseBsLink_IsUnknownOnAsHost_AndANameInBIsFreeInA()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var b = await host.AddVenueAsync();
        var tokenA = await host.A.CreateLinkAsync();
        var tokenB = await b.CreateLinkAsync();
        var key = Venue.NewKey();

        (await b.JoinAsync(tokenB, "Maria Lopez", key)).Status.Should().Be(200);

        var crossed = await host.A.JoinAsync(tokenB, "Sam Reed", key);
        crossed.Status.Should().Be(401);
        crossed.Body.Should().BeEmpty();
        (await host.A.AccountsAsync()).Should().BeEmpty();

        (await host.A.JoinAsync(tokenA, "Maria Lopez", key)).Status.Should().Be(200, "names and keys are per exercise");
        (await host.A.AccountsAsync()).Should().ContainSingle();
        (await b.AccountsAsync()).Should().ContainSingle();
        (await b.LinkAsync()).JoinedCount.Should().Be(1);

        await host.A.StaffAsync(Put, body: new { open = false });
        (await b.LinkAsync()).ClosedAt.Should().BeNull("A's staff cannot touch B's link");
    }

    [RequiresDockerFact]
    public async Task SwitchedOff_NobodyJoins_AndStaffHaveNothingToSet()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture, enabled: false);

        (await host.A.StaffAsync(HttpMethod.Get)).GetProperty("enabled").GetBoolean().Should().BeFalse();
        foreach (var (method, route) in new[] { (Post, GroupLinkEndpoints.StaffRoute), (Put, GroupLinkEndpoints.StaffRoute), (Post, GroupLinkEndpoints.ReplaceRoute) })
        {
            using var response = await host.A.StaffResponseAsync(method, route, new { open = true });
            response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        (await host.A.JoinAsync(ParticipantLinkTokens.Generate(), "Maria Lopez")).Status.Should().Be(401);
    }

    [RequiresDockerFact]
    public async Task OnlyControllersAndPlanners_ReachTheStaffRoutes_AndTheLimitIsBounded()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var evaluators = await host.AddVenueAsync(role: "evaluator");
        using (var refused = await evaluators.StaffResponseAsync(Post, GroupLinkEndpoints.StaffRoute))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using (var anonymous = await host.Client(host.A.Hostname).GetAsync(GroupLinkEndpoints.StaffRoute))
        {
            anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        using (var early = await host.A.StaffResponseAsync(Put, GroupLinkEndpoints.StaffRoute, new { open = false }))
        {
            early.StatusCode.Should().Be(HttpStatusCode.NotFound, "there is no link yet");
        }

        await host.A.CreateLinkAsync();
        foreach (var body in new object[] { new { maxGuests = 0 }, new { maxGuests = 201 }, new { } })
        {
            using var response = await host.A.StaffResponseAsync(Put, GroupLinkEndpoints.StaffRoute, body);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        (await host.A.StaffAsync(Put, body: new { maxGuests = 200 })).GetProperty("link").GetProperty("maxGuests").GetInt32().Should().Be(200);
    }

    [RequiresDockerFact]
    public async Task Telemetry_RecordsEachStep_AndNoSecretOrNameReachesItOrTheLogs()
    {
        await using var host = await GroupLinkTestHost.StartAsync(fixture);
        var key = Venue.NewKey();
        var token = await host.A.CreateLinkAsync(maxGuests: 9);
        await host.A.JoinAsync(token, "Zebulon Quartermain", key);
        await host.A.StaffAsync(Put, body: new { open = false });
        await host.A.JoinAsync(token, "Ophelia Wintergreen");
        await host.A.StaffAsync(Put, body: new { open = true });
        await host.A.StaffAsync(Post, GroupLinkEndpoints.ReplaceRoute);
        await host.A.JoinAsync(token, "Ophelia Wintergreen");

        var events = await host.A.EventsAsync();
        var types = events.Select(e => e.EventType).ToList();
        types.Should().Contain(
        [
            "group.link.created", "group.link.limit_changed", "group.link.closed", "group.link.reopened", "group.link.replaced",
            "participant.guest_joined",
        ]);
        types.Count(t => t == EasyLoginTelemetry.LoginEventType).Should().Be(3, "one sign-in and two refusals");

        var stored = string.Join("\n", events.Select(e => JsonSerializer.Serialize(e)));
        var logs = string.Join("\n", host.Logs.Entries.Where(e => !e.Contains("Microsoft.EntityFrameworkCore", StringComparison.Ordinal)));
        foreach (var secret in new[] { token, key, "Zebulon", "Ophelia" })
        {
            stored.Should().NotContain(secret);
            logs.Should().NotContain(secret);
        }

        string.Join("\n", host.Logs.Entries).Should().NotContain(token).And.NotContain(key);
    }

    [RequiresDockerFact]
    public async Task TheRateLimit_LetsAWholeMeetingIn_ThenStops()
    {
        await using var host = await GroupLinkTestHost.StartAsync(
            fixture, settings: new Dictionary<string, string?> { ["Authentication:EasyLogin:GuestJoinPermitPerMinute"] = "3" });
        var token = await host.A.CreateLinkAsync();
        for (var i = 0; i < 3; i++)
        {
            (await host.A.JoinAsync(token, $"Guest {(char)('A' + i)}")).Status.Should().Be(200);
        }

        (await host.A.JoinAsync(token, "Guest Z")).Status.Should().Be(429);
        new EasyLoginOptions().GuestJoinPermitPerMinute.Should().Be(100, "fifty people behind one address, with retries");
    }
}

/// <summary>
/// easy-login/15: joins that arrive together, under READ COMMITTED SNAPSHOT (Azure SQL's isolation), where a plain read
/// would not wait for the other join.
/// </summary>
[Collection(MsSqlRcsiCollection.Name)]
public sealed class GroupLinkConcurrencyTests(MsSqlRcsiFixture rcsi)
{
    [RequiresDockerFact]
    public async Task TwentyGuestsAtOnce_OnALinkForSeven_SeatExactlySeven()
    {
        await using var host = await GroupLinkTestHost.StartAsync(rcsi.Sql);
        var token = await host.A.CreateLinkAsync(maxGuests: 7);

        var answers = await Task.WhenAll(Enumerable.Range(0, 20).Select(i => Task.Run(
            () => host.A.JoinAsync(token, $"Guest {(char)('A' + i)}", Venue.NewKey()))));

        answers.Count(a => a.Status == 200).Should().Be(7, string.Join(" | ", answers.Select(a => a.Status)));
        answers.Where(a => a.Status != 200).Should().OnlyContain(a => a.Code == "link-full");
        (await host.A.AccountsAsync()).Should().HaveCount(7);
        (await host.A.LinkAsync()).JoinedCount.Should().Be(7);
    }

    [RequiresDockerFact]
    public async Task OneNameAtOnce_GoesToOneGuest()
    {
        await using var host = await GroupLinkTestHost.StartAsync(rcsi.Sql);
        var token = await host.A.CreateLinkAsync();

        var answers = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(
            () => host.A.JoinAsync(token, "Maria Lopez", Venue.NewKey()))));

        answers.Count(a => a.Status == 200).Should().Be(1);
        answers.Where(a => a.Status != 200).Should().OnlyContain(a => a.Code == "name-taken");
        (await host.A.AccountsAsync()).Should().ContainSingle();
        (await host.A.LinkAsync()).JoinedCount.Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task ADoubleTap_MakesOneAccount()
    {
        await using var host = await GroupLinkTestHost.StartAsync(rcsi.Sql);
        var token = await host.A.CreateLinkAsync();
        var key = Venue.NewKey();

        var answers = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => Task.Run(
            () => host.A.JoinAsync(token, "Maria Lopez", key))));

        answers.Should().OnlyContain(a => a.Status == 200);
        (await host.A.AccountsAsync()).Should().ContainSingle();
        (await host.A.LinkAsync()).JoinedCount.Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task TwoStaffCreatingAtOnce_ShareOneLink()
    {
        await using var host = await GroupLinkTestHost.StartAsync(rcsi.Sql);

        var links = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => host.A.CreateLinkAsync())));

        links.Distinct().Should().ContainSingle();
    }
}
