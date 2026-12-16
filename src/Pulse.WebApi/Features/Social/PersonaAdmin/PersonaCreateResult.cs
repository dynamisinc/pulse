namespace Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>What a persona create did. <see cref="PersonaAdminEndpoints"/> maps each value to an HTTP status.</summary>
public enum PersonaCreateOutcome
{
    /// <summary>The persona was written and read back. 201.</summary>
    Created,

    /// <summary>A value rule failed, or the avatar id does not name an image in the caller's exercise. Nothing was written. 400.</summary>
    Invalid,

    /// <summary>Another persona in the caller's exercise already holds the handle (case-insensitively). Nothing was written. 409.</summary>
    Conflict,

    /// <summary>The request's exercise scope is unresolved. Fails closed; nothing was read or written. 401.</summary>
    ScopeUnresolved,
}

/// <summary>The result of <see cref="PersonaCreateService.CreateAsync"/>.</summary>
/// <param name="Outcome">What the call did.</param>
/// <param name="Persona">The created persona's staff projection (signed avatar URL). Set only for <see cref="PersonaCreateOutcome.Created"/>.</param>
/// <param name="Error">The 400 / 409 message. Set only for <see cref="PersonaCreateOutcome.Invalid"/> and <see cref="PersonaCreateOutcome.Conflict"/>.</param>
public sealed record PersonaCreateResult(
    PersonaCreateOutcome Outcome,
    StaffPersonaResponseDto? Persona = null,
    string? Error = null)
{
    /// <summary>The persona was created; <paramref name="persona"/> is the read-back.</summary>
    /// <param name="persona">The staff projection.</param>
    /// <returns>A <see cref="PersonaCreateOutcome.Created"/> result.</returns>
    public static PersonaCreateResult Created(StaffPersonaResponseDto persona) =>
        new(PersonaCreateOutcome.Created, Persona: persona);

    /// <summary>A value rule failed.</summary>
    /// <param name="error">The 400 message.</param>
    /// <returns>An <see cref="PersonaCreateOutcome.Invalid"/> result.</returns>
    public static PersonaCreateResult Invalid(string error) => new(PersonaCreateOutcome.Invalid, Error: error);

    /// <summary>The handle is taken in the exercise.</summary>
    /// <param name="error">The 409 message.</param>
    /// <returns>A <see cref="PersonaCreateOutcome.Conflict"/> result.</returns>
    public static PersonaCreateResult Conflict(string error) => new(PersonaCreateOutcome.Conflict, Error: error);

    /// <summary>The request has no resolved exercise scope.</summary>
    /// <returns>A <see cref="PersonaCreateOutcome.ScopeUnresolved"/> result.</returns>
    public static PersonaCreateResult ScopeUnresolved() => new(PersonaCreateOutcome.ScopeUnresolved);
}
