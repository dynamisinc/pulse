namespace Pulse.WebApi.Data;

using Microsoft.EntityFrameworkCore;

/// <summary>
/// The exercise-row lock between deleting an exercise and giving someone a place in it (#581). Both take it inside their
/// own transaction, after any person row (<c>PersonSessionLock</c>) and before anything else, so a grant or a switch either
/// commits before the delete looks, or finds no exercise.
/// </summary>
public static class ExerciseRowLock
{
    /// <summary>Locks the exercise's row until the caller's transaction ends. Changes no data.</summary>
    /// <param name="dbContext">The unit of work, with its transaction open.</param>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="organizationId">The server-resolved organization it must belong to.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>false</c> when that organization has no such exercise (any more).</returns>
    public static async Task<bool> LockAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid organizationId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        return await dbContext.Exercises
            .InOrganization(organizationId)
            .Where(row => row.Id == exerciseId)
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.Status, e => e.Status), cancellationToken) == 1;
    }
}
