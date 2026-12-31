namespace Pulse.WebApi.Features.Channels.Content.Scheduling;

using System.Collections.Concurrent;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Persistence;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// The scheduled-publish runner (channels-foundation story 05; NWS-013, PRS-003, COR-050/051): a hosted service that
/// publishes each <c>scheduled</c> content item once the exercise's scenario time reaches its
/// <see cref="Data.Entities.ContentItem.ScheduledScenarioTime"/>, so embargoed releases and scheduled articles go live
/// with every console closed and survive a restart. A thin loop over <see cref="IContentPublishService.PublishAsync"/>:
/// it adds no lifecycle logic of its own.
/// </summary>
/// <remarks>
/// <para>
/// <b>Scope for a non-request caller (COR-001), the <c>InjectBurstRunner</c> pattern.</b> A trusted discovery read takes
/// only <c>(ExerciseId, Id, ScheduledScenarioTime, Version)</c> of scheduled items across exercises
/// (<c>IgnoreQueryFilters</c>, no content leaves it). Each due item is then published inside its OWN DI scope whose
/// <see cref="ExerciseContext.CurrentExerciseId"/> (and organization) is set BEFORE the funnel and
/// <see cref="PulseDbContext"/> are resolved, so every read and write is confined to that exercise.
/// </para>
/// <para>
/// <b>Due is scenario time.</b> An item is due when its scheduled instant is at or before the exercise's scenario time
/// (<see cref="IExerciseClock"/>, else the persisted <c>Exercise.CurrentScenarioTime</c>). An exercise whose scenario
/// time is unknown publishes nothing: the wall clock never decides. Due items go out in scheduled order, and the funnel
/// stamps each with its OWN scheduled time, so a forward jump past several keeps the timeline honest (COR-051). A
/// backward jump makes nothing due and never un-publishes anything. Only an exercise whose lifecycle state fires
/// scenario content (COR-032 <c>live</c>) publishes: a <c>build</c>, <c>staged</c>, <c>paused</c>, <c>completed</c> or
/// <c>archived</c> exercise keeps its items scheduled, however stale its persisted scenario time.
/// </para>
/// <para>
/// <b>Publish options (FC-7a).</b> The runner calls <see cref="IScheduledContentPublisher.PublishDueAsync"/>, the funnel's
/// option-less publish (exactly <c>PublishAsync(id, null, …)</c> plus the claim below), so it replays the item's
/// persisted <c>PublishOptionsJson</c> or the kind's <c>ResolvePublishOptions</c>; the alert and paired post chosen at
/// schedule time fire at publish. The caller is the human who scheduled the item (<see cref="ScheduledByReader"/>).
/// </para>
/// <para>
/// <b>Exactly once (the <c>Version</c> token).</b> The publish is a claim on the item as discovered: it goes ahead only
/// if the item is still <c>scheduled</c>, still due and still at the discovered <c>Version</c>, and it commits under
/// the item's concurrency token. So a second instance (or a tick retried after a restart) loses the race, and a staff
/// unschedule, edit or reschedule that landed since discovery wins; either way the runner gets
/// <see cref="ContentPublishOutcome.Conflict"/> and skips silently. The side effects run only after the winning commit,
/// so they never fire twice.
/// </para>
/// <para>
/// <b>A refusal is visible, not a retry loop.</b> When the funnel refuses the publish (<c>Invalid</c>: a deleted outlet,
/// a payload that no longer validates; or <c>Held</c> by a gate), <see cref="IScheduledContentPublisher"/> returns
/// the item to <c>draft</c> with a staff-visible <c>LastError</c> and one <c>content_schedule_failed</c> event, so it is
/// not found again.
/// </para>
/// <para>
/// <b>Pause tiers.</b> Under WORLD FROZEN (or a frozen clock) an exercise publishes nothing and its items stay
/// <c>scheduled</c>. INJECTS PAUSED and ENGINE PAUSED do not block: scheduled content is authored world content, not an
/// inject or engine output.
/// </para>
/// <para>
/// <b>Cadence, and sleeping while idle (#673).</b> One sweep every <see cref="ContentScheduleRunnerOptions.Interval"/>
/// while a scheduled item waits in an exercise whose clock is RUNNING (its scenario time moves, so it can come due with
/// no write). Otherwise the runner SLEEPS (<see cref="ContentScheduleRunnerOptions.IdleSleep"/>, indefinitely by
/// default) so the serverless database can auto-pause: nothing scheduled can come due without a write or a clock change,
/// and each wakes it through <see cref="ContentScheduleSignal"/> — the funnel's schedule (after commit), any clock change
/// (a start, a jump, leaving Freeze: <c>WakeOnClockChange</c>), and the coordinated <c>BackgroundWorkSafetySweep</c>. No
/// database work while the host starts (the first sweep waits one interval or a wake-up, and is what picks up items left
/// due by a restart); a failing sweep backs off, doubling up to
/// <see cref="ContentScheduleRunnerOptions.MaxFailureBackoff"/>, and a repeated failure is logged once. One poisoned item
/// is logged once and never stops the rest. A connection-level fault (the database itself failing) stops its exercise for
/// that sweep: the exercise's remaining due items wait for the next one.
/// </para>
/// <para>
/// <b>Inert in a host that does not compose the world.</b> The pause tiers and the exercise clock are what make a publish
/// safe (Freeze, scenario time), so a host that registers neither (a slice test host calling <c>AddChannels()</c> alone)
/// gets a runner that logs once and does nothing, rather than a host that fails to start or a runner that publishes
/// blind. <c>Program.cs</c> composes both; the composition-root wiring test pins that the runner is live there.
/// </para>
/// </remarks>
public sealed partial class ContentScheduleRunner : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly PauseTierRegistry? _pauseTiers;
    private readonly IExerciseClock? _clock;
    private readonly TimeProvider _timeProvider;
    private readonly ContentScheduleSignal _signal;
    private readonly ContentScheduleRunnerOptions _options;
    private readonly ILogger<ContentScheduleRunner> _logger;

    // The failure last logged for each item that is failing, so a poisoned item is logged once, not every sweep.
    private readonly ConcurrentDictionary<Guid, string> _itemFailures = new();

    // Consecutive NON-transient faults per item at the version they happened on, and when the run began (L-3, H-2): enough
    // of them over a long enough run return the item to draft.
    private readonly ConcurrentDictionary<Guid, (int Version, int Count, DateTimeOffset FirstFault, DateTimeOffset LastFault)> _itemFaults = new();

    // The "who scheduled it" read failure last logged per exercise (H-1), so a failing exercise is logged once.
    private readonly ConcurrentDictionary<Guid, string> _exerciseReadFailures = new();

    // Who scheduled each item, by (item, version) (M-2): read once per exercise per sweep for the items not cached yet.
    private readonly ConcurrentDictionary<(Guid ItemId, int Version), ScheduledBy> _scheduledBy = new();

    /// <summary>Creates the runner.</summary>
    /// <param name="scopeFactory">Creates the discovery scope and one scope per item.</param>
    /// <param name="pauseTiers">The in-memory tiered-pause state; null (not composed) makes the runner inert.</param>
    /// <param name="clock">The native exercise clock (scenario time, COR-053); null (not composed) makes the runner inert.</param>
    /// <param name="timeProvider">The server clock driving the cadence only.</param>
    /// <param name="signal">The wake-up line a schedule, a clock change and the safety sweep poke.</param>
    /// <param name="options">The cadences.</param>
    /// <param name="logger">Diagnostics logger.</param>
    public ContentScheduleRunner(
        IServiceScopeFactory scopeFactory,
        PauseTierRegistry? pauseTiers,
        IExerciseClock? clock,
        TimeProvider timeProvider,
        ContentScheduleSignal signal,
        ContentScheduleRunnerOptions options,
        ILogger<ContentScheduleRunner> logger)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(signal);
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _pauseTiers = pauseTiers;
        _clock = clock;
        _timeProvider = timeProvider;
        _signal = signal;
        _options = options;
        _logger = logger;
    }

    /// <summary>
    /// The wait before the next sweep: <see cref="ContentScheduleRunnerOptions.Interval"/> while the last sweep left an
    /// item waiting in a running exercise, <see cref="ContentScheduleRunnerOptions.IdleSleep"/> (until woken) otherwise —
    /// and after <paramref name="consecutiveFailures"/> failed sweeps in a row the interval doubled per further failure,
    /// never more than <see cref="ContentScheduleRunnerOptions.MaxFailureBackoff"/> and never less than the interval.
    /// </summary>
    /// <param name="waiting">How many items the last successful sweep left waiting in an exercise whose clock runs.</param>
    /// <param name="consecutiveFailures">How many sweeps in a row have failed (0 after a success).</param>
    /// <param name="options">The cadences.</param>
    /// <returns>How long to wait (a wake-up still cuts it short).</returns>
    public static TimeSpan NextDelay(int waiting, int consecutiveFailures, ContentScheduleRunnerOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);

        var interval = options.Interval > TimeSpan.Zero ? options.Interval : TimeSpan.FromSeconds(5);
        if (consecutiveFailures <= 0)
        {
            return waiting > 0 ? interval : options.IdleSleep;
        }

        var cap = BackoffCap(options);
        var backoffTicks = interval.Ticks * Math.Pow(2, Math.Min(consecutiveFailures - 1, 30));
        return backoffTicks >= cap.Ticks ? cap : TimeSpan.FromTicks((long)backoffTicks);
    }

    /// <summary>The longest a failing sweep backs off: <see cref="ContentScheduleRunnerOptions.MaxFailureBackoff"/>, but never
    /// less than the sweep interval.</summary>
    private static TimeSpan BackoffCap(ContentScheduleRunnerOptions options)
    {
        var interval = options.Interval > TimeSpan.Zero ? options.Interval : TimeSpan.FromSeconds(5);
        return options.MaxFailureBackoff > interval ? options.MaxFailureBackoff : interval;
    }

    /// <summary>Whether the host composed what a safe publish needs (the pause tiers and the exercise clock).</summary>
    public bool IsActive => _pauseTiers is not null && _clock is not null;

    /// <summary>
    /// One sweep: discovers the scheduled items, then publishes each due one, in scheduled order, inside its exercise's
    /// own scope. A failure on one item never stops the sweep for the rest, except a connection-level fault, after which the
    /// rest of that exercise's due items wait for the next sweep.
    /// </summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How many items this sweep published.</returns>
    public async Task<int> RunTickAsync(CancellationToken cancellationToken = default) =>
        (await SweepAsync(cancellationToken).ConfigureAwait(false)).Published;

    /// <summary>
    /// The sweep behind <see cref="RunTickAsync"/>: how many items it published, and how many it left WAITING in an
    /// exercise whose clock runs (they can come due with no write, so the loop keeps its cadence instead of sleeping).
    /// </summary>
    internal async Task<(int Published, int Waiting)> SweepAsync(CancellationToken cancellationToken = default)
    {
        if (_pauseTiers is not { } pauseTiers || _clock is not { } clock)
        {
            return (0, 0);
        }

        List<ScheduledItem> scheduled;
        Dictionary<Guid, ExerciseFacts> exercises;
        await using (var discoveryScope = _scopeFactory.CreateAsyncScope())
        {
            var dbContext = discoveryScope.ServiceProvider.GetRequiredService<PulseDbContext>();

            // Trusted server-side discovery across exercises: ids and the schedule only, each item then published in its
            // own scope. A fixed order (exercise, scheduled time, id) keeps the publish order stable and honest.
            scheduled = await dbContext.ContentItems
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(item => item.Status == ChannelVocabulary.StatusScheduled
                    && item.DeletedAt == null
                    && item.ScheduledScenarioTime != null
                    && item.ExerciseId != Guid.Empty)
                .OrderBy(item => item.ExerciseId)
                .ThenBy(item => item.ScheduledScenarioTime)
                .ThenBy(item => item.Id)
                .Select(item => new ScheduledItem(item.ExerciseId, item.Id, item.ScheduledScenarioTime!.Value, item.Version))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            var exerciseIds = scheduled.Select(item => item.ExerciseId).Distinct().ToList();
            if (exerciseIds.Count == 0)
            {
                _itemFailures.Clear();
                _itemFaults.Clear();
                _scheduledBy.Clear();
                _exerciseReadFailures.Clear();
                return (0, 0);
            }

            // org-scope-exempt(ResolvedScope): the ids are the exercises of scheduled items the trusted discovery read above
            // found (never a request field); each row supplies that exercise's own tenant and persisted scenario time for
            // its per-item scope, so the read cannot reach another exercise or customer tenant.
            exercises = await dbContext.Exercises
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(exercise => exerciseIds.Contains(exercise.Id))
                .Select(exercise => new ExerciseFacts(
                    exercise.Id, exercise.OrganizationId, exercise.Status, exercise.CurrentScenarioTime))
                .ToDictionaryAsync(exercise => exercise.ExerciseId, cancellationToken)
                .ConfigureAwait(false);
        }

        // Forget what is known about items that are no longer scheduled (published, back to draft, deleted) or have moved
        // to another version, so the maps cannot grow.
        var scheduledIds = scheduled.Select(item => item.ItemId).ToHashSet();
        var scheduledVersions = scheduled.Select(item => (item.ItemId, item.Version)).ToHashSet();
        foreach (var failedItem in _itemFailures.Keys)
        {
            if (!scheduledIds.Contains(failedItem))
            {
                _itemFailures.TryRemove(failedItem, out _);
            }
        }

        foreach (var faultedItem in _itemFaults.Keys)
        {
            if (!scheduledIds.Contains(faultedItem))
            {
                _itemFaults.TryRemove(faultedItem, out _);
            }
        }

        foreach (var key in _scheduledBy.Keys)
        {
            if (!scheduledVersions.Contains(key))
            {
                _scheduledBy.TryRemove(key, out _);
            }
        }

        foreach (var failedExercise in _exerciseReadFailures.Keys)
        {
            if (!exercises.ContainsKey(failedExercise))
            {
                _exerciseReadFailures.TryRemove(failedExercise, out _);
            }
        }

        var published = 0;
        var waiting = 0;
        var exercisesWithDueItems = 0;
        Exception? lastReadFailure = null;
        var readFailures = 0;
        var exercisesAttempted = 0;
        var exercisesEndedOnConnectionFault = 0;
        Exception? lastConnectionFault = null;
        foreach (var group in scheduled.GroupBy(item => item.ExerciseId))
        {
            if (!exercises.TryGetValue(group.Key, out var exercise))
            {
                continue;
            }

            var running = clock.IsRunning(group.Key);

            // Not live: nothing publishes. Going live wakes the runner only when it starts a COLD clock (engine-runtime/09), so while
            // the clock of an exercise that can still GET to live (build, staged, paused) runs, its items stay WAITING and
            // the cadence continues. An ended exercise leaves the runner asleep: if it is reopened (#580), going live wakes the runner.
            if (!ExerciseLifecycleStates.BehaviourOf(exercise.Status).ScenarioContentFires)
            {
                var canGoLive = !ExerciseLifecycleStates.HasEnded(exercise.Status)
                    && (ExerciseLifecycleStates.IsTransitionAllowed(exercise.Status, ExerciseLifecycleStates.Live)
                        || ExerciseLifecycleStates.IsTransitionAllowed(exercise.Status, ExerciseLifecycleStates.Staged));
                waiting += running && canGoLive ? group.Count() : 0;
                continue;
            }

            // Frozen, or scenario time unknown: nothing can come due until a clock change, which wakes the runner.
            if (pauseTiers.GetTier(group.Key) == PauseTier.Freeze
                || clock.IsFrozen(group.Key)
                || (clock.CurrentScenarioTime(group.Key) ?? exercise.CurrentScenarioTime) is not { } scenarioNow)
            {
                continue;
            }

            var due = group.Where(item => item.ScheduledScenarioTime <= scenarioNow).ToList();
            waiting += running ? group.Count() - due.Count : 0;
            if (due.Count == 0)
            {
                continue;
            }

            // M-2: who scheduled the due items, ONE telemetry read per exercise for those not already known. H-1: a failed
            // read stops THIS exercise only (its due items wait for the next sweep); every other exercise still publishes.
            exercisesWithDueItems++;
            Dictionary<Guid, ScheduledBy> scheduledBy;
            try
            {
                scheduledBy = await ScheduledByAsync(exercise, due, cancellationToken).ConfigureAwait(false);
                _exerciseReadFailures.TryRemove(group.Key, out _);
            }
            catch (Exception) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
#pragma warning disable CA1031 // One exercise's failed read must not stop scheduled publishing in any other exercise.
            catch (Exception ex)
            {
                var signature = FailureSignature(ex);
                if (!_exerciseReadFailures.TryGetValue(group.Key, out var logged)
                    || !string.Equals(logged, signature, StringComparison.Ordinal))
                {
                    LogScheduledByReadFailed(ex, group.Key);
                    _exerciseReadFailures[group.Key] = signature;
                }

                waiting += due.Count;
                readFailures++;
                lastReadFailure = ex;
                continue;
            }
#pragma warning restore CA1031

            var attempted = false;
            for (var index = 0; index < due.Count; index++)
            {
                var item = due[index];

                // M-1: Freeze can land mid-sweep (a publish takes time); the rest of this exercise's items wait for it to lift.
                if (pauseTiers.GetTier(group.Key) == PauseTier.Freeze || clock.IsFrozen(group.Key))
                {
                    break;
                }

                if (!scheduledBy.TryGetValue(item.ItemId, out var by))
                {
                    continue; // not visible in its own scope (deleted since discovery): nothing to publish
                }

                attempted = true;
                try
                {
                    var outcome = await PublishItemAsync(item, exercise, by, cancellationToken).ConfigureAwait(false);
                    _itemFailures.TryRemove(item.ItemId, out _);
                    _itemFaults.TryRemove(item.ItemId, out _);
                    if (outcome == ItemOutcome.Frozen)
                    {
                        break; // Freeze landed just before this publish: the rest wait for it to lift (a clock change wakes us)
                    }

                    if (outcome == ItemOutcome.NotLive)
                    {
                        // The exercise left live (EndEx, a pause) mid-sweep: nothing more publishes in it this sweep.
                        waiting += clock.IsRunning(group.Key) ? due.Count - index : 0;
                        break;
                    }

                    switch (outcome)
                    {
                        case ItemOutcome.Published:
                            published++;
                            break;
                        case ItemOutcome.StillScheduled:
                            waiting += running ? 1 : 0;
                            break;
                    }
                }
                catch (Exception) when (cancellationToken.IsCancellationRequested)
                {
                    throw;
                }
#pragma warning disable CA1031 // One item's fault must not stop scheduled publishing for any other item.
                catch (Exception ex)
                {
                    var signature = FailureSignature(ex);
                    if (!_itemFailures.TryGetValue(item.ItemId, out var logged)
                        || !string.Equals(logged, signature, StringComparison.Ordinal))
                    {
                        LogItemFailed(ex, item.ExerciseId, item.ItemId);
                        _itemFailures[item.ItemId] = signature;
                    }

                    // A CONNECTION-level fault (a failover, a serverless resume, a timeout, a dropped connection) is never
                    // counted (H-2): a due warning must not be dropped because the database blinked. The rest of this exercise
                    // waits too, since its items would hit the same failing database (M-2).
                    if (IsConnectionFault(ex))
                    {
                        waiting += due.Count - index;
                        exercisesEndedOnConnectionFault++;
                        lastConnectionFault = ex;
                        break;
                    }

                    // An ITEM-level retryable fault (a lock or concurrency conflict, a cancellation that is not ours) is not
                    // counted either, but it is this item's: the exercise's next items still go (a fault that repeats
                    // deterministically must not starve the items due after it).
                    if (IsRetryable(ex, cancellationToken))
                    {
                        waiting += running ? 1 : 0;
                        continue;
                    }

                    // Any other fault is retried, but not forever (L-3).
                    if (await GiveUpOnFaultingItemAsync(item, exercise, by, cancellationToken).ConfigureAwait(false))
                    {
                        continue;
                    }

                    waiting += running ? 1 : 0;
                }
#pragma warning restore CA1031
            }

            exercisesAttempted += attempted ? 1 : 0;
        }

        // H-1: when EVERY exercise with due items failed its read, the database is likely the problem: fail the sweep so the
        // loop backs off (and logs once) instead of retrying at full cadence.
        if (readFailures > 0 && readFailures == exercisesWithDueItems)
        {
            throw new InvalidOperationException(
                "Every exercise with due scheduled content failed to read who scheduled it.", lastReadFailure);
        }

        // M-2: likewise when every exercise that attempted a publish ended on a connection-level fault: back off, don't
        // hammer. An exercise that published some items before the fault still counts as ending on it (accepted: the
        // database failed under it, and its published items are committed).
        if (exercisesAttempted > 0 && exercisesEndedOnConnectionFault == exercisesAttempted)
        {
            throw new InvalidOperationException(
                "Every exercise that attempted a scheduled publish ended on a connection-level fault.", lastConnectionFault);
        }

        return (published, waiting);
    }

    /// <summary>
    /// Whether a publish fault is worth retrying and must never count toward giving up on the item (H-2, M-1): any
    /// <see cref="IsConnectionFault">connection-level fault</see>, plus the item-level ones (a lock conflict, 1205 / 1222
    /// incl. on reads, <see cref="InjectLockConflicts.IsLockConflict"/>; a concurrency conflict; a cancellation that is not
    /// ours, such as a client timeout), anywhere in the inner chain.
    /// </summary>
    /// <remarks>
    /// Known gap: connection-pool exhaustion surfaces as a plain <see cref="InvalidOperationException"/> ("Timeout expired
    /// … max pool size was reached") that cannot be told apart from a programming error by type, so it is counted; it needs
    /// ten faults over five minutes to drop an item, by which time the pool has either recovered or the host is unhealthy.
    /// </remarks>
    internal static bool IsRetryable(Exception exception, CancellationToken cancellationToken)
    {
        if (IsConnectionFault(exception) || InjectLockConflicts.IsLockConflict(exception))
        {
            return true;
        }

        for (var current = exception; current is not null; current = current.InnerException)
        {
            switch (current)
            {
                case DbUpdateConcurrencyException:
                case OperationCanceledException when !cancellationToken.IsCancellationRequested:
                    return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Whether a fault is the database connection itself failing (M-2), so the exercise's other items would fail the same
    /// way: <see cref="TransientSqlErrors.IsTransient"/> (incl. timeouts), a socket or Win32 network error, or one of the
    /// connection-level SQL errors below, anywhere in the inner chain. A subset of <see cref="IsRetryable"/>.
    /// </summary>
    internal static bool IsConnectionFault(Exception exception)
    {
        if (TransientSqlErrors.IsTransient(exception))
        {
            return true;
        }

        for (var current = exception; current is not null; current = current.InnerException)
        {
            switch (current)
            {
                case System.Net.Sockets.SocketException:
                case System.ComponentModel.Win32Exception:
                    return true;
                case Microsoft.Data.SqlClient.SqlException sql
                    when RetryableConnectionErrors.Contains(sql.Number)
                        || sql.Errors.Cast<Microsoft.Data.SqlClient.SqlError>().Any(error => RetryableConnectionErrors.Contains(error.Number)):
                    return true;
            }
        }

        return false;
    }

    /// <inheritdoc />
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Never run inline in the host's start-up, and never sweep during it: the first sweep waits one interval (or a
        // wake-up), so a host that is starting does no database work on the runner's behalf.
        await Task.Yield();

        if (!IsActive)
        {
            LogInert();
            return;
        }

        // The first wait is the interval (or a wake-up), never an idle sleep: that first sweep is what picks up items left
        // due by a restart, since nothing else wakes the runner for them.
        var delay = NextDelay(waiting: 1, consecutiveFailures: 0, _options);
        var consecutiveFailures = 0;
        string? lastLoggedFailure = null;

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await _signal.WaitAsync(delay, _timeProvider, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }

            try
            {
                var (_, waiting) = await SweepAsync(stoppingToken).ConfigureAwait(false);
                if (consecutiveFailures > 0)
                {
                    LogSweepRecovered(consecutiveFailures);
                }

                consecutiveFailures = 0;
                lastLoggedFailure = null;
                delay = NextDelay(waiting, consecutiveFailures, _options);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
#pragma warning disable CA1031 // A transient failure (e.g. the database briefly unreachable) must not stop the runner.
            catch (Exception ex)
            {
                consecutiveFailures++;
                var signature = FailureSignature(ex);
                if (!string.Equals(signature, lastLoggedFailure, StringComparison.Ordinal))
                {
                    LogSweepFailed(ex, consecutiveFailures);
                    lastLoggedFailure = signature;
                }

                delay = NextDelay(waiting: 0, consecutiveFailures, _options);
            }
#pragma warning restore CA1031
        }
    }

    /// <summary>What makes two failures "the same" for logging: the exception type and message.</summary>
    private static string FailureSignature(Exception exception) =>
        $"{exception.GetType().FullName}: {exception.Message}";

    /// <summary>
    /// A fresh DI scope for exercise <paramref name="exercise"/>, with the server-authoritative exercise (and its tenant) set
    /// BEFORE anything that captures it is resolved (<see cref="PulseDbContext"/> reads both in its constructor) — never a
    /// client value (COR-001). The tenant is the exercise's own, from the discovery read.
    /// </summary>
    private AsyncServiceScope CreateExerciseScope(ExerciseFacts exercise)
    {
        var scope = _scopeFactory.CreateAsyncScope();
        try
        {
            var services = scope.ServiceProvider;
            if (services.GetRequiredService<IExerciseContext>() is ExerciseContext exerciseContext)
            {
                exerciseContext.CurrentExerciseId = exercise.ExerciseId;
            }
            else
            {
                throw new InvalidOperationException(
                    "The registered IExerciseContext is not settable; the content schedule runner cannot establish its scope (COR-001).");
            }

            switch (services.GetService<IOrganizationContext>())
            {
                case OrganizationContext organizationContext:
                    organizationContext.CurrentOrganizationId = exercise.OrganizationId;
                    break;
                case null:
                    break;
                default:
                    throw new InvalidOperationException(
                        "The registered IOrganizationContext is not settable; the content schedule runner cannot establish its tenant.");
            }
        }
        catch
        {
            scope.Dispose();
            throw;
        }

        return scope;
    }

    /// <summary>
    /// Who scheduled each due item of one exercise: the cached answer for an item at its discovered version, and ONE batch
    /// read (<see cref="IScheduledByReader.ReadManyAsync"/>) in the exercise's own scope for the rest.
    /// </summary>
    private async Task<Dictionary<Guid, ScheduledBy>> ScheduledByAsync(
        ExerciseFacts exercise, List<ScheduledItem> due, CancellationToken cancellationToken)
    {
        var known = new Dictionary<Guid, ScheduledBy>();
        var unknown = new List<Guid>();
        foreach (var item in due)
        {
            if (_scheduledBy.TryGetValue((item.ItemId, item.Version), out var cached))
            {
                known[item.ItemId] = cached;
            }
            else
            {
                unknown.Add(item.ItemId);
            }
        }

        if (unknown.Count == 0)
        {
            return known;
        }

        await using var scope = CreateExerciseScope(exercise);
        var read = await scope.ServiceProvider.GetRequiredService<IScheduledByReader>()
            .ReadManyAsync(unknown, cancellationToken)
            .ConfigureAwait(false);
        foreach (var item in due.Where(candidate => read.ContainsKey(candidate.ItemId)))
        {
            known[item.ItemId] = read[item.ItemId];
            _scheduledBy[(item.ItemId, item.Version)] = read[item.ItemId];
        }

        return known;
    }

    /// <summary>Publishes one due item in its own scope, and says what became of it.</summary>
    private async Task<ItemOutcome> PublishItemAsync(
        ScheduledItem item, ExerciseFacts exercise, ScheduledBy scheduledBy, CancellationToken cancellationToken)
    {
        // A fresh scope per item: each publish owns a clean unit of work, so one item's conflict or fault cannot leave
        // tracked state behind for the next.
        await using var scope = CreateExerciseScope(exercise);
        var services = scope.ServiceProvider;

        // M-1: the lifecycle state is re-read per item (one row), so an EndEx or pause landing mid-sweep stops the rest.
        var facts = await services.GetRequiredService<Features.Identity.EasyLogin.ExerciseFactsReader>()
            .GetAsync(item.ExerciseId, cancellationToken)
            .ConfigureAwait(false);
        if (facts is null || !ExerciseLifecycleStates.BehaviourOf(facts.Status).ScenarioContentFires)
        {
            return ItemOutcome.NotLive;
        }

        // L-a: Freeze re-checked as late as possible, just before the claim (the window is the publish itself).
        if (_pauseTiers?.GetTier(item.ExerciseId) == PauseTier.Freeze || _clock?.IsFrozen(item.ExerciseId) == true)
        {
            return ItemOutcome.Frozen;
        }

        var caller = scheduledBy.Caller;
        var publisher = services.GetRequiredService<IScheduledContentPublisher>();

        // The claim: published only if still scheduled, still due and still at the discovered version — a staff unschedule
        // or edit that landed since discovery wins (Conflict, skipped below).
        var result = await publisher
            .PublishDueAsync(item.ItemId, item.Version, scheduledBy.ScheduledAt, caller, cancellationToken)
            .ConfigureAwait(false);

        switch (result.Outcome)
        {
            case ContentPublishOutcome.Ok:
                // M-3: nobody is watching a scheduled publish, so what a person would have seen in the publish result (a
                // skipped stale alert, a failed or unpaired post, ignored options) is logged here. The notes known before
                // commit are also on the content_published event (payload.sideEffectNotes).
                if (result.SideEffectWarnings is { Count: > 0 } warnings)
                {
                    LogPublishedWithWarnings(item.ExerciseId, item.ItemId, string.Join(" | ", warnings));
                }

                return ItemOutcome.Published;

            case ContentPublishOutcome.Invalid or ContentPublishOutcome.Held:
                var error = result.Errors.Count == 0
                    ? "The scheduled publish was refused."
                    : string.Join("; ", result.Errors);
                if (await publisher
                        .RecordScheduleFailureAsync(item.ItemId, item.Version, error, caller, cancellationToken)
                        .ConfigureAwait(false))
                {
                    LogPublishRefused(item.ExerciseId, item.ItemId, result.Outcome);
                    return ItemOutcome.ReturnedToDraft;
                }

                return ItemOutcome.StillScheduled;

            case ContentPublishOutcome.NotFound:
                return ItemOutcome.Gone;

            default:
                // Conflict: another instance or a staff action got there first, or the item is no longer due. Skip
                // silently; if it is still scheduled the next sweep sees it as it is now.
                return ItemOutcome.StillScheduled;
        }
    }

    /// <summary>
    /// L-3 / H-2: counts a NON-transient fault against the item at its discovered version (a new version starts a new run)
    /// and, once at least <see cref="ContentScheduleRunnerOptions.MaxConsecutiveItemFaults"/> are in the run AND the run's
    /// first fault is at least <see cref="ContentScheduleRunnerOptions.MinItemFaultRun"/> old (server clock), returns it to
    /// draft with a generic <c>lastError</c> (one <c>content_schedule_failed</c>) so it stops retrying every interval. True
    /// when the item was returned to draft.
    /// </summary>
    private async Task<bool> GiveUpOnFaultingItemAsync(
        ScheduledItem item, ExerciseFacts exercise, ScheduledBy scheduledBy, CancellationToken cancellationToken)
    {
        // A run is faults on one version with no long gap between them: an idle stretch (Freeze, a non-live exercise, a long
        // backoff) longer than twice the longest backoff (the same cap NextDelay uses) starts a new run, so it cannot satisfy
        // the time floor on its own (L-1).
        var now = _timeProvider.GetUtcNow();
        var gap = BackoffCap(_options) * 2;
        var faults = _itemFaults.AddOrUpdate(
            item.ItemId,
            (item.Version, 1, now, now),
            (_, previous) => previous.Version == item.Version && now - previous.LastFault <= gap
                ? (item.Version, previous.Count + 1, previous.FirstFault, now)
                : (item.Version, 1, now, now));
        if (_options.MaxConsecutiveItemFaults <= 0
            || faults.Count < _options.MaxConsecutiveItemFaults
            || now - faults.FirstFault < _options.MinItemFaultRun)
        {
            return false;
        }

        try
        {
            await using var scope = CreateExerciseScope(exercise);
            var recorded = await scope.ServiceProvider.GetRequiredService<IScheduledContentPublisher>()
                .RecordScheduleFailureAsync(
                    item.ItemId,
                    item.Version,
                    RepeatedFaultMessage(faults.Count),
                    scheduledBy.Caller,
                    cancellationToken)
                .ConfigureAwait(false);
            if (recorded)
            {
                LogGaveUpOnFaultingItem(item.ExerciseId, item.ItemId, faults.Count);
                _itemFaults.TryRemove(item.ItemId, out _);
                _itemFailures.TryRemove(item.ItemId, out _);
            }

            return recorded;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
#pragma warning disable CA1031 // Recording the give-up is best effort; the item is retried and the attempt repeated.
        catch (Exception)
        {
            return false;
        }
#pragma warning restore CA1031
    }

    /// <summary>
    /// Connection-level SQL errors retried on top of <see cref="TransientSqlErrors"/>: 233 (no process on the other end of
    /// the pipe), 64 (the specified network name is no longer available), 121 (semaphore timeout), 20 (instance does not
    /// support encryption, seen mid-failover), 40143 and 40540 (Azure SQL service errors while processing the request).
    /// </summary>
    private static readonly HashSet<int> RetryableConnectionErrors = [233, 64, 121, 20, 40143, 40540];

    /// <summary>What a sweep's publish attempt left behind.</summary>
    private enum ItemOutcome
    {
        /// <summary>Published by this call.</summary>
        Published,

        /// <summary>Refused and returned to draft (no longer the runner's).</summary>
        ReturnedToDraft,

        /// <summary>Deleted or invisible since discovery.</summary>
        Gone,

        /// <summary>Possibly still scheduled (a lost race or a staff change); the next sweep looks again.</summary>
        StillScheduled,

        /// <summary>The exercise is no longer live (EndEx or a pause landed mid-sweep); nothing was attempted.</summary>
        NotLive,

        /// <summary>Freeze landed just before the publish; nothing was attempted.</summary>
        Frozen,
    }

    /// <summary>The <c>lastError</c> reason when an item faulted <paramref name="faults"/> times in a row (L-3).</summary>
    /// <param name="faults">How many faults in a row.</param>
    /// <returns>The staff-facing reason.</returns>
    internal static string RepeatedFaultMessage(int faults) =>
        $"The scheduled publish failed {faults.ToString(CultureInfo.InvariantCulture)} times in a row with an unexpected error. Check the item and schedule it again.";

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Content schedule runner sweep failed ({ConsecutiveFailures} in a row); backing off. The same failure is not logged again until it changes or a sweep succeeds.")]
    private partial void LogSweepFailed(Exception exception, int consecutiveFailures);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "Content schedule runner failed to publish item {ItemId} of exercise {ExerciseId}. After a connection-level fault the exercise's remaining due items wait for the next sweep; otherwise they carry on. The same failure on this item is not logged again.")]
    private partial void LogItemFailed(Exception exception, Guid exerciseId, Guid itemId);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Information,
        Message = "Content schedule runner recovered after {FailedSweeps} failed sweeps.")]
    private partial void LogSweepRecovered(int failedSweeps);

    [LoggerMessage(
        EventId = 5,
        Level = LogLevel.Error,
        Message = "Content schedule runner is inactive: this host registers no pause tiers or exercise clock, so scheduled content will not publish.")]
    private partial void LogInert();

    [LoggerMessage(
        EventId = 6,
        Level = LogLevel.Warning,
        Message = "Scheduled publish of item {ItemId} in exercise {ExerciseId} went out, with side-effect warnings: {Warnings}")]
    private partial void LogPublishedWithWarnings(Guid exerciseId, Guid itemId, string warnings);

    [LoggerMessage(
        EventId = 8,
        Level = LogLevel.Warning,
        Message = "Content schedule runner could not read who scheduled the due items of exercise {ExerciseId}; they wait for the next sweep and every other exercise is unaffected. The same failure is not logged again for this exercise.")]
    private partial void LogScheduledByReadFailed(Exception exception, Guid exerciseId);

    [LoggerMessage(
        EventId = 7,
        Level = LogLevel.Error,
        Message = "Scheduled publish of item {ItemId} in exercise {ExerciseId} faulted {Faults} times in a row; the item is back in draft with a generic error.")]
    private partial void LogGaveUpOnFaultingItem(Guid exerciseId, Guid itemId, int faults);

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Information,
        Message = "Scheduled publish of item {ItemId} in exercise {ExerciseId} was refused ({Outcome}); the item is back in draft with its error.")]
    private partial void LogPublishRefused(Guid exerciseId, Guid itemId, ContentPublishOutcome outcome);

    /// <summary>A scheduled item found by the discovery read — ids and the schedule only.</summary>
    private sealed record ScheduledItem(Guid ExerciseId, Guid ItemId, DateTimeOffset ScheduledScenarioTime, int Version);

    /// <summary>The exercise facts the sweep needs: its tenant, lifecycle state and persisted scenario time.</summary>
    private sealed record ExerciseFacts(Guid ExerciseId, Guid OrganizationId, string Status, DateTimeOffset? CurrentScenarioTime);
}

