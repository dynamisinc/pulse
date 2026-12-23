namespace Pulse.WebApi.Features.Weather.Read;

using System.Text.Json.Serialization;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Zones;

// Wire shapes for GET /api/weather/site and GET /api/weather/summary (weather-source story 03, #754; WX-001/002/003/004/021).
// PARTICIPANT shapes (XC-002): explicit camelCase [JsonPropertyName] on every property so the wire is fixed whatever the
// serializer options; every nullable key is always written (null when absent) so the TS guards can treat a missing key as out
// of shape. Every instant is a scenario-time ISO string (COR-053); nothing here carries an origin, an acting human, a wall
// clock, a content status other than "published", or a weather `delivery` block. The key lists are pinned in
// features/weather/contract/weatherContract.json ("siteShapes") by WeatherSiteContractParityTests.

/// <summary>
/// <c>GET /api/weather/site?zone=</c>: the Weather Desk home resolved at the exercise's scenario now for one zone: the zone,
/// every zone (for the selector), the current conditions and forecast, and the zone's products with their state.
/// </summary>
public sealed record WeatherSiteDto
{
    /// <summary>The selected zone (the default zone when <c>?zone=</c> is omitted); one of <see cref="Zones"/>.</summary>
    [JsonPropertyName("zone")]
    public required WeatherZoneDto Zone { get; init; }

    /// <summary>Every live zone of the exercise, in display order, exactly one flagged <c>isDefault</c>.</summary>
    [JsonPropertyName("zones")]
    public required IReadOnlyList<WeatherZoneDto> Zones { get; init; }

    /// <summary>
    /// The scenario instant the view was resolved at (COR-053), or null when the exercise has no known scenario time yet
    /// (clock never started and no stored instant): then nothing is excluded as "after now" and product states are not
    /// time-resolved (see <see cref="WeatherSiteResolver"/>).
    /// </summary>
    [JsonPropertyName("nowScenarioTime")]
    public required string? NowScenarioTime { get; init; }

    /// <summary>The current forecast's current-conditions block, or null when the zone has no current forecast.</summary>
    [JsonPropertyName("conditions")]
    public required ForecastCurrent? Conditions { get; init; }

    /// <summary>The zone's current forecast, or null when none is published at <see cref="NowScenarioTime"/>.</summary>
    [JsonPropertyName("forecast")]
    public required WeatherSiteForecastDto? Forecast { get; init; }

    /// <summary>
    /// The zone's products: the current group first (in force, active or pending; warning, watch, advisory; then newest), then
    /// up to <see cref="WeatherReadService.MaxHistoricProducts"/> historic ones (expired, cancelled, superseded, cancel
    /// notices), newest first.
    /// </summary>
    [JsonPropertyName("products")]
    public required IReadOnlyList<WeatherSiteProductDto> Products { get; init; }
}

/// <summary>The zone's current forecast as the site renders it (WX-001/003): one published <c>forecast</c> item, never a blend.</summary>
public sealed record WeatherSiteForecastDto
{
    /// <summary>The forecast item's scenario-time publish instant ("Issued ...").</summary>
    [JsonPropertyName("issuedScenarioTime")]
    public required string IssuedScenarioTime { get; init; }

    /// <summary>The periods, in authored order (the kind's projection).</summary>
    [JsonPropertyName("periods")]
    public required IReadOnlyList<ForecastPeriod> Periods { get; init; }

    /// <summary>The forecaster's discussion, or null.</summary>
    [JsonPropertyName("discussion")]
    public required string? Discussion { get; init; }

    /// <summary>The uncertainty note, or null.</summary>
    [JsonPropertyName("uncertaintyNote")]
    public required string? UncertaintyNote { get; init; }

    /// <summary>The forecast item's host-relative permalink (where earlier forecasts also stay readable).</summary>
    [JsonPropertyName("permalink")]
    public required string Permalink { get; init; }
}

/// <summary>
/// One product on the site: the foundation list row (its <c>payload</c> is the kind's participant projection), the
/// server-computed state and, when a later published update / upgrade / cancel retires it, that superseder.
/// </summary>
public sealed record WeatherSiteProductDto
{
    /// <summary>
    /// The foundation list row (<see cref="ChannelContentSummaryDto"/>, built by <c>ParticipantContentProjector</c>); its
    /// <c>payload</c> carries the <see cref="WeatherProductProjection"/> keys.
    /// </summary>
    [JsonPropertyName("summary")]
    public required ChannelContentSummaryDto Summary { get; init; }

