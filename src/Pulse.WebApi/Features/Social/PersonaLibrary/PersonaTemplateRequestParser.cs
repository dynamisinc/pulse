namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using System.Diagnostics.CodeAnalysis;
using System.Text.Json;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// Parses and validates the bodies of <c>POST /api/staff/persona-templates</c> and
/// <c>PATCH /api/staff/persona-templates/{id}</c> (persona-management 01, #53). Strict, pure and static: no database,
/// no scope, no clock.
/// </summary>
/// <remarks>
/// <para>
/// <b>Shape.</b> A JSON object naming only <see cref="Fields"/> (exact, camelCase), each at most once; any other field
/// (an <c>organizationId</c>, <c>kind</c>, <c>id</c>, <c>archived</c> …) is a 400, never ignored, and names are checked
/// before values. The organization is never read from a body (COR-010).
/// </para>
/// <para>
/// <b>Values.</b> The persona rules, shared with <see cref="PersonaProfilePatchParser"/> and
/// <see cref="PersonaCreateRequestParser"/>: display name, handle (<see cref="PersonaHandleRule"/>), the closed type and
/// band unions, and every text field through <see cref="PostSanitizer.Sanitize"/> (NFR-004). <c>voiceNotes</c> is required
/// and non-blank on create, and cannot be null or blank in a patch. <c>bio</c> and <c>backstory</c> accept <c>null</c>
/// (none / clear). <c>audienceBand</c> and (on create) <c>verified</c> accept <c>null</c> for the type's default.
/// </para>
/// </remarks>
public static class PersonaTemplateRequestParser
{
    /// <summary>The eight fields a create or patch body may name, in canonical order.</summary>
    public static IReadOnlyList<string> Fields { get; } =
    [
        PersonaProfilePatchParser.DisplayNameField,
        PersonaProfilePatchParser.HandleField,
        PersonaCreateRequestParser.PersonaTypeField,
        PersonaCreateRequestParser.AudienceBandField,
        PersonaProfilePatchParser.VerifiedField,
        PersonaProfilePatchParser.BioField,
        PersonaProfilePatchParser.VoiceNotesField,
        PersonaProfilePatchParser.BackstoryField,
    ];

    /// <summary>Validates a create body.</summary>
    /// <param name="body">The parsed body.</param>
    /// <param name="input">The normalized input, when valid.</param>
    /// <param name="error">The 400 message, when invalid.</param>
    /// <returns><c>true</c> when valid.</returns>
    public static bool TryParseCreate(
        JsonElement body,
        [NotNullWhen(true)] out PersonaTemplateInput? input,
        [NotNullWhen(false)] out string? error)
    {
        input = null;
        if (body.ValueKind != JsonValueKind.Object)
        {
            error = PersonaTemplateMessages.CreateBodyNotObject;
            return false;
        }

        error = CheckFieldNames(body);
        if (error is not null)
        {
            return false;
        }

        string? displayName = null;
        string? handle = null;
        string? personaType = null;
        string? audienceBand = null;
        bool? verified = null;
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
                case PersonaCreateRequestParser.PersonaTypeField:
                    error = ParsePersonaType(property.Value, out personaType);
                    break;
                case PersonaCreateRequestParser.AudienceBandField:
                    error = ParseAudienceBand(property.Value, out audienceBand);
                    break;
                case PersonaProfilePatchParser.VerifiedField:
                    if (property.Value.ValueKind != JsonValueKind.Null)
                    {
                        error = PersonaProfilePatchParser.ParseVerified(property.Value, out var mark);
                        verified = mark.Value;
                    }

                    break;
                case PersonaProfilePatchParser.BioField:
                    error = PersonaProfilePatchParser.ParseBio(property.Value, out var bioField);
                    bio = bioField.Value;
                    break;
                case PersonaProfilePatchParser.VoiceNotesField:
                    error = ParseRequiredVoiceNotes(property.Value, out voiceNotes);
                    break;
                case PersonaProfilePatchParser.BackstoryField:
                    error = PersonaProfilePatchParser.ParseBackstory(property.Value, out var backstoryField);
                    backstory = backstoryField.Value;
                    break;
                default:
                    error = PersonaTemplateMessages.UnknownField(property.Name);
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

        if (voiceNotes is null)
        {
            error = PersonaTemplateMessages.VoiceNotesRequired;
            return false;
        }

        var raw = new PersonaTemplateInput
        {
            DisplayName = displayName,
            Handle = handle,
            PersonaType = personaType,
            AudienceBand = audienceBand,
            Verified = verified,
            Bio = bio,
            VoiceNotes = voiceNotes,
            Backstory = backstory,
        };

        return raw.TryNormalize(out input, out _, out error);
    }

