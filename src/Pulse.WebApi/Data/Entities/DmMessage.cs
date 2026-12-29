namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// One direct message in a <see cref="DmConversation"/> (SOC-060, direct-messages story 01). <see cref="IExerciseScoped"/>
/// (COR-001) and <see cref="ISoftDeletable"/> (XC-010: never hard-deleted; a removed message keeps its row and is hidden by
/// the central filter).
/// </summary>
/// <remarks>
/// <para>
/// <b>Provenance is staff-only (XC-002, SOC-003).</b> <see cref="Origin"/>, <see cref="ActingHumanId"/> and
/// <see cref="CreatedWallClock"/> are stamped server-side and never projected onto a participant DTO.
/// </para>
/// <para>
/// <b>Idempotency.</b> <c>(ConversationId, SenderPersonaId, ClientMessageId)</c> is unique, so a client retry of the same
/// send can only ever be the same row. The index covers soft-deleted rows too.
/// </para>
/// <para>
/// <b>Text only.</b> <see cref="Body"/> is tag-stripped by <c>PostSanitizer</c> on ingest and holds at most
/// <see cref="MaxBodyCodePoints"/> code points (OD-8).
/// </para>
/// </remarks>
public sealed class DmMessage : IExerciseScoped, ISoftDeletable
{
    /// <summary>The longest body, in Unicode code points (OD-8).</summary>
    public const int MaxBodyCodePoints = 1000;

    /// <summary>The stored body column width, in UTF-16 units (every code point is at most two).</summary>
    public const int MaxBodyStorageLength = MaxBodyCodePoints * 2;

    /// <summary>The longest client-supplied idempotency key.</summary>
    public const int MaxClientMessageIdLength = 64;

    /// <summary>The longest stored origin literal.</summary>
    public const int MaxOriginLength = 32;

    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The owning exercise run (COR-001). Non-nullable; the write-guard rejects <see cref="Guid.Empty"/>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The conversation (a same-exercise foreign key).</summary>
    public Guid ConversationId { get; set; }

    /// <summary>The persona the message is from: always resolved server-side from the caller, never from a request body.</summary>
    public Guid SenderPersonaId { get; set; }

    /// <summary>The per-conversation order (1, 2, 3 ...). Messages are ordered by this, never by time.</summary>
    public long Sequence { get; set; }

    /// <summary>The sanitized, plain-text body.</summary>
    public required string Body { get; set; }

    /// <summary>The client's idempotency key for this send.</summary>
    public required string ClientMessageId { get; set; }

    /// <summary>Who really acted: <c>participant</c> or <c>controller-as-persona</c>. Staff-only.</summary>
    public required string Origin { get; set; }

    /// <summary>The individual human behind the send (COR-018). Staff/telemetry-only.</summary>
    public required string ActingHumanId { get; set; }

    /// <summary>The scenario instant of the send (COR-053), from the exercise clock. The only participant-visible time.</summary>
    public DateTimeOffset CreatedScenarioTime { get; set; }

    /// <summary>The server wall-clock instant of the send. Staff-only.</summary>
    public DateTimeOffset CreatedWallClock { get; set; }

    /// <inheritdoc />
    public DateTimeOffset? DeletedAt { get; set; }
}
