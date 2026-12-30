namespace Pulse.WebApi.Features.Media;

/// <summary>
/// Removes every file stored for one exercise. A separate seam because <see cref="IMediaStore"/> is frozen and its delete
/// is best effort: this one THROWS when a file could not be removed, so the caller knows to try again. Both real stores
/// implement it.
/// </summary>
public interface IExerciseMediaEraser
{
    /// <summary>Removes everything under the exercise's own prefix (<c>{exerciseId:D}/</c>). Nothing there is a success.</summary>
    /// <param name="exerciseId">The exercise, never empty.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task that completes once storage has confirmed every delete.</returns>
    Task EraseExerciseAsync(Guid exerciseId, CancellationToken cancellationToken);
}
