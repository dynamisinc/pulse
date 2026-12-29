namespace Pulse.WebApi.Features.ReadyScenarios;

using System.Text.Json;
using System.Text.Json.Serialization;

/// <summary>
/// The Pulse half of a ready-made scenario (exercise-build-golive story 13): the accounts, opening posts, news stories and
/// AI scenario of one complete, fictional exercise. Cadence ships the matching inject list under the same
/// <see cref="Key"/>, and its social media injects post from these <see cref="Personas"/>.
/// </summary>
public sealed record ReadyScenarioPack
{
    /// <summary>The key shared with Cadence, such as <c>dark-switch</c>.</summary>
    public required string Key { get; init; }

    /// <summary>The display name.</summary>
    public required string Name { get; init; }

    /// <summary>What kind of incident it is, such as "Cyberattack".</summary>
    public required string Theme { get; init; }

    /// <summary>The fictional place.</summary>
    public required string Place { get; init; }

    /// <summary>The world and brand name given to an exercise that has none.</summary>
    public required string WorldName { get; init; }

    /// <summary>One or two sentences for the planner.</summary>
    public required string Summary { get; init; }

    /// <summary>The story live AI plays, if it is switched on.</summary>
    public required ReadyAiScenario AiScenario { get; init; }

    /// <summary>The accounts.</summary>
    public required IReadOnlyList<ReadyPersona> Personas { get; init; }

    /// <summary>Everyday posts from before the exercise.</summary>
    public required IReadOnlyList<ReadyPost> OpeningPosts { get; init; }

    /// <summary>The news stories: some published on load, the rest left as drafts for staff to publish.</summary>
    public required IReadOnlyList<ReadyArticle> Articles { get; init; }

    /// <summary>The <c>ContentItem.ExternalSource</c> of this scenario's stories.</summary>
    [JsonIgnore]
    public string ExternalSource => $"pulse-ready-{Key}";
}

/// <summary>The AI scenario, in the same terms as the Live AI panel.</summary>
public sealed record ReadyAiScenario(
    string Situation, string Concern, string Expectation, string Hashtag, int ResponseWindowMinutes, string Pace);

/// <summary>One account. <paramref name="Avatar"/> is <c>{personaType}-{slug}</c> in the avatar library.</summary>
public sealed record ReadyPersona(
    string Handle,
    string DisplayName,
    string PersonaType,
    string AudienceBand,
    bool Verified,
    string Bio,
    string VoiceNotes,
    string Avatar,
    bool InAiCast);

/// <summary>One opening post, dated <paramref name="HoursBefore"/> hours before the scenario is loaded.</summary>
public sealed record ReadyPost(string Author, double HoursBefore, string Text, int Like, int Repost, int Reply);

/// <summary>One news story.</summary>
public sealed record ReadyArticle
{
    /// <summary>The stable reference inside the pack; never renamed, so a second load does not add the story again.</summary>
    public required string Ref { get; init; }

    /// <summary>The slug of a default news outlet.</summary>
    public required string Outlet { get; init; }

    /// <summary>The headline. Cadence injects name a draft by it.</summary>
    public required string Headline { get; init; }

    /// <summary>The line under the headline.</summary>
    public required string Dek { get; init; }

    /// <summary>The section.</summary>
    public required string Category { get; init; }

    /// <summary>The byline.</summary>
    public required string BylineName { get; init; }

    /// <summary>The story.</summary>
    public required string BodyHtml { get; init; }

    /// <summary>True to publish on load, false to leave a draft for staff.</summary>
    public required bool PublishOnLoad { get; init; }

    /// <summary>The label over the headline.</summary>
    public string? Kicker { get; init; }

    /// <summary>The text of the breaking news strip, for a breaking story.</summary>
    public string? Breaking { get; init; }
}

/// <summary>The scenarios shipped in this build, read once from the embedded <c>Packs/*.json</c> files.</summary>
public static class ReadyScenarioPacks
{
    /// <summary>The start of every pack's manifest name (a fixed logical name, so a folder move cannot break it).</summary>
    public const string ResourcePrefix = "Pulse.WebApi.ReadyScenarios.";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true,
    };

    private static readonly Lazy<IReadOnlyList<ReadyScenarioPack>> Embedded = new(Load);

    /// <summary>Every scenario, in name order.</summary>
    public static IReadOnlyList<ReadyScenarioPack> All => Embedded.Value;

    /// <summary>One scenario by its key.</summary>
    /// <param name="key">The key from the route.</param>
    /// <returns>The scenario, or null.</returns>
    public static ReadyScenarioPack? Find(string? key) =>
        All.FirstOrDefault(pack => string.Equals(pack.Key, key, StringComparison.OrdinalIgnoreCase));

    private static List<ReadyScenarioPack> Load()
    {
        var assembly = typeof(ReadyScenarioPacks).Assembly;
        return assembly.GetManifestResourceNames()
            .Where(name => name.StartsWith(ResourcePrefix, StringComparison.Ordinal))
            .Select(name =>
            {
                using var stream = assembly.GetManifestResourceStream(name)!;
                return JsonSerializer.Deserialize<ReadyScenarioPack>(stream, JsonOptions)
                    ?? throw new InvalidOperationException($"The ready-made scenario '{name}' is empty.");
            })
            .OrderBy(pack => pack.Name, StringComparer.Ordinal)
            .ToList();
    }
}
