namespace Pulse.WebApi.Features.EngineRuntime.Persistence;

using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// Writes the engine's lowering safety controls through to <see cref="EngineSafetyState"/> and reads them back at startup
/// (engine-runtime story 07): the kill switch, the degraded clamp and the cut to the offline provider.
/// </summary>
/// <remarks>
/// <para>
/// <b>Memory is the authority, the row is a follower.</b> A control applies in memory first and is written second, so a failed
/// write never undoes it. Writes for one exercise are serialized, and each composes the row from the CURRENT memory state
/// inside that gate, so two racing changes always end with the newer state stored.
/// </para>
/// <para>Singleton; each write runs in its own scope with the exercise set on it (COR-001).</para>
/// </remarks>
public sealed partial class EngineSafetyStateStore : IDisposable
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly EngineAutonomyRegistry _autonomy;
    private readonly IGenerationProviderCutRegistry _providerCut;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<EngineSafetyStateStore> _logger;
    private readonly ExerciseRuntimePersistenceOptions _options;
    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _gates = new();
    private readonly ConcurrentDictionary<Guid, bool> _retrying = new();
    private readonly CancellationTokenSource _stopping = new();

    /// <summary>Creates the store.</summary>
    /// <param name="scopeFactory">Opens one scope per write.</param>
    /// <param name="autonomy">The live per-exercise autonomy states.</param>
    /// <param name="providerCut">The live cut-to-offline set.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Logs a write that failed.</param>
    /// <param name="options">The shared retry tuning.</param>
    public EngineSafetyStateStore(
        IServiceScopeFactory scopeFactory,
        EngineAutonomyRegistry autonomy,
        IGenerationProviderCutRegistry providerCut,
        TimeProvider timeProvider,
        ILogger<EngineSafetyStateStore> logger,
        IOptions<ExerciseRuntimePersistenceOptions>? options = null)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(autonomy);
        ArgumentNullException.ThrowIfNull(providerCut);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _autonomy = autonomy;
        _providerCut = providerCut;
        _timeProvider = timeProvider;
        _logger = logger;
        _options = options?.Value ?? new ExerciseRuntimePersistenceOptions();
    }

    /// <summary>
    /// Writes one exercise's current safety state. Never throws for a database failure: the control stands in memory, the
    /// failure is logged at Error, the caller learns that a restart now would lose it, and the write is tried again in the
    /// background until it succeeds.
    /// </summary>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <returns><c>true</c> when the stored row matches memory.</returns>
    public async Task<bool> PersistAsync(Guid exerciseId)
    {
        if (exerciseId == Guid.Empty)
        {
            return false;
        }

        if (await TryPersistAsync(exerciseId).ConfigureAwait(false))
        {
            return true;
        }

        if (_retrying.TryAdd(exerciseId, true))
        {
            _ = RetryUntilStoredAsync(exerciseId);
        }

        return false;
    }

    /// <summary>Keeps trying one exercise's failed write. Each try stores the state memory has by then, so none is stale.</summary>
    private async Task RetryUntilStoredAsync(Guid exerciseId)
    {
        var wait = TimeSpan.FromMilliseconds(Math.Max(1, _options.FailedSafetyWriteRetryMilliseconds));
        try
        {
            do
            {
                await Task.Delay(wait, _stopping.Token).ConfigureAwait(false);

                // Cleared before the try, so a change that fails while this one succeeds starts its own retry.
                _retrying.TryRemove(exerciseId, out _);
            }
            while (!await TryPersistAsync(exerciseId).ConfigureAwait(false) && _retrying.TryAdd(exerciseId, true));
        }
        catch (OperationCanceledException)
        {
            // The server is stopping.
        }
    }

    private async Task<bool> TryPersistAsync(Guid exerciseId)
    {

        // Not cancellable: the control is already live, so a client that disconnects must not leave the row behind it.
        var gate = _gates.GetOrAdd(exerciseId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(CancellationToken.None).ConfigureAwait(false);
        try
        {
            var delay = TimeSpan.FromMilliseconds(Math.Max(0, _options.WriteRetryInitialDelayMilliseconds));
            for (var attempt = 1; ; attempt++)
            {
                try
                {
                    await WriteAsync(exerciseId).ConfigureAwait(false);
                    return true;
                }
#pragma warning disable CA1031 // The control is applied and live; a failed write is loud, never fatal.
                catch (Exception ex)
#pragma warning restore CA1031
                {
                    if (attempt >= Math.Max(1, _options.WriteAttempts) || !TransientSqlErrors.IsTransient(ex))
                    {
                        LogWriteFailed(ex, exerciseId);
                        return false;
                    }

                    await Task.Delay(delay).ConfigureAwait(false);
                    delay += delay;
                }
            }
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>Ends any background retry when the server stops.</summary>
    public void Dispose()
    {
        _stopping.Cancel();
        _stopping.Dispose();
    }

    /// <summary>Reads every stored row (startup only; read-only).</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The rows.</returns>
    public async Task<IReadOnlyList<EngineSafetyState>> ReadAllAsync(CancellationToken cancellationToken = default)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        return await dbContext.EngineSafetyStates
            .IgnoreQueryFilters()
            .AsNoTracking()
            .OrderBy(row => row.ExerciseId)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>Applies one stored row to memory. It can only lower: a control pulled meanwhile is never lifted.</summary>
    /// <param name="row">The stored row.</param>
    public void Apply(EngineSafetyState row)
    {
        ArgumentNullException.ThrowIfNull(row);

        if (row.CutToFake)
        {
            if (_providerCut is IGenerationProviderCutSeed seed)
            {
                seed.Seed(row.ExerciseId);
            }
            else
            {
                _providerCut.Cut(row.ExerciseId);
            }
        }

        if (row.Clamped || row.GenerationStopped || row.DegradedReason is not null)
        {
            _autonomy.GetOrCreate(row.ExerciseId).Restore(new EngineAutonomySnapshot(
                row.ExerciseId,
                AutonomyLevels.Floor,
                new Dictionary<Guid, AutonomyLevel>(),
                SwampedMode: false,
                SafetyClamp: AutonomyLevels.Floor,
                Stopped: row.GenerationStopped,
                DegradedReason: row.DegradedReason));
        }
    }

    private async Task WriteAsync(Guid exerciseId)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();
        var dbContext = ExerciseScopedContext.For(scope.ServiceProvider, exerciseId);
        var row = await dbContext.EngineSafetyStates
            .SingleOrDefaultAsync(state => state.ExerciseId == exerciseId)
            .ConfigureAwait(false);

        // Read after the row, immediately before the write: the newest state in memory is the one stored.
        var snapshot = _autonomy.GetOrCreate(exerciseId).ToSnapshot();
        var clamped = snapshot.SafetyClamp is not null;
        var cut = _providerCut.IsCutToFake(exerciseId);

        if (row is null)
        {
            if (!clamped && !snapshot.Stopped && snapshot.DegradedReason is null && !cut)
            {
                return; // Nothing lowered and nothing stored: an absent row already says so.
            }

            row = new EngineSafetyState { ExerciseId = exerciseId };
            dbContext.EngineSafetyStates.Add(row);
        }

        row.Clamped = clamped;
        row.GenerationStopped = snapshot.Stopped;
        row.DegradedReason = snapshot.DegradedReason is { Length: > EngineSafetyState.MaxDegradedReasonLength } reason
            ? reason[..EngineSafetyState.MaxDegradedReasonLength]
            : snapshot.DegradedReason;
        row.CutToFake = cut;
        row.UpdatedAt = _timeProvider.GetUtcNow();
        await dbContext.SaveChangesAsync().ConfigureAwait(false);
    }

    [LoggerMessage(
        Level = LogLevel.Error,
        Message = "The engine safety state of exercise {ExerciseId} could not be stored. The kill switch, degraded clamp and " +
                  "provider cut STAND in memory, but a restart now would lose the latest change. The write is tried again until it succeeds.")]
    private partial void LogWriteFailed(Exception exception, Guid exerciseId);
}
