namespace Pulse.WebApi.Features.EngineRuntime.Scenario;

using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.BackgroundWork;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>Starts the AI's story when an exercise goes live and stops it when the exercise ends (engine-content-seed story 04, #640).</summary>
public sealed class ScenarioLifecycleObserver : IExerciseLifecycleTransitionObserver
{
    private readonly ScenarioLoopStarter _starter;
    private readonly WakeSignal[] _wakeSignals;

    /// <summary>Creates the observer.</summary>
    /// <param name="starter">Starts and stops loops.</param>
    /// <param name="wakeSignals">The sleeping background services, woken when an ended exercise is reopened.</param>
    public ScenarioLifecycleObserver(ScenarioLoopStarter starter, IEnumerable<WakeSignal> wakeSignals)
    {
        ArgumentNullException.ThrowIfNull(starter);
        ArgumentNullException.ThrowIfNull(wakeSignals);
        _starter = starter;
        _wakeSignals = [.. wakeSignals];
    }

    /// <inheritdoc />
    public async Task OnTransitionedAsync(Exercise exercise, string fromState, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(exercise);

        if (string.Equals(exercise.Status, ExerciseLifecycleStates.Live, StringComparison.Ordinal))
        {
            // A burst EndEx cut short waits in "firing"; the inject runner leaves it alone until something wakes it (#640).
            foreach (var signal in _wakeSignals)
            {
                signal.Wake();
            }

            await _starter.StartAsync(exercise.Id, replace: false, cancellationToken);
        }
        else if (!ScenarioLoopStarter.RunsIn(exercise.Status))
        {
            await _starter.StopAsync(exercise.Id, cancellationToken);
        }
    }
}
