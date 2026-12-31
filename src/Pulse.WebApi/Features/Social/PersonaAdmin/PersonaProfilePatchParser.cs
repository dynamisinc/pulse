namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text;
using System.Text.Json;

/// <summary>
/// Parses and validates the body of <c>PATCH /api/staff/personas/{personaId}</c> as a JSON merge-patch
/// (RFC 7396; demo-polish PE-BE, story 21 ACs "Merge-patch endpoint" and "Immutable fields are loud"). Pure and
/// static: no database, no scope, no clock.
/// </summary>
/// <remarks>
/// <para>
/// <b>Merge-patch semantics.</b> A field the body does not name is left unchanged. A field set to <c>null</c> is
/// cleared, which is allowed ONLY for <c>bio</c>, <c>location</c>, <c>voiceNotes</c>, <c>backstory</c>, <c>avatarMediaId</c>, <c>bannerMediaId</c>
/// and <c>imitatesPersonaId</c>; <c>displayName</c> and <c>verified</c> cannot be null. An empty object is a valid
/// patch that changes nothing.
/// </para>
/// <para>
/// <b>Loud, never silent.</b> A body naming <c>kind</c> or <c>exerciseId</c> (matched
/// case-insensitively), any other field outside the editable ones (matched exactly, camelCase), or any field
/// twice, is refused with a 400. <c>personaType</c> and <c>audienceBand</c> are editable until the persona is first used
/// (#1122), by the same 409. <c>handle</c> is editable since persona-management 03, but only for a staff-created,
/// unused persona; the service answers 409 otherwise. Field names are checked before any value, so
/// such a body is refused for its field name whatever else it contains. The exercise is never read from the
/// body (COR-001): <c>exerciseId</c> is simply one of the refused names.
/// </para>
/// <para>
/// <b>Text (NFR-004).</b> For <c>displayName</c>, <c>bio</c> and <c>location</c>, in order:
/// </para>
/// <list type="number">
///   <item><description>A raw value longer than <see cref="RawLengthFactor"/> times its bound is refused with the
///   field's length message BEFORE sanitizing, so the strip-until-stable sanitizer never works on an oversized
///   value (Gate-1 S-1).</description></item>
///   <item><description><see cref="PostSanitizer.Sanitize"/> (strip until stable, never encode), then trim.</description></item>
///   <item><description>C0/C1 control characters (<see cref="char.IsControl(char)"/>: U+0000–U+001F,
///   U+007F–U+009F) and the bidirectional embeddings, overrides and isolates (U+202A–U+202E, U+2066–U+2069) are
///   refused (Gate-1 S-2). The one exception: <c>bio</c> may contain line breaks and tabs, which a multi-line
///   profile bio legitimately uses.</description></item>
///   <item><description>The value is measured against its bound.</description></item>
///   <item><description><c>displayName</c> must contain at least one visible character: a name made only of
///   whitespace, zero-width / format characters, combining marks or the blank "filler" letters is refused. Ordinary
///   letters from any script count as visible, so a lookalike name built from Latin/Cyrillic homoglyphs stays
///   allowed (SOC-052 impersonation training).</description></item>
/// </list>
/// <para>
/// A <c>bio</c> or <c>location</c> that is empty after this is stored as <c>null</c> (the same as clearing it), so
/// the wire never carries an empty string for them.
/// </para>
/// <para>
/// <b>Media ids (DP-16).</b> Every malformed media id (not a string, not a GUID, the empty GUID) gets the same
/// message the service uses for an unknown, cross-exercise or non-image id, so no response can tell them apart.
/// </para>
/// <para>
/// <b>Imitated persona (DF-49, story 33).</b> A malformed <c>imitatesPersonaId</c> (not a string, not a GUID, the
/// empty GUID) gets the same message as an unknown or cross-exercise persona, for the same reason.
/// </para>
/// </remarks>
public static class PersonaProfilePatchParser
{
    /// <summary>Wire name of the display-name field.</summary>
    public const string DisplayNameField = "displayName";

    /// <summary>Wire name of the bio field.</summary>
    public const string BioField = "bio";

    /// <summary>Wire name of the voice-notes field (persona-management 01, #53).</summary>
    public const string VoiceNotesField = "voiceNotes";

    /// <summary>Wire name of the backstory field (#53).</summary>
    public const string BackstoryField = "backstory";

    /// <summary>Wire name of the location field.</summary>
    public const string LocationField = "location";

    /// <summary>Wire name of the verified-mark field.</summary>
    public const string VerifiedField = "verified";

    /// <summary>Wire name of the avatar media-id field.</summary>
    public const string AvatarMediaIdField = "avatarMediaId";

    /// <summary>Wire name of the banner media-id field.</summary>
    public const string BannerMediaIdField = "bannerMediaId";

    /// <summary>Wire name of the imitated-persona field (DF-49, story 33).</summary>
    public const string ImitatesPersonaIdField = "imitatesPersonaId";

    /// <summary>
    /// Wire name of the handle field (persona-management 03, decision 4). Parsed here with
    /// <see cref="PersonaHandleRule"/>; whether the persona's handle may still change (staff-created and unused) and
    /// whether the new handle is free in the exercise are decided by <see cref="PersonaProfileEditService"/>.
    /// </summary>
    public const string HandleField = "handle";

