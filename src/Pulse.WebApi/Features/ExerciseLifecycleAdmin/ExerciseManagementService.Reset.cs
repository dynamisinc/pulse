namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Injects;

/// <summary>
/// Clearing an exercise's run so that the same exercise, with the same people and sign-ins, can be run again
/// (exercise-build-golive/07, #580; ADMIN-IDENTITY-MODEL §5.2). To keep a run, copy the exercise instead.
/// </summary>
public sealed partial class ExerciseManagementService
{
    /// <summary>409 reason: the exercise is neither completed nor staged.</summary>
    public const string NotResettableReason = "not-resettable";

    /// <summary>409 reason: something of the exercise was being saved or published. Nothing changed; trying again works.</summary>
    public const string ResetBusyReason = "busy";

    /// <summary>How long one statement of a reset may take. A long run has far more rows than any other request touches.</summary>
    private static readonly TimeSpan ResetCommandTimeout = TimeSpan.FromMinutes(2);

    /// <summary>The <see cref="OrgAuditEvent.Kind"/> of a reset, which also clears the exercise's own telemetry.</summary>
    public const string ResetAuditKind = "exercise.reset";

    /// <summary>Counts what a reset would remove. Changes nothing.</summary>
    /// <param name="exerciseId">The exercise; authorized against the caller's own organization.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome, with the counts.</returns>
    public async Task<ExerciseManagementResult> PreviewResetAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        var (_, exercise, refusal) = await FindForResetAsync(exerciseId, cancellationToken);
        return exercise is null
            ? refusal!
            : ExerciseManagementResult.Reset(
                ToDto(exercise), await new ExerciseResetter(_dbContext, exercise).PlanAsync(cancellationToken));
    }

    /// <summary>
    /// Takes a completed or staged exercise back to <c>build</c> without its run, in one transaction (see
    /// <see cref="ExerciseResetter"/>). Participants' files go after the commit.
    /// </summary>
    /// <param name="exerciseId">The exercise; authorized against the caller's own organization.</param>
    /// <param name="request">The body, repeating the exercise's name.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome, with what was removed.</returns>
    public async Task<ExerciseManagementResult> ResetAsync(
        Guid exerciseId,
        ResetExerciseRequest? request,
        CancellationToken cancellationToken = default)
    {
        var (caller, exercise, refusal) = await FindForResetAsync(exerciseId, cancellationToken);
        if (exercise is null)
        {
            return refusal!;
        }

        ExerciseManagementResult? lost = null;
        var nameMatches = true;
        ExerciseResetter? resetter = null;
        ExerciseResetSummary? summary = null;
        _dbContext.Database.SetCommandTimeout(ResetCommandTimeout);
        ExerciseLifecycleResult transition;
        try
        {
            transition = await _lifecycle.ResetTenantCheckedAsync(
                caller!.OrganizationId,
                exercise.Id,
                caller.Role,
                async () => (lost = (await RecheckCallerAsync(caller, cancellationToken)).Refusal) is null,
                async held =>
                {
                    // A planner has to be one still.
                    if (await FindInCallersOrganizationAsync(caller, held.Id, tracked: false, cancellationToken) is null)
                    {
                        lost = ExerciseManagementResult.NotFound();
                        return false;
                    }

                    // Against the name on the row now held, so a rename in between is not reset under its old name.
                    nameMatches = string.Equals(request?.ConfirmName?.Trim(), held.Name.Trim(), StringComparison.Ordinal);
                    if (!nameMatches)
                    {
                        return false;
                    }

                    var now = DateTimeOffset.UtcNow;
                    resetter = new ExerciseResetter(_dbContext, held);
                    if (await resetter.IsPublishingAsync(now, cancellationToken))
                    {
                        lost = ExerciseManagementResult.Refused(ResetBusyReason);
                        return false;
                    }

                    summary = await resetter.PlanAsync(cancellationToken);
                    await resetter.ApplyAsync(now, cancellationToken);

                    // Before the transition's own event, so the next run is counted from here. Evaluator notes stay out of
                    // telemetry (Tom's XC-004 exception, 30 Dec 2026; story evaluator-tools 02 B7): every count but theirs.
                    var payload = JsonSerializer.Serialize(
                        new
                        {
                            summary.Posts,
                            summary.Messages,
                            summary.Stories,
                            summary.Files,
                            summary.RepliesToFix,
                            summary.ParticipantsKept,
                        },
                        JsonSerializerOptions.Web);
                    _dbContext.TelemetryEvents.Add(BuildTelemetry(held, caller, ExerciseRunStart.ResetEventType, payload, now));
                    _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
                    {
                        Id = Guid.NewGuid(),
                        OrganizationId = caller.OrganizationId,
                        Kind = ResetAuditKind,
                        Outcome = SuccessOutcome,
                        ActorPersonId = caller.StaffUserId,
                        ExerciseId = held.Id,
                        Payload = JsonSerializer.Serialize(new { from = exercise.Status, role = caller.Role, removed = summary }, JsonSerializerOptions.Web),
                        OccurredAt = now,
                    });
                    return true;
                },
                cancellationToken);
        }
        catch (Exception ex) when (ex is DbUpdateConcurrencyException || InjectLockConflicts.IsLockConflict(ex))
        {
            // Someone saved a story or a run-sheet item in the meantime. The transaction is undone.
            return ExerciseManagementResult.Refused(ResetBusyReason);
        }

        if (lost is not null)
        {
            return lost;
        }

        if (!nameMatches)
        {
            return ExerciseManagementResult.Invalid("Type the exercise's name exactly to reset it.");
        }

        if (transition.Outcome != ExerciseLifecycleOutcome.Ok)
        {
            return transition.Outcome == ExerciseLifecycleOutcome.NotFound
                ? ExerciseManagementResult.NotFound()
                : ExerciseManagementResult.Refused(NotResettableReason);
        }

        if (_runtime is not null)
        {
            await _runtime.ForgetAsync(exercise.Id, caller.StaffUserId.ToString(), resetter!.EndedSessions);
        }

        // Only after the commit, so a reset that was undone never loses a file.
        if (_mediaStore is { IsConfigured: true } store)
        {
            await Parallel.ForEachAsync(
                resetter!.OrphanedBlobs,
                new ParallelOptions { MaxDegreeOfParallelism = 8 },
                async (blob, _) => await store.DeleteAsync(blob, CancellationToken.None));
        }

        exercise.Status = transition.Snapshot!.State;
        return ExerciseManagementResult.Reset(ToDto(exercise), summary!);
    }

    private async Task<(StaffCaller? Caller, Exercise? Exercise, ExerciseManagementResult? Refusal)> FindForResetAsync(
        Guid exerciseId, CancellationToken cancellationToken)
    {
        var (caller, refusal) = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return (null, null, refusal);
        }

        // Authorize the id before anything else, so a foreign id answers 404 whatever its state or the body.
        var exercise = await FindInCallersOrganizationAsync(caller, exerciseId, tracked: false, cancellationToken);
        if (exercise is null)
        {
            return (caller, null, ExerciseManagementResult.NotFound());
        }

        return ExerciseLifecycleStates.CanReset(exercise.Status)
            ? (caller, exercise, null)
            : (caller, null, ExerciseManagementResult.Refused(NotResettableReason));
    }
}
