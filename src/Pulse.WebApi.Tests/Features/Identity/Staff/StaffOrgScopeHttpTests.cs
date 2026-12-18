namespace Pulse.WebApi.Tests.Features.Identity.Staff;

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
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// identity-auth-roles/27 (#835) over the REAL <c>Program</c> host: <c>GET</c> / <c>POST /api/staff/org-scope</c> (the live
/// org-admin flag and the return to org scope, behind <c>StaffWorldSessionFilter</c>) and the host-implied organization of
/// a slugless <c>POST /api/auth/staff/login</c> (the endpoint passes the host-resolved exercise to the org sign-in).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class StaffOrgScopeHttpTests
{
    private const string LoginRoute = "/api/auth/staff/login";
    private const string OrgScopeRoute = "/api/staff/org-scope";

    private readonly MsSqlContainerFixture _fixture;
    private readonly OrgSignInTestKit _kit;

    public StaffOrgScopeHttpTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _kit = new OrgSignInTestKit(fixture);
    }

    [RequiresDockerFact]
    public async Task OrgAdmin_InsideAnExercise_ReturnsToOrgScope_204_AndTheSessionIsOrgScopeOrgAdmin()
    {
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org.Id);
        var email = OrgSignInTestKit.NewEmail();
        var admin = await _kit.SeedPersonAsync(org.Id, email, orgRole: Person.OrgAdminRole);
        await _kit.SeedEnrollmentAsync(exercise, admin, "planner");

        using var host = new Host(_fixture.ConnectionString!);
        using var client = Authorized(host, await LoginAsync(host, new { orgSlug = org.Slug, email, password = OrgSignInTestKit.Password }));
        (await client.PostAsJsonAsync("/api/staff/active-exercise", new { exerciseId = exercise.ToString() })).StatusCode
            .Should().Be(HttpStatusCode.OK);
        (await SessionAsync(client)).GetProperty("scope").GetString().Should().Be("exercise");

        (await IsOrgAdminAsync(client)).Should().BeTrue("the console offers Back to organization from inside the exercise");

        using (var back = await client.PostAsync(OrgScopeRoute, content: null))
        {
            back.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var session = await SessionAsync(client);
        session.GetProperty("scope").GetString().Should().Be("org");
        session.GetProperty("role").GetString().Should().Be(Person.OrgAdminRole);
        session.GetProperty("exerciseId").ValueKind.Should().Be(JsonValueKind.Null);

        using (var again = await client.PostAsync(OrgScopeRoute, content: null))
        {
            again.StatusCode.Should().Be(HttpStatusCode.NoContent, "already at org scope is idempotent");
        }

        (await IsOrgAdminAsync(client)).Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task Planner_Is403NotOrgAdmin_TheFlagIsFalse_AndTheSessionStaysInTheExercise()
    {
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org.Id);
        var email = OrgSignInTestKit.NewEmail();
        var planner = await _kit.SeedPersonAsync(org.Id, email);
        await _kit.SeedEnrollmentAsync(exercise, planner, "planner");

        using var host = new Host(_fixture.ConnectionString!);
        using var client = Authorized(host, await LoginAsync(host, new { orgSlug = org.Slug, email, password = OrgSignInTestKit.Password }));

        (await IsOrgAdminAsync(client)).Should().BeFalse();

        using (var refused = await client.PostAsync(OrgScopeRoute, content: null))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            using var body = JsonDocument.Parse(await refused.Content.ReadAsStringAsync());
            body.RootElement.GetProperty("error").GetString().Should().Be("not-org-admin");
        }

        var session = await SessionAsync(client);
        session.GetProperty("scope").GetString().Should().Be("exercise");
        session.GetProperty("exerciseId").GetString().Should().Be(exercise.ToString());
        session.GetProperty("role").GetString().Should().Be("planner");
    }

    [RequiresDockerFact]
    public async Task NoSession_Is401_OnBothVerbs()
    {
        using var host = new Host(_fixture.ConnectionString!);
        using var client = host.CreateClient();

        (await client.GetAsync(OrgScopeRoute)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await client.PostAsync(OrgScopeRoute, content: null)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task ParticipantSession_IsRefused_OnBothVerbs_AndIsNotTouched()
    {
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org.Id);
        var rawToken = $"participant-{Guid.NewGuid():N}";
        var participant = TestSessions.NewSession(rawToken, exercise, kind: "participant");
        await using (var seed = _kit.Context())
        {
            seed.Sessions.Add(participant);
            await seed.SaveChangesAsync();
        }

        using var host = new Host(_fixture.ConnectionString!);
        using var client = Authorized(host, rawToken);
        foreach (var method in new[] { HttpMethod.Get, HttpMethod.Post })
        {
            using var request = new HttpRequestMessage(method, OrgScopeRoute);
            request.Headers.Host = $"signin-{exercise:N}.example.com";
            using var response = await client.SendAsync(request);
            response.StatusCode.Should().BeOneOf(
                [HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden],
                "{0} {1} is staff-world only — a participant session is refused before the service runs",
                method,
                OrgScopeRoute);
        }

        await using var read = _kit.Context();
        var row = await read.Sessions.SingleAsync(s => s.Id == participant.Id);
        row.ExerciseId.Should().Be(exercise);
        row.Role.Should().Be("participant");
    }

    [RequiresDockerFact]
    public async Task SluglessSignIn_OnAnExerciseHost_IsScopedToItsOrganization_AndLandsOnTheHostExercise()
    {
        // The endpoint passes the host-resolved exercise: a two-org person gets no choice and lands on the host exercise.
        var orgA = await _kit.SeedOrganizationAsync();
        var orgB = await _kit.SeedOrganizationAsync();
        var hostExercise = await _kit.SeedExerciseAsync(orgA.Id);
        var exerciseB = await _kit.SeedExerciseAsync(orgB.Id);
        var email = OrgSignInTestKit.NewEmail();
        var personA = await _kit.SeedPersonAsync(orgA.Id, email);
        var personB = await _kit.SeedPersonAsync(orgB.Id, email);
        await _kit.SeedEnrollmentAsync(hostExercise, personA, "controller");
        await _kit.SeedEnrollmentAsync(exerciseB, personB, "planner");

        using var host = new Host(_fixture.ConnectionString!);
        using var client = host.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, LoginRoute)
        {
            Content = JsonContent.Create(new { email, password = OrgSignInTestKit.Password }),
        };
        request.Headers.Host = $"signin-{hostExercise:N}.example.com";
        using var login = await client.SendAsync(request);

        login.StatusCode.Should().Be(HttpStatusCode.OK);
        using var body = JsonDocument.Parse(await login.Content.ReadAsStringAsync());
        body.RootElement.TryGetProperty("choose", out _).Should().BeFalse("the host implies the organization: no org choice");
        var session = body.RootElement.GetProperty("session");
        session.GetProperty("exerciseId").GetString().Should().Be(hostExercise.ToString());
        session.GetProperty("personId").GetString().Should().Be(personA.ToString());
    }

    private static async Task<JsonElement> SessionAsync(HttpClient client)
    {
        using var response = await client.GetAsync("/api/session");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.Clone();
    }

    private static async Task<bool> IsOrgAdminAsync(HttpClient client)
    {
        using var response = await client.GetAsync(OrgScopeRoute);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("isOrgAdmin").GetBoolean();
    }

    private static async Task<string> LoginAsync(Host host, object body)
    {
        using var client = host.CreateClient();
        using var response = await client.PostAsJsonAsync(LoginRoute, body);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("token").GetString()!;
    }

    private static HttpClient Authorized(Host host, string token)
    {
        var client = host.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private sealed class Host : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

        public Host(string connectionString) => Environment.SetEnvironmentVariable(ConnectionStringEnvVar, connectionString);

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }
}
