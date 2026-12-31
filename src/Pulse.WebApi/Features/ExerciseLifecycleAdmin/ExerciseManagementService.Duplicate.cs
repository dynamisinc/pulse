namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// Copying an exercise to run it again (exercise-build-golive/06, #76; ADMIN-IDENTITY-MODEL §5.5). The source is only read,
/// so it can be copied in any state and keeps its own run.
/// </summary>
public sealed partial class ExerciseManagementService
{
    /// <summary>The telemetry event type of a copy, recorded in the new exercise.</summary>
    public const string DuplicatedEventType = "exercise.duplicated";

    /// <summary>The <see cref="OrgAuditEvent.Kind"/> of a copy made at organization scope.</summary>
    public const string DuplicatedAuditKind = "org.exercise.duplicated";

    private const string CopyPrefix = "Copy of ";

    /// <summary>Creates a new exercise in <c>build</c> from the prepared part of another (see <see cref="ExerciseCopier"/>).</summary>
    /// <param name="exerciseId">The exercise to copy; authorized against the caller's own organization.</param>
    /// <param name="request">The new name; optional.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome, with the new exercise and what was copied.</returns>
    public async Task<ExerciseManagementResult> DuplicateAsync(
        Guid exerciseId,
        DuplicateExerciseRequest? request,
        CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return refusal!;
        }

        // Authorize the id BEFORE looking at the body, so a foreign id answers 404 whatever the body says.
        var source = await FindInCallersOrganizationAsync(caller, exerciseId, tracked: false, cancellationToken);
        if (source is null)
        {
            return ExerciseManagementResult.NotFound();
        }

        var wanted = string.IsNullOrWhiteSpace(request?.Name)
            ? await FreeCopyNameAsync(caller.OrganizationId, source.Name, cancellationToken)
            : request.Name;
        if (!ExerciseSettingsFieldRules.TryNormalizeName(wanted, out var name, out var error))
        {
            return ExerciseManagementResult.Invalid(error);
        }

        if (await _dbContext.IsExerciseNameTakenAsync(caller.OrganizationId, name, exceptExerciseId: null, cancellationToken))
        {
            return ExerciseManagementResult.Invalid(ExerciseNames.TakenMessage(name));
        }

        var creation = _creation ?? throw new InvalidOperationException("Copying needs the exercise creation service.");
        var now = DateTimeOffset.UtcNow;

        // A second untracked read of the source, turned into the new row: every setting comes along, also one added later.
        var target = await _dbContext.Exercises.AsNoTracking()
            .InOrganization(caller.OrganizationId)
            .FirstAsync(exercise => exercise.Id == source.Id, cancellationToken);
        target.Id = Guid.NewGuid();
        target.Name = name;
        target.Hostname = await creation.AllocateHostnameAsync(name, cancellationToken);
        target.BrandedDomain = null;
        target.Status = ExerciseLifecycleStates.Build;
        target.CreatedAt = now;
        target.FirstLiveAt = null;
        target.CurrentScenarioTime = null;

        var copier = new ExerciseCopier(_dbContext, _mediaStore, _mediaReader, source, target, now);
        ExerciseCopySummary summary;
        try
        {
            _dbContext.Exercises.Add(target);
            summary = await copier.CopyAsync(cancellationToken);
            AddCallerToTeam(caller, target, now);

            _dbContext.TelemetryEvents.Add(BuildTelemetry(
                target,
                caller,
                DuplicatedEventType,
                JsonSerializer.Serialize(new { sourceExerciseId = source.Id, copied = summary }, JsonSerializerOptions.Web),
                now));
            if (caller.IsOrgScope)
            {
                _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
                {
                    Id = Guid.NewGuid(),
                    OrganizationId = caller.OrganizationId,
                    Kind = DuplicatedAuditKind,
                    Outcome = SuccessOutcome,
                    ActorPersonId = caller.StaffUserId,
                    ExerciseId = target.Id,
                    Payload = JsonSerializer.Serialize(new { sourceExerciseId = source.Id, role = caller.Role }),
                    OccurredAt = now,
                });
            }

            // One save, so the copy exists whole or not at all.
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (Exception exception)
        {
            _dbContext.ChangeTracker.Clear();
            await copier.DiscardFilesAsync();

            // The address was free when it was chosen, and someone took it since. Trying again picks another.
            if (exception is DbUpdateException update && ExerciseCreationService.IsUniqueKeyViolation(update))
            {
                return ExerciseManagementResult.Invalid("The copy could not be given its own address. Try again.");
            }

            throw;
        }

        creation.ForgetSites();
        return ExerciseManagementResult.Duplicated(ToDto(target), summary);
    }

    /// <summary>"Copy of X", then "Copy of X (2)" and so on while the name is taken.</summary>
    private async Task<string> FreeCopyNameAsync(Guid organizationId, string name, CancellationToken cancellationToken)
    {
        var candidate = CopyName(name, string.Empty);
        for (var number = 2;
            await _dbContext.IsExerciseNameTakenAsync(organizationId, candidate, exceptExerciseId: null, cancellationToken);
            number++)
        {
            candidate = CopyName(name, string.Create(CultureInfo.InvariantCulture, $" ({number})"));
        }

        return candidate;
    }

    private static string CopyName(string name, string ending)
    {
        var copy = CopyPrefix + name;
        var room = ExerciseCreationService.MaxNameLength - ending.Length;
        return (copy.Length <= room ? copy : copy[..room].TrimEnd()) + ending;
    }

    /// <summary>Whoever makes the copy can open it: a planner already in the copied team, or an org admin added here.</summary>
    private void AddCallerToTeam(StaffCaller caller, Exercise target, DateTimeOffset now)
    {
        if (_dbContext.ChangeTracker.Entries<Enrollment>()
            .Any(entry => entry.Entity.ExerciseId == target.Id && entry.Entity.PersonId == caller.StaffUserId))
        {
            return;
        }

        _dbContext.Enrollments.Add(new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = target.Id,
            PersonId = caller.StaffUserId,
            Role = EnrollmentRoles.Planner,
            CreatedAt = now,
        });
    }
}
