namespace Pulse.WebApi.Tests.Features.Weather.Timeline;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using FluentAssertions;
using Pulse.WebApi.Features.Weather.Timeline;
using Xunit;

/// <summary>
/// Weather story 05 (#756): the C# half of the timeline DTO parity check. The TS mirror
/// <c>src/frontend/src/features/weather/contract/timeline.ts</c> declares one <c>wireKeys</c> list per record (type-checked
/// against its interface) and names them in <c>WEATHER_TIMELINE_SHAPE_KEYS</c> by C# record name; this test reads those lists
/// and compares them to a REAL serialization of each fully-populated C# record, so a <c>[JsonPropertyName]</c> typo or a field
/// added on one side only fails here. The flag literals are pinned the same way.
/// </summary>
public sealed class WeatherTimelineContractParityTests
{
    private static readonly Lazy<string> TimelineTs = new(() => File.ReadAllText(Path.Combine(
        FindRepositoryRoot(), "src", "frontend", "src", "features", "weather", "contract", "timeline.ts")));

    private static readonly string[] Shapes = [nameof(WeatherTimelineDto), nameof(WeatherTimelineItemDto), nameof(WeatherTimelineSupersededByDto)];

    public static TheoryData<string> ShapeNames() => new(Shapes);

    [Fact]
    public void TheTsShapeMap_NamesExactlyTheCSharpRecords()
    {
        var map = Regex.Match(TimelineTs.Value, @"WEATHER_TIMELINE_SHAPE_KEYS = \{(?<body>[^}]*)\}", RegexOptions.Singleline);
        map.Success.Should().BeTrue();
        Regex.Matches(map.Groups["body"].Value, @"(?<name>\w+):").Select(m => m.Groups["name"].Value)
            .Should().BeEquivalentTo(Shapes);
    }

    [Theory]
    [MemberData(nameof(ShapeNames))]
    public void SerializedKeys_EqualTheTsKeyList(string shape)
    {
        SerializedKeys(Sample(shape)).Should().BeEquivalentTo(TsKeys(shape));
    }

    [Fact]
    public void TheStateRule_IsTheSameOnBothSides_OnlyPublishedRowsCarryAState()
    {
        // The server nulls `state` on any row that is not published (cold review M-1); the TS type documents it and its guard
        // refuses a state on any other status, so a story 12 UI can never show a retracted or scheduled row as in force.
        TimelineTs.Value.Should().Contain("The state is only set for published rows");
        Regex.IsMatch(TimelineTs.Value, @"c\.state === null\s*\|\| \(product && c\.status === 'published' && ")
            .Should().BeTrue("the TS guard rejects a state on a row that is not published");
    }

    [Fact]
    public void TheFlagLiterals_MatchTheTsList()
    {
        var list = Regex.Match(TimelineTs.Value, @"WEATHER_TIMELINE_FLAGS = \[(?<body>[^\]]*)\]");
        Regex.Matches(list.Groups["body"].Value, "'(?<flag>[a-z_]+)'").Select(m => m.Groups["flag"].Value)
            .Should().Equal(WeatherTimelineFlags.Manual, WeatherTimelineFlags.AheadOfClock, WeatherTimelineFlags.DisabledOutlet);
    }

    private static object Sample(string shape) => shape switch
    {
        nameof(WeatherTimelineSupersededByDto) => SupersededBy,
        nameof(WeatherTimelineItemDto) => Item,
        nameof(WeatherTimelineDto) => new WeatherTimelineDto
        {
            NowScenarioTime = "2026-12-02T08:40:00.0000000-06:00",
            NowWallClock = "2026-12-16T15:04:05.0000000+00:00",
            Items = [Item],
            Truncated = false,
        },
        _ => throw new ArgumentOutOfRangeException(nameof(shape), shape, null),
    };

    private static WeatherTimelineSupersededByDto SupersededBy => new() { Id = Guid.NewGuid().ToString(), Action = "upgrade" };

    private static WeatherTimelineItemDto Item => new()
    {
        Id = Guid.NewGuid().ToString(),
        Kind = "weather_product",
        ProductType = "watch",
        Hazard = "tornado",
        Action = "new",
        Zones = ["kestrel-county-north"],
        Headline = "Tornado Watch",
        Status = "published",
        ScenarioTime = "2026-12-02T08:40:00.0000000-06:00",
        State = "active",
        SupersedesContentId = null,
        SupersededBy = SupersededBy,
        LastError = null,
        Flags = ["manual"],
    };

    private static IReadOnlyList<string> SerializedKeys(object value)
    {
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(value, value.GetType()));
        return [.. document.RootElement.EnumerateObject().Select(property => property.Name)];
    }

    private static IReadOnlyList<string> TsKeys(string shape)
    {
        var constant = Regex.Match(TimelineTs.Value, $@"{shape}: (?<constant>\w+)").Groups["constant"].Value;
        constant.Should().NotBeEmpty("{0} is named in WEATHER_TIMELINE_SHAPE_KEYS", shape);
        var list = Regex.Match(
            TimelineTs.Value,
            $@"export const {constant} = wireKeys<{shape}>\(\)\(\[(?<body>[^\]]*)\]\)",
            RegexOptions.Singleline);
        list.Success.Should().BeTrue("{0} is declared with wireKeys<{1}>", constant, shape);
        return [.. Regex.Matches(list.Groups["body"].Value, "'(?<key>[A-Za-z]+)'").Select(m => m.Groups["key"].Value)];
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
