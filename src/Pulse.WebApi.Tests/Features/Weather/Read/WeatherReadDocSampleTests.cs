namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Contracts;
using Xunit;

/// <summary>
/// Weather story 03 (#754), cold-review Low 3: the JSON samples in the story doc (<c>&lt;!-- sample:site --&gt;</c> and
/// <c>&lt;!-- sample:summary --&gt;</c>) have exactly the shape the service really serializes: the same keys in the same
/// order at every level, and the same JSON value kinds. Values are illustrative; the shape is pinned.
/// </summary>
public sealed class WeatherReadDocSampleTests : IDisposable
{
    private const string Desk = "/weather/weather-desk/";

    private readonly WeatherReadHarness _harness = new();

    public void Dispose() => _harness.Dispose();

    [Fact]
    public async Task TheStoryDocSamples_HaveTheRealSerializedShape()
    {
        var t0 = WeatherReadRows.T0;
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 60, "Storms after 3 PM."), "am-forecast", t0.AddHours(-1));
        _harness.AddItem(
            exercise, ChannelVocabulary.KindWeatherProduct, WeatherReadRows.Product("watch", ["north"], t0.AddHours(-1), t0.AddHours(5)), "ts-watch", t0.AddHours(-1));
        _harness.AddItem(
            exercise,
            ChannelVocabulary.KindWeatherProduct,
            WeatherReadRows.Product("warning", ["north"], t0.AddMinutes(-10), t0.AddHours(1), "upgrade", Desk + "ts-watch"),
            "ts-warning",
            t0.AddMinutes(-10),
            headline: "Tornado Warning for North");

        var site = WeatherReadRows.Wire((await _harness.Service(exercise, t0).GetSiteAsync("north")).Value!);
        var summary = WeatherReadRows.Wire((await _harness.Service(exercise, t0).GetSummaryAsync("north")).Value!);

        AssertSameShape(DocSample("site"), site, "site");
        AssertSameShape(DocSample("summary"), summary, "summary");
    }

    private static void AssertSameShape(string documented, string actual, string name)
    {
        using var doc = JsonDocument.Parse(documented);
        using var real = JsonDocument.Parse(actual);
        var differences = new System.Collections.Generic.List<string>();
        Compare(doc.RootElement, real.RootElement, "$", differences);
        differences.Should().BeEmpty("the story doc's {0} sample must have the real serialized shape; real JSON: {1}", name, actual);
    }

    private static void Compare(JsonElement doc, JsonElement real, string path, System.Collections.Generic.List<string> differences)
    {
        var docKind = doc.ValueKind is JsonValueKind.True or JsonValueKind.False ? JsonValueKind.True : doc.ValueKind;
        var realKind = real.ValueKind is JsonValueKind.True or JsonValueKind.False ? JsonValueKind.True : real.ValueKind;
        if (docKind != realKind)
        {
            differences.Add($"{path}: documented {doc.ValueKind}, real {real.ValueKind}");
            return;
        }

        if (doc.ValueKind == JsonValueKind.Object)
        {
            var docKeys = doc.EnumerateObject().Select(p => p.Name).ToList();
            var realKeys = real.EnumerateObject().Select(p => p.Name).ToList();
            if (!docKeys.SequenceEqual(realKeys, StringComparer.Ordinal))
            {
                differences.Add($"{path}: documented keys [{string.Join(", ", docKeys)}], real [{string.Join(", ", realKeys)}]");
                return;
            }

            foreach (var key in docKeys)
            {
                Compare(doc.GetProperty(key), real.GetProperty(key), $"{path}.{key}", differences);
            }
        }
        else if (doc.ValueKind == JsonValueKind.Array && doc.GetArrayLength() > 0 && real.GetArrayLength() > 0)
        {
            var count = Math.Min(doc.GetArrayLength(), real.GetArrayLength());
            for (var i = 0; i < count; i++)
            {
                Compare(doc[i], real[i], $"{path}[{i}]", differences);
            }
        }
    }

    private static string DocSample(string name)
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "pulse.slnx")))
        {
            directory = directory.Parent;
        }

        directory.Should().NotBeNull("the repository root holds pulse.slnx");
        var text = File.ReadAllText(Path.Combine(directory!.FullName, "docs", "features", "weather-source", "03-weather-site-read-api.md"));
        var match = Regex.Match(text, $@"<!-- sample:{name} -->\s*```json\s*(?<json>.*?)```", RegexOptions.Singleline | RegexOptions.CultureInvariant);
        match.Success.Should().BeTrue("the story doc carries a `<!-- sample:{0} -->` json block", name);
        return match.Groups["json"].Value;
    }
}
