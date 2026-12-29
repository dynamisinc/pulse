namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// One 1:1 direct-message conversation between two personas inside a single exercise run (SOC-060, direct-messages
/// story 01). Belongs to exactly one run, so it is <see cref="IExerciseScoped"/> and inherits
/// <see cref="PulseDbContext"/>'s central read-side query filter and write-time guard (COR-001).
/// </summary>
/// <remarks>
/// <para>
/// <b>One row per persona pair.</b> The pair is stored ORDERED (<see cref="PersonaLowId"/> is the smaller id), and
/// <c>(ExerciseId, PersonaLowId, PersonaHighId)</c> is unique, so "A writes to B" and "B writes to A" can only ever be the
/// same conversation, even under a concurrent first message from both sides. Exactly two members (OD-7: no groups).
/// </para>
/// <para>
/// <b>Membership follows the persona, not the person.</b> Who may read a conversation is decided in code, in one place
/// (<c>DmAccess</c>), from the session's persona set. The query filter isolates exercises only.
/// </para>
/// <para>
/// <b>Sequence.</b> <see cref="LastSequence"/> is the per-conversation message counter (messages are ordered by sequence,
/// never by time: the scenario clock can freeze or jump). It is a concurrency token, so two concurrent sends cannot both
/// take the same next number; the unique <c>(ConversationId, Sequence)</c> index on <see cref="DmMessage"/> is the last word.
/// </para>
/// </remarks>
public sealed class DmConversation : IExerciseScoped
{
    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The owning exercise run (COR-001). Non-nullable; the write-guard rejects <see cref="Guid.Empty"/>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The smaller of the two member persona ids (a logical reference, resolved through the scoped persona set).</summary>
    public Guid PersonaLowId { get; set; }

    /// <summary>The larger of the two member persona ids (a logical reference, resolved through the scoped persona set).</summary>
    public Guid PersonaHighId { get; set; }

    /// <summary>The sequence number of the latest message (0 before the first). A concurrency token.</summary>
    public long LastSequence { get; set; }

    /// <summary>The scenario instant the conversation was opened (COR-053), from the exercise clock.</summary>
    public DateTimeOffset CreatedScenarioTime { get; set; }

    /// <summary>
    /// The server wall-clock instant of the latest message. Used only to order a conversation list (newest first); never
    /// projected onto a participant response (XC-002).
    /// </summary>
    public DateTimeOffset LastMessageWallClock { get; set; }

    /// <summary>Orders a persona pair the way it is stored.</summary>
    /// <param name="first">One member.</param>
    /// <param name="second">The other member.</param>
    /// <returns>The pair as <c>(low, high)</c>.</returns>
    public static (Guid Low, Guid High) OrderPair(Guid first, Guid second) =>
        first.CompareTo(second) <= 0 ? (first, second) : (second, first);
}
