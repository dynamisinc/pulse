namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Collections.Generic;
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
    /// uploaded files go after the commit. The hostname is free again at once.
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

        // Authorize the id BEFORE looking at the body, so a foreign id answers 404 whatever the body says.
        var exercise = await FindInCallersOrganizationAsync(caller, exerciseId, tracked: false, cancellationToken);
        if (exercise is null)
        {
            return ExerciseManagementResult.NotFound();
        }

        if (!NeverRan(exercise))
        {
            return ExerciseManagementResult.NotDeletable(NotDeletableReason);
        }

        // org-scope-exempt(OwnSession): the caller's own session row, by the id the accessor authenticated.
        if (await _dbContext.Sessions.AsNoTracking()
            .AnyAsync(session => session.Id == caller.SessionId && session.ExerciseId == exercise.Id, cancellationToken))
        {
            return ExerciseManagementResult.NotDeletable(SignedInToItReason);
        }

        if (!string.Equals(request?.ConfirmName?.Trim(), exercise.Name.Trim(), StringComparison.Ordinal))
        {
            return ExerciseManagementResult.Invalid("Type the exercise's name exactly to delete it.");
        }

        List<string> blobs;
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            // Claims the row for the rest of the transaction, and re-checks the rule on it: a stage or a start that
            // committed since the read above makes this match nothing, and one that comes later waits, then finds no row.
            var claimed = await _dbContext.Exercises
                .InOrganization(caller.OrganizationId)
                .Where(row => row.Id == exercise.Id && row.FirstLiveAt == null && row.Status == exercise.Status)
                .ExecuteUpdateAsync(row => row.SetProperty(e => e.Status, e => e.Status), cancellationToken);
            if (claimed != 1)
            {
                return ExerciseManagementResult.NotDeletable(NotDeletableReason);
            }

            // org-scope-exempt(TenantChecked): the exercise was resolved inside the caller's own organization above.
            blobs = await _dbContext.MediaAssets
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(asset => asset.ExerciseId == exercise.Id)
                .Select(asset => asset.BlobName)
                .ToListAsync(cancellationToken);

            await ExerciseRowSet.DeleteAllAsync(_dbContext, exercise.Id, cancellationToken);
            await _dbContext.Exercises
                .InOrganization(caller.OrganizationId)
                .Where(row => row.Id == exercise.Id)
                .ExecuteDeleteAsync(cancellationToken);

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
                    files = blobs.Count,
                }),
                OccurredAt = DateTimeOffset.UtcNow,
            });
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        // Setting up the AI engine can start a clock while still in build.
        _clock?.Clear(exercise.Id);

        // Only after the commit, so a rolled-back delete never loses a file. The store logs a file it could not remove; no
        // row names it any more, so all that is left is unused storage.
        if (_mediaStore is { IsConfigured: true } store)
        {
            foreach (var blob in blobs)
            {
                await store.DeleteAsync(blob, CancellationToken.None);
            }
        }

        return ExerciseManagementResult.Deleted();
    }

    private static bool NeverRan(Exercise exercise) =>
        exercise.FirstLiveAt is null
        && ExerciseLifecycleStates.TryParse(exercise.Status, out var state)
        && state == ExerciseLifecycleStates.Build;
}
