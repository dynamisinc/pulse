namespace Pulse.WebApi.Tests.Features.Org.PeopleDirectory;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Ops.Organizations;
using Pulse.WebApi.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// #862 W-002 / F4 — interleavings of the two invite paths #849 and #847 added, against real SQL on READ_COMMITTED_SNAPSHOT
/// (the #858 race fixture: reads never block, so only the locks under test can make a request wait).
/// </summary>
/// <remarks>
/// <para>
/// The duplicate-request tests are staged INSIDE the outer request: the hook fires on its <c>[CredentialTokens]</c> void
/// statement, which runs after the outer request holds the target's person-row lock. The competing request is STARTED there
/// (on its own connection, by a different admin, so the caller lock plays no part) and not awaited. The test asserts it is
/// still waiting a moment later, lets the outer request commit, then awaits it: it must see the outer token and void it,
/// leaving exactly one live invite. Without the target lock the competing request does not wait, runs to commit inside the
/// window, and the "still waiting" assertion fails (the mutation check run in CI, #862).
/// </para>
/// <para>
/// The <c>email-in-use</c> race and the demoted-caller 403 are not lock waits: they are staged at the point where the
/// competing write must land and assert the outcome.
/// </para>
/// </remarks>
[Collection(MsSqlRcsiCollection.Name)]
public sealed class InviteRaceTests
{
    private const string Secret = "invite-race-secret-5c2e";

    /// <summary>How long the competing request is given to finish if nothing blocks it.</summary>
    private static readonly TimeSpan BlockWindow = TimeSpan.FromSeconds(3);

    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public InviteRaceTests(MsSqlRcsiFixture fixture)
    {
        ArgumentNullException.ThrowIfNull(fixture);
        _fixture = fixture.Sql;
        _world = new CredentialTestWorld(_fixture);
    }

