namespace Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>What a template operation did (#53). <see cref="PersonaLibraryEndpoints"/> maps each value to a status.</summary>
public enum PersonaTemplateOutcome
{
    /// <summary>The template was created (create, clone). 201.</summary>
    Created,

    /// <summary>The template was updated, archived or restored (or the call was an idempotent no-op). 200.</summary>
    Updated,

    /// <summary>A value rule failed. Nothing was written. 400.</summary>
    Invalid,

    /// <summary>No template with that id in the caller's organization (unknown and foreign read the same). 404.</summary>
    NotFound,

    /// <summary>The handle is taken in the organization's library. Nothing was written. 409.</summary>
    Conflict,
}

/// <summary>The result of a <see cref="PersonaTemplateService"/> call.</summary>
/// <param name="Outcome">What the call did.</param>
/// <param name="Template">The template's staff projection, for <see cref="PersonaTemplateOutcome.Created"/> / <see cref="PersonaTemplateOutcome.Updated"/>.</param>
/// <param name="Error">The 400 / 409 message.</param>
public sealed record PersonaTemplateResult(
    PersonaTemplateOutcome Outcome,
    PersonaTemplateDto? Template = null,
    string? Error = null)
{
    /// <summary>A created template.</summary>
    /// <param name="template">The projection.</param>
    /// <returns>The result.</returns>
    public static PersonaTemplateResult Created(PersonaTemplateDto template) => new(PersonaTemplateOutcome.Created, template);

    /// <summary>An updated (or unchanged) template.</summary>
    /// <param name="template">The projection.</param>
    /// <returns>The result.</returns>
    public static PersonaTemplateResult Updated(PersonaTemplateDto template) => new(PersonaTemplateOutcome.Updated, template);

    /// <summary>A value rule failed.</summary>
    /// <param name="error">The 400 message.</param>
    /// <returns>The result.</returns>
    public static PersonaTemplateResult Invalid(string error) => new(PersonaTemplateOutcome.Invalid, Error: error);

    /// <summary>The id did not resolve in the caller's organization.</summary>
    /// <returns>The result.</returns>
    public static PersonaTemplateResult NotFound() => new(PersonaTemplateOutcome.NotFound);

    /// <summary>The handle is taken.</summary>
    /// <param name="error">The 409 message.</param>
    /// <returns>The result.</returns>
    public static PersonaTemplateResult Conflict(string error) => new(PersonaTemplateOutcome.Conflict, Error: error);
}
