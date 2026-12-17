namespace Pulse.WebApi.Features.Weather.Zones;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// The zone delete guard's rule (weather-source story 13 review C-1, cold review H-1/H-2): which <c>weather_product</c>s still
/// USE a zone, so deleting it would leave a product that is, or can become, in force with no live zone. Deliberately more
/// conservative than the site's "current" rule (<see cref="WeatherSiteResolver.IsCurrent"/>).
/// </summary>
/// <remarks>
/// <para>
/// <b>The rule.</b> A <c>weather_product</c> (never a forecast) of the resolved exercise uses a zone when ALL hold: its stored
/// <c>zoneSlugs</c> names the slug (ordinal); its status is <c>draft</c>, <c>scheduled</c> or <c>published</c> (so not
/// retracted; soft-deleted rows are dropped by the central filter); and its stored expiry is after scenario now or cannot be
/// read (with no known now, every such product counts). Publish time is NOT compared, so a product published "after now"
/// by a backward time jump (whose alert the converger keeps, D-03-4) still counts. Supersession, cancellation, outlet
/// enablement and the effective time are NOT considered: a superseded or cancelled product can come back into force when
/// its superseder is retracted, and a disabled outlet can be re-enabled.
/// </para>
/// <para>
/// <b>Not the only line of defence.</b> The rule decides deletes; the alert bar's own backstop is the converger (fresh review
/// C-1): a product that names no live zone carries no alert. So what this rule cannot see (an expired product un-expired by
/// a backward jump after its zone was deleted, or a publish committing between this read and the delete's save) does not
/// put a warning on the bar that the site cannot show.
/// </para>
/// <para>
/// <b>Bounded.</b> ONE query, over the same expiry source as the site (<see cref="WeatherCandidateQueries.ProductSource"/>:
/// on SQL Server a <c>JSON_VALUE</c> safe superset of "not expired"), composed under the central exercise + soft-delete
/// filter, selecting four columns. The exact expiry rule (<see cref="WeatherCandidateQueries.KeepProductRow"/>) and the
/// zone match are then applied in memory. A row whose payload does not parse names no zone and never blocks.
/// </para>
/// </remarks>
internal static class WeatherZoneUsage
{
    private static readonly string[] UsingStatuses =
        [ChannelVocabulary.StatusDraft, ChannelVocabulary.StatusScheduled, ChannelVocabulary.StatusPublished];

    /// <summary>
    /// The products that still use <paramref name="zoneSlug"/>, in a stable order: published first, then scheduled, then
    /// drafts; within each, most severe first (warning, watch, advisory), then headline.
    /// </summary>
    /// <param name="db">The request's exercise-scoped context.</param>
    /// <param name="zoneSlug">The zone slug.</param>
    /// <param name="now">The site's scenario now, or null when unknown.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The products using the zone.</returns>
    public static async Task<IReadOnlyList<WeatherZoneUser>> ProductsUsingAsync(
        PulseDbContext db, string zoneSlug, DateTimeOffset? now, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(zoneSlug);

        var rows = await WeatherCandidateQueries.ProductSource(db, now)
            .AsNoTracking()
            .Where(item => item.ChannelId == ChannelVocabulary.Weather
                && item.Kind == ChannelVocabulary.KindWeatherProduct
                && UsingStatuses.Contains(item.Status))
            .Select(item => new { item.Id, item.Headline, item.Status, item.PayloadJson })
            .ToListAsync(cancellationToken);

        return rows
            .Where(row => WeatherCandidateQueries.KeepProductRow(row.PayloadJson, now))
            .Select(row => (Row: row, Stored: WeatherKindSupport.TryParseObject(row.PayloadJson)))
            .Where(pair => pair.Stored is not null
                && WeatherKindSupport.StoredZoneSlugs(pair.Stored).Contains(zoneSlug))
            .Select(pair => new WeatherZoneUser(
                pair.Row.Id,
                pair.Row.Headline,
                pair.Row.Status,
                Text(pair.Stored!, "productType"),
                WeatherSiteResolver.TryInstant(Text(pair.Stored!, "expiresScenarioTime"), out var expires) ? expires : null))
            .OrderBy(user => StatusRank(user.Status))
            .ThenBy(user => WeatherSiteResolver.SeverityRank(user.ProductType ?? string.Empty))
            .ThenBy(user => user.Headline, StringComparer.Ordinal)
            .ToList();
    }

    private static string? Text(System.Text.Json.Nodes.JsonObject stored, string key) =>
        stored.TryGetPropertyValue(key, out var node) && node is System.Text.Json.Nodes.JsonValue value
            && value.TryGetValue<string>(out var text) ? text : null;

    /// <summary>Published first, then scheduled, then drafts.</summary>
    private static int StatusRank(string status) => status switch
    {
        ChannelVocabulary.StatusPublished => 0,
        ChannelVocabulary.StatusScheduled => 1,
        _ => 2,
    };
}

/// <summary>A product that still uses a zone, as the delete refusal and the usage read name it.</summary>
/// <param name="Id">The content item id.</param>
/// <param name="Headline">The product's headline.</param>
/// <param name="Status">Its status: <c>draft</c>, <c>scheduled</c> or <c>published</c>.</param>
/// <param name="ProductType">The stored <c>productType</c> (<see cref="WeatherVocabulary.ProductTypes"/>), when readable.</param>
/// <param name="Expires">The stored expiry, when it reads.</param>
internal sealed record WeatherZoneUser(Guid Id, string Headline, string Status, string? ProductType, DateTimeOffset? Expires);
