namespace Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;

/// <summary>Reads an exercise's stored lifecycle status fresh, for work that must not outlive the exercise (#640).</summary>
internal static class ExerciseStatusReader
{
    /// <summary>The exercise's stored status, or <c>null</c> when it has no row.</summary>
    /// <param name="dbContext">The caller's scoped context.</param>
    /// <param name="exerciseId">The caller's SERVER-RESOLVED exercise, never a client value.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The status.</returns>
    public static Task<string?> ReadStatusAsync(this PulseDbContext dbContext, Guid exerciseId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        // org-scope-exempt(ResolvedScope): every caller passes its own server-resolved scope (see the parameter).
        return dbContext.Exercises
            .AsNoTracking()
            .Where(exercise => exercise.Id == exerciseId)
            .Select(exercise => (string?)exercise.Status)
            .FirstOrDefaultAsync(cancellationToken);
    }
}
