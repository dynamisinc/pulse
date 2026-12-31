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

    /// <summary>Drops the held list, so an exercise created a moment ago is allowed at once instead of within a minute.</summary>
    void Invalidate()
    {
    }
}

/// <summary>
/// The provisioned exercise addresses, held in memory for <see cref="Lifetime"/> and read in ONE query. However many
/// preflights arrive, and whatever origins they invent, the database sees one read per lifetime, or one per
/// <see cref="RetryDelay"/> while reads fail. A new
/// exercise's site is therefore allowed within a minute, with no deploy and no restart.
/// </summary>
/// <remarks>
/// It decides only which sites' pages a browser lets read the API's answers. It never decides which exercise a request
/// belongs to: <see cref="HostExerciseResolver"/> does that, uncached, on every request. A failed read keeps the last good
/// list, so one database blip does not block every site; before any good read, nothing is allowed (fail closed).
/// </remarks>
public sealed partial class ExerciseSiteDirectory : IExerciseSiteDirectory, IDisposable
{
    /// <summary>How long one read of the addresses is used.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(60);

    /// <summary>How long a failed read is remembered, so an unavailable database is not asked once per preflight.</summary>
    public static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(5);

    /// <summary>How long one read may take.</summary>
    private static readonly TimeSpan ReadTimeout = TimeSpan.FromSeconds(10);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<ExerciseSiteDirectory> _logger;
    private readonly ExerciseBaseDomain _baseDomain;
    private readonly SemaphoreSlim _refresh = new(1, 1);
    private volatile Snapshot? _snapshot;
    private int _generation;

    /// <summary>Creates the directory.</summary>
    /// <param name="scopeFactory">Opens the short-lived scope each read runs in, never the request's.</param>
    /// <param name="timeProvider">The clock the lifetime is measured on.</param>
    /// <param name="logger">Diagnostics logger.</param>
    /// <param name="baseDomain">The base domain for bare stored labels.</param>
    public ExerciseSiteDirectory(
        IServiceScopeFactory scopeFactory,
        TimeProvider timeProvider,
        ILogger<ExerciseSiteDirectory> logger,
        ExerciseBaseDomain baseDomain)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _timeProvider = timeProvider;
        _logger = logger;
        _baseDomain = baseDomain ?? throw new ArgumentNullException(nameof(baseDomain));
    }

    /// <inheritdoc />
    public async ValueTask<bool> IsExerciseAddressAsync(string host, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(host);

        if (Current() is { } fresh)
        {
            return IsKnown(fresh, host);
        }

        if (!_refresh.Wait(0, CancellationToken.None))
        {
            // Someone is already reading. The old list is good enough for a yes, so a slow database does not hold up a known
            // site. It is not good enough for a no: the exercise may be newer than the list, so wait for the read.
            if (_snapshot is { } old && IsKnown(old, host))
            {
                return true;
            }

            await _refresh.WaitAsync(cancellationToken);
        }

        try
        {
            // Another caller may have refreshed while this one waited.
            var snapshot = Current();
            if (snapshot is null)
            {
                // Not the caller's token: a caller that hangs up must not throw away a read others will use.
                snapshot = await ReadAsync();
                _snapshot = snapshot;
            }

            return IsKnown(snapshot, host);
        }
        finally
        {
            _refresh.Release();
        }
    }

    /// <inheritdoc />
    /// <remarks>
    /// The old list is kept as the fallback for a failed read. A read that is running now may have missed the change, so what it
    /// brings back counts as old too.
    /// </remarks>
    public void Invalidate() => Interlocked.Increment(ref _generation);

    /// <inheritdoc />
    public void Dispose() => _refresh.Dispose();

    /// <summary>The match <see cref="HostExerciseResolver"/> makes: a full stored name, or a stored label under the base domain.</summary>
    private bool IsKnown(Snapshot snapshot, string host) =>
        snapshot.Hostnames.Contains(host)
        || snapshot.BrandedDomains.Contains(host)
        || (_baseDomain.LabelOf(host) is { } label && snapshot.Hostnames.Contains(label));

    private Snapshot? Current() =>
        _snapshot is { } snapshot
        && snapshot.Generation == Volatile.Read(ref _generation)
        && _timeProvider.GetElapsedTime(snapshot.ReadAt) < snapshot.ValidFor
            ? snapshot
            : null;

    private async Task<Snapshot> ReadAsync()
    {
        // Taken before the read: a change after this point makes the result old.
        var generation = Volatile.Read(ref _generation);
        try
        {
            using var timeout = new CancellationTokenSource(ReadTimeout);
            await using var scope = _scopeFactory.CreateAsyncScope();
            var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();

            // org-scope-exempt(ResolutionRoot): the CORS check runs before any tenant is known and asks only "is this host
            // name some exercise's address". Host names alone are read, and the caller learns one yes or no.
            var rows = await dbContext.Exercises
                .AsNoTracking()
                .Where(exercise => exercise.Hostname != null || exercise.BrandedDomain != null)
                .Select(exercise => new { exercise.Hostname, exercise.BrandedDomain })
                .ToListAsync(timeout.Token);

            return new Snapshot(
                rows.Select(row => row.Hostname).OfType<string>().ToHashSet(StringComparer.OrdinalIgnoreCase),
                rows.Select(row => row.BrandedDomain).OfType<string>().ToHashSet(StringComparer.OrdinalIgnoreCase),
                _timeProvider.GetTimestamp(), Lifetime, generation);
        }
        catch (Exception ex)
        {
            LogReadFailed(ex);
            var last = _snapshot ?? new Snapshot(new HashSet<string>(), new HashSet<string>(), 0, RetryDelay, generation);
            return last with { ReadAt = _timeProvider.GetTimestamp(), ValidFor = RetryDelay, Generation = generation };
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Could not read the exercise site addresses; keeping the last good list, or allowing no exercise site if there is none.")]
    private partial void LogReadFailed(Exception exception);

    private sealed record Snapshot(
        IReadOnlySet<string> Hostnames, IReadOnlySet<string> BrandedDomains, long ReadAt, TimeSpan ValidFor, int Generation);
}