    [RequiresDockerFact]
    public async Task ASecondInviteById_WaitsOnTheTargetLock_ThenVoidsTheFirst_LeavingExactlyOneLiveInvite()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (adminA, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (adminB, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (sessionA, _, _) = await _world.SeedStaffSessionAsync(adminA, exerciseId: null, Person.OrgAdminRole);
        var (sessionB, _, _) = await _world.SeedStaffSessionAsync(adminB, exerciseId: null, Person.OrgAdminRole);
        var legacy = await SeedLegacyPersonAsync(org);
        var email = $"race.{Guid.NewGuid():N}@example.com";

        Task<OrgInviteOutcome>? competing = null;
        var blocked = false;
        var hook = new BeforeCommandHook(IsTokenStatement, async () =>
        {
            competing = Task.Run(async () =>
            {
                var (other, _, otherContext) = OrgInviteServiceKit.Invite(_fixture, sessionB, adminB, org);
                await using (otherContext)
                {
                    return (await other.InvitePersonAsync(legacy, new InviteExistingOrgPersonRequest { Email = email })).Outcome;
                }
            });
            await Task.WhenAny(competing, Task.Delay(BlockWindow));
            blocked = !competing.IsCompleted;
        });

        var (service, _, context) = OrgInviteServiceKit.Invite(_fixture, sessionA, adminA, org, hook);
        await using (context)
        {
            var result = await service.InvitePersonAsync(legacy, new InviteExistingOrgPersonRequest { Email = email });
            result.Outcome.Should().Be(OrgInviteOutcome.Ok);
        }

        hook.Fired.Should().BeTrue("the competing invite was started while this request held the target lock");
        blocked.Should().BeTrue("the competing invite must wait on the target's person-row lock");
        (await competing!.WaitAsync(TimeSpan.FromSeconds(30))).Should().Be(OrgInviteOutcome.Ok, "it proceeds once the first commits");

        await using var read = _world.ReadContext();
        var tokens = await read.CredentialTokens.AsNoTracking().Where(t => t.PersonId == legacy).ToListAsync();
        tokens.Should().HaveCount(2);
        tokens.Count(t => t.UsedAt == null).Should().Be(1, "the second invite voided the first, committed one: never two live links");
    }

    [RequiresDockerFact]
    public async Task ASecondOpsReissue_WaitsOnTheAdminLock_ThenVoidsTheFirst_LeavingExactlyOneLiveInvite()
    {
        var (_, slug, admin, adminEmail) = await SeedPendingFirstAdminAsync();

        Task<OpsOrganizationOutcome>? competing = null;
        var blocked = false;
        var hook = new BeforeCommandHook(IsTokenStatement, async () =>
        {
            competing = Task.Run(async () =>
            {
                var (other, otherContext) = OrgInviteServiceKit.Ops(_fixture, Secret);
                await using (otherContext)
                {
                    return (await other.ReissueAdminInviteAsync(slug, new ReissueAdminInviteRequest { AdminEmail = adminEmail }, Secret)).Outcome;
                }
            });
            await Task.WhenAny(competing, Task.Delay(BlockWindow));
            blocked = !competing.IsCompleted;
        });

        var (service, context) = OrgInviteServiceKit.Ops(_fixture, Secret, hook);
        await using (context)
        {
            var result = await service.ReissueAdminInviteAsync(slug, new ReissueAdminInviteRequest { AdminEmail = adminEmail }, Secret);
            result.Outcome.Should().Be(OpsOrganizationOutcome.Reissued);
        }

        hook.Fired.Should().BeTrue("the competing re-issue was started while this request held the admin's row lock");
        blocked.Should().BeTrue("the competing re-issue must wait on the admin's person-row lock");
        (await competing!.WaitAsync(TimeSpan.FromSeconds(30))).Should().Be(OpsOrganizationOutcome.Reissued);

        await using var read = _world.ReadContext();
        var tokens = await read.CredentialTokens.AsNoTracking().Where(t => t.PersonId == admin).ToListAsync();
        tokens.Should().HaveCount(2);
        tokens.Count(t => t.UsedAt == null).Should().Be(1, "never two live first-admin invites");
    }

    [RequiresDockerFact]
    public async Task TwoInvitesById_OfTwoPeopleWithTheSameAddress_TheLoserIs409EmailInUse_AndWritesNothing()
    {
        // Two different targets, so no lock is shared: the (OrganizationId, Email) unique index arbitrates. The competing
        // invite commits the address while the outer request is between its email change and its save.
        var (org, _) = await _world.SeedOrganizationAsync();
        var (adminA, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (adminB, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (sessionA, _, _) = await _world.SeedStaffSessionAsync(adminA, exerciseId: null, Person.OrgAdminRole);
        var (sessionB, _, _) = await _world.SeedStaffSessionAsync(adminB, exerciseId: null, Person.OrgAdminRole);
        var first = await SeedLegacyPersonAsync(org);
        var second = await SeedLegacyPersonAsync(org);
        var email = $"shared.{Guid.NewGuid():N}@example.com";

        OrgInviteOutcome? competing = null;
        var hook = new BeforeCommandHook(IsTokenStatement, async () =>
        {
            var (other, _, otherContext) = OrgInviteServiceKit.Invite(_fixture, sessionB, adminB, org);
            await using (otherContext)
            {
                competing = (await other.InvitePersonAsync(second, new InviteExistingOrgPersonRequest { Email = email })
                    .WaitAsync(TimeSpan.FromSeconds(30))).Outcome;
            }
        });

        var (service, _, context) = OrgInviteServiceKit.Invite(_fixture, sessionA, adminA, org, hook);
        await using (context)
        {
            var result = await service.InvitePersonAsync(first, new InviteExistingOrgPersonRequest { Email = email });
            hook.Fired.Should().BeTrue();
            competing.Should().Be(OrgInviteOutcome.Ok, "the competing invite took the address first");
            result.Outcome.Should().Be(OrgInviteOutcome.Conflict);
            result.Error.Should().Be(OrgInviteService.EmailInUseError, "the (OrganizationId, Email) unique index arbitrates");
        }

        await using var read = _world.ReadContext();
        (await read.People.AsNoTracking().SingleAsync(p => p.Id == first)).Email.Should().BeNull("the loser rolled back");
        (await read.People.AsNoTracking().SingleAsync(p => p.Id == second)).Email.Should().Be(email);
        (await read.CredentialTokens.AsNoTracking().AnyAsync(t => t.PersonId == first)).Should().BeFalse("the loser issued nothing");
        (await read.CredentialTokens.AsNoTracking().CountAsync(t => t.PersonId == second && t.UsedAt == null)).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task AnInviteById_ByAnAdminDemotedMidRequest_Is403_AndWritesNothing()
    {
        // S-002 (the #840 rule): the caller is re-checked under a lock inside the transaction. The demotion lands just
        // before that locked re-check (the request's first UPDATE of [People]).
        var (org, _) = await _world.SeedOrganizationAsync();
        var (admin, _) = await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        await _world.SeedPersonAsync(org, orgRole: Person.OrgAdminRole); // a second admin, so the demotion is not of the last one
        var (session, _, _) = await _world.SeedStaffSessionAsync(admin, exerciseId: null, Person.OrgAdminRole);
        var legacy = await SeedLegacyPersonAsync(org);

        var hook = new BeforeCommandHook(IsPeopleUpdate, async () =>
        {
            await using var other = _world.ReadContext();
            await other.People.IgnoreQueryFilters().Where(p => p.Id == admin)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.OrgRole, (string?)null));
        });

        var (service, caller, context) = OrgInviteServiceKit.Invite(_fixture, session, admin, org, hook);
        await using (context)
        {
            (await caller.ResolveAsync()).Should().NotBeNull("the caller was an org admin when the request authenticated");
            var result = await service.InvitePersonAsync(legacy, new InviteExistingOrgPersonRequest { Email = $"x.{Guid.NewGuid():N}@example.com" });
            hook.Fired.Should().BeTrue();
            result.Outcome.Should().Be(OrgInviteOutcome.Forbidden, "the caller lost the grant before the invite took its lock");
        }

        await using var read = _world.ReadContext();
        (await read.People.AsNoTracking().SingleAsync(p => p.Id == legacy)).Email.Should().BeNull();
        (await read.CredentialTokens.AsNoTracking().AnyAsync(t => t.PersonId == legacy)).Should().BeFalse();
    }

    private static bool IsPeopleUpdate(string sql) =>
        sql.Contains("UPDATE", StringComparison.Ordinal) && sql.Contains("[People]", StringComparison.Ordinal);

    // The void of the person's outstanding invites (StageIssueAsync), issued after the target's person-row lock.
    private static bool IsTokenStatement(string sql) =>
        sql.Contains("UPDATE", StringComparison.Ordinal) && sql.Contains("[CredentialTokens]", StringComparison.Ordinal);

    /// <summary>A legacy allowlist staffer: a staff facet, NO email and NO Pulse password (the #849 shape).</summary>
    private async Task<Guid> SeedLegacyPersonAsync(Guid org)
    {
        var (id, _) = await _world.SeedPersonAsync(org);
        await using var context = _world.ReadContext();
        await context.People
            .IgnoreQueryFilters()
            .Where(p => p.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(p => p.Email, (string?)null).SetProperty(p => p.PasswordHash, (string?)null));
        return id;
    }

    /// <summary>A provisioned first admin who has not set a password: Pulse-local facet, no password.</summary>
    private async Task<(Guid Org, string Slug, Guid Admin, string Email)> SeedPendingFirstAdminAsync()
    {
        var (org, slug) = await _world.SeedOrganizationAsync();
        var email = $"first.{Guid.NewGuid():N}@example.com";
        var admin = Guid.NewGuid();
        await using var seed = _world.ReadContext();
        seed.People.Add(new Person
        {
            Id = admin,
            OrganizationId = org,
            DisplayName = "First Admin",
            Email = email,
            OrgRole = Person.OrgAdminRole,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        seed.StaffUsers.Add(new StaffUser
        {
            Id = admin,
            OrganizationId = org,
            ExternalSubject = $"{OpsOrganizationService.PulseLocalSubjectPrefix}{admin:N}",
            DisplayName = "First Admin",
            CreatedAt = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
        return (org, slug, admin, email);
    }
}
