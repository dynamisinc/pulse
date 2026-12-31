namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

/// <summary>
/// Parses and validates the body of <c>POST /api/staff/personas</c> (persona-management 03). Strict, pure and static:
/// no database, no scope, no clock.
/// </summary>
/// <remarks>
/// <para>
/// <b>Shape.</b> A JSON object naming only <see cref="Fields"/> (matched exactly, camelCase), each at most once.
/// Any other field (including <c>exerciseId</c>, <c>kind</c>, <c>castable</c>, <c>location</c>) is refused with a 400,
/// never ignored; field names are checked before any value. The exercise is never read from the body (COR-001).
/// </para>
/// <para>
/// <b>Values.</b> <c>displayName</c>, <c>handle</c> and <c>personaType</c> are required. <c>displayName</c> follows the
/// PATCH's rules exactly (<see cref="PersonaProfilePatchParser.ParseDisplayName"/>: sanitizer, NFR-004, bound and
/// visible-character check). <c>handle</c> follows <see cref="PersonaHandleRule"/>. <c>personaType</c> and
/// <c>audienceBand</c> must be values of their closed unions; <c>audienceBand</c> <c>null</c> or absent means the
/// type's default. <c>verified</c> is <c>true</c>/<c>false</c> (absent = <c>false</c>, never <c>null</c>).
/// <c>avatarMediaId</c> <c>null</c> or absent means no avatar; a malformed id gets the same text as an unknown or
/// cross-exercise one (DP-16). <c>templateId</c>, <c>bio</c>, <c>voiceNotes</c> and <c>backstory</c> (#53) are
/// optional and nullable; a malformed <c>templateId</c> gets the same text as an unknown or foreign-organization one.
/// </para>
/// </remarks>
public static class PersonaCreateRequestParser
{
    /// <summary>Wire name of the persona-type field.</summary>
    public const string PersonaTypeField = "personaType";

    /// <summary>Wire name of the audience-band field.</summary>
    public const string AudienceBandField = "audienceBand";

    /// <summary>Wire name of the template-id field (persona-management 01, #53).</summary>
    public const string TemplateIdField = "templateId";

    /// <summary>The ten fields a create body may name, in their canonical order (#53 added the last four).</summary>
    public static IReadOnlyList<string> Fields { get; } =
    [
        PersonaProfilePatchParser.DisplayNameField,
        PersonaProfilePatchParser.HandleField,
        PersonaTypeField,
        AudienceBandField,
        PersonaProfilePatchParser.VerifiedField,
        PersonaProfilePatchParser.AvatarMediaIdField,
        TemplateIdField,
        PersonaProfilePatchParser.BioField,
        PersonaProfilePatchParser.VoiceNotesField,
        PersonaProfilePatchParser.BackstoryField,
    ];

