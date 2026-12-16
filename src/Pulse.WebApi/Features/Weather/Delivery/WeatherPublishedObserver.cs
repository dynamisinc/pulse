namespace Pulse.WebApi.Features.Weather.Delivery;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// The weather alert lifecycle (weather-source story 04, #755; WX-011): keeps the shared alert bar in agreement with the
/// Weather Desk site as products are superseded, retracted, restored and revised. The ISSUANCE alert and post are the
/// funnel's (<see cref="WeatherDeliveryPlanner"/>, FC-7a); this observer only clears, replaces and re-raises, through
/// <see cref="IAlertRaiser"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>The site's rules, reused.</b> "Superseded" and "in force" are story 03's <see cref="WeatherSiteResolver"/> over the same
/// candidate set (published, in an enabled weather outlet, published at or before scenario now) and the same superseder
/// rows (<see cref="WeatherCandidateQueries"/>): matched by permalink, whole-product (D-03-8), product type not compared
/// (D-03-9), and a superseder counts only if it is newer than its target (D-03-11). So:
/// </para>
/// <list type="bullet">
/// <item><description><b>Publish</b> of an <c>update</c> / <c>upgrade</c> clears the superseded product's alert (the funnel then
/// raises the new one, D-03-2); a <c>cancel</c> clears it and raises none (D-03-1).</description></item>
/// <item><description><b>Retract</b> (or soft-delete) clears the product's own alert; if it was the superseder that retired its
/// target, the target is un-superseded (D-03-2) and gets its alert back when it is still in force, requests one and has
/// not expired.</description></item>
/// <item><description><b>Restore</b> (retracted → published; the funnel replays no options) gives the product its alert back
/// on the same terms, and re-retires its target.</description></item>
/// <item><description><b>Revise</b> replaces the product's active alert when its headline, severity or expiry no longer match,
/// so the alert message and the headline never diverge; it never raises an alert the product did not have.</description></item>
/// </list>
/// <para>
/// There is deliberately no time-jump hook: a backward jump leaves raised alerts as they are (D-03-4), and an alert expires
/// by its own <c>expires</c> (the alert source's sweep).
/// </para>
/// <para>
/// <b>Isolation (XC-001).</b> It acts only when the ambient scope (<see cref="IExerciseContext"/>) is the item's exercise
/// (fail closed otherwise), and does its writes in its OWN unit of work, a fresh DI scope whose <see cref="ExerciseContext"/>
/// is set BEFORE <see cref="PulseDbContext"/> is resolved (the observer contract: the funnel's tracked item is read-only).
/// Every read goes through the central exercise filter. <c>ContentItem</c> rows are never written here (the funnel owns
/// them), so a replaced or re-raised alert is linked by its <c>SourceContentId</c>.
/// </para>
/// <para>
/// <b>Provenance (XC-002).</b> The clears and raises are attributed to the current staff session when there is one,
/// otherwise to the item's own provenance; that is staff-only data on the alert row, never on the participant
/// <c>AlertDto</c>. A failure is logged and never fails the change that already committed.
/// </para>
/// </remarks>
public sealed partial class WeatherPublishedObserver : IContentPublishedObserver
{
    private readonly IServiceScopeFactory _scopes;
    private readonly IExerciseContext _exerciseContext;
    private readonly WeatherAlertLifecycleGate _gate;
    private readonly ICurrentStaffSessionAccessor? _staffSession;
    private readonly ILogger<WeatherPublishedObserver> _logger;

    /// <summary>Creates the observer.</summary>
    /// <param name="scopes">Creates the observer's own unit of work.</param>
    /// <param name="exerciseContext">The ambient, server-resolved exercise scope.</param>
    /// <param name="gate">Serializes this exercise's lifecycle steps on this host (gate-1 M-2).</param>
    /// <param name="logger">Diagnostics (ids only, never content).</param>
    /// <param name="staffSession">The current staff session, when the change comes from a staff request.</param>
    public WeatherPublishedObserver(
        IServiceScopeFactory scopes,
        IExerciseContext exerciseContext,
        WeatherAlertLifecycleGate gate,
        ILogger<WeatherPublishedObserver> logger,
        ICurrentStaffSessionAccessor? staffSession = null)
    {
        ArgumentNullException.ThrowIfNull(scopes);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(gate);
        ArgumentNullException.ThrowIfNull(logger);
        _scopes = scopes;
        _exerciseContext = exerciseContext;
        _gate = gate;
        _logger = logger;
        _staffSession = staffSession;
    }

