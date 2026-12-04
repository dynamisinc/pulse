namespace Pulse.WebApi.Tests.Features.Identity.Enrollments;

using System;
using System.Data.SqlTypes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.Enrollments;
using Pulse.WebApi.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Features.Org.PeopleDirectory;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// #858 review L5 / round 3 — the deadlock retries, driven by REAL SQL Server deadlocks (<see cref="RealDeadlockHook"/>),
/// never a faked exception. One deadlock: the retry succeeds, and its side effects (telemetry, audit, the post-commit
/// swamped-mode flip) happen exactly ONCE. Two: a clean refusal (409 <c>concurrent-change</c>, or the reset's uniform
/// invalid-token), nothing changed, nothing recorded. Plus one real CROSS-PATH deadlock — an enrollment change against an
/// org-directory change — in which both must end Ok or 409, never a 500.
/// </summary>
[Collection(MsSqlRcsiCollection.Name)]
public sealed class EnrollmentDeadlockRetryTests
{
    private const string LockEnrollmentsOfExercise = "UPDATE [Enrollments] SET [Role] = [Role] WHERE [ExerciseId] = @id;";
    private const string LockPerson = "UPDATE [People] SET [PasswordHash] = [PasswordHash] WHERE [Id] = @id;";
    private const string LockToken = "UPDATE [CredentialTokens] SET [UsedAt] = [UsedAt] WHERE [Id] = @id;";

    private readonly MsSqlContainerFixture _fixture;
    private readonly EnrollmentTestKit _kit;
    private readonly CredentialTestWorld _world;

    public EnrollmentDeadlockRetryTests(MsSqlRcsiFixture rcsi)
    {
        ArgumentNullException.ThrowIfNull(rcsi);
        _fixture = rcsi.Sql;
        _kit = new EnrollmentTestKit(_fixture);
        _world = new CredentialTestWorld(_fixture);
    }

    [RequiresDockerTheory]
    [InlineData(1)]
    [InlineData(2)]
    public async Task Revoke_ThatLosesADeadlock_IsRetriedOnce_WithItsSideEffectsOnce_ThenAnswersAClean409(int deadlocks)
    {
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org);
        await _kit.SeedStaffAsync(org, exercise, "planner");
        var (admin, _) = await _kit.SeedStaffAsync(org, exerciseId: null, orgRole: "orgAdmin");

        // The lead controller: removing them releases the lead, which turns swamped mode off AFTER the commit.
        var (target, enrollment) = await _kit.SeedStaffAsync(org, exercise, "controller", isLead: true);
        var (adminSession, _) = await _kit.SeedStaffSessionAsync(admin, exerciseId: null, "orgAdmin");

        // Before the guard (the first enrollment UPDATE): the competitor holds the exercise's enrollment rows and wants the
        // target's person row, which the revoke has already locked.
        var hook = new RealDeadlockHook(
            _fixture.ConnectionString!,
            sql => sql.Contains("UPDATE", StringComparison.Ordinal) && sql.Contains("[Enrollments]", StringComparison.Ordinal),
            (LockEnrollmentsOfExercise, exercise),
            (LockPerson, target),
            deadlocks);
        var swamped = new RecordingSwampedModeSwitch();
        EnrollmentResult result;
        var (service, context) = _kit.ServiceFor(adminSession, admin, org, exerciseScope: null, swamped: swamped, interceptor: hook);
        await using (context)
        {
            result = await service.RevokeAsync(enrollment);
        }

        await hook.CompetitorsFinishedAsync();
        hook.Fired.Should().Be(deadlocks);

