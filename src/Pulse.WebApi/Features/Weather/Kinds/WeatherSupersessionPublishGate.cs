namespace Pulse.WebApi.Features.Weather.Kinds;

using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// A superseding product goes out only after the product it replaces (weather-source story 15, amending story 01). Story 01
/// lets a draft or scheduled <c>update</c>/<c>upgrade</c>/<c>cancel</c> name a SCHEDULED product, so a scripted chain (a watch
/// at hour 2, its upgrade to a warning at hour 3) can be authored ahead of time. The funnel's publish never re-runs payload
/// validation, so this FC-7 publish gate holds the PUBLISH (not the schedule) of a superseding product while the chain it
/// names is not real yet, with a readable reason (a 409 <c>held</c>, state unchanged):
/// <list type="bullet">
/// <item>the named product has never been published (still a draft or scheduled, or deleted before it went out): publishing
/// the superseder first would leave both in force on the site and the alert bar, and point participants at a page that does
/// not exist (<see cref="NotPublishedMessage"/>);</item>
/// <item>the named product went out under another permalink than the one stamped when the link was written (its headline was
/// edited while it was still scheduled, which moves its slug): the site and the alert lifecycle match by permalink, so the link
/// would retire nothing. Saving the superseder again re-stamps it (<see cref="RelinkMessage"/>);</item>
/// <item>the named product cannot be found in this exercise at all, deleted rows included, so the link cannot be checked
/// (<see cref="UnknownTargetMessage"/>; fail closed);</item>
/// <item>an <c>update</c> or <c>upgrade</c> that has itself already expired at scenario now (Gate 2 CR-1, any chain, not only
/// the seed's; signed off by Tom, 2026-12-18): story 04's stale guard would raise no alert and make no post for it, yet the
/// site and the alert lifecycle would still count it as replacing its target, so a product still in force would lose its alert
/// to nothing (<see cref="ExpiredMessage"/>). A <c>cancel</c> is exempt (Gate 3 H-1): it never raises an alert, and retiring
/// its target is its whole job (story 04 D-03-1), so an expired cancel still goes out and clears what it cancels.</item>
/// </list>
/// </summary>
/// <remarks>
/// <para>
/// Nothing changes for a product that names an already-published one (every chain before story 15): its permalink was stamped
/// from a published, immutable slug, so it always matches, and a target retracted or deleted since it published is still
/// allowed by this gate, exactly as before (since channels-foundation 05, #817, the funnel's go-live payload re-check refuses
/// such a link itself, because the target is no longer published); the one change for such a chain is the expired-superseder hold (Gate 2), which replaces story
/// 04's "raise nothing and clear the target". A product with no supersession, a non-product kind, a schedule and a restore are
/// allowed.
/// </para>
/// <para>
/// <b>"Now" for the expired check.</b> "Expired" is story 04's <see cref="WeatherDeliveryRules.IsStale"/>; "now" is the site's
/// and the converger's rule, <see cref="WeatherCandidateLoader.ScenarioNowAsync(IExerciseClock?, ExerciseFactsReader, Guid, CancellationToken)"/>
/// (the native clock, then the stored scenario instant; never the wall clock), so the gate judges a product expired exactly when
/// the site and the alert lifecycle would treat it as expired. With neither known, nothing is judged expired. The delivery
/// planner's stale guard reads the clock only, so with no running clock but a stored instant past the expiry the gate holds
/// what the planner would not call stale: stricter, never looser. The gate and the planner read the clock separately, a few
/// milliseconds apart; a jump landing in that window can let through a publish the gate would have held, and the result is
/// then story 04's old outcome (the target's alert cleared, none raised), not a leak or a lost write.
/// </para>
/// <para>
/// Scoped (registered by <c>AddWeather()</c> after the IBW and zone gates). Reads through the request's
/// <see cref="PulseDbContext"/>, whose central filter scopes every read to the resolved exercise (the explicit exercise
/// predicate restates it), so another exercise's product is never found. The item is the funnel's tracked instance and is
/// only read.
/// </para>
/// </remarks>
public sealed class WeatherSupersessionPublishGate : IContentPublishGate
{
    /// <summary>The hold reason when the named product has not been published.</summary>
    public const string NotPublishedMessage =
        "This product replaces one that has not been published yet. Publish that one first, or make this a new product.";

