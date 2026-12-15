namespace Pulse.WebApi.Features.Weather.Read;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Zones;

/// <summary>
/// The Weather Desk read model (weather-source story 03, #754; WX-001/002/003/004/021): the site view and the widget summary,
/// resolved at the exercise's SCENARIO now. Read-only: nothing is written and no telemetry is emitted on a GET (views are
/// client-reported, F15, exactly like <see cref="ContentReadService"/>). Scoped, over the request's <see cref="PulseDbContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (XC-001/COR-001).</b> The exercise comes ONLY from the server-resolved <see cref="IExerciseContext"/>; every
/// query runs through the central exercise + soft-delete filter (the raw-SQL sources of <see cref="WeatherCandidateQueries"/>
/// are composed as subqueries under it). An unresolved scope fails closed (<see cref="ContentReadOutcome.ScopeUnresolved"/>,
/// a 401; the channel gate answers first with its 404). An unknown zone, another exercise's zone and an exercise with no zone
/// are all the same <see cref="ContentReadOutcome.NotFound"/>.
/// </para>
/// <para>
/// <b>Scenario now (COR-053).</b> <see cref="IExerciseClock.CurrentScenarioTime"/>, falling back to the exercise's stored
/// scenario instant; never the wall clock. With neither, the view is unbounded in time and product states are not
/// time-resolved (<see cref="WeatherSiteResolver"/>). A time jump therefore SNAPS the view on the next read (WX-002).
/// </para>
/// <para>
/// <b>Participant projection only (XC-002).</b> The item reads select participant-safe columns only (no origin, acting human,
/// wall clock, inject, external ref, publish options, rank or body). Payloads go through the shared
/// <see cref="ParticipantPayloadProjection"/> (fails closed to <c>{}</c>, so one bad row never fails the read), list rows
/// through <see cref="ParticipantContentProjector.ToSummariesAsync"/> (whose <c>payload</c> is that same projection).
/// </para>
/// <para>
/// <b>Bounded and correct (reviews H-2, M-3).</b> No shared "newest N" window: (1) EVERY product in effect or pending at now
/// is loaded (never dropped; the set is what is in force, not what is recent); (2) site only, the newest
/// <see cref="MaxRecentProducts"/> products for the historic context; (3) every superseder of a product loaded by (1) or (2),
/// and only those, so nothing listed can be shown current while its superseder exists; (4) the zone's forecasts only, the
/// newest <see cref="ForecastProbe"/>. Only (1) and (2) are listed or counted; (3) only retires. With a known now: summary =
/// 4 queries (zones, products, superseders, forecasts); site = 6 (+ history, + the projector's media-row read); (3) is
/// skipped when nothing is loaded. One asset read more when a listed product has media; one exercise-row read more when the
/// clock has not started. With no known now, (1) loads every product and (2), (3) are skipped.
/// </para>
/// </remarks>
public sealed class WeatherReadService
{
    /// <summary>The newest products the site reads for its historic context (site only; nothing in force depends on it).</summary>
    public const int MaxRecentProducts = 100;

    /// <summary>The newest forecasts of the selected zone read (the current one is the newest that projects).</summary>
    public const int ForecastProbe = 5;

