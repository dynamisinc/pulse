namespace Pulse.WebApi.Features.Weather.Read;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// The ONE candidate load of the Weather Desk (weather-source story 03, reviews H-2 / M-3): the scenario now, the published
/// product and forecast rows as the site reads them, and their participant projections. Shared by the site read
/// (<see cref="WeatherReadService"/>) and the zone delete guard (story 02 / 13: a zone cannot be deleted while a product in
/// force names it), so "what the site shows as current" and "what blocks a delete" are the same rule and cannot drift.
/// </summary>
/// <remarks>
/// Not a DI service: each consumer builds one over its own request-scoped <see cref="PulseDbContext"/>. Every query runs
/// through the central exercise + soft-delete filter (the raw-SQL sources of <see cref="WeatherCandidateQueries"/> are composed
/// as subqueries under it), so another exercise's rows are never loaded (XC-001). Participant-safe columns only (XC-002).
/// </remarks>
internal sealed class WeatherCandidateLoader
{
    private static readonly Action<ILogger, Guid, string, Exception?> LogDropped = LoggerMessage.Define<Guid, string>(
        LogLevel.Warning,
        new EventId(7540, "WeatherReadRowDropped"),
        "Weather read dropped content item {ItemId} of kind {Kind}: its participant projection does not read as the contract shape.");

    private readonly PulseDbContext _db;
    private readonly IReadOnlyList<IContentKindDescriptor> _descriptors;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly ILogger _logger;

