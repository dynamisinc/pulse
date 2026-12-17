namespace Pulse.WebApi.Features.Weather.Delivery;

using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Zones;

/// <summary>
/// Brings the alert bar in line with the Weather Desk site, one product at a time (weather story 04; fresh-review design aim:
/// the bar CONVERGES on the site). Shared by the lifecycle observer (<see cref="WeatherPublishedObserver"/>, the products a
/// change touched) and the re-reconcile sweep (<see cref="WeatherAlertReconcileSweeper"/>, every product that matters), so
/// both apply one rule:
/// </summary>
/// <remarks>
/// <list type="bullet">
/// <item><description>A product the site shows IN FORCE that requests an alert (story 04 rules) carries exactly one, with its
/// headline verbatim, its mapped severity and its expiry. A missing or wrong one is RAISED FIRST; the old ones are cleared
/// only once the raise worked (fresh-review CR-A), so a failed raise never leaves the product with none.</description></item>
/// <item><description>A product that is gone (retracted, deleted) carries none.</description></item>
/// <item><description>A product that names NO live zone carries none, in force or not (story 13 fresh review C-1): the site
/// lists products only under live zones, so it cannot show it, and the bar follows the site. This covers a product whose
/// zones were deleted while it was expired and that a backward time jump put back in force, and a publish that committed
/// around a zone delete. A product naming at least one live zone is unaffected (the site shows it under that zone). The live
/// slugs are read ONCE per converger (<see cref="WeatherZoneCatalog.LiveSlugsAsync"/>), only when a product would otherwise
/// carry an alert.</description></item>
/// <item><description>A product the site shows but not in force (superseded, cancelled, expired) carries none, except that a
/// superseded product keeps its alert while any product on its supersession path to the in-force head still lacks the one it
/// should carry (CR-1, along the whole chain: <see cref="HoldForAsync"/>; a stale watch is better than an empty bar).</description></item>
/// <item><description>A product the site cannot see right now (published after scenario now after a backward jump, or in a
/// disabled outlet) is left exactly as it is (D-03-4: alerts already raised stay).</description></item>
/// </list>
/// <para>
/// Every read goes through the central exercise filter of the scope's <see cref="PulseDbContext"/>; the caller sets the scope
/// BEFORE resolving it. Every clear and raise goes through <see cref="IAlertRaiser"/> (one <c>alert_issued</c> /
/// <c>alert_cleared</c> each), is retried once, and a second failure is logged at Error and reported (fresh-review M-2).
/// Idempotent: a product that already carries its alert is never raised again.
/// </para>
/// </remarks>
internal sealed partial class WeatherAlertConverger
{
    /// <summary>The participant projection is a pure method of the kind; no planner is needed for it.</summary>
    private static readonly WeatherProductDescriptor ProjectionKind = new();

    private readonly PulseDbContext _db;
    private readonly IAlertRaiser _raiser;
    private readonly ContentCaller _caller;
    private readonly ContentPublishNotes? _notes;
    private readonly ILogger _logger;

    // The exercise's active weather alerts by source product, when preloaded for a sweep (one read per exercise per sweep);
    // null: each product reads its own.
    private Dictionary<Guid, List<ActiveAlert>>? _active;

    // The exercise's live zone slugs, read once per converger (one per sweep per exercise, one per lifecycle change) on
    // first need; null until then.
    private IReadOnlySet<string>? _liveZones;

