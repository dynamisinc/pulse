namespace Pulse.SiteHost;

using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

/// <summary>
/// The part of <c>staticwebapp.config.json</c> the site uses. The Static Web App and this host read the SAME file, so the two
/// cannot answer differently. A setting this class does not know is an error, never ignored: a rule that works at one address
/// and silently does nothing at another could drop a security header.
/// </summary>
public sealed class SiteRules
{
    private static readonly JsonSerializerOptions Strict = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    };

    /// <summary>Headers on every answer.</summary>
    public Dictionary<string, string> GlobalHeaders { get; init; } = [];

    /// <summary>Rules by path; the first match applies.</summary>
    public List<Route> Routes { get; init; } = [];

    /// <summary>What a path with no file gets.</summary>
    public Fallback? NavigationFallback { get; init; }

    /// <summary>Reads the file.</summary>
    /// <param name="json">The content of <c>staticwebapp.config.json</c>.</param>
    /// <returns>The rules.</returns>
    /// <exception cref="JsonException">The file is malformed or uses a setting this host does not support.</exception>
    public static SiteRules Parse(string json) =>
        JsonSerializer.Deserialize<SiteRules>(json, Strict) ?? throw new JsonException("The site rules are empty.");

    /// <summary>The first route that matches the path.</summary>
    /// <param name="path">The request path.</param>
    /// <returns>The route, or <c>null</c>.</returns>
    public Route? RouteFor(string path) => Routes.Find(route => route.Pattern.IsMatch(path));

    /// <summary>The page a path with no file is answered with, or <c>null</c> when the path is excluded (a missing script is a 404, not a page).</summary>
    /// <param name="path">The request path.</param>
    /// <returns>The page's path, or <c>null</c>.</returns>
    public string? FallbackFor(string path) =>
        NavigationFallback is { } fallback && !fallback.ExcludePatterns.Any(pattern => pattern.IsMatch(path)) ? fallback.Rewrite : null;

    /// <summary><c>*</c> is any text, <c>{a,b}</c> is one of the listed names.</summary>
    private static Regex ToPattern(string glob)
    {
        var body = Regex.Escape(glob).Replace("\\*", ".*", StringComparison.Ordinal);
        body = Regex.Replace(body, @"\\\{([^}]*)\}", match => $"(?:{match.Groups[1].Value.Replace(',', '|')})");
        return new Regex($"^{body}$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
    }

    /// <summary>One path rule.</summary>
    /// <param name="Path">The path glob.</param>
    /// <param name="Rewrite">The file served instead, if any.</param>
    /// <param name="Headers">Headers that replace the global ones of the same name.</param>
    public sealed record Route(
        [property: JsonPropertyName("route"), JsonRequired] string Path,
        string? Rewrite = null,
        Dictionary<string, string>? Headers = null)
    {
        internal Regex Pattern { get; } = ToPattern(Path);
    }

    /// <summary>The single-page fallback.</summary>
    /// <param name="Rewrite">The page served.</param>
    /// <param name="Exclude">Globs that get a 404 instead.</param>
    public sealed record Fallback([property: JsonRequired] string Rewrite, List<string>? Exclude = null)
    {
        internal IReadOnlyList<Regex> ExcludePatterns { get; } = [.. (Exclude ?? []).Select(ToPattern)];
    }
}
