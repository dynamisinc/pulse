namespace Pulse.WebApi.Features.EngineRuntime.Clock;

using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// Runs an exercise's scenario clock when the exercise goes live (engine-runtime/09, COR-043/COR-050): the controller
/// presses Start and the clock starts, whether or not the engine was ever seeded for that exercise.
/// </summary>
/// <remarks>
/// <para>
/// <b>Only ever a cold start.</b> <see cref="IExerciseClock.StartIfUnstarted"/> decides and applies in one step, so a
/// clock that is already running (the engine seed starts one while the exercise is still staged) or frozen (a Freeze that
/// landed between the commit and this call) is left exactly as it is. Every transition INTO <c>live</c> counts, so a
/// <c>paused → live</c> resume also starts a clock that a runtime reset had cleared.
/// </para>
/// <para>
/// <b>Isolation (COR-001).</b> The only exercise touched is the transitioned row's own id, which the lifecycle service
/// loaded from the server-resolved scope.
/// </para>
/// <para>
/// <b>Everything downstream follows from the clock change itself:</b> the write-through to <c>ExerciseRuntimeStates</c>
/// (so it survives a restart), the <c>ScenarioClockChanged</c> push, and the wake-up of the idle background runners. No
/// telemetry here: the transition's own <c>exercise.lifecycle.transitioned</c> event records the action.
/// </para>
/// </remarks>
public sealed partial class StartClockOnLiveObserver : IExerciseLifecycleTransitionObserver
{
    private readonly IExerciseClock _clock;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<StartClockOnLiveObserver> _logger;

    /// <summary>Creates the observer.</summary>
    /// <param name="clock">The exercise clock.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Logs a start, and an exercise time zone that is not recognised.</param>
    public StartClockOnLiveObserver(
        IExerciseClock clock, TimeProvider timeProvider, ILogger<StartClockOnLiveObserver> logger)
    {
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);
        _clock = clock;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <inheritdoc />
    public Task OnTransitionedAsync(Exercise exercise, string fromState, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(exercise);
        TryStartForLiveExercise(exercise);
        return Task.CompletedTask;
    }

    /// <summary>
    /// Cold-starts the scenario clock of an exercise that is live, by the same rule a transition into <c>live</c> uses.
    /// The one start path shared by the lifecycle (through <see cref="OnTransitionedAsync"/>) and by
    /// <c>POST /api/ops/bootstrap-exercise</c>, which creates an exercise ALREADY live with no transition (F4).
    /// </summary>
    /// <remarks>
    /// Touches only <paramref name="exercise"/>'s own id (COR-001). Does nothing when the exercise is not live, and never
    /// restarts, moves or unfreezes a clock that already exists. Never throws: both callers have already committed, so a
    /// failed start is logged rather than turned into a failed request.
    /// </remarks>
    /// <param name="exercise">The exercise row, as committed. Read only.</param>
    /// <returns><c>true</c> when this call started the clock.</returns>
    public bool TryStartForLiveExercise(Exercise exercise)
    {
        ArgumentNullException.ThrowIfNull(exercise);

        if (!string.Equals(exercise.Status, ExerciseLifecycleStates.Live, StringComparison.Ordinal))
        {
            return false;
        }

        try
        {
            var start = ColdClockStart.Resolve(
                exercise.CurrentScenarioTime, exercise.TimeZone, _timeProvider.GetUtcNow());

            if (!_clock.StartIfUnstarted(exercise.Id, start.ScenarioStart, start.TimeZone))
            {
                return false;
            }

            if (start.TimeZoneFailure is { } failure)
            {
                LogTimeZoneFallback(failure, exercise.TimeZone, exercise.Id);
            }

            LogClockStarted(exercise.Id, start.ScenarioStart, start.TimeZone.Id);
            return true;
        }
#pragma warning disable CA1031 // Best effort by design: the caller's change has committed; a failed start must not undo or fail it.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogStartFailed(ex, exercise.Id);
            return false;
        }
    }

    /// <summary>Source-generated "Start ran the clock" log (CA1848).</summary>
    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "Exercise {ExerciseId} went live and its scenario clock was started at {ScenarioStart} ({TimeZoneId}).")]
    private partial void LogClockStarted(Guid exerciseId, DateTimeOffset scenarioStart, string timeZoneId);

    /// <summary>Source-generated warning for the UTC time-zone fallback (CA1848).</summary>
    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "{TimeZoneId} is not a recognised time zone for exercise {ExerciseId}; going live started its scenario " +
                  "clock in UTC instead. Fix the exercise's TimeZone column (XC-008).")]
    private partial void LogTimeZoneFallback(Exception exception, string timeZoneId, Guid exerciseId);

    /// <summary>Source-generated error for a start that threw (CA1848).</summary>
    [LoggerMessage(
        Level = LogLevel.Error,
        Message = "Exercise {ExerciseId} is live but its scenario clock could not be started; scheduled content will not " +
                  "publish until it is (Freeze then Resume, or pause and resume the exercise).")]
    private partial void LogStartFailed(Exception exception, Guid exerciseId);
}
