namespace Pulse.WebApi.Features.Weather.Delivery;

using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Weather.Contracts;

/// <summary>
/// Story 04's <see cref="IWeatherDeliveryPlanner"/> (weather-source, #755; WX-011, WX-020, FU-2): turns a product's stored
/// <c>delivery</c> block into the funnel's <see cref="PublishOptions"/>. The weather descriptor's
/// <c>ResolvePublishOptions</c> calls it at FC-7a step 3, so a staff publish-now, an inject fire and the scheduled runner
/// all get the same alert and post from the stored payload, with no dialog, and the funnel links
/// <c>ContentItem.AlertId</c> / <c>PairedPostId</c> itself.
/// </summary>
/// <remarks>
/// <para>
/// <b>Alert.</b> Raised when <see cref="WeatherDeliveryRules.RequestsAlert"/> (never for a cancel; always for any other
/// warning), with the severity from <see cref="WeatherAlertSeverityMap"/> and the product's expiry. The alert headline is
/// left null on purpose: the funnel then uses <c>ContentItem.Headline</c> itself, verbatim, so the alert message and the
/// headline are the same stored string and nothing here can paraphrase it. The funnel fills the href (the permalink,
/// <c>/weather/{outlet}/{slug}</c>), the source channel (<c>weather</c>) and the source content id.
/// </para>
/// <para>
/// <b>Post.</b> Made when <c>delivery.post.enabled</c>, as the outlet's paired persona through
/// <see cref="IPairedSocialPoster"/>, with the stored text or else the headline verbatim
/// (<see cref="WeatherDeliveryRules.PostText"/>).
/// </para>
/// <para>
/// <b>Stale-on-jump guard.</b> A product whose <c>expiresScenarioTime</c> is already at or before the exercise's scenario now
/// when it publishes (a scheduled product carried past its expiry by a forward jump) still publishes to the site and its
/// history, but raises no alert and makes no post; the publish result says so (<see cref="AlertSkippedStaleMessage"/>,
/// <see cref="PostSkippedStaleMessage"/>). Scenario now is <see cref="IExerciseClock.CurrentScenarioTime"/> only (COR-053);
/// when the clock has not started, nothing is judged stale here and the alert source's own scenario-time check still
/// refuses an already-past expiry.
/// </para>
/// <para>Scoped, like the descriptor that holds it. It never throws for a payload the reader accepted.</para>
/// </remarks>
public sealed class WeatherDeliveryPlanner : IWeatherDeliveryPlanner
{
    /// <summary>The publish-result note when the alert was skipped because the product had already expired.</summary>
    public const string AlertSkippedStaleMessage =
        "alert: skipped_stale. The product had already expired when it published, so no alert was raised.";

    /// <summary>The publish-result note when the post was skipped because the product had already expired.</summary>
    public const string PostSkippedStaleMessage =
        "post: skipped_stale. The product had already expired when it published, so no @WeatherDesk post was made.";

    private readonly IExerciseClock _clock;

    /// <summary>Creates the planner.</summary>
    /// <param name="clock">The native per-exercise scenario clock (the stale-on-jump guard's "now").</param>
    public WeatherDeliveryPlanner(IExerciseClock clock)
    {
        ArgumentNullException.ThrowIfNull(clock);
        _clock = clock;
    }

    /// <inheritdoc />
    public PublishOptions? Plan(ContentItem item, WeatherProductPayload payload)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(payload);

        var stale = WeatherDeliveryRules.IsStale(payload, _clock.CurrentScenarioTime(item.ExerciseId));
        var skipped = new List<string>();

        PublishAlertOptions? alert = null;
        if (WeatherDeliveryRules.RequestsAlert(payload))
        {
            if (stale)
            {
                skipped.Add(AlertSkippedStaleMessage);
            }
            else
            {
                alert = new PublishAlertOptions
                {
                    Severity = WeatherAlertSeverityMap.For(payload.ProductType, payload.Hazard),
                    Headline = null,
                    ExpiresScenarioTime = payload.ExpiresScenarioTime,
                };
            }
        }

        PairedPostOptions? post = null;
        if (payload.Delivery.Post.Enabled)
        {
            if (stale)
            {
                skipped.Add(PostSkippedStaleMessage);
            }
            else
            {
                post = new PairedPostOptions { Text = WeatherDeliveryRules.PostText(payload, item.Headline) };
            }
        }

        if (alert is null && post is null && skipped.Count == 0)
        {
            return null;
        }

        return new PublishOptions { Alert = alert, PairedPost = post, SkippedSideEffects = skipped.Count > 0 ? skipped : null };
    }
}
