namespace Pulse.WebApi.Features.DirectMessages.Staff;

using System.Globalization;
using System.Text.Json.Serialization;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// One message on a staff DM route (stories 02 and 03): <c>{id, conversationId, sequence, senderPersonaId, body,
/// scenarioTime, origin, actingHumanId, wallClockTime}</c>.
/// </summary>
/// <remarks>
/// <b>Staff world only (XC-002).</b> A separate type from <see cref="ParticipantDmMessageDto"/>: it carries the provenance a
/// participant must never see (who really acted, and the server wall clock). It is returned only behind the staff and role
/// filters of <c>/api/staff/dms</c>. Times: <see cref="ScenarioTime"/> is the exercise clock's (COR-053) and
/// <see cref="WallClockTime"/> the server's, both round-trip (<c>"O"</c>).
/// </remarks>
public sealed class StaffDmMessageDto
{
    /// <summary>The message id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The conversation the message belongs to.</summary>
    [JsonPropertyName("conversationId")]
    public required string ConversationId { get; init; }

    /// <summary>The per-conversation order.</summary>
    [JsonPropertyName("sequence")]
    public required long Sequence { get; init; }

    /// <summary>The persona the message is from.</summary>
    [JsonPropertyName("senderPersonaId")]
    public required string SenderPersonaId { get; init; }

    /// <summary>The sanitized plain-text body.</summary>
    [JsonPropertyName("body")]
    public required string Body { get; init; }

    /// <summary>The scenario instant of the send (COR-053), round-trip ISO-8601.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>Who really acted: <c>participant</c> or <c>controller-as-persona</c>.</summary>
    [JsonPropertyName("origin")]
    public required string Origin { get; init; }

    /// <summary>The human behind the send (COR-018).</summary>
    [JsonPropertyName("actingHumanId")]
    public required string ActingHumanId { get; init; }

    /// <summary>The server wall-clock instant of the send, round-trip ISO-8601.</summary>
    [JsonPropertyName("wallClockTime")]
    public required string WallClockTime { get; init; }

    /// <summary>Projects a stored message to the staff shape.</summary>
    /// <param name="message">The stored message.</param>
    /// <returns>The staff DTO.</returns>
    public static StaffDmMessageDto FromMessage(DmMessage message)
    {
        ArgumentNullException.ThrowIfNull(message);

        return new StaffDmMessageDto
        {
            Id = message.Id.ToString(),
            ConversationId = message.ConversationId.ToString(),
            Sequence = message.Sequence,
            SenderPersonaId = message.SenderPersonaId.ToString(),
            Body = message.Body,
            ScenarioTime = message.CreatedScenarioTime.ToString("O", CultureInfo.InvariantCulture),
            Origin = message.Origin,
            ActingHumanId = message.ActingHumanId,
            WallClockTime = message.CreatedWallClock.ToString("O", CultureInfo.InvariantCulture),
        };
    }
}

/// <summary>One page of the staff conversation list (story 03): <c>{items, nextBefore}</c>.</summary>
public sealed class StaffDmConversationPageDto
{
    /// <summary>The conversations, newest activity first.</summary>
    [JsonPropertyName("items")]
    public required IReadOnlyList<StaffDmConversationDto> Items { get; init; }

    /// <summary>The opaque cursor for the next (older) page, or <c>null</c> on the last page.</summary>
    [JsonPropertyName("nextBefore")]
    public required string? NextBefore { get; init; }
}

/// <summary>
/// One conversation in the staff list (story 03): <c>{id, personas, lastMessage, needsReply}</c>. Staff world only.
/// </summary>
public sealed class StaffDmConversationDto
{
    /// <summary>The conversation id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>Both members, in stored (low, high) order.</summary>
    [JsonPropertyName("personas")]
    public required IReadOnlyList<StaffDmPersonaDto> Personas { get; init; }

    /// <summary>The latest live message.</summary>
    [JsonPropertyName("lastMessage")]
    public required StaffDmLastMessageDto LastMessage { get; init; }

    /// <summary>
    /// Whether the latest live message is from a participant-held persona to a persona no participant holds (OD-3). Derived
    /// in the query, never stored.
    /// </summary>
    [JsonPropertyName("needsReply")]
    public required bool NeedsReply { get; init; }
}

/// <summary>A member persona on a staff conversation row. No avatar URL (story 03 scope).</summary>
public sealed class StaffDmPersonaDto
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

    /// <summary>
    /// Whether a participant holds the persona (<see cref="StaffDmHeldPersonas"/>: a live enrollment, or a participant
    /// session that can still be used or renewed).
    /// </summary>
    [JsonPropertyName("participantHeld")]
    public required bool ParticipantHeld { get; init; }

    /// <summary>Projects a persona.</summary>
    /// <param name="persona">The persona.</param>
    /// <param name="participantHeld">Whether a participant holds it.</param>
    /// <returns>The DTO.</returns>
    public static StaffDmPersonaDto FromPersona(Persona persona, bool participantHeld)
    {
        ArgumentNullException.ThrowIfNull(persona);

        return new StaffDmPersonaDto
        {
            PersonaId = persona.Id.ToString(),
            Handle = persona.Handle,
            DisplayName = persona.DisplayName,
            Verified = persona.Verified,
            ParticipantHeld = participantHeld,
        };
    }
}

/// <summary>The latest live message on a staff conversation row.</summary>
public sealed class StaffDmLastMessageDto
{
    /// <summary>The sanitized plain-text preview of the body (cut like the participant preview).</summary>
    [JsonPropertyName("preview")]
    public required string Preview { get; init; }

    /// <summary>The persona the message is from.</summary>
    [JsonPropertyName("senderPersonaId")]
    public required string SenderPersonaId { get; init; }

    /// <summary>Who really acted: <c>participant</c> or <c>controller-as-persona</c>.</summary>
    [JsonPropertyName("origin")]
    public required string Origin { get; init; }

    /// <summary>The scenario instant of the message (COR-053), round-trip ISO-8601.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>The server wall-clock instant of the message, round-trip ISO-8601.</summary>
    [JsonPropertyName("wallClockTime")]
    public required string WallClockTime { get; init; }
}
