namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The 400 / 409 texts specific to the persona-library endpoints (persona-management 01, #53), as plain JSON strings.
/// Field texts shared with the persona endpoints (display name, handle, type, band, bio, backstory, voice-notes length)
/// come from <see cref="PersonaAdminMessages"/>, so one field reads the same on every door.
/// </summary>
public static class PersonaTemplateMessages
{
    /// <summary>The create body is missing, is not JSON, or is not a JSON object.</summary>
    public const string CreateBodyNotObject =
        "The request body must be a JSON object with displayName, handle, personaType and voiceNotes.";

    /// <summary><c>voiceNotes</c> is missing, <c>null</c> or blank after sanitizing (it is required, COR-020).</summary>
    public const string VoiceNotesRequired = "voiceNotes is required and must not be blank.";

    /// <summary>The 409 when another template of the organization holds the handle (case-insensitively, archived included).</summary>
    /// <param name="handle">The normalized handle (no leading <c>@</c>).</param>
    /// <returns>The message.</returns>
    public static string HandleTaken(string handle) => "@" + handle + " is already used in this organization's library.";

    /// <summary>The body names a field outside the template fields.</summary>
    /// <param name="name">The raw field name (echoed sanitized and length-capped).</param>
    /// <returns>The message.</returns>
    public static string UnknownField(string name) =>
        "Unknown field '" + PersonaProfilePatchParser.EchoSafe(name) + "'. Allowed fields: "
        + string.Join(", ", PersonaTemplateRequestParser.Fields) + ".";
}
