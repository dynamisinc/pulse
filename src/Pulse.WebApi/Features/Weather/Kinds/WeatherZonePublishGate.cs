namespace Pulse.WebApi.Features.Weather.Kinds;

using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;

/// <summary>
/// A weather item can only go out naming LIVE zones (weather-source story 13 cold review H-2, amending story 01's zone rule).
/// The funnel's <c>schedule</c> never re-runs payload validation (and <c>publish</c> re-runs it only AFTER the gates,
/// channels-foundation story 05), so a draft written while its zone existed could otherwise be scheduled or published after
/// the zone was deleted, giving a product in force (and an alert) that no site zone shows. This FC-7 publish gate holds that
/// publish or schedule with a readable reason naming the missing zone(s) (a 409 <c>held</c>, state unchanged); the scheduled
/// runner turns that hold into the item's <c>lastError</c>. The same check runs on <c>restore</c> through the opt-in <see cref="IContentRestoreGate"/>
/// seam, so a retracted product whose zone was deleted stays retracted. Scoped (registered by <c>AddWeather()</c> as both
/// gates; the publish one after <see cref="WeatherWarningIbwPublishGate"/>), stateless; the catalog answers for the resolved
/// exercise only (central filter).
/// </summary>
/// <remarks>
/// <para>
/// <b>Grandfathering.</b> Story 01's "a zone soft-deleted after publish never invalidates the published item" is read as
/// the item STANDING: a revise of a product still in force keeps the slugs it stores
/// (<see cref="WeatherKindSupport.GrandfatheredZoneSlugsAsync"/>). Bringing an item (back) into force is not standing: a
/// never-published draft's publish or schedule, and a retracted item's restore, need live zones, and so does a revise of
/// an expired product.
/// </para>
/// <para>
/// Applies to <c>weather_product</c> and <c>forecast</c>. A payload that does not parse names no zone and is allowed here (a
/// <c>weather_product</c> is held by <see cref="WeatherWarningIbwPublishGate"/>, which fails closed; a forecast that does not
/// project shows nowhere). The item is the funnel's tracked instance and is only read.
/// </para>
/// </remarks>
public sealed class WeatherZonePublishGate : IContentPublishGate, IContentRestoreGate
{
    private readonly IWeatherZoneCatalog _catalog;

    /// <summary>Creates the gate.</summary>
    /// <param name="catalog">The resolved exercise's zone catalog.</param>
    public WeatherZonePublishGate(IWeatherZoneCatalog catalog)
    {
        ArgumentNullException.ThrowIfNull(catalog);
        _catalog = catalog;
    }

    /// <inheritdoc />
    public Task<ContentPublishGateDecision> EvaluateAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default) =>
        EvaluateZonesAsync(item, context, cancellationToken);

    /// <inheritdoc />
    public Task<ContentPublishGateDecision> EvaluateRestoreAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default) =>
        EvaluateZonesAsync(item, context, cancellationToken);

    /// <summary>
    /// The one zone check for publish, schedule and restore: hold when any zone the stored payload names is not live.
    /// </summary>
    private async Task<ContentPublishGateDecision> EvaluateZonesAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(context);

        if (item.ChannelId != ChannelVocabulary.Weather
            || item.Kind is not (ChannelVocabulary.KindWeatherProduct or ChannelVocabulary.KindForecast))
        {
            return ContentPublishGateDecision.Allow();
        }

        var slugs = WeatherKindSupport.StoredZoneSlugs(WeatherKindSupport.TryParseObject(item.PayloadJson));
        if (slugs.Count == 0)
        {
            return ContentPublishGateDecision.Allow();
        }

        var missing = await _catalog.ExistAsync(slugs, cancellationToken);
        if (missing.Count == 0)
        {
            return ContentPublishGateDecision.Allow();
        }

        // Name the zones as staff know them: the (soft-deleted) zone's name when it still resolves, always with its slug.
        var ordered = slugs.Where(missing.Contains).ToList();
        var names = (await _catalog.ResolveAsync(ordered, includeDeleted: true, cancellationToken))
            .ToDictionary(zone => zone.Slug, zone => zone.Name, StringComparer.Ordinal);
        return ContentPublishGateDecision.Hold(Message(item.Kind, context.Action, ordered, names));
    }

    /// <summary>The readable hold reason.</summary>
    /// <param name="kind">The item's kind.</param>
    /// <param name="action">
    /// The funnel action (<see cref="PublishContext.Publish"/>, <see cref="PublishContext.Schedule"/> or
    /// <see cref="PublishContext.Restore"/>).
    /// </param>
    /// <param name="missing">The slugs that are not live zones, in payload order.</param>
    /// <param name="names">The names of those that still resolve (soft-deleted), by slug.</param>
    /// <returns>The message.</returns>
    internal static string Message(
        string kind, string action, IReadOnlyList<string> missing, IReadOnlyDictionary<string, string> names)
    {
        var what = kind == ChannelVocabulary.KindForecast ? "This forecast" : "This weather product";
        var zones = string.Join(", ", missing.Select(slug => names.TryGetValue(slug, out var name) && name != slug
            ? $"{name} ({slug})"
            : slug));
        var verb = action switch
        {
            PublishContext.Schedule => "scheduling",
            PublishContext.Restore => "restoring",
            _ => "publishing",
        };
        return missing.Count == 1
            ? $"{what} names a zone that no longer exists: {zones}. Choose a live zone before {verb} it."
            : $"{what} names zones that no longer exist: {zones}. Choose live zones before {verb} it.";
    }
}
