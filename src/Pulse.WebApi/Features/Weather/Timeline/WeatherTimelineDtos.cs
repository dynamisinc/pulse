namespace Pulse.WebApi.Features.Weather.Timeline;

using System.Text.Json.Serialization;

// Wire shapes for GET /api/weather/timeline and POST /api/weather/products/{id}/issue-update (weather-source story 05, #756;
// WX-002/003/012). STAFF shapes only: the routes sit behind the staff filters, so content status, the stored supersession id,
// the scheduled-publish error and the wall-clock "now" may appear. Explicit camelCase [JsonPropertyName] on every property so
// the wire is fixed whatever the serializer options; every nullable key is always written (null when absent). The TS twin is
// src/frontend/src/features/weather/contract/timeline.ts, pinned key-for-key by WeatherTimelineContractParityTests.

/// <summary>
/// <c>GET /api/weather/timeline?zone=&amp;from=&amp;to=</c>: the exercise's weather items (products and forecasts, any status but
/// soft-deleted) in scenario-time order, with the scenario "now" marker and its staff-only wall-clock pair.
/// </summary>
public sealed record WeatherTimelineDto
{
    /// <summary>
    /// The scenario instant the timeline was resolved at (COR-053), or null when the exercise has no known scenario time
    /// (clock never started and no stored instant): then no item is flagged <c>ahead_of_clock</c> and product states are not
    /// time-resolved (story 03, D-03-3). Never the wall clock.
    /// </summary>
    [JsonPropertyName("nowScenarioTime")]
    public required string? NowScenarioTime { get; init; }

    /// <summary>The server wall clock at the same read (staff-only; the scenario/wall pair a Cadence console shows).</summary>
    [JsonPropertyName("nowWallClock")]
    public required string NowWallClock { get; init; }

    /// <summary>The items, ordered by <see cref="WeatherTimelineItemDto.ScenarioTime"/> (untimed drafts last).</summary>
    [JsonPropertyName("items")]
    public required IReadOnlyList<WeatherTimelineItemDto> Items { get; init; }

    /// <summary>
    /// True when the exercise holds more than <see cref="WeatherTimelineService.MaxItems"/> weather items and the OLDEST-created
    /// ones were left out (the read is bounded). False in any realistic exercise.
    /// </summary>
    [JsonPropertyName("truncated")]
    public required bool Truncated { get; init; }
}

/// <summary>One weather <c>ContentItem</c> on the staff timeline.</summary>
public sealed record WeatherTimelineItemDto
{
    /// <summary>The content item id (what the staff editors and the issue-update helper take).</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary><c>weather_product</c> or <c>forecast</c>.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The product type (<c>watch</c> / <c>warning</c> / <c>advisory</c>); null for a forecast or an unreadable payload.</summary>
    [JsonPropertyName("productType")]
    public required string? ProductType { get; init; }

    /// <summary>The product hazard; null for a forecast or an unreadable payload.</summary>
    [JsonPropertyName("hazard")]
    public required string? Hazard { get; init; }

    /// <summary>The product action (<c>new</c> / <c>update</c> / <c>upgrade</c> / <c>cancel</c>); null for a forecast.</summary>
    [JsonPropertyName("action")]
    public required string? Action { get; init; }

    /// <summary>The zone slugs the item names: a product's <c>zoneSlugs</c>, a forecast's one <c>zoneSlug</c>; empty when unreadable.</summary>
    [JsonPropertyName("zones")]
    public required IReadOnlyList<string> Zones { get; init; }

    /// <summary>The headline, the stored string verbatim (D4-010).</summary>
    [JsonPropertyName("headline")]
    public required string Headline { get; init; }

    /// <summary>The content status: <c>draft</c> / <c>scheduled</c> / <c>published</c> / <c>retracted</c>.</summary>
    [JsonPropertyName("status")]
    public required string Status { get; init; }

    /// <summary>
    /// The scenario instant that applies: the publish instant once published (or retracted), else the scheduled instant;
    /// null for a draft that has neither.
    /// </summary>
    [JsonPropertyName("scenarioTime")]
    public required string? ScenarioTime { get; init; }

    /// <summary>
    /// A product's state at scenario now (<c>pending</c> / <c>active</c> / <c>expired</c> / <c>cancelled</c>). The state is only
    /// set for published rows: null for a forecast and for a draft, scheduled or retracted product.
    /// </summary>
    [JsonPropertyName("state")]
    public required string? State { get; init; }

    /// <summary>The product this one supersedes (its stored <c>supersedesContentId</c>), else null.</summary>
    [JsonPropertyName("supersedesContentId")]
    public required string? SupersedesContentId { get; init; }

    /// <summary>The newest published, in-time product that supersedes this one (story 03's rule), else null.</summary>
    [JsonPropertyName("supersededBy")]
    public required WeatherTimelineSupersededByDto? SupersededBy { get; init; }

    /// <summary>Why the last scheduled publish was refused (F05), else null.</summary>
    [JsonPropertyName("lastError")]
    public required string? LastError { get; init; }

    /// <summary>
    /// Markers, each a lowercase literal: <c>manual</c> (published ad hoc, not by its schedule or an inject),
    /// <c>ahead_of_clock</c> (published after scenario now, after a backward jump, so the site leaves it out) and
    /// <c>disabled_outlet</c> (its outlet is disabled, so the site does not show it and it retires nothing).
    /// </summary>
    [JsonPropertyName("flags")]
    public required IReadOnlyList<string> Flags { get; init; }
}

/// <summary>The superseder of a timeline product.</summary>
public sealed record WeatherTimelineSupersededByDto
{
    /// <summary>The superseding item's content id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>Its action: <c>update</c>, <c>upgrade</c> or <c>cancel</c>.</summary>
    [JsonPropertyName("action")]
    public required string Action { get; init; }
}

/// <summary>
/// The body of <c>POST /api/weather/products/{id}/issue-update</c>. Nullable so a missing field is a validation 400, never a
/// deserialization failure. It carries no exercise and no acting human: both come from the staff session.
/// </summary>
public sealed record WeatherIssueUpdateRequest
{
    /// <summary><c>update</c>, <c>upgrade</c> or <c>cancel</c>.</summary>
    [JsonPropertyName("action")]
    public string? Action { get; init; }
}

/// <summary>The timeline flag literals.</summary>
public static class WeatherTimelineFlags
{
    /// <summary>Published ad hoc (publish now), not by its schedule (F05 runner) or an inject fire.</summary>
    public const string Manual = "manual";

    /// <summary>Published after scenario now (a backward jump): the site excludes it until the clock reaches it again.</summary>
    public const string AheadOfClock = "ahead_of_clock";

    /// <summary>In a disabled outlet: the site does not read it, so it is not shown there and supersedes nothing (Gate 1 M-3).</summary>
    public const string DisabledOutlet = "disabled_outlet";
}