    /// <summary>
    /// A raw text value (or an echoed field name) longer than this many times its bound is refused (or cut)
    /// before it reaches the sanitizer. The sanitizer is linear now (one strip-until-stable pass), so this is a
    /// cheap defence-in-depth bound on work and memory rather than the only guard against a CPU blow-up.
    /// </summary>
    public const int RawLengthFactor = 4;

    /// <summary>The longest client-supplied field name echoed back in an error message.</summary>
    private const int MaxEchoedNameLength = 64;

    /// <summary>
    /// Letters and symbols that render as blank space although their Unicode category says otherwise — the usual
    /// way to fake an "empty" display name. Not a visible character for <c>displayName</c>.
    /// </summary>
    private static readonly HashSet<int> BlankGlyphs =
    [
        0x115F, // HANGUL CHOSEONG FILLER
        0x1160, // HANGUL JUNGSEONG FILLER
        0x3164, // HANGUL FILLER
        0xFFA0, // HALFWIDTH HANGUL FILLER
        0x2800, // BRAILLE PATTERN BLANK
    ];

    /// <summary>The <c>displayName</c> rules.</summary>
    private static readonly TextRules DisplayNameRules = new(
        PersonaProfilePatch.MaxDisplayNameLength,
        PersonaAdminMessages.DisplayNameLength,
        PersonaAdminMessages.DisplayNameForbiddenCharacter,
        AllowLineBreaks: false);

    /// <summary>The <c>bio</c> rules (line breaks and tabs allowed).</summary>
    private static readonly TextRules BioRules = new(
        PersonaProfilePatch.MaxBioLength,
        PersonaAdminMessages.BioLength,
        PersonaAdminMessages.BioForbiddenCharacter,
        AllowLineBreaks: true);

    /// <summary>The <c>voiceNotes</c> rules (persona-management 01, #53; line breaks and tabs allowed).</summary>
    private static readonly TextRules VoiceNotesRules = new(
        PersonaProfilePatch.MaxVoiceNotesLength,
        PersonaAdminMessages.VoiceNotesLength,
        PersonaAdminMessages.VoiceNotesForbiddenCharacter,
        AllowLineBreaks: true);

    /// <summary>The <c>backstory</c> rules (#53; line breaks and tabs allowed).</summary>
    private static readonly TextRules BackstoryRules = new(
        PersonaProfilePatch.MaxBackstoryLength,
        PersonaAdminMessages.BackstoryLength,
        PersonaAdminMessages.BackstoryForbiddenCharacter,
        AllowLineBreaks: true);

    /// <summary>The <c>location</c> rules.</summary>
    private static readonly TextRules LocationRules = new(
        PersonaProfilePatch.MaxLocationLength,
        PersonaAdminMessages.LocationLength,
        PersonaAdminMessages.LocationForbiddenCharacter,
        AllowLineBreaks: false);

    /// <summary>The twelve fields a patch may name, in their canonical order (#53 added <c>voiceNotes</c> and <c>backstory</c>).</summary>
    public static IReadOnlyList<string> EditableFields { get; } =
    [
        DisplayNameField, BioField, LocationField, VerifiedField, AvatarMediaIdField, BannerMediaIdField,
        ImitatesPersonaIdField, HandleField, VoiceNotesField, BackstoryField,
        PersonaCreateRequestParser.PersonaTypeField, PersonaCreateRequestParser.AudienceBandField,
    ];

    /// <summary>
    /// The persona fields that exist but can never be changed through this endpoint (story 21). Matched
    /// case-insensitively. <c>handle</c> left this list in persona-management 03: it is parsed, and the service
    /// refuses it (409) unless the persona is staff-created and still unused.
    /// </summary>
    public static IReadOnlyList<string> ImmutableFields { get; } = ["kind", "exerciseId"];

