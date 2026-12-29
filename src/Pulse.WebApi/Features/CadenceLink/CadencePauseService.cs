namespace Pulse.WebApi.Features.CadenceLink;

using System.Text.Json;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// Freezes the world when Cadence pauses and lifts that freeze when Cadence resumes (#529). A freeze that Pulse staff made
/// stays theirs: Cadence neither takes it over nor lifts it. Every call can be repeated safely.
/// </summary>
public sealed class CadencePauseService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly PauseTierRegistry _pauseTiers;
    private readonly IExerciseClock _clock;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<CadencePauseService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's scoped context.</param>
    /// <param name="exerciseContext">The exercise the key opens.</param>
    /// <param name="pauseTiers">Freezes and resumes the world.</param>
    /// <param name="clock">The scenario time the telemetry event is stamped with.</param>
    /// <param name="timeProvider">The server's clock.</param>
    /// <param name="logger">The logger.</param>
    public CadencePauseService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        PauseTierRegistry pauseTiers,
        IExerciseClock clock,
        TimeProvider timeProvider,
        ILogger<CadencePauseService> logger)
    {
        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _pauseTiers = pauseTiers;
        _clock = clock;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>Makes the world match Cadence.</summary>
    /// <param name="paused">Whether Cadence is paused.</param>
    /// <param name="staffUserId">The controller who made the key.</param>
    /// <param name="cancellationToken">Cancels the reads. What has been applied stays applied.</param>
    /// <returns>Where the world stands now, or why nothing was done.</returns>
    public async Task<CadencePauseOutcome> SetAsync(bool paused, Guid staffUserId, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return CadencePauseOutcome.Unauthenticated;
        }

        var exercise = await PauseTierEndpoints.ResolveExerciseSteeringStateAsync(_dbContext, exerciseId, _logger, cancellationToken);
        if (ExerciseLifecycleStates.HasEnded(exercise.LifecycleStatus))
        {
            return CadencePauseOutcome.Refused(CadencePauseRefusals.Ended, "The Pulse exercise has ended.");
        }

        var heldByLifecycle = ExerciseLifecycleStates.TryParse(exercise.LifecycleStatus, out var status)
            && status == ExerciseLifecycleStates.Paused;
        if (!heldByLifecycle && !SteeringOverlayPrecedence.PauseIsParticipantVisibleIn(exercise.LifecycleStatus))
        {
            return CadencePauseOutcome.Refused(
                CadencePauseRefusals.NotLive, "The Pulse exercise is not live yet. A Pulse controller has to start it.");
        }

        // An exercise that Pulse itself has paused is already held, by Pulse staff.
        if (!paused || !heldByLifecycle)
        {
            var result = await _pauseTiers.FollowCadenceAsync(exerciseId, paused, staffUserId.ToString(), exercise.ClockStart);
            if (result.Outcome == PauseTierOutcome.ClockUnavailable)
            {
                return CadencePauseOutcome.Refused(CadenceFireRefusals.Busy, "Pulse could not reach the exercise's clock.");
            }

            if (result.Transition is { } transition)
            {
                await RecordAsync(transition, exercise.ClockStart, staffUserId);
            }

            // The world has changed, but a restart would forget it. Cadence asks again, which saves it again.
            if (!result.Persisted)
            {
                return CadencePauseOutcome.Refused(CadenceFireRefusals.Busy, "Pulse could not save the change.");
            }
        }

        // While Pulse staff have paused the exercise as well, a resume in Cadence cannot lift that.
        var heldForCadence = !heldByLifecycle && _pauseTiers.GetCadenceHold(exerciseId) is not null;
        var frozen = heldByLifecycle || _pauseTiers.GetTier(exerciseId) == PauseTier.Freeze;
        return CadencePauseOutcome.Done(new CadencePauseStateDto
        {
            Frozen = frozen,
            FrozenBy = !frozen ? null : heldForCadence ? CadencePauseStateDto.ByCadence : CadencePauseStateDto.ByPulse,
        });
    }

    // The console writes this event for its own pauses. Nobody's console made this one, so the server does, in the same shape.
    private async Task RecordAsync(PauseTierTransition transition, PauseClockStart? clockStart, Guid staffUserId)
    {
        var now = _timeProvider.GetUtcNow();
        _dbContext.TelemetryEvents.Add(new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            ExerciseId = transition.ExerciseId,
            EventType = "steering_action",
            Channel = "system",
            Actor = new TelemetryActor { Kind = "system", ActingHumanId = staffUserId.ToString(), Role = "controller" },
            WallClockTime = now,
            ScenarioTime = _clock.CurrentScenarioTime(transition.ExerciseId) ?? clockStart?.ScenarioStart ?? now,
            TimeZone = clockStart?.TimeZone.Id ?? "Etc/UTC",
            Target = new TelemetryTarget { EntityType = "exercise", EntityId = transition.ExerciseId.ToString() },
            Payload = JsonSerializer.Serialize(new
            {
                action = "pause-tier",
                from = PauseTierWire.ToWire(transition.From),
                to = PauseTierWire.ToWire(transition.To),
                outcome = "applied",
                source = "cadence",
            }),
            EmittedAt = now,
        });

        // The world has already changed, so a caller who hung up must not lose the record of it.
        await _dbContext.SaveChangesAsync(CancellationToken.None);
    }
}

/// <summary>What following Cadence came to: a state, a refusal, or neither when nobody is signed in.</summary>
/// <param name="State">Where the world stands.</param>
/// <param name="RefusalCode">Why nothing was done.</param>
/// <param name="RefusalMessage">The same in words, fit to show a user.</param>
public sealed record CadencePauseOutcome(CadencePauseStateDto? State, string? RefusalCode, string? RefusalMessage)
{
    /// <summary>The request has no exercise.</summary>
    public static CadencePauseOutcome Unauthenticated { get; } = new(null, null, null);

    /// <summary>The world stands as <paramref name="state"/> says.</summary>
    /// <param name="state">The state.</param>
    /// <returns>The outcome.</returns>
    public static CadencePauseOutcome Done(CadencePauseStateDto state) => new(state, null, null);

    /// <summary>Nothing was done.</summary>
    /// <param name="code">Why.</param>
    /// <param name="message">The same in words.</param>
    /// <returns>The outcome.</returns>
    public static CadencePauseOutcome Refused(string code, string message) => new(null, code, message);
}