    /// <summary>Creates a converger for one unit of work.</summary>
    /// <param name="db">The scope's context (its exercise already set).</param>
    /// <param name="raiser">The alert source.</param>
    /// <param name="caller">Who the clears and raises are attributed to.</param>
    /// <param name="notes">The current change's result notes, when there is one.</param>
    /// <param name="logger">Diagnostics (ids only, never content).</param>
    public WeatherAlertConverger(
        PulseDbContext db, IAlertRaiser raiser, ContentCaller caller, ContentPublishNotes? notes, ILogger logger)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(raiser);
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _raiser = raiser;
        _caller = caller;
        _notes = notes;
        _logger = logger;
    }

    /// <summary>What converging one product did.</summary>
    public enum Outcome
    {
        /// <summary>Not visible to the site right now: left exactly as it was (D-03-4).</summary>
        LeftAlone,

        /// <summary>It carries the alert it should, or should carry none and now carries none (or its clear was held).</summary>
        Settled,

        /// <summary>It lacked the alert it should carry, and one was raised now.</summary>
        Raised,

        /// <summary>It should carry an alert and still does not (the raise failed twice); nothing was cleared.</summary>
        Missing,

        /// <summary>It should carry none (or a different one it already carries) and its stale alert(s) were cleared now.</summary>
        Cleared,
    }

    /// <summary>The note when a superseded product's alert was left up because its superseder has no alert yet.</summary>
    public const string SupersededAlertKeptMessage =
        "alert: kept_superseded. The new product's alert could not be raised, so the alert of the product it replaces was left up. The alert bar is re-checked automatically within a minute; revising the new product retries at once. The old alert is cleared once the new one is up.";

    /// <summary>The note when a clear or raise failed twice.</summary>
    /// <param name="step">"clear" or "raise".</param>
    /// <param name="productId">The product whose alert it was.</param>
    /// <returns>The note.</returns>
    public static string StepFailedMessage(string step, Guid productId) =>
        $"alert: lifecycle_failed. Could not {step} the alert for weather product {productId} after a retry. The alert bar is re-checked automatically within a minute.";

    /// <summary>
    /// The site's view of <paramref name="ids"/>: those that are candidates now (published, enabled weather outlet, published at
    /// or before now), each resolved against EVERY candidate superseder of its permalink (story 03's rule and order).
    /// </summary>
    /// <param name="db">The scope's context.</param>
    /// <param name="ids">The products to resolve.</param>
    /// <param name="now">Scenario now (null: nothing is time-resolved).</param>
    /// <param name="visibleAnyTime">One product kept even when published after now (a restore, M-3).</param>
    /// <returns>The rows and their resolved states.</returns>
    /// <remarks>
    /// The view is CLOSED under supersession (fresh-review CR-1): every product that supersedes a resolved one is resolved too,
    /// up to the in-force head of each chain, so <see cref="HoldForAsync"/> can walk the whole path. Chains are short; the
    /// walk is bounded at <see cref="MaxChainRounds"/> extra reads.
    /// </remarks>
    public static async Task<WeatherAlertSnapshot> LoadAsync(
        PulseDbContext db, IReadOnlyCollection<Guid> ids, DateTimeOffset? now, Guid? visibleAnyTime)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(ids);
        var all = new HashSet<Guid>(ids);
        for (var round = 0; ; round++)
        {
            var snapshot = await LoadOnceAsync(db, all, now, visibleAnyTime);
            var more = snapshot.Resolved
                .Select(product => product.SupersededBy?.Source.Item.Id)
                .OfType<Guid>()
                .Where(id => !all.Contains(id))
                .ToList();
            if (more.Count == 0 || round >= MaxChainRounds)
            {
                return snapshot;
            }

            all.UnionWith(more);
        }
    }

    /// <summary>The most extra reads <see cref="LoadAsync"/> makes to follow supersession chains to their heads.</summary>
    public const int MaxChainRounds = 16;

    // Products whose too-long chain was already logged (7555) in this process, so a sweep every 15 s does not repeat it.
    private const int MaxChainCapLogged = 1024;
    private static readonly ConcurrentDictionary<Guid, byte> ChainCapLogged = new();

    private static async Task<WeatherAlertSnapshot> LoadOnceAsync(
        PulseDbContext db, IReadOnlyCollection<Guid> ids, DateTimeOffset? now, Guid? visibleAnyTime)
    {

        // The listed ids are read without the "published at or before now" bound and then filtered here, so the one item
        // being restored can be kept even if it is not visible yet; its superseders stay bounded (only visible ones count).
        var rows = (await ReadRowsAsync(db, db.ContentItems.Where(item => ids.Contains(item.Id)), now: null))
            .Where(row => now is not { } at || row.Published <= at || row.Id == visibleAnyTime)
            .ToList();
        var listed = rows.Select(ToCandidate).OfType<WeatherProductCandidate>().ToList();

        var supersedersOnly = new List<WeatherProductCandidate>();
        if (listed.Count > 0)
        {
            var loaded = rows.Select(row => row.Id).ToHashSet();
            var permalinks = listed.Select(product => product.Source.Permalink).ToHashSet(StringComparer.Ordinal);
            supersedersOnly = (await ReadRowsAsync(db, WeatherCandidateQueries.SupersederSource(db, permalinks), now))
                .Where(row => !loaded.Contains(row.Id) && WeatherCandidateQueries.IsSupersederOf(row.PayloadJson, permalinks))
                .Select(ToCandidate)
                .OfType<WeatherProductCandidate>()
                .ToList();
        }

        return new WeatherAlertSnapshot(rows, WeatherSiteResolver.ResolveStates(listed, supersedersOnly, now));
    }

    /// <summary>
    /// Loads the exercise's active (uncleared, unexpired) weather alerts ONCE (a sweep, fresh-review query cost), so each
    /// product's convergence reads them from memory. Safe because a product's clears and raises touch only its own alerts,
    /// and every product is converged at most once per sweep.
    /// </summary>
    /// <param name="now">Scenario now.</param>
    /// <returns>The source product ids that have an active weather alert.</returns>
    public async Task<IReadOnlyCollection<Guid>> PreloadActiveAsync(DateTimeOffset now)
    {
        var rows = await _db.ChannelAlerts
            .AsNoTracking()
            .Where(alert => alert.SourceChannel == ChannelVocabulary.Weather
                && alert.SourceContentId != null
                && alert.ClearedScenarioTime == null
                && (alert.ExpiresScenarioTime == null || alert.ExpiresScenarioTime > now))
            .Select(alert => new
            {
                Source = alert.SourceContentId!.Value,
                Alert = new ActiveAlert(alert.Id, alert.Severity, alert.Headline, alert.ExpiresScenarioTime),
            })
            .ToListAsync(CancellationToken.None);
        _active = rows.GroupBy(row => row.Source).ToDictionary(group => group.Key, group => group.Select(row => row.Alert).ToList());
        return _active.Keys;
    }

    /// <summary>
    /// The ids of every published product whose stored expiry is after now or does not read: story 03's in-force set, never
    /// bounded by a count (the sweep adds the sources of active alerts to it).
    /// </summary>
    /// <param name="db">The scope's context.</param>
    /// <param name="now">Scenario now.</param>
    /// <returns>The ids.</returns>
    public static async Task<HashSet<Guid>> InForceCandidateIdsAsync(PulseDbContext db, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(db);
        return (await ReadRowsAsync(db, WeatherCandidateQueries.ProductSource(db, now), now))
            .Where(row => WeatherCandidateQueries.KeepProductRow(row.PayloadJson, now))
            .Select(row => row.Id)
            .ToHashSet();
    }

    /// <summary>
    /// <b>The CR-1 hold, along the whole supersession chain (fresh-review CR-1) — the ONE rule both the observer and the sweep
    /// use.</b> Walks <c>SupersededBy</c> from <paramref name="productId"/> towards the in-force head of its chain and returns the
    /// first product on that path that still lacks the alert it should carry. While one exists, <paramref name="productId"/>'s
    /// alert must stay up: it may be the last alert the chain has. Null when nothing on the path lacks its alert.
    /// <para>
    /// <b>Fails safe when the chain is longer than the snapshot follows</b> (third fresh review, H-1): if the walk reaches a
    /// superseder the snapshot did not resolve (the <see cref="MaxChainRounds"/> cap), the head cannot be judged, so the clear
    /// is held (that superseder is returned, with <see cref="WeatherAlertHold.BeyondSnapshot"/> set) and a Warning is logged
    /// (event 7555) once per product per process. An alert kept too long is repaired later; a warning dropped is not. A hold
    /// for that reason is NOT reported as a failed raise (no 7552, no <see cref="SupersededAlertKeptMessage"/>): nothing is
    /// known to have failed.
    /// </para>
    /// </summary>
    /// <param name="snapshot">The site's view.</param>
    /// <param name="productId">The not-in-force product whose alert would be cleared.</param>
    /// <param name="now">Scenario now.</param>
    /// <param name="missing">
    /// The sweep's set: every in-force product was converged first, so exactly these still lack their alert. Null (the
    /// observer): each in-force product on the path is checked against a fresh read of its active alerts.
    /// </param>
    /// <returns>What holds the clear, or null.</returns>
    public async Task<WeatherAlertHold?> HoldForAsync(WeatherAlertSnapshot snapshot, Guid productId, DateTimeOffset? now, IReadOnlySet<Guid>? missing)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        var byId = snapshot.Resolved.ToDictionary(product => product.Candidate.Source.Item.Id);
        var seen = new HashSet<Guid> { productId };
        var next = byId.TryGetValue(productId, out var start) ? start.SupersededBy?.Source.Item.Id : null;
        while (next is { } id && seen.Add(id) && byId.TryGetValue(id, out var link))
        {
            if (missing is not null ? missing.Contains(id) : await LacksAlertAsync(snapshot, link, now))
            {
                return new WeatherAlertHold(id, BeyondSnapshot: false);
            }

            next = link.SupersededBy?.Source.Item.Id;
        }

        if (next is { } unresolved && !byId.ContainsKey(unresolved))
        {
            if (ChainCapLogged.Count >= MaxChainCapLogged)
            {
                ChainCapLogged.Clear(); // bounded: a host that sees this for very many products logs them again, rarely
            }

            if (ChainCapLogged.TryAdd(productId, 0))
            {
                LogChainBeyondSnapshot(productId, unresolved, MaxChainRounds);
            }

            return new WeatherAlertHold(unresolved, BeyondSnapshot: true);
        }

        return null;
    }

    /// <summary>Whether an in-force product asks for an alert and does not carry exactly that one (fresh read).</summary>
    /// <param name="snapshot">The site's view.</param>
    /// <param name="link">The product.</param>
    /// <param name="now">Scenario now.</param>
    /// <returns><c>true</c> when it should carry an alert and does not.</returns>
    public async Task<bool> LacksAlertAsync(WeatherAlertSnapshot snapshot, WeatherResolvedProduct link, DateTimeOffset? now)
    {
        var id = link.Candidate.Source.Item.Id;
        if (!WeatherSiteResolver.IsInForce(link)
            || snapshot.Rows.FirstOrDefault(candidate => candidate.Id == id) is not { } row
            || Read(row.PayloadJson) is not { } product
            || await DesiredAlertAsync(product, now) is not { } desired)
        {
            return false;
        }

        return Matching(await ReadActiveAsync(id, now), desired, row) is null;
    }

    /// <summary>
    /// Converges one product's alerts on the site (the rules in the remarks). Never throws for a failed clear or raise.
    /// </summary>
    /// <param name="snapshot">The site's view.</param>
    /// <param name="productId">The product.</param>
    /// <param name="now">Scenario now.</param>
    /// <param name="gone">The product is retracted or deleted: it carries no alert.</param>
    /// <param name="holdClearsFor">
    /// When set, what holds a not-in-force product's alert (<see cref="HoldForAsync"/>): it is kept (CR-1). It is logged and
    /// reported as a failed raise only when a product on the path is known to lack its alert, not when the chain merely runs
    /// beyond the snapshot.
    /// </param>
    /// <returns>What it did.</returns>
    public async Task<Outcome> ConvergeAsync(
        WeatherAlertSnapshot snapshot, Guid productId, DateTimeOffset? now, bool gone, WeatherAlertHold? holdClearsFor = null)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        var resolved = snapshot.Resolved.FirstOrDefault(product => product.Candidate.Source.Item.Id == productId);
        var row = snapshot.Rows.FirstOrDefault(candidate => candidate.Id == productId);
        if (!gone && (resolved is null || row is null))
        {
            return Outcome.LeftAlone;
        }

        WeatherDesiredAlert? desired = null;
        if (!gone && resolved is not null && row is not null
            && WeatherSiteResolver.IsInForce(resolved) && Read(row.PayloadJson) is { } product)
        {
            desired = await DesiredAlertAsync(product, now);
        }

        var active = _active is null
            ? await ReadActiveAsync(productId, now)
            : _active.GetValueOrDefault(productId) ?? [];

        var keep = Matching(active, desired, row);
        if (_active is not null && desired is not null && row is not null && keep is null)
        {
            // About to raise from the sweep's preloaded set: re-read this one product first (third fresh review, M-1). The
            // funnel's own raise runs outside the gate and may have landed since the preload; raising again would double it.
            active = await ReadActiveAsync(productId, now);
            keep = Matching(active, desired, row);
        }

        // Raise FIRST (CR-A): the wrong or superseded alerts are cleared only once the right one exists.
        var outcome = Outcome.Settled;
        if (desired is not null && row is not null && keep is null)
        {
            var raised = await RaiseAsync(productId, desired, row, now);
            if (!raised)
            {
                return Outcome.Missing;
            }

            outcome = Outcome.Raised;
        }

        var toClear = active.Where(alert => alert != keep).ToList();
        if (desired is null && !gone && holdClearsFor is { } hold && toClear.Count > 0)
        {
            if (!hold.BeyondSnapshot)
            {
                LogSupersededAlertKept(productId, hold.By);
                _notes?.Add(SupersededAlertKeptMessage);
            }

            return Outcome.Settled;
        }

        var clearedAny = false;
        foreach (var alert in toClear)
        {
            clearedAny |= await TryAsync(productId, "clear", () => _raiser.ClearAsync(alert.Id, _caller, CancellationToken.None));
        }

        return outcome == Outcome.Settled && clearedAny ? Outcome.Cleared : outcome;
    }

    /// <summary>
    /// The alert an in-force product should carry: story 04's <see cref="WeatherDeliveryRules.DesiredAlert"/>, and none when
    /// the product names no live zone (C-1: the site cannot show it). The live slugs are read on first need, then reused.
    /// </summary>
    private async Task<WeatherDesiredAlert?> DesiredAlertAsync(WeatherProductPayload product, DateTimeOffset? now)
    {
        if (WeatherDeliveryRules.DesiredAlert(product, now) is not { } desired)
        {
            return null;
        }

        _liveZones ??= await new WeatherZoneCatalog(_db).LiveSlugsAsync(CancellationToken.None);
        return product.ZoneSlugs.Any(_liveZones.Contains) ? desired : null;
    }

    /// <summary>The active alert that already is exactly the desired one, or null.</summary>
    private static ActiveAlert? Matching(IReadOnlyList<ActiveAlert> active, WeatherDesiredAlert? desired, WeatherAlertProductRow? row)
    {
        if (desired is null || row is null || !WeatherSiteResolver.TryInstant(desired.ExpiresScenarioTime, out var expires))
        {
            return null;
        }

        return active.FirstOrDefault(alert =>
            string.Equals(alert.Severity, desired.Severity, StringComparison.Ordinal)
            && string.Equals(alert.Headline, row.Headline, StringComparison.Ordinal)
            && alert.Expires == expires);
    }

    /// <summary>One product's active (uncleared, unexpired) weather alerts, read now (the central filter scopes it).</summary>
    private async Task<List<ActiveAlert>> ReadActiveAsync(Guid productId, DateTimeOffset? now)
    {
        var active = await _db.ChannelAlerts
            .AsNoTracking()
            .Where(alert => alert.SourceContentId == productId
                && alert.SourceChannel == ChannelVocabulary.Weather
                && alert.ClearedScenarioTime == null)
            .Select(alert => new ActiveAlert(alert.Id, alert.Severity, alert.Headline, alert.ExpiresScenarioTime))
            .ToListAsync(CancellationToken.None);
        return now is { } at ? [.. active.Where(alert => alert.Expires is null || alert.Expires > at)] : active;
    }

    /// <summary>
    /// Raises the desired alert, retrying once. Before the retry it RE-READS the product's active alerts: a first attempt
    /// that committed and then threw (fresh-review suggestion) already raised it, so it is never raised twice.
    /// </summary>
    private async Task<bool> RaiseAsync(Guid productId, WeatherDesiredAlert desired, WeatherAlertProductRow row, DateTimeOffset? now)
    {
        var raise = new AlertRaise
        {
            Severity = desired.Severity,
            Headline = row.Headline,
            Href = row.Permalink,
            SourceChannel = ChannelVocabulary.Weather,
            SourceContentId = productId,
            ExpiresScenarioTime = desired.ExpiresScenarioTime,
        };
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await _raiser.RaiseAsync(raise, _caller, CancellationToken.None);
                return true;
            }
