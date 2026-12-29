namespace Pulse.WebApi.Features.EngineRuntime.Persistence;

using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.EngineRuntime.Scenario;

/// <summary>
/// Brings the engine back after a restart (engine-runtime story 07): first the safety controls of every exercise, then the AI
/// story of every live one.
/// </summary>
/// <remarks>
/// <para>
/// <b>Order is the safety property.</b> It is registered straight after <see cref="ExerciseRuntimeStateRehydrator"/> (so the
/// clock is back) and before every service that ticks, and hosted services start one after another. So a kill switch or a cut
/// to the offline provider is in force before anything can generate.
/// </para>
/// <para>
/// <b>It fails closed.</b> When the safety rows cannot be read, no story is brought back and every exercise this process has
/// not seen yet starts with generation stopped, until its lead controller restores it from the console.
/// </para>
/// </remarks>
public sealed partial class EngineStateRehydrator : IHostedService
{
    // The runtime-state rehydrator has already waited for the database (up to 90 s); App Service allows 230 s in all.
    private const int MaxReadBudgetSeconds = 45;

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly EngineSafetyStateStore _safety;
    private readonly EngineAutonomyRegistry _autonomy;
    private readonly ScenarioLoopStarter _starter;
    private readonly ILogger<EngineStateRehydrator> _logger;
    private readonly ExerciseRuntimePersistenceOptions _options;

    /// <summary>Creates the rehydrator.</summary>
    /// <param name="scopeFactory">Opens the one startup read's scope.</param>
    /// <param name="safety">Reads and applies the safety rows.</param>
    /// <param name="autonomy">Stopped for every exercise when those rows cannot be read.</param>
    /// <param name="starter">Starts a live exercise's loop.</param>
    /// <param name="logger">Logs what came back.</param>
    /// <param name="options">The shared retry tuning.</param>
    public EngineStateRehydrator(
        IServiceScopeFactory scopeFactory,
        EngineSafetyStateStore safety,
        EngineAutonomyRegistry autonomy,
        ScenarioLoopStarter starter,
        ILogger<EngineStateRehydrator> logger,
        IOptions<ExerciseRuntimePersistenceOptions>? options = null)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(safety);
        ArgumentNullException.ThrowIfNull(autonomy);
        ArgumentNullException.ThrowIfNull(starter);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _safety = safety;
        _autonomy = autonomy;
        _starter = starter;
        _logger = logger;
        _options = options?.Value ?? new ExerciseRuntimePersistenceOptions();
    }

    /// <inheritdoc />
    public async Task StartAsync(CancellationToken cancellationToken)
    {
        try
        {
            foreach (var row in await ReadAsync(_safety.ReadAllAsync, cancellationToken).ConfigureAwait(false))
            {
                _safety.Apply(row);
                LogSafetyRestored(row.ExerciseId, row.GenerationStopped, row.Clamped, row.CutToFake);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            return;
        }
#pragma warning disable CA1031 // Startup must not fail; the engine stays off instead.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            _autonomy.StopUnknownExercises();
            LogSafetyUnreadable(ex);
            return;
        }

        try
        {
            foreach (var exerciseId in await ReadAsync(ReadScenarioExercisesAsync, cancellationToken).ConfigureAwait(false))
            {
                await StartOneAsync(exerciseId, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // Shutting down during startup.
        }
#pragma warning disable CA1031 // Startup must not fail; the stories can be started again by saving the scenario.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogStoriesUnreadable(ex);
        }
    }

    /// <inheritdoc />
    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    private async Task StartOneAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        try
        {
            await _starter.StartAsync(exerciseId, replace: false, cancellationToken).ConfigureAwait(false);
        }
#pragma warning disable CA1031 // One exercise's bad row must not keep every other story from coming back.
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            LogStoryFailed(ex, exerciseId);
        }
    }

    private async Task<IReadOnlyList<Guid>> ReadScenarioExercisesAsync(CancellationToken cancellationToken)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        return await dbContext.ExerciseScenarios
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Select(scenario => scenario.ExerciseId)
            .OrderBy(id => id)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task<T> ReadAsync<T>(Func<CancellationToken, Task<T>> read, CancellationToken cancellationToken)
    {
        var budget = TimeSpan.FromSeconds(Math.Clamp(_options.RehydrateRetryBudgetSeconds, 0, MaxReadBudgetSeconds));
        var delay = TimeSpan.FromMilliseconds(Math.Max(1, _options.RehydrateRetryInitialDelayMilliseconds));
        var elapsed = Stopwatch.StartNew();
        while (true)
        {
            try
            {
                return await read(cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (TransientSqlErrors.IsTransient(ex) && elapsed.Elapsed + delay < budget)
            {
                await Task.Delay(delay, cancellationToken).ConfigureAwait(false);
                delay += delay;
            }
        }
    }

    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "Restored the engine safety state of exercise {ExerciseId}: stopped {Stopped}, clamped {Clamped}, cut to the " +
                  "offline provider {CutToFake}.")]
    private partial void LogSafetyRestored(Guid exerciseId, bool stopped, bool clamped, bool cutToFake);

    [LoggerMessage(
        Level = LogLevel.Error,
        Message = "The engine safety state could not be read. AI generation is STOPPED for every exercise until its lead " +
                  "controller restores it, and no AI story was brought back.")]
    private partial void LogSafetyUnreadable(Exception exception);

    [LoggerMessage(
        Level = LogLevel.Error,
        Message = "The stored AI scenarios could not be read; no AI story was brought back. Save a scenario to start it again.")]
    private partial void LogStoriesUnreadable(Exception exception);

    [LoggerMessage(
        Level = LogLevel.Error,
        Message = "The AI story of exercise {ExerciseId} could not be brought back. Save its scenario to start it again.")]
    private partial void LogStoryFailed(Exception exception, Guid exerciseId);
}
