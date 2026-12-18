namespace Pulse.WebApi.Features.Weather.Seed;

using System.Text.Json.Nodes;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;

/// <summary>
/// The scripted storm (weather-source story 15, #766; the E6 §3 narrative): partly cloudy at StartEx, a Severe Thunderstorm
/// Watch at scenario hour 2 (in force to hour 6), upgraded to a Warning at hour 3 (in force for an hour from when it is
/// scheduled). Pure: builds the three funnel write requests; the
/// <see cref="WeatherSampleSeedService"/> creates and schedules them. Every name and string is fictional (WX-001): the zone is
/// the exercise's own, the default zone is the fixtures' "Kestrel County", and there is no agency name, office code, county
/// code or absolute URL anywhere. A watch or warning body is the narrative only (plus the warning's HAZARD and IMPACT lines),
/// as in the contract fixtures: the product page (story 07's <c>ProductText</c>) builds the <c>...headline...</c> line, the
/// PRECAUTIONARY/PREPAREDNESS section from the stored actions, and the <c>&amp;&amp;</c> and <c>$$</c> terminators itself.
/// </summary>
internal static class WeatherSampleScript
{
    /// <summary>The idempotency namespace on <c>ContentItem.ExternalSource</c> (never <c>cadence</c>, the Cadence seam's).</summary>
    public const string ExternalSource = "pulse-sample";

    /// <summary>The StartEx forecast's <c>ExternalRef</c>.</summary>
    public const string ForecastRef = "scripted-storm/forecast";

    /// <summary>The watch's <c>ExternalRef</c>.</summary>
    public const string WatchRef = "scripted-storm/watch";

    /// <summary>The warning's <c>ExternalRef</c>.</summary>
    public const string WarningRef = "scripted-storm/warning";

    /// <summary>The default zone's slug when the exercise has none.</summary>
    public const string DefaultZoneSlug = "kestrel-county";

    /// <summary>The default zone's name.</summary>
    public const string DefaultZoneName = "Kestrel County";

    /// <summary>The default zone's kind.</summary>
    public const string DefaultZoneKind = "county";

    /// <summary>The storm's hazard (story 01 vocabulary).</summary>
    public const string Hazard = "severe_thunderstorm";

    /// <summary>When the watch is scheduled, after the start.</summary>
    public static readonly TimeSpan WatchAt = TimeSpan.FromHours(2);

    /// <summary>When the warning is scheduled, after the start.</summary>
    public static readonly TimeSpan WarningAt = TimeSpan.FromHours(3);

    /// <summary>How long the watch runs (until StartEx + 6h) unless the warning retires it first.</summary>
    public static readonly TimeSpan WatchValidity = TimeSpan.FromHours(4);

    /// <summary>How long the warning runs.</summary>
    public static readonly TimeSpan WarningValidity = TimeSpan.FromHours(1);

    /// <summary>The StartEx forecast (partly cloudy), for <paramref name="zoneSlug"/>.</summary>
    /// <param name="outletId">The weather outlet.</param>
    /// <param name="zoneSlug">The zone slug.</param>
    /// <param name="zoneName">The zone's display name.</param>
    /// <param name="start">StartEx, in scenario time.</param>
    /// <returns>The write request.</returns>
    public static ContentWriteRequest Forecast(Guid outletId, string zoneSlug, string zoneName, DateTimeOffset start)
    {
        var payload = new ForecastPayload
        {
            ZoneSlug = zoneSlug,
            Current = new ForecastCurrent
            {
                TempF = 82,
                Condition = "Partly Cloudy",
                ConditionCode = "partly_cloudy",
                WindMph = 8,
                WindDir = "S",
                HumidityPct = 64,
                ObservedScenarioTime = ContentProjector.Iso(start),
            },
            Periods =
            [
                new ForecastPeriod
                {
                    Label = "Today",
                    TempF = 88,
                    Condition = "Partly Cloudy",
                    ConditionCode = "partly_cloudy",
                    PrecipPct = 30,
                    WindText = "S 5 to 10 mph",
                    Detail = "Partly cloudy, hot and humid. Thunderstorms may develop late in the day.",
                },
                new ForecastPeriod
                {
                    Label = "Tonight",
                    TempF = 68,
                    Condition = "Thunderstorms Likely",
                    ConditionCode = "thunderstorms",
                    PrecipPct = 70,
                    WindText = "SW 10 to 15 mph",
                    Detail = "Thunderstorms likely this evening. Some storms could be severe, with damaging wind gusts and hail.",
                },
                new ForecastPeriod
                {
                    Label = "Tomorrow",
                    HiF = 81,
                    LoF = 63,
                    Condition = "Mostly Sunny",
                    ConditionCode = "clear",
                    PrecipPct = 10,
                    WindText = "NW 10 mph",
                    Detail = "Mostly sunny, cooler and less humid behind the front.",
                },
            ],
            Discussion = "A cold front approaches from the west. Heat and humidity ahead of it will fuel thunderstorms this "
                + "afternoon and evening, and a few may become severe.",
            UncertaintyNote = "Storm timing could shift by an hour or two, depending on how fast the front moves.",
        };

        return Request(
            ChannelVocabulary.KindForecast,
            outletId,
            $"Forecast for {zoneName}",
            "Partly cloudy and warm to start. Thunderstorms are expected to develop later in the day ahead of a cold front.",
            payload,
            ForecastRef);
    }

