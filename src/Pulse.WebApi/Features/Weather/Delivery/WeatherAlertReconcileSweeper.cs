namespace Pulse.WebApi.Features.Weather.Delivery;

using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// The weather alert re-reconcile sweep (weather story 04, fresh-review CR-B): every <see cref="Interval"/>, for each exercise
/// whose scenario clock runs on this host and that has weather products or active weather alerts, converges the alert bar
/// on the Weather Desk site (<see cref="WeatherAlertConverger"/>), so a lifecycle step that failed, timed out or was skipped
/// is repaired without anyone noticing it first.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (XC-001).</b> The scoped-background pattern of <c>AlertExpirySweeper</c>: a trusted discovery read of
/// exercise ids only (<c>IgnoreQueryFilters</c>; no content leaves it), then each exercise in its OWN DI scope whose
/// <see cref="ExerciseContext.CurrentExerciseId"/> is set BEFORE <see cref="PulseDbContext"/> is resolved; every read and
/// write after that goes through the central exercise filter.
/// </para>
/// <para>
/// <b>What it changes.</b> Exactly the converger's rule, under the exercise's <see cref="WeatherAlertLifecycleGate"/> (so it
/// never interleaves with a lifecycle step): products in force that request an alert get it (raised first, then any wrong
/// one cleared); retracted, deleted, superseded, cancelled products lose theirs (a superseded product keeps its alert while its
/// superseder still lacks one); a product the site cannot see after a backward jump is left alone (D-03-4). Idempotent: a
/// product that carries its alert is never raised again, so a second sweep changes nothing.
/// </para>
/// <para>
/// <b>Bounded.</b> Per exercise: the in-force set (published, unexpired: story 03's never-dropped set), the sources of active
/// weather alerts, their superseders, and one status read for the alert sources the site does not list. The clears and raises
/// are attributed to <c>controller</c> / <c>weather-lifecycle</c> (staff-only telemetry).
/// </para>
/// <para>
/// <b>Cadence.</b> Every 15 seconds (first sweep one interval after start-up), doubling per consecutive failed sweep up to five
/// minutes: a missing warning alert is back within a quarter of a minute, at the cost of a few small indexed queries per
/// running exercise. An exercise whose clock is not running on this host is skipped (nothing to judge "in force" against).
/// </para>
/// </remarks>
public sealed partial class WeatherAlertReconcileSweeper : BackgroundService
{
    /// <summary>The time between sweeps.</summary>
    public static readonly TimeSpan Interval = TimeSpan.FromSeconds(15);

    /// <summary>The longest back-off after consecutive failed sweeps.</summary>
    public static readonly TimeSpan MaxFailureBackoff = TimeSpan.FromMinutes(5);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IExerciseClock _clock;
    private readonly WeatherAlertLifecycleGate _gate;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<WeatherAlertReconcileSweeper> _logger;

    // The last failure logged per exercise, so a persistent fault is logged once, not every sweep.
    private readonly ConcurrentDictionary<Guid, string> _exerciseFailures = new();

