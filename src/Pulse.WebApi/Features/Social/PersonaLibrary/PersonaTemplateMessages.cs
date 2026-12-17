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

    /// <summary>
    /// The 400 when a template's <c>avatarOrganizationMediaId</c> does not name an image of the caller's organization
    /// (#57). Another organization's id and an unknown id read the same.
    /// </summary>
    public const string AvatarMediaNotInOrganization = "That image does not belong to this organization's library.";

    /// <summary>The 400 when a body sets both avatar sources (#57).</summary>
    public const string AvatarSourceConflict = "Send either avatarLibraryId or avatarOrganizationMediaId, not both.";

    /// <summary>The 400 when <c>avatarLibraryId</c> is neither a string nor <c>null</c> (#57).</summary>
    public const string AvatarLibraryIdType = "avatarLibraryId must be a library item id or null.";

    /// <summary>The 400 when <c>avatarOrganizationMediaId</c> is neither an id string nor <c>null</c> (#57).</summary>
    public const string AvatarOrganizationMediaIdType = "avatarOrganizationMediaId must be an image id or null.";

    /// <summary>The 400 when a template's <c>avatarLibraryId</c> is not in the bundled library (#57).</summary>
    /// <param name="id">The raw id (echoed sanitized and length-capped).</param>
    /// <returns>The message.</returns>
    public static string UnknownAvatarLibraryItem(string id) =>
        "Unknown avatar library item: " + PersonaProfilePatchParser.EchoSafe(id ?? string.Empty) + ".";

    /// <summary>The body names a field outside the template fields.</summary>
    /// <param name="name">The raw field name (echoed sanitized and length-capped).</param>
    /// <returns>The message.</returns>
    public static string UnknownField(string name) =>
        "Unknown field '" + PersonaProfilePatchParser.EchoSafe(name) + "'. Allowed fields: "
        + string.Join(", ", PersonaTemplateRequestParser.Fields) + ".";
}
