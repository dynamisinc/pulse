namespace Pulse.WebApi.Features.DirectMessages.Staff;

using System.Text.Json.Serialization;

/// <summary>
/// The staff send body (story 02): <c>{senderPersonaId, recipientPersonaId, body, clientMessageId}</c>. Nullable so a missing
/// field is a validation 400, never a deserialization failure. The sender is the console's CHOICE of persona; what the
/// server proves is the caller's controller role. There is deliberately no origin, acting human or exercise field: those
/// come from the session.
/// </summary>
public sealed class StaffSendDmRequest
{
    /// <summary>The persona to send as (must be in this exercise, not archived, and held by no participant).</summary>
    [JsonPropertyName("senderPersonaId")]
    public Guid? SenderPersonaId { get; init; }

    /// <summary>The persona to message.</summary>
    [JsonPropertyName("recipientPersonaId")]
    public Guid? RecipientPersonaId { get; init; }

    /// <summary>The raw body (sanitized server-side).</summary>
    [JsonPropertyName("body")]
    public string? Body { get; init; }

    /// <summary>The console's idempotency key for this send.</summary>
    [JsonPropertyName("clientMessageId")]
    public string? ClientMessageId { get; init; }
}

/// <summary>The 409 reasons of the staff send, in the house <c>{reason}</c> shape (<see cref="DmRefusalDto"/>).</summary>
public static class StaffDmRefusalReasons
{
    /// <summary>The chosen sender persona is held by a participant (OD-2): staff never speak in a trainee's name.</summary>
    public const string ParticipantHeldPersona = "participant-held-persona";
}