    /// <summary>Creates the sweep.</summary>
    /// <param name="scopeFactory">Creates the per-exercise scopes.</param>
    /// <param name="clock">The scenario clocks (only exercises whose clock runs here are swept).</param>
    /// <param name="gate">The per-exercise lifecycle gate.</param>
    /// <param name="timeProvider">The server wall clock (paces the loop only).</param>
    /// <param name="logger">Diagnostics (ids only).</param>
    public WeatherAlertReconcileSweeper(
        IServiceScopeFactory scopeFactory,
        IExerciseClock clock,
        WeatherAlertLifecycleGate gate,
        TimeProvider timeProvider,
        ILogger<WeatherAlertReconcileSweeper> logger)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(gate);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);
        _scopeFactory = scopeFactory;
        _clock = clock;
        _gate = gate;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>
    /// One sweep across exercises. One exercise's fault never stops the sweep for the rest.
    /// </summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How many products had an alert raised or cleared.</returns>
    public async Task<int> SweepAsync(CancellationToken cancellationToken = default)
    {
        List<Guid> exerciseIds;
        await using (var discoveryScope = _scopeFactory.CreateAsyncScope())
        {
            var db = discoveryScope.ServiceProvider.GetRequiredService<PulseDbContext>();

            // Trusted server-side discovery across exercises: exercise ids only, each then processed in its own scope.
            var withProducts = db.ContentItems
                .IgnoreQueryFilters()
                .Where(item => item.ChannelId == ChannelVocabulary.Weather
                    && item.Kind == ChannelVocabulary.KindWeatherProduct
                    && item.Status == ChannelVocabulary.StatusPublished
                    && item.DeletedAt == null
                    && item.ExerciseId != Guid.Empty)
                .Select(item => item.ExerciseId);
            var withAlerts = db.ChannelAlerts
                .IgnoreQueryFilters()
                .Where(alert => alert.SourceChannel == ChannelVocabulary.Weather
                    && alert.ClearedScenarioTime == null
                    && alert.DeletedAt == null
                    && alert.ExerciseId != Guid.Empty)
                .Select(alert => alert.ExerciseId);
            exerciseIds = await withProducts.Union(withAlerts).Distinct().ToListAsync(cancellationToken).ConfigureAwait(false);
        }

        foreach (var failed in _exerciseFailures.Keys)
        {
            if (!exerciseIds.Contains(failed))
            {
                _exerciseFailures.TryRemove(failed, out _);
            }
        }

        var changed = 0;
        foreach (var exerciseId in exerciseIds)
        {
            try
            {
                changed += await SweepExerciseAsync(exerciseId, cancellationToken).ConfigureAwait(false);
                _exerciseFailures.TryRemove(exerciseId, out _);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
#pragma warning disable CA1031 // One exercise's fault must not stop the sweep for any other exercise.
            catch (Exception ex)
            {
                var signature = $"{ex.GetType().FullName}: {ex.Message}";
                if (!_exerciseFailures.TryGetValue(exerciseId, out var logged)
                    || !string.Equals(logged, signature, StringComparison.Ordinal))
                {
                    LogExerciseSweepFailed(ex, exerciseId);
                    _exerciseFailures[exerciseId] = signature;
                }
            }
#pragma warning restore CA1031
        }

        return changed;
    }

    /// <summary>
    /// Converges ONE exercise's weather alerts on its site, inside that exercise's own scope and gate.
    /// </summary>
    /// <param name="exerciseId">The exercise (server-resolved; never a client value).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How many products had an alert raised or cleared.</returns>
    public async Task<int> SweepExerciseAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        if (exerciseId == Guid.Empty || _clock.CurrentScenarioTime(exerciseId) is null)
        {
            return 0;
        }

        var gate = _gate.For(exerciseId);
        if (!await gate.WaitAsync(_gate.WaitTimeout, cancellationToken).ConfigureAwait(false))
        {
            LogExerciseBusy(exerciseId);
            return 0;
        }

        try
        {
            return await SweepInScopeAsync(exerciseId).ConfigureAwait(false);
        }
        finally
        {
            gate.Release();
        }
    }

    /// <inheritdoc />
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Never sweep inline in the host's start-up: the first sweep waits one interval.
        await Task.Yield();
        var consecutiveFailures = 0;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(NextDelay(consecutiveFailures), _timeProvider, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }

            try
            {
                await SweepAsync(stoppingToken).ConfigureAwait(false);
                consecutiveFailures = 0;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
#pragma warning disable CA1031 // A transient failure (e.g. the database briefly unreachable) must not stop the sweep.
            catch (Exception ex)
            {
                consecutiveFailures++;
                if (consecutiveFailures == 1)
                {
                    LogSweepFailed(ex);
                }
            }
#pragma warning restore CA1031
        }
    }

    /// <summary>The wait before the next sweep: the interval, doubled per consecutive failure up to the cap.</summary>
    /// <param name="consecutiveFailures">How many sweeps in a row have failed.</param>
    /// <returns>How long to wait.</returns>
    public static TimeSpan NextDelay(int consecutiveFailures)
    {
        if (consecutiveFailures <= 0)
        {
            return Interval;
        }

        var backoffTicks = Interval.Ticks * Math.Pow(2, Math.Min(consecutiveFailures - 1, 30));
        return backoffTicks >= MaxFailureBackoff.Ticks ? MaxFailureBackoff : TimeSpan.FromTicks((long)backoffTicks);
    }

    private async Task<int> SweepInScopeAsync(Guid exerciseId)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();

        // Set the server-authoritative scope BEFORE resolving anything that captures it (COR-001).
        if (scope.ServiceProvider.GetRequiredService<IExerciseContext>() is not ExerciseContext context)
        {
            throw new InvalidOperationException(
                "The registered IExerciseContext is not settable; the weather alert sweep cannot establish its scope (COR-001).");
        }

        context.CurrentExerciseId = exerciseId;

        if (scope.ServiceProvider.GetService<IAlertRaiser>() is not { } raiser
            || _clock.CurrentScenarioTime(exerciseId) is not { } now)
        {
            return 0;
        }

        var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        var caller = new ContentCaller
        {
            Origin = ChannelVocabulary.OriginController,
            ActingHumanId = WeatherPublishedObserver.FallbackActingHuman,
        };
        var converger = new WeatherAlertConverger(db, raiser, caller, notes: null, _logger);

        var ids = await WeatherAlertConverger.SweepIdsAsync(db, now).ConfigureAwait(false);
        if (ids.Count == 0)
        {
            return 0;
        }

        var snapshot = await WeatherAlertConverger.LoadAsync(db, ids, now, visibleAnyTime: null).ConfigureAwait(false);
        var listed = snapshot.Rows.Select(row => row.Id).ToHashSet();

        // The alert sources the site does not list: gone (retracted, deleted) loses its alert; still published but hidden
        // (after a backward jump, or a disabled outlet) is left alone (D-03-4).
        var unlisted = ids.Where(id => !listed.Contains(id)).ToList();
        var published = unlisted.Count == 0
            ? []
            : (await db.ContentItems
                .AsNoTracking()
                .Where(item => unlisted.Contains(item.Id) && item.Status == ChannelVocabulary.StatusPublished)
                .Select(item => item.Id)
                .ToListAsync(CancellationToken.None)
                .ConfigureAwait(false))
                .ToHashSet();

        var changed = 0;

        // In-force products first (raise what is missing), so a superseded product's alert is cleared only when its
        // superseder carries its own.
        var missing = new HashSet<Guid>();
        var resolved = snapshot.Resolved.Where(product => listed.Contains(product.Candidate.Source.Item.Id)).ToList();
        foreach (var product in resolved.Where(WeatherSiteResolver.IsInForce))
        {
            var id = product.Candidate.Source.Item.Id;
            var outcome = await converger.ConvergeAsync(snapshot, id, now, gone: false).ConfigureAwait(false);
            changed += Count(outcome);
            if (outcome == WeatherAlertConverger.Outcome.Missing)
            {
                missing.Add(id);
            }
        }

        foreach (var product in resolved.Where(product => !WeatherSiteResolver.IsInForce(product)))
        {
            var id = product.Candidate.Source.Item.Id;
            var supersededBy = product.SupersededBy?.Source.Item.Id;
            var hold = supersededBy is { } by && missing.Contains(by) ? supersededBy : null;
            changed += await ClearCountAsync(db, converger, snapshot, id, now, gone: false, hold).ConfigureAwait(false);
        }

        foreach (var id in unlisted.Where(id => !published.Contains(id)))
        {
            changed += await ClearCountAsync(db, converger, snapshot, id, now, gone: true, hold: null).ConfigureAwait(false);
        }

        if (changed > 0)
        {
            LogRepaired(exerciseId, changed);
        }

        return changed;
    }

    /// <summary>Converges a product that should carry no alert; counts it when it had active alerts to clear.</summary>
    private static async Task<int> ClearCountAsync(
        PulseDbContext db,
        WeatherAlertConverger converger,
        WeatherAlertSnapshot snapshot,
        Guid id,
        DateTimeOffset now,
        bool gone,
        Guid? hold)
    {
        var before = await ActiveCountAsync(db, id, now).ConfigureAwait(false);
        if (before == 0)
        {
            return 0;
        }

        await converger.ConvergeAsync(snapshot, id, now, gone, hold).ConfigureAwait(false);
        return await ActiveCountAsync(db, id, now).ConfigureAwait(false) < before ? 1 : 0;
    }

    private static Task<int> ActiveCountAsync(PulseDbContext db, Guid id, DateTimeOffset now) =>
        db.ChannelAlerts
            .AsNoTracking()
            .CountAsync(
                alert => alert.SourceContentId == id
                    && alert.SourceChannel == ChannelVocabulary.Weather
                    && alert.ClearedScenarioTime == null
                    && (alert.ExpiresScenarioTime == null || alert.ExpiresScenarioTime > now),
                CancellationToken.None);

    private static int Count(WeatherAlertConverger.Outcome outcome) => outcome == WeatherAlertConverger.Outcome.Raised ? 1 : 0;

    [LoggerMessage(
        EventId = 7560,
        Level = LogLevel.Warning,
        Message = "Weather alert sweep failed; backing off. Not logged again until a sweep succeeds.")]
    private partial void LogSweepFailed(Exception exception);

    [LoggerMessage(
        EventId = 7561,
        Level = LogLevel.Error,
        Message = "Weather alert sweep failed for exercise {ExerciseId}; every other exercise was unaffected. The same failure is not logged again.")]
    private partial void LogExerciseSweepFailed(Exception exception, Guid exerciseId);

    [LoggerMessage(
        EventId = 7562,
        Level = LogLevel.Warning,
        Message = "Weather alert sweep skipped exercise {ExerciseId} this time: its lifecycle gate was busy.")]
    private partial void LogExerciseBusy(Guid exerciseId);

    [LoggerMessage(
        EventId = 7563,
        Level = LogLevel.Information,
        Message = "Weather alert sweep repaired {Count} product alert(s) in exercise {ExerciseId}.")]
    private partial void LogRepaired(Guid exerciseId, int count);
}
