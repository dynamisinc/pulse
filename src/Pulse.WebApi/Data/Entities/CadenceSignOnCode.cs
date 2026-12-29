namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// A one-time code that signs one staff member in to one exercise from Cadence. It is used once, within
/// <see cref="Lifetime"/> of being made.
/// </summary>
/// <remarks>
/// <b>Deliberately unscoped, like <see cref="LoginChoice"/>:</b> it is looked up by <see cref="CodeHash"/> before any
/// exercise is known. The code itself is never stored (NFR-009). A row outlives its code for a while so that a repeated
/// <see cref="StatementId"/> is refused.
/// </remarks>
public sealed class CadenceSignOnCode
{
    /// <summary>The length of <see cref="CodeHash"/> (SHA-256 as hex).</summary>
    public const int CodeHashLength = 64;

    /// <summary>The schema bound of <see cref="CadenceUserId"/>.</summary>
    public const int MaxCadenceUserIdLength = 64;

    /// <summary>How long a code can be used.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(60);

    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The SHA-256 of the code. Unique.</summary>
    public required string CodeHash { get; set; }

    /// <summary>The id of the signed statement the code was made for. Unique, so a statement works once.</summary>
    public Guid StatementId { get; set; }

    /// <summary>The exercise of the Cadence key that came with the statement.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The staff member the code signs in.</summary>
    public Guid PersonId { get; set; }

    /// <summary>The (normalized) email that matched them. Signing in is refused if theirs has changed since.</summary>
    public required string Email { get; set; }

    /// <summary>The user's id in Cadence, for the audit trail.</summary>
    public required string CadenceUserId { get; set; }

    /// <summary>When the code stops working (UTC).</summary>
    public DateTimeOffset ExpiresAt { get; set; }

    /// <summary>When the code was used (UTC), or <c>null</c>.</summary>
    public DateTimeOffset? ConsumedAt { get; set; }
}
