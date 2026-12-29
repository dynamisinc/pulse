namespace Pulse.WebApi.Features.Portal.Seed;

using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;

/// <summary>
/// The evergreen starter pack (exercise-portal story 21, PRT-030): a versioned set of neutral, fictional local-news
/// articles shipped inside the assembly as <c>filler-pack.v1.json</c>. Loaded once and immutable.
/// </summary>
/// <remarks>
/// <para>
/// <b>Versioned.</b> The pack's <see cref="ExternalSource"/> (<c>pulse-filler-v1</c>) plus each item's stable
/// <see cref="FillerPackItem.Ref"/> is the F01 idempotency key, so a ref is never renamed or reused inside v1. A changed
/// set of articles is a new file and a new source (<c>pulse-filler-v2</c>), never an edit of v1's refs.
/// </para>
/// <para>
/// <b>Town name.</b> A body may say <c>{{town}}</c>, only after "in", "around" or "across", so the place-neutral fallback
/// <see cref="TownFallback"/> ("town") still reads as ordinary local news. Headlines, deks and the other labels carry no
/// token. The pack test pins both rules.
/// </para>
/// </remarks>
public sealed class FillerPack
{
    /// <summary>The manifest name of the embedded pack (a fixed logical name, so a folder move cannot break the lookup).</summary>
    public const string ResourceName = "Pulse.WebApi.Portal.filler-pack.v1.json";

    /// <summary>The token a body uses for the town's name.</summary>
    public const string TownToken = "{{town}}";

    /// <summary>What <see cref="TownToken"/> becomes when the portal has no city name: "in town", "across town".</summary>
    public const string TownFallback = "town";

    private static readonly Lazy<FillerPack> Embedded = new(LoadEmbedded, LazyThreadSafetyMode.ExecutionAndPublication);

    private FillerPack(int version, string externalSource, IReadOnlyList<FillerPackItem> items)
    {
        Version = version;
        ExternalSource = externalSource;
        Items = items;
    }

    /// <summary>The pack shipped in this build.</summary>
    public static FillerPack Current => Embedded.Value;

    /// <summary>The pack version (1).</summary>
    public int Version { get; }

    /// <summary>The <c>ContentItem.ExternalSource</c> every pack item is created with.</summary>
    public string ExternalSource { get; }

    /// <summary>The articles, in pack order (the order decides which publish now and when the rest are scheduled).</summary>
    public IReadOnlyList<FillerPackItem> Items { get; }

    /// <summary>The raw embedded JSON, for the content scan test.</summary>
    /// <returns>The pack file's text.</returns>
    public static string ReadRawJson()
    {
        using var stream = typeof(FillerPack).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"The embedded filler pack '{ResourceName}' is missing from the build.");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    /// <summary>Parses a pack document, refusing anything malformed (a broken pack fails loudly, never seeds half an item).</summary>
    /// <param name="json">The pack JSON.</param>
    /// <returns>The pack.</returns>
    /// <exception cref="InvalidOperationException">The document is not a valid pack.</exception>
    public static FillerPack Parse(string json)
    {
        ArgumentNullException.ThrowIfNull(json);

        var document = JsonSerializer.Deserialize<PackDocument>(json)
            ?? throw new InvalidOperationException("The filler pack is empty.");
        if (string.IsNullOrWhiteSpace(document.ExternalSource) || document.Items is not { Count: > 0 })
        {
            throw new InvalidOperationException("The filler pack needs an externalSource and at least one item.");
        }

        var items = new List<FillerPackItem>(document.Items.Count);
        var refs = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in document.Items)
        {
            if (string.IsNullOrWhiteSpace(item.Ref)
                || string.IsNullOrWhiteSpace(item.Headline)
                || string.IsNullOrWhiteSpace(item.BodyHtml))
            {
                throw new InvalidOperationException("Every filler pack item needs a ref, a headline and a body.");
            }

            if (!refs.Add(item.Ref))
            {
                throw new InvalidOperationException($"The filler pack repeats the ref '{item.Ref}'.");
            }

            items.Add(new FillerPackItem(
                item.Ref, item.Headline, item.Dek, item.Kicker, item.Category, item.BylineName, item.BodyHtml));
        }

        return new FillerPack(document.Version, document.ExternalSource, items);
    }

    /// <summary>
    /// The body with <see cref="TownToken"/> replaced: the portal's city name, HTML-encoded (it is plain text going into
    /// markup), or <see cref="TownFallback"/> when there is none.
    /// </summary>
    /// <param name="bodyHtml">The pack body.</param>
    /// <param name="cityName">The portal's configured city name, or null.</param>
    /// <returns>The body to hand the funnel (which sanitizes it with the article profile, NFR-004).</returns>
    public static string RenderBody(string bodyHtml, string? cityName)
    {
        ArgumentNullException.ThrowIfNull(bodyHtml);

        var town = string.IsNullOrWhiteSpace(cityName) ? TownFallback : WebUtility.HtmlEncode(cityName.Trim());
        return bodyHtml.Replace(TownToken, town, StringComparison.Ordinal);
    }

    private static FillerPack LoadEmbedded() => Parse(ReadRawJson());

    private sealed record PackDocument(
        [property: JsonPropertyName("version")] int Version,
        [property: JsonPropertyName("externalSource")] string ExternalSource,
        [property: JsonPropertyName("items")] IReadOnlyList<PackItemDocument>? Items);

    private sealed record PackItemDocument(
        [property: JsonPropertyName("ref")] string Ref,
        [property: JsonPropertyName("headline")] string Headline,
        [property: JsonPropertyName("dek")] string? Dek,
        [property: JsonPropertyName("kicker")] string? Kicker,
        [property: JsonPropertyName("category")] string? Category,
        [property: JsonPropertyName("bylineName")] string? BylineName,
        [property: JsonPropertyName("bodyHtml")] string BodyHtml);
}

/// <summary>One starter article.</summary>
/// <param name="Ref">The stable <c>ExternalRef</c> (unique in the pack, never renamed inside a version).</param>
/// <param name="Headline">The headline (no town token).</param>
/// <param name="Dek">The dek, or null.</param>
/// <param name="Kicker">The kicker, or null.</param>
/// <param name="Category">The category, or null.</param>
/// <param name="BylineName">The byline, or null.</param>
/// <param name="BodyHtml">The article body; may contain <see cref="FillerPack.TownToken"/>.</param>
public sealed record FillerPackItem(
    string Ref, string Headline, string? Dek, string? Kicker, string? Category, string? BylineName, string BodyHtml);
