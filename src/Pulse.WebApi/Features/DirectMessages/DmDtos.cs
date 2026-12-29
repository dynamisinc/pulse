namespace Pulse.WebApi.Features.DirectMessages;

using System.Globalization;
using System.Text.Json.Serialization;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// One message on a participant DM route (story 01): <c>{id, conversationId, sequence, senderPersonaId, fromSelf, body,
/// scenarioTime}</c>.
/// </summary>
/// <remarks>
/// <b>Participant-safe by construction (XC-002, SOC-003).</b> This is a separate type from any staff DTO: it has no
/// origin, acting human, wall-clock time, account or session id, and <see cref="FromMessage"/> never reads those fields.
/// Times are scenario time (COR-053), emitted round-trip (<c>"O"</c>); order is by <see cref="Sequence"/>.
/// </remarks>
public sealed class ParticipantDmMessageDto
{
    /// <summary>The message id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The conversation the message belongs to (lets a first send's caller open the new thread).</summary>
    [JsonPropertyName("conversationId")]
    public required string ConversationId { get; init; }

    /// <summary>The per-conversation order.</summary>
    [JsonPropertyName("sequence")]
    public required long Sequence { get; init; }

    /// <summary>The persona the message is from.</summary>
    [JsonPropertyName("senderPersonaId")]
    public required string SenderPersonaId { get; init; }

    /// <summary>Whether the caller sent it (one of the caller's identities is the sender).</summary>
    [JsonPropertyName("fromSelf")]
    public required bool FromSelf { get; init; }

    /// <summary>The sanitized plain-text body.</summary>
    [JsonPropertyName("body")]
    public required string Body { get; init; }

    /// <summary>The scenario instant of the send (COR-053), round-trip ISO-8601.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>Projects a stored message to the participant shape, reading only participant-safe fields.</summary>
    /// <param name="message">The stored message.</param>
    /// <param name="identities">The caller's identities (for <see cref="FromSelf"/>).</param>
    /// <returns>The participant DTO.</returns>
    public static ParticipantDmMessageDto FromMessage(DmMessage message, DmIdentityResolution identities)
    {
        ArgumentNullException.ThrowIfNull(message);
        ArgumentNullException.ThrowIfNull(identities);

        return new ParticipantDmMessageDto
        {
            Id = message.Id.ToString(),
            ConversationId = message.ConversationId.ToString(),
            Sequence = message.Sequence,
            SenderPersonaId = message.SenderPersonaId.ToString(),
            FromSelf = identities.Holds(message.SenderPersonaId),
            Body = message.Body,
            ScenarioTime = message.CreatedScenarioTime.ToString("O", CultureInfo.InvariantCulture),
        };
    }
}

/// <summary>
/// One conversation in the participant's list (story 01): <c>{id, counterpart, lastMessage, unreadCount}</c>.
/// Participant-safe by construction (XC-002): no origin, acting human, wall clock or account id.
/// </summary>
public sealed class ParticipantDmConversationDto
{
    /// <summary>The conversation id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The other member.</summary>
    [JsonPropertyName("counterpart")]
    public required ParticipantDmCounterpartDto Counterpart { get; init; }

    /// <summary>The latest message.</summary>
    [JsonPropertyName("lastMessage")]
    public required ParticipantDmLastMessageDto LastMessage { get; init; }

    /// <summary>The counterpart's messages after the caller's read marker.</summary>
    [JsonPropertyName("unreadCount")]
    public required int UnreadCount { get; init; }
}

/// <summary>The counterpart persona summary on a conversation row.</summary>
public sealed class ParticipantDmCounterpartDto
{
    /// <summary>The persona id.</summary>
    [JsonPropertyName("personaId")]
    public required string PersonaId { get; init; }

    /// <summary>The handle (without <c>@</c>).</summary>
    [JsonPropertyName("handle")]
    public required string Handle { get; init; }

    /// <summary>The display name.</summary>
    [JsonPropertyName("displayName")]
    public required string DisplayName { get; init; }

    /// <summary>The verified mark (SOC-052).</summary>
    [JsonPropertyName("verified")]
    public required bool Verified { get; init; }

