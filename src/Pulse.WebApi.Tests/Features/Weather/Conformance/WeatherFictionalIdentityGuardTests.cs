namespace Pulse.WebApi.Tests.Features.Weather.Conformance;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Outlets;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Weather story 14 (#765), AC "Fictional-NWS guard" (WX-001), backend half: the Weather Desk is a fictional service, so no
/// string in weather production code and nothing in the default weather outlet may name the real agency, its site or its
/// product codes, or point at a real address. Every <c>.cs</c> file under <c>src/Pulse.WebApi/Features/Weather</c> is lexed
/// with the shared <see cref="CSharpSourceLexer"/> (comments stripped; a comment may cite the real system to say what it
/// is NOT), then its code and its string literals are scanned. The frontend half lives in the frontend test suite.
/// </summary>
/// <remarks>
/// Fails on: <c>National Weather Service</c>, <c>NOAA</c>, <c>weather.gov</c> (any case); the uppercase tokens <c>NWS</c>,
/// <c>WFO</c>, <c>SAME</c>, <c>VTEC</c>, <c>FIPS</c> as whole words (a letter or digit on either side is not a word
/// boundary; an underscore is, so <c>NWS_ZONE</c> is caught); and any absolute <c>http(s)://</c> URL in a string literal.
/// An exception goes in <see cref="AllowList"/> with its file and reason, and an entry that no longer matches fails the
/// suite so the list cannot go stale.
/// </remarks>
public sealed class WeatherFictionalIdentityGuardTests
{
    /// <summary>
    /// Allowed hits: (file relative to the repo root, the exact matched text) and why. Empty today: nothing in weather
    /// production code needs an exception.
    /// </summary>
    private static readonly IReadOnlyDictionary<(string File, string Match), string> AllowList =
        new Dictionary<(string File, string Match), string>();

    private static readonly Regex CaseInsensitiveNames = new(
        @"National\s+Weather\s+Service|NOAA|weather\.gov",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static readonly Regex UppercaseCodes = new(
        @"(?<![A-Za-z0-9])(?:NWS|WFO|SAME|VTEC|FIPS)(?![A-Za-z0-9])",
        RegexOptions.CultureInvariant);

    private static readonly Regex AbsoluteUrl = new(@"https?://", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    [Fact]
    public void WeatherProductionSource_NamesNoRealAgencyCodeOrAddress()
    {
        var root = RepoRoot();
        var files = Directory
            .EnumerateFiles(Path.Combine(root, "src", "Pulse.WebApi", "Features", "Weather"), "*.cs", SearchOption.AllDirectories)
            .Where(path => !IsBuildOutput(path))
            .ToList();
        files.Should().HaveCountGreaterThan(30, "the scan must actually see the weather slice (a wrong root reads nothing)");

        var hits = files.SelectMany(path => ScanSource(Relative(root, path), File.ReadAllText(path))).ToList();

        Unexplained(hits).Should().BeEmpty("WX-001: weather production strings stay fictional ({0})", Describe(Unexplained(hits)));
        Stale(hits).Should().BeEmpty("every allow-list entry must still match a hit");
    }

    [Fact]
    public void TheDefaultWeatherOutlet_IsFictional()
    {
        var outlet = new OutletDefaultsCatalog().ForChannel(ChannelVocabulary.Weather).Should().ContainSingle().Which;
        var values = new List<string?> { outlet.Slug, outlet.Name, outlet.Tagline, outlet.SkinKey, outlet.PairedHandle };
        values.AddRange(outlet.Categories);

        var hits = values
            .Where(value => value is not null)
            .SelectMany(value => ScanString("OutletDefaultsCatalog(weather)", value!, urls: true))
            .ToList();

        hits.Should().BeEmpty("the seeded Weather Desk is fictional (WX-001): {0}", Describe(hits));
    }

    [Fact]
    public void TheScan_CatchesEachBannedForm_AndIgnoresComments()
    {
        const string Planted = """
            namespace X;
            // The National Weather Service and NOAA are cited here: a comment, so ignored.
            /* weather.gov in a block comment: ignored. */
            internal static class Planted
            {
                public const string A = "Issued by the national weather service";
                public const string B = "See WEATHER.GOV";
                public const string C = "noaa radio";
                public const string D = "NWS";
                public const string E = "WFO_KESTREL";
                public const string F = "Same as before"; // mixed case is a word, not the code
                public const string G = "https://example.test/products";
                public const string H = "VTEC FIPS SAME";
                public const string I = "NWSX and SAMEDAY are other words";
                public static readonly int FIPS = 1;
            }
            """;

        var hits = ScanSource("planted.cs", Planted).Select(hit => hit.Match).ToList();

        hits.Should().BeEquivalentTo(
            ["national weather service", "WEATHER.GOV", "noaa", "NWS", "WFO", "https://", "VTEC", "FIPS", "SAME", "FIPS"],
            "each banned form is caught once per occurrence, comments and longer words are not");
    }

    private static IEnumerable<Hit> ScanSource(string file, string text)
    {
        var lexed = CSharpSourceLexer.Lex(text);

        // Code (identifiers, interpolation holes) with every comment and literal blanked: names and codes only, no URLs.
        foreach (var hit in ScanString(file, lexed.Code, urls: false))
        {
            yield return hit;
        }

        foreach (var literal in lexed.Literals)
        {
            foreach (var hit in ScanString(file, literal.Content, urls: true))
            {
                yield return hit with { Line = lexed.LineOf(literal.Start) + 1 };
            }
        }
    }

    private static IEnumerable<Hit> ScanString(string file, string text, bool urls)
    {
        var patterns = urls ? new[] { CaseInsensitiveNames, UppercaseCodes, AbsoluteUrl } : [CaseInsensitiveNames, UppercaseCodes];
        foreach (var pattern in patterns)
        {
            foreach (Match match in pattern.Matches(text))
            {
                yield return new Hit(file, LineAt(text, match.Index), match.Value);
            }
        }
    }

    private static List<Hit> Unexplained(IEnumerable<Hit> hits) =>
        hits.Where(hit => !AllowList.ContainsKey((hit.File, hit.Match))).ToList();

    private static List<(string File, string Match)> Stale(IReadOnlyCollection<Hit> hits) =>
        AllowList.Keys.Where(key => !hits.Any(hit => hit.File == key.File && hit.Match == key.Match)).ToList();

    private static string Describe(IEnumerable<Hit> hits) =>
        string.Join("; ", hits.Select(hit => $"{hit.File}:{hit.Line} '{hit.Match}'"));

    private static int LineAt(string text, int index) => text.AsSpan(0, index).Count('\n') + 1;

    private static bool IsBuildOutput(string path)
    {
        var normalized = path.Replace('\\', '/');
        return normalized.Contains("/obj/", StringComparison.Ordinal) || normalized.Contains("/bin/", StringComparison.Ordinal);
    }

    private static string Relative(string root, string path) => Path.GetRelativePath(root, path).Replace('\\', '/');

    private static string RepoRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "pulse.slnx")))
        {
            directory = directory.Parent;
        }

        return directory?.FullName ?? throw new InvalidOperationException("Could not locate pulse.slnx above the test binary.");
    }

    /// <summary>One banned match: the file, its 1-based line, and the matched text.</summary>
    private sealed record Hit(string File, int Line, string Match);
}
