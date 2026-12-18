namespace Pulse.WebApi.Features.Weather.Kinds;

using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>What the two weather descriptors share: the zone check, the stored-item lookup and the normalized write-back.</summary>
internal static class WeatherKindSupport
{
    /// <summary>The weather kinds may attach images and videos (radar loops, cone graphics, snowfall maps — WX-013), no documents.</summary>
    public static IReadOnlySet<string> AllowedMediaKinds { get; } =
        new HashSet<string>([ChannelVocabulary.MediaKindImage, ChannelVocabulary.MediaKindVideo], StringComparer.Ordinal);

    /// <summary>Plain records, camelCase by attribute; every nullable key written as null (the TS guards need every key).</summary>
    private static readonly JsonSerializerOptions SerializerOptions = new(JsonSerializerDefaults.Web);

    /// <summary>Serializes a normalized payload record to a fresh JSON object.</summary>
    /// <typeparam name="T">The record type.</typeparam>
    /// <param name="value">The record.</param>
    /// <returns>The object.</returns>
    public static JsonObject ToJsonObject<T>(T value) =>
        JsonSerializer.SerializeToNode(value, SerializerOptions)!.AsObject();

    /// <summary>
    /// Replaces the CONTENT of <paramref name="payload"/> with <paramref name="normalized"/>, so the funnel stores the cleaned,
    /// unknown-key-free payload it validated (the instance it passed in) rather than the raw request.
    /// </summary>
    /// <param name="payload">The payload the funnel passed to validation.</param>
    /// <param name="normalized">The normalized form.</param>
    public static void ReplaceContent(JsonObject payload, JsonObject normalized)
    {
        payload.Clear();
        foreach (var key in normalized.Select(p => p.Key).ToList())
        {
            var node = normalized[key];
            normalized.Remove(key);
            payload[key] = node;
        }
    }

    /// <summary>
    /// The stored payload of the item being written (a revise), when it is a weather item of <paramref name="kind"/> in the
    /// resolved exercise that has been PUBLISHED at least once and is published now (not retracted); else null (a create, a
    /// never-published draft, a retracted item, or nothing to grandfather).
    /// </summary>
    /// <param name="context">The validation context.</param>
    /// <param name="kind">The kind.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The stored payload, or null.</returns>
    public static async Task<JsonObject?> StoredPayloadAsync(
        PayloadValidationContext context, string kind, CancellationToken cancellationToken)
    {
        if (context.ContentItemId is not { } id)
        {
            return null;
        }

        // The central filter already scopes the context to context.ExerciseId; the explicit predicate is belt and braces.
        var json = await context.Db.ContentItems
            .Where(c => c.Id == id && c.ExerciseId == context.ExerciseId
                        && c.ChannelId == ChannelVocabulary.Weather && c.Kind == kind
                        && c.PublishedScenarioTime != null
                        && c.Status == ChannelVocabulary.StatusPublished)
            .Select(c => c.PayloadJson)
            .FirstOrDefaultAsync(cancellationToken);
        return json is null ? null : TryParseObject(json);
    }

