namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Primitives;
using Pulse.WebApi.Features.Evaluation;
using Xunit;

/// <summary>
/// Evaluation-timeline story 05, model-only (no host, no SQL): the order and cursor, the query validation (AC-7's 400s and
/// the limit cap), the excerpt sanitization and length cap, and the origin and channel normalisation.
/// </summary>
public sealed class TimelineUnitTests
{
    private static readonly Guid IdA = Guid.Parse("00000000-0000-0000-0000-00000000000a");
    private static readonly Guid IdB = Guid.Parse("00000000-0000-0000-0000-00000000000b");

    // ----- order -----

    [Fact]
    public void Order_IsScenarioDescending_ThenNullWallFirst_ThenWallDescending_ThenIdDescending()
    {
        var keys = new List<TimelineKey>
        {
            new(100, 5, TimelineCursor.RowId("post", IdA)),
            new(200, null, TimelineCursor.RowId("alert_issued", IdA)),
            new(200, 1, TimelineCursor.RowId("post", IdA)),
            new(200, 9, TimelineCursor.RowId("post", IdA)),
            new(200, null, TimelineCursor.RowId("takedown", IdB)),
            new(200, 9, TimelineCursor.RowId("post", IdB)),
        };

        keys.Order(TimelineCursor.NewestFirst).Select(key => (key.ScenarioUtcTicks, key.WallUtcTicks, key.Id)).Should().Equal(
            (200L, (long?)null, TimelineCursor.RowId("takedown", IdB)),
            (200L, (long?)null, TimelineCursor.RowId("alert_issued", IdA)),
            (200L, (long?)9, TimelineCursor.RowId("post", IdB)),
            (200L, (long?)9, TimelineCursor.RowId("post", IdA)),
            (200L, (long?)1, TimelineCursor.RowId("post", IdA)),
            (100L, (long?)5, TimelineCursor.RowId("post", IdA)));
    }

    [Fact]
    public void Position_IgnoresTheId_AndAgreesWithTheFullOrderOtherwise()
    {
        TimelineCursor.ComparePosition(new(200, 9, "post:a"), new(200, 9, "post:b")).Should().Be(0, "only the id differs");
        TimelineCursor.ComparePosition(new(200, null, "x"), new(200, 9, "y")).Should().BeNegative("a null wall clock comes first");
        TimelineCursor.ComparePosition(new(200, 9, "x"), new(200, 1, "y")).Should().BeNegative("wall clock descending");
        TimelineCursor.ComparePosition(new(100, null, "x"), new(200, 1, "y")).Should().BePositive("scenario first");
        new[] { new TimelineKey(100, 1, string.Empty), new TimelineKey(200, 1, string.Empty), new TimelineKey(200, null, string.Empty) }
            .Order(TimelineCursor.NewestPositionFirst).First().Should().Be(new TimelineKey(200, null, string.Empty));
    }

    // ----- cursor -----

