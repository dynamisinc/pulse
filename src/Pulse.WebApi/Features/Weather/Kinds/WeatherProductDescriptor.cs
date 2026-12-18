namespace Pulse.WebApi.Features.Weather.Kinds;

using System.Text.Json.Nodes;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;

/// <summary>
/// The <c>weather_product</c> kind (weather-source story 01, #752; WX-010, WX-002, WX-013): watches, warnings and advisories
/// on channel <c>weather</c>. Staff-authored only (WX-002); the authorization is the calling endpoint's.
/// </summary>
/// <remarks>
/// <para>
/// <b>Validation</b> runs for every caller, including a raw API call: the closed vocabularies and bounds
/// (<see cref="WeatherPayloadReader"/>), zone existence in the resolved exercise (<see cref="IWeatherZoneCatalog"/>), and
/// supersession — an <c>update</c>/<c>upgrade</c>/<c>cancel</c> must name a PUBLISHED weather product of the same exercise
/// (or, for a draft or scheduled write, a SCHEDULED one: story 15's scripted chain, held at publish by
/// <see cref="WeatherSupersessionPublishGate"/> until the named product is out).
/// </para>
/// <para>
/// <b>Normalization.</b> A valid payload is rewritten IN PLACE to its normalized form: strings cleaned by
/// <see cref="WeatherPlainText"/>, unknown keys dropped, defaults filled, and the superseded product's permalink stamped
/// server-side as <c>supersedesPermalink</c>. The funnel persists the object it validated, so the store never holds a raw
/// payload; <see cref="ProjectPayload"/> cleans again regardless (defense in depth).
/// </para>
/// <para>
/// <b>Delivery.</b> Publish options come from the payload's staff-only <c>delivery</c> block through story 04's
/// <see cref="IWeatherDeliveryPlanner"/> (FC-7a step 3); there is no <see cref="DefaultAlertMapping"/>, because the weather
/// editor owns its delivery options (FC-8 <c>ownsDeliveryOptions</c>) and the severity depends on each item's product type.
/// </para>
/// </remarks>
/// <param name="planner">Story 04's delivery planner, when registered; without it no publish options are resolved.</param>
public sealed class WeatherProductDescriptor(IWeatherDeliveryPlanner? planner = null) : IContentKindDescriptor
{
    /// <inheritdoc />
    public string Kind => ChannelVocabulary.KindWeatherProduct;

    /// <inheritdoc />
    public string ChannelId => ChannelVocabulary.Weather;

    /// <inheritdoc />
    /// <remarks>The narrative is plain text (NFR-004): every tag stripped.</remarks>
    public string BodyPolicy => ISanitizerProfileRegistry.Plain;

    /// <inheritdoc />
    public IReadOnlySet<string> AllowedMediaKinds => WeatherKindSupport.AllowedMediaKinds;

    /// <inheritdoc />
    public PublishAlertOptions? DefaultAlertMapping => null;

    /// <inheritdoc />
    /// <remarks>
    /// True (story 04 gate-1 CR-1): a product's alert and post come ONLY from its stored <c>delivery</c> block through
    /// <see cref="ResolvePublishOptions"/>. Options on a publish/schedule call and persisted <c>PublishOptionsJson</c> are
    /// ignored, so nothing can suppress a warning's emergency alert or rewrite its headline.
    /// </remarks>
    public bool OwnsPublishOptions => true;

    /// <inheritdoc />
    public async Task<PayloadValidationResult> ValidatePayloadAsync(
        JsonObject payload, PayloadValidationContext context, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(payload);
        ArgumentNullException.ThrowIfNull(context);

        var errors = new List<string>();
        // A warning DRAFT may lack its IBW (Gate 1 M-1); a scheduled or published write may not.
        var product = WeatherPayloadReader.ReadProduct(
            payload, fromStore: false, errors, warningNeedsIbw: context.TargetStatus != ChannelVocabulary.StatusDraft);
        if (product is null)
        {
            return PayloadValidationResult.Invalid(errors[0], [.. errors.Skip(1)]);
        }

        // Story 04 H-1: the alert carries the headline verbatim and holds at most 200 code points, so a product's headline
        // is held to the same bound here (the funnel's own bound is ContentItem.MaxHeadlineLength, 300).
        if (context.Headline is { } headline && WeatherPlainText.CodePointLength(headline) > WeatherLimits.HeadlineMaxLength)
        {
            errors.Add(
                $"headline: must be at most {WeatherLimits.HeadlineMaxLength} characters for a weather product (its alert carries it verbatim)");
        }

        var stored = await WeatherKindSupport.StoredPayloadAsync(context, Kind, cancellationToken);
        CheckSupersessionUnchanged(product, stored, errors);
        await WeatherKindSupport.CheckZonesAsync(
            [.. product.ZoneSlugs.Select((slug, i) => (slug, $"payload.zoneSlugs[{i}]"))],
            await WeatherKindSupport.GrandfatheredZoneSlugsAsync(
                context, stored, requireUnexpired: true, product.ExpiresScenarioTime, cancellationToken),
            context,
            errors,
            cancellationToken);

        string? supersedesPermalink = null;
        if (product.SupersedesContentId is { } supersedes)
        {
            supersedesPermalink = await ResolveSupersededAsync(supersedes, stored, context, errors, cancellationToken);
        }

        if (errors.Count > 0)
        {
            return PayloadValidationResult.Invalid(errors[0], [.. errors.Skip(1)]);
        }

        WeatherKindSupport.ReplaceContent(
            payload, WeatherKindSupport.ToJsonObject(product with { SupersedesPermalink = supersedesPermalink }));
        return PayloadValidationResult.Valid;
    }

