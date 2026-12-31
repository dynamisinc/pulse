namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Ambient.Models;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.EngineRuntime.Addressing;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// Clears what the server still remembers of a run after a reset committed (#580): the pause and the clock, how far the AI
/// may act on its own, posts waiting for it, and the live connections of participants who were signed out.
/// </summary>
/// <remarks>
/// Only ever lowers what the AI may do. A stop or a safety clamp that is on stays on, because a person lifts it. The database
/// already holds the reset, so a step that fails is logged and the rest still run.
/// </remarks>
public sealed partial class ExerciseRuntimeForgetter
{
    private readonly PauseTierRegistry _pauseTiers;
    private readonly EngineAutonomyRegistry _autonomy;
    private readonly EngineTierPolicyRegistry _tierPolicy;
    private readonly EngineAmbientPolicyRegistry _ambientPolicy;
    private readonly IAddressingInbox _addressingInbox;
    private readonly ISessionConnectionRevoker _connections;
    private readonly ILogger<ExerciseRuntimeForgetter> _logger;

    /// <summary>Creates the forgetter over the per-exercise in-memory registries.</summary>
    /// <param name="pauseTiers">The pause, the Cadence hold and the scenario clock.</param>
    /// <param name="autonomy">How far the AI may act on its own.</param>
    /// <param name="tierPolicy">The model choice made during the run.</param>
    /// <param name="ambientPolicy">The AI's background chatter.</param>
    /// <param name="addressingInbox">Official posts waiting for the AI.</param>
    /// <param name="connections">Cuts the live connections of ended sessions.</param>
    /// <param name="logger">Logs a step that failed.</param>
    public ExerciseRuntimeForgetter(
        PauseTierRegistry pauseTiers,
        EngineAutonomyRegistry autonomy,
        EngineTierPolicyRegistry tierPolicy,
        EngineAmbientPolicyRegistry ambientPolicy,
        IAddressingInbox addressingInbox,
        ISessionConnectionRevoker connections,
        ILogger<ExerciseRuntimeForgetter> logger)
    {
        _pauseTiers = pauseTiers;
        _autonomy = autonomy;
        _tierPolicy = tierPolicy;
        _ambientPolicy = ambientPolicy;
        _addressingInbox = addressingInbox;
        _connections = connections;
        _logger = logger;
    }

    /// <summary>Clears one exercise. Never throws, and is not cancelled with the request: the reset has committed.</summary>
    /// <param name="exerciseId">The tenant-checked exercise.</param>
    /// <param name="actingHumanId">Who reset it.</param>
    /// <param name="endedSessions">The participants' sessions the reset ended.</param>
    /// <returns>A task.</returns>
    public async Task ForgetAsync(Guid exerciseId, string actingHumanId, IReadOnlyList<Guid> endedSessions)
    {
        await TryAsync(exerciseId, () => _connections.RevokeAsync(endedSessions, CancellationToken.None));
        await TryAsync(exerciseId, () => _pauseTiers.ResetAsync(exerciseId, actingHumanId, CancellationToken.None));
        await TryAsync(exerciseId, () =>
        {
            var state = _autonomy.GetOrCreate(exerciseId);
            state.SetSwampedMode(false, actingHumanId, scenarioMinute: 0);
            _autonomy.TrySetExerciseDefault(exerciseId, state.ExerciseDefault, AutonomyLevel.Suggest, actingHumanId, scenarioMinute: 0);
            _tierPolicy.SetMode(exerciseId, TierPolicyMode.Auto);
            _ambientPolicy.TrySet(exerciseId, _ambientPolicy.Get(exerciseId), AmbientTierPolicy.Off);
            _addressingInbox.Clear(exerciseId);
            return Task.CompletedTask;
        });
    }

    private async Task TryAsync(Guid exerciseId, Func<Task> step)
    {
        try
        {
            await step();
        }
#pragma warning disable CA1031 // The reset has committed: one step that fails must not skip the others or fail the request.
        catch (Exception exception)
#pragma warning restore CA1031
        {
            LogStepFailed(exerciseId, exception);
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "Exercise {ExerciseId} was reset, but part of what the server remembers of its run could not be cleared.")]
    private partial void LogStepFailed(Guid exerciseId, Exception exception);
}
