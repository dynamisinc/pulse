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
/// <item><description><b>Publish</b> of an <c>update</c> / <c>upgrade</c>: the funnel raises the new alert, THEN (in
/// <see cref="OnPublishSideEffectsCompletedAsync"/>) the superseded product's alert is cleared (D-03-2), and only if the
/// new product carries the alert it should; otherwise the old alert stays up and the publish result says so (cold-review
/// CR-1: a stale watch is better than an empty bar). A <c>cancel</c> clears it and raises none (D-03-1).</description></item>
/// <item><description><b>Retract</b> (or soft-delete) clears the product's own alert; if it was the superseder that retired its
/// target, the target is un-superseded (D-03-2) and gets its alert back when it is still in force, requests one and has
/// not expired.</description></item>
/// <item><description><b>Restore</b> (retracted → published; the funnel replays no options) gives the product its alert back
/// on the same terms, even before the site can see it again after a backward jump, and re-retires its target, but only
/// when the site can see the restored product (cold-review H-1, D-03-4).</description></item>
/// <item><description><b>Revise</b> replaces the product's active alert when its headline, severity or expiry no longer match,
/// so the alert message and the headline never diverge; it raises an alert the product did not have only for a non-cancel
/// warning.</description></item>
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
/// <c>AlertDto</c>. A failed clear or raise is retried once, then logged at Error and reported on the change's result
/// (<see cref="ContentPublishNotes"/>); it never fails the change that already committed. Every step runs inside the
/// exercise's <see cref="WeatherAlertLifecycleGate"/>, with a timeout.
/// </para>
/// </remarks>
public sealed partial class WeatherPublishedObserver : IContentPublishedObserver
{
    private readonly IServiceScopeFactory _scopes;
    private readonly IExerciseContext _exerciseContext;
    private readonly WeatherAlertLifecycleGate _gate;
    private readonly ICurrentStaffSessionAccessor? _staffSession;
    private readonly ILogger<WeatherPublishedObserver> _logger;
    private readonly ContentPublishNotes? _notes;

