namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.BackgroundWork;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Scenario;
using Pulse.WebApi.Features.Media;

/// <summary>Wakes the <see cref="DeletedExerciseCleaner"/> after a delete commits.</summary>
public sealed class DeletedExerciseSignal : WakeSignal;

/// <summary>
/// Finishes the delete of an exercise (exercise-build-golive/08, #581): removes its uploaded files, and retries until
/// storage confirms it. The work is a <c>DeletedExercises</c> row written in the delete's own transaction, so neither a
/// restart nor a storage outage loses it.
/// </summary>
/// <remarks>
/// It runs twice. An upload that was already streaming when the exercise was deleted can store its file, and its row,
/// afterwards: no foreign key stops it. The upload takes both back when it sees that the exercise has gone; the second run,
/// <see cref="SettleTime"/> after the first, removes what it could not (it was stopped, or was part of a longer save).
/// With nothing to clean the service sleeps until it is woken, so it does not keep the database awake.
/// </remarks>
public sealed partial class DeletedExerciseCleaner : BackgroundService
{
    /// <summary>How long after the first run the second one follows. Longer than any upload can take.</summary>
    public static readonly TimeSpan SettleTime = TimeSpan.FromHours(1);

    /// <summary>The wait after a first failure. It grows with the time since the delete, up to <see cref="MaxRetryAfter"/>.</summary>
    public static readonly TimeSpan RetryAfter = TimeSpan.FromMinutes(15);

    /// <summary>The longest wait between retries, so a lasting fault does not keep the database awake.</summary>
    public static readonly TimeSpan MaxRetryAfter = TimeSpan.FromHours(12);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly DeletedExerciseSignal _signal;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<DeletedExerciseCleaner> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="scopeFactory">Creates a scope per run.</param>
    /// <param name="signal">Raised after a delete commits.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Diagnostics logger.</param>
    public DeletedExerciseCleaner(
        IServiceScopeFactory scopeFactory,
        DeletedExerciseSignal signal,
        TimeProvider timeProvider,
        ILogger<DeletedExerciseCleaner> logger)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(signal);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _signal = signal;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>Cleans up after every deleted exercise that is due. One that fails never holds up the others.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How long until the next one is due, or <see cref="Timeout.InfiniteTimeSpan"/> when none is left.</returns>
    public async Task<TimeSpan> RunDueAsync(CancellationToken cancellationToken = default)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        var now = _timeProvider.GetUtcNow();

        var due = await dbContext.DeletedExercises.AsNoTracking()
            .Where(row => row.NextRunAt <= now)
            .OrderBy(row => row.NextRunAt)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        foreach (var row in due)
        {
            // Only while the row is as it was read: another run may have moved it on since.
            var mine = dbContext.DeletedExercises.Where(deleted => deleted.Id == row.Id && deleted.NextRunAt == row.NextRunAt);
            try
            {
                await CleanAsync(scope.ServiceProvider, dbContext, row, cancellationToken).ConfigureAwait(false);
                if (row.CleanedAt is null)
                {
                    // From now, not from when this run began: the wait is for uploads that were still coming in.
                    var cleanedAt = _timeProvider.GetUtcNow();
                    await mine.ExecuteUpdateAsync(
                        set => set.SetProperty(d => d.CleanedAt, cleanedAt).SetProperty(d => d.NextRunAt, cleanedAt + SettleTime),
                        cancellationToken).ConfigureAwait(false);
                }
                else
                {
                    await mine.ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
#pragma warning disable CA1031 // A failure is retried later, and must not stop the clean-up of the others.
            catch (Exception exception)
#pragma warning restore CA1031
            {
                LogCleanUpFailed(exception, row.Id);
                var retryAt = _timeProvider.GetUtcNow() + TimeSpan.FromTicks(
                    Math.Clamp((now - row.DeletedAt).Ticks, RetryAfter.Ticks, MaxRetryAfter.Ticks));
                await mine.ExecuteUpdateAsync(set => set.SetProperty(d => d.NextRunAt, retryAt), cancellationToken)
                    .ConfigureAwait(false);
            }
        }

        var next = await dbContext.DeletedExercises
            .MinAsync(row => (DateTimeOffset?)row.NextRunAt, cancellationToken).ConfigureAwait(false);
        if (next is null)
        {
            return Timeout.InfiniteTimeSpan;
        }

        var wait = next.Value - _timeProvider.GetUtcNow();
        return wait > TimeSpan.Zero ? wait : TimeSpan.Zero;
    }

    /// <inheritdoc />
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Never inline in the host's start-up.
        await Task.Yield();

        while (!stoppingToken.IsCancellationRequested)
        {
            TimeSpan wait;
            try
            {
                wait = await RunDueAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
#pragma warning disable CA1031 // A database that is briefly out of reach must not stop the service.
            catch (Exception exception)
#pragma warning restore CA1031
            {
                LogRunFailed(exception);
                wait = RetryAfter;
            }

            try
            {
                await _signal.WaitAsync(wait, _timeProvider, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private static async Task CleanAsync(
        IServiceProvider services, PulseDbContext dbContext, DeletedExercise deleted, CancellationToken cancellationToken)
    {
        var exerciseId = deleted.Id;

        // The row was committed with the delete, so this cannot match. It guards rows that people depend on, so it is checked.
        // org-scope-exempt(ResolutionRoot): existence only, by the id of an exercise its own organization deleted.
        if (await dbContext.Exercises.AnyAsync(exercise => exercise.Id == exerciseId, cancellationToken).ConfigureAwait(false))
        {
            throw new InvalidOperationException("The exercise still exists, so nothing of it is cleaned up.");
        }

        // Setting up the AI engine starts a loop, and its clock, while the exercise is still in build. A tick under way during
        // the first run can start the clock again and write a row; the second run clears those too.
        if (services.GetService<ScenarioLoopStarter>() is { } loops)
        {
            await loops.StopAsync(exerciseId, cancellationToken).ConfigureAwait(false);
        }

        (services.GetService<IExerciseClock>() as IExerciseClockPersistence)?.Clear(exerciseId);

        // Rows before files: a row left without its file would be a broken picture, a file without a row is only storage.
        await ExerciseRowSet.DeleteAllAsync(dbContext, exerciseId, cancellationToken).ConfigureAwait(false);

        if (services.GetService<IMediaStore>() is IExerciseMediaEraser eraser)
        {
            await eraser.EraseExerciseAsync(exerciseId, cancellationToken).ConfigureAwait(false);
        }
        else if (deleted.HadFiles)
        {
            throw new InvalidOperationException("The media storage these files were uploaded to is not configured.");
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Cleaning up after deleted exercise {ExerciseId} failed; it is retried later.")]
    private partial void LogCleanUpFailed(Exception exception, Guid exerciseId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "The clean-up of deleted exercises could not run; it is retried later.")]
    private partial void LogRunFailed(Exception exception);
}