/// <summary>The <see cref="ContentScheduleRunner"/> cadences.</summary>
public sealed class ContentScheduleRunnerOptions
{
    /// <summary>
    /// The period between sweeps while an item waits in a running exercise — and the wait before the FIRST sweep after
    /// start-up, and the base the failure backoff doubles from; a wake-up cuts it short. Default 5 s.
    /// </summary>
    public TimeSpan Interval { get; init; } = TimeSpan.FromSeconds(5);

    /// <summary>
    /// The wait after a sweep that left nothing waiting in a running exercise; a wake-up cuts it short. Default
    /// <see cref="Timeout.InfiniteTimeSpan"/>: an idle runner does no database work until a schedule, a clock change or the
    /// safety sweep wakes it, so the database can auto-pause between exercises (#673).
    /// </summary>
    public TimeSpan IdleSleep { get; init; } = Timeout.InfiniteTimeSpan;

    /// <summary>
    /// The longest wait between sweeps while sweeps keep failing (the wait doubles from <see cref="Interval"/> per
    /// failure up to this). Default 60 s.
    /// </summary>
    public TimeSpan MaxFailureBackoff { get; init; } = TimeSpan.FromSeconds(60);

    /// <summary>
    /// How many NON-transient faults in a row (on the same item version) the runner retries before it may return the item
    /// to draft with a generic <c>lastError</c> (L-3), so a row that always throws stops retrying every interval. A transient
    /// SQL failure or timeout (<c>TransientSqlErrors.IsTransient</c>) is never counted. Default 10; zero or less never gives
    /// up. The run must also be at least <see cref="MinItemFaultRun"/> old.
    /// </summary>
    public int MaxConsecutiveItemFaults { get; init; } = 10;

    /// <summary>
    /// How long a run of faults must have lasted (server clock, from its first fault) before the runner gives up on the item
    /// (H-2), so a burst of faults inside a short outage never drafts a due warning. Default 5 minutes.
    /// </summary>
    public TimeSpan MinItemFaultRun { get; init; } = TimeSpan.FromMinutes(5);
}