    /// <summary>Creates the loader.</summary>
    /// <param name="db">The request's scoped context.</param>
    /// <param name="descriptors">The registered content kinds (their <c>ProjectPayload</c>).</param>
    /// <param name="clock">The native per-exercise scenario clock.</param>
    /// <param name="exerciseFacts">The exercise-row read (the stored scenario instant fallback).</param>
    /// <param name="logger">Where a dropped row is reported (item id and kind only).</param>
    public WeatherCandidateLoader(
        PulseDbContext db,
        IReadOnlyList<IContentKindDescriptor> descriptors,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts,
        ILogger logger)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(descriptors);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _descriptors = descriptors;
        _clock = clock;
        _exerciseFacts = exerciseFacts;
        _logger = logger;
    }

    /// <summary>
    /// The site's scenario now (COR-053): the native clock, falling back to the exercise's stored scenario instant; never the
    /// wall clock. Null when neither is known (product states are then not time-resolved).
    /// </summary>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The scenario now, or null.</returns>
    public async Task<DateTimeOffset?> ScenarioNowAsync(Guid exerciseId, CancellationToken cancellationToken) =>
        _clock.CurrentScenarioTime(exerciseId)
        ?? (await _exerciseFacts.GetAsync(exerciseId, cancellationToken))?.StoredScenarioTime;

    /// <summary>
    /// The products the Weather Desk site lists as CURRENT for <paramref name="zoneSlug"/> right now, in site order: exactly
    /// the site's current group (<see cref="WeatherSiteResolver.SiteOrder"/> with no historic tail, i.e.
    /// <see cref="WeatherSiteResolver.IsCurrent"/>: not superseded, not a cancel notice, <c>active</c> or <c>pending</c>), over
    /// the same load as the widget summary (steps 1 and 3) and the same <see cref="WeatherSiteResolver.ResolveStates"/> +
    /// <see cref="WeatherSiteResolver.ForZone"/>. A retracted product is never a candidate. The zone delete guard uses it, so
    /// a zone the site still shows a warning in cannot be deleted. Queries: the products in force, then their superseders
    /// (skipped when none is in force), plus the exercise-row read when the clock has not started.
    /// </summary>
    /// <param name="exerciseId">The resolved exercise (the scope the context already filters on).</param>
    /// <param name="zoneSlug">The zone slug (ordinal).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The current products naming the zone, most severe first.</returns>
    public async Task<IReadOnlyList<WeatherResolvedProduct>> CurrentProductsForZoneAsync(
        Guid exerciseId, string zoneSlug, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(zoneSlug);
        var now = await ScenarioNowAsync(exerciseId, cancellationToken);
        var loaded = new HashSet<Guid>();
        var listed = await InForceProductsAsync(now, loaded, cancellationToken);
        var supersedersOnly = await SupersedersOfAsync(now, listed, loaded, cancellationToken);
        var zoneProducts = WeatherSiteResolver.ForZone(WeatherSiteResolver.ResolveStates(listed, supersedersOnly, now), zoneSlug);
        return WeatherSiteResolver.SiteOrder(zoneProducts, maxHistoric: 0);
    }

    /// <summary>
    /// Step (1) of the bounded load: EVERY product in effect or pending at <paramref name="now"/> (never bounded by a count;
    /// with no known now, every product), as candidates. Rows are added to <paramref name="loaded"/>.
    /// </summary>
    /// <param name="now">The scenario now, or null.</param>
    /// <param name="loaded">The ids loaded so far (filled in).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The candidates.</returns>
    public async Task<List<WeatherProductCandidate>> InForceProductsAsync(
        DateTimeOffset? now, HashSet<Guid> loaded, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(loaded);
        var rows = (await ReadRowsAsync(
                WeatherCandidateQueries.ProductSource(_db, now), ChannelVocabulary.KindWeatherProduct, now, take: null, cancellationToken))
            .Where(row => WeatherCandidateQueries.KeepProductRow(row.PayloadJson, now))
            .Where(row => loaded.Add(row.Id))
            .ToList();
        return ToProducts(rows);
    }

    /// <summary>
    /// Step (2), site only: the newest <paramref name="take"/> products for the historic context, minus those already in
    /// <paramref name="loaded"/> (to which they are added).
    /// </summary>
    /// <param name="now">The scenario now.</param>
    /// <param name="take">The bound.</param>
    /// <param name="loaded">The ids loaded so far (filled in).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The candidates.</returns>
    public async Task<List<WeatherProductCandidate>> RecentProductsAsync(
        DateTimeOffset now, int take, HashSet<Guid> loaded, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(loaded);
        var rows = (await ReadRowsAsync(_db.ContentItems, ChannelVocabulary.KindWeatherProduct, now, take, cancellationToken))
            .Where(row => loaded.Add(row.Id))
            .ToList();
        return ToProducts(rows);
    }

    /// <summary>
    /// Step (3): every superseder of <paramref name="products"/>, and only those, not already in <paramref name="loaded"/>.
    /// No count bound, so a product can never be shown current while its superseder exists. Skipped (no query) when nothing
    /// is given or when <paramref name="now"/> is unknown (step 1 then already loaded every product).
    /// </summary>
    /// <param name="now">The scenario now, or null.</param>
    /// <param name="products">The products whose superseders are wanted.</param>
    /// <param name="loaded">The ids already loaded.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The superseder candidates.</returns>
    public async Task<List<WeatherProductCandidate>> SupersedersOfAsync(
        DateTimeOffset? now,
        IReadOnlyCollection<WeatherProductCandidate> products,
        IReadOnlySet<Guid> loaded,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(products);
        ArgumentNullException.ThrowIfNull(loaded);
        if (now is null || products.Count == 0)
        {
            return [];
        }

        var permalinks = products.Select(product => product.Source.Permalink).ToHashSet(StringComparer.Ordinal);
        var rows = (await ReadRowsAsync(
                WeatherCandidateQueries.SupersederSource(_db, permalinks), ChannelVocabulary.KindWeatherProduct, now, take: null, cancellationToken))
            .Where(row => !loaded.Contains(row.Id) && WeatherCandidateQueries.IsSupersederOf(row.PayloadJson, permalinks))
            .ToList();
        return ToProducts(rows);
    }

    /// <summary>
    /// Step (4): the newest <paramref name="probe"/> forecasts of <paramref name="zoneSlug"/>. In SQL the zone filter precedes
    /// the probe bound; in memory it is applied here, before the same bound, so both providers read the same rows.
    /// </summary>
    /// <param name="zoneSlug">The zone.</param>
    /// <param name="now">The scenario now, or null.</param>
    /// <param name="probe">The bound.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The forecast candidates.</returns>
    public async Task<List<WeatherForecastCandidate>> ForecastsAsync(
        string zoneSlug, DateTimeOffset? now, int probe, CancellationToken cancellationToken)
    {
        var sqlFilters = WeatherCandidateQueries.UsesSqlJsonFilters(_db);
        return (await ReadRowsAsync(
                WeatherCandidateQueries.ForecastSource(_db, zoneSlug),
                ChannelVocabulary.KindForecast,
                now,
                sqlFilters ? probe : null,
                cancellationToken))
            .Where(row => WeatherCandidateQueries.IsForecastForZone(row.PayloadJson, zoneSlug))
            .Take(probe)
            .Select(ToCandidate)
            .Select(source => ReadOrLog(source, WeatherSiteResolver.ReadForecast))
            .OfType<WeatherForecastCandidate>()
            .ToList();
    }

    private List<WeatherProductCandidate> ToProducts(IEnumerable<ItemRow> rows) =>
        rows
            .Select(ToCandidate)
            .Select(source => ReadOrLog(source, WeatherSiteResolver.ReadProduct))
            .OfType<WeatherProductCandidate>()
            .ToList();

    /// <summary>
    /// ONE query: PUBLISHED items of <paramref name="kind"/> from <paramref name="source"/> at or before <paramref name="now"/>
    /// (unbounded when unknown) in ENABLED weather outlets, newest first (database order; the meaningful final order is
    /// <see cref="WeatherSiteResolver.NewestFirst"/>), participant-safe columns only, at most <paramref name="take"/>. A
    /// retracted, draft, scheduled or soft-deleted item is never read.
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
}
