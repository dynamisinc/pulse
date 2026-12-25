namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// The key that lets Cadence send and fire injects in ONE exercise (#529). At most one per exercise: making a new key
/// replaces the row's hash, so the old key stops working at once; revoking deletes the row.
/// </summary>
/// <remarks>
/// The key itself is never stored: <see cref="KeyHash"/> is its SHA-256. The key is 256 random bits, so a slow hash adds
/// nothing. Exercise-scoped (COR-001); the one read outside the scope is the key lookup that DISCOVERS the exercise.
/// </remarks>
public sealed class CadenceLinkKey : IExerciseScoped
{
    /// <summary>The length of <see cref="KeyHash"/> (SHA-256 as hex).</summary>
    public const int KeyHashLength = 64;

    /// <summary>Primary key. Also the telemetry target id.</summary>
    public Guid Id { get; set; }

    /// <summary>The exercise this key opens (COR-001).</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The SHA-256 of the current key.</summary>
    public required string KeyHash { get; set; }

    /// <summary>When the current key was made (UTC).</summary>
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>
    /// The controller who made the current key. Calls made with it act as this person, so it stops working when they are
    /// disabled or are no longer a controller of the exercise.
    /// </summary>
    public Guid CreatedByStaffUserId { get; set; }

    /// <summary>When Cadence last used the key (UTC, to the minute), or <c>null</c> if it never has.</summary>
    public DateTimeOffset? LastUsedAt { get; set; }
}
