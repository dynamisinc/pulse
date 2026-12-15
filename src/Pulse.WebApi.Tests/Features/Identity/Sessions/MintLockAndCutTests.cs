namespace Pulse.WebApi.Tests.Features.Identity.Sessions;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// #858 round-3 review (W-3) — two fixes nothing else checks:
/// <list type="bullet">
///   <item><description><see cref="PersonSessionLock.TryLockForMintAsync"/>'s missing-row rule: an id that names a person
///   of ANOTHER organization is refused, and only an id with no person row anywhere (legacy staff) mints
///   unlocked;</description></item>
///   <item><description>a staff mint's one-world-per-origin revocations have their hub connections cut — and only AFTER the
///   mint commits (and has released the person lock).</description></item>
/// </list>
/// Runs on the READ_COMMITTED_SNAPSHOT database: the cut check reads the session from another connection while the cut
/// runs, which returns the last COMMITTED version only under snapshot reads.
/// </summary>
[Collection(MsSqlRcsiCollection.Name)]
public sealed class MintLockAndCutTests
{
    private const string Origin = "https://console.pulse.test";

    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public MintLockAndCutTests(MsSqlRcsiFixture rcsi)
    {
        ArgumentNullException.ThrowIfNull(rcsi);
        _fixture = rcsi.Sql;
        _world = new CredentialTestWorld(_fixture);
    }

    [RequiresDockerFact]
    public async Task TryLockForMint_AnIdNamingAPersonOfAnotherOrganization_IsRefused_ButNoPersonAnywhereMints()
    {
        var (orgA, _) = await _world.SeedOrganizationAsync();
        var (orgB, _) = await _world.SeedOrganizationAsync();
        var (personOfB, _) = await _world.SeedPersonAsync(orgB);

        await using var context = _fixture.CreateContext();
        await using (var transaction = await context.Database.BeginTransactionAsync())
        {
            (await PersonSessionLock.TryLockForMintAsync(
                    context, personOfB, orgA, verifiedPasswordHash: null, verifiedEmail: null, requireOrgAdmin: false))
                .Should().BeFalse("the id names a person of another organization, never a legacy staff facet");
            await transaction.RollbackAsync();
        }

        await using (var transaction = await context.Database.BeginTransactionAsync())
        {
            (await PersonSessionLock.TryLockForMintAsync(
                    context, Guid.NewGuid(), orgA, verifiedPasswordHash: null, verifiedEmail: null, requireOrgAdmin: false))
                .Should().BeTrue("no person row anywhere: a legacy staff facet with nothing a change could sweep");
            (await PersonSessionLock.TryLockForMintAsync(
                    context, Guid.NewGuid(), orgA, verifiedPasswordHash: null, verifiedEmail: null, requireOrgAdmin: true))
                .Should().BeFalse("an org-scope session always needs its person");
            await transaction.RollbackAsync();
        }
    }

    [RequiresDockerFact]
    public async Task AStaffMint_CutsTheOtherWorldSessionsItRevoked_OnlyAfterItCommits()
    {
        var (org, slug) = await _world.SeedOrganizationAsync();
        var exercise = await _world.SeedExerciseAsync(org);
        var (target, email) = await _world.SeedPersonAsync(org);
        await _world.SeedEnrollmentAsync(exercise, target, "controller");

        // A live participant-world session of the same person, from the same browser origin: the one-world backstop
        // revokes it when the staff session is minted.
        var participantSession = TestSessions.NewSession($"cut-{Guid.NewGuid():N}", exercise, kind: "participant");
        participantSession.PersonId = target;
        participantSession.Origin = Origin;
        await using (var seed = _fixture.CreateContext())
        {
            seed.Sessions.Add(participantSession);
            await seed.SaveChangesAsync();
        }

        var revoker = new CommitCheckingRevoker(_fixture, target);
        OrgStaffLoginResult result;
        await using (var context = _fixture.CreateContext())
        {
            var http = new DefaultHttpContext();
            http.Request.Headers.Origin = Origin;
            var issuer = new SessionIssuer(
                context,
                Options.Create(new SessionOptions()),
                new ExerciseFactsReader(context),
                Options.Create(new EasyLoginOptions()),
                TimeProvider.System,
                NullLogger<SessionIssuer>.Instance,
                new HttpContextAccessor { HttpContext = http },
                revoker);
            result = await OrgSignInTestKit.Service(context, issuer).LoginAsync(
                new StaffLoginRequest { OrgSlug = slug, Email = email, Password = CredentialTestWorld.OldPassword },
                remoteIp: null);
        }

        result.Outcome.Should().Be(OrgStaffLoginOutcome.Authenticated);
        revoker.Cuts.Should().ContainSingle("the backstop revoked exactly the one other-world session").Which.Should().Be(
            (participantSession.Id, true, true),
            "the cut ran only once the revocation was COMMITTED and the mint had released the person lock");
    }

    /// <summary>
    /// Records each cut together with what ANOTHER connection sees at that moment: whether the session's revocation is
    /// committed, and whether the person's row is free (a zero-wait lock attempt succeeds).
    /// </summary>
    private sealed class CommitCheckingRevoker(MsSqlContainerFixture fixture, Guid personId) : ISessionConnectionRevoker
    {
        public ConcurrentQueue<(Guid SessionId, bool RevocationCommitted, bool PersonLockReleased)> Cuts { get; } = new();

        public async Task RevokeAsync(IEnumerable<Guid> sessionIds, CancellationToken cancellationToken = default)
        {
            foreach (var sessionId in sessionIds.ToList())
            {
                await using var read = fixture.CreateContext();
                var committed = (await read.Sessions.AsNoTracking().SingleAsync(s => s.Id == sessionId, cancellationToken))
                    .RevokedAt is not null;

                var released = true;
                await using (var connection = new SqlConnection(fixture.ConnectionString))
                {
                    await connection.OpenAsync(cancellationToken);
                    await using var transaction = (SqlTransaction)await connection.BeginTransactionAsync(cancellationToken);
                    await using var command = connection.CreateCommand();
                    command.Transaction = transaction;
                    command.CommandText =
                        "SET LOCK_TIMEOUT 0; UPDATE [People] SET [PasswordHash] = [PasswordHash] WHERE [Id] = @id;";
                    command.Parameters.AddWithValue("@id", personId);
                    try
                    {
                        await command.ExecuteNonQueryAsync(cancellationToken);
                    }
                    catch (SqlException exception) when (exception.Number == 1222)
                    {
                        released = false; // lock request time out: the mint still holds the row
                    }

                    await transaction.RollbackAsync(cancellationToken);
                }

                Cuts.Enqueue((sessionId, committed, released));
            }
        }
    }
}
