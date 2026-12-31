namespace Pulse.WebApi.Features.ExerciseConfiguration;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// One name, one exercise (#1119): two exercises of an organization with the same name cannot be told apart in the list
/// or the switcher, and staff could run the wrong one.
/// </summary>
public static class ExerciseNames
{
    /// <summary>
    /// Whether another exercise of the organization already has this name. Capitals do not count, and an archived
    /// exercise does not hold its name.
    /// </summary>
    /// <param name="dbContext">The database context.</param>
    /// <param name="organizationId">The organization the name must be unique in.</param>
    /// <param name="name">The trimmed, sanitized name.</param>
    /// <param name="exceptExerciseId">The exercise being renamed; <c>null</c> for a new one.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when the name is in use.</returns>
    public static Task<bool> IsExerciseNameTakenAsync(
        this PulseDbContext dbContext,
        Guid organizationId,
        string name,
        Guid? exceptExerciseId,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(name);

        // Lower-cased by the database on both sides, so the answer does not depend on its collation.
        return dbContext.Exercises
            .AsNoTracking()
            .InOrganization(organizationId)
            .AnyAsync(
                exercise => exercise.Id != exceptExerciseId
                    && exercise.Status != ExerciseLifecycleStates.Archived
                    && exercise.Name.Trim().ToLower() == name.Trim().ToLower(),
                cancellationToken);
    }

    /// <summary>What staff read when the name is taken.</summary>
    /// <param name="name">The refused name.</param>
    /// <returns>The sentence.</returns>
    public static string TakenMessage(string name) =>
        $"Another exercise in your organization is already called \"{name}\". Choose a different name.";
}
