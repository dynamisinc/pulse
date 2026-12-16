namespace Pulse.WebApi.Features.Weather.Delivery;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;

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
/// <item><description>A product the site shows but not in force (superseded, cancelled, expired) carries none, except that a
/// superseded product keeps its alert while its superseder still lacks the one it should carry (CR-1: a stale watch is
/// better than an empty bar).</description></item>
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
    public static async Task<WeatherAlertSnapshot> LoadAsync(
        PulseDbContext db, IReadOnlyCollection<Guid> ids, DateTimeOffset? now, Guid? visibleAnyTime)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(ids);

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
    /// The ids the sweep looks at (bounded, story 03's rule): every published product whose stored expiry is after now or does
    /// not read (the in-force set, never bounded by a count), plus every product that still has an active weather alert.
    /// </summary>
    /// <param name="db">The scope's context.</param>
    /// <param name="now">Scenario now.</param>
    /// <returns>The ids.</returns>
    public static async Task<HashSet<Guid>> SweepIdsAsync(PulseDbContext db, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(db);
        var ids = (await ReadRowsAsync(db, WeatherCandidateQueries.ProductSource(db, now), now))
            .Where(row => WeatherCandidateQueries.KeepProductRow(row.PayloadJson, now))
            .Select(row => row.Id)
            .ToHashSet();
        foreach (var source in await ActiveSourcesAsync(db, now))
        {
            ids.Add(source);
        }

        return ids;
    }

    /// <summary>The sources of the exercise's active (uncleared, unexpired) weather alerts.</summary>
    /// <param name="db">The scope's context.</param>
    /// <param name="now">Scenario now.</param>
    /// <returns>Their source product ids.</returns>
    public static async Task<List<Guid>> ActiveSourcesAsync(PulseDbContext db, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(db);
        return await db.ChannelAlerts
            .AsNoTracking()
            .Where(alert => alert.SourceChannel == ChannelVocabulary.Weather
                && alert.SourceContentId != null
                && alert.ClearedScenarioTime == null
                && (alert.ExpiresScenarioTime == null || alert.ExpiresScenarioTime > now))
            .Select(alert => alert.SourceContentId!.Value)
            .Distinct()
            .ToListAsync(CancellationToken.None);
    }

    /// <summary>
    /// Converges one product's alerts on the site (the rules in the remarks). Never throws for a failed clear or raise.
    /// </summary>
    /// <param name="snapshot">The site's view.</param>
    /// <param name="productId">The product.</param>
    /// <param name="now">Scenario now.</param>
    /// <param name="gone">The product is retracted or deleted: it carries no alert.</param>
    /// <param name="holdClearsFor">
    /// When set, the superseding product that still lacks its alert: a not-in-force product's alert is kept, logged and
    /// reported (CR-1).
    /// </param>
    /// <returns>What it did.</returns>
    public async Task<Outcome> ConvergeAsync(
        WeatherAlertSnapshot snapshot, Guid productId, DateTimeOffset? now, bool gone, Guid? holdClearsFor = null)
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
            desired = WeatherDeliveryRules.DesiredAlert(product, now);
        }

        // The central filter confines this to the scope's exercise.
        var active = await _db.ChannelAlerts
            .AsNoTracking()
            .Where(alert => alert.SourceContentId == productId
                && alert.SourceChannel == ChannelVocabulary.Weather
                && alert.ClearedScenarioTime == null)
            .Select(alert => new ActiveAlert(alert.Id, alert.Severity, alert.Headline, alert.ExpiresScenarioTime))
            .ToListAsync(CancellationToken.None);
        if (now is { } at)
        {
            active = [.. active.Where(alert => alert.Expires is null || alert.Expires > at)];
        }

        ActiveAlert? keep = null;
        if (desired is not null && row is not null && WeatherSiteResolver.TryInstant(desired.ExpiresScenarioTime, out var expires))
        {
            keep = active.FirstOrDefault(alert =>
                string.Equals(alert.Severity, desired.Severity, StringComparison.Ordinal)
                && string.Equals(alert.Headline, row.Headline, StringComparison.Ordinal)
                && alert.Expires == expires);
        }

        // Raise FIRST (CR-A): the wrong or superseded alerts are cleared only once the right one exists.
        var outcome = Outcome.Settled;
        if (desired is not null && row is not null && keep is null)
        {
            var raised = await TryAsync(productId, "raise", () => _raiser.RaiseAsync(
                new AlertRaise
                {
                    Severity = desired.Severity,
                    Headline = row.Headline,
                    Href = row.Permalink,
                    SourceChannel = ChannelVocabulary.Weather,
                    SourceContentId = productId,
                    ExpiresScenarioTime = desired.ExpiresScenarioTime,
                },
                _caller,
                CancellationToken.None));
            if (!raised)
            {
                return Outcome.Missing;
            }

            outcome = Outcome.Raised;
        }

        var toClear = active.Where(alert => alert != keep).ToList();
        if (desired is null && !gone && holdClearsFor is { } superseder && toClear.Count > 0)
        {
            LogSupersededAlertKept(productId, superseder);
            _notes?.Add(SupersededAlertKeptMessage);
            return Outcome.Settled;
        }

        foreach (var alert in toClear)
        {
            await TryAsync(productId, "clear", () => _raiser.ClearAsync(alert.Id, _caller, CancellationToken.None));
        }

        return outcome;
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

/// <summary>The site's view of a set of products: the rows read and their resolved states.</summary>
internal sealed record WeatherAlertSnapshot(IReadOnlyList<WeatherAlertProductRow> Rows, IReadOnlyList<WeatherResolvedProduct> Resolved);
