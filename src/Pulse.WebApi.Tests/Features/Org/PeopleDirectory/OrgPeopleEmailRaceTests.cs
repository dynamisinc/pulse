namespace Pulse.WebApi.Tests.Features.Org.PeopleDirectory;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// #884 on the READ_COMMITTED_SNAPSHOT database (production isolation) — the email change against a concurrent claim of
/// the same address. The change's pre-check passes; then, before it saves, another person of the organization takes the
/// address and commits. The <c>(OrganizationId, Email)</c> unique index must refuse the change with
/// <c>409 email-in-use</c> and NOTHING of it may land: no email, no voided link, no revoked session, no audit. (The
/// sign-in-versus-email-change race is the "email-change" arm of <c>PersonRowSerializationTests</c>.)
/// </summary>
[Collection(MsSqlRcsiCollection.Name)]
public sealed class OrgPeopleEmailRaceTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public OrgPeopleEmailRaceTests(MsSqlRcsiFixture rcsi)
    {
        ArgumentNullException.ThrowIfNull(rcsi);
        _fixture = rcsi.Sql;
        _world = new CredentialTestWorld(_fixture);
    }

    [RequiresDockerFact]
    public async Task AnAddressClaimedAfterThePreCheck_Is409EmailInUse_AndTheChangeWritesNothing()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (admin, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (session, _, _) = await _world.SeedStaffSessionAsync(admin, exerciseId: null, Person.OrgAdminRole);
        var (target, targetEmail) = await _world.SeedPersonAsync(org);
        var exercise = await _world.SeedExerciseAsync(org);
        await _world.SeedEnrollmentAsync(exercise, target, "planner");
        var (targetSession, _, _) = await _world.SeedStaffSessionAsync(target, exercise, "planner");
        var invite = await _world.IssueAsync(CredentialTokenPurposes.Invite, target, org);
        var contested = $"contested.{Guid.NewGuid():N}@example.com";

        // The competing claim lands just before the change's session sweep: after its locks and its pre-check, before
        // its save. A NEW person (another row) is inserted with the address, so no person-row lock is in its way.
        var hook = new BeforeSweepHook(async () =>
        {
            await using var claim = _world.ReadContext();
            claim.People.Add(new Person
            {
                Id = Guid.NewGuid(),
                OrganizationId = org,
                DisplayName = "Claimant",
                Email = contested,
                CreatedAt = DateTimeOffset.UtcNow,
            });
            await claim.SaveChangesAsync();
        });

        var (service, _, context) = OrgPeopleServiceKit.For(_fixture, session, admin, org, hook);
        await using (context)
        {
            var result = await service.UpdateAsync(target, new UpdateOrgPersonRequest { Email = contested });
            hook.Fired.Should().BeTrue("the claim landed inside the change, after its pre-check");
            result.Outcome.Should().Be(OrgPeopleOutcome.Conflict);
            result.Error.Should().Be(OrgPeopleService.EmailInUseError);
        }

        await using var read = _world.ReadContext();
        (await read.People.AsNoTracking().SingleAsync(p => p.Id == target)).Email.Should().Be(targetEmail);
        (await read.CredentialTokens.AsNoTracking().SingleAsync(t => t.Id == invite.Token.Id)).UsedAt
            .Should().BeNull("the refused change voided nothing");
        (await read.Sessions.AsNoTracking().SingleAsync(s => s.Id == targetSession)).RevokedAt
            .Should().BeNull("the refused change revoked nothing");
        (await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking().CountAsync(a => a.SubjectPersonId == target))
            .Should().Be(0);
    }
}
