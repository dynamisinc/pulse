namespace Pulse.WebApi.Features.Identity.Credentials;

using System.Globalization;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// The XC-004 events of the PARTICIPANT credential flows (identity-auth-roles/21; the 2026-10-19 amendment: participant
/// credential events, unlike staff ones, are exercise <see cref="TelemetryEvent"/>s). Built against the locked v0 envelope
/// exactly as <see cref="EasyLoginTelemetry"/> builds its events: <c>channel: system</c>, server wall clock plus the
/// exercise's scenario time and zone (<see cref="EasyLoginEventTime"/>), target = the account. The caller adds the event to
/// the SAME unit of work as the mutation it describes.
/// </summary>
/// <remarks>
/// <b>No secret can be carried.</b> Every payload is built from typed values only (literals, counts, booleans, an
/// instant); no parameter accepts a token, a link, a password or an email address.
/// </remarks>
public static class ParticipantCredentialTelemetry
{
    /// <summary>Event type: a participant's password changed (a reset link redeemed).</summary>
    public const string CredentialChangedEventType = PasswordResetService.CredentialChangedKind;

    /// <summary>Event type: a planner or controller issued a participant reset link.</summary>
    public const string ResetIssuedEventType = "participant.password.reset-issued";

    /// <summary>Event type: a planner or controller set a one-time temporary password.</summary>
    public const string TemporaryPasswordSetEventType = "participant.password.temporary-set";

    /// <summary>The target entity type (the participant's account).</summary>
    public const string AccountEntityType = EasyLoginTelemetry.AccountEntityType;

    /// <summary>A forgot-password request issued a reset link for <paramref name="accountId"/> (system actor: pre-auth).</summary>
    /// <param name="exerciseId">The host-resolved exercise.</param>
    /// <param name="accountId">The account the link is for.</param>
    /// <param name="time">The one clock read shared with the mutation.</param>
    /// <returns>The event.</returns>
    public static TelemetryEvent ResetRequested(Guid exerciseId, Guid accountId, EasyLoginEventTime time) =>
        Build(
            exerciseId,
            ParticipantForgotPasswordService.ResetRequestedEventType,
            new TelemetryActor { Kind = EasyLoginTelemetry.SystemActorKind },
            accountId,
            "{\"via\":\"forgot\"}",
            time);

    /// <summary>A staff member issued a reset link for <paramref name="accountId"/>.</summary>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="staff">The acting staff user and role.</param>
    /// <param name="accountId">The account.</param>
    /// <param name="emailAttempted">Whether the link is also being emailed (mailer configured and the account has an email).</param>
    /// <param name="time">The one clock read shared with the mutation.</param>
    /// <returns>The event.</returns>
    public static TelemetryEvent ResetIssued(Guid exerciseId, EasyLoginStaffActor staff, Guid accountId, bool emailAttempted, EasyLoginEventTime time) =>
        Build(
            exerciseId,
            ResetIssuedEventType,
            StaffActor(staff),
            accountId,
            emailAttempted ? "{\"emailAttempted\":true}" : "{\"emailAttempted\":false}",
            time);

    /// <summary>A staff member set a temporary password for <paramref name="accountId"/> (never the password itself).</summary>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="staff">The acting staff user and role.</param>
    /// <param name="accountId">The account.</param>
    /// <param name="sessionsEnded">How many live sessions it ended.</param>
    /// <param name="tokensVoided">How many outstanding credential tokens it voided.</param>
    /// <param name="expiresAt">When the temporary password stops working.</param>
    /// <param name="time">The one clock read shared with the mutation.</param>
    /// <returns>The event.</returns>
    public static TelemetryEvent TemporaryPasswordSet(
        Guid exerciseId,
        EasyLoginStaffActor staff,
        Guid accountId,
        int sessionsEnded,
        int tokensVoided,
        DateTimeOffset expiresAt,
        EasyLoginEventTime time) =>
        Build(
            exerciseId,
            TemporaryPasswordSetEventType,
            StaffActor(staff),
            accountId,
            string.Create(
                CultureInfo.InvariantCulture,
                $"{{\"sessionsEnded\":{sessionsEnded},\"tokensVoided\":{tokensVoided},\"expiresAt\":\"{expiresAt.ToUniversalTime():O}\"}}"),
            time);

    /// <summary>
    /// The participant set a new password from a reset link (<c>identity.credential.changed</c>): actor = the participant
    /// (the token proved who they are), target = the account.
    /// </summary>
    /// <param name="exerciseId">The account's exercise.</param>
    /// <param name="accountId">The account.</param>
    /// <param name="sessionsRevoked">How many live sessions the change revoked.</param>
    /// <param name="tokensVoided">How many other outstanding credential tokens it voided.</param>
    /// <param name="time">The one clock read shared with the mutation.</param>
    /// <returns>The event.</returns>
    public static TelemetryEvent CredentialChanged(Guid exerciseId, Guid accountId, int sessionsRevoked, int tokensVoided, EasyLoginEventTime time) =>
        Build(
            exerciseId,
            CredentialChangedEventType,
            new TelemetryActor { Kind = EasyLoginTelemetry.ParticipantActorKind, ParticipantId = accountId.ToString() },
            accountId,
            string.Create(
                CultureInfo.InvariantCulture,
                $"{{\"via\":\"reset\",\"sessionsRevoked\":{sessionsRevoked},\"tokensVoided\":{tokensVoided}}}"),
            time);

    private static TelemetryActor StaffActor(EasyLoginStaffActor staff)
    {
        ArgumentNullException.ThrowIfNull(staff);
        return new TelemetryActor
        {
            Kind = EasyLoginTelemetry.SystemActorKind,
            Role = string.IsNullOrWhiteSpace(staff.Role) ? null : staff.Role,
            ActingHumanId = staff.StaffUserId is { } id && id != Guid.Empty ? id.ToString() : null,
        };
    }

    private static TelemetryEvent Build(Guid exerciseId, string eventType, TelemetryActor actor, Guid accountId, string payload, EasyLoginEventTime time)
    {
        if (exerciseId == Guid.Empty || accountId == Guid.Empty)
        {
            throw new ArgumentException("An empty id cannot be recorded.");
        }

        ArgumentNullException.ThrowIfNull(time);
        return new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = EasyLoginTelemetry.SchemaVersion,
            ExerciseId = exerciseId,
            EventType = eventType,
            Channel = EasyLoginTelemetry.Channel,
            Actor = actor,
            WallClockTime = time.WallClock,
            ScenarioTime = time.ScenarioTime,
            TimeZone = time.TimeZone,
            Target = new TelemetryTarget { EntityType = AccountEntityType, EntityId = accountId.ToString() },
            Payload = payload,
            EmittedAt = time.WallClock,
        };
    }
}
