namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// How far one member persona has read one <see cref="DmConversation"/> (direct-messages story 01): the participant's
/// unread count is the counterpart's messages above <see cref="LastReadSequence"/>. <see cref="IExerciseScoped"/>
/// (COR-001). One row per <c>(ConversationId, PersonaId)</c>; the marker only moves forward. Staff reads never write here
/// (story 03).
/// </summary>
public sealed class DmReadState : IExerciseScoped
{
    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The owning exercise run (COR-001). Non-nullable; the write-guard rejects <see cref="Guid.Empty"/>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The conversation (a same-exercise foreign key).</summary>
    public Guid ConversationId { get; set; }

    /// <summary>The member persona this marker belongs to.</summary>
    public Guid PersonaId { get; set; }

    /// <summary>The highest message sequence this persona has read (0 = none).</summary>
    public long LastReadSequence { get; set; }
}
