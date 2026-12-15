namespace Pulse.WebApi.Features.Weather.Read;

using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;

/// <summary>
/// The payload-aware row sources of the Weather Desk read (weather-source story 03, review H-2): which product rows must be
/// loaded so that NOTHING in effect is ever dropped, and which forecast rows belong to one zone, without a shared "newest N"
/// window that other zones or other items can fill.
/// </summary>
/// <remarks>
/// <para>
/// <b>Two halves, one rule.</b> On SQL Server the row's own payload is filtered in SQL (<c>JSON_VALUE</c> through
/// <c>FromSql</c>; EF Core 10's SQL Server provider in this repo exposes no LINQ <c>JSON_VALUE</c> translation over an
/// opaque <c>nvarchar(max)</c> column). The SQL predicate is a SAFE SUPERSET: a row whose JSON or expiry SQL cannot read is
/// kept. The EXACT rule (<see cref="KeepProductRow"/>, <see cref="IsForecastForZone"/>) is then re-applied in memory on every
/// provider, comparing instants as instants (<see cref="DateTimeOffset"/>, offsets honoured), never ISO strings. On any other
/// provider (the in-memory store the local tests use) the source is the unfiltered set and only the exact rule applies, so
/// both providers produce the same rows.
/// </para>
/// <para>
/// <b>Isolation.</b> The raw SQL references only the row's own columns; it is composed by EF as a subquery, so the central
/// exercise + soft-delete filter and every LINQ predicate the caller adds still apply. No scope value appears in the SQL.
/// </para>
/// </remarks>
internal static class WeatherCandidateQueries
{
    /// <summary>Whether the payload predicates run in SQL (SQL Server) rather than only in memory.</summary>
    /// <param name="db">The context.</param>
    /// <returns>True on SQL Server.</returns>
    public static bool UsesSqlJsonFilters(PulseDbContext db)
    {
        ArgumentNullException.ThrowIfNull(db);
        return db.Database.IsSqlServer();
    }

    /// <summary>
    /// The product rows source (step 1 of the bounded load, review M-3): on SQL Server, products whose stored expiry is after
    /// <paramref name="now"/> (in effect or pending) or cannot be read (kept: fail safe). Unbounded by a count on purpose: the
    /// set is exactly what is in force, which may never be dropped.
    /// </summary>
    /// <param name="db">The context.</param>
    /// <param name="now">The scenario now; null loads every product (nothing is time-resolved then).</param>
    /// <returns>The source to compose on.</returns>
    public static IQueryable<ContentItem> ProductSource(PulseDbContext db, DateTimeOffset? now)
    {
        if (now is not { } at || !UsesSqlJsonFilters(db))
        {
            return db.ContentItems;
        }

        // raw-sql-exempt(ExerciseFilteredComposable): composable FromSql over ContentItems only (no LINQ JSON_VALUE in EF Core 10); EF wraps it, so the exercise + soft-delete filter applies; values are parameters (WeatherRawSqlFilterGuardTests).
        return db.ContentItems.FromSql($"""
            SELECT c.* FROM [ContentItems] AS c
            CROSS APPLY (SELECT
                CASE WHEN ISJSON(c.[PayloadJson]) = 1 THEN JSON_VALUE(c.[PayloadJson], '$.expiresScenarioTime') END AS [ExpiresText]) AS p
            WHERE c.[Kind] = N'weather_product'
              AND (TRY_CONVERT(datetimeoffset, p.[ExpiresText]) IS NULL
                   OR TRY_CONVERT(datetimeoffset, p.[ExpiresText]) > {at})
            """);
    }

    /// <summary>
    /// The superseder rows source (step 2 of the bounded load, review M-3): on SQL Server, products whose stored
    /// <c>supersedesPermalink</c> is one of <paramref name="permalinks"/> (the products already loaded), compared binary
    /// (ordinal, as the in-memory rule). The permalinks travel as ONE JSON-array parameter read by <c>OPENJSON</c>, so the
    /// parameter count never grows with the set. No count bound: every superseder of a loaded product is loaded.
    /// </summary>
    /// <param name="db">The context.</param>
    /// <param name="permalinks">The loaded products' permalinks.</param>
    /// <returns>The source to compose on.</returns>
    public static IQueryable<ContentItem> SupersederSource(PulseDbContext db, IReadOnlyCollection<string> permalinks)
    {
        ArgumentNullException.ThrowIfNull(permalinks);
        if (!UsesSqlJsonFilters(db))
        {
            return db.ContentItems;
        }

        var permalinksJson = JsonSerializer.Serialize(permalinks);
        // raw-sql-exempt(ExerciseFilteredComposable): composable FromSql over ContentItems only (no LINQ JSON_VALUE in EF Core 10); EF wraps it, so the exercise + soft-delete filter applies; values are parameters (WeatherRawSqlFilterGuardTests).
        return db.ContentItems.FromSql($"""
            SELECT c.* FROM [ContentItems] AS c
            WHERE c.[Kind] = N'weather_product'
              AND (CASE WHEN ISJSON(c.[PayloadJson]) = 1 THEN JSON_VALUE(c.[PayloadJson], '$.supersedesPermalink') END) COLLATE Latin1_General_100_BIN2
                  IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON({permalinksJson}))
            """);
    }

