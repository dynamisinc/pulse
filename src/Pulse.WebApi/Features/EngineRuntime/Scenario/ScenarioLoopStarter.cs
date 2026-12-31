namespace Pulse.WebApi.Features.EngineRuntime.Scenario;

using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pulse.Core.Features.ResponseReaction.Services;
using Pulse.Core.Features.Storylines.Models;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Addressing;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Persistence;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Ops.EngineContentSeed;

/// <summary>
/// Starts an exercise's reaction loop from its stored <see cref="ExerciseScenario"/>: when staff save a scenario in a live
/// exercise, when an exercise goes live, and when a restarted server brings live exercises back (engine-runtime story 07).
/// Also stores how far each story has got, so a restart continues it.
/// </summary>
/// <remarks>
/// <para>
/// <b>Only a live exercise runs.</b> The loop starts the scenario clock and spends live-AI budget, so a scenario typed a week
/// early stays text until the exercise goes live.
/// </para>
/// <para>
/// <b>Autonomy is the shared instance</b> (<see cref="EngineAutonomyRegistry"/>), so a kill switch that is on stays on.
/// Auto-confirm is a human opt-in and is never restored (story 07, Q1). Singleton: each unit of work opens its own scope with
/// the exercise set on it (COR-001).
/// </para>
/// </remarks>
public sealed partial class ScenarioLoopStarter
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IReactionLoopRegistry _loops;
    private readonly EngineAutonomyRegistry _autonomy;
    private readonly IAddressingInbox _addressingInbox;
    private readonly IExerciseClock _clock;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<ScenarioLoopStarter> _logger;
    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _gates = new();
    private readonly ConcurrentDictionary<Guid, StorylineRuntimeSnapshot> _stored = new();

    /// <summary>Creates the starter.</summary>
    /// <param name="scopeFactory">Opens one scope per unit of work.</param>
    /// <param name="loops">The registry the reaction loop ticks.</param>
    /// <param name="autonomy">The shared per-exercise autonomy states.</param>
    /// <param name="addressingInbox">Official posts waiting for the loop; cleared when a story starts over.</param>
    /// <param name="clock">The exercise clock.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Logs a start, and progress that could not be stored.</param>
    public ScenarioLoopStarter(
        IServiceScopeFactory scopeFactory,
        IReactionLoopRegistry loops,
        EngineAutonomyRegistry autonomy,
        IAddressingInbox addressingInbox,
        IExerciseClock clock,
        TimeProvider timeProvider,
        ILogger<ScenarioLoopStarter> logger)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(loops);
        ArgumentNullException.ThrowIfNull(autonomy);
        ArgumentNullException.ThrowIfNull(addressingInbox);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _loops = loops;
        _autonomy = autonomy;
        _addressingInbox = addressingInbox;
        _clock = clock;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>Whether an exercise's loop is registered.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <returns><c>true</c> when it is.</returns>
    public bool IsRunning(Guid exerciseId) => _loops.Active.Any(loop => loop.ExerciseId == exerciseId);

    /// <summary>
    /// Starts the exercise's loop from its stored scenario when the exercise is live (or paused, where the loop waits) and at
    /// least one persona may be voiced.
    /// </summary>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <param name="replace">Whether to replace a loop that is already running (a changed scenario).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when the exercise has a running loop afterwards.</returns>
    public async Task<bool> StartAsync(Guid exerciseId, bool replace, CancellationToken cancellationToken = default)
    {
        if (exerciseId == Guid.Empty)
        {
            return false;
        }

        var gate = _gates.GetOrAdd(exerciseId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (!replace && IsRunning(exerciseId))
            {
                return true;
            }

            await using var scope = _scopeFactory.CreateAsyncScope();
            var dbContext = ExerciseScopedContext.For(scope.ServiceProvider, exerciseId);
            var scenario = await dbContext.ExerciseScenarios
                .AsNoTracking()
                .SingleOrDefaultAsync(row => row.ExerciseId == exerciseId, cancellationToken)
                .ConfigureAwait(false);
            if (scenario is null)
            {
                return IsRunning(exerciseId);
            }

            // org-scope-exempt(ResolvedScope): the server-resolved exercise's own row (request scope, lifecycle transition or
            // the server's own scenario rows), never a client value.
            var exercise = await dbContext.Exercises
                .AsNoTracking()
                .SingleOrDefaultAsync(row => row.Id == exerciseId, cancellationToken)
                .ConfigureAwait(false);
            if (exercise is null || !RunsIn(exercise.Status))
            {
                return false;
            }

            var cast = await new PersonaCastSeeder(dbContext).ReadCastAsync(exerciseId, cancellationToken).ConfigureAwait(false);
            if (cast.Count == 0)
            {
                // A story with nobody to tell it: stop the old one rather than leave it running under a changed scenario.
                _loops.Remove(exerciseId);
                LogNoCast(exerciseId);
                return false;
            }

            var storyline = ScenarioStoryline.Build(scenario, cast, _clock.CurrentScenarioMinute(exerciseId));
            Register(exercise, scenario.Situation, storyline, cast, new ResponseMatchTrustCurve());
            LogStarted(exerciseId, storyline.Id, cast.Count);
            return true;
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>Registers a built storyline as the exercise's loop, replacing any loop it had.</summary>
    /// <param name="exercise">The exercise.</param>
    /// <param name="situation">The setting the model is given.</param>
    /// <param name="storyline">The storyline.</param>
    /// <param name="cast">The personas the AI may voice; at least one.</param>
    /// <param name="responseMatching">The response-matching trust (auto-confirm only when a person opted in).</param>
    public void Register(
        Exercise exercise,
        string situation,
        Storyline storyline,
        IReadOnlyList<EnginePersona> cast,
        ResponseMatchTrustCurve responseMatching)
    {
        ArgumentNullException.ThrowIfNull(exercise);
        ArgumentNullException.ThrowIfNull(storyline);
        ArgumentNullException.ThrowIfNull(cast);

        var start = ColdClockStart.Resolve(exercise.CurrentScenarioTime, exercise.TimeZone, _timeProvider.GetUtcNow());
        _loops.Register(new ReactionLoopRegistration
        {
            ExerciseId = exercise.Id,
            ExerciseBrief = situation,

            // Ambient chatter is set in the world by name only, never in the incident brief above (W-3).
            AmbientPlaceName = exercise.WorldName,
            TimeZone = exercise.TimeZone,
            ScenarioStart = start.ScenarioStart,
            TimeZoneInfo = start.TimeZone,
            Storylines = [storyline],

            // OrdinalIgnoreCase to match the database's handle collation, so a casing difference never drops a persona.
            PersonasByHandle = cast.ToDictionary(persona => persona.Dossier.Handle, StringComparer.OrdinalIgnoreCase),

            // The SHARED instance the cockpit's kill switch reads and writes, never a detached one.
            Autonomy = _autonomy.GetOrCreate(exercise.Id),
            ControllerDeskId = Guid.NewGuid(),
            ResponseMatching = responseMatching,
        });

        // An official post made to the previous story must never answer this one (engine-runtime story 06).
        _addressingInbox.Clear(exercise.Id);
    }

    /// <summary>
    /// Stops an exercise's loop for good (EndEx). Waits for a start that is under way, which may have read the exercise as
    /// live before it ended and would otherwise register its loop after this.
    /// </summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    public async Task StopAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        var gate = _gates.GetOrAdd(exerciseId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            _loops.Remove(exerciseId);
            _stored.TryRemove(exerciseId, out _);
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>
    /// Stores the story's progress after a tick when it moved on: its phase, intensity, target, an official response or an AI
    /// reaction. A tick that only counted time writes nothing, because restoring catches the time up (story 07, Q6).
    /// Best effort: a failed write is logged and tried again on the next change.
    /// </summary>
    /// <param name="registration">The loop that ticked.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    public async Task SaveProgressAsync(ReactionLoopRegistration registration, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(registration);
        if (registration.Storylines.Count == 0)
        {
            return;
        }

        var exerciseId = registration.ExerciseId;
        var snapshot = registration.Storylines[0].ToSnapshot();
        if (_stored.TryGetValue(exerciseId, out var stored) && !MovedOn(stored, snapshot))
        {
            return;
        }

        try
        {
            await using var scope = _scopeFactory.CreateAsyncScope();
            var dbContext = ExerciseScopedContext.For(scope.ServiceProvider, exerciseId);

            // A tick still waiting for the model when the exercise was reset (#580) must not bring the old run's progress back.
            if (await dbContext.ReadStatusAsync(exerciseId, cancellationToken).ConfigureAwait(false) == ExerciseLifecycleStates.Build)
            {
                return;
            }

            // One UPDATE matched on the storyline too, so a tick of the replaced story can never write over the new one.
            var json = ScenarioStoryline.Serialize(snapshot);
            await dbContext.ExerciseScenarios
                .Where(scenario => scenario.ExerciseId == exerciseId && scenario.StorylineId == snapshot.StorylineId)
                .ExecuteUpdateAsync(set => set.SetProperty(scenario => scenario.StorylineStateJson, json), cancellationToken)
                .ConfigureAwait(false);

            _stored[exerciseId] = snapshot;
        }
#pragma warning disable CA1031 // Progress is a convenience for a restart; losing one write must never stop the loop.
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            LogProgressNotStored(ex, exerciseId);
        }
    }

    /// <summary>Whether an exercise in <paramref name="status"/> keeps a loop: live, or paused (where it waits).</summary>
    /// <param name="status">The stored status.</param>
    /// <returns><c>true</c> when it does.</returns>
    public static bool RunsIn(string? status) =>
        ExerciseLifecycleStates.TryParse(status, out var state)
        && state is ExerciseLifecycleStates.Live or ExerciseLifecycleStates.Paused;

    private static bool MovedOn(StorylineRuntimeSnapshot stored, StorylineRuntimeSnapshot now) =>
        now.StorylineId != stored.StorylineId
        || ResponseMinute(now) != ResponseMinute(stored)
        || now with
        {
            MinutesSinceLastOfficialResponse = stored.MinutesSinceLastOfficialResponse,
            LastTickScenarioMinute = stored.LastTickScenarioMinute,
        } != stored;

    // The minute officials last answered. Time passing leaves it alone; every answer moves it, even one that follows another.
    private static int ResponseMinute(StorylineRuntimeSnapshot snapshot) =>
        snapshot.LastTickScenarioMinute - snapshot.MinutesSinceLastOfficialResponse;

    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "The AI story of exercise {ExerciseId} is running (storyline {StorylineId}, {CastCount} personas).")]
    private partial void LogStarted(Guid exerciseId, Guid storylineId, int castCount);

    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "The AI story of exercise {ExerciseId} did not start: no persona is in the AI cast.")]
    private partial void LogNoCast(Guid exerciseId);

    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "The AI story's progress for exercise {ExerciseId} could not be stored; a restart now would go back a little.")]
    private partial void LogProgressNotStored(Exception exception, Guid exerciseId);
}