        await using var read = _kit.ReadContext();
        var row = await read.Enrollments.IgnoreQueryFilters().AsNoTracking().SingleAsync(e => e.Id == enrollment);
        var revokedEvents = await read.TelemetryEvents.IgnoreQueryFilters()
            .CountAsync(t => t.ExerciseId == exercise && t.EventType == EnrollmentService.RevokedEventType);
        var revokedAudits = await read.OrgAuditEvents.IgnoreQueryFilters()
            .CountAsync(a => a.SubjectPersonId == target && a.Kind == EnrollmentService.RevokedAuditKind);
        if (deadlocks == 1)
        {
            result.Outcome.Should().Be(EnrollmentOutcome.Ok, "the deadlock victim was rolled back whole and retried once");
            row.DeletedAt.Should().NotBeNull();
            revokedEvents.Should().Be(1, "the rolled-back attempt left no event; the retry recorded exactly one");
            revokedAudits.Should().Be(1, "likewise exactly one audit row");
            swamped.Calls.Should().ContainSingle("the post-commit swamped-mode flip runs once, for the attempt that committed");
        }
        else
        {
            result.Outcome.Should().Be(EnrollmentOutcome.Conflict, "a second deadlock is a clean 409, never an unhandled 500");
            result.Error.Should().Be(EnrollmentService.ConcurrentChangeError);
            row.DeletedAt.Should().BeNull("both attempts rolled back");
            revokedEvents.Should().Be(0);
            revokedAudits.Should().Be(0);
            swamped.Calls.Should().BeEmpty("nothing committed, so no post-commit side effect ran");
        }
    }

    [RequiresDockerTheory]
    [InlineData(1)]
    [InlineData(2)]
    public async Task Reset_ThatLosesADeadlock_IsRetriedOnce_ThenIsTheUniformInvalidToken_WithTheTokenUnclaimed(int deadlocks)
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (target, _) = await _world.SeedPersonAsync(org);
        var issued = await _world.IssueAsync(CredentialTokenPurposes.Reset, target, org);

        // Before the claim (the first token UPDATE): the competitor holds the token row and wants the person's row, which
        // the redemption has already locked.
        var hook = new RealDeadlockHook(
            _fixture.ConnectionString!,
            sql => sql.Contains("UPDATE", StringComparison.Ordinal) && sql.Contains("[CredentialTokens]", StringComparison.Ordinal),
            (LockToken, issued.Token.Id),
            (LockPerson, target),
            deadlocks);
        PasswordResetResult result;
        await using (var context = new PulseDbContext(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(_fixture.ConnectionString!).AddInterceptors(hook).Options))
        {
            var service = new PasswordResetService(
                context, new CredentialTokenService(context, TimeProvider.System), TimeProvider.System, new RecordingConnectionRevoker());
            result = await service.ResetAsync(new PasswordResetRequest { Token = issued.RawToken, NewPassword = CredentialTestWorld.NewPassword });
        }

        await hook.CompetitorsFinishedAsync();
        hook.Fired.Should().Be(deadlocks);

        await using var read = _world.ReadContext();
        var person = await read.People.AsNoTracking().SingleAsync(p => p.Id == target);
        var token = await read.CredentialTokens.AsNoTracking().SingleAsync(t => t.Id == issued.Token.Id);
        var audits = await read.OrgAuditEvents.IgnoreQueryFilters()
            .CountAsync(a => a.SubjectPersonId == target && a.Kind == PasswordResetService.CredentialChangedKind);
        if (deadlocks == 1)
        {
            result.Outcome.Should().Be(PasswordResetOutcome.Ok, "a legitimate holder is not told their link is invalid");
            person.PasswordChangedAt.Should().NotBeNull();
            token.UsedAt.Should().NotBeNull();
            audits.Should().Be(1, "the retry recorded the credential change exactly once");
        }
        else
        {
            result.Outcome.Should().Be(PasswordResetOutcome.Invalid);
            result.Error.Should().Be(PasswordResetService.InvalidTokenError);
            person.PasswordChangedAt.Should().BeNull("both attempts rolled back");
            token.UsedAt.Should().BeNull("the token stays unclaimed, so the holder can try again");
            audits.Should().Be(0);
        }
    }

    [RequiresDockerFact]
    public async Task AnEnrollmentChange_AgainstAnOrgDirectoryChange_InARealDeadlock_BothEndOkOr409_NeverA500()
    {
        // The cross-path cycle the global lock order cannot rule out (PersonSessionLock remarks): the org-directory
        // change's last-admin statement locks EVERY enabled admin row at once, before its caller/target locks.
        var org = await _kit.SeedOrganizationAsync();
        var exercise = await _kit.SeedExerciseAsync(org);
        await _kit.SeedStaffAsync(org, exercise, "planner");
        var (target, enrollment) = await _kit.SeedStaffAsync(org, exercise, "controller");
        var (directoryAdmin, _) = await _kit.SeedStaffAsync(org, exerciseId: null, orgRole: "orgAdmin");
        var (directorySession, _) = await _kit.SeedStaffSessionAsync(directoryAdmin, exerciseId: null, "orgAdmin");

        // The enrollment change's caller must sort AFTER the target, so the enrollment change holds the target and then
        // waits for its caller — whom the directory change's admin statement already holds.
        Guid enrollmentAdmin;
        do
        {
            (enrollmentAdmin, _) = await _kit.SeedStaffAsync(org, exerciseId: null, orgRole: "orgAdmin");
        }
        while (new SqlGuid(enrollmentAdmin).CompareTo(new SqlGuid(target)) <= 0);

        var (enrollmentSession, _) = await _kit.SeedStaffSessionAsync(enrollmentAdmin, exerciseId: null, "orgAdmin");

        Task<OrgPeopleOutcome>? directoryChange = null;
        var directoryBlocked = false;
        var hook = new AfterPersonLockHook(async () =>
        {
            // The enrollment change holds the target's row. The directory change (disable the target) takes every enabled
            // admin row — including the enrollment change's caller — then blocks on the target.
            directoryChange = DisableAsync();
            directoryBlocked = await Task.WhenAny(directoryChange, Task.Delay(TimeSpan.FromSeconds(3))) != directoryChange;
        });

        EnrollmentResult enrollmentResult;
        var (service, context) = _kit.ServiceFor(enrollmentSession, enrollmentAdmin, org, exerciseScope: null, interceptor: hook);
        await using (context)
        {
            // Next it locks its caller's row, which the directory change holds: a cycle SQL Server breaks.
            enrollmentResult = await service.RevokeAsync(enrollment);
        }

        var directoryOutcome = await directoryChange!;

        hook.Fired.Should().BeTrue();
        directoryBlocked.Should().BeTrue("the directory change waited on the target's row the enrollment change held");
        enrollmentResult.Outcome.Should().BeOneOf(EnrollmentOutcome.Ok, EnrollmentOutcome.Conflict);
        directoryOutcome.Should().BeOneOf(OrgPeopleOutcome.Ok, OrgPeopleOutcome.Conflict);

        await using var read = _kit.ReadContext();
        if (enrollmentResult.Outcome == EnrollmentOutcome.Ok)
        {
            (await read.Enrollments.IgnoreQueryFilters().AsNoTracking().SingleAsync(e => e.Id == enrollment)).DeletedAt
                .Should().NotBeNull();
        }

        if (directoryOutcome == OrgPeopleOutcome.Ok)
        {
            (await read.People.AsNoTracking().SingleAsync(p => p.Id == target)).DisabledAt.Should().NotBeNull();
        }

        async Task<OrgPeopleOutcome> DisableAsync()
        {
            var (people, _, peopleContext) = OrgPeopleServiceKit.For(_fixture, directorySession, directoryAdmin, org);
            await using (peopleContext)
            {
                return (await people.UpdateAsync(target, new UpdateOrgPersonRequest { Disabled = true })).Outcome;
            }
        }
    }
}