    /// <summary>
    /// The forecast rows source: on SQL Server, forecasts whose stored <c>zoneSlug</c> is <paramref name="zoneSlug"/>, compared
    /// binary (ordinal, exactly the in-memory rule) so a case variant can never fill the probe and hide the real forecast.
    /// Validation already restricts zone slugs to <c>[a-z0-9-]</c> (zone writes and payloads); the binary comparison makes the
    /// read not depend on it.
    /// </summary>
    /// <param name="db">The context.</param>
    /// <param name="zoneSlug">The zone.</param>
    /// <returns>The source to compose on.</returns>
    public static IQueryable<ContentItem> ForecastSource(PulseDbContext db, string zoneSlug)
    {
        if (!UsesSqlJsonFilters(db))
        {
            return db.ContentItems;
        }

        // raw-sql-exempt(ExerciseFilteredComposable): composable FromSql over ContentItems only (no LINQ JSON_VALUE in EF Core 10); EF wraps it, so the exercise + soft-delete filter applies; values are parameters (WeatherRawSqlFilterGuardTests).
        return db.ContentItems.FromSql($"""
            SELECT c.* FROM [ContentItems] AS c
            WHERE c.[Kind] = N'forecast'
              AND (CASE WHEN ISJSON(c.[PayloadJson]) = 1 THEN JSON_VALUE(c.[PayloadJson], '$.zoneSlug') END) COLLATE Latin1_General_100_BIN2
                  = {zoneSlug} COLLATE Latin1_General_100_BIN2
            """);
    }

    /// <summary>
    /// The EXACT product-row rule: keep a row whose stored expiry is after <paramref name="now"/> (an instant comparison) or
    /// cannot be read. Null <paramref name="now"/> keeps every row. An expired superseder is loaded by step 2 instead.
    /// </summary>
    /// <param name="payloadJson">The stored payload.</param>
    /// <param name="now">The scenario now.</param>
    /// <returns>Whether the row is loaded as a candidate.</returns>
    public static bool KeepProductRow(string payloadJson, DateTimeOffset? now)
    {
        if (now is not { } at || WeatherKindSupport.TryParseObject(payloadJson) is not { } stored)
        {
            return true;
        }

        return !WeatherSiteResolver.TryInstant(Text(stored, "expiresScenarioTime"), out var expires) || expires > at;
    }

    /// <summary>
    /// The EXACT superseder-row rule: the stored action is <c>update</c>, <c>upgrade</c> or <c>cancel</c> and the stored
    /// <c>supersedesPermalink</c> is one of <paramref name="permalinks"/> (ordinal). The resolver then applies the ordering rule.
    /// </summary>
    /// <param name="payloadJson">The stored payload.</param>
    /// <param name="permalinks">The loaded products' permalinks.</param>
    /// <returns>Whether the row may supersede a loaded product.</returns>
    public static bool IsSupersederOf(string payloadJson, IReadOnlySet<string> permalinks)
    {
        ArgumentNullException.ThrowIfNull(permalinks);
        return WeatherKindSupport.TryParseObject(payloadJson) is { } stored
            && Text(stored, "action") is { } action
            && WeatherVocabulary.SupersedingActions.Contains(action, StringComparer.Ordinal)
            && Text(stored, "supersedesPermalink") is { } target
            && permalinks.Contains(target);
    }

    /// <summary>The EXACT forecast-row rule: the stored <c>zoneSlug</c> is <paramref name="zoneSlug"/> (ordinal).</summary>
    /// <param name="payloadJson">The stored payload.</param>
    /// <param name="zoneSlug">The zone.</param>
    /// <returns>Whether the row is this zone's forecast.</returns>
    public static bool IsForecastForZone(string payloadJson, string zoneSlug) =>
        WeatherKindSupport.TryParseObject(payloadJson) is { } stored
        && string.Equals(Text(stored, "zoneSlug"), zoneSlug, StringComparison.Ordinal);

    private static string? Text(JsonObject stored, string key) =>
        stored.TryGetPropertyValue(key, out var node) && node is JsonValue value && value.GetValueKind() == JsonValueKind.String
            ? value.GetValue<string>()
            : null;
}
