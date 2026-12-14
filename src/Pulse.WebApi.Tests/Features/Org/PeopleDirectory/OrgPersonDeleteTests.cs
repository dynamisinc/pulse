namespace Pulse.WebApi.Tests.Features.Org.PeopleDirectory;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Enrollments;
using Pulse.WebApi.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Features.Identity.Enrollments;
using Xunit;

/// <summary>
/// identity-auth-roles/30 (#885) — an org admin deletes a person through <c>DELETE /api/org/people/{personId}</c>, through
/// the REAL <c>Program</c> pipeline against real SQL. A soft delete: the row and its display name stay (D-885-1, history
/// keeps naming them), the sign-in identity goes (email and password cleared, links voided, every session revoked, org
/// choices removed), every live staff enrollment is soft-deleted with its own XC-004 event, and the person leaves the
/// directory. Covers the ACs "Delete", "Sign-in identity cleared", "Enrollments removed", "History kept", "Re-invite",
/// "Self", "Peer admins (W5)", "Last planner", "Lead released" and the foreign-org / already-deleted bare 404.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class OrgPersonDeleteTests
{
    private static readonly Uri LoginUri = new("/api/auth/staff/login", UriKind.Relative);
    private static readonly Uri RefreshUri = new("/api/auth/refresh", UriKind.Relative);
    private static readonly Uri SessionUri = new("/api/session", UriKind.Relative);
    private static readonly Uri InviteUri = new(OrgPeopleEndpoints.InviteRoute, UriKind.Relative);
    private static readonly Uri ListUri = new(OrgPeopleEndpoints.PeopleRoute, UriKind.Relative);

    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public OrgPersonDeleteTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _world = new CredentialTestWorld(fixture);
    }

    [RequiresDockerFact]
    public async Task Delete_ClearsTheSignInIdentity_RemovesEnrollments_KeepsTheName_AndAuditsIt()
    {
        var (org, slug) = await _world.SeedOrganizationAsync();
        var exerciseA = await _world.SeedExerciseAsync(org);
        var exerciseB = await _world.SeedExerciseAsync(org);
        var (admin, adminToken) = await SeedAdminAsync(org);
        var (target, email) = await _world.SeedPersonAsync(org);
        var enrollmentA = await _world.SeedEnrollmentAsync(exerciseA, target, "controller");
        var enrollmentB = await _world.SeedEnrollmentAsync(exerciseB, target, "evaluator");
        var (_, exerciseToken, exerciseRefresh) = await _world.SeedStaffSessionAsync(target, exerciseA, "controller");
        var invite = await _world.IssueAsync(CredentialTokenPurposes.Invite, target, org);
        await _world.SeedOrgChoiceAsync(target, org);
        string originalName;
        await using (var before = _world.ReadContext())
        {
            originalName = (await before.People.AsNoTracking().SingleAsync(p => p.Id == target)).DisplayName;
        }

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        using (var response = await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(target)))
        {
            response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await AssertAccessAndRefreshDeadAsync(factory, exerciseToken, exerciseRefresh);

        using (var get = await client.GetAsync(OrgPeopleEndpointTests.PersonUri(target)))
        {
            get.StatusCode.Should().Be(HttpStatusCode.NotFound, "a deleted person is gone from the directory");
        }

        using (var list = await client.GetAsync(ListUri))
        {
            list.StatusCode.Should().Be(HttpStatusCode.OK);
            (await list.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items").EnumerateArray()
                .Select(i => i.GetProperty("id").GetString())
                .Should().NotContain(target.ToString(), "the list leaves a deleted person out");
        }

        using (var again = await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(target)))
        {
            again.StatusCode.Should().Be(HttpStatusCode.NotFound, "a deleted person cannot be deleted twice");
        }

        // Every other person-id route treats a deleted person as gone: no re-enable, no new email, no link for them.
        foreach (var (label, call) in new (string, Func<Task<HttpResponseMessage>>)[]
        {
            ("PATCH enable", () => client.PatchAsJsonAsync(OrgPeopleEndpointTests.PersonUri(target), new { disabled = false })),
            ("PATCH email", () => client.PatchAsJsonAsync(OrgPeopleEndpointTests.PersonUri(target), new { email = $"back.{Guid.NewGuid():N}@example.com" })),
            ("POST invite by id", () => client.PostAsJsonAsync(new Uri($"/api/org/people/{target}/invite", UriKind.Relative), new { email = $"byid.{Guid.NewGuid():N}@example.com" })),
            ("POST admin reset", () => client.PostAsync(new Uri($"/api/org/people/{target}/password-reset", UriKind.Relative), content: null)),
        })
        {
            using var refused = await call();
            refused.StatusCode.Should().Be(HttpStatusCode.NotFound, "{0} on a deleted person", label);
        }

        using var anonymous = CredentialTestWorld.CreateClient(factory);
        using (var login = await anonymous.PostAsJsonAsync(LoginUri, new { orgSlug = slug, email, password = CredentialTestWorld.OldPassword }))
        {
            login.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a deleted person cannot sign in");
        }

        using (var slugless = await anonymous.PostAsJsonAsync(LoginUri, new { email, password = CredentialTestWorld.OldPassword }))
        {
            slugless.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "nor through the email-first sign-in with no organization");
        }

        await using var read = _world.ReadContext();
        var person = await read.People.AsNoTracking().SingleAsync(p => p.Id == target);
        person.DeletedAt.Should().NotBeNull();
        person.DisabledAt.Should().NotBeNull("delete also disables, so every existing sign-in and session check refuses them");
        person.Email.Should().BeNull("the sign-in identity is cleared");
        person.PasswordHash.Should().BeNull();
        person.DisplayName.Should().Be(originalName, "D-885-1: history keeps naming them");
        (await read.CredentialTokens.AsNoTracking().SingleAsync(t => t.Id == invite.Token.Id)).UsedAt
            .Should().NotBeNull("an outstanding link is void");
        (await read.CredentialTokens.AsNoTracking().CountAsync(t => t.PersonId == target && t.UsedAt == null))
            .Should().Be(0, "no new link was issued for the deleted person");
        (await read.LoginChoiceCandidates.AsNoTracking().CountAsync(c => c.PersonId == target)).Should().Be(0);

        var enrollments = await read.Enrollments.IgnoreQueryFilters().AsNoTracking()
            .Where(e => e.Id == enrollmentA || e.Id == enrollmentB).ToListAsync();
        enrollments.Should().HaveCount(2, "the rows are kept as history").And.OnlyContain(e => e.DeletedAt != null);
        (await read.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
                .Where(t => t.EventType == EnrollmentService.RevokedEventType && (t.ExerciseId == exerciseA || t.ExerciseId == exerciseB))
                .Select(t => t.ExerciseId).ToListAsync())
            .Should().BeEquivalentTo([exerciseA, exerciseB], "each exercise records its own enrollment revocation");

        var audit = await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
            .SingleAsync(a => a.SubjectPersonId == target && a.Kind == OrgPersonDeletionService.DeletedKind);
        audit.ActorPersonId.Should().Be(admin);
        audit.ExerciseId.Should().BeNull();
        audit.Payload.Should().Contain("\"enrollmentsRemoved\":2").And.Contain("\"tokensVoided\":1").And.Contain("\"sessionsRevoked\":1");
        audit.Payload.Should().NotContain("@", "the audit carries no address");
    }

    [RequiresDockerFact]
    public async Task ReInvitingTheDeletedAddress_CreatesANewPerson_AndLeavesTheDeletedOneAlone()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (_, adminToken) = await SeedAdminAsync(org);
        var (target, email) = await _world.SeedPersonAsync(org);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);
        using (var delete = await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(target)))
        {
            delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var invite = await client.PostAsJsonAsync(InviteUri, new { email, displayName = "Returning Staffer" });
        invite.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await invite.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("created").GetBoolean().Should().BeTrue("the old address belongs to no one now");
        var newId = Guid.Parse(body.GetProperty("personId").GetString()!);
        newId.Should().NotBe(target, "a deleted person is never brought back by an invite");

        await using var read = _world.ReadContext();
        var old = await read.People.AsNoTracking().SingleAsync(p => p.Id == target);
        old.DeletedAt.Should().NotBeNull();
        old.Email.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task Self_Is409_APeerAdminIs409UntilTheirGrantIsRevoked_ThenDeletes()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (admin, adminToken) = await SeedAdminAsync(org);
        var (peer, _) = await SeedAdminAsync(org);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        await AssertErrorAsync(
            await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(admin)),
            HttpStatusCode.Conflict,
            OrgPersonDeletionService.CannotDeleteSelfError);
        await AssertErrorAsync(
            await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(peer)),
            HttpStatusCode.Conflict,
            OrgPeopleService.TargetIsOrgAdminError);

        await using (var read = _world.ReadContext())
        {
            (await read.People.AsNoTracking().Where(p => p.Id == admin || p.Id == peer).ToListAsync())
                .Should().OnlyContain(p => p.DeletedAt == null && p.Email != null, "a refused delete writes nothing");
            (await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.Kind == OrgPersonDeletionService.DeletedKind && a.OrganizationId == org))
                .Should().Be(0);
        }

        using (var revoke = await client.PatchAsJsonAsync(OrgPeopleEndpointTests.PersonUri(peer), new { isOrgAdmin = false }))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var delete = await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(peer));
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent, "once the admin grant is revoked, they are an ordinary person");
    }

    [RequiresDockerFact]
    public async Task TheLastPlannerOfAnExercise_Is409LastPlanner_AndNothingIsWritten()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var other = await _world.SeedExerciseAsync(org);
        var (_, adminToken) = await SeedAdminAsync(org);
        var (planner, email) = await _world.SeedPersonAsync(org);
        var otherEnrollment = await _world.SeedEnrollmentAsync(other, planner, "controller");
        var plannerEnrollment = await _world.SeedEnrollmentAsync(exercise, planner, "planner");
        var (_, plannerToken, _) = await _world.SeedStaffSessionAsync(planner, exercise, "planner");

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        await AssertErrorAsync(
            await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(planner)),
            HttpStatusCode.Conflict,
            EnrollmentService.LastPlannerError);

        await using (var read = _world.ReadContext())
        {
            var person = await read.People.AsNoTracking().SingleAsync(p => p.Id == planner);
            person.DeletedAt.Should().BeNull();
            person.DisabledAt.Should().BeNull();
            person.Email.Should().Be(email);
            (await read.Enrollments.IgnoreQueryFilters().AsNoTracking()
                    .Where(e => e.Id == otherEnrollment || e.Id == plannerEnrollment).ToListAsync())
                .Should().OnlyContain(e => e.DeletedAt == null, "the whole delete rolled back, the other exercise's enrollment too");
            (await read.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
                    .CountAsync(t => (t.ExerciseId == exercise || t.ExerciseId == other) && t.EventType == EnrollmentService.RevokedEventType))
                .Should().Be(0);
        }

        using var plannerClient = CredentialTestWorld.CreateClient(factory, plannerToken);
        using var probe = await plannerClient.GetAsync(SessionUri);
        probe.StatusCode.Should().Be(HttpStatusCode.OK, "a refused delete signs no one out");
    }

    [RequiresDockerFact]
    public async Task DeletingTheLead_ReleasesTheLead_AndTurnsSwampedModeOffAfterCommit()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (admin, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (adminSession, _, _) = await _world.SeedStaffSessionAsync(admin, exerciseId: null, Person.OrgAdminRole);
        var (lead, _) = await _world.SeedPersonAsync(org);
        var enrollment = await _world.SeedEnrollmentAsync(exercise, lead, "controller");
        await using (var seed = _fixture.CreateContext())
        {
            await seed.Database.ExecuteSqlInterpolatedAsync($"UPDATE [Enrollments] SET [IsLead] = 1 WHERE [Id] = {enrollment}");
        }

        var swamped = new RecordingSwampedModeSwitch();
        var (service, context) = OrgPeopleServiceKit.DeletionFor(_fixture, adminSession, admin, org, swamped: swamped);
        await using (context)
        {
            (await service.DeleteAsync(lead)).Outcome.Should().Be(OrgPeopleOutcome.Ok);
        }

        await using var read = _world.ReadContext();
        var row = await read.Enrollments.IgnoreQueryFilters().AsNoTracking().SingleAsync(e => e.Id == enrollment);
        row.IsLead.Should().BeFalse("the lead was released before the row was marked removed");
        row.DeletedAt.Should().NotBeNull();
        (await read.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
                .CountAsync(t => t.ExerciseId == exercise && t.EventType == EnrollmentService.LeadReleasedEventType))
            .Should().Be(1);
        swamped.Calls.Select(c => c.ExerciseId).Should().ContainSingle().Which.Should().Be(exercise);
    }

    [RequiresDockerFact]
    public async Task AForeignOrgPerson_IsTheSameBare404AsAMissingId_AndIsLeftAlone()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (otherOrg, _) = await _world.SeedOrganizationAsync();
        var (_, adminToken) = await SeedAdminAsync(org);
        var (foreign, foreignEmail) = await _world.SeedPersonAsync(otherOrg);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);
        using var foreignResponse = await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(foreign));
        using var missing = await client.DeleteAsync(OrgPeopleEndpointTests.PersonUri(Guid.NewGuid()));

        foreignResponse.StatusCode.Should().Be(HttpStatusCode.NotFound);
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await foreignResponse.Content.ReadAsByteArrayAsync()).Should().Equal(await missing.Content.ReadAsByteArrayAsync());

        await using var read = _world.ReadContext();
        var person = await read.People.AsNoTracking().SingleAsync(p => p.Id == foreign);
        person.DeletedAt.Should().BeNull();
        person.Email.Should().Be(foreignEmail);
    }

    private static async Task AssertErrorAsync(HttpResponseMessage response, HttpStatusCode status, string error)
    {
        using (response)
        {
            response.StatusCode.Should().Be(status);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString().Should().Be(error);
        }
    }

    private static async Task AssertAccessAndRefreshDeadAsync(CredentialProbeFactory factory, string accessToken, string refreshToken)
    {
        using (var old = CredentialTestWorld.CreateClient(factory, accessToken))
        using (var probe = await old.GetAsync(SessionUri))
        {
            probe.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the old access token no longer authenticates");
        }

        using var anonymous = CredentialTestWorld.CreateClient(factory);
        using var refresh = await anonymous.PostAsJsonAsync(RefreshUri, new { refreshToken });
        refresh.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the old refresh token cannot mint a replacement");
    }

    /// <summary>Seeds an enabled org admin (with a staff facet) and a live org-scope session; returns (id, token).</summary>
    private async Task<(Guid Id, string Token)> SeedAdminAsync(Guid org)
    {
        var (admin, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (_, token, _) = await _world.SeedStaffSessionAsync(admin, exerciseId: null, Person.OrgAdminRole);
        return (admin, token);
    }
}
