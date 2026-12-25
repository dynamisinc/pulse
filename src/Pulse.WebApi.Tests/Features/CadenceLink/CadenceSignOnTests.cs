namespace Pulse.WebApi.Tests.Features.CadenceLink;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.CadenceLink;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>
/// Opening Pulse from Cadence, on the real <c>Program</c> host over real SQL: who gets in and as what, everything that is
/// refused, and what the session cannot do.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class CadenceSignOnTests
{
    private const string IssueRoute = "/api/integrations/cadence/sign-on";
    private const string SiteUrl = "https://pulse.example.com";

    private readonly MsSqlContainerFixture _fixture;

    public CadenceSignOnTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task AStaffMember_IsSignedIn_WithTheirPulseRole_AndBothStepsShareAReference()
    {
        await using var scene = await SceneAsync();
        var person = scene.World.PersonOf(MatrixRole.Evaluator);
        var email = await scene.EmailOfAsync(person);

        var statement = scene.Statement(email.ToUpperInvariant(), out var reference);
        var issued = await scene.IssueAsync(statement);
        issued.StatusCode.Should().Be(HttpStatusCode.OK, await issued.Content.ReadAsStringAsync());
        issued.Headers.CacheControl!.NoStore.Should().BeTrue();
        var url = await UrlOfAsync(issued);
        url.Should().StartWith($"{SiteUrl}/staff/sign-on#");
        var code = CodeOf(url);

        var redeemed = await scene.RedeemAsync(code);
        redeemed.StatusCode.Should().Be(HttpStatusCode.OK);
        redeemed.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = await redeemed.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("session").GetProperty("role").GetString().Should().Be("evaluator");

        await using var db = scene.Db();
        var session = await db.Sessions.SingleAsync(row => row.StaffUserId == person);
        session.ExerciseId.Should().Be(scene.World.ExerciseId);
        session.SignInMethod.Should().Be(Session.CadenceSignInMethod);
        session.EndsAt.Should().BeCloseTo(DateTimeOffset.UtcNow.AddHours(12), TimeSpan.FromMinutes(1));

        (await db.CadenceSignOnCodes.SingleAsync(row => row.PersonId == person)).CodeHash.Should().NotBe(code);
        var login = (await scene.LoginEventsAsync()).Should().ContainSingle().Subject;
        login.Should().Contain("\"outcome\":\"success\"").And.Contain(reference.ToString()).And.Contain("cadence-user-1");
        login.Should().NotContain(code).And.NotContain(scene.Key);
    }

    [RequiresDockerFact]
    public async Task ACode_WorksOnce_EvenWhenUsedTwiceAtTheSameMoment()
    {
        await using var scene = await SceneAsync();
        var code = await scene.CodeForAsync(MatrixRole.Planner);

        var answers = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => scene.RedeemAsync(code)));

        answers.Count(answer => answer.StatusCode == HttpStatusCode.OK).Should().Be(1);
        answers.Count(answer => answer.StatusCode == HttpStatusCode.Unauthorized).Should().Be(4);
        (await scene.LoginEventsAsync()).Count(login => login.Contains("code-reused")).Should().Be(4);
    }

    [RequiresDockerFact]
    public async Task AStatement_WorksOnce()
    {
        await using var scene = await SceneAsync();
        var statement = scene.Statement(await scene.EmailOfAsync(scene.World.PersonOf(MatrixRole.Planner)));

        (await scene.IssueAsync(statement)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await RefusalOfAsync(await scene.IssueAsync(statement))).Should().Be(CadenceSignOnRefusals.BadStatement);
    }

    [RequiresDockerFact]
    public async Task AnExpiredOrUnknownCode_Is401()
    {
        await using var scene = await SceneAsync();
        var code = await scene.CodeForAsync(MatrixRole.Planner);
        await using (var db = scene.Db())
        {
            await db.CadenceSignOnCodes.Where(row => row.ExerciseId == scene.World.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.ExpiresAt, DateTimeOffset.UtcNow.AddSeconds(-1)));
        }

        foreach (var refused in new[] { code, "nope", string.Empty, null })
        {
            (await scene.RedeemAsync(refused)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        (await scene.LoginEventsAsync()).Should().ContainSingle().Which.Should().Contain("code-expired");
    }

    [RequiresDockerFact]
    public async Task AStatement_ThatIsNotExactlyRight_IsRefused()
    {
        await using var scene = await SceneAsync();
        var email = await scene.EmailOfAsync(scene.World.PersonOf(MatrixRole.Planner));
        using var stranger = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var good = scene.Statement(email);
        var parts = good.Split('.');
        var unsigned = $"{Base64UrlEncoder.Encode("{\"alg\":\"none\"}")}.{parts[1]}.";

        // The public key is public: it must not work as a shared secret.
        var confused = Sign(
            new SigningCredentials(new SymmetricSecurityKey(Convert.FromBase64String(scene.PublicKey)), SecurityAlgorithms.HmacSha256),
            Claims(email, scene.Key));

        var bad = new Dictionary<string, string?>
        {
            ["missing"] = null,
            ["garbage"] = "a.b.c",
            ["unsigned"] = unsigned,
            ["signed with the public key"] = confused,
            ["another signer"] = Sign(Es256(stranger), Claims(email, scene.Key)),
            ["another exercise's key"] = scene.Sign(Claims(email, "another-key")),
            ["no key"] = scene.Sign(Claims(email, scene.Key, without: "key_hash")),
            ["no id"] = scene.Sign(Claims(email, scene.Key, without: "jti")),
            ["no user"] = scene.Sign(Claims(email, scene.Key, without: "sub")),
            ["no email"] = scene.Sign(Claims(email, scene.Key, without: "email")),
            ["another issuer"] = scene.Sign(Claims(email, scene.Key), issuer: "someone"),
            ["another audience"] = scene.Sign(Claims(email, scene.Key), audience: "elsewhere"),
            ["expired"] = scene.Sign(Claims(email, scene.Key), expiresIn: TimeSpan.FromMinutes(-2)),
            ["not issued yet"] = scene.Sign(Claims(email, scene.Key), expiresIn: TimeSpan.FromHours(1)),
            ["issued long ago"] = scene.Sign(Claims(email, scene.Key), lifetime: TimeSpan.FromDays(1)),
            ["no issue time"] = scene.Sign(Claims(email, scene.Key), lifetime: TimeSpan.Zero),
            ["not valid yet"] = scene.Sign(Claims(email, scene.Key), notBefore: DateTime.UtcNow.AddMinutes(5)),
        };

        foreach (var (name, statement) in bad)
        {
            (await RefusalOfAsync(await scene.IssueAsync(statement))).Should().Be(CadenceSignOnRefusals.BadStatement, name);
        }

        // Each refusal is on the exercise's record, with nothing from a statement that could not be believed.
        var logins = await scene.LoginEventsAsync();
        logins.Should().HaveCount(bad.Count).And.OnlyContain(login => login.Contains("\"reason\":\"bad-statement\""));
        logins.Should().NotContain(login => login.Contains("cadence-user-1") || login.Contains(email));

        (await scene.IssueAsync(good)).StatusCode.Should().Be(HttpStatusCode.OK, "the control is accepted");
    }

    [RequiresDockerFact]
    public async Task TheExercisesKeyAlone_SignsNobodyIn_AndAStatementAloneDoesNotEither()
    {
        await using var scene = await SceneAsync();

        (await scene.ClientWithKey(scene.Key).PostAsJsonAsync(IssueRoute, new { })).StatusCode.Should().Be(HttpStatusCode.Conflict);
        var statement = scene.Statement(await scene.EmailOfAsync(scene.World.PersonOf(MatrixRole.Planner)));
        (await scene.ClientWithKey(null).PostAsJsonAsync(IssueRoute, new { statement })).StatusCode
            .Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task SomeoneWithoutAWorkingStaffAccountHere_IsRefusedTheSameWay_AndTheEventSaysWhy()
    {
        await using var scene = await SceneAsync();
        var disabled = scene.World.PersonOf(MatrixRole.Evaluator);
        var locked = scene.World.PersonOf(MatrixRole.LeadController);
        await using (var db = scene.Db())
        {
            await db.People.Where(row => row.Id == disabled)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.DisabledAt, DateTimeOffset.UtcNow));
            await db.People.Where(row => row.Id == locked)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.LockedOutUntil, DateTimeOffset.UtcNow.AddMinutes(10)));
        }

        var elsewhere = await RoleMatrixWorld.SeedAsync(_fixture);
        var cases = new Dictionary<string, string>
        {
            ["nobody@example.com"] = "unknown-email",
            [await scene.EmailOfAsync(elsewhere.PersonOf(MatrixRole.Planner))] = "unknown-email",
            [await scene.EmailOfAsync(disabled)] = "disabled",
            [await scene.EmailOfAsync(locked)] = "locked-out",
            [await scene.EmailOfAsync(scene.World.PersonOf(MatrixRole.OrgAdmin))] = "not-staff-here",
        };

        foreach (var (email, reason) in cases)
        {
            (await RefusalOfAsync(await scene.IssueAsync(scene.Statement(email)))).Should().Be(CadenceSignOnRefusals.NotStaff, reason);
            (await scene.LoginEventsAsync()).Should().Contain(login => login.Contains($"\"reason\":\"{reason}\""));
        }
    }

    [RequiresDockerFact]
    public async Task SomeoneRemovedOrDisabled_AfterTheCodeWasMade_IsRefused()
    {
        await using var scene = await SceneAsync();
        var removed = await scene.CodeForAsync(MatrixRole.Evaluator);
        var disabled = await scene.CodeForAsync(MatrixRole.Planner);
        var renamed = await scene.CodeForAsync(MatrixRole.LeadController);
        await using (var db = scene.Db())
        {
            await db.Enrollments.Where(row => row.Id == scene.World.EvaluatorEnrollmentId).ExecuteDeleteAsync();
            await db.People.Where(row => row.Id == scene.World.PersonOf(MatrixRole.Planner))
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.DisabledAt, DateTimeOffset.UtcNow));
            var newEmail = $"new-{Guid.NewGuid():N}@example.com";
            await db.People.Where(row => row.Id == scene.World.PersonOf(MatrixRole.LeadController))
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.Email, newEmail));
        }

        foreach (var code in new[] { removed, disabled, renamed })
        {
            (await scene.RedeemAsync(code)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }
    }

    [RequiresDockerFact]
    public async Task SwitchedOff_StatementsAndUnusedCodesAreRefused_ButOpenSessionsContinue()
    {
        await using var on = await SceneAsync();
        var token = await on.TokenForAsync(MatrixRole.Planner);
        var unused = await on.CodeForAsync(MatrixRole.Evaluator);
        await using var off = await SceneAsync(enabled: false, on);

        (await RefusalOfAsync(await off.IssueAsync(on.Statement("a@example.com")))).Should().Be(CadenceSignOnRefusals.Off);
        (await on.LoginEventsAsync()).Should().Contain(login => login.Contains("\"reason\":\"sign-on-off\""));
        (await off.RedeemAsync(unused)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await off.ClientWithToken(token).GetAsync("/api/injects")).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task WithoutASiteAddress_NothingIsIssued()
    {
        await using var scene = await SceneAsync(siteUrl: string.Empty);
        var statement = scene.Statement(await scene.EmailOfAsync(scene.World.PersonOf(MatrixRole.Planner)));

        (await RefusalOfAsync(await scene.IssueAsync(statement))).Should().Be(CadenceSignOnRefusals.NoAddress);
    }

    [RequiresDockerFact]
    public async Task TheSession_StaysInItsExercise_AndHasNoOrganizationPowers()
    {
        await using var scene = await SceneAsync();
        var person = scene.World.PersonOf(MatrixRole.Planner);
        var other = await RoleMatrixWorld.SeedAsync(_fixture, organizationId: scene.World.OrganizationId);
        await using (var db = _fixture.CreateContext())
        {
            db.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(),
                ExerciseId = other.ExerciseId,
                PersonId = person,
                Role = EnrollmentRoles.Planner,
                CreatedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync();
            await db.People.Where(row => row.Id == person).ExecuteUpdateAsync(set => set.SetProperty(row => row.OrgRole, "orgAdmin"));
        }

        var client = scene.ClientWithToken(await scene.TokenForAsync(MatrixRole.Planner));

        var assignments = await client.GetStringAsync("/api/staff/assignments");
        assignments.Should().Contain(scene.World.ExerciseId.ToString()).And.NotContain(other.ExerciseId.ToString());
        (await client.PostAsJsonAsync("/api/staff/active-exercise", new { exerciseId = other.ExerciseId })).StatusCode
            .Should().Be(HttpStatusCode.Forbidden);
        (await client.PostAsync("/api/staff/org-scope", null)).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        // Being a planner of the other exercise too gives this session nothing there, nor in the organization.
        var otherExercise = $"/api/org/exercises/{other.ExerciseId}";
        foreach (var refused in new[]
        {
            await client.GetAsync("/api/org/exercises"),
            await client.PostAsJsonAsync("/api/org/exercises", new { name = "Another" }),
            await client.PatchAsJsonAsync(otherExercise, new { name = "Renamed" }),
            await client.PostAsync($"{otherExercise}/archive", null),
            await client.PostAsync($"/api/staff/persona-templates/{Guid.NewGuid()}/archive", null),
        })
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden, refused.RequestMessage!.RequestUri!.ToString());
        }

        (await client.GetAsync($"{otherExercise}/enrollments")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await client.GetAsync($"/api/org/exercises/{scene.World.ExerciseId}/enrollments")).StatusCode
            .Should().Be(HttpStatusCode.OK, "its own exercise is still the planner's to run");

        // The same person with an ordinary sign-in can still do all of it.
        var (_, ordinary) = await scene.World.StaffTokenAsync(person, scene.World.ExerciseId, EnrollmentRoles.Planner);
        (await scene.ClientWithToken(ordinary).GetStringAsync("/api/staff/assignments")).Should().Contain(other.ExerciseId.ToString());
        (await scene.ClientWithToken(ordinary).PatchAsJsonAsync(otherExercise, new { name = "Renamed" })).StatusCode
            .Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task RenewingTheSession_NeverGoesPastItsEnd()
    {
        await using var scene = await SceneAsync();
        var body = await scene.SignInAsync(MatrixRole.Planner);
        var end = DateTimeOffset.UtcNow.AddMinutes(20);
        await using (var db = scene.Db())
        {
            await db.Sessions.Where(row => row.SignInMethod == Session.CadenceSignInMethod && row.ExerciseId == scene.World.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.EndsAt, end));
        }

        var renewed = await scene.ClientWithKey(null)
            .PostAsJsonAsync("/api/auth/refresh", new { refreshToken = body.GetProperty("refreshToken").GetString() });

        renewed.StatusCode.Should().Be(HttpStatusCode.OK, await renewed.Content.ReadAsStringAsync());
        await using var after = scene.Db();
        var session = await after.Sessions.SingleAsync(row => row.SignInMethod != null && row.ExerciseId == scene.World.ExerciseId);
        session.ExpiresAt.Should().Be(end);
        session.RefreshExpiresAt.Should().Be(end);
    }

    [RequiresDockerFact]
    public async Task AnOpenLiveConnection_IsClosed_WhenItsSessionEnds()
    {
        await using var scene = await SceneAsync();
        var ending = await scene.TokenForAsync(MatrixRole.Planner);
        var continuing = await scene.TokenForAsync(MatrixRole.Evaluator);

        // Only the end moves: the access token stays valid, so nothing else can be what closes the connection.
        await using (var db = scene.Db())
        {
            await db.Sessions.Where(row => row.StaffUserId == scene.World.PersonOf(MatrixRole.Planner) && row.SignInMethod != null)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.EndsAt, DateTimeOffset.UtcNow.AddSeconds(5)));
        }

        await using var first = scene.LiveConnection(ending);
        await using var second = scene.LiveConnection(continuing);
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        first.Closed += _ =>
        {
            closed.TrySetResult();
            return Task.CompletedTask;
        };
        await first.StartAsync();
        await second.StartAsync();

        await closed.Task.WaitAsync(TimeSpan.FromSeconds(30));

        second.State.Should().Be(HubConnectionState.Connected);
    }

    // ---- helpers ----

    private static SigningCredentials Es256(ECDsa key) => new(new ECDsaSecurityKey(key), SecurityAlgorithms.EcdsaSha256)
    {
        CryptoProviderFactory = new CryptoProviderFactory { CacheSignatureProviders = false },
    };

    private static Dictionary<string, object> Claims(string email, string key, string? without = null)
    {
        var claims = new Dictionary<string, object>
        {
            ["sub"] = "cadence-user-1",
            ["email"] = email,
            ["jti"] = Guid.NewGuid().ToString(),
            ["key_hash"] = SessionTokens.Hash(key),
        };
        claims.Remove(without ?? string.Empty);
        return claims;
    }

    private static string Sign(
        SigningCredentials credentials,
        Dictionary<string, object> claims,
        string issuer = "cadence",
        string audience = "pulse-sign-on",
        TimeSpan? expiresIn = null,
        TimeSpan? lifetime = null,
        DateTime? notBefore = null)
    {
        var expires = DateTime.UtcNow + (expiresIn ?? TimeSpan.FromMinutes(1));
        return new JsonWebTokenHandler { SetDefaultTimesOnTokenCreation = false }.CreateToken(new SecurityTokenDescriptor
        {
            Issuer = issuer,
            Audience = audience,
            Expires = expires,
            IssuedAt = lifetime == TimeSpan.Zero ? null : expires - (lifetime ?? TimeSpan.FromMinutes(1)),
            NotBefore = notBefore,
            Claims = claims,
            SigningCredentials = credentials,
        });
    }

    private static async Task<string> UrlOfAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("url").GetString()!;

    private static string CodeOf(string url) => url[(url.IndexOf('#', StringComparison.Ordinal) + 1)..];

    private static async Task<string?> RefusalOfAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString();
    }

    private async Task<Scene> SceneAsync(bool enabled = true, Scene? same = null, string siteUrl = SiteUrl)
    {
        var world = same?.World ?? await RoleMatrixWorld.SeedAsync(_fixture);
        var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var publicKey = Convert.ToBase64String(signer.ExportSubjectPublicKeyInfo());
        using var retired = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var retiredKey = retired.ExportSubjectPublicKeyInfoPem();
        var host = new RoleMatrixHost(_fixture.ConnectionString!);
        var app = host.WithWebHostBuilder(builder => builder
            .UseSetting("CadenceLink:Enabled", "true")
            .UseSetting("CadenceSignOn:Enabled", enabled ? "true" : "false")
            .UseSetting("CadenceSignOn:PublicKeys:0", retiredKey)
            .UseSetting("CadenceSignOn:PublicKeys:1", publicKey)
            .UseSetting("Authentication:FrontendBaseUrl", siteUrl));
        var scene = new Scene(_fixture, host, app, world, signer, publicKey) { Key = same?.Key ?? string.Empty };
        if (same is null)
        {
            var controller = scene.ClientWithToken((await world.TokenForAsync(MatrixRole.Controller))!);
            var made = await controller.PostAsync(CadenceLinkEndpoints.StaffRoute, null);
            scene.Key = (await made.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("key").GetString()!;
        }

        return scene;
    }

    private sealed class Scene(
        MsSqlContainerFixture fixture,
        RoleMatrixHost host,
        WebApplicationFactory<Program> app,
        RoleMatrixWorld world,
        ECDsa signer,
        string publicKey) : IAsyncDisposable
    {
        public RoleMatrixWorld World => world;

        public string Key { get; set; } = string.Empty;

        public string PublicKey => publicKey;

        public HttpClient ClientWithKey(string? key)
        {
            var client = app.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("http://api.example.com/") });
            if (key is not null)
            {
                client.DefaultRequestHeaders.Add(CadenceLinkMiddleware.KeyHeaderName, key);
            }

            return client;
        }

        public HttpClient ClientWithToken(string token)
        {
            var client = app.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{world.Hostname}/") });
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
            return client;
        }

        public HubConnection LiveConnection(string token) => new HubConnectionBuilder()
            .WithUrl(new Uri(app.Server.BaseAddress, "hubs/exercise"), options =>
            {
                options.HttpMessageHandlerFactory = _ => app.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
                options.AccessTokenProvider = () => Task.FromResult<string?>(token);
            })
            .Build();

        public string Sign(
            Dictionary<string, object> claims,
            string issuer = "cadence",
            string audience = "pulse-sign-on",
            TimeSpan? expiresIn = null,
            TimeSpan? lifetime = null,
            DateTime? notBefore = null) =>
            CadenceSignOnTests.Sign(Es256(signer), claims, issuer, audience, expiresIn, lifetime, notBefore);

        public string Statement(string email) => Statement(email, out _);

        public string Statement(string email, out Guid reference)
        {
            var claims = Claims(email, Key);
            reference = Guid.Parse((string)claims["jti"]);
            return Sign(claims);
        }

        public Task<HttpResponseMessage> IssueAsync(string? statement) =>
            ClientWithKey(Key).PostAsJsonAsync(IssueRoute, new { statement });

        public Task<HttpResponseMessage> RedeemAsync(string? code) =>
            ClientWithKey(null).PostAsJsonAsync(CadenceLinkEndpoints.SignOnRoute, new { code });

        public async Task<string> CodeForAsync(MatrixRole role)
        {
            var response = await IssueAsync(Statement(await EmailOfAsync(world.PersonOf(role))));
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            return CodeOf(await UrlOfAsync(response));
        }

        public async Task<JsonElement> SignInAsync(MatrixRole role)
        {
            var response = await RedeemAsync(await CodeForAsync(role));
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }

        public async Task<string> TokenForAsync(MatrixRole role) => (await SignInAsync(role)).GetProperty("token").GetString()!;

        public PulseDbContext Db() => new(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(fixture.ConnectionString).Options,
            new ExerciseContext { CurrentExerciseId = world.ExerciseId });

        public async Task<string> EmailOfAsync(Guid personId)
        {
            await using var db = Db();
            var email = await db.People.Where(row => row.Id == personId).Select(row => row.Email).SingleAsync();
            if (email is null)
            {
                email = $"staff-{personId:N}@example.com";
                await db.People.Where(row => row.Id == personId).ExecuteUpdateAsync(set => set.SetProperty(row => row.Email, email));
            }

            return email;
        }

        public async Task<List<string>> LoginEventsAsync()
        {
            await using var db = Db();
            return await db.TelemetryEvents.Where(row => row.EventType == "login").Select(row => row.Payload!).ToListAsync();
        }

        public async ValueTask DisposeAsync()
        {
            await app.DisposeAsync();
            await host.DisposeAsync();
            signer.Dispose();
        }
    }
}