    /// <summary>
    /// One of <see cref="WeatherVocabulary.ProductStates"/> at the exercise's scenario now: <c>cancelled</c> when a published
    /// <c>cancel</c> names this product, otherwise time-based (the TS <c>productState</c> rule).
    /// </summary>
    [JsonPropertyName("state")]
    public required string State { get; init; }

    /// <summary>
    /// The newest PUBLISHED, in-scope update / upgrade / cancel naming this product, or null. A non-null value is sticky: the
    /// product is no longer in force whatever its time-based state (never counted, never current).
    /// </summary>
    [JsonPropertyName("supersededBy")]
    public required WeatherSupersededByDto? SupersededBy { get; init; }
}

/// <summary>The product that superseded a site product: its permalink and its action.</summary>
public sealed record WeatherSupersededByDto
{
    /// <summary>The superseding product's host-relative permalink.</summary>
    [JsonPropertyName("permalink")]
    public required string Permalink { get; init; }

    /// <summary><c>update</c>, <c>upgrade</c> or <c>cancel</c>.</summary>
    [JsonPropertyName("action")]
    public required string Action { get; init; }
}

/// <summary><c>GET /api/weather/summary?zone=</c>: the portal widget's data (WX-021, D4-010).</summary>
public sealed record WeatherSummaryDto
{
    /// <summary>The zone (the default zone when <c>?zone=</c> is omitted).</summary>
    [JsonPropertyName("zone")]
    public required WeatherSummaryZoneDto Zone { get; init; }

    /// <summary>The current forecast's current-conditions block, or null when the zone has no current forecast.</summary>
    [JsonPropertyName("conditions")]
    public required ForecastCurrent? Conditions { get; init; }

    /// <summary>
    /// How many in-force <c>warning</c> products, <c>active</c> or <c>pending</c>, name the zone (never a superseded one or a
    /// cancel notice). The wire name keeps "active": a pending warning is already on the alert bar (Tom sign-off 2026-12-22).
    /// </summary>
    [JsonPropertyName("activeWarningCount")]
    public required int ActiveWarningCount { get; init; }

    /// <summary>How many in-force products (any type), <c>active</c> or <c>pending</c>, name the zone.</summary>
    [JsonPropertyName("activeAlertCount")]
    public required int ActiveAlertCount { get; init; }

    /// <summary>
    /// The top in-force product for the zone, <c>active</c> or <c>pending</c>: most severe (warning, watch, advisory), then
    /// active before pending, then newest; or null.
    /// </summary>
    [JsonPropertyName("top")]
    public required WeatherSummaryTopDto? Top { get; init; }
}

/// <summary>The widget's zone: <c>{ slug, name }</c>.</summary>
public sealed record WeatherSummaryZoneDto
{
    /// <summary>The zone slug.</summary>
    [JsonPropertyName("slug")]
    public required string Slug { get; init; }

    /// <summary>The zone display name.</summary>
    [JsonPropertyName("name")]
    public required string Name { get; init; }
}

/// <summary>The widget's warning tile: the stored headline VERBATIM (D4-010), its permalink and product type.</summary>
public sealed record WeatherSummaryTopDto
{
    /// <summary>The product's stored headline, never transformed.</summary>
    [JsonPropertyName("headline")]
    public required string Headline { get; init; }

    /// <summary>The product's host-relative permalink.</summary>
    [JsonPropertyName("permalink")]
    public required string Permalink { get; init; }

    /// <summary>The product type (<see cref="WeatherVocabulary.ProductTypes"/>).</summary>
    [JsonPropertyName("productType")]
    public required string ProductType { get; init; }

    /// <summary>
    /// The product's state at scenario now: <c>active</c>, or <c>pending</c> (in force, effective later), so the tile can use the
    /// site's pending wording. Additive (weather-source story 10, #761).
    /// </summary>
    [JsonPropertyName("state")]
    public required string State { get; init; }
}
