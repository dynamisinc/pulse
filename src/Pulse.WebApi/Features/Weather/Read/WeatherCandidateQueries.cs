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
    /// The product rows source: on SQL Server, products whose stored expiry is after <paramref name="now"/> (in effect or
    /// pending), is unreadable, or whose action supersedes another product (every update / upgrade / cancel). Unbounded on
    /// purpose: the set is exactly what may never be dropped (plus the superseders that retire it).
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

        return db.ContentItems.FromSql($"""
            SELECT c.* FROM [ContentItems] AS c
            CROSS APPLY (SELECT
                CASE WHEN ISJSON(c.[PayloadJson]) = 1 THEN JSON_VALUE(c.[PayloadJson], '$.expiresScenarioTime') END AS [ExpiresText],
                CASE WHEN ISJSON(c.[PayloadJson]) = 1 THEN JSON_VALUE(c.[PayloadJson], '$.action') END AS [ProductAction]) AS p
            WHERE c.[Kind] = N'weather_product'
              AND (TRY_CONVERT(datetimeoffset, p.[ExpiresText]) IS NULL
                   OR TRY_CONVERT(datetimeoffset, p.[ExpiresText]) > {at}
                   OR p.[ProductAction] IN (N'update', N'upgrade', N'cancel'))
            """);
    }

    /// <summary>The forecast rows source: on SQL Server, forecasts whose stored <c>zoneSlug</c> is <paramref name="zoneSlug"/>.</summary>
    /// <param name="db">The context.</param>
    /// <param name="zoneSlug">The zone.</param>
    /// <returns>The source to compose on.</returns>
    public static IQueryable<ContentItem> ForecastSource(PulseDbContext db, string zoneSlug)
    {
        if (!UsesSqlJsonFilters(db))
        {
            return db.ContentItems;
        }

        return db.ContentItems.FromSql($"""
            SELECT c.* FROM [ContentItems] AS c
            WHERE c.[Kind] = N'forecast'
              AND (CASE WHEN ISJSON(c.[PayloadJson]) = 1 THEN JSON_VALUE(c.[PayloadJson], '$.zoneSlug') END) = {zoneSlug}
            """);
    }

    /// <summary>
    /// The EXACT product-row rule: keep a row whose stored expiry is after <paramref name="now"/> (an instant comparison) or
    /// cannot be read, or whose action is a superseding one. Null <paramref name="now"/> keeps every row.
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

        if (Text(stored, "action") is { } action && WeatherVocabulary.SupersedingActions.Contains(action, StringComparer.Ordinal))
        {
            return true;
        }

        return !WeatherSiteResolver.TryInstant(Text(stored, "expiresScenarioTime"), out var expires) || expires > at;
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
