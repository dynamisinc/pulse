namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Zones;
using Xunit;

/// <summary>
/// Weather story 03 (#754): the C# half of the site-DTO parity check. The <c>siteShapes</c> section of the shared golden file
/// <c>src/frontend/src/features/weather/contract/weatherContract.json</c> pins the key set of every <c>/api/weather/site</c>
/// and <c>/api/weather/summary</c> DTO; the TS mirror (<c>site.ts</c>) asserts the same section. Key sets are read off a REAL
/// serialization of a fully-populated instance, so a <c>[JsonPropertyName]</c> typo or a new property fails here.
/// </summary>
public sealed class WeatherSiteContractParityTests
{
    private static readonly Lazy<JsonObject> Golden = new(() =>
        (JsonNode.Parse(File.ReadAllText(Path.Combine(
            FindRepositoryRoot(), "src", "frontend", "src", "features", "weather", "contract", "weatherContract.json")))
            ?? throw new InvalidOperationException("weatherContract.json is empty.")).AsObject());

    private static readonly IReadOnlyDictionary<string, object> Samples = BuildSamples();

    public static TheoryData<string> ShapeNames()
    {
        var data = new TheoryData<string>();
        foreach (var name in Samples.Keys)
        {
            data.Add(name);
        }

        return data;
    }

    [Fact]
    public void Samples_CoverExactlyTheGoldenSiteShapes()
    {
        Samples.Keys.Should().BeEquivalentTo(GoldenShapeNames());
    }

    [Theory]
    [MemberData(nameof(ShapeNames))]
    public void SerializedKeys_EqualTheGoldenKeySet(string shape)
    {
        SerializedKeys(Samples[shape]).Should().BeEquivalentTo(GoldenStrings(Golden.Value["siteShapes"]![shape]));
    }

    [Theory]
    [MemberData(nameof(ShapeNames))]
    public void SiteShapes_CarryNoStaffOnlyOrWallClockKey(string shape)
    {
        var excluded = GoldenStrings(Golden.Value["siteExcludedKeys"]);

        DeepKeys(JsonSerializer.SerializeToElement(Samples[shape], Samples[shape].GetType()))
            .Should().NotIntersectWith(excluded, "{0} is participant-visible (XC-002, COR-053)", shape);
    }

    [Fact]
    public void TheSiteExcludedKeys_IncludeEveryParticipantExcludedKey()
    {
        GoldenStrings(Golden.Value["siteExcludedKeys"]).Should().Contain(
            GoldenStrings(Golden.Value["participantExcludedKeys"]),
            "the site shapes inherit story 01's staff-only payload keys");
    }

    [Fact]
    public void TheGoldenNullableKeys_AreExactlyTheNullableProperties()
    {
        var nullability = new System.Reflection.NullabilityInfoContext();
        var actual = Samples
            .SelectMany(sample => sample.Value.GetType().GetProperties()
                .Where(p => p.GetCustomAttributes(typeof(System.Text.Json.Serialization.JsonPropertyNameAttribute), false).Length > 0)
                .Where(p => nullability.Create(p).ReadState == System.Reflection.NullabilityState.Nullable)
                .Select(p => $"{sample.Key}.{((System.Text.Json.Serialization.JsonPropertyNameAttribute)p.GetCustomAttributes(typeof(System.Text.Json.Serialization.JsonPropertyNameAttribute), false)[0]).Name}"))
            .ToList();

        actual.Should().BeEquivalentTo(
            GoldenStrings(Golden.Value["siteShapes"]!["$nullable"]),
            "the TS mirror types exactly these keys as `| null` (nowScenarioTime is null only without a known scenario time)");
    }

    private static string[] GoldenShapeNames() =>
        [.. Golden.Value["siteShapes"]!.AsObject().Select(p => p.Key).Where(key => !key.StartsWith('$'))];

