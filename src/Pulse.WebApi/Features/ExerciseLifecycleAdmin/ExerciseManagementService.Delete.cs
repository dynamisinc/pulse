namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// Deleting an exercise that never ran (exercise-build-golive/08, #581; ADMIN-IDENTITY-MODEL §5.2): the one permitted hard
/// delete (XC-010), because there is no conduct data to keep. An exercise that ran is archived instead.
/// </summary>
public sealed partial class ExerciseManagementService
{
    /// <summary>409 reason: the exercise has been live, or is not in build.</summary>
    public const string NotDeletableReason = "not-deletable";

    /// <summary>409 reason: the caller's own session is inside this exercise and would be deleted with it.</summary>
    public const string SignedInToItReason = "signed-in-to-it";

    /// <summary>The <see cref="OrgAuditEvent.Kind"/> of a delete. The exercise's own telemetry goes with it.</summary>
    public const string DeletedAuditKind = "exercise.deleted";

    private const string SuccessOutcome = "success";

    /// <summary>
    /// Deletes an exercise in <c>build</c> that has never been live, with every row it owns, in one transaction; its
    /// uploaded files go after the commit (<see cref="DeletedExerciseCleaner"/>). The hostname is free again at once.
    /// </summary>
    /// <param name="exerciseId">The exercise to delete; authorized against the caller's own organization.</param>
    /// <param name="request">The body, repeating the exercise's name.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome.</returns>
    public async Task<ExerciseManagementResult> DeleteAsync(
        Guid exerciseId,
        DeleteExerciseRequest? request,
        CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return refusal!;
        }

        Exercise? exercise;
        List<Guid> sessions;
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            var (session, lost) = await RecheckCallerAsync(caller, cancellationToken);
            if (session is null)
            {
                return lost!;
            }

            // Then the exercise's row, so a rename, a stage or a start is decided the same way. Matches nothing for a
            // foreign or missing id, which the read below answers with 404.
            await ExerciseRowLock.LockAsync(_dbContext, exerciseId, caller.OrganizationId, cancellationToken);

            // Authorize the id BEFORE looking at the body, so a foreign id answers 404 whatever the body says.
            exercise = await FindInCallersOrganizationAsync(caller, exerciseId, tracked: false, cancellationToken);
            if (exercise is null)
            {
                return ExerciseManagementResult.NotFound();
            }

            if (!NeverRan(exercise))
            {
                return ExerciseManagementResult.NotDeletable(NotDeletableReason);
            }

            if (session.ExerciseId == exercise.Id)
            {
                return ExerciseManagementResult.NotDeletable(SignedInToItReason);
            }

            if (!string.Equals(request?.ConfirmName?.Trim(), exercise.Name.Trim(), StringComparison.Ordinal))
            {
                return ExerciseManagementResult.Invalid("Type the exercise's name exactly to delete it.");
            }

            // org-scope-exempt(TenantChecked): the exercise was resolved inside the caller's own organization above.
            var files = await _dbContext.MediaAssets
                .IgnoreQueryFilters()
                .CountAsync(asset => asset.ExerciseId == exercise.Id, cancellationToken);

            // Sessions are found by token, before any scope is known, so the exercise is named here.
            sessions = await _dbContext.Sessions
                .Where(row => row.ExerciseId == exercise.Id)
                .Select(row => row.Id)
                .ToListAsync(cancellationToken);

            await ExerciseRowSet.DeleteAllAsync(_dbContext, exercise.Id, cancellationToken);
            await _dbContext.Exercises
                .InOrganization(caller.OrganizationId)
                .Where(row => row.Id == exercise.Id)
                .ExecuteDeleteAsync(cancellationToken);

            var now = DateTimeOffset.UtcNow;
            _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
            {
                Id = Guid.NewGuid(),
                OrganizationId = caller.OrganizationId,
                Kind = DeletedAuditKind,
                Outcome = SuccessOutcome,
                ActorPersonId = caller.StaffUserId,
                ExerciseId = exercise.Id,
                Payload = JsonSerializer.Serialize(new
                {
                    // Never the name itself: enough to confirm which exercise it was when someone supplies the name.
                    nameHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(exercise.Name))),
                    role = caller.Role,
                    files,
                }),
                OccurredAt = now,
            });

            // Files cannot be part of the transaction, so the work of removing them is. See DeletedExerciseCleaner.
            _dbContext.DeletedExercises.Add(new DeletedExercise { Id = exercise.Id, DeletedAt = now, HadFiles = files > 0, NextRunAt = now });
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        // The engine's clock at once; the clean-up stops its loop.
        _clock?.Clear(exercise.Id);
        _deletedExercises?.Wake();

        // Someone may still have it open.
        if (_connections is not null)
        {
            await _connections.RevokeAsync(sessions, CancellationToken.None);
        }

        return ExerciseManagementResult.Deleted();
    }

    /// <summary>
    /// Checks again, inside the transaction and before the exercise's row is held, that the caller is signed in and may still
    /// do this. Holds the caller's own row (see <see cref="PersonSessionLock"/>): switching this session to another exercise,
    /// or taking the caller's role away, has either committed and is seen here, or waits for this commit.
    /// </summary>
    private async Task<(Session? Session, ExerciseManagementResult? Refusal)> RecheckCallerAsync(
        StaffCaller caller, CancellationToken cancellationToken)
    {
        // A person who has since been disabled, or is no longer the org admin they were, is not matched.
        if (!await PersonSessionLock.LockIfAuthorizedAsync(
            _dbContext,
            caller.StaffUserId,
            caller.OrganizationId,
            requireOrgAdmin: ExerciseAdminRoles.IsOrgAdmin(caller.Role),
            cancellationToken))
        {
            return (null, ExerciseManagementResult.Forbidden());
        }

        // A session that has switched exercise can hold another role by now; the caller then starts over.
        // org-scope-exempt(OwnSession): the caller's own session row, by the id the accessor authenticated.
        var session = await _dbContext.Sessions.AsNoTracking()
            .FirstOrDefaultAsync(row => row.Id == caller.SessionId, cancellationToken);
        return session is not null && session.IsLive(DateTimeOffset.UtcNow) && session.Role == caller.Role
            ? (session, null)
            : (null, ExerciseManagementResult.Unauthenticated());
    }

    private static bool NeverRan(Exercise exercise) =>
        exercise.FirstLiveAt is null
        && ExerciseLifecycleStates.TryParse(exercise.Status, out var state)
        && state == ExerciseLifecycleStates.Build;
}
