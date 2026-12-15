namespace Pulse.WebApi.Features.Weather.Read;

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Weather.Contracts;

/// <summary>
/// The pure "what is true now" rules of the Weather Desk site (weather-source story 03, #754; WX-002/003): which forecast is
/// current for a zone, each product's state and the site / widget orderings. No I/O and no clock read: the caller hands in
/// the already-filtered candidates and the scenario now, so every rule is pinned by plain unit tests.
/// </summary>
/// <remarks>
/// <para>
/// <b>Candidates</b> are the exercise's PUBLISHED weather items in enabled weather outlets whose
/// <c>PublishedScenarioTime</c> is at or before the scenario now (when it is known), newest first. A retracted, draft,
/// scheduled or soft-deleted item is never a candidate, so a retracted forecast simply leaves the previous one current, and an
/// item published "after now" (a backward jump) is invisible until the clock reaches it again.
/// </para>
/// <para>
/// <b>Everything is read from the kind's participant projection</b> (<c>ProjectPayload</c>), never the stored payload: the
/// state rules see exactly what a participant sees, which keeps them identical to the TS <c>productState</c>
/// (cancellation is matched by permalink, the only supersession detail a participant has). A projection that does not read
/// as the contract shape (an empty object from a corrupt row) is dropped: fail closed, never a half-rendered item.
/// </para>
/// </remarks>
internal static class WeatherSiteResolver
{
    private static readonly JsonSerializerOptions ReadOptions = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// The current forecast for <paramref name="zoneSlug"/>: the newest candidate forecast for that zone. Never a blend or an
    /// interpolation of two forecasts (WX-003).
    /// </summary>
    /// <param name="newestFirst">The forecast candidates, newest first.</param>
    /// <param name="zoneSlug">The zone.</param>
    /// <returns>The current forecast, or null.</returns>
    public static WeatherForecastCandidate? CurrentForecast(IEnumerable<WeatherForecastCandidate> newestFirst, string zoneSlug) =>
        newestFirst.FirstOrDefault(forecast => string.Equals(forecast.Forecast.ZoneSlug, zoneSlug, StringComparison.Ordinal));

