namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using System.Diagnostics.CodeAnalysis;
using Pulse.WebApi.Features.Ops.EngineContentSeed;

/// <summary>
/// The typed input of <see cref="PersonaCreateService.CreateAsync"/> (persona-management 03): the fields a staff user
/// authors for a new mid-exercise persona. Produced from a request body by <see cref="PersonaCreateRequestParser"/>, or
/// built directly by an in-process caller (the future content-pack applier, ADMIN-IDENTITY-MODEL §6.1). Either way the
/// service re-applies <see cref="TryNormalize"/>, so the rules hold whichever door the request came through.
/// </summary>
/// <remarks>
/// Never carries an exercise id: the exercise comes only from <c>IExerciseContext</c> (COR-001). <c>Kind</c> is not
/// here either; it is derived from <see cref="PersonaType"/> (<see cref="PersonaTypeDefaults"/>).
/// </remarks>
public sealed record PersonaCreateRequest
{
    /// <summary>The closed <c>AudienceBand</c> union, smallest first (the seeder's vocabulary).</summary>
    public static IReadOnlyList<string> AudienceBands => PersonaCastSeeder.KnownAudienceBands;

    /// <summary>The display name (sanitized, 1..100 characters, at least one visible character).</summary>
    public required string DisplayName { get; init; }

    /// <summary>The handle; a leading <c>@</c> is accepted and stripped (<see cref="PersonaHandleRule"/>).</summary>
    public required string Handle { get; init; }

    /// <summary>A <c>PersonaType</c> union value (ordinal, lower case).</summary>
    public required string PersonaType { get; init; }

    /// <summary>An <c>AudienceBand</c> union value, or <c>null</c> for the type's default.</summary>
    public string? AudienceBand { get; init; }

    /// <summary>The SOC-052 verified mark (default <c>false</c>).</summary>
    public bool Verified { get; init; }

    /// <summary>The avatar image's <c>MediaAsset</c> id (resolved by the service in the caller's exercise), or none.</summary>
    public Guid? AvatarMediaId { get; init; }

    /// <summary>
    /// The library template the client pre-filled the form from (persona-management 01, #53), or none. Recorded as
    /// <c>PersonaTemplateId</c> only; the persona stores THIS request's values (a snapshot, never live-linked). Resolved
    /// by the service in the caller's organization (another organization's id reads exactly like an unknown one).
    /// </summary>
    public Guid? TemplateId { get; init; }

    /// <summary>The profile bio (#53; sanitized, ≤ 512, line breaks allowed), or none.</summary>
    public string? Bio { get; init; }

    /// <summary>The persona's own voice notes (#53; sanitized, ≤ 4000, line breaks allowed), or none.</summary>
    public string? VoiceNotes { get; init; }

    /// <summary>The persona's backstory (#53; sanitized, ≤ 4000, line breaks allowed), or none.</summary>
    public string? Backstory { get; init; }

    /// <summary>
    /// Applies every value rule that needs no database: display-name sanitizing and bounds (the PATCH's rules), the
    /// handle rule, the closed <c>PersonaType</c> / <c>AudienceBand</c> vocabularies, and the type's default band.
    /// Idempotent: normalizing a normalized request yields the same request.
    /// </summary>
    /// <param name="normalized">The request with a cleaned display name, a stored-form handle and a resolved band.</param>
    /// <param name="kind">The <c>PersonaKind</c> derived from the type.</param>
    /// <param name="error">The 400 message, when a rule fails.</param>
    /// <returns><c>true</c> when the request is valid.</returns>
    public bool TryNormalize(
        [NotNullWhen(true)] out PersonaCreateRequest? normalized,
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

        if (Handle is null)
        {
            error = PersonaAdminMessages.HandleRequired;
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

        if (!PersonaCastSeeder.IsKnownPersonaType(PersonaType)
            || !PersonaTypeDefaults.TryGet(PersonaType, out var defaults))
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

        if (AvatarMediaId == Guid.Empty)
        {
            error = PersonaAdminMessages.AvatarMediaNotFound;
            return false;
        }

        if (TemplateId == Guid.Empty)
        {
            error = PersonaAdminMessages.TemplateNotFound;
            return false;
        }

        // #53: the long text fields, through the same sanitizer pipeline as the PATCH (NFR-004). Blank = none.
        if (!TryCleanOptional(LongTextField.Bio, Bio, out var bio, out error)
            || !TryCleanOptional(LongTextField.VoiceNotes, VoiceNotes, out var voiceNotes, out error)
            || !TryCleanOptional(LongTextField.Backstory, Backstory, out var backstory, out error))
        {
            return false;
        }

        normalized = this with
        {
            DisplayName = displayName,
            Handle = handle,
            AudienceBand = band,
            Bio = bio,
            VoiceNotes = voiceNotes,
            Backstory = backstory,
        };
        kind = defaults.Kind;
        error = null;
        return true;
    }

    private static bool TryCleanOptional(LongTextField field, string? raw, out string? text, [NotNullWhen(false)] out string? error)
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
}
