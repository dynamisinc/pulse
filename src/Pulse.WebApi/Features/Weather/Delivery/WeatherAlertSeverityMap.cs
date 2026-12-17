namespace Pulse.WebApi.Features.Weather.Delivery;

using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;

/// <summary>
/// The ONE place a weather product's alert severity is decided (weather-source story 04, #755; D4-010 sign-off #6, C-2).
/// The alert source (F10) maps nothing: weather passes the severity it gets here. The staff editor (story 11,
/// <c>deliveryModel.ts</c> <c>ALERT_BANDS</c>) shows the same table read-only.
/// </summary>
/// <remarks>
/// <b>For now (C-2, "for now").</b> Every <c>warning</c> raises <c>emergency</c> for EVERY hazard, a <c>watch</c> raises
/// <c>advisory</c> and an <c>advisory</c> raises <c>info</c>. The hazard is accepted and deliberately ignored.
/// <b>Revisit:</b> a graded per-hazard mapping (a dense-fog warning below a tornado warning) is parked in the backlog
/// (implementation.md "Parked beyond December"); when it lands, it changes this method and its pinned test only.
/// </remarks>
public static class WeatherAlertSeverityMap
{
    /// <summary>The alert severity of a product.</summary>
    /// <param name="productType">The product type (<see cref="WeatherVocabulary.ProductTypes"/>).</param>
    /// <param name="hazard">The hazard. Accepted and deliberately ignored for now (C-2); see the remarks.</param>
    /// <returns>One of <see cref="ChannelVocabulary.AlertSeverities"/>.</returns>
    /// <exception cref="ArgumentException">The product type is not a weather product type.</exception>
#pragma warning disable IDE0060 // The hazard is part of the frozen signature on purpose: a graded mapping will read it (C-2 backlog).
    public static string For(string productType, string hazard) => productType switch
#pragma warning restore IDE0060
    {
        WeatherVocabulary.ProductWarning => ChannelVocabulary.SeverityEmergency,
        WeatherVocabulary.ProductWatch => ChannelVocabulary.SeverityAdvisory,
        WeatherVocabulary.ProductAdvisory => ChannelVocabulary.SeverityInfo,
        _ => throw new ArgumentException($"'{productType}' is not a weather product type.", nameof(productType)),
    };
}
