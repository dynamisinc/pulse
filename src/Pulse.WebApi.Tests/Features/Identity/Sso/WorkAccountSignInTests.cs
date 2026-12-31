namespace Pulse.WebApi.Tests.Features.Identity.Sso;

using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sso;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Xunit;

/// <summary>
/// Signing in with a work account on the real host over real SQL, against an identity provider with real signatures: who
/// gets in, as whom, and every way of getting in as somebody else that we could think of.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class WorkAccountSignInTests : IAsyncDisposable
{
    private const string OtherTenant = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    private const string UnknownTenant = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    private const string Site = "https://pulse.example.test";
    private static readonly string Verifier = new('v', 43);

    // Its own for each test, because the domain finds the organization and the database is shared.
    private readonly string _domain;
    private readonly string _email;
    private readonly string _personId = Guid.NewGuid().ToString();
    private readonly FakeIdentityProvider _provider = new();
    private readonly OrgSignInTestKit _kit;
    private readonly string _connectionString;
    private WebApplicationFactory<Program>? _factory;

    public WorkAccountSignInTests(MsSqlContainerFixture fixture)
    {
        _domain = $"d{Guid.NewGuid():N}.gov";
        _email = $"alex@{_domain}";
        _kit = new OrgSignInTestKit(fixture);
        _connectionString = fixture.ConnectionString ?? string.Empty;
    }

    private HttpClient Client => (_factory ??= Host([])).CreateClient(new() { AllowAutoRedirect = false });

    public async ValueTask DisposeAsync()
    {
        if (_factory is not null)
        {
            await _factory.DisposeAsync();
        }

        _provider.Dispose();
    }

    [RequiresDockerFact]
    public async Task Off_OffersNothingAndAnswersNothing()
    {
        _factory = Host(new() { ["Sso:Enabled"] = "false" });

        (await Client.GetStringAsync("/api/auth/sso/methods")).Should().Be("[]");
        (await StartAsync()).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await RedeemAsync("anything")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task UnsafeSettings_TurnItOff_AndLeaveTheRestWorking()
    {
        foreach (var trusted in new[] { FakeIdentityProvider.Tenant + "=gmail.com", string.Empty })
        {
            await using var host = Host(new() { ["Sso:Providers:microsoft:Trusted"] = trusted });
            var client = host.CreateClient();

            (await client.GetStringAsync("/api/auth/sso/methods")).Should().Be("[]");
            (await client.GetAsync("/health")).StatusCode.Should().Be(HttpStatusCode.OK);
        }
    }

    [RequiresDockerFact]
    public async Task AStaffMember_GetsTheirOwnRole_ForTwelveHoursAtMost_AndItIsOnTheRecord()
    {
        (await Client.GetStringAsync("/api/auth/sso/methods")).Should().Contain("Microsoft");
        var (person, exercise) = await StaffAsync();

        var body = await SignInAsync(FakeIdentityProvider.Member(_email.ToUpperInvariant(), _personId));

        body.GetProperty("session").GetProperty("role").GetString().Should().Be("evaluator");
        await using var db = _kit.Context();
        var session = await db.Sessions.SingleAsync(row => row.StaffUserId == person);
        session.ExerciseId.Should().Be(exercise);
        session.SignInMethod.Should().Be(Session.WorkAccountSignInMethod);
        session.EndsAt.Should().BeCloseTo(DateTimeOffset.UtcNow.AddHours(12), TimeSpan.FromMinutes(1));
        (await db.TelemetryEvents.IgnoreQueryFilters().SingleAsync(row => row.ExerciseId == exercise)).Payload
            .Should().Contain("\"method\":\"sso\"");
        (await db.StaffWorkAccounts.SingleAsync(row => row.PersonId == person)).Subject.Should().Be(_personId);
    }

    [RequiresDockerFact]
    public async Task AnOrganizationAdministrator_WorksInTheOrganization()
    {
        var org = await _kit.SeedOrganizationAsync();
        await _kit.SeedPersonAsync(org.Id, _email, orgRole: Person.OrgAdminRole);

        var body = await SignInAsync(FakeIdentityProvider.Member(_email, _personId));

        body.GetProperty("session").GetProperty("scope").GetString().Should().Be("org");
        var client = Client;
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", body.GetProperty("token").GetString());
        (await client.GetAsync("/api/org/exercises")).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task SomeoneWhoseOrganizationIsUnknown_IsToldSo_AndNobodyIsCreated()
    {
        // An administrator elsewhere, one of a look-alike domain, one who is disabled, and staff who are no administrator.
        var org = await _kit.SeedOrganizationAsync();
        await _kit.SeedPersonAsync(org.Id, "admin@city.org", orgRole: Person.OrgAdminRole);
        await _kit.SeedPersonAsync(org.Id, $"admin@not{_domain}", orgRole: Person.OrgAdminRole);
        await _kit.SeedPersonAsync(org.Id, $"former@{_domain}", orgRole: Person.OrgAdminRole, configure: row => row.DisabledAt = DateTimeOffset.UtcNow);
        await _kit.SeedPersonAsync(org.Id, $"staff@{_domain}");

        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId));
        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId), orgSlug: org.Slug);

        await using var db = _kit.Context();
        (await db.People.AnyAsync(row => row.Email == _email)).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task SomeoneNew_WaitsInTheirOwnOrganization_UntilAnAdministratorGivesThemARole()
    {
        var (admin, org) = await AdminAsync();
        var exercise = await _kit.SeedExerciseAsync(org.Id);

        await WaitsAsync(FakeIdentityProvider.Member(_email, _personId));
        await WaitsAsync(FakeIdentityProvider.Member(_email, _personId));

        await using var db = _kit.Context();
        var person = await db.People.SingleAsync(row => row.Email == _email);
        person.OrganizationId.Should().Be(org.Id);
        person.OrgRole.Should().BeNull();
        person.PasswordHash.Should().BeNull();
        (await db.Sessions.AnyAsync(row => row.StaffUserId == person.Id)).Should().BeFalse();
        (await PeopleAsync(admin))[0].Should().Be((_email, true));

        await _kit.SeedPersonAsync(org.Id, $"aaa@{_domain}");
        (await PeopleAsync(admin))[0].Should().Be((_email, true), "whoever waits comes first");

        // Seeded as the enrollment screen does it: the role and the staff facet.
        db.StaffUsers.Add(new StaffUser
        {
            Id = person.Id, OrganizationId = org.Id, ExternalSubject = $"pulse|{person.Id:N}", DisplayName = "Alex", CreatedAt = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync();
        await WaitsAsync(FakeIdentityProvider.Member(_email, _personId));
        await _kit.SeedEnrollmentAsync(exercise, person.Id, "evaluator");

        (await SignInAsync(FakeIdentityProvider.Member(_email, _personId))).GetProperty("session").GetProperty("role").GetString()
            .Should().Be("evaluator");
        (await PeopleAsync(admin)).Should().Contain((_email, false));
    }

    [RequiresDockerFact]
    public async Task SomeoneWaiting_CanBeMadeAnAdministrator()
    {
        var (admin, _) = await AdminAsync();
        await WaitsAsync(FakeIdentityProvider.Member(_email, _personId));
        var person = await WaitingIdAsync();

        (await admin.PatchAsJsonAsync($"/api/org/people/{person}", new { isOrgAdmin = true })).StatusCode.Should().Be(HttpStatusCode.OK);

        (await SignInAsync(FakeIdentityProvider.Member(_email, _personId)))
            .GetProperty("session").GetProperty("scope").GetString().Should().Be("org");
    }

    [RequiresDockerTheory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SomeoneWhomAnAdministratorDisabledOrDeleted_DoesNotComeBackByThemselves(bool delete)
    {
        var (admin, _) = await AdminAsync();
        await WaitsAsync(FakeIdentityProvider.Member(_email, _personId));
        var route = $"/api/org/people/{await WaitingIdAsync()}";

        var response = delete ? await admin.DeleteAsync(route) : await admin.PatchAsJsonAsync(route, new { disabled = true });

        response.IsSuccessStatusCode.Should().BeTrue();
        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId));
        (await PeopleAsync(admin)).Should().NotContain((_email, true));
    }

    [RequiresDockerFact]
    public async Task WithSeveralOrganizations_TheAddressSaysWhereTheyWait()
    {
        var (_, first) = await AdminAsync();
        var second = await _kit.SeedOrganizationAsync();
        await _kit.SeedPersonAsync(second.Id, $"admin2@{_domain}", orgRole: Person.OrgAdminRole);

        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId));
        await WaitsAsync(FakeIdentityProvider.Member(_email, _personId), second.Slug);

        await using var db = _kit.Context();
        (await db.People.SingleAsync(row => row.Email == _email)).OrganizationId.Should().Be(second.Id).And.NotBe(first.Id);
    }

    [RequiresDockerFact]
    public async Task SomeoneInTheDirectoryWithoutARole_IsConnected_AndNobodyElseIsUnderThatAddress()
    {
        var org = await _kit.SeedOrganizationAsync();
        await using (var seed = _kit.Context())
        {
            seed.People.Add(new Person
            {
                Id = Guid.NewGuid(), OrganizationId = org.Id, DisplayName = "Player", Email = _email, CreatedAt = DateTimeOffset.UtcNow,
            });
            await seed.SaveChangesAsync();
        }

        await WaitsAsync(FakeIdentityProvider.Member(_email, _personId));
        await RefusedAsync(FakeIdentityProvider.Member(_email, "somebody-else"));

        await using var db = _kit.Context();
        (await db.People.CountAsync(row => row.Email == _email)).Should().Be(1);
        (await db.StaffWorkAccounts.SingleAsync(row => row.Email == _email)).Subject.Should().Be(_personId);
    }

    [RequiresDockerFact]
    public async Task TwoTabsOfSomeoneNew_AddThemOnce()
    {
        await AdminAsync();
        var tickets = new[]
        {
            await TicketAsync(FakeIdentityProvider.Member(_email, _personId)), await TicketAsync(FakeIdentityProvider.Member(_email, _personId)),
        };

        var responses = await Task.WhenAll(tickets.Select(ticket => RedeemAsync(ticket)));

        responses.Should().OnlyContain(response => response.StatusCode == HttpStatusCode.Forbidden);
        await using var db = _kit.Context();
        (await db.People.CountAsync(row => row.Email == _email)).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task AfterTheFirstTime_TheProvidersIdDecides_NotTheAddress()
    {
        var (person, _) = await StaffAsync();
        await SignInAsync(FakeIdentityProvider.Member(_email, _personId));

        // Alex marries and gets a new address. Then the old address goes to somebody else.
        (await PersonOfAsync(FakeIdentityProvider.Member($"new.{_email}", _personId))).Should().Be(person);
        await RefusedAsync(FakeIdentityProvider.Member(_email, Guid.NewGuid().ToString()));
        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId.ToUpperInvariant() + "x"));

        await using var db = _kit.Context();
        (await db.OrgAuditEvents.IgnoreQueryFilters().CountAsync(row => row.SubjectPersonId == person && row.Payload.Contains("other-work-account")))
            .Should().Be(2);
    }

    [RequiresDockerFact]
    public async Task AnAccountHandedToSomeoneElse_NoLongerOpensForThePreviousOwner()
    {
        var (person, _) = await StaffAsync();
        await SignInAsync(FakeIdentityProvider.Member(_email, _personId));
        var sam = $"sam.{Guid.NewGuid():N}@agency.gov";
        await ChangeAsync(person, row => row.Email = sam);

        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId));
        (await PersonOfAsync(FakeIdentityProvider.Member(sam, "sam-" + _personId))).Should().Be(person);
        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId));
    }

    [RequiresDockerFact]
    public async Task ADisabledPerson_IsRefused_AndEnablingThemLetsThemConnectAnotherAccount()
    {
        var (admin, person) = await AdminAndPersonAsync();
        await SignInAsync(FakeIdentityProvider.Member(_email, _personId));

        (await admin.PatchAsJsonAsync($"/api/org/people/{person}", new { disabled = true })).IsSuccessStatusCode.Should().BeTrue();
        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId));

        (await admin.PatchAsJsonAsync($"/api/org/people/{person}", new { disabled = false })).IsSuccessStatusCode.Should().BeTrue();
        (await PersonOfAsync(FakeIdentityProvider.Member(_email, "new-" + _personId))).Should().Be(person);
    }

    [RequiresDockerFact]
    public async Task SomeoneInSeveralOrganizations_Chooses_UnlessTheAddressSaysWhich()
    {
        var (first, firstExercise) = await StaffAsync();
        var org = await _kit.SeedOrganizationAsync();
        var second = await _kit.SeedPersonAsync(org.Id, _email, orgRole: Person.OrgAdminRole);

        (await PersonOfAsync(FakeIdentityProvider.Member(_email, _personId), org.Slug)).Should().Be(second);
        (await PersonOfAsync(FakeIdentityProvider.Member(_email, _personId), site: HostnameOf(firstExercise))).Should().Be(first);

        var choice = await SignInAsync(FakeIdentityProvider.Member(_email, _personId), "no-such-organization");
        choice.GetProperty("choose").GetArrayLength().Should().Be(2);
        var chosen = await Client.PostAsJsonAsync(
            "/api/auth/staff/login/choose", new { choiceToken = choice.GetProperty("choiceToken").GetString(), orgSlug = org.Slug });
        chosen.StatusCode.Should().Be(HttpStatusCode.OK);

        await using var db = _kit.Context();
        (await db.Sessions.Where(row => row.StaffUserId == second).ToListAsync())
            .Should().HaveCount(2).And.OnlyContain(row => row.SignInMethod == "sso" && row.EndsAt != null);
        (await db.StaffWorkAccounts.CountAsync(row => row.Subject == _personId)).Should().Be(2);
    }

    [RequiresDockerFact]
    public async Task SomeoneAlreadyConnected_IsNeverSomebodyElseInTheSameOrganization()
    {
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org.Id);
        var alex = await _kit.SeedPersonAsync(org.Id, _email);
        await _kit.SeedEnrollmentAsync(exercise, alex, "evaluator");
        var bossEmail = $"boss.{_email}";
        await _kit.SeedPersonAsync(org.Id, bossEmail, orgRole: Person.OrgAdminRole);
        await SignInAsync(FakeIdentityProvider.Member(_email, _personId));

        // Alex's directory now gives them the address of an administrator who has never connected. It belongs to older people
        // in more organizations than one sign-in looks at.
        for (var i = 0; i < 6; i++)
        {
            var older = await _kit.SeedPersonAsync((await _kit.SeedOrganizationAsync()).Id, bossEmail, orgRole: Person.OrgAdminRole);
            await ChangeAsync(older, row => row.CreatedAt = DateTimeOffset.UtcNow.AddYears(-1));
        }

        (await PersonOfAsync(FakeIdentityProvider.Member(bossEmail, _personId), org.Slug)).Should().Be(alex);

        await using var db = _kit.Context();
        var boss = await db.People.SingleAsync(row => row.OrganizationId == org.Id && row.Email == bossEmail);
        (await db.StaffWorkAccounts.AnyAsync(row => row.PersonId == boss.Id)).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task ChangingTheAddressAndBack_DoesNotBringTheConnectionBack()
    {
        var (admin, person) = await AdminAndPersonAsync();
        await SignInAsync(FakeIdentityProvider.Member(_email, _personId));

        foreach (var email in new[] { $"sam.{_email}", _email })
        {
            (await admin.PatchAsJsonAsync($"/api/org/people/{person}", new { email })).IsSuccessStatusCode.Should().BeTrue();
        }

        (await PersonOfAsync(FakeIdentityProvider.Member(_email, "new-" + _personId))).Should().Be(person);
        await RefusedAsync(FakeIdentityProvider.Member(_email, _personId));
    }

    [RequiresDockerFact]
    public async Task TwoAccountsAtTheSameMoment_OnlyOneIsConnected()
    {
        var (person, _) = await StaffAsync();
        var tickets = new List<string>();
        for (var i = 0; i < 4; i++)
        {
            tickets.Add(await TicketAsync(FakeIdentityProvider.Member(_email, $"{i}-{_personId}")));
        }

        var answers = await Task.WhenAll(tickets.Select(ticket => RedeemAsync(ticket)));

        answers.Should().ContainSingle(answer => answer.StatusCode == HttpStatusCode.OK);
        await using var db = _kit.Context();
        (await db.StaffWorkAccounts.CountAsync(row => row.PersonId == person)).Should().Be(1);
        (await db.Sessions.CountAsync(row => row.StaffUserId == person)).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task TwoTabsAtTheSameMoment_BothSignIn()
    {
        var (person, _) = await StaffAsync();
        var ticket = await TicketAsync(FakeIdentityProvider.Member(_email, _personId));

        var answers = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => RedeemAsync(ticket)));

        answers.Should().OnlyContain(answer => answer.StatusCode == HttpStatusCode.OK);
        await using var db = _kit.Context();
        (await db.StaffWorkAccounts.CountAsync(row => row.PersonId == person)).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task TheBrowserGoesBackToTheSiteItCameFrom_AndOnlyToOneOfOurs()
    {
        var (_, exercise) = await StaffAsync();
        var hostname = HostnameOf(exercise);

        (await LocationAsync(hostname)).Should().StartWith($"https://{hostname}/staff/sso#ticket=");
        foreach (var other in new[] { null, "evil.example.net", "pulse.example.test", "https://evil.example.net/", "evil.example.net/x" })
        {
            (await LocationAsync(other)).Should().StartWith($"{Site}/staff/sso#ticket=", other);
        }
    }

    [RequiresDockerFact]
    public async Task PeopleTheSettingsDoNotTrust_AreTurnedAway()
    {
        await StaffAsync();
        foreach (var (claim, value) in new (string, object?)[]
        {
            ("tid", UnknownTenant),
            ("tid", null),
            ("tid", OtherTenant),
            ("acct", 1),
            ("acct", null),
            ("idp", $"https://sts.windows.net/{UnknownTenant}/"),
            ("preferred_username", "alex_agency.gov#EXT#@agency.gov"),
            ("oid", null),
            ("email", "alex@sub.agency.gov"),
            ("email", "alex@evil.com@agency.gov"),
        })
        {
            var claims = FakeIdentityProvider.Member(_email, _personId);
            claims[claim] = value;
            (await CallbackAsync(await StartUrlAsync(), claims)).Should().StartWith("error=", $"{claim} is {value ?? "missing"}");
        }
    }

    [RequiresDockerFact]
    public async Task ATokenThatIsNotExactlyRight_IsRefused()
    {
        await StaffAsync();
        foreach (var (why, change) in new Dictionary<string, Action<SecurityTokenDescriptor>>
        {
            ["unsigned"] = token => token.SigningCredentials = null,
            ["signed by someone else"] = token => token.SigningCredentials = Rsa(FakeIdentityProvider.NewKey("key-1")),
            ["signed with an unknown key"] = token => token.SigningCredentials = Rsa(FakeIdentityProvider.NewKey("key-2")),
            ["a shared secret"] = token => token.SigningCredentials = new(
                new SymmetricSecurityKey(new byte[64]) { KeyId = "key-1" }, SecurityAlgorithms.HmacSha256),
            ["for another app"] = token => token.Audience = "22222222-2222-2222-2222-222222222222",
            ["from another issuer"] = token => token.Issuer = "https://evil.example/v2.0",
            ["from another tenant's issuer"] = token => token.Issuer = FakeIdentityProvider.IssuerOf(OtherTenant),
            ["expired"] = token =>
            {
                token.NotBefore = DateTime.UtcNow.AddHours(-2);
                token.Expires = DateTime.UtcNow.AddHours(-1);
            },
            ["for another sign-in"] = token => token.Claims["nonce"] = "another",
            ["without a nonce"] = token => token.Claims.Remove("nonce"),
        })
        {
            (await CallbackAsync(await StartUrlAsync(), FakeIdentityProvider.Member(_email, _personId), change))
                .Should().Be("error=failed", why);
        }
    }

    [RequiresDockerFact]
    public async Task AKeyThatBelongsToOneTenant_CannotSignForAnother()
    {
        _provider.KeyIssuer = FakeIdentityProvider.IssuerOf(OtherTenant);

        (await CallbackAsync(await StartUrlAsync(), FakeIdentityProvider.Member(_email))).Should().Be("error=failed");
    }

    [RequiresDockerFact]
    public async Task ATicket_OnlyWorksInTheBrowserThatStarted()
    {
        await StaffAsync();
        var ticket = await TicketAsync(FakeIdentityProvider.Member(_email, _personId));

        foreach (var verifier in new[] { null, string.Empty, new string('x', 43), SsoFlow.ChallengeFor(Verifier) })
        {
            (await Client.PostAsJsonAsync("/api/auth/sso/complete", new { ticket, verifier })).StatusCode
                .Should().Be(HttpStatusCode.Unauthorized);
        }

        (await RedeemAsync(ticket[..^4] + "AAAA")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await RedeemAsync(ticket)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task SomeoneWithNoPassword_CanBeMadeAnAdministrator_OnceTheyHaveSignedIn()
    {
        var (admin, person) = await AdminAndPersonAsync();
        await ChangeAsync(person, row => row.PasswordHash = null);
        async Task<HttpStatusCode> GrantAsync() =>
            (await admin.PatchAsJsonAsync($"/api/org/people/{person}", new { isOrgAdmin = true })).StatusCode;

        (await GrantAsync()).Should().Be(HttpStatusCode.Conflict);
        await SignInAsync(FakeIdentityProvider.Member(_email, _personId));
        (await GrantAsync()).Should().Be(HttpStatusCode.OK);
        (await SignInAsync(FakeIdentityProvider.Member(_email, _personId)))
            .GetProperty("session").GetProperty("scope").GetString().Should().Be("org");
    }

    [RequiresDockerTheory]
    [InlineData("error=access_denied&error_description=AADSTS65004", "error=needs-approval")]
    [InlineData("admin_consent=True&error=access_denied", "error=needs-approval")]
    [InlineData("admin_consent=True&tenant=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "approved=1")]
    [InlineData("", "error=failed")]
    public async Task WhatMicrosoftSaysAboutApproval_ComesInTheAddress_AndGoesBackToThePage(string query, string expected)
    {
        var response = await Client.GetAsync($"/api/auth/sso/callback?{query}");

        response.StatusCode.Should().Be(HttpStatusCode.SeeOther);
        response.Headers.Location!.OriginalString.Should().EndWith("/staff/sso#" + expected).And.StartWith("https://");
    }

    [RequiresDockerFact]
    public async Task ACodeInTheAddress_SignsNobodyIn()
    {
        var form = _provider.SignIn(await StartUrlAsync(), FakeIdentityProvider.Member(_email, _personId));
        var response = await Client.GetAsync(
            $"/api/auth/sso/callback?code={Uri.EscapeDataString(form["code"])}&state={Uri.EscapeDataString(form["state"])}");

        response.Headers.Location!.OriginalString.Should().EndWith("#error=failed");
    }

    [RequiresDockerFact]
    public async Task ACallbackWithoutOurState_OrWithACodeFromAnotherSignIn_Fails()
    {
        var mine = _provider.SignIn(await StartUrlAsync(), FakeIdentityProvider.Member(_email));
        var theirs = _provider.SignIn(await StartUrlAsync(), FakeIdentityProvider.Member(_email, "mallory"));

        (await PostCallbackAsync(new() { ["code"] = mine["code"] })).Should().Be("error=failed");
        (await PostCallbackAsync(new() { ["code"] = theirs["code"], ["state"] = mine["state"] })).Should().Be("error=failed");
        (await PostCallbackAsync(new() { ["error"] = "access_denied", ["state"] = mine["state"] })).Should().Be("error=declined");
    }

    [RequiresDockerFact]
    public async Task AProviderThatIsDown_IsSaidSo()
    {
        _provider.IsDown = true;

        (await StartAsync()).StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    private static SigningCredentials Rsa(SecurityKey key) => new(key, SecurityAlgorithms.RsaSha256);

    private static string HostnameOf(Guid exercise) => $"signin-{exercise:N}.example.com";

    private WebApplicationFactory<Program> Host(Dictionary<string, string?> settings) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("ConnectionStrings:DefaultConnection", _connectionString);
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Authentication:FrontendBaseUrl"] = Site,
                ["Sso:Enabled"] = "true",
                ["Sso:CallbackUrl"] = FakeIdentityProvider.CallbackUrl,
                ["Sso:Providers:microsoft:Authority"] = FakeIdentityProvider.Authority,
                ["Sso:Providers:microsoft:ClientId"] = FakeIdentityProvider.ClientId,
                ["Sso:Providers:microsoft:ClientSecret"] = FakeIdentityProvider.ClientSecret,
                ["Sso:Providers:microsoft:Trusted"] = $"{FakeIdentityProvider.Tenant}=agency.gov,{_domain}; {OtherTenant}=city.org",
            }).AddInMemoryCollection(settings));
            builder.ConfigureServices(services =>
                services.AddHttpClient(SsoFlow.HttpClientName).ConfigurePrimaryHttpMessageHandler(() => _provider));
        });

    private async Task<(Guid Person, Guid Exercise)> StaffAsync()
    {
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org.Id);
        var person = await _kit.SeedPersonAsync(org.Id, _email);
        await _kit.SeedEnrollmentAsync(exercise, person, "evaluator");
        return (person, exercise);
    }

    private async Task<(HttpClient Admin, Guid Person)> AdminAndPersonAsync()
    {
        var org = await _kit.SeedOrganizationAsync();
        var person = await _kit.SeedPersonAsync(org.Id, _email);
        await _kit.SeedEnrollmentAsync(await _kit.SeedExerciseAsync(org.Id), person);
        return (await AdminOfAsync(org.Id), person);
    }

    private async Task<HttpClient> AdminOfAsync(Guid organizationId)
    {
        var adminEmail = $"admin.{_email}";
        await _kit.SeedPersonAsync(organizationId, adminEmail, orgRole: Person.OrgAdminRole);
        var admin = Client;
        admin.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", (await SignInAsync(FakeIdentityProvider.Member(adminEmail, "admin-" + _personId))).GetProperty("token").GetString());
        return admin;
    }

    private async Task ChangeAsync(Guid person, Action<Person> change)
    {
        await using var db = _kit.Context();
        change(await db.People.SingleAsync(row => row.Id == person));
        await db.SaveChangesAsync();
    }

    private async Task<HttpResponseMessage> StartAsync(string? site = null)
    {
        var client = Client;
        if (site is not null)
        {
            client.DefaultRequestHeaders.Add("X-Pulse-Site", site);
        }

        return await client.PostAsJsonAsync(
            "/api/auth/sso/start", new { provider = "microsoft", challenge = SsoFlow.ChallengeFor(Verifier) });
    }

    private async Task<string> StartUrlAsync(string? site = null)
    {
        var response = await StartAsync(site);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("url").GetString()!;
    }

    private async Task<string> LocationAsync(string? site)
    {
        var form = _provider.SignIn(await StartUrlAsync(site), FakeIdentityProvider.Member(_email, _personId));
        var response = await Client.PostAsync("/api/auth/sso/callback", new FormUrlEncodedContent(form));
        response.StatusCode.Should().Be(HttpStatusCode.SeeOther);
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        return response.Headers.Location!.OriginalString;
    }

    private Task<string> CallbackAsync(
        string url, Dictionary<string, object?> claims, Action<SecurityTokenDescriptor>? change = null) =>
        PostCallbackAsync(_provider.SignIn(url, claims, change));

    private async Task<string> PostCallbackAsync(Dictionary<string, string> form)
    {
        var response = await Client.PostAsync("/api/auth/sso/callback", new FormUrlEncodedContent(form));
        response.StatusCode.Should().Be(HttpStatusCode.SeeOther);
        return response.Headers.Location!.OriginalString.Split('#')[1];
    }

    private async Task<string> TicketAsync(Dictionary<string, object?> claims)
    {
        var fragment = await CallbackAsync(await StartUrlAsync(), claims);
        fragment.Should().StartWith("ticket=");
        return fragment["ticket=".Length..];
    }

    private Task<HttpResponseMessage> RedeemAsync(string ticket, string? orgSlug = null, string? site = null)
    {
        var client = Client;
        if (site is not null)
        {
            client.DefaultRequestHeaders.Add("X-Pulse-Site", site);
        }

        return client.PostAsJsonAsync("/api/auth/sso/complete", new { ticket, verifier = Verifier, orgSlug });
    }

    private async Task<JsonElement> SignInAsync(Dictionary<string, object?> claims, string? orgSlug = null, string? site = null)
    {
        var response = await RedeemAsync(await TicketAsync(claims), orgSlug, site);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private async Task<Guid> PersonOfAsync(Dictionary<string, object?> claims, string? orgSlug = null, string? site = null) =>
        (await SignInAsync(claims, orgSlug, site)).GetProperty("session").GetProperty("personId").GetGuid();

    private Task RefusedAsync(Dictionary<string, object?> claims, string? orgSlug = null) =>
        TurnedAwayAsync(claims, orgSlug, SsoEndpoints.NotStaffCode);

    private Task WaitsAsync(Dictionary<string, object?> claims, string? orgSlug = null) =>
        TurnedAwayAsync(claims, orgSlug, SsoEndpoints.WaitingCode);

    private async Task TurnedAwayAsync(Dictionary<string, object?> claims, string? orgSlug, string code)
    {
        var response = await RedeemAsync(await TicketAsync(claims), orgSlug);
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString().Should().Be(code);
    }

    private async Task<(HttpClient Admin, (Guid Id, string Slug, string Name) Org)> AdminAsync()
    {
        var org = await _kit.SeedOrganizationAsync();
        return (await AdminOfAsync(org.Id), org);
    }

    private async Task<Guid> WaitingIdAsync()
    {
        await using var db = _kit.Context();
        return (await db.People.SingleAsync(row => row.Email == _email)).Id;
    }

    private static async Task<List<(string? Email, bool IsWaiting)>> PeopleAsync(HttpClient admin) =>
        [.. (await admin.GetFromJsonAsync<JsonElement>("/api/org/people")).GetProperty("items").EnumerateArray()
            .Select(row => (row.GetProperty("email").GetString(), row.GetProperty("waitingForAccess").GetBoolean()))];
}