    /// <summary>Parses stored JSON, or null when it is not an object.</summary>
    /// <param name="json">The stored JSON.</param>
    /// <returns>The object, or null.</returns>
    public static JsonObject? TryParseObject(string json)
    {
        try
        {
            return JsonNode.Parse(json) as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// Checks every slug is a live zone of the resolved exercise through <see cref="IWeatherZoneCatalog"/>. A
    /// <paramref name="grandfathered"/> slug (<see cref="GrandfatheredZoneSlugsAsync"/>: one a still-standing published item
    /// already stores) is accepted even if its zone was soft-deleted since. No catalog registered = fail closed.
    /// </summary>
    /// <param name="slugs">The slugs, with the field path of each.</param>
    /// <param name="grandfathered">Slugs the stored item already references.</param>
    /// <param name="context">The validation context.</param>
    /// <param name="errors">Receives the problems.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    public static async Task CheckZonesAsync(
        IReadOnlyList<(string Slug, string Path)> slugs,
        IReadOnlySet<string> grandfathered,
        PayloadValidationContext context,
        List<string> errors,
        CancellationToken cancellationToken)
    {
        var toCheck = slugs.Where(s => !grandfathered.Contains(s.Slug)).ToList();
        if (toCheck.Count == 0)
        {
            return;
        }

        var catalog = context.Services.GetService<IWeatherZoneCatalog>();
        if (catalog is null)
        {
            errors.Add($"{toCheck[0].Path}: zone_catalog_unavailable (no weather zone catalog is registered)");
            return;
        }

        var missing = await catalog.ExistAsync(toCheck.Select(s => s.Slug).ToList(), cancellationToken);
        if (missing.Count == 0)
        {
            return;
        }

        if (!await catalog.HasAnyAsync(cancellationToken))
        {
            errors.Add($"{toCheck[0].Path}: no_zones (add a weather zone to the exercise first)");
            return;
        }

        foreach (var (slug, path) in toCheck.Where(s => missing.Contains(s.Slug)))
        {
            errors.Add($"{path}: unknown_zone '{slug}' is not a zone in this exercise");
        }
    }

    /// <summary>
    /// The permalink of a PUBLISHED <c>weather_product</c> in the resolved exercise, or null when there is none with that id
    /// (unknown, another exercise's, draft, retracted, deleted or another kind — all the same answer).
    /// </summary>
    /// <param name="context">The validation context.</param>
    /// <param name="id">The candidate content id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The host-relative permalink, or null.</returns>
    public static Task<string?> PublishedProductPermalinkAsync(
        PayloadValidationContext context, Guid id, CancellationToken cancellationToken) =>
        ProductPermalinkAsync(context, id, ChannelVocabulary.StatusPublished, cancellationToken);

    /// <summary>
    /// The permalink a SCHEDULED <c>weather_product</c> in the resolved exercise will publish under (its current slug), or null
    /// when there is none with that id (story 15: a draft or scheduled superseder may name a scheduled product).
    /// </summary>
    /// <param name="context">The validation context.</param>
    /// <param name="id">The candidate content id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The host-relative permalink, or null.</returns>
    public static Task<string?> ScheduledProductPermalinkAsync(
        PayloadValidationContext context, Guid id, CancellationToken cancellationToken) =>
        ProductPermalinkAsync(context, id, ChannelVocabulary.StatusScheduled, cancellationToken);

    /// <summary>
    /// True when following the supersession chain from the <c>weather_product</c> <paramref name="id"/> in the resolved exercise
    /// (each product's <c>supersedesContentId</c>, live rows only) reaches <paramref name="other"/>: naming <paramref name="id"/>
    /// from <paramref name="other"/> would close a loop (story 15 Gate 1, S-2 and its cold review: a loop of any length, not
    /// only A and B naming each other). There is no hop cap (Gate 2 L-3: a cap would let a loop longer than it through): the
    /// walk ends at a product that supersedes nothing, at one not in the exercise, or at one already visited (so a loop that does
    /// not include <paramref name="other"/> never spins it). It is one read per product in the chain, on any write that
    /// names a target (create, update and revise).
    /// </summary>
    /// <param name="context">The validation context.</param>
    /// <param name="id">The candidate target.</param>
    /// <param name="other">The item being validated.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>True when the chain from <paramref name="id"/> leads back to <paramref name="other"/>.</returns>
    public static async Task<bool> ChainReachesAsync(
        PayloadValidationContext context, Guid id, Guid other, CancellationToken cancellationToken)
    {
        var visited = new HashSet<Guid>();
        Guid? current = id;
        while (current is { } at && visited.Add(at))
        {
            var json = await context.Db.ContentItems
                .Where(c => c.Id == at && c.ExerciseId == context.ExerciseId
                            && c.ChannelId == ChannelVocabulary.Weather && c.Kind == ChannelVocabulary.KindWeatherProduct)
                .Select(c => c.PayloadJson)
                .FirstOrDefaultAsync(cancellationToken);
            current = json is not null
                && TryParseObject(json) is { } payload
                && payload.TryGetPropertyValue("supersedesContentId", out var node)
                && node is JsonValue value
                && value.GetValueKind() == JsonValueKind.String
                && Guid.TryParse(value.GetValue<string>(), out var named)
                    ? named
                    : null;
            if (current == other)
            {
                return true;
            }
        }

        return false;
    }

    private static async Task<string?> ProductPermalinkAsync(
        PayloadValidationContext context, Guid id, string status, CancellationToken cancellationToken)
    {
        var db = context.Db;
        var row = await (
                from c in db.ContentItems
                where c.Id == id && c.ExerciseId == context.ExerciseId
                      && c.ChannelId == ChannelVocabulary.Weather
                      && c.Kind == ChannelVocabulary.KindWeatherProduct
                      && c.Status == status
                join o in db.Outlets on new { Id = c.OutletId, c.ExerciseId } equals new { o.Id, o.ExerciseId }
                select new { OutletSlug = o.Slug, c.Slug })
            .FirstOrDefaultAsync(cancellationToken);
        return row is null ? null : ContentPermalinks.Build(ChannelVocabulary.Weather, row.OutletSlug, row.Slug);
    }

    /// <summary>
    /// The slugs a revise may keep even though their zone was soft-deleted (story 01: "a zone soft-deleted after publish never
    /// invalidates the published item", read as the item STANDING, story 13 cold review). <paramref name="stored"/> is the
    /// published, unretracted item's payload (<see cref="StoredPayloadAsync"/>). A forecast keeps its stored slugs. A product
    /// keeps them when the revise brings nothing (back) into force: while it is still in force (its stored expiry is after
    /// scenario now, the site's now rule; with no known now the site treats it as active, so it keeps them), or when the
    /// REVISED expiry is at or before now (fresh review M-2: a typo fix on an expired product stays expired). Otherwise (an
    /// expired product, or one whose stored expiry does not read, revised to expire in the future) it keeps none, so the
    /// revise must name live zones.
    /// </summary>
    /// <param name="context">The validation context.</param>
    /// <param name="stored">The stored payload, or null.</param>
    /// <param name="requireUnexpired">True for a <c>weather_product</c> (it has an expiry and raises alerts).</param>
    /// <param name="revisedExpires">The revised payload's <c>expiresScenarioTime</c> text (products only), or null.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The grandfathered slugs (possibly none).</returns>
    public static async Task<IReadOnlySet<string>> GrandfatheredZoneSlugsAsync(
        PayloadValidationContext context,
        JsonObject? stored,
        bool requireUnexpired,
        string? revisedExpires,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (stored is null || !requireUnexpired)
        {
            return StoredZoneSlugs(stored);
        }

        var expiresText = stored.TryGetPropertyValue("expiresScenarioTime", out var node)
            && node is JsonValue value && value.GetValueKind() == JsonValueKind.String
                ? value.GetValue<string>()
                : null;
        var now = await WeatherCandidateLoader.ScenarioNowAsync(
            context.Services.GetService<IExerciseClock>(), new ExerciseFactsReader(context.Db), context.ExerciseId, cancellationToken);

        var standing = WeatherSiteResolver.TryInstant(expiresText, out var expires) && (now is null || expires > now);
        var staysExpired = now is { } at
            && WeatherSiteResolver.TryInstant(revisedExpires, out var revised)
            && revised <= at;
        return standing || staysExpired ? StoredZoneSlugs(stored) : new HashSet<string>(StringComparer.Ordinal);
    }

    /// <summary>The zone slugs a stored weather payload references (<c>zoneSlugs</c> or <c>zoneSlug</c>).</summary>
    /// <param name="stored">The stored payload, or null.</param>
    /// <returns>The slugs.</returns>
    public static IReadOnlySet<string> StoredZoneSlugs(JsonObject? stored)
    {
        var slugs = new HashSet<string>(StringComparer.Ordinal);
        if (stored is null)
        {
            return slugs;
        }

        if (stored["zoneSlugs"] is JsonArray array)
        {
            foreach (var node in array)
            {
                if (node is JsonValue value && value.TryGetValue<string>(out var slug))
                {
                    slugs.Add(slug);
                }
            }
        }

        if (stored["zoneSlug"] is JsonValue single && single.TryGetValue<string>(out var one))
        {
            slugs.Add(one);
        }

        return slugs;
    }
}
