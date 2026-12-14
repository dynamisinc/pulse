namespace Pulse.WebApi.Tests.Features.Org.PeopleDirectory;

using System;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// identity-auth-roles/30 (#885) — the person delete against a concurrent change from another org admin, on the
/// READ_COMMITTED_SNAPSHOT database (production isolation). Admin A is authorized and opens the delete transaction; just
/// before A's first locking statement, admin B commits a change. The interleaving is staged with a command hook, not
/// timing. Two cases: B demotes or disables A (A's delete is 403 and lands nothing), and B grants the target the org-admin
/// role (A's delete reads the target under the lock and refuses a peer admin, W5).
/// </summary>
[Collection(MsSqlRcsiCollection.Name)]
public sealed class OrgPersonDeleteRaceTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public OrgPersonDeleteRaceTests(MsSqlRcsiFixture rcsi)
    {
        ArgumentNullException.ThrowIfNull(rcsi);
        _fixture = rcsi.Sql;
        _world = new CredentialTestWorld(_fixture);
    }

    [RequiresDockerTheory]
    [InlineData("demoted")]
    [InlineData("disabled")]
    public async Task AnAdminWhoLosesTheGrantMidDelete_Is403_AndTheDeleteDoesNotLand(string loss)
    {
        var (org, adminA, sessionA, adminB, sessionB, target, email) = await SeedAsync();

        OrgPeopleOutcome? competing = null;
        var hook = BeforeFirstPeopleUpdate(async () =>
        {
            var (serviceB, _, contextB) = OrgPeopleServiceKit.For(_fixture, sessionB, adminB, org);
            await using (contextB)
            {
                competing = (await serviceB.UpdateAsync(
                    adminA,
                    loss == "demoted" ? new UpdateOrgPersonRequest { IsOrgAdmin = false } : new UpdateOrgPersonRequest { Disabled = true }))
                    .Outcome;
            }
        });

        var (serviceA, contextA) = OrgPeopleServiceKit.DeletionFor(_fixture, sessionA, adminA, org, hook);
        await using (contextA)
        {
            var result = await serviceA.DeleteAsync(target);

            hook.Fired.Should().BeTrue("B's change of A landed inside A's delete");
            competing.Should().Be(OrgPeopleOutcome.Ok, "B's change of A committed first");
            result.Outcome.Should().Be(OrgPeopleOutcome.Forbidden, "A was {0} before A's delete took its lock", loss);
        }

        await AssertTargetUntouchedAsync(target, email);
    }

    [RequiresDockerFact]
    public async Task ATargetGrantedOrgAdminMidDelete_Is409TargetIsOrgAdmin_AndTheDeleteDoesNotLand()
    {
        var (org, adminA, sessionA, adminB, sessionB, target, email) = await SeedAsync();

        OrgPeopleOutcome? competing = null;
        var hook = BeforeFirstPeopleUpdate(async () =>
        {
            var (serviceB, _, contextB) = OrgPeopleServiceKit.For(_fixture, sessionB, adminB, org);
            await using (contextB)
            {
                competing = (await serviceB.UpdateAsync(target, new UpdateOrgPersonRequest { IsOrgAdmin = true })).Outcome;
            }
        });

        var (serviceA, contextA) = OrgPeopleServiceKit.DeletionFor(_fixture, sessionA, adminA, org, hook);
        await using (contextA)
        {
            var result = await serviceA.DeleteAsync(target);

            hook.Fired.Should().BeTrue();
            competing.Should().Be(OrgPeopleOutcome.Ok, "B's grant committed first");
            result.Outcome.Should().Be(OrgPeopleOutcome.Conflict, "the target is read under the lock, after the grant");
            result.Error.Should().Be(OrgPeopleService.TargetIsOrgAdminError);
        }

        await using var read = _world.ReadContext();
        var after = await read.People.AsNoTracking().SingleAsync(p => p.Id == target);
        after.OrgRole.Should().Be(Person.OrgAdminRole, "B's grant stands");
        after.DeletedAt.Should().BeNull("a peer org admin is never deleted (W5)");
        after.Email.Should().Be(email);
    }

    private static BeforeCommandHook BeforeFirstPeopleUpdate(Func<Task> competingWrite) => new(
        sql => sql.Contains("UPDATE", StringComparison.Ordinal) && sql.Contains("[People]", StringComparison.Ordinal),
        competingWrite);

    private async Task<(Guid Org, Guid AdminA, Guid SessionA, Guid AdminB, Guid SessionB, Guid Target, string Email)> SeedAsync()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (adminA, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (adminB, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (target, email) = await _world.SeedPersonAsync(org);
        var (sessionA, _, _) = await _world.SeedStaffSessionAsync(adminA, exerciseId: null, Person.OrgAdminRole);
        var (sessionB, _, _) = await _world.SeedStaffSessionAsync(adminB, exerciseId: null, Person.OrgAdminRole);
        return (org, adminA, sessionA, adminB, sessionB, target, email);
    }

    private async Task AssertTargetUntouchedAsync(Guid target, string email)
    {
        await using var read = _world.ReadContext();
        var after = await read.People.AsNoTracking().SingleAsync(p => p.Id == target);
        after.DeletedAt.Should().BeNull("A's delete did not land");
        after.DisabledAt.Should().BeNull();
        after.Email.Should().Be(email);
        after.PasswordHash.Should().NotBeNull();
        (await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
                .CountAsync(a => a.SubjectPersonId == target && a.Kind == OrgPersonDeletionService.DeletedKind))
            .Should().Be(0, "nothing A attempted is audited as done");
    }
}
