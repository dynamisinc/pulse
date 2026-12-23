namespace Pulse.WebApi.Features.Weather.Read;

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Weather.Contracts;

/// <summary>
/// The pure "what is true now" rules of the Weather Desk site (weather-source story 03, #754; WX-002/003): which forecast is
/// current for a zone, each product's state and supersession, what counts as in force, and the site / widget orderings. No
/// I/O and no clock read: the caller hands in the loaded candidates and the scenario now, so every rule is pinned by plain unit
/// tests. The frontend mirrors these rules (story 03 doc, "Rules the client mirrors").
/// </summary>
/// <remarks>
/// <para>
/// <b>Candidates</b> are the exercise's PUBLISHED weather items in enabled weather outlets whose
/// <c>PublishedScenarioTime</c> is at or before the scenario now (when known). A retracted, draft, scheduled or soft-deleted
/// item is never a candidate: a retracted forecast leaves the previous one current, a retracted superseder un-supersedes its
/// target, and an item published "after now" (a backward jump) is invisible until the clock reaches it again.
/// </para>
/// <para>
/// <b>Everything is read from the kind's participant projection</b>, never the stored payload, so the rules see exactly what a
/// participant sees (supersession is matched by permalink, the only supersession detail a participant has). A projection
/// that does not read as the contract shape (<c>{}</c> from a corrupt row or a throwing descriptor) is dropped: fail closed.
/// </para>
/// <para>
/// <b>Supersession.</b> A product is SUPERSEDED when a NEWER candidate (<see cref="NewestFirst"/>) whose action is
/// <c>update</c>, <c>upgrade</c> or <c>cancel</c> names its permalink in <c>supersedesPermalink</c>; <c>supersededBy</c> is the
/// newest such candidate. Zone, product type and the superseder's own expiry are not compared (decisions D-03-8..10). A chain
/// A ← B ← C leaves A and B superseded and C current. <b>State</b> keeps the story 01 vocabulary and the TS
/// <c>productState</c> rule: <c>cancelled</c> when a candidate <c>cancel</c> names it, otherwise time-based (an item
/// superseded by an update keeps its time-based state; <c>supersededBy</c> is what retires it).
/// </para>
/// <para>
/// <b>In force</b> = not superseded and not itself a <c>cancel</c> notice (a cancel clears the superseded alert and raises
/// none, story 04). The site's current group, the widget counts and <c>top</c>: in force and <c>active</c> or <c>pending</c>
/// (Tom sign-off 2026-12-22: a pending warning already raises the alert bar, so the widget counts it; <c>top</c> ranks an
/// active product above a pending one of the same severity). Everything else is historic.
/// </para>
/// </remarks>
internal static class WeatherSiteResolver
{
    private static readonly JsonSerializerOptions ReadOptions = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// Newest first, with a tie-break that means something and is the same on every provider: publish instant, then the
    /// later-authored item (creation instant), then slug (ordinal string comparison), then id (<see cref="Guid.CompareTo(Guid)"/>,
    /// deterministic in memory; neither an ordinal string comparison of the id nor SQL Server's uniqueidentifier order). The foundation list orders by publish
    /// instant then the database's id order, which differs between SQL Server and the in-memory store, so the final order
    /// is always taken here, in memory.
    /// </summary>
    public static IComparer<WeatherSiteCandidate> NewestFirst { get; } = Comparer<WeatherSiteCandidate>.Create((x, y) =>
    {
        var byPublished = y.Published.CompareTo(x.Published);
        if (byPublished != 0)
        {
            return byPublished;
        }

        var byCreated = y.Item.CreatedScenarioTime.CompareTo(x.Item.CreatedScenarioTime);
        if (byCreated != 0)
        {
            return byCreated;
        }

        var bySlug = string.CompareOrdinal(x.Item.Slug, y.Item.Slug);
        return bySlug != 0 ? bySlug : x.Item.Id.CompareTo(y.Item.Id);
    });

