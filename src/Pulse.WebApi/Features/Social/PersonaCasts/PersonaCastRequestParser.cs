namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Diagnostics.CodeAnalysis;
using System.Text.Json;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>A validated cast create body (persona-management 02, #54).</summary>
/// <param name="Name">The cleaned name.</param>
/// <param name="Description">The cleaned description, or <c>null</c>.</param>
/// <param name="TemplateIds">The member templates, in order, each at most once.</param>
public sealed record PersonaCastInput(string Name, string? Description, IReadOnlyList<Guid> TemplateIds);

/// <summary>A validated cast merge-patch (#54). An absent field is unchanged.</summary>
/// <param name="Name">The new name, when present.</param>
/// <param name="Description">The new description (<c>null</c> clears it), when present.</param>
/// <param name="TemplateIds">The new membership, in order, when present (it REPLACES the membership).</param>
public sealed record PersonaCastPatch(
    PatchField<string> Name,
    PatchField<string?> Description,
    PatchField<IReadOnlyList<Guid>> TemplateIds);

/// <summary>
/// Parses and validates the bodies of <c>POST /api/staff/persona-casts</c> and <c>PATCH /api/staff/persona-casts/{id}</c>
/// (persona-management 02, #54). Strict, pure and static: no database, no scope, no clock.
/// </summary>
/// <remarks>
/// <para>
/// <b>Shape.</b> A JSON object naming only <see cref="Fields"/> (exact, camelCase), each at most once; any other field (an
/// <c>organizationId</c>, <c>id</c>, <c>archived</c> …) is a 400 naming the allowed fields, never ignored. The organization
/// is never read from a body (COR-010).
/// </para>
/// <para>
/// <b>Values.</b> <c>name</c> and <c>description</c> go through <see cref="PostSanitizer.Sanitize"/> (NFR-004: strip, don't
/// encode) and are trimmed; <c>name</c> is 1–80 characters with no control characters, <c>description</c> at most 500
/// (line breaks allowed; blank reads as none). <c>templateIds</c> is an array of id strings, each at most once, at most
/// 200. Whether each id is a template of the caller's organization is the service's check (it needs the database).
/// </para>
/// </remarks>
public static class PersonaCastRequestParser
{
    /// <summary>The name field.</summary>
    public const string NameField = "name";

    /// <summary>The description field.</summary>
    public const string DescriptionField = "description";

    /// <summary>The membership field.</summary>
    public const string TemplateIdsField = "templateIds";

    /// <summary>A raw value longer than this many times its bound is refused before the sanitizer runs.</summary>
    private const int RawLengthFactor = 4;

    /// <summary>The three fields a create or patch body may name, in canonical order.</summary>
    public static IReadOnlyList<string> Fields { get; } = [NameField, DescriptionField, TemplateIdsField];

    /// <summary>Validates a create body.</summary>
    /// <param name="body">The parsed body.</param>
    /// <param name="input">The validated input, when valid.</param>
    /// <param name="error">The 400 message, when invalid.</param>
    /// <returns><c>true</c> when valid.</returns>
    public static bool TryParseCreate(
        JsonElement body,
        [NotNullWhen(true)] out PersonaCastInput? input,
        [NotNullWhen(false)] out string? error)
    {
        input = null;
        if (body.ValueKind != JsonValueKind.Object)
        {
            error = PersonaCastMessages.CreateBodyNotObject;
            return false;
        }

        if (!TryParseFields(body, out var patch, out error))
        {
            return false;
        }

        if (!patch.Name.IsPresent)
        {
            error = PersonaCastMessages.NameRequired;
            return false;
        }

        if (!patch.TemplateIds.IsPresent)
        {
            error = PersonaCastMessages.TemplateIdsRequired;
            return false;
        }

        input = new PersonaCastInput(patch.Name.Value, patch.Description.Value, patch.TemplateIds.Value);
        return true;
    }

    /// <summary>Validates a merge-patch body. An empty object is a valid patch that changes nothing.</summary>
    /// <param name="body">The parsed body.</param>
    /// <param name="patch">The validated patch, when valid.</param>
    /// <param name="error">The 400 message, when invalid.</param>
    /// <returns><c>true</c> when valid.</returns>
    public static bool TryParsePatch(
        JsonElement body,
        [NotNullWhen(true)] out PersonaCastPatch? patch,
        [NotNullWhen(false)] out string? error)
    {
        patch = null;
        if (body.ValueKind != JsonValueKind.Object)
        {
            error = PersonaAdminMessages.BodyNotObject;
            return false;
        }

        return TryParseFields(body, out patch, out error);
    }

    private static bool TryParseFields(
        JsonElement body,
        [NotNullWhen(true)] out PersonaCastPatch? patch,
        [NotNullWhen(false)] out string? error)
    {
        patch = null;

        // Names before values: an unknown or repeated field is refused whatever the values hold.
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var property in body.EnumerateObject())
        {
            if (!Fields.Contains(property.Name, StringComparer.Ordinal))
            {
                error = PersonaCastMessages.UnknownField(property.Name);
                return false;
            }

            if (!seen.Add(property.Name))
            {
                error = PersonaAdminMessages.DuplicateField(property.Name);
                return false;
            }
        }

        var name = default(PatchField<string>);
        var description = default(PatchField<string?>);
        var templateIds = default(PatchField<IReadOnlyList<Guid>>);

        foreach (var property in body.EnumerateObject())
        {
            switch (property.Name)
            {
                case NameField:
                    error = ParseName(property.Value, out var cleanName);
                    name = new PatchField<string>(true, cleanName);
                    break;
                case DescriptionField:
                    error = ParseDescription(property.Value, out var cleanDescription);
                    description = new PatchField<string?>(true, cleanDescription);
                    break;
                default:
                    error = ParseTemplateIds(property.Value, out var ids);
                    templateIds = new PatchField<IReadOnlyList<Guid>>(true, ids);
                    break;
            }

            if (error is not null)
            {
                return false;
            }
        }

        patch = new PersonaCastPatch(name, description, templateIds);
        error = null;
        return true;
    }

    private static string? ParseName(JsonElement value, out string name)
    {
        name = string.Empty;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                return PersonaCastMessages.NameRequired;
            case JsonValueKind.String:
                var raw = value.GetString()!;
                if (raw.Length > PersonaCast.MaxNameLength * RawLengthFactor)
                {
                    return PersonaCastMessages.NameLength;
                }

                var cleaned = PostSanitizer.Sanitize(raw).Trim();
                if (ContainsForbiddenCharacter(cleaned, allowLineBreaks: false))
                {
                    return PersonaCastMessages.NameForbiddenCharacter;
                }

                if (cleaned.Length is 0 or > PersonaCast.MaxNameLength)
                {
                    return PersonaCastMessages.NameLength;
                }

                name = cleaned;
                return null;
            default:
                return PersonaCastMessages.NameType;
        }
    }

    private static string? ParseDescription(JsonElement value, out string? description)
    {
        description = null;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                return null;
            case JsonValueKind.String:
                var raw = value.GetString()!;
                if (raw.Length > PersonaCast.MaxDescriptionLength * RawLengthFactor)
                {
                    return PersonaCastMessages.DescriptionLength;
                }

                var cleaned = PostSanitizer.Sanitize(raw).Trim();
                if (ContainsForbiddenCharacter(cleaned, allowLineBreaks: true))
                {
                    return PersonaCastMessages.DescriptionForbiddenCharacter;
                }

                if (cleaned.Length > PersonaCast.MaxDescriptionLength)
                {
                    return PersonaCastMessages.DescriptionLength;
                }

                description = cleaned.Length == 0 ? null : cleaned;
                return null;
            default:
                return PersonaCastMessages.DescriptionType;
        }
    }

    private static string? ParseTemplateIds(JsonElement value, out IReadOnlyList<Guid> templateIds)
    {
        templateIds = [];
        if (value.ValueKind == JsonValueKind.Null)
        {
            return PersonaCastMessages.TemplateIdsRequired;
        }

        if (value.ValueKind != JsonValueKind.Array)
        {
            return PersonaCastMessages.TemplateIdsType;
        }

        if (value.GetArrayLength() > PersonaCast.MaxMembers)
        {
            return PersonaCastMessages.TooManyMembers;
        }

        var ids = new List<Guid>(value.GetArrayLength());
        var seen = new HashSet<Guid>();
        foreach (var item in value.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.String
                || !Guid.TryParse(item.GetString(), out var id)
                || id == Guid.Empty)
            {
                return PersonaCastMessages.TemplateIdsType;
            }

            if (!seen.Add(id))
            {
                return PersonaCastMessages.TemplateListedTwice(id);
            }

            ids.Add(id);
        }

        templateIds = ids;
        return null;
    }

    /// <summary>
    /// Whether <paramref name="text"/> holds a C0/C1 control character or a bidirectional embedding / override / isolate
    /// (U+202A–U+202E, U+2066–U+2069), the persona text rule. With <paramref name="allowLineBreaks"/>, CR, LF and TAB pass.
    /// </summary>
    private static bool ContainsForbiddenCharacter(string text, bool allowLineBreaks)
    {
        foreach (var c in text)
        {
            if (char.IsControl(c))
            {
                if (allowLineBreaks && c is '\n' or '\r' or '\t')
                {
                    continue;
                }

                return true;
            }

            if (c is >= '‪' and <= '‮' or >= '⁦' and <= '⁩')
            {
                return true;
            }
        }

        return false;
    }
}