    /// <summary>The Severe Thunderstorm Watch, effective at StartEx + 2h.</summary>
    /// <param name="outletId">The weather outlet.</param>
    /// <param name="zoneSlug">The zone slug.</param>
    /// <param name="zoneName">The zone's display name.</param>
    /// <param name="start">StartEx, in scenario time.</param>
    /// <returns>The write request.</returns>
    public static ContentWriteRequest Watch(Guid outletId, string zoneSlug, string zoneName, DateTimeOffset start)
    {
        var effective = start + WatchAt;
        var payload = new WeatherProductPayload
        {
            ProductType = WeatherVocabulary.ProductWatch,
            Hazard = Hazard,
            Action = WeatherVocabulary.ActionNew,
            ZoneSlugs = [zoneSlug],
            EffectiveScenarioTime = ContentProjector.Iso(effective),
            ExpiresScenarioTime = ContentProjector.Iso(effective + WatchValidity),
            Actions =
            [
                "Review your plans and stay tuned for later statements.",
                "Be ready to move indoors quickly if a warning is issued.",
            ],
            Delivery = DeliveryDefaults(),
        };

        return Request(
            ChannelVocabulary.KindWeatherProduct,
            outletId,
            $"Severe Thunderstorm Watch for {zoneName}",
            $"Conditions are favorable for severe thunderstorms in and close to {zoneName}. Storms may produce damaging "
                + "wind gusts and large hail.",
            payload,
            WatchRef);
    }

    /// <summary>
    /// The upgrade to a Severe Thunderstorm Warning, superseding <paramref name="watchId"/>, with its IBW block. It is effective
    /// from <paramref name="effective"/>, the instant it is scheduled for (StartEx + 3h in the script, or one hour after a watch
    /// the planner moved later), and expires <see cref="WarningValidity"/> after it, so it is always in force when it goes out
    /// (Gate 2 CR-1: a warning that expired before it published would retire the watch and raise nothing). Its imagery slot is
    /// left empty for the planner (no stock radar image exists to attach).
    /// </summary>
    /// <param name="outletId">The weather outlet.</param>
    /// <param name="zoneSlug">The zone slug.</param>
    /// <param name="zoneName">The zone's display name.</param>
    /// <param name="effective">When it takes effect, which is when it is scheduled, in scenario time.</param>
    /// <param name="watchId">The scheduled (or published) watch it upgrades.</param>
    /// <returns>The write request.</returns>
    public static ContentWriteRequest Warning(Guid outletId, string zoneSlug, string zoneName, DateTimeOffset effective, Guid watchId)
    {
        var payload = new WeatherProductPayload
        {
            ProductType = WeatherVocabulary.ProductWarning,
            Hazard = Hazard,
            Action = WeatherVocabulary.ActionUpgrade,
            SupersedesContentId = watchId,
            ZoneSlugs = [zoneSlug],
            EffectiveScenarioTime = ContentProjector.Iso(effective),
            ExpiresScenarioTime = ContentProjector.Iso(effective + WarningValidity),
            Ibw = new WeatherIbw
            {
                What = "Damaging wind gusts to 60 mph and quarter size hail.",
                Where = $"{zoneName}.",
                When = "For the next hour.",
                Impacts = "Hail damage to vehicles is expected. Expect wind damage to roofs, siding and trees.",
            },
            Actions =
            [
                "Move to an interior room on the lowest floor of a building.",
                "Stay away from windows.",
            ],
            Delivery = DeliveryDefaults(), // a warning's alert is forced on (story 04); this block already asks for it
        };

        var json = WeatherKindSupport.ToJsonObject(payload);
        json.Remove("supersedesPermalink"); // server-derived during validation; never sent

        return Request(
            ChannelVocabulary.KindWeatherProduct,
            outletId,
            $"Severe Thunderstorm Warning for {zoneName}",
            $"A severe thunderstorm was located near the western edge of {zoneName}, moving east at 35 mph.\n\n"
                + "HAZARD...60 mph wind gusts and quarter size hail.\n\n"
                + "IMPACT...Hail damage to vehicles is expected. Expect wind damage to roofs, siding and trees.",
            json,
            WarningRef);
    }

    /// <summary>
    /// Story 04 / Q2's delivery defaults for a watch or warning: raise the alert, and post from <c>@WeatherDesk</c> with the
    /// headline verbatim (text null).
    /// </summary>
    /// <returns>The delivery block.</returns>
    public static WeatherDelivery DeliveryDefaults() => new()
    {
        RaiseAlert = true,
        Post = new WeatherDeliveryPost { Enabled = true, Text = null },
    };

    private static ContentWriteRequest Request<T>(
        string kind, Guid outletId, string headline, string body, T payload, string externalRef) =>
        Request(kind, outletId, headline, body, WeatherKindSupport.ToJsonObject(payload), externalRef);

    private static ContentWriteRequest Request(
        string kind, Guid outletId, string headline, string body, JsonObject payload, string externalRef) =>
        new()
        {
            Kind = kind,
            OutletId = outletId.ToString(),
            Headline = headline,
            BodyHtml = body,
            Payload = payload,
            ExternalSource = ExternalSource,
            ExternalRef = externalRef,
        };
}
