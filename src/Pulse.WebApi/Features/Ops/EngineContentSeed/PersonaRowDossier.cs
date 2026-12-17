namespace Pulse.WebApi.Features.Ops.EngineContentSeed;

using System.Collections.Generic;
using Pulse.Core.Features.Generation.Models;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social;

/// <summary>
/// Builds the engine's <see cref="PersonaDossier"/> for a persona ROW that is not in the seed catalog (engine cast
/// toggle, persona-management 07, #971): a staff-created persona, or a catalog persona whose handle the catalog no
/// longer knows. Shared by the engine content seed (which casts every castable, unarchived, unbound persona) and the
/// live cast toggle (which admits a persona the running loop never seeded), so both build the same dossier. Pure.
/// </summary>
/// <remarks>
/// <para>
/// <b>Type map (Tom, 2026-12-17).</b> The persona's authoring archetype (the closed frontend <c>PersonaType</c> union)
/// maps to the engine's <see cref="PersonaType"/>: citizen → Resident, agency → Agency, news-outlet → Outlet,
/// influencer → Outlet, bad-actor → Troll, weather-scientific → Agency, business → Helper. An archetype outside the
/// union has no engine type, so the persona is never cast (<see cref="TryBuild"/> answers <c>null</c>) rather than
/// voiced under a guessed one.
/// </para>
/// <para>
/// <b>Dossier fields.</b> Handle and display name from the row; voice notes from the row's own notes, falling back to
/// its bio when it has none (the engine needs some voice material, and the bio is the persona's own words); the
/// default <see cref="PersonaStyle"/>; and the row's <see cref="Persona.AudienceMagnitude"/> as the audience band.
/// </para>
/// </remarks>
public static class PersonaRowDossier
{
    private static readonly Dictionary<string, PersonaType> EngineTypes = new(StringComparer.Ordinal)
    {
        ["citizen"] = PersonaType.Resident,
        ["agency"] = PersonaType.Agency,
        ["news-outlet"] = PersonaType.Outlet,
        ["influencer"] = PersonaType.Outlet,
        [PersonaCastSeeder.BadActorProfileType] = PersonaType.Troll,
        ["weather-scientific"] = PersonaType.Agency,
        ["business"] = PersonaType.Helper,
    };

    /// <summary>
    /// The engine type for an authoring archetype (ordinal, lower case, like the closed union), or <c>null</c> for an
    /// archetype outside the union.
    /// </summary>
    /// <param name="personaType">The persona's <see cref="Persona.PersonaType"/>.</param>
    /// <returns>The engine type, or <c>null</c>.</returns>
    public static PersonaType? EngineTypeFor(string? personaType) =>
        personaType is not null && EngineTypes.TryGetValue(personaType, out var engineType) ? engineType : null;

    /// <summary>
    /// Builds the dossier for <paramref name="persona"/>, or <c>null</c> when its archetype has no engine type (an
    /// unknown type is never cast).
    /// </summary>
    /// <param name="persona">The persona row.</param>
    /// <returns>The dossier, or <c>null</c>.</returns>
    public static PersonaDossier? TryBuild(Persona persona)
    {
        ArgumentNullException.ThrowIfNull(persona);

        if (EngineTypeFor(persona.PersonaType) is not { } engineType)
        {
            return null;
        }

        return new PersonaDossier
        {
            Handle = persona.Handle,
            DisplayName = persona.DisplayName,
            Type = engineType,
            VoiceNotes = PersonaCastSeeder.ResolveVoiceNotes(persona.VoiceNotes, PostSanitizer.Sanitize(persona.Bio ?? string.Empty).Trim()),
            Style = new PersonaStyle(),
            AudienceBand = persona.AudienceMagnitude,
        };
    }
}
