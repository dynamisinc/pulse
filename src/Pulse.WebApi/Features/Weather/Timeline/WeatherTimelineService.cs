namespace Pulse.WebApi.Features.Weather.Timeline;

using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// The staff weather timeline read model (weather-source story 05, #756; WX-002/003): every weather <c>ContentItem</c> of the
/// exercise (products and forecasts, any status except soft-deleted) in scenario-time order, with the scenario "now" marker.
/// The timeline IS the scheduled content (F05 publishes it); this only reads it. Read-only: nothing is written and no
/// telemetry is emitted. Scoped, over the request's <see cref="PulseDbContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (XC-001).</b> The exercise comes ONLY from the server-resolved <see cref="IExerciseContext"/>; the one item
/// read runs through the central exercise + soft-delete filter and restates the exercise predicate. No scope = a fail-closed
/// <c>401</c>. The route is staff-only (the endpoint's filters).
/// </para>
/// <para>
/// <b>Scenario now (COR-053).</b> <see cref="IExerciseClock.CurrentScenarioTime"/>, else the exercise's stored scenario
/// instant, else unknown (null): never the wall clock. The wall clock appears only as the staff <c>nowWallClock</c> pair.
/// </para>
/// <para>
/// <b>State and supersession are story 03's rules</b> (<see cref="WeatherSiteResolver"/>, through
/// <see cref="WeatherTimelineCandidates"/>), resolved over every loaded product of every zone BEFORE the zone and window
/// filters, so a row's state is the one the site shows.
/// </para>
/// <para>
/// <b>Flags.</b> <c>ahead_of_clock</c>: a published item whose publish instant is after scenario now (a backward jump; the
/// site excludes it, D-03-4). <c>manual</c>: a published or retracted item that was published ad hoc rather than by its
/// schedule or an inject. The publish path is derived from the stored columns: an inject publish stamps
/// <c>InjectId</c> (or the item has origin <c>inject</c>); the F05 runner publishes a scheduled item AT its own scheduled
/// instant (its time-jump rule), and the funnel keeps <c>ScheduledScenarioTime</c> on publish, so a scheduled publish has
/// <c>PublishedScenarioTime &gt;= ScheduledScenarioTime</c>. Anything else (never scheduled, unscheduled first, or published
/// before its scheduled instant) is <c>manual</c>. Known limit: a staff "publish now" of an item that is already overdue
/// (only possible while the world is frozen) reads as scheduled.
/// </para>
/// <para>
/// <b>Bounded, and nothing in force is ever dropped (Gate 1 H-2).</b> Story 03's load shape: (1) every product not yet
/// expired at scenario now (any status), uncapped; (2) the remainder (forecasts, expired products), newest-created first,
/// capped at <see cref="MaxItems"/>, which alone sets <c>truncated</c>; (3) every eligible superseder of a listed product
/// that is not itself listed, uncapped and used only to resolve state. Three item queries plus at most one exercise-row read
/// when the clock has not started. Zone and window filters apply in memory, because the zone is inside the opaque payload and
/// supersession must see every zone.
/// </para>
/// <para>
/// <b>Disabled outlets.</b> An item in a disabled outlet is listed with the <c>disabled_outlet</c> flag; the site does not
/// read it, so it retires nothing (Gate 1 M-3).
/// </para>
/// </remarks>
public sealed partial class WeatherTimelineService
{
    /// <summary>
    /// The most forecasts and expired products one read returns (products not yet expired are never capped); beyond it the
    /// oldest-created are left out and <c>truncated</c> is set.
    /// </summary>
    public const int MaxItems = 500;

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly IReadOnlyList<IContentKindDescriptor> _descriptors;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly TimeProvider _time;
    private readonly ILogger<WeatherTimelineService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The scoped context.</param>
    /// <param name="exerciseContext">The request's resolved exercise (the only scope source).</param>
    /// <param name="descriptors">The registered content kinds (their <c>ProjectPayload</c>, the shared read path).</param>
    /// <param name="clock">The native per-exercise scenario clock.</param>
    /// <param name="exerciseFacts">The exercise-row read (the stored scenario instant fallback).</param>
    /// <param name="logger">Where a throwing payload projection is reported (item id and kind only).</param>
    /// <param name="time">The wall clock for <c>nowWallClock</c>; <see cref="TimeProvider.System"/> when absent.</param>
    public WeatherTimelineService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        IEnumerable<IContentKindDescriptor> descriptors,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts,
        ILogger<WeatherTimelineService> logger,
        TimeProvider? time = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(descriptors);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _exerciseContext = exerciseContext;
        _descriptors = descriptors.ToList();
        _clock = clock;
        _exerciseFacts = exerciseFacts;
        _logger = logger;
        _time = time ?? TimeProvider.System;
    }

    /// <summary><c>GET /api/weather/timeline?zone=&amp;from=&amp;to=</c>.</summary>
    /// <param name="zone">A zone slug: only items naming it. Null/blank = every item.</param>
    /// <param name="from">An inclusive lower scenario-time bound (ISO-8601 with an offset); null = none.</param>
    /// <param name="to">An inclusive upper scenario-time bound; null = none. With either bound, untimed drafts are left out.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The timeline, a 400 for a malformed filter, or the fail-closed 401.</returns>
    public async Task<WeatherTimelineResult<WeatherTimelineDto>> GetTimelineAsync(
        string? zone, string? from, string? to, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return WeatherTimelineResult.Unauthorized<WeatherTimelineDto>();
        }

        var zoneFilter = string.IsNullOrWhiteSpace(zone) ? null : zone.Trim();
        var errors = new List<string>();
        if (zoneFilter is not null && !ChannelVocabulary.IsSlug(zoneFilter))
        {
            errors.Add("zone must be a zone slug ([a-z0-9-]{1,80}).");
        }

        var lower = ParseBound(from, "from", errors);
        var upper = ParseBound(to, "to", errors);
        if (lower is { } l && upper is { } u && l > u)
        {
            errors.Add("from must not be after to.");
        }

        if (errors.Count > 0)
        {
            return WeatherTimelineResult.Invalid<WeatherTimelineDto>([.. errors]);
        }

        var wallNow = _time.GetUtcNow();
        var now = _clock.CurrentScenarioTime(exerciseId)
            ?? (await _exerciseFacts.GetAsync(exerciseId, cancellationToken))?.StoredScenarioTime;

        // (1) Every product not yet expired at now (in force, pending, or any draft / scheduled one still ahead): NEVER bounded
        // by a count, so nothing in force can be pushed out by later items (Gate 1 H-2). With no known now, every product.
        var listedRows = (await RowQuery(WeatherCandidateQueries.ProductSource(_db, now), exerciseId, includeForecasts: false)
                .ToListAsync(cancellationToken))
            .Where(row => WeatherCandidateQueries.KeepProductRow(row.PayloadJson, now))
            .ToList();
        var loaded = listedRows.Select(row => row.Id).ToHashSet();

        // (2) The remainder (forecasts, expired products), newest-created first, capped at MaxItems; `truncated` is about this
        // remainder only. Over-fetching by the step-1 count means the cap still sees MaxItems + 1 remainder rows when they exist.
        var remainder = (await RowQuery(_db.ContentItems, exerciseId, includeForecasts: true)
                .Take(MaxItems + 1 + loaded.Count)
                .ToListAsync(cancellationToken))
            .Where(row => !loaded.Contains(row.Id))
            .ToList();
        var truncated = remainder.Count > MaxItems;
        listedRows.AddRange(remainder.Take(MaxItems));

        var entries = listedRows.Select(Read).ToList();
        var products = entries.Where(entry => entry.Product is not null).ToList();

        // (3) Every superseder of a listed product that is not itself listed (it can only be an older-created, expired row past
        // the cap): uncapped, resolution only, never listed. Only eligible superseders (CanSupersede) may retire anything.
        var supersedersOnly = await SupersedersOnlyAsync(exerciseId, products, now, cancellationToken);
        var resolved = WeatherTimelineCandidates.Resolve(
            [.. products.Select(entry => (entry.Product!, WeatherTimelineCandidates.CanSupersede(entry.Row, now)))], supersedersOnly, now);
        var states = products
            .Select((entry, index) => (entry.Row.Id, Resolution: resolved[index]))
            .ToDictionary(pair => pair.Id, pair => pair.Resolution);

        var items = entries
            .Select(entry => (entry, Time: entry.Row.Published ?? entry.Row.Scheduled))
            .Where(pair => zoneFilter is null || pair.entry.Zones.Contains(zoneFilter, StringComparer.Ordinal))
            .Where(pair => (lower is null && upper is null)
                || (pair.Time is { } at && (lower is not { } min || at >= min) && (upper is not { } max || at <= max)))
            .OrderBy(pair => pair.Time is null ? 1 : 0)
            .ThenBy(pair => pair.Time)
            .ThenBy(pair => pair.entry.Row.Created)
            .ThenBy(pair => pair.entry.Row.Slug, StringComparer.Ordinal)
            .ThenBy(pair => pair.entry.Row.Id)
            .Select(pair => ToDto(pair.entry, pair.Time, states.GetValueOrDefault(pair.entry.Row.Id), now))
            .ToList();

        return WeatherTimelineResult.Ok(new WeatherTimelineDto
        {
            NowScenarioTime = now is { } scenarioNow ? ContentProjector.Iso(scenarioNow) : null,
            NowWallClock = ContentProjector.Iso(wallNow),
            Items = items,
            Truncated = truncated,
        });
    }

    /// <summary>
    /// The staff columns of the exercise's weather items from <paramref name="source"/> (products, plus forecasts when asked),
    /// joined to their outlet, newest-created first. The central exercise + soft-delete filter applies and the exercise
    /// predicate is restated.
    /// </summary>
    private IQueryable<WeatherTimelineRow> RowQuery(IQueryable<ContentItem> source, Guid exerciseId, bool includeForecasts) =>
        from item in source.AsNoTracking()
        join outlet in _db.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
        where item.ExerciseId == exerciseId
            && item.ChannelId == ChannelVocabulary.Weather
            && (item.Kind == ChannelVocabulary.KindWeatherProduct || (includeForecasts && item.Kind == ChannelVocabulary.KindForecast))
        orderby item.CreatedScenarioTime descending, item.Id
        select new WeatherTimelineRow(
            item.Id,
            item.ChannelId,
            item.Kind,
            item.OutletId,
            outlet.Slug,
            item.Slug,
            item.Status,
            item.Headline,
            item.PayloadJson,
            item.ScheduledScenarioTime,
            item.PublishedScenarioTime,
            item.CreatedScenarioTime,
            item.Origin,
            item.InjectId,
            item.LastError,
            outlet.Enabled && outlet.ChannelId == ChannelVocabulary.Weather);

    /// <summary>
    /// Story 03's step 3 (<see cref="WeatherCandidateQueries.SupersederSource"/> plus the exact
    /// <see cref="WeatherCandidateQueries.IsSupersederOf"/>): every product naming a listed product's permalink that is not
    /// listed itself and may supersede. ONE query, bounded by the products that name a listed one.
    /// </summary>
    private async Task<IReadOnlyList<WeatherProductCandidate>> SupersedersOnlyAsync(
        Guid exerciseId, IReadOnlyList<Entry> products, DateTimeOffset? now, CancellationToken cancellationToken)
    {
        if (products.Count == 0)
        {
            return [];
        }

        var listed = products.Select(entry => entry.Row.Id).ToHashSet();
        var permalinks = products.Select(entry => entry.Product!.Source.Permalink).ToHashSet(StringComparer.Ordinal);
        var rows = await RowQuery(WeatherCandidateQueries.SupersederSource(_db, permalinks), exerciseId, includeForecasts: false)
            .ToListAsync(cancellationToken);
        return [.. rows
            .Where(row => !listed.Contains(row.Id)
                && WeatherTimelineCandidates.CanSupersede(row, now)
                && WeatherCandidateQueries.IsSupersederOf(row.PayloadJson, permalinks))
            .Select(row => WeatherSiteResolver.ReadProduct(WeatherTimelineCandidates.Source(row, _descriptors, _logger)))
            .OfType<WeatherProductCandidate>()];
    }

    /// <summary>
    /// Whether <paramref name="row"/> was published ad hoc (see the class remarks): published or retracted, not by an inject,
    /// and not at or after its own scheduled instant.
    /// </summary>
    /// <param name="row">The row.</param>
    /// <returns>True for a manual override.</returns>
    internal static bool IsManual(WeatherTimelineRow row)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (row.Published is not { } published
            || row.Status is not (ChannelVocabulary.StatusPublished or ChannelVocabulary.StatusRetracted)
            || row.InjectId is not null
            || row.Origin == ChannelVocabulary.OriginInject)
        {
            return false;
        }

        return row.Scheduled is not { } scheduled || published < scheduled;
    }

    /// <summary>Whether <paramref name="row"/> is published after scenario now (a backward jump, D-03-4).</summary>
    /// <param name="row">The row.</param>
    /// <param name="now">The scenario now, or null (then never).</param>
    /// <returns>True when ahead of the clock.</returns>
    internal static bool IsAheadOfClock(WeatherTimelineRow row, DateTimeOffset? now)
    {
        ArgumentNullException.ThrowIfNull(row);
        return now is { } at && row.Status == ChannelVocabulary.StatusPublished && row.Published is { } published && published > at;
    }

    private Entry Read(WeatherTimelineRow row)
    {
        var source = WeatherTimelineCandidates.Source(row, _descriptors, _logger);
        if (row.Kind == ChannelVocabulary.KindForecast)
        {
            var forecast = WeatherSiteResolver.ReadForecast(source);
            return new Entry(row, null, forecast is null ? [] : [forecast.Forecast.ZoneSlug], null);
        }

        var product = WeatherSiteResolver.ReadProduct(source);
        var stored = WeatherKindSupport.TryParseObject(row.PayloadJson) is { } json
            ? WeatherPayloadReader.ReadProduct(json, fromStore: true, [])
            : null;
        return new Entry(row, product, product?.Product.ZoneSlugs ?? [], stored?.SupersedesContentId);
    }

    private static WeatherTimelineItemDto ToDto(Entry entry, DateTimeOffset? time, WeatherResolvedProduct? resolution, DateTimeOffset? now)
    {
        var row = entry.Row;
        var flags = new List<string>(3);
        if (IsManual(row))
        {
            flags.Add(WeatherTimelineFlags.Manual);
        }

        if (IsAheadOfClock(row, now))
        {
            flags.Add(WeatherTimelineFlags.AheadOfClock);
        }

        if (!row.OutletEnabled)
        {
            flags.Add(WeatherTimelineFlags.DisabledOutlet);
        }

        return new WeatherTimelineItemDto
        {
            Id = row.Id.ToString(),
            Kind = row.Kind,
            ProductType = entry.Product?.Product.ProductType,
            Hazard = entry.Product?.Product.Hazard,
            Action = entry.Product?.Product.Action,
            Zones = entry.Zones,
            Headline = row.Headline,
            Status = row.Status,
            ScenarioTime = time is { } at ? ContentProjector.Iso(at) : null,
            // Only a published row is in the site's world; a retracted, draft or scheduled row has no state (cold review M-1).
            State = row.Status == ChannelVocabulary.StatusPublished ? resolution?.State : null,
            SupersedesContentId = entry.SupersedesContentId?.ToString(),
            SupersededBy = resolution?.SupersededBy is { } by
                ? new WeatherTimelineSupersededByDto { Id = by.Source.Item.Id.ToString(), Action = by.Product.Action }
                : null,
            LastError = row.LastError,
            Flags = flags,
        };
    }

    private static DateTimeOffset? ParseBound(string? value, string name, List<string> errors)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var text = value.Trim();
        if (IsoInstantPattern().IsMatch(text)
            && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.None, out var instant))
        {
            return instant;
        }

        errors.Add($"{name} must be a scenario-time ISO-8601 instant with an offset (URL-encode a '+').");
        return null;
    }

    // The wire convention for every *ScenarioTime (the payload reader's and the TS isIsoScenarioTime): ISO-8601 with an offset.
    [GeneratedRegex(@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,7})?)?(?:Z|[+-][0-9]{2}:[0-9]{2})\z", RegexOptions.CultureInvariant)]
    private static partial Regex IsoInstantPattern();

    /// <summary>One loaded item: the row, its product candidate (products that read), its zones and stored supersession id.</summary>
    private sealed record Entry(
        WeatherTimelineRow Row, WeatherProductCandidate? Product, IReadOnlyList<string> Zones, Guid? SupersedesContentId);
}
