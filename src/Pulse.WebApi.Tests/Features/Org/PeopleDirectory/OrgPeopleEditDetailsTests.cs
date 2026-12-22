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
using Pulse.WebApi.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Xunit;

/// <summary>
/// identity-auth-roles/29 (#884) — an org admin corrects a person's display name or email through
/// <c>PATCH /api/org/people/{personId}</c>, through the REAL <c>Program</c> pipeline against real SQL. Covers the ACs
/// "Edit display name", "Edit email" (links voided, every session revoked — old access AND refresh tokens 401 — password
/// kept, the new address signs in and the old one is refused, org-sign-in choices removed), "Email in use", "Clearing an
/// email", "Peer admins (W5)", "One change per request" and the foreign-org bare 404.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class OrgPeopleEditDetailsTests
{
    private static readonly Uri LoginUri = new("/api/auth/staff/login", UriKind.Relative);
    private static readonly Uri RefreshUri = new("/api/auth/refresh", UriKind.Relative);
    private static readonly Uri SessionUri = new("/api/session", UriKind.Relative);

    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public OrgPeopleEditDetailsTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _world = new CredentialTestWorld(fixture);
    }

    [RequiresDockerFact]
    public async Task EditName_WritesThePersonAndTheStaffFacet_IsAudited_AndRevokesNothing()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (admin, adminToken) = await SeedAdminAsync(org);
        var (target, _) = await _world.SeedPersonAsync(org);
        var (_, targetToken, _) = await _world.SeedStaffSessionAsync(target, exercise, "controller");
        var invite = await _world.IssueAsync(CredentialTokenPurposes.Invite, target, org);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        using (var response = await PatchAsync(client, target, new { displayName = "  Pat Corrected  " }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("displayName").GetString()
                .Should().Be("Pat Corrected", "the name is trimmed");
        }

        await using (var read = _world.ReadContext())
        {
            (await read.People.AsNoTracking().SingleAsync(p => p.Id == target)).DisplayName.Should().Be("Pat Corrected");
            (await read.StaffUsers.AsNoTracking().SingleAsync(u => u.Id == target)).DisplayName
                .Should().Be("Pat Corrected", "the AAR exports and the staff directories read the facet's name");
            (await read.CredentialTokens.AsNoTracking().SingleAsync(t => t.Id == invite.Token.Id)).UsedAt
                .Should().BeNull("a name is not a credential: no link is voided");
            var audit = await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
                .SingleAsync(a => a.SubjectPersonId == target);
            audit.Kind.Should().Be(OrgPeopleService.DisplayNameChangedKind);
            audit.ActorPersonId.Should().Be(admin);
            audit.ExerciseId.Should().BeNull();
            audit.Payload.Should().Contain("\"sessionsRevoked\":0").And.NotContain("Pat", "the audit carries no name");
        }

        using var targetClient = CredentialTestWorld.CreateClient(factory, targetToken);
        using var probe = await targetClient.GetAsync(SessionUri);
        probe.StatusCode.Should().Be(HttpStatusCode.OK, "a name change signs no one out");
    }

    [RequiresDockerFact]
    public async Task EditEmail_VoidsEveryLink_RevokesEverySession_RemovesOrgChoices_AndKeepsThePasswordForTheNewAddress()
    {
        var (org, slug) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (admin, adminToken) = await SeedAdminAsync(org);
        var (target, oldEmail) = await _world.SeedPersonAsync(org);
        await _world.SeedEnrollmentAsync(exercise, target, "controller");
        var (_, exerciseToken, exerciseRefresh) = await _world.SeedStaffSessionAsync(target, exercise, "controller");
        var invite = await _world.IssueAsync(CredentialTokenPurposes.Invite, target, org);
        var reset = await _world.IssueAsync(CredentialTokenPurposes.Reset, target, org);
        await _world.SeedOrgChoiceAsync(target, org);
        var newEmail = $"Moved.{Guid.NewGuid():N}@Example.com";

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);
        using (var response = await PatchAsync(client, target, new { email = "  " + newEmail + " " }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("email").GetString()
                .Should().Be(newEmail.ToLowerInvariant(), "the address is normalized as at invite and sign-in");
        }

        await AssertAccessAndRefreshDeadAsync(factory, exerciseToken, exerciseRefresh);

        await using (var read = _world.ReadContext())
        {
            (await read.CredentialTokens.AsNoTracking().Where(t => t.Id == invite.Token.Id || t.Id == reset.Token.Id).ToListAsync())
                .Should().HaveCount(2).And.OnlyContain(t => t.UsedAt != null, "a link addressed to the old address is void");
            (await read.LoginChoiceCandidates.AsNoTracking().CountAsync(c => c.PersonId == target))
                .Should().Be(0, "an org choice the old address verified can no longer mint");
            var audit = await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
                .SingleAsync(a => a.SubjectPersonId == target);
            audit.Kind.Should().Be(OrgPeopleService.EmailChangedKind);
            audit.ActorPersonId.Should().Be(admin);
            audit.Payload.Should().Contain("\"sessionsRevoked\":1").And.Contain("\"tokensVoided\":2");
            audit.Payload.Should().NotContain("@", "the audit records neither the old nor the new address");
        }

        using var anonymous = CredentialTestWorld.CreateClient(factory);
        using (var oldLogin = await anonymous.PostAsJsonAsync(LoginUri, new { orgSlug = slug, email = oldEmail, password = CredentialTestWorld.OldPassword }))
        {
            oldLogin.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the old address is no longer anyone's sign-in name");
        }

        using (var newLogin = await anonymous.PostAsJsonAsync(LoginUri, new { orgSlug = slug, email = newEmail, password = CredentialTestWorld.OldPassword }))
        {
            newLogin.StatusCode.Should().Be(HttpStatusCode.OK, "D-884-1: the password is kept, with the new address");
        }
    }

    [RequiresDockerFact]
    public async Task EditEmail_ToAnAddressAnotherPersonHolds_Is409EmailInUse_AndWritesNothing()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (_, adminToken) = await SeedAdminAsync(org);
        var (target, targetEmail) = await _world.SeedPersonAsync(org);
        var (_, takenEmail) = await _world.SeedPersonAsync(org);
        var exercise = await _world.SeedExerciseAsync(org);
        await _world.SeedEnrollmentAsync(exercise, target, "planner");
        await _world.SeedStaffSessionAsync(target, exercise, "planner");

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        await AssertErrorAsync(
            await PatchAsync(client, target, new { email = takenEmail.ToUpperInvariant() }),
            HttpStatusCode.Conflict,
            OrgPeopleService.EmailInUseError);

        // The same address in another case is the person's own address: a no-op, not a conflict.
        using (var same = await PatchAsync(client, target, new { email = targetEmail.ToUpperInvariant() }))
        {
            same.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using var read = _world.ReadContext();
        (await read.People.AsNoTracking().SingleAsync(p => p.Id == target)).Email.Should().Be(targetEmail);
        (await read.Sessions.AsNoTracking().SingleAsync(s => s.PersonId == target || s.StaffUserId == target)).RevokedAt
            .Should().BeNull("a refused or no-op change revokes nothing");
        (await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == target))
            .Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task PeerAdmins_EmailIsRefused_NameIsAllowed_AndAnAdminMayChangeTheirOwnEmail_SigningThemOut()
    {
        var (org, slug) = await _world.SeedOrganizationAsync();
        var (admin, adminToken) = await SeedAdminAsync(org);
        var (peer, _) = await SeedAdminAsync(org);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        await AssertErrorAsync(
            await PatchAsync(client, peer, new { email = $"peer.{Guid.NewGuid():N}@example.com" }),
            HttpStatusCode.Conflict,
            OrgPeopleService.TargetIsOrgAdminError);

        using (var name = await PatchAsync(client, peer, new { displayName = "Peer Renamed" }))
        {
            name.StatusCode.Should().Be(HttpStatusCode.OK, "a peer admin's display name may be corrected");
        }

        var ownNewEmail = $"me.{Guid.NewGuid():N}@example.com";
        using (var own = await PatchAsync(client, admin, new { email = ownNewEmail }))
        {
            own.StatusCode.Should().Be(HttpStatusCode.OK, "an admin may change their own sign-in name");
        }

        await AssertAccessAndRefreshDeadAsync(factory, adminToken, adminToken + "-refresh");

        using var anonymous = CredentialTestWorld.CreateClient(factory);
        using var login = await anonymous.PostAsJsonAsync(LoginUri, new { orgSlug = slug, email = ownNewEmail, password = CredentialTestWorld.OldPassword });
        login.StatusCode.Should().Be(HttpStatusCode.OK, "they sign back in with the new address and the same password");

        await using var read = _world.ReadContext();
        (await read.People.AsNoTracking().SingleAsync(p => p.Id == peer)).Email.Should().NotStartWith("peer.", "the peer's email was not changed");
    }

    [RequiresDockerFact]
    public async Task InvalidValues_AreA400_MoreThanOneChangeIsInvalidRequest_AndANoOpWritesNothing()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (_, adminToken) = await SeedAdminAsync(org);
        var (target, email) = await _world.SeedPersonAsync(org);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        foreach (var name in new[] { string.Empty, "   ", new string('n', Person.MaxDisplayNameLength + 1) })
        {
            await AssertErrorAsync(await PatchAsync(client, target, new { displayName = name }), HttpStatusCode.BadRequest, OrgPeopleService.InvalidDisplayNameError);
        }

        foreach (var address in new[] { string.Empty, "  ", "not-an-email", "two@@example.com", "a b@example.com" })
        {
            await AssertErrorAsync(await PatchAsync(client, target, new { email = address }), HttpStatusCode.BadRequest, OrgPeopleService.InvalidEmailError);
        }

        await AssertErrorAsync(
            await PatchAsync(client, target, new { displayName = "Both", email = "both@example.com" }),
            HttpStatusCode.BadRequest,
            OrgPeopleService.InvalidRequestError);
        await AssertErrorAsync(
            await PatchAsync(client, target, new { displayName = "Both", disabled = true }),
            HttpStatusCode.BadRequest,
            OrgPeopleService.InvalidRequestError);

        string current;
        await using (var before = _world.ReadContext())
        {
            current = (await before.People.AsNoTracking().SingleAsync(p => p.Id == target)).DisplayName;
        }

        using (var noOp = await PatchAsync(client, target, new { displayName = current }))
        {
            noOp.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using var read = _world.ReadContext();
        (await read.People.AsNoTracking().SingleAsync(p => p.Id == target)).Email.Should().Be(email);
        (await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == target))
            .Should().Be(0, "neither a refused nor a no-op change is audited");
    }

    [RequiresDockerFact]
    public async Task ANameOrEmailChange_OfAnotherCustomersPerson_IsTheSameBare404AsAMissingId_AndChangesNothing()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (otherOrg, _) = await _world.SeedOrganizationAsync();
        var (_, adminToken) = await SeedAdminAsync(org);
        var (foreign, foreignEmail) = await _world.SeedPersonAsync(otherOrg);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = CredentialTestWorld.CreateClient(factory, adminToken);

        foreach (var body in new object[] { new { displayName = "Hijacked" }, new { email = $"hijack.{Guid.NewGuid():N}@example.com" } })
        {
            using var foreignResponse = await PatchAsync(client, foreign, body);
            using var missing = await PatchAsync(client, Guid.NewGuid(), body);
            foreignResponse.StatusCode.Should().Be(HttpStatusCode.NotFound);
            missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await foreignResponse.Content.ReadAsByteArrayAsync()).Should().Equal(await missing.Content.ReadAsByteArrayAsync());
        }

        await using var read = _world.ReadContext();
        var after = await read.People.AsNoTracking().SingleAsync(p => p.Id == foreign);
        after.Email.Should().Be(foreignEmail);
        after.DisplayName.Should().NotBe("Hijacked");
        (await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.OrganizationId == otherOrg)).Should().Be(0);
    }

    // ---------------------------------------------------------------- helpers

    private static Task<HttpResponseMessage> PatchAsync(HttpClient client, Guid personId, object body) =>
        client.PatchAsJsonAsync(OrgPeopleEndpointTests.PersonUri(personId), body);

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
