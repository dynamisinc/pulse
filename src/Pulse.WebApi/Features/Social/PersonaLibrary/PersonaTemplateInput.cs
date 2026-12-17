namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using System.Diagnostics.CodeAnalysis;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The typed input of a template create (persona-management 01, #53): produced from a body by
/// <see cref="PersonaTemplateRequestParser"/>, or built in-process (save-to-library builds one from a persona).
/// <see cref="PersonaTemplateService"/> re-applies <see cref="TryNormalize"/>, so the rules hold whichever door it came
/// through. Carries no organization (always the caller's, server-resolved) and no kind (derived from the type).
/// </summary>
public sealed record PersonaTemplateInput
{
    /// <summary>The display name (the persona display-name rules).</summary>
    public required string DisplayName { get; init; }

    /// <summary>The handle (<see cref="PersonaHandleRule"/>; a leading <c>@</c> is stripped).</summary>
    public required string Handle { get; init; }

    /// <summary>A <c>PersonaType</c> union value.</summary>
    public required string PersonaType { get; init; }

    /// <summary>An <c>AudienceBand</c> value, or <c>null</c> for the type's default.</summary>
    public string? AudienceBand { get; init; }

    /// <summary>The verified mark, or <c>null</c> for the type's default (<see cref="PersonaTemplateDefaults.IsVerifiedByDefault"/>).</summary>
    public bool? Verified { get; init; }

    /// <summary>The bio (≤ 512), or none.</summary>
    public string? Bio { get; init; }

    /// <summary>The voice notes: required, non-blank after sanitizing, ≤ 4000.</summary>
    public required string VoiceNotes { get; init; }

    /// <summary>The backstory (≤ 4000), or none.</summary>
    public string? Backstory { get; init; }

    /// <summary>
    /// The avatar from the bundled library (<c>{personaType}/{slug}</c>), or none (#57). Whether it is IN the library is
    /// checked by <see cref="PersonaTemplateService"/>.
    /// </summary>
    public string? AvatarLibraryId { get; init; }

    /// <summary>
    /// The uploaded avatar (an organization media id of the caller's organization), or none (#57). Checked by
    /// <see cref="PersonaTemplateService"/>.
    /// </summary>
    public Guid? AvatarOrganizationMediaId { get; init; }

    /// <summary>
    /// Applies every value rule that needs no database: sanitizing and bounds for every text field (NFR-004), the handle
    /// rule, the closed type / band vocabularies, the type's default band and verified mark, and non-blank voice notes.
    /// Idempotent.
    /// </summary>
    /// <param name="normalized">The normalized input (band and verified resolved; blank optional text = <c>null</c>).</param>
    /// <param name="kind">The <c>PersonaKind</c> derived from the type.</param>
    /// <param name="error">The 400 message, when a rule fails.</param>
    /// <returns><c>true</c> when the input is valid.</returns>
    public bool TryNormalize(
        [NotNullWhen(true)] out PersonaTemplateInput? normalized,
        [NotNullWhen(true)] out string? kind,
        [NotNullWhen(false)] out string? error)
    {
        normalized = null;
        kind = null;

        if (DisplayName is null)
        {
            error = PersonaAdminMessages.DisplayNameRequired;
            return false;
        }

        error = PersonaProfilePatchParser.CleanDisplayName(DisplayName, out var displayName);
        if (error is not null)
        {
            return false;
        }

        if (!PersonaHandleRule.TryNormalize(Handle, out var handle, out error))
        {
            return false;
        }

        if (PersonaType is null)
        {
            error = PersonaAdminMessages.PersonaTypeRequired;
            return false;
        }

        if (!PersonaCastSeeder.IsKnownPersonaType(PersonaType) || !PersonaTypeDefaults.TryGet(PersonaType, out var defaults))
        {
            error = PersonaAdminMessages.PersonaTypeInvalid;
            return false;
        }

        var band = AudienceBand ?? defaults.AudienceBand;
        if (!PersonaCastSeeder.IsKnownAudienceBand(band))
        {
            error = PersonaAdminMessages.AudienceBandInvalid;
            return false;
        }

        if (AvatarLibraryId is not null && AvatarOrganizationMediaId is not null)
        {
            error = PersonaTemplateMessages.AvatarSourceConflict;
            return false;
        }

        if (AvatarLibraryId is { Length: > PersonaTemplate.MaxAvatarLibraryIdLength })
        {
            error = PersonaTemplateMessages.UnknownAvatarLibraryItem(AvatarLibraryId);
            return false;
        }

        if (!PersonaTemplateText.TryCleanOptional(LongTextField.Bio, Bio, out var bio, out error)
            || !PersonaTemplateText.TryCleanRequiredVoiceNotes(VoiceNotes, out var voiceNotes, out error)
            || !PersonaTemplateText.TryCleanOptional(LongTextField.Backstory, Backstory, out var backstory, out error))
        {
            return false;
        }

        normalized = this with
        {
            DisplayName = displayName,
            Handle = handle,
            AudienceBand = band,
            Verified = Verified ?? PersonaTemplateDefaults.IsVerifiedByDefault(PersonaType),
            Bio = bio,
            VoiceNotes = voiceNotes,
            Backstory = backstory,
        };
        kind = defaults.Kind;
        error = null;
        return true;
    }
}

/// <summary>
/// A validated template merge-patch (RFC 7396; #53). Produced by <see cref="PersonaTemplateRequestParser.TryParsePatch"/>,
/// so every present text value is already sanitized and bounded. Absent fields are left unchanged.
/// </summary>
public sealed class PersonaTemplatePatch
{
    /// <summary>The new display name (never null when present).</summary>
    public PatchField<string> DisplayName { get; init; }

    /// <summary>The new handle, normalized (never null when present).</summary>
    public PatchField<string> Handle { get; init; }

    /// <summary>The new persona type (never null when present); re-derives the kind.</summary>
    public PatchField<string> PersonaType { get; init; }

    /// <summary>The new audience band, or a present <c>null</c> for the (patched) type's default.</summary>
    public PatchField<string?> AudienceBand { get; init; }

    /// <summary>The new verified mark (never null when present).</summary>
    public PatchField<bool> Verified { get; init; }

    /// <summary>The new bio, or a present <c>null</c> to clear it.</summary>
    public PatchField<string?> Bio { get; init; }

    /// <summary>The new voice notes (never null or blank when present).</summary>
    public PatchField<string> VoiceNotes { get; init; }

    /// <summary>The new backstory, or a present <c>null</c> to clear it.</summary>
    public PatchField<string?> Backstory { get; init; }

    /// <summary>
    /// The new library avatar, or a present <c>null</c> to clear it (#57). Setting one clears the uploaded avatar (a
    /// template has at most one avatar).
    /// </summary>
    public PatchField<string?> AvatarLibraryId { get; init; }

    /// <summary>
    /// The new uploaded avatar, or a present <c>null</c> to clear it (#57). Setting one clears the library avatar.
    /// </summary>
    public PatchField<Guid?> AvatarOrganizationMediaId { get; init; }

    /// <summary>The wire names of the present fields (for the operational log line; names only, never values).</summary>
    public IReadOnlyList<string> PresentFieldNames
    {
        get
        {
            var names = new List<string>(10);
            Add(names, DisplayName.IsPresent, PersonaProfilePatchParser.DisplayNameField);
            Add(names, Handle.IsPresent, PersonaProfilePatchParser.HandleField);
            Add(names, PersonaType.IsPresent, PersonaCreateRequestParser.PersonaTypeField);
            Add(names, AudienceBand.IsPresent, PersonaCreateRequestParser.AudienceBandField);
            Add(names, Verified.IsPresent, PersonaProfilePatchParser.VerifiedField);
            Add(names, Bio.IsPresent, PersonaProfilePatchParser.BioField);
            Add(names, VoiceNotes.IsPresent, PersonaProfilePatchParser.VoiceNotesField);
            Add(names, Backstory.IsPresent, PersonaProfilePatchParser.BackstoryField);
            Add(names, AvatarLibraryId.IsPresent, PersonaTemplateRequestParser.AvatarLibraryIdField);
            Add(names, AvatarOrganizationMediaId.IsPresent, PersonaTemplateRequestParser.AvatarOrganizationMediaIdField);
            return names;
        }
    }

    /// <summary>
    /// Applies the present fields to <paramref name="template"/>. A type change re-derives the kind; a present
    /// <c>null</c> band takes the (patched) type's default. The caller has already checked the handle is free.
    /// </summary>
    /// <param name="template">The tracked template.</param>
    /// <returns><c>true</c> when any field was present.</returns>
    public bool ApplyTo(PersonaTemplate template)
    {
        ArgumentNullException.ThrowIfNull(template);

        if (DisplayName.IsPresent)
        {
            template.DisplayName = DisplayName.Value;
        }

        if (Handle.IsPresent)
        {
            template.Handle = Handle.Value;
        }

        if (PersonaType.IsPresent && PersonaTypeDefaults.TryGet(PersonaType.Value, out var defaults))
        {
            template.PersonaType = PersonaType.Value;
            template.Kind = defaults.Kind;
        }

        if (AudienceBand.IsPresent)
        {
            template.AudienceBand = AudienceBand.Value
                ?? (PersonaTypeDefaults.TryGet(template.PersonaType, out var typeDefaults)
                    ? typeDefaults.AudienceBand
                    : Persona.DefaultAudienceBand);
        }

        if (Verified.IsPresent)
        {
            template.Verified = Verified.Value;
        }

        if (Bio.IsPresent)
        {
            template.Bio = Bio.Value;
        }

        if (VoiceNotes.IsPresent)
        {
            template.VoiceNotes = VoiceNotes.Value;
        }

        if (Backstory.IsPresent)
        {
            template.Backstory = Backstory.Value;
        }

        // At most one avatar source (CK_PersonaTemplates_OneAvatarSource): setting one clears the other. The parser
        // refuses a body that sets both.
        if (AvatarLibraryId.IsPresent)
        {
            template.AvatarLibraryId = AvatarLibraryId.Value;
            if (AvatarLibraryId.Value is not null)
            {
                template.AvatarOrganizationMediaId = null;
            }
        }

        if (AvatarOrganizationMediaId.IsPresent)
        {
            template.AvatarOrganizationMediaId = AvatarOrganizationMediaId.Value;
            if (AvatarOrganizationMediaId.Value is not null)
            {
                template.AvatarLibraryId = null;
            }
        }

        return PresentFieldNames.Count > 0;
    }

    private static void Add(List<string> names, bool present, string name)
    {
        if (present)
        {
            names.Add(name);
        }
    }
}

/// <summary>The template-only defaults (#53).</summary>
public static class PersonaTemplateDefaults
{
    /// <summary>
    /// The persona types whose templates default <c>verified</c> to <c>true</c> — the frontend's
    /// <c>verificationDefaultFor</c> (<c>features/personas/types.ts</c>): news outlets, agencies and weather/scientific
    /// bodies. A default only; SOC-052 needs an unverified lookalike of such a type to stay possible.
    /// </summary>
    public static IReadOnlySet<string> VerifiedByDefaultTypes { get; } =
        new HashSet<string>(StringComparer.Ordinal) { "news-outlet", "agency", "weather-scientific" };

    /// <summary>Whether a template of <paramref name="personaType"/> starts verified when the caller says nothing.</summary>
    /// <param name="personaType">A <c>PersonaType</c> union value.</param>
    /// <returns><c>true</c> for the verified-by-default types.</returns>
    public static bool IsVerifiedByDefault(string personaType) =>
        personaType is not null && VerifiedByDefaultTypes.Contains(personaType);
}

/// <summary>The long-text helpers the template input and parser share (#53).</summary>
internal static class PersonaTemplateText
{
    /// <summary>Cleans an optional long text value; blank after sanitizing = <c>null</c>.</summary>
    /// <param name="field">The field's rules.</param>
    /// <param name="raw">The raw value, or <c>null</c>.</param>
    /// <param name="text">The cleaned value, or <c>null</c>.</param>
    /// <param name="error">The 400 message, when refused.</param>
    /// <returns><c>true</c> when acceptable.</returns>
    public static bool TryCleanOptional(LongTextField field, string? raw, out string? text, [NotNullWhen(false)] out string? error)
    {
        text = null;
        if (raw is null)
        {
            error = null;
            return true;
        }

        error = PersonaProfilePatchParser.CleanLongText(field, raw, out var cleaned);
        if (error is not null)
        {
            return false;
        }

        text = cleaned.Length == 0 ? null : cleaned;
        return true;
    }

    /// <summary>Cleans the required voice notes: present, non-blank after sanitizing, ≤ 4000.</summary>
    /// <param name="raw">The raw value.</param>
    /// <param name="text">The cleaned value.</param>
    /// <param name="error">The 400 message, when refused.</param>
    /// <returns><c>true</c> when acceptable.</returns>
    public static bool TryCleanRequiredVoiceNotes(
        string? raw, [NotNullWhen(true)] out string? text, [NotNullWhen(false)] out string? error)
    {
        text = null;
        if (raw is null)
        {
            error = PersonaTemplateMessages.VoiceNotesRequired;
            return false;
        }

        error = PersonaProfilePatchParser.CleanLongText(LongTextField.VoiceNotes, raw, out var cleaned);
        if (error is not null)
        {
            return false;
        }

        if (string.IsNullOrWhiteSpace(cleaned))
        {
            error = PersonaTemplateMessages.VoiceNotesRequired;
            return false;
        }

        text = cleaned;
        return true;
    }
}