    /// <summary>The hold reason when the named product went out under another permalink.</summary>
    public const string RelinkMessage =
        "The product this one replaces was renamed after this was written. Open this product and save it again to re-link it.";

    /// <summary>The hold reason when the named product cannot be found in this exercise at all (deleted ones included).</summary>
    public const string UnknownTargetMessage =
        "The product this one replaces cannot be found in this exercise. Open this product and choose what it replaces again, or "
        + "make it a new product.";

    /// <summary>The hold reason when the superseder has already expired at scenario now.</summary>
    public const string ExpiredMessage =
        "This product has already expired in scenario time. Publishing it would retire the product it replaces and raise no alert "
        + "in its place. Change its effective and expiry times, or make it a new product.";

    private readonly PulseDbContext _db;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;

    /// <summary>Creates the gate.</summary>
    /// <param name="db">The request's scoped context (reads only).</param>
    /// <param name="clock">The native per-exercise scenario clock (the first source of "now").</param>
    /// <param name="exerciseFacts">The exercise-row read (the stored scenario instant, "now" when the clock is not running).</param>
    public WeatherSupersessionPublishGate(PulseDbContext db, IExerciseClock clock, ExerciseFactsReader exerciseFacts)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        _db = db;
        _clock = clock;
        _exerciseFacts = exerciseFacts;
    }

    /// <inheritdoc />
    public async Task<ContentPublishGateDecision> EvaluateAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(context);

        if (context.Action != PublishContext.Publish
            || item.ChannelId != ChannelVocabulary.Weather
            || item.Kind != ChannelVocabulary.KindWeatherProduct
            || WeatherKindSupport.TryParseObject(item.PayloadJson) is not { } stored
            || !WeatherVocabulary.SupersedingActions.Contains(Text(stored, "action") ?? string.Empty, StringComparer.Ordinal)
            || !Guid.TryParse(Text(stored, "supersedesContentId"), out var targetId))
        {
            return ContentPublishGateDecision.Allow();
        }

        // A cancel is exempt: it raises nothing by design and its job is to retire the target, expired or not (Gate 3 H-1).
        if (WeatherPayloadReader.ReadProduct(stored, fromStore: true, []) is { } product
            && product.Action != WeatherVocabulary.ActionCancel
            && WeatherDeliveryRules.IsStale(
                product, await WeatherCandidateLoader.ScenarioNowAsync(_clock, _exerciseFacts, item.ExerciseId, cancellationToken)))
        {
            return ContentPublishGateDecision.Hold(ExpiredMessage);
        }

        // Deleted rows included: a target deleted before it ever went out still holds; one deleted after it published does not.
        var target = await (
                from c in _db.IncludingSoftDeleted<ContentItem>().AsNoTracking()
                where c.Id == targetId && c.ExerciseId == item.ExerciseId
                join o in _db.IncludingSoftDeleted<Outlet>().AsNoTracking() on c.OutletId equals o.Id
                select new { c.PublishedScenarioTime, OutletSlug = o.Slug, c.Slug })
            .FirstOrDefaultAsync(cancellationToken);
        if (target is null)
        {
            // Validation required the target to exist when the link was written, so this is a link that cannot be checked (a
            // row gone for good, or an id from somewhere else): hold rather than let it go out unverified (Gate 1, S-1).
            return ContentPublishGateDecision.Hold(UnknownTargetMessage);
        }

        if (target.PublishedScenarioTime is null)
        {
            return ContentPublishGateDecision.Hold(NotPublishedMessage);
        }

        var permalink = ContentPermalinks.Build(ChannelVocabulary.Weather, target.OutletSlug, target.Slug);
        return string.Equals(Text(stored, "supersedesPermalink"), permalink, StringComparison.Ordinal)
            ? ContentPublishGateDecision.Allow()
            : ContentPublishGateDecision.Hold(RelinkMessage);
    }

    private static string? Text(JsonObject value, string key) =>
        value.TryGetPropertyValue(key, out var node) && node is JsonValue text && text.GetValueKind() == JsonValueKind.String
            ? text.GetValue<string>()
            : null;
}