#pragma warning disable CA1031 // A lifecycle fault must never fail a change that has already committed; it is logged.
            catch (Exception ex) when (attempt == 1)
            {
                LogStepRetrying(ex, "raise", productId);
                _db.ChangeTracker.Clear(); // a half-made write must not ride along on the retry
                if (Matching(await ReadActiveAsync(productId, now), desired, row) is not null)
                {
                    return true; // the first attempt landed before it threw
                }
            }
            catch (Exception ex)
            {
                LogStepFailed(ex, "raise", productId);
                _notes?.Add(StepFailedMessage("raise", productId));
                return false;
            }
#pragma warning restore CA1031
        }
    }

    /// <summary>The stored product, read leniently (as for projection), or null when it does not read.</summary>
    /// <param name="payloadJson">The stored payload.</param>
    /// <returns>The product, or null.</returns>
    public static WeatherProductPayload? Read(string payloadJson) =>
        WeatherKindSupport.TryParseObject(payloadJson) is { } stored
            ? WeatherPayloadReader.ReadProduct(stored, fromStore: true, [])
            : null;

    /// <summary>
    /// Runs one clear or raise, retrying once (M-2). A second failure is logged at Error and reported; it never throws.
    /// </summary>
    private async Task<bool> TryAsync<T>(Guid productId, string step, Func<Task<T>> action)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await action();
                return true;
            }