    /// <summary>
    /// The current forecast for <paramref name="zoneSlug"/>: the newest (<see cref="NewestFirst"/>) candidate forecast for that
    /// zone. Never a blend or an interpolation of two forecasts (WX-003).
    /// </summary>
    /// <param name="forecasts">The forecast candidates, any order.</param>
    /// <param name="zoneSlug">The zone.</param>
    /// <returns>The current forecast, or null.</returns>
    public static WeatherForecastCandidate? CurrentForecast(IEnumerable<WeatherForecastCandidate> forecasts, string zoneSlug) =>
        forecasts
            .Where(forecast => string.Equals(forecast.Forecast.ZoneSlug, zoneSlug, StringComparison.Ordinal))
            .OrderBy(forecast => forecast.Source, NewestFirst)
            .FirstOrDefault();

    /// <summary>Stamps every candidate product with its state and supersession (see the class remarks).</summary>
    /// <param name="visible">Every product candidate loaded for the exercise (all zones), each also a possible superseder.</param>
    /// <param name="scenarioNow">The scenario now, or null when unknown.</param>
    /// <returns>The products with their states, in input order.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> ResolveStates(
        IReadOnlyList<WeatherProductCandidate> visible, DateTimeOffset? scenarioNow) =>
        ResolveStates(visible, [], scenarioNow);

    /// <summary>
    /// Stamps every <paramref name="listed"/> product with its state and supersession. A superseder is any candidate (listed
    /// or in <paramref name="supersedersOnly"/>) whose action is <c>update</c>, <c>upgrade</c> or <c>cancel</c>, whose
    /// <c>supersedesPermalink</c> is the product's permalink, AND which is strictly NEWER than the product in
    /// <see cref="NewestFirst"/> order (publish instant, then creation instant, then slug, then id by <see cref="Guid.CompareTo(Guid)"/>).
    /// That order is total over
    /// distinct items, so two items can never retire each other: a cycle, a self-link or a link from an older item to a
    /// newer one retires nothing.
    /// </summary>
    /// <param name="listed">The products that may be shown or counted (all zones).</param>
    /// <param name="supersedersOnly">
    /// Further candidates loaded only because they name a listed product (review M-3); never stamped or returned.
    /// </param>
    /// <param name="scenarioNow">
    /// The scenario now, or null when unknown: the time-based states are then not decided (never against the wall clock,
    /// COR-053; the alert reader's rule), so a product is <c>cancelled</c> or else <c>active</c>.
    /// </param>
    /// <returns>The listed products with their states, in input order.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> ResolveStates(
        IReadOnlyList<WeatherProductCandidate> listed, IReadOnlyList<WeatherProductCandidate> supersedersOnly, DateTimeOffset? scenarioNow)
    {
        ArgumentNullException.ThrowIfNull(listed);
        ArgumentNullException.ThrowIfNull(supersedersOnly);

        var superseders = listed.Concat(supersedersOnly)
            .Where(product => WeatherVocabulary.SupersedingActions.Contains(product.Product.Action, StringComparer.Ordinal)
                && product.Product.SupersedesPermalink is not null)
            .ToLookup(product => product.Product.SupersedesPermalink!, StringComparer.Ordinal);

        return listed.Select(product =>
        {
            var by = superseders[product.Source.Permalink]
                .Where(other => NewestFirst.Compare(other.Source, product.Source) < 0)
                .ToList();
            var cancelled = by.Exists(other => other.Product.Action == WeatherVocabulary.ActionCancel);
            var supersededBy = by.OrderBy(other => other.Source, NewestFirst).FirstOrDefault();
            var state = scenarioNow is { } now
                ? WeatherProductStates.Compute(product.Effective, product.Expires, now, cancelled)
                : cancelled ? WeatherVocabulary.StateCancelled : WeatherVocabulary.StateActive;
            return new WeatherResolvedProduct(product, state, supersededBy);
        }).ToList();
    }

    /// <summary>The products that name <paramref name="zoneSlug"/> in their <c>zoneSlugs</c>.</summary>
    /// <param name="products">The resolved products.</param>
    /// <param name="zoneSlug">The zone.</param>
    /// <returns>The zone's products, in input order.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> ForZone(IEnumerable<WeatherResolvedProduct> products, string zoneSlug) =>
        products.Where(product => product.Candidate.Product.ZoneSlugs.Contains(zoneSlug, StringComparer.Ordinal)).ToList();

    /// <summary>Whether a product is a hazard in force: not superseded and not a <c>cancel</c> notice.</summary>
    /// <param name="product">The resolved product.</param>
    /// <returns>True when it may be current.</returns>
    public static bool IsInForce(WeatherResolvedProduct product)
    {
        ArgumentNullException.ThrowIfNull(product);
        return product.SupersededBy is null && product.Candidate.Product.Action != WeatherVocabulary.ActionCancel;
    }

    /// <summary>
    /// Whether a product belongs to the site's current group, and so counts in the widget summary: in force and <c>active</c>
    /// or <c>pending</c>.
    /// </summary>
    /// <param name="product">The resolved product.</param>
    /// <returns>True for the current group.</returns>
    public static bool IsCurrent(WeatherResolvedProduct product) =>
        IsInForce(product) && product.State is WeatherVocabulary.StateActive or WeatherVocabulary.StatePending;

    /// <summary>
    /// The site order: the current group first (warning, watch, advisory; then newest), then up to
    /// <paramref name="maxHistoric"/> historic products (expired, cancelled, superseded, cancel notices), newest first.
    /// </summary>
    /// <param name="zoneProducts">The zone's resolved products.</param>
    /// <param name="maxHistoric">The cap on historic products.</param>
    /// <returns>The ordered list.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> SiteOrder(IReadOnlyList<WeatherResolvedProduct> zoneProducts, int maxHistoric)
    {
        ArgumentNullException.ThrowIfNull(zoneProducts);

        var current = zoneProducts
            .Where(IsCurrent)
            .OrderBy(product => SeverityRank(product.Candidate.Product.ProductType))
            .ThenBy(product => product.Candidate.Source, NewestFirst);

        var historic = zoneProducts
            .Where(product => !IsCurrent(product))
            .OrderBy(product => product.Candidate.Source, NewestFirst)
            .Take(Math.Max(0, maxHistoric));

        return [.. current, .. historic];
    }

    /// <summary>
    /// The top current product (<see cref="IsCurrent"/>): most severe (warning, watch, advisory), then <c>active</c> before
    /// <c>pending</c>, then newest (<see cref="NewestFirst"/>); or null.
    /// </summary>
    /// <param name="zoneProducts">The zone's resolved products.</param>
    /// <returns>The top product, or null.</returns>
    public static WeatherResolvedProduct? Top(IEnumerable<WeatherResolvedProduct> zoneProducts) =>
        zoneProducts
            .Where(IsCurrent)
            .OrderBy(product => SeverityRank(product.Candidate.Product.ProductType))
            .ThenBy(product => product.State == WeatherVocabulary.StateActive ? 0 : 1)
            .ThenBy(product => product.Candidate.Source, NewestFirst)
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

    /// <summary>Parses an ISO instant as an INSTANT (offsets honoured), never as a string.</summary>
    /// <param name="value">The text.</param>
    /// <param name="instant">The instant.</param>
    /// <returns>Whether it parsed.</returns>
    internal static bool TryInstant(string? value, out DateTimeOffset instant) =>
        DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out instant);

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
}

/// <summary>A published weather item as the site reads it: participant-safe columns, its outlet and the kind's projection.</summary>
/// <param name="Item">The item (participant-safe columns only; see <c>WeatherReadService</c>).</param>
/// <param name="Outlet">Its enabled, in-scope weather outlet.</param>
/// <param name="Permalink">The host-relative permalink.</param>
/// <param name="Published">The scenario-time publish instant.</param>
/// <param name="Payload">The shared participant projection of the stored payload (<c>ParticipantPayloadProjection</c>).</param>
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

/// <summary>A product with its resolved state and supersession.</summary>
/// <param name="Candidate">The product.</param>
/// <param name="State">One of <see cref="WeatherVocabulary.ProductStates"/>.</param>
/// <param name="SupersededBy">The newest candidate update / upgrade / cancel naming it, else null.</param>
internal sealed record WeatherResolvedProduct(WeatherProductCandidate Candidate, string State, WeatherProductCandidate? SupersededBy);
