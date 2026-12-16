namespace Pulse.WebApi.Features.Weather.Kinds;

using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;

/// <summary>
/// A warning needs its IBW block (what, where, when, impacts) to go out, not to be drafted (Tom's decision, weather-source
/// story 05 Gate 1 M-1, amending story 01). The payload rule lets a warning DRAFT lack it (<see cref="WeatherPayloadReader"/>
/// with <c>warningNeedsIbw: false</c>); this FC-7 publish gate holds the <c>publish</c> or <c>schedule</c> of such a warning
/// with a readable reason (a 409 <c>held</c>, state unchanged). A scheduled or published write still validates the IBW, so a
/// warning can never reach the participant world without it. Scoped (registered by <c>AddWeather()</c>), stateless.
/// </summary>
/// <remarks>
/// Only a <c>weather_product</c> whose stored payload reads as a warning with no IBW is held. Anything else is allowed: other
/// kinds are not this gate's, and a payload that does not read is the funnel's and the projection's concern, not a reason
/// to hold here. The item is the funnel's tracked instance and is only read.
/// </remarks>
public sealed class WeatherWarningIbwPublishGate : IContentPublishGate
{
    /// <summary>The hold reason for a publish.</summary>
    public const string PublishMessage =
        "A warning needs its impact statement (what, where, when and impacts) before it can be published.";

    /// <summary>The hold reason for a schedule.</summary>
    public const string ScheduleMessage =
        "A warning needs its impact statement (what, where, when and impacts) before it can be scheduled.";

    /// <inheritdoc />
    public Task<ContentPublishGateDecision> EvaluateAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(context);

        if (item.ChannelId != ChannelVocabulary.Weather
            || item.Kind != ChannelVocabulary.KindWeatherProduct
            || WeatherKindSupport.TryParseObject(item.PayloadJson) is not { } stored
            || WeatherPayloadReader.ReadProduct(stored, fromStore: true, []) is not { } product
            || product.ProductType != WeatherVocabulary.ProductWarning
            || product.Ibw is not null)
        {
            return Task.FromResult(ContentPublishGateDecision.Allow());
        }

        return Task.FromResult(ContentPublishGateDecision.Hold(
            context.Action == PublishContext.Schedule ? ScheduleMessage : PublishMessage));
    }
}
