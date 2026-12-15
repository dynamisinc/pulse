namespace Pulse.WebApi.Features.Weather.Read;

using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Zones;

/// <summary>
/// The Weather Desk read model (weather-source story 03, #754; WX-001/002/003/004/021): the site view and the widget summary,
/// resolved at the exercise's SCENARIO now. Read-only: nothing is written and no telemetry is emitted on a GET (views are
/// client-reported, F15, exactly like <see cref="ContentReadService"/>). Scoped, over the request's <see cref="PulseDbContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (XC-001/COR-001).</b> The exercise comes ONLY from the server-resolved <see cref="IExerciseContext"/>; every
/// query runs through the central exercise + soft-delete filter, so another exercise's zones, outlets and items do not exist
/// here. An unresolved scope fails closed (<see cref="ContentReadOutcome.ScopeUnresolved"/>, a 401; the channel gate answers
/// first with its 404). An unknown zone, another exercise's zone and an exercise with no zone are all the same
/// <see cref="ContentReadOutcome.NotFound"/>.
/// </para>
/// <para>
/// <b>Scenario now (COR-053).</b> <see cref="IExerciseClock.CurrentScenarioTime"/>, falling back to the exercise's stored
/// scenario instant (the foundation's order); never the wall clock. With neither (an exercise whose clock never started and
/// that stores no instant) the view is unbounded and product states are not time-resolved (<see cref="WeatherSiteResolver"/>).
/// A time jump therefore SNAPS the view on the next read without anything being un-published (WX-002).
/// </para>
/// <para>
/// <b>Participant projection only (XC-002).</b> The item read selects participant-safe columns only (no origin, acting human,
/// wall clock, inject, external ref, publish options, rank or body): the staff-only columns never leave the database. Payloads
/// reach the wire only through the kind descriptor's <c>ProjectPayload</c> (so a weather product's <c>delivery</c> block never
/// does), list rows only through <see cref="ParticipantContentProjector.ToSummariesAsync"/>.
/// </para>
/// <para>
/// <b>Bounded (burst-safe).</b> One zone read, one item read (the newest <see cref="MaxItemsScanned"/> published weather items
/// at or before now, joined to their enabled outlets) and, for the site only, the projector's batched media read for the
/// listed products (one media-row read, plus one asset read only when a listed product has media). The exercise row is read
/// only when the clock has not started. No per-item query.
/// </para>
/// </remarks>
public sealed class WeatherReadService
{
    /// <summary>The newest published weather items one read considers (both kinds, all zones).</summary>
    public const int MaxItemsScanned = 200;

