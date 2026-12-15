namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Linq;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Read;
using Xunit;

/// <summary>
/// Weather story 03 (#754): keeps the <c>raw-sql-exempt(ExerciseFilteredComposable)</c> justification of the three
/// inventoried <c>FromSql</c> sites in <see cref="WeatherCandidateQueries"/> TRUE. Each query is built on a SQL Server
/// configured <see cref="PulseDbContext"/> with no connection (nothing is opened; runs on every machine, no Docker), and
/// its <c>ToQueryString()</c> must show that EF composed the raw SQL as a subquery under the central exercise and
/// soft-delete filter, and that the zone, the permalinks and the scenario now are parameters, never literals. A change that
/// breaks composability, drops the filter or inlines a value fails the build.
/// </summary>
public sealed class WeatherRawSqlFilterGuardTests
{
    private const string ZoneSentinel = "zone-sentinel-7f3a";
    private const string PermalinkSentinel = "/weather/weather-desk/permalink-sentinel-9c1e";

    private static readonly DateTimeOffset NowSentinel = new(2026, 12, 2, 14, 37, 11, TimeSpan.FromHours(-6));

    [Fact]
    public void TheProductsInForceQuery_KeepsTheCentralFilter_AndParameterizesNow()
    {
        using var db = SqlServerContext();

        var sql = Compose(WeatherCandidateQueries.ProductSource(db, NowSentinel)).ToQueryString();

        AssertCentralFilter(sql);
        Body(sql).Should().NotMatchRegex(
            @"\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4}|\d{1,2}:\d{2}:\d{2}",
            "the scenario now is a parameter, never an inlined date literal in any format");
        Body(sql).Should().Contain("JSON_VALUE", "this is the raw-SQL source, not the plain DbSet");
    }

    [Fact]
    public void TheSupersedersQuery_KeepsTheCentralFilter_AndParameterizesThePermalinks()
    {
        using var db = SqlServerContext();

        var sql = Compose(WeatherCandidateQueries.SupersederSource(db, [PermalinkSentinel])).ToQueryString();

        AssertCentralFilter(sql);
        Body(sql).Should().NotContain("permalink-sentinel", "the permalinks travel as one JSON parameter");
        Body(sql).Should().Contain("OPENJSON");
    }

    [Fact]
    public void TheZoneForecastsQuery_KeepsTheCentralFilter_AndParameterizesTheZone()
    {
        using var db = SqlServerContext();

        var sql = Compose(WeatherCandidateQueries.ForecastSource(db, ZoneSentinel)).ToQueryString();

        AssertCentralFilter(sql);
        Body(sql).Should().NotContain(ZoneSentinel, "the zone slug is a parameter, never an inlined literal");
        Body(sql).Should().Contain("JSON_VALUE");
    }

    private static void AssertCentralFilter(string sql)
    {
        var body = Body(sql);
        sql.Should().MatchRegex(@"(?m)^DECLARE @", "the values must be parameters, so ToQueryString declares them");
        body.Should().MatchRegex(
            @"\[ExerciseId\] = @\w*ef_filter\w*",
            "EF must wrap the raw SQL as a subquery under the central exercise filter (COR-001); SQL: {0}",
            sql);
        body.Should().Contain("[DeletedAt] IS NULL", "the central soft-delete filter applies to the content row; SQL: {0}", sql);
        body.Should().MatchRegex(@"FROM \(\s*SELECT c\.\* FROM \[ContentItems\] AS c", "the raw SQL is composed as a subquery");
    }

    /// <summary>The statement without its leading <c>DECLARE</c> lines (where parameter VALUES are printed).</summary>
    private static string Body(string sql) =>
        string.Join('\n', sql.Split('\n').SkipWhile(line => line.StartsWith("DECLARE", StringComparison.Ordinal)));

    /// <summary>The service's own composition shape: published weather rows, newest first.</summary>
    private static IQueryable<ContentItem> Compose(IQueryable<ContentItem> source) =>
        source.AsNoTracking()
            .Where(item => item.ChannelId == ChannelVocabulary.Weather && item.Status == ChannelVocabulary.StatusPublished)
            .OrderByDescending(item => item.PublishedScenarioTime);

    private static PulseDbContext SqlServerContext() =>
        new(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer("Server=model-only;Database=none;").Options,
            new ExerciseContext { CurrentExerciseId = Guid.NewGuid() });
}
