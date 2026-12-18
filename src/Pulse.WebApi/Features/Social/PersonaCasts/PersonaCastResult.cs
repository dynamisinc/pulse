namespace Pulse.WebApi.Features.Social.PersonaCasts;

/// <summary>What a cast operation did (#54). <see cref="PersonaCastEndpoints"/> maps each value to a status.</summary>
public enum PersonaCastOutcome
{
    /// <summary>The cast was created. 201.</summary>
    Created,

    /// <summary>The cast was read, updated, archived or restored (or the call was an idempotent no-op). 200.</summary>
    Updated,

    /// <summary>A value rule failed. Nothing was written. 400.</summary>
    Invalid,

    /// <summary>No cast with that id in the caller's organization (unknown and foreign read the same). 404.</summary>
    NotFound,

    /// <summary>The name is taken in the organization. Nothing was written. 409.</summary>
    Conflict,
}

/// <summary>The result of a <see cref="PersonaCastService"/> call.</summary>
/// <param name="Outcome">What the call did.</param>
/// <param name="Cast">The cast with its members, for <see cref="PersonaCastOutcome.Created"/> / <see cref="PersonaCastOutcome.Updated"/>.</param>
/// <param name="Error">The 400 / 409 message.</param>
public sealed record PersonaCastResult(PersonaCastOutcome Outcome, PersonaCastDto? Cast = null, string? Error = null)
{
    /// <summary>A created cast.</summary>
    /// <param name="cast">The projection.</param>
    /// <returns>The result.</returns>
    public static PersonaCastResult Created(PersonaCastDto cast) => new(PersonaCastOutcome.Created, cast);

    /// <summary>A read, updated (or unchanged) cast.</summary>
    /// <param name="cast">The projection.</param>
    /// <returns>The result.</returns>
    public static PersonaCastResult Updated(PersonaCastDto cast) => new(PersonaCastOutcome.Updated, cast);

    /// <summary>A value rule failed.</summary>
    /// <param name="error">The 400 message.</param>
    /// <returns>The result.</returns>
    public static PersonaCastResult Invalid(string error) => new(PersonaCastOutcome.Invalid, Error: error);

    /// <summary>The id did not resolve in the caller's organization.</summary>
    /// <returns>The result.</returns>
    public static PersonaCastResult NotFound() => new(PersonaCastOutcome.NotFound);

    /// <summary>The name is taken.</summary>
    /// <param name="error">The 409 message.</param>
    /// <returns>The result.</returns>
    public static PersonaCastResult Conflict(string error) => new(PersonaCastOutcome.Conflict, Error: error);
}