    /// <summary>
    /// Stamps every visible product with its state (the story 01 table, <see cref="WeatherProductStates.Compute"/>). A product
    /// is cancelled when another VISIBLE product with action <c>cancel</c> names its permalink as <c>supersedesPermalink</c>,
    /// whatever zone either names (the TS <c>isCancelledBy</c> rule).
    /// </summary>
    /// <param name="visible">Every product candidate of the exercise (all zones).</param>
    /// <param name="scenarioNow">
    /// The scenario now, or null when unknown: the time-based states are then not decided (never against the wall clock,
    /// COR-053; the alert reader's rule), so a product is <c>cancelled</c> or else <c>active</c>.
    /// </param>
    /// <returns>The products with their states, in input order.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> ResolveStates(
        IReadOnlyList<WeatherProductCandidate> visible, DateTimeOffset? scenarioNow)
    {
        ArgumentNullException.ThrowIfNull(visible);

        var cancelledPermalinks = visible
            .Where(product => product.Product.Action == WeatherVocabulary.ActionCancel
                && product.Product.SupersedesPermalink is not null
                && !string.Equals(product.Product.SupersedesPermalink, product.Source.Permalink, StringComparison.Ordinal))
            .Select(product => product.Product.SupersedesPermalink!)
            .ToHashSet(StringComparer.Ordinal);

        return visible.Select(product =>
        {
            var cancelled = cancelledPermalinks.Contains(product.Source.Permalink);
            var state = scenarioNow is { } now
                ? WeatherProductStates.Compute(product.Effective, product.Expires, now, cancelled)
                : cancelled ? WeatherVocabulary.StateCancelled : WeatherVocabulary.StateActive;
            return new WeatherResolvedProduct(product, state);
        }).ToList();
    }

    /// <summary>The products that name <paramref name="zoneSlug"/> in their <c>zoneSlugs</c>.</summary>
    /// <param name="products">The resolved products.</param>
    /// <param name="zoneSlug">The zone.</param>
    /// <returns>The zone's products, in input order.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> ForZone(IEnumerable<WeatherResolvedProduct> products, string zoneSlug) =>
        products.Where(product => product.Candidate.Product.ZoneSlugs.Contains(zoneSlug, StringComparer.Ordinal)).ToList();

    /// <summary>
    /// The site order: active and pending first (warning, watch, advisory; then newest), then up to
    /// <paramref name="maxHistoric"/> expired or cancelled products, newest first.
    /// </summary>
    /// <param name="zoneProducts">The zone's resolved products.</param>
    /// <param name="maxHistoric">The cap on expired + cancelled products.</param>
    /// <returns>The ordered list.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> SiteOrder(IReadOnlyList<WeatherResolvedProduct> zoneProducts, int maxHistoric)
    {
        ArgumentNullException.ThrowIfNull(zoneProducts);

        var current = zoneProducts
            .Where(product => product.State is WeatherVocabulary.StateActive or WeatherVocabulary.StatePending)
            .OrderBy(product => SeverityRank(product.Candidate.Product.ProductType))
            .ThenByDescending(product => product.Candidate.Source.Published)
            .ThenBy(product => product.Candidate.Source.Item.Id);

        var historic = zoneProducts
            .Where(product => product.State is WeatherVocabulary.StateExpired or WeatherVocabulary.StateCancelled)
            .OrderByDescending(product => product.Candidate.Source.Published)
            .ThenBy(product => product.Candidate.Source.Item.Id)
            .Take(Math.Max(0, maxHistoric));

        return [.. current, .. historic];
    }

    /// <summary>The highest-severity ACTIVE product (warning, watch, advisory; then newest), or null.</summary>
    /// <param name="zoneProducts">The zone's resolved products.</param>
    /// <returns>The top product, or null.</returns>
    public static WeatherResolvedProduct? Top(IEnumerable<WeatherResolvedProduct> zoneProducts) =>
        zoneProducts
            .Where(product => product.State == WeatherVocabulary.StateActive)
            .OrderBy(product => SeverityRank(product.Candidate.Product.ProductType))
            .ThenByDescending(product => product.Candidate.Source.Published)
            .ThenBy(product => product.Candidate.Source.Item.Id)
            .FirstOrDefault();

    /// <summary>The severity order of the product types: warning, then watch, then advisory.</summary>
    /// <param name="productType">The product type literal.</param>
    /// <returns>A lower number for a more severe product.</returns>
    public static int SeverityRank(string productType) => productType switch
    {
        WeatherVocabulary.ProductWarning => 0,
        WeatherVocabulary.ProductWatch => 1,
        WeatherVocabulary.ProductAdvisory => 2,
        _ => 3,
    };

    /// <summary>Reads a product candidate from its projection, or null when it does not read as the contract shape.</summary>
    /// <param name="source">The projected item.</param>
    /// <returns>The candidate, or null (dropped: fail closed).</returns>
    public static WeatherProductCandidate? ReadProduct(WeatherSiteCandidate source)
    {
        ArgumentNullException.ThrowIfNull(source);

        var product = Deserialize<WeatherProductProjection>(source.Payload);
        if (product is null
            || product.ZoneSlugs is null
            || !TryInstant(product.EffectiveScenarioTime, out var effective)
            || !TryInstant(product.ExpiresScenarioTime, out var expires))
        {
            return null;
        }

        return new WeatherProductCandidate(source, product, effective, expires);
    }

    /// <summary>Reads a forecast candidate from its projection, or null when it does not read as the contract shape.</summary>
    /// <param name="source">The projected item.</param>
    /// <returns>The candidate, or null (dropped: fail closed).</returns>
    public static WeatherForecastCandidate? ReadForecast(WeatherSiteCandidate source)
    {
        ArgumentNullException.ThrowIfNull(source);

        var forecast = Deserialize<ForecastPayload>(source.Payload);
        return forecast is null || forecast.Current is null || forecast.Periods is null
            ? null
            : new WeatherForecastCandidate(source, forecast);
    }

    private static T? Deserialize<T>(JsonObject payload)
        where T : class
    {
        if (payload.Count == 0)
        {
            return null;
        }

        try
        {
            return payload.Deserialize<T>(ReadOptions);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static bool TryInstant(string? value, out DateTimeOffset instant) =>
        DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out instant);
}

/// <summary>A published weather item as the site reads it: participant-safe columns, its outlet and the kind's projection.</summary>
/// <param name="Item">The item (participant-safe columns only; see <c>WeatherReadService</c>).</param>
/// <param name="Outlet">Its enabled, in-scope weather outlet.</param>
/// <param name="Permalink">The host-relative permalink.</param>
/// <param name="Published">The scenario-time publish instant.</param>
/// <param name="Payload">The kind's <c>ProjectPayload</c> of the stored payload.</param>
internal sealed record WeatherSiteCandidate(ContentItem Item, Outlet Outlet, string Permalink, DateTimeOffset Published, JsonObject Payload);

/// <summary>A forecast candidate and its typed projection.</summary>
/// <param name="Source">The item.</param>
/// <param name="Forecast">The projected forecast.</param>
internal sealed record WeatherForecastCandidate(WeatherSiteCandidate Source, ForecastPayload Forecast);

/// <summary>A product candidate, its typed projection and its parsed window.</summary>
/// <param name="Source">The item.</param>
/// <param name="Product">The projected product.</param>
/// <param name="Effective">The effective scenario instant.</param>
/// <param name="Expires">The expiry scenario instant.</param>
internal sealed record WeatherProductCandidate(
    WeatherSiteCandidate Source, WeatherProductProjection Product, DateTimeOffset Effective, DateTimeOffset Expires);

/// <summary>A product with its resolved state.</summary>
/// <param name="Candidate">The product.</param>
/// <param name="State">One of <see cref="WeatherVocabulary.ProductStates"/>.</param>
internal sealed record WeatherResolvedProduct(WeatherProductCandidate Candidate, string State);
