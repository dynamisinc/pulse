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

        normalized = this with { DisplayName = displayName, Handle = handle, AudienceBand = band };
        kind = defaults.Kind;
        error = null;
        return true;
    }
}
