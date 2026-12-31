namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// The clean-up still owed for an exercise that was deleted (exercise-build-golive/08, #581; ADMIN-IDENTITY-MODEL §5.2):
/// the outbox row that makes removing its uploaded files survive a restart or a storage outage. Written in the same
/// transaction as the delete and removed when the clean-up is finished.
/// </summary>
/// <remarks>
/// Deliberately unscoped: the exercise is gone, so there is no scope left to resolve. It holds an id, a flag and three times,
/// nothing a person wrote, and no route reads it.
/// </remarks>
public sealed class DeletedExercise
{
    /// <summary>The id the deleted exercise had. Its files are all stored under this id.</summary>
    public Guid Id { get; set; }

    /// <summary>Server wall-clock instant (UTC) of the delete.</summary>
    public DateTimeOffset DeletedAt { get; set; }

    /// <summary>Whether any file had been uploaded. Without one, a server with no media storage has nothing left to do.</summary>
    public bool HadFiles { get; set; }

    /// <summary>When the clean-up runs next (UTC).</summary>
    public DateTimeOffset NextRunAt { get; set; }

    /// <summary>When the first full clean-up succeeded, or <c>null</c>. A second one follows, for uploads that were in flight.</summary>
    public DateTimeOffset? CleanedAt { get; set; }
}
