namespace Pulse.WebApi.Features.ExerciseConfiguration.SignInMethods;

using System.Text.Json.Serialization;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// <c>GET</c>/<c>PUT /api/staff/sign-in-methods</c> response: which participant sign-in methods the resolved exercise
/// allows (identity-auth-roles/22, #577). Staff-world only.
/// </summary>
public sealed class SignInMethodsDto
{
    /// <summary>Echo of the server-resolved scope. Never an input.</summary>
    [JsonPropertyName("exerciseId")]
    public required string ExerciseId { get; init; }

    /// <summary>Whether personal sign-in links are accepted.</summary>
    [JsonPropertyName("personalLink")]
    public required bool PersonalLink { get; init; }

    /// <summary>Whether a sign-in name with today's word is accepted.</summary>
    [JsonPropertyName("dayWord")]
    public required bool DayWord { get; init; }

    /// <summary>Whether a handle with a password is accepted.</summary>
    [JsonPropertyName("password")]
    public required bool Password { get; init; }

    /// <summary>Whether the exercise has participant accounts, in which case one method must stay on.</summary>
    [JsonPropertyName("hasParticipantAccounts")]
    public required bool HasParticipantAccounts { get; init; }

    /// <summary>Projects the stored bit set.</summary>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <param name="methods">The stored methods.</param>
    /// <param name="hasParticipantAccounts">Whether participant accounts exist.</param>
    /// <returns>The response body.</returns>
    public static SignInMethodsDto From(Guid exerciseId, ExerciseSignInMethods methods, bool hasParticipantAccounts) => new()
    {
        ExerciseId = exerciseId.ToString(),
        PersonalLink = methods.HasFlag(ExerciseSignInMethods.PersonalLink),
        DayWord = methods.HasFlag(ExerciseSignInMethods.DayWord),
        Password = methods.HasFlag(ExerciseSignInMethods.Password),
        HasParticipantAccounts = hasParticipantAccounts,
    };
}

/// <summary>
/// <c>PUT /api/staff/sign-in-methods</c> request: the switches to change. An absent one keeps its stored value, never an
/// implied "off"; naming none is a 400. It names no exercise (COR-001).
/// </summary>
public sealed class UpdateSignInMethodsRequest
{
    /// <summary>Accept personal sign-in links.</summary>
    [JsonPropertyName("personalLink")]
    public bool? PersonalLink { get; init; }

    /// <summary>Accept a sign-in name with today's word.</summary>
    [JsonPropertyName("dayWord")]
    public bool? DayWord { get; init; }

    /// <summary>Accept a handle with a password.</summary>
    [JsonPropertyName("password")]
    public bool? Password { get; init; }
}

/// <summary>
/// <c>GET /api/auth/participant/methods</c> response (pre-auth): which forms the participant sign-in page offers. It
/// carries nothing else about the exercise.
/// </summary>
public sealed class ParticipantSignInMethodsDto
{
    /// <summary>Whether to offer the personal-link form.</summary>
    [JsonPropertyName("personalLink")]
    public required bool PersonalLink { get; init; }

    /// <summary>Whether to offer the day-word form.</summary>
    [JsonPropertyName("dayWord")]
    public required bool DayWord { get; init; }

    /// <summary>Whether to offer the password form.</summary>
    [JsonPropertyName("password")]
    public required bool Password { get; init; }
}
