namespace Pulse.WebApi.Features.DirectMessages;

using System.Text.Json;
using System.Text.Json.Serialization;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// Builds the server-side XC-004 <c>dm</c> event (direct-messages story 01) against the locked v0 envelope. The writer adds
/// it to the SAME <c>SaveChanges</c> as the message it describes, so a message and its event land together or not at all.
/// </summary>
/// <remarks>
/// <para>
/// <b>Shape:</b> <c>channel: social</c>; <c>actor { kind: persona, personaId, actingHumanId, sessionId }</c>; the origin
/// (<c>participant</c> or <c>controller-as-persona</c>); server wall clock and exercise scenario time; <c>target
/// { entityType: dm_message, entityId }</c>; payload <c>{ conversationId, recipientPersonaId, sequence }</c>.
/// </para>
/// <para>
/// <b>Never the body.</b> A direct message is private between two personas; the event records that it was sent, by whom and
/// to whom, never what it said. Staff read the text through the staff read API (story 03), not through telemetry.
/// </para>
/// <para>
/// <b>Server-owned.</b> <see cref="EventType"/> is in <c>ServerOwnedTelemetryEventTypes</c>, so <c>POST /api/telemetry</c>
/// refuses a client-supplied <c>dm</c> event: a row of this type can only have come from <see cref="DmMessageWriter"/>.
/// </para>
/// </remarks>
public static class DmTelemetry
{
    /// <summary>The XC-004 <c>eventType</c> of a stored direct message.</summary>
    public const string EventType = "dm";

    /// <summary>The channel the event is filed under (DMs are part of the social network).</summary>
    public const string Channel = "social";

    /// <summary>The target entity type.</summary>
    public const string TargetEntityType = "dm_message";

    private const string PersonaActorKind = "persona";
    private const string FallbackTimeZone = "UTC";

    private static readonly JsonSerializerOptions PayloadOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>Builds the one <c>dm</c> event for a newly stored message.</summary>
    /// <param name="message">The message as it will be persisted.</param>
    /// <param name="recipientPersonaId">The other member of the conversation.</param>
    /// <param name="sessionId">The acting session, when there is one.</param>
    /// <param name="timeZone">The exercise's time zone (blank means UTC).</param>
    /// <returns>The telemetry row to add to the same unit of work.</returns>
    public static TelemetryEvent ForMessage(DmMessage message, Guid recipientPersonaId, Guid? sessionId, string? timeZone)
    {
        ArgumentNullException.ThrowIfNull(message);

        return new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = message.ExerciseId,
            EventType = EventType,
            Channel = Channel,
            Actor = new TelemetryActor
            {
                Kind = PersonaActorKind,
                PersonaId = message.SenderPersonaId.ToString(),

                // Off-envelope empty strings are null-omitted (v0: actor.actingHumanId is string().min(1).optional()).
                ActingHumanId = string.IsNullOrEmpty(message.ActingHumanId) ? null : message.ActingHumanId,
                SessionId = sessionId?.ToString(),
            },
            Origin = message.Origin,
            WallClockTime = message.CreatedWallClock,
            ScenarioTime = message.CreatedScenarioTime,
            TimeZone = string.IsNullOrWhiteSpace(timeZone) ? FallbackTimeZone : timeZone,
            Target = new TelemetryTarget
            {
                EntityType = TargetEntityType,
                EntityId = message.Id.ToString(),
            },
            Payload = JsonSerializer.Serialize(
                new DmEventPayload(message.ConversationId.ToString(), recipientPersonaId.ToString(), message.Sequence),
                PayloadOptions),
            EmittedAt = message.CreatedWallClock,
        };
    }

    /// <summary>The <c>dm</c> payload. Ids and the sequence only, never the body.</summary>
    /// <param name="ConversationId">The conversation.</param>
    /// <param name="RecipientPersonaId">The other member.</param>
    /// <param name="Sequence">The message's per-conversation sequence.</param>
    private sealed record DmEventPayload(
        [property: JsonPropertyName("conversationId")] string ConversationId,
        [property: JsonPropertyName("recipientPersonaId")] string RecipientPersonaId,
        [property: JsonPropertyName("sequence")] long Sequence);
}
