namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using System.Diagnostics.CodeAnalysis;
using Pulse.WebApi.Features.Identity.Roster;

/// <summary>
/// The persona-management 03 "type → kind and default audience band" table: a staff-created persona's
/// <c>Kind</c> is derived from its <c>personaType</c> (never asked), and its audience band defaults from it when the
/// caller names none. Covers exactly the closed <c>PersonaType</c> vocabulary
/// (<see cref="Ops.EngineContentSeed.PersonaCastSeeder.KnownPersonaTypes"/>); a test pins that.
/// </summary>
public static class PersonaTypeDefaults
{
    private static readonly Dictionary<string, PersonaTypeDefault> Table = new(StringComparer.Ordinal)
    {
        ["agency"] = new(CitizenPersonaFactory.OrgKind, "large"),
        ["news-outlet"] = new(CitizenPersonaFactory.OrgKind, "large"),
        ["weather-scientific"] = new(CitizenPersonaFactory.OrgKind, "mid"),
        ["business"] = new(CitizenPersonaFactory.OrgKind, "mid"),
        ["influencer"] = new(CitizenPersonaFactory.HumanKind, "mid"),
        ["citizen"] = new(CitizenPersonaFactory.HumanKind, "nano"),
        ["bad-actor"] = new(CitizenPersonaFactory.HumanKind, "micro"),
    };

    /// <summary>The persona types the table covers, in ordinal order.</summary>
    public static IReadOnlyList<string> PersonaTypes { get; } = [.. Table.Keys.Order(StringComparer.Ordinal)];

    /// <summary>Looks up the kind and default band for <paramref name="personaType"/> (ordinal).</summary>
    /// <param name="personaType">A <c>PersonaType</c> union value.</param>
    /// <param name="defaults">The kind and default band, when the type is known.</param>
    /// <returns><c>true</c> when the type is in the table.</returns>
    public static bool TryGet(string personaType, [MaybeNullWhen(false)] out PersonaTypeDefault defaults)
    {
        ArgumentNullException.ThrowIfNull(personaType);
        return Table.TryGetValue(personaType, out defaults);
    }
}

/// <summary>One row of <see cref="PersonaTypeDefaults"/>.</summary>
/// <param name="Kind">The derived <c>PersonaKind</c> (<c>org</c> or <c>human</c>).</param>
/// <param name="AudienceBand">The default <c>AudienceBand</c> when the caller names none.</param>
public sealed record PersonaTypeDefault(string Kind, string AudienceBand);