    /// <summary>The signed avatar URL, omitted when the persona has none (or signing failed).</summary>
    [JsonPropertyName("avatarUrl")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? AvatarUrl { get; init; }

    /// <summary>Projects a persona to the summary.</summary>
    /// <param name="persona">The persona.</param>
    /// <param name="avatarUrl">Its signed avatar URL, if any.</param>
    /// <returns>The summary.</returns>
    public static ParticipantDmCounterpartDto FromPersona(Persona persona, string? avatarUrl)
    {
        ArgumentNullException.ThrowIfNull(persona);

        return new ParticipantDmCounterpartDto
        {
            PersonaId = persona.Id.ToString(),
            Handle = persona.Handle,
            DisplayName = persona.DisplayName,
            Verified = persona.Verified,
            AvatarUrl = avatarUrl,
        };
    }
}

/// <summary>The latest message on a conversation row.</summary>
public sealed class ParticipantDmLastMessageDto
{
    /// <summary>The longest preview, in code points, before it is cut with an ellipsis.</summary>
    public const int MaxPreviewCodePoints = 120;

    /// <summary>The sanitized plain-text preview of the body.</summary>
    [JsonPropertyName("preview")]
    public required string Preview { get; init; }

    /// <summary>The scenario instant of the message (COR-053), round-trip ISO-8601.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>Whether the caller sent it.</summary>
    [JsonPropertyName("fromSelf")]
    public required bool FromSelf { get; init; }

    /// <summary>Projects the latest message, reading only participant-safe fields.</summary>
    /// <param name="body">The stored (already sanitized) body.</param>
    /// <param name="scenarioTime">The message's scenario instant.</param>
    /// <param name="fromSelf">Whether the caller sent it.</param>
    /// <returns>The DTO.</returns>
    public static ParticipantDmLastMessageDto From(string body, DateTimeOffset scenarioTime, bool fromSelf)
    {
        ArgumentNullException.ThrowIfNull(body);

        return new ParticipantDmLastMessageDto
        {
            Preview = Truncate(body),
            ScenarioTime = scenarioTime.ToString("O", CultureInfo.InvariantCulture),
            FromSelf = fromSelf,
        };
    }

    /// <summary>Cuts a body to <see cref="MaxPreviewCodePoints"/> code points (never splitting a surrogate pair).</summary>
    /// <param name="body">The body.</param>
    /// <returns>The preview.</returns>
    private static string Truncate(string body)
    {
        var runes = body.EnumerateRunes().ToList();
        if (runes.Count <= MaxPreviewCodePoints)
        {
            return body;
        }

        return string.Concat(runes.Take(MaxPreviewCodePoints).Select(rune => rune.ToString())) + "\u2026";
    }
}

/// <summary>
/// The participant send body: <c>{recipientPersonaId, body, clientMessageId}</c>. Nullable so a missing field is a
/// validation 400, never a deserialization failure. There is deliberately no sender, origin or exercise field: those come
/// from the session.
/// </summary>
public sealed class SendDmRequest
{
    /// <summary>The persona to message.</summary>
    [JsonPropertyName("recipientPersonaId")]
    public Guid? RecipientPersonaId { get; init; }

    /// <summary>The raw body (sanitized server-side).</summary>
    [JsonPropertyName("body")]
    public string? Body { get; init; }

    /// <summary>The client's idempotency key for this send.</summary>
    [JsonPropertyName("clientMessageId")]
    public string? ClientMessageId { get; init; }
}

/// <summary>The mark-read body: <c>{upToSequence}</c>.</summary>
public sealed class MarkDmReadRequest
{
    /// <summary>The highest sequence the caller has now read.</summary>
    [JsonPropertyName("upToSequence")]
    public long? UpToSequence { get; init; }
}

/// <summary>
/// A 409 refusal body: <c>{reason}</c>, the same shape a held world (<c>frozen</c>) or a closed edit window answers with.
/// </summary>
public sealed class DmRefusalDto
{
    /// <summary>A retry whose <c>clientMessageId</c> names a message that has since been removed.</summary>
    public const string MessageRemovedReason = "message-removed";

    /// <summary>Why the request was refused.</summary>
    [JsonPropertyName("reason")]
    public required string Reason { get; init; }
}

/// <summary>A 400 body: <c>{error}</c>.</summary>
public sealed class DmErrorDto
{
    /// <summary>Why the request was refused.</summary>
    [JsonPropertyName("error")]
    public required string Error { get; init; }
}