    /// <summary>The acting human recorded when an item carries none usable (staff-only telemetry; never on the wire).</summary>
    private const string FallbackActingHuman = "weather-lifecycle";

    private enum Raise
    {
        Never,
        EmergencyOnly,
        Always,
    }

    private enum Lifecycle
    {
        Published,
        Restored,
        Revised,
        Retracted,
    }

    /// <inheritdoc />
    public Task OnPublishedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);

        // Only a retracted item can be published again (FC-1: retracted → published is the one way back), and the funnel
        // keeps RetractedScenarioTime on a restore, so a stamped item here is a restore, never a first issuance.
        return ReconcileAsync(item, item.RetractedScenarioTime is null ? Lifecycle.Published : Lifecycle.Restored);
    }

    /// <inheritdoc />
    public Task OnRevisedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        return ReconcileAsync(item, Lifecycle.Revised);
    }

    /// <inheritdoc />
    public Task OnRetractedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        return ReconcileAsync(item, Lifecycle.Retracted);
    }

    private async Task ReconcileAsync(ContentItem item, Lifecycle lifecycle)
    {
        if (item.ChannelId != ChannelVocabulary.Weather || item.Kind != ChannelVocabulary.KindWeatherProduct)
        {
            return;
        }

        // Fail closed: act only inside the item's own, server-resolved exercise. Past this check the item's exercise IS the
        // ambient one; the work below is scoped to it.
        if (_exerciseContext.CurrentExerciseId is not { } ambient || ambient == Guid.Empty || ambient != item.ExerciseId)
        {
            LogOutOfScope(item.Id);
            return;
        }

        var exerciseId = item.ExerciseId;
        var caller = await CallerAsync(item);

        // One lifecycle step at a time per exercise (gate-1 M-2): the read-then-clear/raise below must not interleave.
        var gate = _gate.For(exerciseId);
        await gate.WaitAsync(CancellationToken.None);
        try
        {
            await ReconcileInScopeAsync(item, lifecycle, exerciseId, caller);
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task ReconcileInScopeAsync(ContentItem item, Lifecycle lifecycle, Guid exerciseId, ContentCaller caller)
    {
        await using var scope = _scopes.CreateAsyncScope();
        if (scope.ServiceProvider.GetRequiredService<IExerciseContext>() is not ExerciseContext context)
        {
            throw new InvalidOperationException(
                "The registered IExerciseContext is not settable; the weather alert lifecycle cannot establish its scope (COR-001).");
        }

        // BEFORE anything that captures it (PulseDbContext reads it when built).
        context.CurrentExerciseId = exerciseId;

        var raiser = scope.ServiceProvider.GetService<IAlertRaiser>();
        if (raiser is null)
        {
            return;
        }

        var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        var now = scope.ServiceProvider.GetRequiredService<IExerciseClock>().CurrentScenarioTime(exerciseId)
            ?? (await scope.ServiceProvider.GetRequiredService<ExerciseFactsReader>().GetAsync(exerciseId, CancellationToken.None))
                ?.StoredScenarioTime;

        var stored = Read(item.PayloadJson);
        var targetId = stored?.Action is { } action && WeatherVocabulary.SupersedingActions.Contains(action, StringComparer.Ordinal)
            ? stored.SupersedesContentId
            : null;

        var affected = new List<Guid> { item.Id };
        if (targetId is { } superseded)
        {
            affected.Add(superseded);
        }

        // A restore re-raises even before the site can see the item again (published after now, after a backward jump):
        // like D-03-4, where alerts already raised stay through a backward jump (gate-1 M-3).
        var snapshot = await LoadAsync(db, affected, now, lifecycle == Lifecycle.Restored ? item.Id : null);

        // The item itself. A first issuance is the funnel's (its alert is raised right after the observers run).
        if (lifecycle != Lifecycle.Published)
        {
            // A revise never raises an alert the product did not have, EXCEPT for a warning: a non-cancel warning always
            // carries its alert (gate-1 CR-2, e.g. an opted-out watch revised into a warning).
            await ReconcileProductAsync(
                db,
                raiser,
                caller,
                snapshot,
                item.Id,
                now,
                mayRaise: lifecycle == Lifecycle.Restored ? Raise.Always : lifecycle == Lifecycle.Revised ? Raise.EmergencyOnly : Raise.Never,
                gone: lifecycle == Lifecycle.Retracted);
        }

        // Its target. Re-raised only on a retract that un-supersedes it (the retracted item was the newer superseder the
        // site honoured); otherwise only cleared when the item retires it.
        if (targetId is { } target && target != item.Id)
        {
            var mayRaise = lifecycle == Lifecycle.Retracted && WasHonouredSuperseder(item, stored!, snapshot, target)
                ? Raise.Always
                : Raise.Never;
            await ReconcileProductAsync(db, raiser, caller, snapshot, target, now, mayRaise, gone: false);
        }
    }

    /// <summary>
    /// Brings one product's active alert(s) in line with what it should carry: none when it is not in force, requests none
    /// or has expired; otherwise exactly one with its headline verbatim, its mapped severity and its expiry. A product the
    /// site cannot see right now (published after scenario now after a backward jump, or in a disabled outlet) is left as
    /// it is (D-03-4: alerts already raised stay), unless it is <paramref name="gone"/> (retracted or deleted).
    /// </summary>
    private async Task ReconcileProductAsync(
        PulseDbContext db,
        IAlertRaiser raiser,
        ContentCaller caller,
        Snapshot snapshot,
        Guid productId,
        DateTimeOffset? now,
        Raise mayRaise,
        bool gone)
    {
        var resolved = snapshot.Resolved.FirstOrDefault(product => product.Candidate.Source.Item.Id == productId);
        var row = snapshot.Rows.FirstOrDefault(candidate => candidate.Id == productId);
        if (!gone && (resolved is null || row is null))
        {
            return;
        }

        WeatherDesiredAlert? desired = null;
        if (resolved is not null && row is not null && WeatherSiteResolver.IsInForce(resolved) && Read(row.PayloadJson) is { } product)
        {
            desired = WeatherDeliveryRules.DesiredAlert(product, now);
        }

        // The central filter confines this to the scope's exercise.
        var active = await db.ChannelAlerts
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

        // Clear everything but the one matching alert (never two for one product).
        foreach (var alert in active.Where(alert => alert != keep))
        {
            await TryAsync(productId, "clear", () => raiser.ClearAsync(alert.Id, caller, CancellationToken.None));
        }

        var allowed = mayRaise == Raise.Always
            || (mayRaise == Raise.EmergencyOnly && desired?.Severity == ChannelVocabulary.SeverityEmergency);
        if (desired is null || row is null || keep is not null || !(allowed || active.Count > 0))
        {
            return;
        }

        await TryAsync(productId, "raise", () => raiser.RaiseAsync(
            new AlertRaise
            {
                Severity = desired.Severity,
                Headline = row.Headline,
                Href = row.Permalink,
                SourceChannel = ChannelVocabulary.Weather,
                SourceContentId = productId,
                ExpiresScenarioTime = desired.ExpiresScenarioTime,
            },
            caller,
            CancellationToken.None));
    }

    /// <summary>
    /// Whether the (now retracted) item was the superseder the site honoured for <paramref name="targetId"/>: it named the
    /// target's permalink and was newer than it (D-03-11). Only then does its retract un-supersede the target.
    /// </summary>
    private static bool WasHonouredSuperseder(ContentItem item, WeatherProductPayload stored, Snapshot snapshot, Guid targetId)
    {
        var target = snapshot.Resolved.FirstOrDefault(product => product.Candidate.Source.Item.Id == targetId);
        if (target is null || item.PublishedScenarioTime is not { } published
            || !string.Equals(stored.SupersedesPermalink, target.Candidate.Source.Permalink, StringComparison.Ordinal))
        {
            return false;
        }

        var self = new WeatherSiteCandidate(
            new ContentItem
            {
                Id = item.Id,
                ChannelId = item.ChannelId,
                Kind = item.Kind,
                OutletId = item.OutletId,
                Slug = item.Slug,
                Status = item.Status,
                Headline = item.Headline,
                PayloadJson = string.Empty,
                CreatedScenarioTime = item.CreatedScenarioTime,
                CreatedWallClock = default,
                Origin = string.Empty,
                ActingHumanId = string.Empty,
            },
            target.Candidate.Source.Outlet,
            string.Empty,
            published,
            []);
        return WeatherSiteResolver.NewestFirst.Compare(self, target.Candidate.Source) < 0;
    }

    /// <summary>
    /// The site's view of <paramref name="ids"/>: those that are candidates now (published, enabled weather outlet, published
    /// at or before now), each resolved against EVERY candidate superseder of its permalink (story 03's rule and order).
    /// </summary>
    private static async Task<Snapshot> LoadAsync(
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

        return new Snapshot(rows, WeatherSiteResolver.ResolveStates(listed, supersedersOnly, now));
    }

    private static async Task<List<ProductRow>> ReadRowsAsync(PulseDbContext db, IQueryable<ContentItem> source, DateTimeOffset? now)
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

        return [.. rows.Select(row => new ProductRow(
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
    private static WeatherProductCandidate? ToCandidate(ProductRow row)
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

    /// <summary>The stored product, read leniently (as for projection), or null when it does not read.</summary>
    private static WeatherProductPayload? Read(string payloadJson) =>
        WeatherKindSupport.TryParseObject(payloadJson) is { } stored
            ? WeatherPayloadReader.ReadProduct(stored, fromStore: true, [])
            : null;

    /// <summary>
    /// The staff session's human when the change comes from a staff request; otherwise the item's provenance. A provenance
    /// the alert source would refuse (an inject origin with no inject id, gate-1 L-4) falls back to a controller attribution
    /// of the same acting human, so a clear never fails on attribution alone.
    /// </summary>
    private async Task<ContentCaller> CallerAsync(ContentItem item)
    {
        if (_staffSession is not null
            && await _staffSession.GetCurrentStaffSessionAsync(CancellationToken.None) is { } staff)
        {
            return new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = staff.StaffUserId.ToString() };
        }

        var provenance = new ContentCaller
        {
            Origin = item.Origin,
            ActingHumanId = item.ActingHumanId,
            InjectId = item.Origin == ChannelVocabulary.OriginInject ? item.InjectId : null,
        };
        if (AlertRaiseValidator.ValidateCaller(provenance) is null)
        {
            return provenance;
        }

        return new ContentCaller
        {
            Origin = ChannelVocabulary.OriginController,
            ActingHumanId = string.IsNullOrWhiteSpace(item.ActingHumanId) || item.ActingHumanId.Length > ContentItem.MaxActingHumanIdLength
                ? FallbackActingHuman
                : item.ActingHumanId,
        };
    }

    private async Task TryAsync<T>(Guid productId, string step, Func<Task<T>> action)
    {
        try
        {
            await action();
        }
#pragma warning disable CA1031 // A lifecycle fault must never fail a change that has already committed; it is logged.
        catch (Exception ex)
        {
            LogStepFailed(ex, step, productId);
        }
#pragma warning restore CA1031
    }

    /// <summary>The participant projection is a pure method of the kind; no planner is needed for it.</summary>
    private static readonly WeatherProductDescriptor ProjectionKind = new();

    [LoggerMessage(
        EventId = 7550,
        Level = LogLevel.Warning,
        Message = "Weather alert lifecycle skipped for item {ItemId}: the ambient exercise scope is not the item's.")]
    private partial void LogOutOfScope(Guid itemId);

    [LoggerMessage(
        EventId = 7551,
        Level = LogLevel.Warning,
        Message = "Weather alert lifecycle step ({Step}) failed for product {ProductId}; the content change itself was committed.")]
    private partial void LogStepFailed(Exception exception, string step, Guid productId);

    private sealed record ProductRow(
        Guid Id,
        Guid OutletId,
        string OutletSlug,
        string Slug,
        string Headline,
        string PayloadJson,
        DateTimeOffset Published,
        DateTimeOffset Created,
        string Permalink);

    private sealed record ActiveAlert(Guid Id, string Severity, string Headline, DateTimeOffset? Expires);

    private sealed record Snapshot(IReadOnlyList<ProductRow> Rows, IReadOnlyList<WeatherResolvedProduct> Resolved);
}
