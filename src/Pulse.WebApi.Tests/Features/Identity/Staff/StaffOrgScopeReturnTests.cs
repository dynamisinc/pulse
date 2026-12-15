namespace Pulse.WebApi.Tests.Features.Identity.Staff;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.Enrollments;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// identity-auth-roles/27 (#835, decision 2) — <see cref="StaffAssignmentService.ReturnToOrgScopeAsync"/> and
/// <see cref="StaffAssignmentService.GetIsOrgAdminAsync"/> over REAL SQL. The return re-binds an org admin's exercise
/// session to org scope (<c>ExerciseId</c> null, role <c>orgAdmin</c>) with one <see cref="OrgAuditEvent"/>, re-checking the
/// LIVE org-admin grant under the person-row lock; a planner, a demoted or a disabled caller is refused and the session is
/// left exactly as it was. The flag is a live read of the person row.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class StaffOrgScopeReturnTests
{
    private readonly OrgSignInTestKit _kit;

    public StaffOrgScopeReturnTests(MsSqlContainerFixture fixture) => _kit = new OrgSignInTestKit(fixture);

    [RequiresDockerFact]
    public async Task OrgAdmin_InAnExerciseSession_ReturnsToOrgScope_Audited_AndTheHubConnectionsAreCut()
    {
        var world = await SeedAsync(Person.OrgAdminRole);
        var revoker = new RecordingConnectionRevoker();

        await using (var context = _kit.Context())
        {
            (await Service(context, world, revoker).ReturnToOrgScopeAsync()).Should().Be(ReturnToOrgScopeOutcome.Ok);
        }

        await using var read = _kit.Context();
        var session = await read.Sessions.SingleAsync(s => s.Id == world.SessionId);
        session.ExerciseId.Should().BeNull("org scope is the structural null");
        session.Role.Should().Be(Person.OrgAdminRole);
        session.RevokedAt.Should().BeNull("the same session continues — it is re-bound, not replaced");

        var audit = await read.OrgAuditEvents.IgnoreQueryFilters().Where(e => e.OrganizationId == world.OrgId).ToListAsync();
        audit.Should().ContainSingle().Which.Should().Match<OrgAuditEvent>(e =>
            e.Kind == StaffAssignmentService.OrgScopeReturnAuditKind
            && e.Outcome == OrgStaffLoginService.SuccessOutcome
            && e.ActorPersonId == world.PersonId
            && e.SubjectPersonId == world.PersonId
            && e.ExerciseId == world.ExerciseId);

        revoker.Revoked.Should().ContainSingle().Which.Should().Be(
            world.SessionId, "the session's live connections leave the old exercise's groups");
    }

    [RequiresDockerFact]
    public async Task OrgScopeReturn_RequiresOrgAdminUnderTheLock_APlannerIsForbidden_AndTheSessionIsUnchanged()
    {
        // MUTATION GUARD: this is the test that fails if ReturnToOrgScopeAsync's PersonSessionLock.LockIfAuthorizedAsync call
        // is changed to requireOrgAdmin: false — nothing else refuses an enabled, enrolled planner.
        var world = await SeedAsync(orgRole: null);
        var revoker = new RecordingConnectionRevoker();

        await using (var context = _kit.Context())
        {
            (await Service(context, world, revoker).ReturnToOrgScopeAsync()).Should().Be(
                ReturnToOrgScopeOutcome.NotOrgAdmin, "only an org admin may hold an org-scope session");
        }

        await AssertUnchangedAsync(world);
        revoker.Revoked.Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task OrgAdmin_DemotedAfterSwitchingIntoTheExercise_IsForbidden_AndTheSessionIsUnchanged()
    {
        var world = await SeedAsync(Person.OrgAdminRole);
        await using (var demote = _kit.Context())
        {
            var person = await demote.People.SingleAsync(p => p.Id == world.PersonId);
            person.OrgRole = null;
            await demote.SaveChangesAsync();
        }

        await using (var context = _kit.Context())
        {
            (await Service(context, world).ReturnToOrgScopeAsync()).Should().Be(
                ReturnToOrgScopeOutcome.NotOrgAdmin, "the grant is read LIVE under the lock, never from the session");
            (await Service(context, world).GetIsOrgAdminAsync()).Should().BeFalse();
        }

        await AssertUnchangedAsync(world);
    }

    [RequiresDockerFact]
    public async Task DisabledOrgAdmin_IsForbidden_AndTheFlagIsFalse()
    {
        var world = await SeedAsync(Person.OrgAdminRole);
        await using (var disable = _kit.Context())
        {
            var person = await disable.People.SingleAsync(p => p.Id == world.PersonId);
            person.DisabledAt = DateTimeOffset.UtcNow;
            await disable.SaveChangesAsync();
        }

        await using (var context = _kit.Context())
        {
            (await Service(context, world).ReturnToOrgScopeAsync()).Should().Be(ReturnToOrgScopeOutcome.NotOrgAdmin);
            (await Service(context, world).GetIsOrgAdminAsync()).Should().BeFalse("a disabled person holds no grant");
        }

        await AssertUnchangedAsync(world);
    }

    [RequiresDockerFact]
    public async Task OrgAdmin_AlreadyAtOrgScope_IsAnIdempotentOk_WithNoAudit()
    {
        var world = await SeedAsync(Person.OrgAdminRole, orgScopeSession: true);

        await using (var context = _kit.Context())
        {
            (await Service(context, world).ReturnToOrgScopeAsync()).Should().Be(ReturnToOrgScopeOutcome.Ok);
        }

        await using var read = _kit.Context();
        var session = await read.Sessions.SingleAsync(s => s.Id == world.SessionId);
        session.ExerciseId.Should().BeNull();
        session.Role.Should().Be(Person.OrgAdminRole);
        (await read.OrgAuditEvents.IgnoreQueryFilters().CountAsync(e => e.OrganizationId == world.OrgId))
            .Should().Be(0, "nothing changed, so nothing is audited");
    }

    [RequiresDockerFact]
    public async Task NoStaffSession_IsUnauthenticated_AndTheFlagIsNull()
    {
        await using var context = _kit.Context();
        var service = new StaffAssignmentService(context, new StubCurrentStaffSessionAccessor(null));

        (await service.ReturnToOrgScopeAsync()).Should().Be(ReturnToOrgScopeOutcome.Unauthenticated);
        (await service.GetIsOrgAdminAsync()).Should().BeNull("no staff session reads no flag (the endpoint's 401)");
    }

    [RequiresDockerFact]
    public async Task RevokedSession_IsUnauthenticated_EvenForAnOrgAdmin()
    {
        var world = await SeedAsync(Person.OrgAdminRole);
        await using (var revoke = _kit.Context())
        {
            var session = await revoke.Sessions.SingleAsync(s => s.Id == world.SessionId);
            session.RevokedAt = DateTimeOffset.UtcNow;
            await revoke.SaveChangesAsync();
        }

        await using (var context = _kit.Context())
        {
            (await Service(context, world).ReturnToOrgScopeAsync()).Should().Be(ReturnToOrgScopeOutcome.Unauthenticated);
        }

        await using var read = _kit.Context();
        (await read.Sessions.SingleAsync(s => s.Id == world.SessionId)).ExerciseId.Should().Be(world.ExerciseId);
    }

    [RequiresDockerFact]
    public async Task AnotherPersonsSession_IsUnauthenticated_AndIsNotTouched()
    {
        var caller = await SeedAsync(Person.OrgAdminRole);
        var other = await SeedAsync(Person.OrgAdminRole);

        await using (var context = _kit.Context())
        {
            var service = new StaffAssignmentService(
                context,
                new StubCurrentStaffSessionAccessor(new CurrentStaffSession { SessionId = other.SessionId, StaffUserId = caller.PersonId }));
            (await service.ReturnToOrgScopeAsync()).Should().Be(ReturnToOrgScopeOutcome.Unauthenticated);
        }

        await AssertUnchangedAsync(other);
    }

    [RequiresDockerFact]
    public async Task IsOrgAdminFlag_IsTrueForAnOrgAdmin_AndFalseForAPlanner()
    {
        var admin = await SeedAsync(Person.OrgAdminRole);
        var planner = await SeedAsync(orgRole: null);

        await using var context = _kit.Context();
        (await Service(context, admin).GetIsOrgAdminAsync()).Should().BeTrue();
        (await Service(context, planner).GetIsOrgAdminAsync()).Should().BeFalse();
    }

    private static StaffAssignmentService Service(PulseDbContext context, World world, RecordingConnectionRevoker? revoker = null) =>
        new(
            context,
            new StubCurrentStaffSessionAccessor(new CurrentStaffSession { SessionId = world.SessionId, StaffUserId = world.PersonId }),
            revoker);

    private async Task AssertUnchangedAsync(World world)
    {
        await using var read = _kit.Context();
        var session = await read.Sessions.SingleAsync(s => s.Id == world.SessionId);
        session.ExerciseId.Should().Be(world.ExerciseId, "a refused return leaves the session's exercise exactly as it was");
        session.Role.Should().Be("planner");
        (await read.OrgAuditEvents.IgnoreQueryFilters().CountAsync(e => e.OrganizationId == world.OrgId))
            .Should().Be(0, "a refusal writes no success audit");
    }

    /// <summary>
    /// An organization, one exercise, a person (with <paramref name="orgRole"/>) holding a planner enrollment on it, and a
    /// live staff session of theirs bound to that exercise as planner (or, with <paramref name="orgScopeSession"/>, at org
    /// scope already).
    /// </summary>
    private async Task<World> SeedAsync(string? orgRole, bool orgScopeSession = false)
    {
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org.Id);
        var person = await _kit.SeedPersonAsync(org.Id, OrgSignInTestKit.NewEmail(), orgRole: orgRole);
        await _kit.SeedEnrollmentAsync(exercise, person, "planner");

        var session = TestSessions.NewSession($"org-scope-{Guid.NewGuid():N}", exercise, kind: "staff");
        session.StaffUserId = person;
        session.PersonId = person;
        session.PrincipalId = person.ToString();
        session.ActingHumanId = person.ToString();
        session.Role = "planner";
        if (orgScopeSession)
        {
            session.ExerciseId = null;
            session.Role = Person.OrgAdminRole;
        }

        await using (var seed = _kit.Context())
        {
            seed.Sessions.Add(session);
            await seed.SaveChangesAsync();
        }

        return new World(org.Id, exercise, person, session.Id);
    }

    private sealed record World(Guid OrgId, Guid ExerciseId, Guid PersonId, Guid SessionId);
}