    /// <summary>The cap on historic products (expired, cancelled, superseded, cancel notices) listed on the site.</summary>
    public const int MaxHistoricProducts = 10;

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly WeatherZoneService _zones;
    private readonly ParticipantContentProjector _projector;
    private readonly IReadOnlyList<IContentKindDescriptor> _descriptors;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly ILogger<WeatherReadService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The scoped context.</param>
    /// <param name="exerciseContext">The request's resolved exercise.</param>
    /// <param name="zones">The zone service (its participant list is the zone read, default normalization included).</param>
    /// <param name="projector">The foundation participant projector (list rows).</param>
    /// <param name="descriptors">The registered content kinds (their <c>ProjectPayload</c>).</param>
    /// <param name="clock">The native per-exercise scenario clock.</param>
    /// <param name="exerciseFacts">The exercise-row read (the stored scenario instant fallback).</param>
    /// <param name="logger">Where a throwing payload projection is reported (item id and kind only).</param>
    public WeatherReadService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        WeatherZoneService zones,
        ParticipantContentProjector projector,
        IEnumerable<IContentKindDescriptor> descriptors,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts,
        ILogger<WeatherReadService> logger)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(zones);
        ArgumentNullException.ThrowIfNull(projector);
        ArgumentNullException.ThrowIfNull(descriptors);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _exerciseContext = exerciseContext;
        _zones = zones;
        _projector = projector;
        _descriptors = descriptors.ToList();
        _clock = clock;
        _exerciseFacts = exerciseFacts;
        _logger = logger;
    }

    /// <summary><c>GET /api/weather/site?zone=</c>: the site view for one zone at scenario now.</summary>
    /// <param name="zone">The zone slug, or null/blank for the default zone.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The view, the one 404, or the fail-closed 401.</returns>
    public async Task<ContentReadResult<WeatherSiteDto>> GetSiteAsync(string? zone, CancellationToken cancellationToken = default)
    {
        var (outcome, snapshot) = await LoadAsync(zone, includeHistory: true, cancellationToken);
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
                State = product.State,
                SupersededBy = product.SupersededBy is { } by
                    ? new WeatherSupersededByDto { Permalink = by.Source.Permalink, Action = by.Product.Action }
                    : null,
            }).ToList(),
        });
    }

    /// <summary><c>GET /api/weather/summary?zone=</c>: the widget summary for one zone at scenario now (WX-021).</summary>
    /// <param name="zone">The zone slug, or null/blank for the default zone.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The summary, the one 404, or the fail-closed 401.</returns>
    public async Task<ContentReadResult<WeatherSummaryDto>> GetSummaryAsync(string? zone, CancellationToken cancellationToken = default)
    {
        var (outcome, snapshot) = await LoadAsync(zone, includeHistory: false, cancellationToken);
        if (snapshot is null)
        {
            return outcome == ContentReadOutcome.ScopeUnresolved
                ? ContentReadResult.ScopeUnresolved<WeatherSummaryDto>()
                : ContentReadResult.NotFound<WeatherSummaryDto>();
        }

        var active = snapshot.ZoneProducts.Where(WeatherSiteResolver.IsActiveAlert).ToList();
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
    /// The shared read: scope, zones, the selected zone, scenario now, the candidate rows and their resolution. Null snapshot
    /// with <see cref="ContentReadOutcome.ScopeUnresolved"/> (401) or <see cref="ContentReadOutcome.NotFound"/> (404).
    /// </summary>
    private async Task<(ContentReadOutcome Outcome, Snapshot? Snapshot)> LoadAsync(
        string? zone, bool includeHistory, CancellationToken cancellationToken)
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

        // (1) Everything in force or pending: never bounded by a count. With no known now, every product.
        var productRows = (await ReadRowsAsync(
                WeatherCandidateQueries.ProductSource(_db, now), ChannelVocabulary.KindWeatherProduct, now, take: null, cancellationToken))
            .Where(row => WeatherCandidateQueries.KeepProductRow(row.PayloadJson, now))
            .ToList();
        var loaded = productRows.Select(row => row.Id).ToHashSet();

        // (2) Site only: recent products for the historic context (already all loaded when now is unknown).
        if (includeHistory && now is not null)
        {
            productRows.AddRange((await ReadRowsAsync(
                    _db.ContentItems, ChannelVocabulary.KindWeatherProduct, now, MaxRecentProducts, cancellationToken))
                .Where(row => loaded.Add(row.Id)));
        }

        var listed = productRows
            .Select(ToCandidate)
            .Select(source => ReadOrLog(source, WeatherSiteResolver.ReadProduct))
            .OfType<WeatherProductCandidate>()
            .ToList();

        // (3) Every superseder of a loaded product, and only those: no count bound, so a product in force can never be shown
        // current while its superseder exists (already all loaded when now is unknown).
        var supersedersOnly = new List<WeatherProductCandidate>();
        if (now is not null && listed.Count > 0)
        {
            var permalinks = listed.Select(product => product.Source.Permalink).ToHashSet(StringComparer.Ordinal);
            supersedersOnly = (await ReadRowsAsync(
                    WeatherCandidateQueries.SupersederSource(_db, permalinks), ChannelVocabulary.KindWeatherProduct, now, take: null, cancellationToken))
                .Where(row => !loaded.Contains(row.Id) && WeatherCandidateQueries.IsSupersederOf(row.PayloadJson, permalinks))
                .Select(ToCandidate)
                .Select(source => ReadOrLog(source, WeatherSiteResolver.ReadProduct))
                .OfType<WeatherProductCandidate>()
                .ToList();
        }

        // (4) This zone's forecasts only. In SQL the zone filter precedes the probe bound; in memory it is applied here, before
        // the same bound, so both providers read the same rows.
        var sqlFilters = WeatherCandidateQueries.UsesSqlJsonFilters(_db);
        var forecasts = (await ReadRowsAsync(
                WeatherCandidateQueries.ForecastSource(_db, selected.Slug),
                ChannelVocabulary.KindForecast,
                now,
                sqlFilters ? ForecastProbe : null,
                cancellationToken))
            .Where(row => WeatherCandidateQueries.IsForecastForZone(row.PayloadJson, selected.Slug))
            .Take(ForecastProbe)
            .Select(ToCandidate)
            .Select(source => ReadOrLog(source, WeatherSiteResolver.ReadForecast))
            .OfType<WeatherForecastCandidate>()
            .ToList();
        var products = WeatherSiteResolver.ResolveStates(listed, supersedersOnly, now);

        return (ContentReadOutcome.Ok, new Snapshot(
            selected,
            zones,
            now,
            WeatherSiteResolver.CurrentForecast(forecasts, selected.Slug),
            WeatherSiteResolver.ForZone(products, selected.Slug)));
    }

    /// <summary>
    /// ONE query: PUBLISHED items of <paramref name="kind"/> from <paramref name="source"/> at or before <paramref name="now"/>
    /// (unbounded when unknown) in ENABLED weather outlets, newest first (database order; the meaningful final order is
    /// <see cref="WeatherSiteResolver.NewestFirst"/>), participant-safe columns only, at most <paramref name="take"/>.
    /// </summary>
    private async Task<List<ItemRow>> ReadRowsAsync(
        IQueryable<ContentItem> source, string kind, DateTimeOffset? now, int? take, CancellationToken cancellationToken)
    {
        var query =
            from item in source.AsNoTracking()
            join outlet in _db.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
            where item.ChannelId == ChannelVocabulary.Weather
                && item.Kind == kind
                && item.Status == ChannelVocabulary.StatusPublished
                && item.PublishedScenarioTime != null
                && outlet.ChannelId == ChannelVocabulary.Weather
                && outlet.Enabled
            select new { item, outlet };

        if (now is { } bound)
        {
            query = query.Where(row => row.item.PublishedScenarioTime <= bound);
        }

        query = query
            .OrderByDescending(row => row.item.PublishedScenarioTime)
            .ThenByDescending(row => row.item.CreatedScenarioTime)
            .ThenBy(row => row.item.Id);
        if (take is { } limit)
        {
            query = query.Take(limit);
        }

        return await query
            .Select(row => new ItemRow(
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
                row.item.PublishedScenarioTime!.Value,
                row.item.CreatedScenarioTime,
                row.item.UpdatedScenarioTime,
                row.item.FeaturedRank != null,
                row.outlet.ChannelId,
                row.outlet.Slug,
                row.outlet.Name,
                row.outlet.SkinKey))
            .ToListAsync(cancellationToken);
    }

    /// <summary>
    /// A detached, participant-safe stand-in for the projector (which reads only these columns, <c>PayloadJson</c> included,
    /// for <c>summary.payload</c>) and the candidate's one payload projection. The staff-only columns were never selected; the
    /// required ones are filled with inert values nothing downstream reads.
    /// </summary>
    private WeatherSiteCandidate ToCandidate(ItemRow row)
    {
        var outlet = new Outlet
        {
            Id = row.OutletId,
            ChannelId = row.OutletChannelId,
            Slug = row.OutletSlug,
            Name = row.OutletName,
            SkinKey = row.OutletSkinKey,
            Enabled = true,
        };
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
            PayloadJson = row.PayloadJson,
            PublishedScenarioTime = row.Published,
            UpdatedScenarioTime = row.UpdatedScenarioTime,
            FeaturedRank = row.Featured ? 0 : null,
            CreatedScenarioTime = row.Created,
            CreatedWallClock = default,
            Origin = string.Empty,
            ActingHumanId = string.Empty,
        };

        return new WeatherSiteCandidate(
            item,
            outlet,
            ContentPermalinks.Build(ChannelVocabulary.Weather, outlet.Slug, item.Slug),
            row.Published,
            ParticipantPayloadProjection.Project(_descriptors, item, _logger));
    }

    /// <summary>
    /// Reads one candidate; a row whose projection does not read as the contract shape is dropped (fail closed) and logged
    /// as a warning with its id and kind only, never payload content. Each row is read once per request, so once per item.
    /// </summary>
    private T? ReadOrLog<T>(WeatherSiteCandidate source, Func<WeatherSiteCandidate, T?> read)
        where T : class
    {
        var candidate = read(source);
        if (candidate is null)
        {
            LogDropped(_logger, source.Item.Id, source.Item.Kind, null);
        }

        return candidate;
    }

    private static readonly Action<ILogger, Guid, string, Exception?> LogDropped = LoggerMessage.Define<Guid, string>(
        LogLevel.Warning,
        new EventId(7540, "WeatherReadRowDropped"),
        "Weather read dropped content item {ItemId} of kind {Kind}: its participant projection does not read as the contract shape.");

    /// <summary>The participant-safe columns of one item and its outlet.</summary>
    private sealed record ItemRow(
        Guid Id,
        string Kind,
        Guid OutletId,
        string Slug,
        string Headline,
        string? Dek,
        string? Kicker,
        string? Category,
        Guid? HeroMediaId,
        string PayloadJson,
        DateTimeOffset Published,
        DateTimeOffset Created,
        DateTimeOffset? UpdatedScenarioTime,
        bool Featured,
        string OutletChannelId,
        string OutletSlug,
        string OutletName,
        string OutletSkinKey);

    /// <summary>One resolved read.</summary>
    private sealed record Snapshot(
        WeatherZoneDto Zone,
        IReadOnlyList<WeatherZoneDto> Zones,
        DateTimeOffset? Now,
        WeatherForecastCandidate? Forecast,
        IReadOnlyList<WeatherResolvedProduct> ZoneProducts);
}
