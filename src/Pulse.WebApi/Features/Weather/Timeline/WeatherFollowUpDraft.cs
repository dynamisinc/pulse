namespace Pulse.WebApi.Features.Weather.Timeline;

using System.Globalization;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;

/// <summary>
/// The pre-fill of a follow-up DRAFT (weather-source story 05, WX-012): the write request the issue-update helper hands to
/// <see cref="IContentPublishService.CreateDraftAsync"/>. Pure. The same pre-fill as the staff editor's mock path
/// (<c>features/weather/staff/model/followUp.ts</c> <c>buildFollowUpDraft</c>), so the live and the mock answer alike.
/// </summary>
/// <remarks>
/// <list type="bullet">
/// <item>Copied from the original: outlet, headline, dek, kicker, category, byline, background, hazard, zones, protective
/// actions and the IBW block.</item>
/// <item><c>action</c> = the follow-up; <c>supersedesContentId</c> = the original (the funnel's validation stamps the
/// permalink); <c>upgrade</c> sets <c>productType: warning</c>, otherwise the type is kept.</item>
/// <item><c>cancel</c> seeds <see cref="CancelledBody"/> and CLEARS the IBW, except on a warning, which keeps it (a published
/// warning must carry its IBW, story 01 as amended by Gate 1 M-1; story 11 records the same rule).</item>
/// <item>Times: effective = scenario now, except that an <c>update</c> or <c>upgrade</c> of a product not yet in effect keeps
/// the original's later effective instant (Gate 1 L-3: a follow-up never starts a pending product early; a cancel takes effect
/// now); expires = the original's expiry when still ahead, else now + <see cref="FallbackValidity"/>. With no known scenario
/// now, both are the original's (never the wall clock).</item>
/// <item>Delivery: the editor's defaults (story 11): alert on unless a cancel (a cancel clears the earlier alert and raises
/// none); the <c>@WeatherDesk</c> post on for a watch or warning, text null (the headline verbatim).</item>
/// <item>Not carried: media and hero (re-attach in the editor), featured rank, schedule and the external (Cadence) key.</item>
/// </list>
/// </remarks>
internal static class WeatherFollowUpDraft
{
    /// <summary>The body a cancel draft starts with.</summary>
    public const string CancelledBody = "This product has been cancelled.";

    /// <summary>How long a follow-up runs when the original's expiry is not ahead of scenario now.</summary>
    public static readonly TimeSpan FallbackValidity = TimeSpan.FromHours(1);

    /// <summary>Builds the draft request.</summary>
    /// <param name="original">The published original (its stored columns).</param>
    /// <param name="product">The original's stored payload, read.</param>
    /// <param name="action"><c>update</c>, <c>upgrade</c> or <c>cancel</c>.</param>
    /// <param name="now">The scenario now, or null when unknown.</param>
    /// <returns>The write request (never published by the helper).</returns>
    public static ContentWriteRequest Build(ContentItem original, WeatherProductPayload product, string action, DateTimeOffset? now)
    {
        ArgumentNullException.ThrowIfNull(original);
        ArgumentNullException.ThrowIfNull(product);
        ArgumentNullException.ThrowIfNull(action);

        var type = action == WeatherVocabulary.ActionUpgrade ? WeatherVocabulary.ProductWarning : product.ProductType;
        var cancel = action == WeatherVocabulary.ActionCancel;

        string effective;
        string expires;
        if (now is { } at)
        {
            effective = !cancel
                && DateTimeOffset.TryParse(product.EffectiveScenarioTime, CultureInfo.InvariantCulture, DateTimeStyles.None, out var originalEffective)
                && originalEffective > at
                    ? product.EffectiveScenarioTime
                    : ContentProjector.Iso(at);
            expires = DateTimeOffset.TryParse(product.ExpiresScenarioTime, CultureInfo.InvariantCulture, DateTimeStyles.None, out var originalExpires)
                && originalExpires > at
                    ? product.ExpiresScenarioTime
                    : ContentProjector.Iso(at + FallbackValidity);
        }
        else
        {
            effective = product.EffectiveScenarioTime;
            expires = product.ExpiresScenarioTime;
        }

        var payload = new WeatherProductPayload
        {
            ProductType = type,
            Hazard = product.Hazard,
            Action = action,
            SupersedesContentId = original.Id,
            ZoneSlugs = product.ZoneSlugs,
            EffectiveScenarioTime = effective,
            ExpiresScenarioTime = expires,
            Ibw = cancel && type != WeatherVocabulary.ProductWarning ? null : product.Ibw,
            Actions = product.Actions,
            Delivery = new WeatherDelivery
            {
                RaiseAlert = !cancel,
                Post = new WeatherDeliveryPost
                {
                    Enabled = type is WeatherVocabulary.ProductWatch or WeatherVocabulary.ProductWarning,
                    Text = null,
                },
            },
        };

        var json = WeatherKindSupport.ToJsonObject(payload);
        json.Remove("supersedesPermalink"); // server-derived during validation; never sent

        return new ContentWriteRequest
        {
            Kind = ChannelVocabulary.KindWeatherProduct,
            OutletId = original.OutletId.ToString(),
            Headline = original.Headline,
            Dek = original.Dek,
            Kicker = original.Kicker,
            Category = original.Category,
            BylineName = original.BylineName,
            BylinePersonaId = original.BylinePersonaId?.ToString(),
            BodyHtml = cancel ? CancelledBody : original.BodyHtml,
            HeroMediaId = null,
            Media = [],
            Payload = json,
            Background = original.Background,
            FeaturedRank = null,
            ScheduledScenarioTime = null,
            ExternalSource = null,
            ExternalRef = null,
            Version = 0,
        };
    }
}
