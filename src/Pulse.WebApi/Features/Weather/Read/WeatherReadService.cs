namespace Pulse.WebApi.Features.Weather.Read;

using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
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

        var current = snapshot.ZoneProducts.Where(WeatherSiteResolver.IsCurrent).ToList();
        var top = WeatherSiteResolver.Top(current);
        return ContentReadResult.Ok(new WeatherSummaryDto
        {
            Zone = new WeatherSummaryZoneDto { Slug = snapshot.Zone.Slug, Name = snapshot.Zone.Name },
            Conditions = snapshot.Forecast?.Forecast.Current,
            ActiveWarningCount = current.Count(product => product.Candidate.Product.ProductType == WeatherVocabulary.ProductWarning),
            ActiveAlertCount = current.Count,
            Top = top is null
                ? null
                : new WeatherSummaryTopDto
                {
                    Headline = top.Candidate.Source.Item.Headline,
                    Permalink = top.Candidate.Source.Permalink,
                    ProductType = top.Candidate.Product.ProductType,
                    State = top.State,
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

        var loader = Loader();
        var now = await loader.ScenarioNowAsync(exerciseId, cancellationToken);

        // (1) Everything in force or pending: never bounded by a count. With no known now, every product.
        var loaded = new HashSet<Guid>();
        var listed = await loader.InForceProductsAsync(now, loaded, cancellationToken);

        // (2) Site only: recent products for the historic context (already all loaded when now is unknown).
        if (includeHistory && now is { } at)
        {
            listed.AddRange(await loader.RecentProductsAsync(at, MaxRecentProducts, loaded, cancellationToken));
        }

        // (3) Every superseder of a loaded product, and only those: no count bound, so a product in force can never be shown
        // current while its superseder exists (already all loaded when now is unknown).
        var supersedersOnly = await loader.SupersedersOfAsync(now, listed, loaded, cancellationToken);

        // (4) This zone's forecasts only, the newest ForecastProbe.
        var forecasts = await loader.ForecastsAsync(selected.Slug, now, ForecastProbe, cancellationToken);
        var products = WeatherSiteResolver.ResolveStates(listed, supersedersOnly, now);

        return (ContentReadOutcome.Ok, new Snapshot(
            selected,
            zones,
            now,
            WeatherSiteResolver.CurrentForecast(forecasts, selected.Slug),
            WeatherSiteResolver.ForZone(products, selected.Slug)));
    }

    /// <summary>The shared candidate load (the zone delete guard runs the same one), over this request's context.</summary>
    private WeatherCandidateLoader Loader() => new(_db, _descriptors, _clock, _exerciseFacts, _logger);

    /// <summary>One resolved read.</summary>
    private sealed record Snapshot(
        WeatherZoneDto Zone,
        IReadOnlyList<WeatherZoneDto> Zones,
        DateTimeOffset? Now,
        WeatherForecastCandidate? Forecast,
        IReadOnlyList<WeatherResolvedProduct> ZoneProducts);
}