    /// <inheritdoc />
    /// <remarks>
    /// Emits exactly the <see cref="WeatherProductProjection"/> keys: never <c>delivery</c>, <c>supersedesContentId</c> or any
    /// key the stored payload might carry beyond the contract. A stored payload that no longer reads as a valid product
    /// projects to an empty object, which the client guard rejects (fail closed).
    /// </remarks>
    public JsonObject ProjectPayload(JsonObject payload)
    {
        ArgumentNullException.ThrowIfNull(payload);

        var product = WeatherPayloadReader.ReadProduct(payload, fromStore: true, []);
        if (product is null)
        {
            return [];
        }

        return WeatherKindSupport.ToJsonObject(new WeatherProductProjection
        {
            ProductType = product.ProductType,
            Hazard = product.Hazard,
            Action = product.Action,
            SupersedesPermalink = product.SupersedesPermalink,
            ZoneSlugs = product.ZoneSlugs,
            EffectiveScenarioTime = product.EffectiveScenarioTime,
            ExpiresScenarioTime = product.ExpiresScenarioTime,
            Ibw = product.Ibw,
            Actions = product.Actions,
        });
    }

    /// <inheritdoc />
    /// <remarks>
    /// Reads the stored <c>delivery</c> block (FC-7a step 3, weather FU-2) and hands it to story 04's planner, which owns the
    /// severity map and the stale-on-jump guard. Null when no planner is registered or the stored payload does not read.
    /// </remarks>
    public PublishOptions? ResolvePublishOptions(ContentItem item)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (planner is null || item.Kind != Kind || WeatherKindSupport.TryParseObject(item.PayloadJson) is not { } stored)
        {
            return null;
        }

        var product = WeatherPayloadReader.ReadProduct(stored, fromStore: true, []);
        if (product is null)
        {
            return null;
        }

        // The stored read is lenient (projection must never blank), so the "a warning always raises its alert" guarantee is
        // re-asserted here, where it matters: a non-cancel warning publishes with its alert, whatever the row says.
        if (product.ProductType == WeatherVocabulary.ProductWarning && product.Action != WeatherVocabulary.ActionCancel
            && !product.Delivery.RaiseAlert)
        {
            product = product with { Delivery = product.Delivery with { RaiseAlert = true } };
        }

        return planner.Plan(item, product);
    }

    /// <summary>
    /// Story 04 gate-1 CR-2: once a product has been published, its <c>action</c> and the product it supersedes are fixed.
    /// Changing either would move an alert the lifecycle already cleared or raised (an active warning could be left with no
    /// alert); a different supersession is a new product.
    /// </summary>
    private static void CheckSupersessionUnchanged(WeatherProductPayload product, JsonObject? stored, List<string> errors)
    {
        if (stored is null || WeatherPayloadReader.ReadProduct(stored, fromStore: true, []) is not { } published)
        {
            return;
        }

        if (!string.Equals(product.Action, published.Action, StringComparison.Ordinal))
        {
            errors.Add("payload.action: cannot change after the product is published; issue a new product");
        }

        if (product.SupersedesContentId != published.SupersedesContentId)
        {
            errors.Add("payload.supersedesContentId: cannot change after the product is published; issue a new product");
        }
    }

    private static async Task<string?> ResolveSupersededAsync(
        Guid supersedes,
        JsonObject? stored,
        PayloadValidationContext context,
        List<string> errors,
        CancellationToken cancellationToken)
    {
        const string Path = "payload.supersedesContentId";
        if (supersedes == context.ContentItemId)
        {
            errors.Add($"{Path}: a product cannot supersede itself");
            return null;
        }

        // Story 15 Gate 1 (S-2): a draft or scheduled target may itself be a superseder, so refuse a link whose chain leads back
        // to this product (a loop of any length), which the publish gate would otherwise hold forever.
        if (context.ContentItemId is { } self
            && await WeatherKindSupport.ChainReachesAsync(context, supersedes, self, cancellationToken))
        {
            errors.Add($"{Path}: cannot name a product that replaces this one");
            return null;
        }

        var permalink = await WeatherKindSupport.PublishedProductPermalinkAsync(context, supersedes, cancellationToken);
        if (permalink is not null)
        {
            return permalink;
        }

        // Story 15 (amends story 01): a write that is not going out now (a draft or a scheduled item) may also name a SCHEDULED
        // product, so a scripted chain (a watch scheduled for hour 2, its upgrade for hour 3) can be authored in advance. The
        // link only takes effect through publish: WeatherSupersessionPublishGate holds the superseder's publish until the
        // product it names has been published under the permalink stamped here. A published write (a revise) still needs a
        // published target.
        if (context.TargetStatus != ChannelVocabulary.StatusPublished
            && await WeatherKindSupport.ScheduledProductPermalinkAsync(context, supersedes, cancellationToken) is { } scheduled)
        {
            return scheduled;
        }

        // An edit that keeps the link it was published with stays valid even if that product was retracted since (the same
        // grandfathering as a deleted zone): the stored permalink is kept.
        if (stored is not null
            && WeatherPayloadReader.ReadProduct(stored, fromStore: true, []) is { } previous
            && previous.SupersedesContentId == supersedes)
        {
            return previous.SupersedesPermalink;
        }

        errors.Add($"{Path}: must name a published weather product in this exercise");
        return null;
    }
}