    /// <summary>
    /// Validates <paramref name="body"/> as a persona profile merge-patch.
    /// </summary>
    /// <param name="body">The parsed request body.</param>
    /// <param name="patch">The validated patch, when the body is valid.</param>
    /// <param name="error">The 400 message, when the body is invalid.</param>
    /// <returns><c>true</c> when the body is a valid patch; otherwise <c>false</c>.</returns>
    public static bool TryParse(
        JsonElement body,
        [NotNullWhen(true)] out PersonaProfilePatch? patch,
        [NotNullWhen(false)] out string? error)
    {
        patch = null;

        if (body.ValueKind != JsonValueKind.Object)
        {
            error = PersonaAdminMessages.BodyNotObject;
            return false;
        }

        // Pass 1: field NAMES only, so an immutable, unknown or repeated field is refused whatever the values say.
        error = CheckFieldNames(body);
        if (error is not null)
        {
            return false;
        }

        // Pass 2: values, in body order; the first invalid one is reported.
        var displayName = default(PatchField<string>);
        var bio = default(PatchField<string?>);
        var location = default(PatchField<string?>);
        var verified = default(PatchField<bool>);
        var avatar = default(PatchField<Guid?>);
        var banner = default(PatchField<Guid?>);
        var imitates = default(PatchField<Guid?>);
        var handle = default(PatchField<string>);
        var voiceNotes = default(PatchField<string?>);
        var backstory = default(PatchField<string?>);
        var personaType = default(PatchField<string>);
        var audienceBand = default(PatchField<string>);

        foreach (var property in body.EnumerateObject())
        {
            error = property.Name switch
            {
                DisplayNameField => ParseDisplayName(property.Value, out displayName),
                BioField => ParseClearableText(property.Value, BioRules, PersonaAdminMessages.BioType, out bio),
                LocationField => ParseClearableText(property.Value, LocationRules, PersonaAdminMessages.LocationType, out location),
                VerifiedField => ParseVerified(property.Value, out verified),
                AvatarMediaIdField => ParseMediaId(property.Value, PersonaAdminMessages.AvatarMediaNotFound, out avatar),
                BannerMediaIdField => ParseMediaId(property.Value, PersonaAdminMessages.BannerMediaNotFound, out banner),
                ImitatesPersonaIdField => ParseMediaId(property.Value, PersonaAdminMessages.ImitatesNotFound, out imitates),
                HandleField => ParsePatchHandle(property.Value, out handle),
                VoiceNotesField => ParseVoiceNotes(property.Value, out voiceNotes),
                BackstoryField => ParseBackstory(property.Value, out backstory),
                PersonaCreateRequestParser.PersonaTypeField => ParseUnionValue(
                    PersonaCreateRequestParser.ParsePersonaType(property.Value, out var type), type,
                    PersonaAdminMessages.PersonaTypeInvalid, out personaType),
                PersonaCreateRequestParser.AudienceBandField => ParseUnionValue(
                    PersonaCreateRequestParser.ParseAudienceBand(property.Value, out var band), band,
                    PersonaAdminMessages.AudienceBandInvalid, out audienceBand),

                // Unreachable: pass 1 admitted only the editable names.
                _ => PersonaAdminMessages.UnknownField(property.Name),
            };

            if (error is not null)
            {
                return false;
            }
        }

        patch = new PersonaProfilePatch
        {
            DisplayName = displayName,
            Bio = bio,
            Location = location,
            Verified = verified,
            AvatarMediaId = avatar,
            BannerMediaId = banner,
            ImitatesPersonaId = imitates,
            Handle = handle,
            VoiceNotes = voiceNotes,
            Backstory = backstory,
            PersonaType = personaType,
            AudienceBand = audienceBand,
        };
        return true;
    }

    /// <summary>
    /// Wraps a value the create parser read from a closed union. The create parser lets a <c>null</c> audience band
    /// mean "the type's default"; a patch has no such default, so a missing value is refused with
    /// <paramref name="invalidMessage"/>.
    /// </summary>
    private static string? ParseUnionValue(string? error, string? value, string invalidMessage, out PatchField<string> field)
    {
        field = value is null ? default : new PatchField<string>(true, value);
        return error ?? (value is null ? invalidMessage : null);
    }

    /// <summary>
    /// Makes a client-supplied field name safe to echo in a message: cut to <see cref="RawLengthFactor"/> times the
    /// echo cap before sanitizing (bounded sanitizer work, Gate-1 S-1), markup stripped (NFR-004), then capped at 64
    /// UTF-16 units without ever splitting a surrogate pair (Gate-1 S-3). A cut name ends with <c>…</c>.
    /// </summary>
    /// <param name="name">The raw field name from the body.</param>
    /// <returns>The echo-safe name.</returns>
    internal static string EchoSafe(string name)
    {
        ArgumentNullException.ThrowIfNull(name);

        var preCap = MaxEchoedNameLength * RawLengthFactor;
        var cut = name.Length > preCap;
        var stripped = PostSanitizer.Sanitize(cut ? TruncateAtCharBoundary(name, preCap) : name);
        if (stripped.Length > MaxEchoedNameLength)
        {
            stripped = TruncateAtCharBoundary(stripped, MaxEchoedNameLength);
            cut = true;
        }

        return cut ? stripped + "…" : stripped;
    }

    /// <summary>
    /// The first <paramref name="maxLength"/> UTF-16 units of <paramref name="text"/>, one fewer when the cut would
    /// leave a high surrogate without its low half.
    /// </summary>
    /// <param name="text">The text.</param>
    /// <param name="maxLength">The cap (at least 1).</param>
    /// <returns>The cut text.</returns>
    internal static string TruncateAtCharBoundary(string text, int maxLength)
    {
        ArgumentNullException.ThrowIfNull(text);

        if (text.Length <= maxLength)
        {
            return text;
        }

        var end = char.IsHighSurrogate(text[maxLength - 1]) ? maxLength - 1 : maxLength;
        return text[..end];
    }

