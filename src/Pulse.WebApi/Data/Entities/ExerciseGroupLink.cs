namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// The exercise's one group link (easy-login/15): a link staff paste in a meeting chat. Whoever opens it types a name
/// and gets a participant account of their own, up to <see cref="MaxGuests"/>. No row exists until staff create one.
/// </summary>
/// <remarks>
/// <para>
/// <b>The token is a bearer credential</b>, stored as <see cref="ParticipantLink"/> stores one: a hash for the lookup and
/// a Data Protection copy so staff can show it again. Replacing the link rotates this row in place, so the old token
/// matches nothing.
/// </para>
/// <para>
/// <b><see cref="JoinedCount"/> is the limit's guard.</b> A join takes its place with one conditional <c>UPDATE</c>
/// (<c>JoinedCount + 1 WHERE JoinedCount &lt; MaxGuests</c>) in the transaction that creates the account, so concurrent
/// joins cannot pass the limit. It counts every guest of this exercise, across replacements.
/// </para>
/// </remarks>
public sealed class ExerciseGroupLink : IExerciseScoped
{
    /// <summary>The column width of <see cref="TokenHash"/> (SHA-256 hex).</summary>
    public const int MaxTokenHashLength = 64;

    /// <summary>The column width of <see cref="ProtectedToken"/>.</summary>
    public const int MaxProtectedTokenLength = 512;

    /// <summary>The primary key.</summary>
    public Guid Id { get; set; }

    /// <inheritdoc />
    public Guid ExerciseId { get; set; }

    /// <summary>The SHA-256 of the token, upper-case hex: the join's lookup key.</summary>
    public required string TokenHash { get; set; }

    /// <summary>The token, encrypted, so staff can copy the link again.</summary>
    public required string ProtectedToken { get; set; }

    /// <summary>1 for the first link, one more for each replacement.</summary>
    public int Generation { get; set; }

    /// <summary>When the current token was made (real time).</summary>
    public DateTimeOffset IssuedAt { get; set; }

    /// <summary>The staff user who made the current token.</summary>
    public Guid IssuedByStaffUserId { get; set; }

    /// <summary>When the link stops admitting new guests (real time).</summary>
    public DateTimeOffset ExpiresAt { get; set; }

    /// <summary>When staff closed the link, or <c>null</c> while it is open.</summary>
    public DateTimeOffset? ClosedAt { get; set; }

    /// <summary>The most guests this exercise admits through its group link.</summary>
    public int MaxGuests { get; set; }

    /// <summary>How many guests have joined.</summary>
    public int JoinedCount { get; set; }
}