#pragma warning disable CA1031 // A lifecycle fault must never fail a change that has already committed; it is logged.
            catch (Exception ex) when (attempt == 1)
            {
                LogStepRetrying(ex, step, productId);
                _db.ChangeTracker.Clear(); // a half-made write must not ride along on the retry
            }
            catch (Exception ex)
            {
                LogStepFailed(ex, step, productId);
                _notes?.Add(StepFailedMessage(step, productId));
                return false;
            }
#pragma warning restore CA1031
        }
    }

    private static async Task<List<WeatherAlertProductRow>> ReadRowsAsync(
        PulseDbContext db, IQueryable<ContentItem> source, DateTimeOffset? now)
    {
        var query =
            from item in source.AsNoTracking()
            join outlet in db.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
            where item.ChannelId == ChannelVocabulary.Weather
                && item.Kind == ChannelVocabulary.KindWeatherProduct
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
            .Select(row => new
            {
                row.item.Id,
                row.item.OutletId,
                row.item.Slug,
                row.item.Headline,
                row.item.PayloadJson,
                Published = row.item.PublishedScenarioTime!.Value,
                Created = row.item.CreatedScenarioTime,
                OutletSlug = row.outlet.Slug,
            })
            .ToListAsync(CancellationToken.None);

        return [.. rows.Select(row => new WeatherAlertProductRow(
            row.Id,
            row.OutletId,
            row.OutletSlug,
            row.Slug,
            row.Headline,
            row.PayloadJson,
            row.Published,
            row.Created,
            ContentPermalinks.Build(ChannelVocabulary.Weather, row.OutletSlug, row.Slug)))];
    }

    /// <summary>A detached stand-in carrying exactly what the resolver reads, and the participant projection it matches on.</summary>
    private static WeatherProductCandidate? ToCandidate(WeatherAlertProductRow row)
    {
        if (WeatherKindSupport.TryParseObject(row.PayloadJson) is not { } stored)
        {
            return null;
        }

        var item = new ContentItem
        {
            Id = row.Id,
            ChannelId = ChannelVocabulary.Weather,
            Kind = ChannelVocabulary.KindWeatherProduct,
            OutletId = row.OutletId,
            Slug = row.Slug,
            Status = ChannelVocabulary.StatusPublished,
            Headline = row.Headline,
            PayloadJson = row.PayloadJson,
            PublishedScenarioTime = row.Published,
            CreatedScenarioTime = row.Created,
            CreatedWallClock = default,
            Origin = string.Empty,
            ActingHumanId = string.Empty,
        };
        var outlet = new Outlet
        {
            Id = row.OutletId,
            ChannelId = ChannelVocabulary.Weather,
            Slug = row.OutletSlug,
            Name = string.Empty,
            SkinKey = string.Empty,
            Enabled = true,
        };
        return WeatherSiteResolver.ReadProduct(new WeatherSiteCandidate(
            item, outlet, row.Permalink, row.Published, ProjectionKind.ProjectPayload(stored)));
    }

    [LoggerMessage(
        EventId = 7551,
        Level = LogLevel.Error,
        Message = "Weather alert step ({Step}) failed twice for product {ProductId}; the alert bar is re-checked by the sweep.")]
    private partial void LogStepFailed(Exception exception, string step, Guid productId);

    [LoggerMessage(
        EventId = 7552,
        Level = LogLevel.Error,
        Message = "Weather alert for product {ProductId} was kept: its superseder {SupersederId} has no alert yet, so an active warning is not left without one.")]
    private partial void LogSupersededAlertKept(Guid productId, Guid supersederId);

    [LoggerMessage(
        EventId = 7555,
        Level = LogLevel.Warning,
        Message = "Weather alert for product {ProductId} was kept: its supersession chain runs past {SupersederId}, beyond the {MaxRounds} extra reads the snapshot follows, so the head could not be checked.")]
    private partial void LogChainBeyondSnapshot(Guid productId, Guid supersederId, int maxRounds);

    [LoggerMessage(
        EventId = 7554,
        Level = LogLevel.Warning,
        Message = "Weather alert step ({Step}) failed for product {ProductId}; retrying once.")]
    private partial void LogStepRetrying(Exception exception, string step, Guid productId);

    private sealed record ActiveAlert(Guid Id, string Severity, string Headline, DateTimeOffset? Expires);
}

/// <summary>One published product row the converger reads (participant-safe columns plus its permalink).</summary>
internal sealed record WeatherAlertProductRow(
    Guid Id,
    Guid OutletId,
    string OutletSlug,
    string Slug,
    string Headline,
    string PayloadJson,
    DateTimeOffset Published,
    DateTimeOffset Created,
    string Permalink);

/// <summary>What holds a superseded product's alert up (<see cref="WeatherAlertConverger.HoldForAsync"/>).</summary>
/// <param name="By">The product on the path that lacks its alert, or the first superseder the snapshot did not load.</param>
/// <param name="BeyondSnapshot">The chain runs past the snapshot's reach: the head could not be judged (nothing known failed).</param>
internal readonly record struct WeatherAlertHold(Guid By, bool BeyondSnapshot);

/// <summary>The site's view of a set of products: the rows read and their resolved states.</summary>
internal sealed record WeatherAlertSnapshot(IReadOnlyList<WeatherAlertProductRow> Rows, IReadOnlyList<WeatherResolvedProduct> Resolved);