    /// <summary>Validates a merge-patch body. An empty object is a valid patch that changes nothing.</summary>
    /// <param name="body">The parsed body.</param>
    /// <param name="patch">The validated patch, when valid.</param>
    /// <param name="error">The 400 message, when invalid.</param>
    /// <returns><c>true</c> when valid.</returns>
    public static bool TryParsePatch(
        JsonElement body,
        [NotNullWhen(true)] out PersonaTemplatePatch? patch,
        [NotNullWhen(false)] out string? error)
    {
        patch = null;
        if (body.ValueKind != JsonValueKind.Object)
        {
            error = PersonaAdminMessages.BodyNotObject;
            return false;
        }

        error = CheckFieldNames(body);
        if (error is not null)
        {
            return false;
        }

        var displayName = default(PatchField<string>);
        var handle = default(PatchField<string>);
        var personaType = default(PatchField<string>);
        var audienceBand = default(PatchField<string?>);
        var verified = default(PatchField<bool>);
        var bio = default(PatchField<string?>);
        var voiceNotes = default(PatchField<string>);
        var backstory = default(PatchField<string?>);

        foreach (var property in body.EnumerateObject())
        {
            switch (property.Name)
            {
                case PersonaProfilePatchParser.DisplayNameField:
                    error = PersonaProfilePatchParser.ParseDisplayName(property.Value, out displayName);
                    break;
                case PersonaProfilePatchParser.HandleField:
                    error = PersonaProfilePatchParser.ParseHandle(property.Value, PersonaAdminMessages.HandleNull, out var newHandle);
                    handle = new PatchField<string>(true, newHandle!);
                    break;
                case PersonaCreateRequestParser.PersonaTypeField:
                    error = ParsePersonaType(property.Value, out var type);
                    personaType = new PatchField<string>(true, type!);
                    break;
                case PersonaCreateRequestParser.AudienceBandField:
                    error = ParseAudienceBand(property.Value, out var band);
                    audienceBand = new PatchField<string?>(true, band);
                    break;
                case PersonaProfilePatchParser.VerifiedField:
                    error = PersonaProfilePatchParser.ParseVerified(property.Value, out verified);
                    break;
                case PersonaProfilePatchParser.BioField:
                    error = PersonaProfilePatchParser.ParseBio(property.Value, out bio);
                    break;
                case PersonaProfilePatchParser.VoiceNotesField:
                    error = ParseRequiredVoiceNotes(property.Value, out var notes);
                    voiceNotes = new PatchField<string>(true, notes!);
                    break;
                case PersonaProfilePatchParser.BackstoryField:
                    error = PersonaProfilePatchParser.ParseBackstory(property.Value, out backstory);
                    break;
                default:
                    error = PersonaTemplateMessages.UnknownField(property.Name);
                    break;
            }

            if (error is not null)
            {
                return false;
            }
        }

        patch = new PersonaTemplatePatch
        {
            DisplayName = displayName,
            Handle = handle,
            PersonaType = personaType,
            AudienceBand = audienceBand,
            Verified = verified,
            Bio = bio,
            VoiceNotes = voiceNotes,
            Backstory = backstory,
        };
        return true;
    }

    private static string? CheckFieldNames(JsonElement body)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var property in body.EnumerateObject())
        {
            if (!Fields.Contains(property.Name, StringComparer.Ordinal))
            {
                return PersonaTemplateMessages.UnknownField(property.Name);
            }

            if (!seen.Add(property.Name))
            {
                return PersonaAdminMessages.DuplicateField(property.Name);
            }
        }

        return null;
    }

    private static string? ParseRequiredVoiceNotes(JsonElement value, out string? voiceNotes)
    {
        voiceNotes = null;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                return PersonaTemplateMessages.VoiceNotesRequired;
            case JsonValueKind.String:
                return PersonaTemplateText.TryCleanRequiredVoiceNotes(value.GetString(), out voiceNotes, out var error)
                    ? null
                    : error;
            default:
                return PersonaAdminMessages.VoiceNotesType;
        }
    }

    private static string? ParsePersonaType(JsonElement value, out string? personaType)
    {
        personaType = null;
        if (value.ValueKind == JsonValueKind.Null)
        {
            return PersonaAdminMessages.PersonaTypeRequired;
        }

        if (value.ValueKind != JsonValueKind.String || !PersonaCastSeeder.IsKnownPersonaType(value.GetString()!))
        {
            return PersonaAdminMessages.PersonaTypeInvalid;
        }

        personaType = value.GetString();
        return null;
    }

    private static string? ParseAudienceBand(JsonElement value, out string? audienceBand)
    {
        audienceBand = null;
        if (value.ValueKind == JsonValueKind.Null)
        {
            return null;
        }

        if (value.ValueKind != JsonValueKind.String || !PersonaCastSeeder.IsKnownAudienceBand(value.GetString()!))
        {
            return PersonaAdminMessages.AudienceBandInvalid;
        }

        audienceBand = value.GetString();
        return null;
    }
}
