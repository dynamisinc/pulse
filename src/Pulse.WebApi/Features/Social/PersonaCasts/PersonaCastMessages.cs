namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Globalization;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The 400 / 409 texts of the cast routes and the cast seed (persona-management 02, #54), as plain JSON strings. The texts
/// the story contract fixes word for word are marked so.
/// </summary>
public static class PersonaCastMessages
{
    /// <summary>The create body is missing, is not JSON, or is not a JSON object.</summary>
    public const string CreateBodyNotObject = "The request body must be a JSON object with name and templateIds.";

    /// <summary><c>name</c> is missing or <c>null</c>.</summary>
    public const string NameRequired = "name is required.";

    /// <summary><c>name</c> is not a string.</summary>
    public const string NameType = "name must be a string.";

    /// <summary><c>name</c> is blank after sanitizing, or longer than the bound.</summary>
    public static readonly string NameLength = string.Create(
        CultureInfo.InvariantCulture, $"name must be 1 to {PersonaCast.MaxNameLength} characters.");

    /// <summary><c>name</c> holds a control or bidirectional-override character.</summary>
    public const string NameForbiddenCharacter = "name must not contain control characters.";

    /// <summary><c>description</c> is neither a string nor <c>null</c>.</summary>
    public const string DescriptionType = "description must be a string or null.";

    /// <summary><c>description</c> is longer than the bound.</summary>
    public static readonly string DescriptionLength = string.Create(
        CultureInfo.InvariantCulture, $"description must be at most {PersonaCast.MaxDescriptionLength} characters.");

    /// <summary><c>description</c> holds a control character other than a line break or tab.</summary>
    public const string DescriptionForbiddenCharacter = "description must not contain control characters.";

    /// <summary><c>templateIds</c> is missing or <c>null</c> on create.</summary>
    public const string TemplateIdsRequired = "templateIds is required.";

    /// <summary><c>templateIds</c> is not an array of id strings.</summary>
    public const string TemplateIdsType = "templateIds must be an array of template ids.";

    /// <summary>The contract's over-200 refusal.</summary>
    public static readonly string TooManyMembers = string.Create(
        CultureInfo.InvariantCulture, $"A cast can hold at most {PersonaCast.MaxMembers} templates.");

    /// <summary>The 409 when another cast of the organization holds the name (contract text).</summary>
    /// <param name="name">The cleaned name.</param>
    /// <returns>The message.</returns>
    public static string NameTaken(string name) => "A cast named '" + name + "' already exists in this organization.";

    /// <summary>
    /// The 400 when a template id is unknown or belongs to another organization (contract text; the two read the same).
    /// </summary>
    /// <param name="templateId">The id.</param>
    /// <returns>The message.</returns>
    public static string TemplateNotInLibrary(Guid templateId) =>
        "Template " + templateId.ToString() + " is not in this organization's library.";

    /// <summary>The 400 when <c>templateIds</c> names one template twice (a template belongs to a cast at most once).</summary>
    /// <param name="templateId">The id.</param>
    /// <returns>The message.</returns>
    public static string TemplateListedTwice(Guid templateId) =>
        "Template " + templateId.ToString() + " is listed more than once.";

    /// <summary>The body names a field outside the cast fields.</summary>
    /// <param name="name">The raw field name (echoed sanitized and length-capped).</param>
    /// <returns>The message.</returns>
    public static string UnknownField(string name) =>
        "Unknown field '" + PersonaProfilePatchParser.EchoSafe(name) + "'. Allowed fields: "
        + string.Join(", ", PersonaCastRequestParser.Fields) + ".";

    // ---- The seed (POST /api/staff/personas/seed-cast). ----

    /// <summary>The seed body is missing, is not JSON, or is not a JSON object.</summary>
    public const string SeedBodyNotObject = "The request body must be a JSON object with castId.";

    /// <summary><c>castId</c> is missing, <c>null</c> or not an id string.</summary>
    public const string SeedCastIdInvalid = "castId must be a cast id.";

    /// <summary><c>includeInAiCast</c> is not a boolean.</summary>
    public const string SeedIncludeInAiCastType = "includeInAiCast must be true or false.";

    /// <summary>The contract's lifecycle refusal (409).</summary>
    public const string SeedLifecycleClosed =
        "Casts can be seeded while the exercise is in build or staged. Once it is live, add personas one at a time with New persona.";

    /// <summary>The contract's archived-cast refusal (409).</summary>
    public const string SeedCastArchived = "This cast is archived. Restore it before seeding.";

    /// <summary>The seed body names a field outside <c>castId</c> / <c>includeInAiCast</c>.</summary>
    /// <param name="name">The raw field name (echoed sanitized and length-capped).</param>
    /// <returns>The message.</returns>
    public static string UnknownSeedField(string name) =>
        "Unknown field '" + PersonaProfilePatchParser.EchoSafe(name) + "'. Allowed fields: "
        + string.Join(", ", PersonaCastSeedRequestParser.Fields) + ".";

    /// <summary>The skip reason for an archived template (contract text).</summary>
    public const string SkipTemplateArchived = "template archived";

    /// <summary>The skip reason for a handle already held by a persona of the exercise, archived included (contract text).</summary>
    public const string SkipAlreadyInExercise = "already in this exercise";

    /// <summary>
    /// The skip reason for a template the persona create rules refuse (a 400: a template authored before a create rule
    /// tightened). The other members are still created.
    /// </summary>
    public const string SkipTemplateNotCreatable = "template could not be created";

    /// <summary>The 409 when a concurrent edit of the same cast won (a member row race, or the row changed under the save).</summary>
    public const string CastChangedConcurrently = "This cast was changed by someone else. Reload it and try again.";
}