    [Fact]
    public void Cursor_RoundTrips_WithAndWithoutAWallClock()
    {
        var withWall = new TimelineKey(DateTimeOffset.UtcNow.UtcTicks, 638_000_000_000_000_000, TimelineCursor.RowId("reply", IdA));
        var withoutWall = new TimelineKey(5, null, TimelineCursor.RowId("alert_expired", IdB));

        TimelineCursor.TryDecode(TimelineCursor.Encode(withWall), out var decoded).Should().BeTrue();
        decoded.Should().Be(withWall);
        TimelineCursor.TryDecode(TimelineCursor.Encode(withoutWall), out decoded).Should().BeTrue();
        decoded.Should().Be(withoutWall);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not a cursor!")]
    [InlineData("v1|1|-|post:00000000-0000-0000-0000-00000000000a")] // not base64url
    public void Cursor_RefusesMalformedText(string cursor)
    {
        TimelineCursor.TryDecode(cursor, out var key).Should().BeFalse();
        key.Should().BeNull();
    }

    [Theory]
    [InlineData("v2|1|-|post:00000000-0000-0000-0000-00000000000a")]
    [InlineData("v1|x|-|post:00000000-0000-0000-0000-00000000000a")]
    [InlineData("v1|1|y|post:00000000-0000-0000-0000-00000000000a")]
    [InlineData("v1|1|-|tweet:00000000-0000-0000-0000-00000000000a")]
    [InlineData("v1|1|-|post:not-a-guid")]
    [InlineData("v1|1|-|post")]
    [InlineData("v1|1|-")]
    [InlineData("v1|99999999999999999999|-|post:00000000-0000-0000-0000-00000000000a")]
    public void Cursor_RefusesAWellEncodedButInvalidKey(string raw)
    {
        var cursor = System.Buffers.Text.Base64Url.EncodeToString(Encoding.UTF8.GetBytes(raw));
        TimelineCursor.TryDecode(cursor, out _).Should().BeFalse(raw);
    }

    [Fact]
    public void Cursor_RefusesAnOversizeValue()
    {
        TimelineCursor.TryDecode(new string('A', TimelineCursor.MaxEncodedLength + 1), out _).Should().BeFalse();
    }

    // ----- query -----

    [Fact]
    public void Query_Defaults_AreTheNewestPageOf200_NoNoise_AllChannelsAndOrigins()
    {
        Parse(new Dictionary<string, StringValues>()).Should().BeEquivalentTo(new
        {
            Before = (TimelineKey?)null,
            Limit = 200,
            From = (DateTimeOffset?)null,
            To = (DateTimeOffset?)null,
            IncludeNoise = false,
            Search = (string?)null,
        });
    }

    [Fact]
    public void Query_ParsesEveryParameter_AndRepeatedChannelAndOrigin()
    {
        var cursor = TimelineCursor.Encode(new TimelineKey(42, null, TimelineCursor.RowId("post", IdA)));
        var query = Parse(new Dictionary<string, StringValues>
        {
            ["before"] = cursor,
            ["limit"] = "500",
            ["from"] = "2033-09-04T13:00:00Z",
            ["to"] = "2033-09-04T09:30:00-04:00",
            ["channel"] = new StringValues(["news", "press"]),
            ["origin"] = new StringValues(["persona", "noise"]),
            ["includeNoise"] = "true",
            ["q"] = "  flood  ",
            ["exerciseId"] = Guid.NewGuid().ToString(), // never read
        });

        query.Before.Should().Be(new TimelineKey(42, null, TimelineCursor.RowId("post", IdA)));
        query.Limit.Should().Be(500);
        query.From.Should().Be(new DateTimeOffset(2033, 9, 4, 13, 0, 0, TimeSpan.Zero));
        query.To.Should().Be(new DateTimeOffset(2033, 9, 4, 13, 30, 0, TimeSpan.Zero));
        query.Channels.Should().BeEquivalentTo(["news", "press"]);
        query.Origins.Should().BeEquivalentTo(["persona", "noise"]);
        query.IncludeNoise.Should().BeTrue();
        query.Search.Should().Be("flood");
        typeof(TimelineQuery).GetProperties().Should().NotContain(
            property => property.Name.Contains("Exercise", StringComparison.OrdinalIgnoreCase), "no exerciseId is accepted (XC-001)");
    }

    [Theory]
    [InlineData("limit", "0")]
    [InlineData("limit", "501")]
    [InlineData("limit", "-5")]
    [InlineData("limit", "1.5")]
    [InlineData("limit", "ten")]
    [InlineData("before", "garbage")]
    [InlineData("before", "")]
    [InlineData("from", "soon")]
    [InlineData("to", "")]
    [InlineData("includeNoise", "yes")]
    [InlineData("channel", "tv")]
    [InlineData("channel", "News")]
    [InlineData("channel", "news,press")]
    [InlineData("channel", "")]
    [InlineData("origin", "controller")]
    [InlineData("origin", "controller-as-persona")]
    [InlineData("origin", "Persona")]
    public void Query_RefusesAnInvalidValue(string name, string value)
    {
        TimelineQuery.TryParse(new QueryCollection(new Dictionary<string, StringValues> { [name] = value }), out var query, out var error)
            .Should().BeFalse($"{name}={value}");
        query.Should().BeNull();
        error.Should().NotBeNullOrWhiteSpace().And.NotContain(value.Length > 2 ? value : "\u0000", "the reason does not echo the value");
    }

    [Fact]
    public void Query_RefusesARepeatedSingleParameter_AFromAfterTo_AndAnOversizeSearch()
    {
        Refused(new() { ["limit"] = new StringValues(["1", "2"]) }).Should().BeTrue();
        Refused(new() { ["from"] = "2033-09-04T14:00:00Z", ["to"] = "2033-09-04T13:00:00Z" }).Should().BeTrue();
        Refused(new() { ["q"] = new string('x', TimelineQuery.MaxSearchLength + 1) }).Should().BeTrue();

        Refused(new() { ["q"] = new string('x', TimelineQuery.MaxSearchLength) }).Should().BeFalse("100 characters is allowed");
        Refused(new() { ["from"] = "2033-09-04T13:00:00Z", ["to"] = "2033-09-04T13:00:00Z" }).Should().BeFalse("bounds are inclusive");
        Parse(new() { ["q"] = "   " }).Search.Should().BeNull("a blank q searches nothing");
    }

    // The noise and origin filters run in SQL (TimelineService.Confine); NoiseAndBackgroundContent_AreHiddenUnlessIncludeNoise
    // and Filters_NarrowByChannelOriginSearchAndInclusiveScenarioBounds cover them end to end.

    [Theory]
    [InlineData("2033-09-04T13:00:00.000Z")]
    [InlineData("2033-09-04T13:00:00Z")]
    [InlineData("2033-09-04T13:00Z")]
    [InlineData("2033-09-04T13:00:00.0000000+00:00")]
    [InlineData("2033-09-04T09:00:00-04:00")]
    [InlineData("2033-09-04T13:00:00")]
    public void Query_FromAcceptsTheIsoShapes_ZAnOffsetOrNoneAsUtc(string value)
    {
        Parse(new() { ["from"] = value }).From.Should().Be(new DateTimeOffset(2033, 9, 4, 13, 0, 0, TimeSpan.Zero), value);
    }

    [Theory]
    [InlineData("09/04/2033 13:00")]
    [InlineData("Sep 4 2033 1pm")]
    [InlineData("2033-09-04")]
    [InlineData("2033-09-04 13:00:00Z")]
    [InlineData(" 2033-09-04T13:00:00Z")]
    public void Query_FromRefusesANonIsoShape_WithAnIsoExample(string value)
    {
        TimelineQuery.TryParse(new QueryCollection(new Dictionary<string, StringValues> { ["from"] = value }), out _, out var error)
            .Should().BeFalse(value);
        error.Should().Contain("ISO 8601").And.Contain("2033-09-04T13:00:00Z");
    }

    // ----- excerpt -----

    [Fact]
    public void Excerpt_StripsTags_DropsControlCharacters_AndCollapsesWhitespace()
    {
        TimelineExcerpt.From("  <b>Flood</b>\twarning<script>alert(1)</script>\r\n\u0007for   <i>Fulton</i>  ").Should().Be(
            "Flood warning for Fulton");
        TimelineExcerpt.From(null).Should().BeEmpty();
        TimelineExcerpt.From("   ").Should().BeEmpty();
        TimelineExcerpt.From("5 < 6 & 7 > 3").Should().Be("5 < 6 & 7 > 3", "plain text is never entity-encoded");
    }

    [Fact]
    public void Excerpt_IsCappedAt500Characters_WithAnEllipsis_NeverSplittingASurrogatePair()
    {
        TimelineExcerpt.From(new string('a', 500)).Should().HaveLength(500).And.NotEndWith("\u2026", "exactly 500 is not cut");

        var cut = TimelineExcerpt.From(new string('a', 2000));
        cut.Should().HaveLength(TimelineExcerpt.MaxLength).And.EndWith("\u2026");

        var emoji = new string('a', 498) + "\U0001F30A" + "tail";
        var safe = TimelineExcerpt.From(emoji);
        safe.Length.Should().BeLessThanOrEqualTo(TimelineExcerpt.MaxLength);
        char.IsHighSurrogate(safe[^2]).Should().BeFalse("the cut never leaves half a surrogate pair");
    }

    // ----- vocabulary -----

    [Theory]
    [InlineData("participant", "participant")]
    [InlineData("controller-as-persona", "persona")]
    [InlineData("controller", "persona")]
    [InlineData("inject", "inject")]
    [InlineData("engine", "engine")]
    [InlineData("noise", "noise")]
    [InlineData("something-new", "engine")]
    [InlineData(null, "engine")]
    public void Origins_NormaliseToTheFiveWireValues(string? stored, string expected)
    {
        TimelineVocabulary.NormalizeOrigin(stored).Should().Be(expected);
    }

    [Theory]
    [InlineData("social", "social")]
    [InlineData("news", "news")]
    [InlineData("press", "press")]
    [InlineData("weather", "weather")]
    [InlineData("system", "system")]
    [InlineData("portal", "system")]
    [InlineData(null, "system")]
    public void Channels_NormaliseToTheFiveWireValues(string? stored, string expected)
    {
        TimelineVocabulary.NormalizeChannel(stored).Should().Be(expected);
    }

    private static TimelineQuery Parse(Dictionary<string, StringValues> values)
    {
        TimelineQuery.TryParse(new QueryCollection(values), out var query, out var error).Should().BeTrue(error);
        return query ?? throw new InvalidOperationException(error);
    }

    private static bool Refused(Dictionary<string, StringValues> values) =>
        !TimelineQuery.TryParse(new QueryCollection(values), out _, out _);
}