    /// <summary>Creates the observer.</summary>
    /// <param name="scopes">Creates the observer's own unit of work.</param>
    /// <param name="exerciseContext">The ambient, server-resolved exercise scope.</param>
    /// <param name="gate">Serializes this exercise's lifecycle steps on this host (gate-1 M-2).</param>
    /// <param name="logger">Diagnostics (ids only, never content).</param>
    /// <param name="staffSession">The current staff session, when the change comes from a staff request.</param>
    /// <param name="notes">The current change's result notes (the request's scope), when there is one.</param>
    public WeatherPublishedObserver(
        IServiceScopeFactory scopes,
        IExerciseContext exerciseContext,
        WeatherAlertLifecycleGate gate,
        ILogger<WeatherPublishedObserver> logger,
        ICurrentStaffSessionAccessor? staffSession = null,
        ContentPublishNotes? notes = null)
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
        _notes = notes;
    }

    /// <summary>The result note when a superseded product's alert was left up because the new product has no alert yet.</summary>
    public const string SupersededAlertKeptMessage =
        "alert: kept_superseded. The new product's alert could not be raised, so the alert of the product it replaces was left up. Revise the new product to try again; the old alert is cleared once the new one is up.";

    /// <summary>The result note when the lifecycle could not get the exercise's gate in time.</summary>
    public const string GateTimeoutMessage =
        "alert: lifecycle_busy. The weather alert lifecycle was busy for too long, so the alerts for this change were not updated. Check the alert bar.";

    /// <summary>The result note when a clear or raise failed twice.</summary>
    /// <param name="step">"clear" or "raise".</param>
    /// <param name="productId">The product whose alert it was.</param>
    /// <returns>The note.</returns>
    public static string StepFailedMessage(string step, Guid productId) =>
        $"alert: lifecycle_failed. Could not {step} the alert for weather product {productId} after a retry. Check the alert bar.";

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
        // keeps RetractedScenarioTime on a restore, so a stamped item here is a restore. A first issuance is reconciled
        // once its side effects have run (OnPublishSideEffectsCompletedAsync, cold-review CR-1).
        return item.RetractedScenarioTime is null ? Task.CompletedTask : ReconcileAsync(item, Lifecycle.Restored);
    }

    /// <inheritdoc />
    public Task OnPublishSideEffectsCompletedAsync(
        ContentItem item, PublishSideEffectsOutcome outcome, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(outcome);
        return ReconcileAsync(item, Lifecycle.Published);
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

        // One lifecycle step at a time per exercise (M-2): the read-then-clear/raise below must not interleave. Bounded
        // (cold-review L-1): a hung alert source skips this step (logged, reported) rather than blocking the exercise.
        var gate = _gate.For(exerciseId);
        if (!await gate.WaitAsync(_gate.WaitTimeout, CancellationToken.None))
        {
            LogGateTimeout(item.Id, _gate.WaitTimeout);
            _notes?.Add(GateTimeoutMessage);
            return;
        }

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

        // The item as it is NOW (inside the gate), not as the step that queued this saw it: a retract that committed between
        // a publish and its alert (cold-review M-1) is seen here, and the item's alert is cleared.
        var status = await db.ContentItems
            .AsNoTracking()
            .Where(row => row.Id == item.Id)
            .Select(row => row.Status)
            .FirstOrDefaultAsync(CancellationToken.None);
        var gone = lifecycle == Lifecycle.Retracted || !string.Equals(status, ChannelVocabulary.StatusPublished, StringComparison.Ordinal);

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
        // like D-03-4, where alerts already raised stay through a backward jump (M-3).
        var restoring = !gone && lifecycle == Lifecycle.Restored;
        var snapshot = await LoadAsync(db, affected, now, restoring ? item.Id : null);
        var visibleOnlyByOverride = restoring
            && now is { } at
            && snapshot.Rows.FirstOrDefault(row => row.Id == item.Id) is { } self
            && self.Published > at;

        // The item itself. On a first issuance the funnel has already raised (or failed to raise) its alert: this only
        // checks it (and clears it if the item is gone), never raises a second.
        var mayRaiseSelf = gone
            ? Raise.Never
            : lifecycle switch
            {
                Lifecycle.Restored => Raise.Always,
                Lifecycle.Revised => Raise.EmergencyOnly, // a non-cancel warning always carries its alert (CR-2)
                _ => Raise.Never,
            };
        var selfCarriesItsAlert = await ReconcileProductAsync(
            db, raiser, caller, snapshot, item.Id, now, mayRaiseSelf, gone, holdClearsFor: null);

        if (targetId is not { } target || target == item.Id)
        {
            return;
        }

        if (gone)
        {
            // Re-raised only when the gone item was the newer superseder the site honoured (it un-supersedes the target).
            var mayRaise = WasHonouredSuperseder(item, stored!, snapshot, target) ? Raise.Always : Raise.Never;
            await ReconcileProductAsync(db, raiser, caller, snapshot, target, now, mayRaise, gone: false, holdClearsFor: null);
            return;
        }

        // Cold-review H-1: a product the site cannot see yet never retires a target the site still shows.
        if (visibleOnlyByOverride)
        {
            return;
        }

        // Cold-review CR-1: the target's alert is cleared only once the item carries the alert it should.
        await ReconcileProductAsync(
            db, raiser, caller, snapshot, target, now, Raise.Never, gone: false, holdClearsFor: selfCarriesItsAlert ? null : item.Id);
    }

    /// <summary>
    /// Brings one product's active alert(s) in line with what it should carry: none when it is not in force, requests none
    /// or has expired; otherwise exactly one with its headline verbatim, its mapped severity and its expiry. A product the
    /// site cannot see right now (published after scenario now after a backward jump, or in a disabled outlet) is left as
    /// it is (D-03-4: alerts already raised stay), unless it is <paramref name="gone"/> (retracted or deleted).
    /// </summary>
    /// <param name="holdClearsFor">
    /// When set, the superseding product that has no alert yet: nothing is cleared (CR-1), and that is logged and reported.
    /// </param>
    /// <returns>False only when the product should carry an alert and, after this, does not.</returns>
    private async Task<bool> ReconcileProductAsync(
        PulseDbContext db,
        IAlertRaiser raiser,
        ContentCaller caller,
        Snapshot snapshot,
        Guid productId,
        DateTimeOffset? now,
        Raise mayRaise,
        bool gone,
        Guid? holdClearsFor)
    {
        var resolved = snapshot.Resolved.FirstOrDefault(product => product.Candidate.Source.Item.Id == productId);
        var row = snapshot.Rows.FirstOrDefault(candidate => candidate.Id == productId);
        if (!gone && (resolved is null || row is null))
        {
            return true;
        }

        WeatherDesiredAlert? desired = null;
        if (!gone && resolved is not null && row is not null && WeatherSiteResolver.IsInForce(resolved) && Read(row.PayloadJson) is { } product)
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

        // Clear everything but the one matching alert (never two for one product), unless the clear is held (CR-1).
        var toClear = active.Where(alert => alert != keep).ToList();
        if (holdClearsFor is { } superseder && toClear.Count > 0)
        {
            LogSupersededAlertKept(productId, superseder);
            _notes?.Add(SupersededAlertKeptMessage);
            return true;
        }

        foreach (var alert in toClear)
        {
            await TryAsync(db, productId, "clear", () => raiser.ClearAsync(alert.Id, caller, CancellationToken.None));
        }

        if (desired is null || keep is not null)
        {
            return true;
        }

        var allowed = mayRaise == Raise.Always
            || (mayRaise == Raise.EmergencyOnly && desired.Severity == ChannelVocabulary.SeverityEmergency);
        if (row is null || !(allowed || active.Count > 0))
        {
            return false;
        }

        return await TryAsync(db, productId, "raise", () => raiser.RaiseAsync(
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

    /// <summary>
    /// Runs one clear or raise, retrying once (cold-review M-2). A second failure is logged at Error and reported on the
    /// change's result; it never throws (the content change has already committed).
    /// </summary>
    /// <returns>Whether the step succeeded.</returns>
    private async Task<bool> TryAsync<T>(PulseDbContext db, Guid productId, string step, Func<Task<T>> action)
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
                db.ChangeTracker.Clear(); // a half-made write must not ride along on the retry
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

    /// <summary>The participant projection is a pure method of the kind; no planner is needed for it.</summary>
    private static readonly WeatherProductDescriptor ProjectionKind = new();

    [LoggerMessage(
        EventId = 7550,
        Level = LogLevel.Warning,
        Message = "Weather alert lifecycle skipped for item {ItemId}: the ambient exercise scope is not the item's.")]
    private partial void LogOutOfScope(Guid itemId);

    [LoggerMessage(
        EventId = 7551,
        Level = LogLevel.Error,
        Message = "Weather alert lifecycle step ({Step}) failed twice for product {ProductId}; the content change itself was committed.")]
    private partial void LogStepFailed(Exception exception, string step, Guid productId);

    [LoggerMessage(
        EventId = 7552,
        Level = LogLevel.Error,
        Message = "Weather alert for product {ProductId} was kept: its superseder {SupersederId} has no alert yet, so an active warning is not left without one.")]
    private partial void LogSupersededAlertKept(Guid productId, Guid supersederId);

    [LoggerMessage(
        EventId = 7553,
        Level = LogLevel.Error,
        Message = "Weather alert lifecycle skipped for item {ItemId}: the exercise's lifecycle gate was not free within {Timeout}.")]
    private partial void LogGateTimeout(Guid itemId, TimeSpan timeout);

    [LoggerMessage(
        EventId = 7554,
        Level = LogLevel.Warning,
        Message = "Weather alert lifecycle step ({Step}) failed for product {ProductId}; retrying once.")]
    private partial void LogStepRetrying(Exception exception, string step, Guid productId);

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
