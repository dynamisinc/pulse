namespace Pulse.WebApi.Features.ExerciseResolution;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;

/// <summary>Answers whether a host name is some exercise's own address, for the CORS check (#322).</summary>
public interface IExerciseSiteDirectory
{
    /// <summary>Whether <paramref name="host"/> is a provisioned exercise address. <c>false</c> when it cannot be told.</summary>
    /// <param name="host">A host name already normalized by <see cref="ExerciseHostName.TryNormalize"/>.</param>
    /// <param name="cancellationToken">Cancels this caller's wait.</param>
    /// <returns>Whether the address belongs to an exercise.</returns>
    ValueTask<bool> IsExerciseAddressAsync(string host, CancellationToken cancellationToken);
}

/// <summary>
/// The provisioned exercise addresses, held in memory for <see cref="Lifetime"/> and read in ONE query. However many
/// preflights arrive, and whatever origins they invent, the database sees at most one read per lifetime. A new
/// exercise's site is therefore allowed within a minute, with no deploy and no restart.
/// </summary>
/// <remarks>
/// It decides only which sites' pages a browser lets read the API's answers. It never decides which exercise a request
/// belongs to: <see cref="HostExerciseResolver"/> does that, uncached, on every request. A failed read allows nothing
/// (fail closed) and is retried after <see cref="RetryDelay"/>.
/// </remarks>
public sealed partial class ExerciseSiteDirectory : IExerciseSiteDirectory, IDisposable
{
    /// <summary>How long one read of the addresses is used.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(60);

    /// <summary>How long a failed read is remembered, so an unavailable database is not asked once per preflight.</summary>
    public static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(5);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<ExerciseSiteDirectory> _logger;
    private readonly SemaphoreSlim _refresh = new(1, 1);
    private volatile Snapshot? _snapshot;

    /// <summary>Creates the directory.</summary>
    /// <param name="scopeFactory">Opens the short-lived scope each read runs in, never the request's.</param>
    /// <param name="timeProvider">The clock the lifetime is measured on.</param>
    /// <param name="logger">Diagnostics logger.</param>
    public ExerciseSiteDirectory(
        IServiceScopeFactory scopeFactory,
        TimeProvider timeProvider,
        ILogger<ExerciseSiteDirectory> logger)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <inheritdoc />
    public async ValueTask<bool> IsExerciseAddressAsync(string host, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(host);

        if (Current() is { } fresh)
        {
            return fresh.Hosts.Contains(host);
        }

        await _refresh.WaitAsync(cancellationToken);
        try
        {
            // Another caller may have refreshed while this one waited.
            var snapshot = Current();
            if (snapshot is null)
            {
                snapshot = await ReadAsync(cancellationToken);
                _snapshot = snapshot;
            }

            return snapshot.Hosts.Contains(host);
        }
        finally
        {
            _refresh.Release();
        }
    }

    /// <inheritdoc />
    public void Dispose() => _refresh.Dispose();

    private Snapshot? Current() =>
        _snapshot is { } snapshot && _timeProvider.GetElapsedTime(snapshot.ReadAt) < snapshot.ValidFor
            ? snapshot
            : null;

    private async Task<Snapshot> ReadAsync(CancellationToken cancellationToken)
    {
        try
        {
            await using var scope = _scopeFactory.CreateAsyncScope();
            var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();

            // org-scope-exempt(ResolutionRoot): the CORS check runs before any tenant is known and asks only "is this host
            // name some exercise's address". Host names alone are read, and the caller learns one yes or no.
            var rows = await dbContext.Exercises
                .AsNoTracking()
                .Where(exercise => exercise.Hostname != null || exercise.BrandedDomain != null)
                .Select(exercise => new { exercise.Hostname, exercise.BrandedDomain })
                .ToListAsync(cancellationToken);

            var hosts = rows
                .SelectMany(row => new[] { row.Hostname, row.BrandedDomain })
                .OfType<string>()
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

            return new Snapshot(hosts, _timeProvider.GetTimestamp(), Lifetime);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            LogReadFailed(ex);
            return new Snapshot(new HashSet<string>(), _timeProvider.GetTimestamp(), RetryDelay);
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Could not read the exercise site addresses; cross-origin calls from exercise sites are refused until the next read.")]
    private partial void LogReadFailed(Exception exception);

    private sealed record Snapshot(IReadOnlySet<string> Hosts, long ReadAt, TimeSpan ValidFor);
}
