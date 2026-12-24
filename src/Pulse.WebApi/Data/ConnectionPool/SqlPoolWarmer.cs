namespace Pulse.WebApi.Data.ConnectionPool;

using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// Keeps <see cref="SqlConnectionPools"/> warm while an exercise is busy (#1013): warm once enough live connections are
/// open, cool after they have been gone for a while. It decides from the in-memory
/// <see cref="SessionConnectionRegistry"/> and never queries the database, so an idle app still lets it auto-pause.
/// </summary>
public sealed partial class SqlPoolWarmer : BackgroundService
{
    /// <summary>
    /// Live connections needed to warm the pool. Above one or two, so a forgotten browser tab does not hold the
    /// serverless database awake; the default pool copes with a handful of people.
    /// </summary>
    public const int LiveConnectionThreshold = 10;

    /// <summary>How often the live connections are counted.</summary>
    public static readonly TimeSpan CheckInterval = TimeSpan.FromSeconds(5);

    /// <summary>How long the count must stay below the threshold before the pool is closed.</summary>
    public static readonly TimeSpan CoolAfter = TimeSpan.FromMinutes(5);

    /// <summary>How long to wait after a failed fill before trying again.</summary>
    public static readonly TimeSpan RetryAfter = TimeSpan.FromMinutes(1);

    private readonly SqlConnectionPools _pools;
    private readonly SessionConnectionRegistry _connections;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<SqlPoolWarmer> _logger;
    private DateTimeOffset _nextCool;
    private DateTimeOffset _retryAt;
    private int _coolsLeft;

    /// <summary>Creates the warmer.</summary>
    /// <param name="pools">The pools to switch between.</param>
    /// <param name="connections">The live hub connections.</param>
    /// <param name="timeProvider">The clock.</param>
    /// <param name="logger">Diagnostics logger.</param>
    public SqlPoolWarmer(
        SqlConnectionPools pools,
        SessionConnectionRegistry connections,
        TimeProvider timeProvider,
        ILogger<SqlPoolWarmer> logger)
    {
        ArgumentNullException.ThrowIfNull(pools);
        ArgumentNullException.ThrowIfNull(connections);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _pools = pools;
        _connections = connections;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>One check: warms, keeps or cools the pool.</summary>
    /// <param name="cancellationToken">Cancels a fill in progress.</param>
    /// <returns>A task that completes when the check is done.</returns>
    internal async Task CheckAsync(CancellationToken cancellationToken)
    {
        var now = _timeProvider.GetUtcNow();
        if (_connections.Count >= LiveConnectionThreshold)
        {
            _nextCool = now + CoolAfter;
            if (_pools.IsWarm || now < _retryAt)
            {
                return;
            }

            try
            {
                _coolsLeft = 2;
                await _pools.WarmAsync(cancellationToken).ConfigureAwait(false);
                LogWarmed(_pools.Size, (_timeProvider.GetUtcNow() - now).TotalMilliseconds);
            }
#pragma warning disable CA1031 // Warming is an optimisation: a failure must never take the host down.
            catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
            {
                _retryAt = _timeProvider.GetUtcNow() + RetryAfter;
                LogWarmFailed(ex);
            }
#pragma warning restore CA1031
        }
        else if (_coolsLeft > 0 && now >= _nextCool)
        {
            // Twice, CoolAfter apart: work that began before the first may reopen the warm pool, which then refills itself.
            _coolsLeft--;
            _nextCool = now + CoolAfter;
            _pools.Cool();
            LogCooled();
        }
    }

    /// <inheritdoc />
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (_pools.Size == 0)
        {
            return;
        }

        using var timer = new PeriodicTimer(CheckInterval, _timeProvider);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
            {
                await CheckAsync(stoppingToken).ConfigureAwait(false);
            }
        }
        catch (Exception) when (stoppingToken.IsCancellationRequested)
        {
            // Shutting down. SqlClient can report a cancelled open as its own exception type.
        }
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Information,
        Message = "SQL pool warmed: {Size} connections opened in {ElapsedMs} ms.")]
    private partial void LogWarmed(int size, double elapsedMs);

    [LoggerMessage(EventId = 2, Level = LogLevel.Information,
        Message = "SQL pool cooled: idle connections are closed so the database can auto-pause.")]
    private partial void LogCooled();

    [LoggerMessage(EventId = 3, Level = LogLevel.Warning,
        Message = "Warming the SQL pool failed; requests keep using the default pool and it is retried later.")]
    private partial void LogWarmFailed(Exception exception);
}