    private static string[] GoldenStrings(JsonNode? node) => [.. node!.AsArray().Select(n => n!.GetValue<string>())];

    private static List<string> SerializedKeys(object value)
    {
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(value, value.GetType()));
        return [.. document.RootElement.EnumerateObject().Select(p => p.Name)];
    }

    private static HashSet<string> DeepKeys(JsonElement element)
    {
        var keys = new HashSet<string>(StringComparer.Ordinal);
        Walk(element);
        return keys;

        void Walk(JsonElement node)
        {
            if (node.ValueKind == JsonValueKind.Object)
            {
                foreach (var property in node.EnumerateObject())
                {
                    keys.Add(property.Name);
                    Walk(property.Value);
                }
            }
            else if (node.ValueKind == JsonValueKind.Array)
            {
                foreach (var child in node.EnumerateArray())
                {
                    Walk(child);
                }
            }
        }
    }

    /// <summary>One fully-populated instance per pinned site shape, keyed by the golden-file name.</summary>
    private static Dictionary<string, object> BuildSamples()
    {
        var zone = new WeatherZoneDto { Slug = "z", Name = "Z", Kind = "county", IsDefault = true };
        var current = new ForecastCurrent
        {
            TempF = 68, Condition = "c", ConditionCode = "clear", WindMph = 1, WindDir = "S", HumidityPct = 50,
            ObservedScenarioTime = "2026-12-02T10:55:00Z",
        };
        var period = new ForecastPeriod
        {
            Label = "l", TempF = 1, Condition = "c", ConditionCode = "clear", PrecipPct = 0, WindText = "w", Detail = "d",
        };
        var forecast = new WeatherSiteForecastDto
        {
            IssuedScenarioTime = "2026-12-02T10:00:00.0000000+00:00", Periods = [period], Discussion = "d", UncertaintyNote = "u",
            Permalink = "/weather/weather-desk/f",
        };
        var product = new WeatherSiteProductDto
        {
            Summary = new ChannelContentSummaryDto
            {
                Id = Guid.NewGuid().ToString(), ChannelId = "weather", Kind = "weather_product",
                Outlet = new OutletRefDto { Id = Guid.NewGuid().ToString(), ChannelId = "weather", Slug = "weather-desk", Name = "n", SkinKey = "s" },
                Slug = "p", Permalink = "/weather/weather-desk/p", Headline = "h", PublishedScenarioTime = "2026-12-02T10:00:00.0000000+00:00",
            },
            State = "active",
            SupersededBy = new WeatherSupersededByDto { Permalink = "/weather/weather-desk/q", Action = "upgrade" },
        };
        var top = new WeatherSummaryTopDto { Headline = "h", Permalink = "/weather/weather-desk/p", ProductType = "warning", State = "active" };
        var summaryZone = new WeatherSummaryZoneDto { Slug = "z", Name = "Z" };

        return new Dictionary<string, object>
        {
            ["WeatherSiteDto"] = new WeatherSiteDto
            {
                Zone = zone, Zones = [zone], NowScenarioTime = "2026-12-02T14:00:00.0000000+00:00", Conditions = current,
                Forecast = forecast, Products = [product],
            },
            ["WeatherSiteForecastDto"] = forecast,
            ["WeatherSiteProductDto"] = product,
            ["WeatherSupersededByDto"] = product.SupersededBy!,
            ["WeatherZoneDto"] = zone,
            ["WeatherSummaryDto"] = new WeatherSummaryDto
            {
                Zone = summaryZone, Conditions = current, ActiveWarningCount = 1, ActiveAlertCount = 2, Top = top,
            },
            ["WeatherSummaryZoneDto"] = summaryZone,
            ["WeatherSummaryTopDto"] = top,
        };
    }

    private static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "pulse.slnx")))
        {
            directory = directory.Parent;
        }

        return directory?.FullName ?? throw new InvalidOperationException("Could not locate pulse.slnx above the test binary.");
    }
}