    /// <summary>The cap on expired + cancelled products listed for context on the site.</summary>
    public const int MaxHistoricProducts = 10;

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly WeatherZoneService _zones;
    private readonly ParticipantContentProjector _projector;
    private readonly IReadOnlyList<IContentKindDescriptor> _descriptors;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The scoped context.</param>
    /// <param name="exerciseContext">The request's resolved exercise.</param>
    /// <param name="zones">The zone service (its participant list is the zone read, default normalization included).</param>
    /// <param name="projector">The foundation participant projector (list rows).</param>
    /// <param name="descriptors">The registered content kinds (their <c>ProjectPayload</c>).</param>
    /// <param name="clock">The native per-exercise scenario clock.</param>
    /// <param name="exerciseFacts">The exercise-row read (the stored scenario instant fallback).</param>
    public WeatherReadService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        WeatherZoneService zones,
        ParticipantContentProjector projector,
        IEnumerable<IContentKindDescriptor> descriptors,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(zones);
        ArgumentNullException.ThrowIfNull(projector);
        ArgumentNullException.ThrowIfNull(descriptors);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        _db = db;
        _exerciseContext = exerciseContext;
        _zones = zones;
        _projector = projector;
        _descriptors = descriptors.ToList();
        _clock = clock;
        _exerciseFacts = exerciseFacts;
    }

    /// <summary><c>GET /api/weather/site?zone=</c>: the site view for one zone at scenario now.</summary>
    /// <param name="zone">The zone slug, or null/blank for the default zone.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The view, the one 404, or the fail-closed 401.</returns>
    public async Task<ContentReadResult<WeatherSiteDto>> GetSiteAsync(string? zone, CancellationToken cancellationToken = default)
    {
        var (outcome, snapshot) = await LoadAsync(zone, cancellationToken);
        if (snapshot is null)
        {
            return outcome == ContentReadOutcome.ScopeUnresolved
                ? ContentReadResult.ScopeUnresolved<WeatherSiteDto>()
                : ContentReadResult.NotFound<WeatherSiteDto>();
        }

        var listed = WeatherSiteResolver.SiteOrder(snapshot.ZoneProducts, MaxHistoricProducts);
        var sources = listed.Select(product => product.Candidate.Source).ToList();
        var summaries = await _projector.ToSummariesAsync(
            sources.Select(source => source.Item).ToList(),
            sources.GroupBy(source => source.Outlet.Id).ToDictionary(group => group.Key, group => group.First().Outlet),
            cancellationToken);

        var forecast = snapshot.Forecast;
        return ContentReadResult.Ok(new WeatherSiteDto
        {
            Zone = snapshot.Zone,
            Zones = snapshot.Zones,
            NowScenarioTime = snapshot.Now is { } now ? ContentProjector.Iso(now) : null,
            Conditions = forecast?.Forecast.Current,
            Forecast = forecast is null
                ? null
                : new WeatherSiteForecastDto
                {
                    IssuedScenarioTime = ContentProjector.Iso(forecast.Source.Published),
                    Periods = forecast.Forecast.Periods,
                    Discussion = forecast.Forecast.Discussion,
                    UncertaintyNote = forecast.Forecast.UncertaintyNote,
                    Permalink = forecast.Source.Permalink,
                },
            Products = listed.Select((product, index) => new WeatherSiteProductDto
            {
                Summary = summaries[index],
                Payload = product.Candidate.Source.Payload,
                State = product.State,
            }).ToList(),
        });
    }

    /// <summary><c>GET /api/weather/summary?zone=</c>: the widget summary for one zone at scenario now (WX-021).</summary>
    /// <param name="zone">The zone slug, or null/blank for the default zone.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The summary, the one 404, or the fail-closed 401.</returns>
    public async Task<ContentReadResult<WeatherSummaryDto>> GetSummaryAsync(string? zone, CancellationToken cancellationToken = default)
    {
        var (outcome, snapshot) = await LoadAsync(zone, cancellationToken);
        if (snapshot is null)
        {
            return outcome == ContentReadOutcome.ScopeUnresolved
                ? ContentReadResult.ScopeUnresolved<WeatherSummaryDto>()
                : ContentReadResult.NotFound<WeatherSummaryDto>();
        }

        var active = snapshot.ZoneProducts.Where(product => product.State == WeatherVocabulary.StateActive).ToList();
        var top = WeatherSiteResolver.Top(active);
        return ContentReadResult.Ok(new WeatherSummaryDto
        {
            Zone = new WeatherSummaryZoneDto { Slug = snapshot.Zone.Slug, Name = snapshot.Zone.Name },
            Conditions = snapshot.Forecast?.Forecast.Current,
            ActiveWarningCount = active.Count(product => product.Candidate.Product.ProductType == WeatherVocabulary.ProductWarning),
            ActiveAlertCount = active.Count,
            Top = top is null
                ? null
                : new WeatherSummaryTopDto
                {
                    Headline = top.Candidate.Source.Item.Headline,
                    Permalink = top.Candidate.Source.Permalink,
                    ProductType = top.Candidate.Product.ProductType,
                },
        });
    }

    /// <summary>
    /// The shared read: scope, zones, the selected zone, scenario now, the visible items and their resolution. Null snapshot
    /// with <see cref="ContentReadOutcome.ScopeUnresolved"/> (401) or <see cref="ContentReadOutcome.NotFound"/> (404).
    /// </summary>
    private async Task<(ContentReadOutcome Outcome, Snapshot? Snapshot)> LoadAsync(string? zone, CancellationToken cancellationToken)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return (ContentReadOutcome.ScopeUnresolved, null);
        }

        var zoneList = await _zones.ListAsync(cancellationToken);
        if (zoneList.Outcome != WeatherZoneOutcome.Ok || zoneList.Value is not { } zones)
        {
            return (ContentReadOutcome.ScopeUnresolved, null);
        }

        var requested = zone?.Trim();
        var selected = string.IsNullOrEmpty(requested)
            ? zones.FirstOrDefault(candidate => candidate.IsDefault)
            : zones.FirstOrDefault(candidate => string.Equals(candidate.Slug, requested, StringComparison.Ordinal));
        if (selected is null)
        {
            return (ContentReadOutcome.NotFound, null);
        }

        var now = _clock.CurrentScenarioTime(exerciseId)
            ?? (await _exerciseFacts.GetAsync(exerciseId, cancellationToken))?.StoredScenarioTime;

        var candidates = await ReadCandidatesAsync(now, cancellationToken);
        var forecasts = candidates
            .Where(candidate => candidate.Item.Kind == ChannelVocabulary.KindForecast)
            .Select(WeatherSiteResolver.ReadForecast)
            .OfType<WeatherForecastCandidate>()
            .ToList();
        var products = WeatherSiteResolver.ResolveStates(
            candidates
                .Where(candidate => candidate.Item.Kind == ChannelVocabulary.KindWeatherProduct)
                .Select(WeatherSiteResolver.ReadProduct)
                .OfType<WeatherProductCandidate>()
                .ToList(),
            now);

        return (ContentReadOutcome.Ok, new Snapshot(
            selected,
            zones,
            now,
            WeatherSiteResolver.CurrentForecast(forecasts, selected.Slug),
            WeatherSiteResolver.ForZone(products, selected.Slug)));
    }

    /// <summary>
    /// ONE query: the newest <see cref="MaxItemsScanned"/> PUBLISHED weather items (both kinds) at or before
    /// <paramref name="now"/> (unbounded when unknown) in ENABLED weather outlets, newest first, participant-safe columns only.
    /// </summary>
    private async Task<IReadOnlyList<WeatherSiteCandidate>> ReadCandidatesAsync(DateTimeOffset? now, CancellationToken cancellationToken)
    {
        var query =
            from item in _db.ContentItems.AsNoTracking()
            join outlet in _db.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
            where item.ChannelId == ChannelVocabulary.Weather
                && (item.Kind == ChannelVocabulary.KindForecast || item.Kind == ChannelVocabulary.KindWeatherProduct)
                && item.Status == ChannelVocabulary.StatusPublished
                && item.PublishedScenarioTime != null
                && outlet.ChannelId == ChannelVocabulary.Weather
                && outlet.Enabled
            select new { item, outlet };

        if (now is { } bound)
        {
            query = query.Where(row => row.item.PublishedScenarioTime <= bound);
        }

        var rows = await query
            .OrderByDescending(row => row.item.PublishedScenarioTime)
            .ThenBy(row => row.item.Id)
            .Take(MaxItemsScanned)
            .Select(row => new
            {
                row.item.Id,
                row.item.Kind,
                row.item.OutletId,
                row.item.Slug,
                row.item.Headline,
                row.item.Dek,
                row.item.Kicker,
                row.item.Category,
                row.item.HeroMediaId,
                row.item.PayloadJson,
                Published = row.item.PublishedScenarioTime!.Value,
                row.item.UpdatedScenarioTime,
                Featured = row.item.FeaturedRank != null,
                OutletChannelId = row.outlet.ChannelId,
                OutletSlug = row.outlet.Slug,
                OutletName = row.outlet.Name,
                OutletSkinKey = row.outlet.SkinKey,
            })
            .ToListAsync(cancellationToken);

        var outlets = new Dictionary<Guid, Outlet>();
        var candidates = new List<WeatherSiteCandidate>(rows.Count);
        foreach (var row in rows)
        {
            if (!outlets.TryGetValue(row.OutletId, out var outlet))
            {
                outlet = new Outlet
                {
                    Id = row.OutletId,
                    ChannelId = row.OutletChannelId,
                    Slug = row.OutletSlug,
                    Name = row.OutletName,
                    SkinKey = row.OutletSkinKey,
                    Enabled = true,
                };
                outlets[row.OutletId] = outlet;
            }

            // A detached, participant-safe stand-in for the projector, which reads only these columns. The staff-only
            // columns were never selected; the required ones are filled with inert values nothing downstream reads.
            var item = new ContentItem
            {
                Id = row.Id,
                ChannelId = ChannelVocabulary.Weather,
                Kind = row.Kind,
                OutletId = row.OutletId,
                Slug = row.Slug,
                Status = ChannelVocabulary.StatusPublished,
                Headline = row.Headline,
                Dek = row.Dek,
                Kicker = row.Kicker,
                Category = row.Category,
                HeroMediaId = row.HeroMediaId,
                PublishedScenarioTime = row.Published,
                UpdatedScenarioTime = row.UpdatedScenarioTime,
                FeaturedRank = row.Featured ? 0 : null,
                CreatedScenarioTime = row.Published,
                CreatedWallClock = default,
                Origin = string.Empty,
                ActingHumanId = string.Empty,
            };

            candidates.Add(new WeatherSiteCandidate(
                item,
                outlet,
                ContentPermalinks.Build(ChannelVocabulary.Weather, outlet.Slug, item.Slug),
                row.Published,
                ProjectPayload(row.Kind, row.PayloadJson)));
        }

        return candidates;
    }

    /// <summary>
    /// The kind descriptor's <c>ProjectPayload</c> of a stored payload (the projector's rule): a kind with no registered
    /// descriptor, or an unparseable payload, projects to <c>{}</c>, which the resolver drops. Never the stored payload.
    /// </summary>
    private JsonObject ProjectPayload(string kind, string payloadJson)
    {
        var descriptor = _descriptors.FirstOrDefault(d =>
            string.Equals(d.Kind, kind, StringComparison.Ordinal)
            && string.Equals(d.ChannelId, ChannelVocabulary.Weather, StringComparison.Ordinal));
        if (descriptor is null || WeatherKindSupport.TryParseObject(payloadJson) is not { } stored)
        {
            return [];
        }

        return descriptor.ProjectPayload(stored).DeepClone() as JsonObject ?? [];
    }

    /// <summary>One resolved read.</summary>
    private sealed record Snapshot(
        WeatherZoneDto Zone,
        IReadOnlyList<WeatherZoneDto> Zones,
        DateTimeOffset? Now,
        WeatherForecastCandidate? Forecast,
        IReadOnlyList<WeatherResolvedProduct> ZoneProducts);
}
