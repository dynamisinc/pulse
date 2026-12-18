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
/// <item><description><b>Revise</b> brings the product's alert in line with it: a wrong one is replaced (raised first, then
/// cleared), a missing one is raised whatever its severity (fresh-review M-A), and one the product no longer asks for is
/// cleared.</description></item>
/// </list>
/// <para>
/// There is deliberately no time-jump hook: a backward jump leaves raised alerts as they are (D-03-4), and an alert expires
/// by its own <c>expires</c> (the alert source's sweep). The per-product rule is <see cref="WeatherAlertConverger"/>, shared with
/// <see cref="WeatherAlertReconcileSweeper"/>, which repairs whatever a failed, timed-out or skipped step here left.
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
    public const string SupersededAlertKeptMessage = WeatherAlertConverger.SupersededAlertKeptMessage;

    /// <summary>
    /// The result note when the funnel's own raise failed and the lifecycle's retry raised the alert (fresh-review L-A): the
    /// funnel's failure warning stays on the result, so this says the alert is up after all.
    /// </summary>
    public const string RaisedOnRetryMessage =
        "alert: raised_on_retry. The alert was raised on a second attempt; it is on the alert bar.";

    /// <summary>The result note when the lifecycle could not get the exercise's gate in time.</summary>
    public const string GateTimeoutMessage =
        "alert: lifecycle_busy. The weather alert lifecycle was busy for too long, so the alerts for this change were not updated yet. The alert bar is re-checked automatically within a minute.";

    /// <summary>The result note when a clear or raise failed twice.</summary>
    /// <param name="step">"clear" or "raise".</param>
    /// <param name="productId">The product whose alert it was.</param>
    /// <returns>The note.</returns>
    public static string StepFailedMessage(string step, Guid productId) => WeatherAlertConverger.StepFailedMessage(step, productId);

    /// <summary>The acting human recorded when an item carries none usable (staff-only telemetry; never on the wire).</summary>
    internal const string FallbackActingHuman = "weather-lifecycle";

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
        return ReconcileAsync(item, Lifecycle.Published, outcome);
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

    private async Task ReconcileAsync(ContentItem item, Lifecycle lifecycle, PublishSideEffectsOutcome? sideEffects = null)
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
            await ReconcileInScopeAsync(item, lifecycle, exerciseId, caller, sideEffects);
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task ReconcileInScopeAsync(
        ContentItem item, Lifecycle lifecycle, Guid exerciseId, ContentCaller caller, PublishSideEffectsOutcome? sideEffects)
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
        var converger = new WeatherAlertConverger(db, raiser, caller, _notes, _logger);

        // The item as it is NOW (inside the gate), not as the step that queued this saw it: a retract that committed between
        // a publish and its alert (M-1) is seen here, and the item's alert is cleared.
        var status = await db.ContentItems
            .AsNoTracking()
            .Where(row => row.Id == item.Id)
            .Select(row => row.Status)
            .FirstOrDefaultAsync(CancellationToken.None);
        var gone = lifecycle == Lifecycle.Retracted || !string.Equals(status, ChannelVocabulary.StatusPublished, StringComparison.Ordinal);

        var stored = WeatherAlertConverger.Read(item.PayloadJson);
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
        var snapshot = await WeatherAlertConverger.LoadAsync(db, affected, now, restoring ? item.Id : null);
        var visibleOnlyByOverride = restoring
            && now is { } at
            && snapshot.Rows.FirstOrDefault(row => row.Id == item.Id) is { } self
            && self.Published > at;

        // The item itself, on every lifecycle step: it converges on the site (raise first, then clear). On a first issuance
        // the funnel has already raised its alert, so this only checks it; if the funnel's raise failed, this is the one
        // retry (L-A), and it can never double an alert that exists (it raises only when none matches).
        var selfOutcome = await converger.ConvergeAsync(snapshot, item.Id, now, gone);
        if (selfOutcome == WeatherAlertConverger.Outcome.Raised && sideEffects is { AlertRequested: true, AlertId: null })
        {
            _notes?.Add(RaisedOnRetryMessage);
        }

        if (targetId is not { } target || target == item.Id)
        {
            return;
        }

        // H-1: a product the site cannot see yet never retires a target the site still shows.
        if (visibleOnlyByOverride)
        {
            return;
        }

        // CR-1, along the whole chain (fresh-review CR-1): the target's alert is cleared only once every product on its
        // supersession path to the in-force head carries the alert it should — including this item, and the head when the
        // item is a revised middle link. When the item is gone the target converges on its own (an un-superseded target in
        // force gets its alert back).
        var holdFor = await converger.HoldForAsync(snapshot, target, now, missing: null)
            ?? (!gone && selfOutcome == WeatherAlertConverger.Outcome.Missing ? new WeatherAlertHold(item.Id, BeyondSnapshot: false) : null);
        await converger.ConvergeAsync(snapshot, target, now, gone: false, holdFor);
    }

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

    [LoggerMessage(
        EventId = 7550,
        Level = LogLevel.Warning,
        Message = "Weather alert lifecycle skipped for item {ItemId}: the ambient exercise scope is not the item's.")]
    private partial void LogOutOfScope(Guid itemId);

    [LoggerMessage(
        EventId = 7553,
        Level = LogLevel.Error,
        Message = "Weather alert lifecycle skipped for item {ItemId}: the exercise's lifecycle gate was not free within {Timeout}.")]
    private partial void LogGateTimeout(Guid itemId, TimeSpan timeout);
}