    /// <summary>Validates <paramref name="body"/> as a persona-create request.</summary>
    /// <param name="body">The parsed request body.</param>
    /// <param name="request">The normalized request, when the body is valid.</param>
    /// <param name="error">The 400 message, when the body is invalid.</param>
    /// <returns><c>true</c> when the body is a valid request; otherwise <c>false</c>.</returns>
    public static bool TryParse(
        JsonElement body,
        [NotNullWhen(true)] out PersonaCreateRequest? request,
        [NotNullWhen(false)] out string? error)
    {
        request = null;

        if (body.ValueKind != JsonValueKind.Object)
        {
            error = PersonaAdminMessages.CreateBodyNotObject;
            return false;
        }

        // Pass 1: field NAMES only, so an unknown or repeated field is refused whatever the values say.
        error = CheckFieldNames(body);
        if (error is not null)
        {
            return false;
        }

        // Pass 2: values, in body order; the first invalid one is reported.
        string? displayName = null;
        string? handle = null;
        string? personaType = null;
        string? audienceBand = null;
        var verified = false;
        Guid? avatarMediaId = null;
        Guid? templateId = null;
        string? bio = null;
        string? voiceNotes = null;
        string? backstory = null;

        foreach (var property in body.EnumerateObject())
        {
            switch (property.Name)
            {
                case PersonaProfilePatchParser.DisplayNameField:
                    error = PersonaProfilePatchParser.ParseDisplayName(property.Value, out var name);
                    displayName = name.Value;
                    break;
                case PersonaProfilePatchParser.HandleField:
                    error = PersonaProfilePatchParser.ParseHandle(property.Value, PersonaAdminMessages.HandleRequired, out handle);
                    break;
                case PersonaTypeField:
                    error = ParsePersonaType(property.Value, out personaType);
                    break;
                case AudienceBandField:
                    error = ParseAudienceBand(property.Value, out audienceBand);
                    break;
                case PersonaProfilePatchParser.VerifiedField:
                    error = PersonaProfilePatchParser.ParseVerified(property.Value, out var mark);
                    verified = mark.Value;
                    break;
                case PersonaProfilePatchParser.AvatarMediaIdField:
                    error = PersonaProfilePatchParser.ParseMediaId(property.Value, PersonaAdminMessages.AvatarMediaNotFound, out var avatar);
                    avatarMediaId = avatar.Value;
                    break;
                case TemplateIdField:
                    error = PersonaProfilePatchParser.ParseMediaId(property.Value, PersonaAdminMessages.TemplateNotFound, out var template);
                    templateId = template.Value;
                    break;
                case PersonaProfilePatchParser.BioField:
                    error = PersonaProfilePatchParser.ParseBio(property.Value, out var bioField);
                    bio = bioField.Value;
                    break;
                case PersonaProfilePatchParser.VoiceNotesField:
                    error = PersonaProfilePatchParser.ParseVoiceNotes(property.Value, out var notesField);
                    voiceNotes = notesField.Value;
                    break;
                case PersonaProfilePatchParser.BackstoryField:
                    error = PersonaProfilePatchParser.ParseBackstory(property.Value, out var backstoryField);
                    backstory = backstoryField.Value;
                    break;
                default:
                    // Unreachable: pass 1 admitted only the known names.
                    error = PersonaAdminMessages.UnknownCreateField(property.Name);
                    break;
            }

            if (error is not null)
            {
                return false;
            }
        }

        if (displayName is null)
        {
            error = PersonaAdminMessages.DisplayNameRequired;
            return false;
        }

        if (handle is null)
        {
            error = PersonaAdminMessages.HandleRequired;
            return false;
        }

        if (personaType is null)
        {
            error = PersonaAdminMessages.PersonaTypeRequired;
            return false;
        }

        var raw = new PersonaCreateRequest
        {
            DisplayName = displayName,
            Handle = handle,
            PersonaType = personaType,
            AudienceBand = audienceBand,
            Verified = verified,
            AvatarMediaId = avatarMediaId,
            TemplateId = templateId,
            Bio = bio,
            VoiceNotes = voiceNotes,
            Backstory = backstory,
        };

        // The same normalization the service re-applies: resolves the default band from the type.
        if (!raw.TryNormalize(out request, out _, out error))
        {
            return false;
        }

        return true;
    }

    private static string? CheckFieldNames(JsonElement body)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var property in body.EnumerateObject())
        {
            if (!Fields.Contains(property.Name, StringComparer.Ordinal))
            {
                return PersonaAdminMessages.UnknownCreateField(property.Name);
            }

            if (!seen.Add(property.Name))
            {
                return PersonaAdminMessages.DuplicateField(property.Name);
            }
        }

        return null;
    }

    internal static string? ParsePersonaType(JsonElement value, out string? personaType)
    {
        personaType = null;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                return PersonaAdminMessages.PersonaTypeRequired;
            case JsonValueKind.String:
                var candidate = value.GetString()!;
                if (!Ops.EngineContentSeed.PersonaCastSeeder.IsKnownPersonaType(candidate))
                {
                    return PersonaAdminMessages.PersonaTypeInvalid;
                }

                personaType = candidate;
                return null;
            default:
                return PersonaAdminMessages.PersonaTypeInvalid;
        }
    }

    internal static string? ParseAudienceBand(JsonElement value, out string? audienceBand)
    {
        audienceBand = null;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                // null = the type's default, like an absent field.
                return null;
            case JsonValueKind.String:
                var candidate = value.GetString()!;
                if (!Ops.EngineContentSeed.PersonaCastSeeder.IsKnownAudienceBand(candidate))
                {
                    return PersonaAdminMessages.AudienceBandInvalid;
                }

                audienceBand = candidate;
                return null;
            default:
                return PersonaAdminMessages.AudienceBandInvalid;
        }
    }
}
