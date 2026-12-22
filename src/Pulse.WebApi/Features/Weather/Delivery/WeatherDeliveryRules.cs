namespace Pulse.WebApi.Features.Weather.Delivery;

using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// The pure delivery rules of a weather product (weather-source story 04, #755), shared by the publish-time planner
/// (<see cref="WeatherDeliveryPlanner"/>) and the lifecycle observer (<see cref="WeatherPublishedObserver"/>), so the
/// alert a product raises at issuance and the alert the lifecycle keeps or replaces are decided by the same code. No I/O
/// and no clock read: the caller hands in the scenario now (COR-053).
/// </summary>
public static class WeatherDeliveryRules
{
    /// <summary>
    /// Whether the product asks for an alert at all: never for a <c>cancel</c> (a cancel clears its target's alert and
    /// raises none, D-03-1); always for any other <c>warning</c> (forced on, D4-010; the write path already rejects
    /// <c>false</c>, this re-asserts it for a stored row); otherwise its <c>delivery.raiseAlert</c> (default true).
    /// </summary>
    /// <param name="product">The stored product.</param>
    /// <returns>True when the product raises an alert.</returns>
    public static bool RequestsAlert(WeatherProductPayload product)
    {
        ArgumentNullException.ThrowIfNull(product);
        if (product.Action == WeatherVocabulary.ActionCancel)
        {
            return false;
        }

        return product.ProductType == WeatherVocabulary.ProductWarning || product.Delivery.RaiseAlert;
    }

    /// <summary>
    /// Whether the product has already expired at <paramref name="scenarioNow"/> (the stale-on-jump guard): its
    /// <c>expiresScenarioTime</c> is at or before now. Unknown now = not stale (never decided against the wall clock).
    /// </summary>
    /// <param name="product">The stored product.</param>
    /// <param name="scenarioNow">The exercise's scenario now, or null when unknown.</param>
    /// <returns>True when the product is stale.</returns>
    public static bool IsStale(WeatherProductPayload product, DateTimeOffset? scenarioNow)
    {
        ArgumentNullException.ThrowIfNull(product);
        return scenarioNow is { } now && WeatherSiteResolver.TryInstant(product.ExpiresScenarioTime, out var expires) && expires <= now;
    }

    /// <summary>
    /// The alert a product should have, ignoring supersession (the observer adds that): its severity from
    /// <see cref="WeatherAlertSeverityMap"/> and its expiry; null when it requests none or is stale. The headline is
    /// deliberately not part of it: it is always the item's <c>Headline</c>, verbatim.
    /// </summary>
    /// <param name="product">The stored product.</param>
    /// <param name="scenarioNow">The scenario now, or null when unknown.</param>
    /// <returns>The desired alert, or null.</returns>
    public static WeatherDesiredAlert? DesiredAlert(WeatherProductPayload product, DateTimeOffset? scenarioNow)
    {
        ArgumentNullException.ThrowIfNull(product);
        if (!RequestsAlert(product) || IsStale(product, scenarioNow))
        {
            return null;
        }

        return new WeatherDesiredAlert(
            WeatherAlertSeverityMap.For(product.ProductType, product.Hazard), product.ExpiresScenarioTime);
    }

    /// <summary>
    /// The <c>@WeatherDesk</c> post text (D4-011 #10): the stored <c>delivery.post.text</c> when the editor set one, else the
    /// item's headline VERBATIM. The stored text was cleaned and bounded (≤ 280 code points) by the write path.
    /// </summary>
    /// <param name="product">The stored product.</param>
    /// <param name="headline">The item's headline.</param>
    /// <returns>The post text.</returns>
    public static string PostText(WeatherProductPayload product, string headline)
    {
        ArgumentNullException.ThrowIfNull(product);
        var text = product.Delivery.Post.Text;
        return string.IsNullOrWhiteSpace(text) ? headline : text;
    }
}

/// <summary>The alert a product should carry.</summary>
/// <param name="Severity">The severity (<see cref="WeatherAlertSeverityMap"/>).</param>
/// <param name="ExpiresScenarioTime">The product's <c>expiresScenarioTime</c>, as stored.</param>
public sealed record WeatherDesiredAlert(string Severity, string ExpiresScenarioTime);
