namespace Pulse.WebApi.Tests.Features.Org.PeopleDirectory;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Xunit;

/// <summary>
/// identity-auth-roles/31 (#886): a staff member changes their OWN display name through <c>PATCH /api/staff/me</c> (and
/// reads it through <c>GET /api/staff/me</c>), through the REAL <c>Program</c> pipeline against real SQL. Covers the ACs
/// "Edit my name" (every staff role), "Validation", "Own person only", "Disabled or deleted" and "Dynamis note". The
/// participant and read-only refusals are the role matrix's <c>PATCH /api/staff/me</c> row (<c>RoleMatrixTests</c>).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class StaffProfileTests
{
    private static readonly Uri MeUri = new(OrgPeopleEndpoints.StaffProfileRoute, UriKind.Relative);
    private static readonly Uri SessionUri = new("/api/session", UriKind.Relative);

    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public StaffProfileTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _world = new CredentialTestWorld(fixture);
    }

    [RequiresDockerTheory]
    [InlineData("planner")]
    [InlineData("controller")]
    [InlineData("evaluator")]
    [InlineData(Person.OrgAdminRole)]
    public async Task EveryStaffRole_ChangesItsOwnName_OnThePersonAndTheFacet_Audited_AndStaysSignedIn(string role)
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var isOrgAdmin = role == Person.OrgAdminRole;
        var (me, _) = await _world.SeedPersonAsync(org, orgRole: isOrgAdmin ? Person.OrgAdminRole : null);
        if (!isOrgAdmin)
        {
            await _world.SeedEnrollmentAsync(exercise, me, role);
        }

        var (sessionId, token, _) = await _world.SeedStaffSessionAsync(me, isOrgAdmin ? null : exercise, role);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, token);

        using (var response = await client.PatchAsJsonAsync(MeUri, new { displayName = "  Jordan Self  " }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("displayName").GetString()
                .Should().Be("Jordan Self", "the name is trimmed, and the answer is the new profile");
        }

        using (var read = await client.GetAsync(MeUri))
        {
            read.StatusCode.Should().Be(HttpStatusCode.OK);
            (await read.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("displayName").GetString().Should().Be("Jordan Self");
        }

        await using (var db = _world.ReadContext())
        {
            (await db.People.AsNoTracking().SingleAsync(p => p.Id == me)).DisplayName.Should().Be("Jordan Self");
            (await db.StaffUsers.AsNoTracking().SingleAsync(u => u.Id == me)).DisplayName
                .Should().Be("Jordan Self", "the AAR exports and the staff directories read the facet's name");
            var audit = await db.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().SingleAsync(a => a.SubjectPersonId == me);
            audit.Kind.Should().Be(OrgPeopleService.DisplayNameChangedKind);
            audit.OrganizationId.Should().Be(org);
            audit.ActorPersonId.Should().Be(me, "the person changed their own name");
            audit.Payload.Should().Contain($"\"actorRole\":\"{role}\"").And.Contain("\"selfService\":true")
                .And.NotContain("Jordan", "the audit carries no name");
            (await db.Sessions.AsNoTracking().SingleAsync(s => s.Id == sessionId)).RevokedAt
                .Should().BeNull("a name is not a credential: nothing is revoked");
        }

        using var probe = await client.GetAsync(SessionUri);
        probe.StatusCode.Should().Be(HttpStatusCode.OK, "a name change signs no one out");
    }

    [RequiresDockerFact]
    public async Task InvalidNames_AreA400_AMissingNameIsInvalidRequest_AndANoOpWritesNothing()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (me, _) = await _world.SeedPersonAsync(org);
        await _world.SeedEnrollmentAsync(exercise, me, "planner");
        var (_, token, _) = await _world.SeedStaffSessionAsync(me, exercise, "planner");

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, token);

        foreach (var name in new[] { string.Empty, "   ", new string('n', Person.MaxDisplayNameLength + 1) })
        {
            await AssertErrorAsync(
                await client.PatchAsJsonAsync(MeUri, new { displayName = name }), HttpStatusCode.BadRequest, StaffProfileService.InvalidDisplayNameError);
        }

        using (var maxLength = await client.PatchAsJsonAsync(MeUri, new { displayName = new string('m', Person.MaxDisplayNameLength) }))
        {
            maxLength.StatusCode.Should().Be(HttpStatusCode.OK, "exactly 200 characters is allowed");
        }

        await AssertErrorAsync(
            await client.PatchAsync(MeUri, new StringContent("{}", Encoding.UTF8, "application/json")),
            HttpStatusCode.BadRequest,
            StaffProfileService.InvalidRequestError);

        int auditsBefore;
        await using (var before = _world.ReadContext())
        {
            auditsBefore = await before.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == me);
        }

        using (var noOp = await client.PatchAsJsonAsync(MeUri, new { displayName = "  " + new string('m', Person.MaxDisplayNameLength) + " " }))
        {
            noOp.StatusCode.Should().Be(HttpStatusCode.OK, "the same name (after trimming) is a no-op, answered with the profile");
        }

        await using var db = _world.ReadContext();
        auditsBefore.Should().Be(1, "only the one real change was audited");
        (await db.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == me))
            .Should().Be(auditsBefore, "neither a refused nor a no-op change is audited");
    }

    [RequiresDockerFact]
    public async Task ACaseOnlyCorrection_IsARealChange_WrittenAndAudited()
    {
        // Sonnet review 1: the database collation is case-insensitive; the no-op test must not be.
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (me, _) = await _world.SeedPersonAsync(org);
        await _world.SeedEnrollmentAsync(exercise, me, "controller");
        var (_, token, _) = await _world.SeedStaffSessionAsync(me, exercise, "controller");

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, token);
        using (var lower = await client.PatchAsJsonAsync(MeUri, new { displayName = "tom bull" }))
        {
            lower.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var cased = await client.PatchAsJsonAsync(MeUri, new { displayName = "Tom Bull" }))
        {
            cased.StatusCode.Should().Be(HttpStatusCode.OK);
            (await cased.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("displayName").GetString().Should().Be("Tom Bull");
        }

        await using var db = _world.ReadContext();
        (await db.People.AsNoTracking().SingleAsync(p => p.Id == me)).DisplayName.Should().Be("Tom Bull");
        (await db.StaffUsers.AsNoTracking().SingleAsync(u => u.Id == me)).DisplayName.Should().Be("Tom Bull");
        (await db.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == me))
            .Should().Be(2, "both changes were real and audited");
    }

    [RequiresDockerFact]
    public async Task TheRoute_OnlyEverTouchesTheCallersOwnPerson_AnIdInTheBodyIsIgnored()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (otherOrg, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (me, _) = await _world.SeedPersonAsync(org);
        var (colleague, _) = await _world.SeedPersonAsync(org);
        var (foreign, _) = await _world.SeedPersonAsync(otherOrg);
        await _world.SeedEnrollmentAsync(exercise, me, "controller");
        var (_, token, _) = await _world.SeedStaffSessionAsync(me, exercise, "controller");

        string colleagueName;
        string foreignName;
        await using (var before = _world.ReadContext())
        {
            colleagueName = (await before.People.AsNoTracking().SingleAsync(p => p.Id == colleague)).DisplayName;
            foreignName = (await before.People.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.Id == foreign)).DisplayName;
        }

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, token);

        foreach (var target in new[] { colleague, foreign })
        {
            using var response = await client.PatchAsJsonAsync(
                MeUri, new { displayName = "Hijacked", id = target, personId = target, staffUserId = target });
            response.StatusCode.Should().Be(HttpStatusCode.OK, "the body's ids are not part of the contract");
        }

        await using var db = _world.ReadContext();
        (await db.People.AsNoTracking().SingleAsync(p => p.Id == me)).DisplayName.Should().Be("Hijacked", "only the caller's own name moved");
        (await db.People.AsNoTracking().SingleAsync(p => p.Id == colleague)).DisplayName.Should().Be(colleagueName);
        (await db.StaffUsers.AsNoTracking().SingleAsync(u => u.Id == colleague)).DisplayName.Should().NotBe("Hijacked");
        (await db.People.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.Id == foreign)).DisplayName.Should().Be(foreignName);
        (await db.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.OrganizationId == otherOrg)).Should().Be(0);
        (await db.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == colleague)).Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task ADisabledOrDeletedPerson_IsRefused_AndNothingIsWritten()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (disabled, _) = await _world.SeedPersonAsync(org);
        var (deleted, _) = await _world.SeedPersonAsync(org);
        await _world.SeedEnrollmentAsync(exercise, disabled, "planner");
        await _world.SeedEnrollmentAsync(exercise, deleted, "planner");
        var (_, disabledToken, _) = await _world.SeedStaffSessionAsync(disabled, exercise, "planner");
        var (_, deletedToken, _) = await _world.SeedStaffSessionAsync(deleted, exercise, "planner");

        // The session outlives the change in this seed (no sweep ran): the conditional write is the guard.
        await using (var seed = _fixture.CreateContext())
        {
            await seed.People.IgnoreQueryFilters().Where(p => p.Id == disabled)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.DisabledAt, DateTimeOffset.UtcNow));
            await seed.People.IgnoreQueryFilters().Where(p => p.Id == deleted)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.DeletedAt, DateTimeOffset.UtcNow));
        }

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        foreach (var token in new[] { disabledToken, deletedToken })
        {
            using var client = CredentialTestWorld.CreateClient(factory, token);
            using var response = await client.PatchAsJsonAsync(MeUri, new { displayName = "Still Here" });
            response.StatusCode.Should().BeOneOf(
                [HttpStatusCode.Forbidden, HttpStatusCode.Unauthorized], "a disabled or deleted person may not change anything");
        }

        await using var db = _world.ReadContext();
        (await db.People.IgnoreQueryFilters().AsNoTracking().CountAsync(p => (p.Id == disabled || p.Id == deleted) && p.DisplayName == "Still Here"))
            .Should().Be(0);
        (await db.StaffUsers.IgnoreQueryFilters().AsNoTracking().CountAsync(u => (u.Id == disabled || u.Id == deleted) && u.DisplayName == "Still Here"))
            .Should().Be(0);
        (await db.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == disabled || a.SubjectPersonId == deleted))
            .Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task DynamisLinked_IsTrueForAProviderSubject_AndFalseForAPulseLocalOne()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (linked, _) = await _world.SeedPersonAsync(org);      // seeded with an "idp|…" subject
        var (local, _) = await _world.SeedPersonAsync(org);
        await using (var seed = _fixture.CreateContext())
        {
            await seed.StaffUsers.IgnoreQueryFilters().Where(u => u.Id == local)
                .ExecuteUpdateAsync(set => set.SetProperty(u => u.ExternalSubject, $"pulse|{local:N}"));
        }

        await _world.SeedEnrollmentAsync(exercise, linked, "evaluator");
        await _world.SeedEnrollmentAsync(exercise, local, "evaluator");
        var (_, linkedToken, _) = await _world.SeedStaffSessionAsync(linked, exercise, "evaluator");
        var (_, localToken, _) = await _world.SeedStaffSessionAsync(local, exercise, "evaluator");

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        foreach (var (token, expected) in new[] { (linkedToken, true), (localToken, false) })
        {
            using var client = CredentialTestWorld.CreateClient(factory, token);
            using var response = await client.GetAsync(MeUri);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("dynamisLinked").GetBoolean().Should().Be(expected);
        }
    }

    [RequiresDockerFact]
    public async Task NoSession_Is401()
    {
        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory);
        using var get = await client.GetAsync(MeUri);
        using var patch = await client.PatchAsJsonAsync(MeUri, new { displayName = "Anonymous" });
        get.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        patch.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task BothRoutes_AnswerNoStore()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (me, _) = await _world.SeedPersonAsync(org);
        await _world.SeedEnrollmentAsync(exercise, me, "planner");
        var (_, token, _) = await _world.SeedStaffSessionAsync(me, exercise, "planner");

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, token);
        using var get = await client.GetAsync(MeUri);
        using var patch = await client.PatchAsJsonAsync(MeUri, new { displayName = "No Store" });
        foreach (var response in new[] { get, patch })
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.CacheControl!.NoStore.Should().BeTrue("the answer is the caller's personal data");
        }
    }

    private static async Task AssertErrorAsync(HttpResponseMessage response, HttpStatusCode status, string error)
    {
        using (response)
        {
            response.StatusCode.Should().Be(status);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString().Should().Be(error);
        }
    }
}
