namespace Pulse.WebApi.Features.Weather.Kinds;

using System.Text.Json;
using System.Text.Json.Nodes;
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
/// <b>Fail closed (cold review L-1).</b> The gate reads the RAW stored payload and never relies on a successful typed read. A
/// <c>weather_product</c> whose payload is not a JSON object is held (<see cref="UnreadableMessage"/>). One whose raw
/// <c>productType</c> is <c>warning</c> is held unless all four IBW fields are non-blank strings, whatever else in it does or
/// does not read. Other kinds, and a non-warning product, are allowed. The item is the funnel's tracked instance and is only
/// read.
/// </remarks>
public sealed class WeatherWarningIbwPublishGate : IContentPublishGate
{
    /// <summary>The hold reason for a publish.</summary>
    public const string PublishMessage =
        "A warning needs its impact statement (what, where, when and impacts) before it can be published.";

    /// <summary>The hold reason for a schedule.</summary>
    public const string ScheduleMessage =
        "A warning needs its impact statement (what, where, when and impacts) before it can be scheduled.";

    /// <summary>The hold reason for a weather product whose stored data cannot be read.</summary>
    public const string UnreadableMessage =
        "This weather product's stored data can't be read, so it can't go out. Create a new product instead.";

    private static readonly string[] IbwFields = ["what", "where", "when", "impacts"];

    /// <inheritdoc />
    public Task<ContentPublishGateDecision> EvaluateAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(context);

        if (item.ChannelId != ChannelVocabulary.Weather || item.Kind != ChannelVocabulary.KindWeatherProduct)
        {
            return Task.FromResult(ContentPublishGateDecision.Allow());
        }

        if (WeatherKindSupport.TryParseObject(item.PayloadJson) is not { } stored)
        {
            return Task.FromResult(ContentPublishGateDecision.Hold(UnreadableMessage));
        }

        if (Text(stored, "productType") != WeatherVocabulary.ProductWarning || HasCompleteIbw(stored))
        {
            return Task.FromResult(ContentPublishGateDecision.Allow());
        }

        return Task.FromResult(ContentPublishGateDecision.Hold(
            context.Action == PublishContext.Schedule ? ScheduleMessage : PublishMessage));
    }

    private static bool HasCompleteIbw(JsonObject stored) =>
        stored.TryGetPropertyValue("ibw", out var node)
        && node is JsonObject ibw
        && Array.TrueForAll(IbwFields, field => !string.IsNullOrWhiteSpace(Text(ibw, field)));

    private static string? Text(JsonObject value, string key) =>
        value.TryGetPropertyValue(key, out var node) && node is JsonValue text && text.GetValueKind() == JsonValueKind.String
            ? text.GetValue<string>()
            : null;
}