    private static string? CheckFieldNames(JsonElement body)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var property in body.EnumerateObject())
        {
            var immutable = ImmutableFields.FirstOrDefault(
                candidate => string.Equals(candidate, property.Name, StringComparison.OrdinalIgnoreCase));
            if (immutable is not null)
            {
                return PersonaAdminMessages.CannotBeChanged(immutable);
            }

            if (!EditableFields.Contains(property.Name, StringComparer.Ordinal))
            {
                return PersonaAdminMessages.UnknownField(property.Name);
            }

            if (!seen.Add(property.Name))
            {
                return PersonaAdminMessages.DuplicateField(property.Name);
            }
        }

        return null;
    }

    /// <summary>
    /// Parses a <c>displayName</c> value: never null, a string, then <see cref="CleanDisplayName"/>. Shared with the
    /// persona-create parser (persona-management 03), so both endpoints apply one rule set.
    /// </summary>
    /// <param name="value">The raw value.</param>
    /// <param name="field">The parsed field.</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? ParseDisplayName(JsonElement value, out PatchField<string> field)
    {
        field = default;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                return PersonaAdminMessages.DisplayNameNull;
            case JsonValueKind.String:
                var error = CleanDisplayName(value.GetString()!, out var text);
                if (error is not null)
                {
                    return error;
                }

                field = new PatchField<string>(true, text);
                return null;
            default:
                return PersonaAdminMessages.DisplayNameType;
        }
    }

    /// <summary>
    /// The display-name text rules on a raw string: raw-length pre-check, <see cref="PostSanitizer.Sanitize"/> + trim
    /// (NFR-004), forbidden characters, 1..<see cref="PersonaProfilePatch.MaxDisplayNameLength"/>, at least one visible
    /// character. Idempotent on its own output, so a service can re-apply it to an already-parsed value.
    /// </summary>
    /// <param name="raw">The raw display name.</param>
    /// <param name="text">The cleaned display name (empty when refused).</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? CleanDisplayName(string raw, out string text)
    {
        ArgumentNullException.ThrowIfNull(raw);

        var error = CleanText(raw, DisplayNameRules, out text);
        if (error is not null)
        {
            return error;
        }

        if (text.Length == 0)
        {
            text = string.Empty;
            return PersonaAdminMessages.DisplayNameLength;
        }

        if (!HasVisibleCharacter(text))
        {
            text = string.Empty;
            return PersonaAdminMessages.DisplayNameInvisible;
        }

        return null;
    }

    /// <summary>
    /// Parses the patch's <c>handle</c> value: never null, a string, then <see cref="PersonaHandleRule"/> (trim, one
    /// leading <c>@</c> stripped, 1–30 of <c>A–Z a–z 0–9 _</c>).
    /// </summary>
    /// <param name="value">The raw value.</param>
    /// <param name="field">The parsed field (the stored form, without <c>@</c>).</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    private static string? ParsePatchHandle(JsonElement value, out PatchField<string> field)
    {
        field = default;
        var error = ParseHandle(value, PersonaAdminMessages.HandleNull, out var handle);
        if (error is not null)
        {
            return error;
        }

        field = new PatchField<string>(true, handle!);
        return null;
    }

    /// <summary>
    /// Parses a <c>handle</c> value (shared by the patch and create parsers): <c>null</c> gets
    /// <paramref name="nullMessage"/>, a non-string <see cref="PersonaAdminMessages.HandleType"/>, then
    /// <see cref="PersonaHandleRule.TryNormalize"/>.
    /// </summary>
    /// <param name="value">The raw value.</param>
    /// <param name="nullMessage">The message for a JSON <c>null</c>.</param>
    /// <param name="handle">The normalized handle, when valid.</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? ParseHandle(JsonElement value, string nullMessage, out string? handle)
    {
        handle = null;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                return nullMessage;
            case JsonValueKind.String:
                return PersonaHandleRule.TryNormalize(value.GetString(), out handle, out var error) ? null : error;
            default:
                return PersonaAdminMessages.HandleType;
        }
    }

    /// <summary>
    /// Parses a clearable <c>bio</c> value (null clears; sanitized, ≤ 512, line breaks allowed). Shared with the persona
    /// create parser and the template parser (#53), so every door applies one rule set.
    /// </summary>
    /// <param name="value">The raw value.</param>
    /// <param name="field">The parsed field (an empty-after-sanitizing value is a present <c>null</c>).</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? ParseBio(JsonElement value, out PatchField<string?> field) =>
        ParseClearableText(value, BioRules, PersonaAdminMessages.BioType, out field);

    /// <summary>Parses a clearable <c>voiceNotes</c> value (#53; null clears; sanitized, ≤ 4000, line breaks allowed).</summary>
    /// <param name="value">The raw value.</param>
    /// <param name="field">The parsed field (an empty-after-sanitizing value is a present <c>null</c>).</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? ParseVoiceNotes(JsonElement value, out PatchField<string?> field) =>
        ParseClearableText(value, VoiceNotesRules, PersonaAdminMessages.VoiceNotesType, out field);

    /// <summary>Parses a clearable <c>backstory</c> value (#53; null clears; sanitized, ≤ 4000, line breaks allowed).</summary>
    /// <param name="value">The raw value.</param>
    /// <param name="field">The parsed field (an empty-after-sanitizing value is a present <c>null</c>).</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? ParseBackstory(JsonElement value, out PatchField<string?> field) =>
        ParseClearableText(value, BackstoryRules, PersonaAdminMessages.BackstoryType, out field);

    /// <summary>
    /// The <c>bio</c> / <c>voiceNotes</c> / <c>backstory</c> text rules on a raw string (sanitize + trim, forbidden
    /// characters, bound), for a service re-normalizing a typed request. Idempotent on its own output. An empty result
    /// means "none".
    /// </summary>
    /// <param name="kind">Which field's rules to apply.</param>
    /// <param name="raw">The raw text.</param>
    /// <param name="text">The cleaned text (empty when refused or blank).</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? CleanLongText(LongTextField kind, string raw, out string text) =>
        CleanText(raw, kind switch
        {
            LongTextField.Bio => BioRules,
            LongTextField.VoiceNotes => VoiceNotesRules,
            _ => BackstoryRules,
        }, out text);

    private static string? ParseClearableText(
        JsonElement value, TextRules rules, string typeMessage, out PatchField<string?> field)
    {
        field = default;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                field = new PatchField<string?>(true, null);
                return null;
            case JsonValueKind.String:
                var error = CleanText(value.GetString()!, rules, out var text);
                if (error is not null)
                {
                    return error;
                }

                // Empty after sanitizing = no value: stored as NULL so the wire omits the key, never sends "".
                field = new PatchField<string?>(true, text.Length == 0 ? null : text);
                return null;
            default:
                return typeMessage;
        }
    }

    /// <summary>
    /// The shared text pipeline: raw-length pre-check, sanitize + trim, forbidden characters, bound. See the
    /// type-level remarks.
    /// </summary>
    /// <param name="raw">The raw string value.</param>
    /// <param name="rules">The field's rules.</param>
    /// <param name="text">The cleaned value (empty when refused).</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    private static string? CleanText(string raw, TextRules rules, out string text)
    {
        text = string.Empty;

        // Gate-1 S-1: never hand the sanitizer an oversized value (defence in depth; the sanitizer itself is linear).
        if (raw.Length > rules.MaxLength * RawLengthFactor)
        {
            return rules.LengthMessage;
        }

        var cleaned = PostSanitizer.Sanitize(raw).Trim();
        if (ContainsForbiddenCharacter(cleaned, rules.AllowLineBreaks))
        {
            return rules.ForbiddenCharacterMessage;
        }

        if (cleaned.Length > rules.MaxLength)
        {
            return rules.LengthMessage;
        }

        text = cleaned;
        return null;
    }

    /// <summary>
    /// Whether <paramref name="text"/> holds a C0/C1 control character or a bidirectional embedding / override /
    /// isolate (U+202A–U+202E, U+2066–U+2069). With <paramref name="allowLineBreaks"/>, CR, LF and TAB are allowed.
    /// </summary>
    /// <param name="text">The sanitized text.</param>
    /// <param name="allowLineBreaks">Whether CR, LF and TAB are allowed (bio only).</param>
    /// <returns><c>true</c> when a forbidden character is present.</returns>
    private static bool ContainsForbiddenCharacter(string text, bool allowLineBreaks)
    {
        foreach (var c in text)
        {
            if (char.IsControl(c))
            {
                if (allowLineBreaks && c is ('\n' or '\r' or '\t'))
                {
                    continue;
                }

                return true;
            }

            if (c is (>= '\u202A' and <= '\u202E') or (>= '\u2066' and <= '\u2069'))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Whether <paramref name="text"/> has at least one character that renders as something: not whitespace or a
    /// separator, not a control or format (zero-width) character, not a combining mark on its own, not unassigned,
    /// and not one of the <see cref="BlankGlyphs"/>. Letters of every script count, so homoglyph lookalikes pass.
    /// </summary>
    /// <param name="text">The sanitized, trimmed display name.</param>
    /// <returns><c>true</c> when a visible character is present.</returns>
    private static bool HasVisibleCharacter(string text)
    {
        foreach (var rune in text.EnumerateRunes())
        {
            if (BlankGlyphs.Contains(rune.Value))
            {
                continue;
            }

            switch (Rune.GetUnicodeCategory(rune))
            {
                case UnicodeCategory.SpaceSeparator:
                case UnicodeCategory.LineSeparator:
                case UnicodeCategory.ParagraphSeparator:
                case UnicodeCategory.Control:
                case UnicodeCategory.Format:
                case UnicodeCategory.NonSpacingMark:
                case UnicodeCategory.SpacingCombiningMark:
                case UnicodeCategory.EnclosingMark:
                case UnicodeCategory.Surrogate:
                case UnicodeCategory.OtherNotAssigned:
                    continue;
                default:
                    return true;
            }
        }

        return false;
    }

    /// <summary>Parses a <c>verified</c> value: <c>true</c> or <c>false</c>, never <c>null</c>.</summary>
    /// <param name="value">The raw value.</param>
    /// <param name="field">The parsed field.</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? ParseVerified(JsonElement value, out PatchField<bool> field)
    {
        field = default;
        switch (value.ValueKind)
        {
            case JsonValueKind.True:
                field = new PatchField<bool>(true, true);
                return null;
            case JsonValueKind.False:
                field = new PatchField<bool>(true, false);
                return null;
            case JsonValueKind.Null:
                return PersonaAdminMessages.VerifiedNull;
            default:
                return PersonaAdminMessages.VerifiedType;
        }
    }

    /// <summary>
    /// Parses a clearable id field (the media ids, and <c>imitatesPersonaId</c>): <c>null</c> clears; anything that is
    /// not a non-empty GUID string gets <paramref name="notFoundMessage"/>, the same text as an id that does not resolve.
    /// </summary>
    /// <param name="value">The raw value.</param>
    /// <param name="notFoundMessage">The field's not-found message.</param>
    /// <param name="field">The parsed field.</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    internal static string? ParseMediaId(JsonElement value, string notFoundMessage, out PatchField<Guid?> field)
    {
        field = default;
        if (value.ValueKind == JsonValueKind.Null)
        {
            field = new PatchField<Guid?>(true, null);
            return null;
        }

        // Malformed = the same text as unknown / cross-exercise / not an image (DP-16).
        if (value.ValueKind != JsonValueKind.String
            || !Guid.TryParse(value.GetString(), out var id)
            || id == Guid.Empty)
        {
            return notFoundMessage;
        }

        field = new PatchField<Guid?>(true, id);
        return null;
    }
}

/// <summary>The per-field text rules <see cref="PersonaProfilePatchParser"/> applies.</summary>
/// <param name="MaxLength">The bound after sanitizing (the raw pre-check allows <see cref="PersonaProfilePatchParser.RawLengthFactor"/> times this).</param>
/// <param name="LengthMessage">The 400 message for an over-long (or, raw, far over-long) value.</param>
/// <param name="ForbiddenCharacterMessage">The 400 message for a control or bidi-override character.</param>
/// <param name="AllowLineBreaks">Whether CR, LF and TAB are allowed.</param>
internal sealed record TextRules(int MaxLength, string LengthMessage, string ForbiddenCharacterMessage, bool AllowLineBreaks);

/// <summary>The long, line-break-tolerant persona text fields (<see cref="PersonaProfilePatchParser.CleanLongText"/>).</summary>
internal enum LongTextField
{
    /// <summary>The profile bio (≤ 512).</summary>
    Bio,

    /// <summary>The voice notes (≤ 4000, #53).</summary>
    VoiceNotes,

    /// <summary>The backstory (≤ 4000, #53).</summary>
    Backstory,
}

/// <summary>
/// Every 400 message <c>PATCH /api/staff/personas/{personaId}</c> can answer with, as plain JSON strings
/// (implementation.md §1.1). Exposed so the console (PE-FE), the seed script (S1) and the tests can rely on the
/// exact text.
/// </summary>
public static class PersonaAdminMessages
{
    /// <summary>The body is missing, is not JSON, or is not a JSON object.</summary>
    public const string BodyNotObject =
        "The request body must be a JSON object naming the fields to change (JSON merge-patch).";

    /// <summary>The request's <c>Content-Type</c> is not a JSON type the endpoint accepts. 415.</summary>
    public const string UnsupportedContentType = "Content-Type must be application/json or application/merge-patch+json.";

    /// <summary>The body exceeds <see cref="PersonaAdminEndpoints.MaxBodyBytes"/>.</summary>
    public const string BodyTooLarge = "The request body must be at most 65536 bytes.";

    /// <summary><c>displayName</c> was <c>null</c>.</summary>
    public const string DisplayNameNull = "displayName cannot be null.";

    /// <summary><c>displayName</c> was not a string.</summary>
    public const string DisplayNameType = "displayName must be a string.";

    /// <summary><c>displayName</c> is empty or too long after sanitizing.</summary>
    public const string DisplayNameLength = "displayName must be 1 to 100 characters.";

    /// <summary><c>displayName</c> has no visible character (only whitespace, zero-width or blank characters).</summary>
    public const string DisplayNameInvisible = "displayName must contain at least one visible character.";

    /// <summary><c>displayName</c> contains a control or bidirectional-override character.</summary>
    public const string DisplayNameForbiddenCharacter =
        "displayName must not contain control characters or bidirectional override characters.";

    /// <summary><c>bio</c> was neither a string nor <c>null</c>.</summary>
    public const string BioType = "bio must be a string or null.";

    /// <summary><c>bio</c> is too long after sanitizing.</summary>
    public const string BioLength = "bio must be at most 512 characters.";

    /// <summary><c>bio</c> contains a control character other than a line break or tab, or a bidirectional override.</summary>
    public const string BioForbiddenCharacter =
        "bio must not contain control characters (line breaks and tabs are allowed) or bidirectional override characters.";

    /// <summary><c>voiceNotes</c> was neither a string nor <c>null</c> (#53).</summary>
    public const string VoiceNotesType = "voiceNotes must be a string or null.";

    /// <summary><c>voiceNotes</c> is too long after sanitizing (#53).</summary>
    public const string VoiceNotesLength = "voiceNotes must be at most 4000 characters.";

    /// <summary><c>voiceNotes</c> contains a forbidden control or bidirectional-override character (#53).</summary>
    public const string VoiceNotesForbiddenCharacter =
        "voiceNotes must not contain control characters (line breaks and tabs are allowed) or bidirectional override characters.";

    /// <summary><c>backstory</c> was neither a string nor <c>null</c> (#53).</summary>
    public const string BackstoryType = "backstory must be a string or null.";

    /// <summary><c>backstory</c> is too long after sanitizing (#53).</summary>
    public const string BackstoryLength = "backstory must be at most 4000 characters.";

    /// <summary><c>backstory</c> contains a forbidden control or bidirectional-override character (#53).</summary>
    public const string BackstoryForbiddenCharacter =
        "backstory must not contain control characters (line breaks and tabs are allowed) or bidirectional override characters.";

    /// <summary>
    /// <c>templateId</c> is malformed, unknown, or names another organization's template (#53) — one text for all of them,
    /// so the response never confirms that another organization's template exists (COR-010).
    /// </summary>
    public const string TemplateNotFound = "templateId must name a template in this organization's library, or be null.";

    /// <summary>The 409 when the persona to archive is a participant's account (#53).</summary>
    public const string ArchiveParticipantBound = "This persona is a participant's account and cannot be archived.";

    /// <summary>The 400 when save-to-library is asked for a persona with no voice notes of its own (#53).</summary>
    public const string SaveToLibraryNeedsVoiceNotes =
        "This persona has no voice notes yet. Add voice notes before saving it to the library.";

    /// <summary>
    /// The 400 when save-to-library is asked for a persona whose stored handle breaks the library's handle rule (a
    /// seeded or legacy handle; #53). A template's handle is only checked at creation, so it cannot be saved and fixed later.
    /// </summary>
    /// <param name="handle">The persona's stored handle, without a leading <c>@</c>.</param>
    /// <returns>The message.</returns>
    public static string SaveToLibraryHandleUnfit(string handle) =>
        "This persona's handle @" + handle
        + " doesn't fit the library's handle rule (1 to 30 letters, digits or underscores). Create the template by hand instead.";

    /// <summary>The 400 when save-to-library is asked for a persona whose type the library does not accept (#53).</summary>
    public const string SaveToLibraryTypeUnfit =
        "This persona's type can't be used in the library. Create the template by hand instead.";

    /// <summary>
    /// The refusal for binding, scheduling or casting an ARCHIVED persona (#53): MSEL import rows, roster rows and the ops
    /// participant-binding paths all use this text.
    /// </summary>
    /// <param name="handle">The persona's handle; a leading <c>@</c> is dropped so the text never doubles it.</param>
    /// <returns>The message, e.g. <c>persona '@x' is archived.</c></returns>
    public static string PersonaArchived(string handle)
    {
        ArgumentNullException.ThrowIfNull(handle);
        return "persona '@" + handle.TrimStart('@') + "' is archived.";
    }

    /// <summary>The 409 when "Include in AI cast" is switched on for a participant-bound persona (#971).</summary>
    public const string CastParticipantBound = "This persona is a participant's account, so the AI cannot also post as it.";

    /// <summary>The 409 when "Include in AI cast" is switched on for an archived persona (#971).</summary>
    public const string CastArchived = "This persona is archived. Restore it before adding it to the AI cast.";

    /// <summary>The 400 when the cast-toggle body is not <c>{ "castable": true|false }</c> (#971).</summary>
    public const string CastBodyInvalid = "The request body must be a JSON object: { \"castable\": true } or { \"castable\": false }.";

    /// <summary>
    /// The warning a binding path returns when binding a participant took a persona out of the AI cast (#971): roster
    /// rows, <c>bind-participant-persona</c> and <c>bootstrap-exercise</c> all use this text.
    /// </summary>
    /// <param name="handle">The persona's handle; a leading <c>@</c> is dropped so the text never doubles it.</param>
    /// <returns>The warning.</returns>
    public static string CastRemovedByBinding(string handle)
    {
        ArgumentNullException.ThrowIfNull(handle);
        return "@" + handle.TrimStart('@') + " was taken out of the AI cast because a participant now posts as it.";
    }

    /// <summary><c>location</c> was neither a string nor <c>null</c>.</summary>
    public const string LocationType = "location must be a string or null.";

    /// <summary><c>location</c> is too long after sanitizing.</summary>
    public const string LocationLength = "location must be at most 100 characters.";

    /// <summary><c>location</c> contains a control or bidirectional-override character.</summary>
    public const string LocationForbiddenCharacter =
        "location must not contain control characters or bidirectional override characters.";

    /// <summary><c>verified</c> was <c>null</c>.</summary>
    public const string VerifiedNull = "verified cannot be null.";

    /// <summary><c>verified</c> was not a boolean.</summary>
    public const string VerifiedType = "verified must be true or false.";

    /// <summary>
    /// <c>avatarMediaId</c> is malformed, unknown, in another exercise, or not an image — one text for all of
    /// them, so the response never confirms that another exercise's media exists (COR-001, DP-16).
    /// </summary>
    public const string AvatarMediaNotFound = "avatarMediaId must name an image in this exercise, or be null to clear it.";

    /// <summary>The <c>bannerMediaId</c> counterpart of <see cref="AvatarMediaNotFound"/>.</summary>
    public const string BannerMediaNotFound = "bannerMediaId must name an image in this exercise, or be null to clear it.";

    /// <summary>
    /// <c>imitatesPersonaId</c> is malformed, unknown, or names a persona in another exercise — one text for all of
    /// them, so the response never confirms that another exercise's persona exists (COR-001; DF-49, story 33).
    /// </summary>
    public const string ImitatesNotFound =
        "imitatesPersonaId must name a persona in this exercise, or be null to clear it.";

    /// <summary><c>imitatesPersonaId</c> names the persona being edited.</summary>
    public const string ImitatesSelf = "imitatesPersonaId cannot name the persona itself.";

    /// <summary><c>imitatesPersonaId</c> names a persona that is not verified.</summary>
    public const string ImitatesNotVerified = "imitatesPersonaId must name a verified persona.";

    /// <summary>
    /// <c>imitatesPersonaId</c> is set on a persona that is verified once the patch is applied: only an unverified
    /// persona can imitate another.
    /// </summary>
    public const string ImitatesRequiresUnverified =
        "Only an unverified persona can imitate another. Set verified to false, or clear imitatesPersonaId.";

    /// <summary>The create body is missing, is not JSON, or is not a JSON object (persona-management 03).</summary>
    public const string CreateBodyNotObject =
        "The request body must be a JSON object with displayName, handle and personaType.";

    /// <summary>The create body has no <c>displayName</c>.</summary>
    public const string DisplayNameRequired = "displayName is required.";

    /// <summary>The create body has no <c>handle</c>.</summary>
    public const string HandleRequired = "handle is required.";

    /// <summary><c>handle</c> was <c>null</c>.</summary>
    public const string HandleNull = "handle cannot be null.";

    /// <summary><c>handle</c> was not a string.</summary>
    public const string HandleType = "handle must be a string.";

    /// <summary><c>handle</c> breaks the handle rule (<see cref="PersonaHandleRule"/>).</summary>
    public const string HandleFormat =
        "handle must be 1 to 30 letters, digits or underscores (A-Z, a-z, 0-9, _), optionally starting with @.";

    /// <summary>The create body has no <c>personaType</c>.</summary>
    public const string PersonaTypeRequired = "personaType is required.";

    /// <summary><c>personaType</c> is the wrong JSON type or outside the closed <c>PersonaType</c> union.</summary>
    public static readonly string PersonaTypeInvalid =
        "personaType must be one of: " + string.Join(", ", PersonaTypeDefaults.PersonaTypes) + ".";

    /// <summary><c>audienceBand</c> is the wrong JSON type or outside the closed <c>AudienceBand</c> union.</summary>
    public static readonly string AudienceBandInvalid =
        "audienceBand must be one of: " + string.Join(", ", PersonaCreateRequest.AudienceBands) + ".";

    /// <summary>
    /// The 409 when a staff-created persona's handle can no longer change (it has been used), or the persona is not
    /// staff-created (persona-management 03, decision 4).
    /// </summary>
    public const string HandleLocked = "This handle can no longer change: the persona has already been used.";

    /// <summary>The 409 for a <c>personaType</c> or <c>audienceBand</c> change on a persona that has been used (#1122).</summary>
    public const string TypeLocked =
        "The persona type and audience size can no longer change: the persona has already been used.";

    /// <summary>The 409 when another persona in the exercise already holds the handle (case-insensitively).</summary>
    /// <param name="handle">The normalized handle (no leading <c>@</c>; only <c>A–Z a–z 0–9 _</c>).</param>
    /// <returns>The message.</returns>
    public static string HandleTaken(string handle) => "@" + handle + " is already used in this exercise.";

    /// <summary>The create body names a field outside the six it accepts.</summary>
    /// <param name="name">The raw field name (echoed sanitized and length-capped).</param>
    /// <returns>The message.</returns>
    public static string UnknownCreateField(string name) =>
        "Unknown field '" + PersonaProfilePatchParser.EchoSafe(name) + "'. Allowed fields: "
        + string.Join(", ", PersonaCreateRequestParser.Fields) + ".";

    /// <summary>The body names an immutable persona field.</summary>
    /// <param name="canonicalName">The field's canonical name from <see cref="PersonaProfilePatchParser.ImmutableFields"/> (never the client's spelling).</param>
    /// <returns>The message.</returns>
    public static string CannotBeChanged(string canonicalName) => canonicalName + " cannot be changed.";

    /// <summary>The body names a field that is not one of the editable ones.</summary>
    /// <param name="name">The raw field name (echoed sanitized and length-capped).</param>
    /// <returns>The message.</returns>
    public static string UnknownField(string name) =>
        "Unknown field '" + PersonaProfilePatchParser.EchoSafe(name) + "'. Editable fields: "
        + string.Join(", ", PersonaProfilePatchParser.EditableFields) + ".";

    /// <summary>The body names the same field twice.</summary>
    /// <param name="name">The field name (always one of the editable ones by the time this is reported).</param>
    /// <returns>The message.</returns>
    public static string DuplicateField(string name) =>
        PersonaProfilePatchParser.EchoSafe(name) + " appears more than once.";
}
