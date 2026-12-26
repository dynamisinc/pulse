namespace Pulse.WebApi.Features.Diagnostics;

using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.Tracing;
using System.Globalization;
using Microsoft.ApplicationInsights;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// Sends what #1013 could not be settled without to Application Insights while anyone is connected: thread pool queueing,
/// GC pauses, SqlClient's own pool counters and the server's worst second of processor use (#1039). They go as custom METRICS, which adaptive sampling never drops (it kept
/// about 1 request in 20 during the load test). No request, user or exercise data is included.
/// </summary>
public sealed partial class RuntimePressureReporter : BackgroundService
{
    /// <summary>How often the metrics are sent.</summary>
    public static readonly TimeSpan Interval = TimeSpan.FromSeconds(10);

    /// <summary>How often the server's processor use is read in between.</summary>
    private static readonly TimeSpan CpuSampleInterval = TimeSpan.FromSeconds(1);

    private readonly SessionConnectionRegistry _connections;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<RuntimePressureReporter> _logger;
    private readonly TelemetryClient? _telemetry;

    /// <summary>Creates the reporter.</summary>
    /// <param name="connections">The live hub connections; nothing is sent when there are none.</param>
    /// <param name="timeProvider">The clock.</param>
    /// <param name="logger">Logs a reading that failed.</param>
    /// <param name="telemetry">Application Insights; without it the reporter does nothing.</param>
    public RuntimePressureReporter(
        SessionConnectionRegistry connections,
        TimeProvider timeProvider,
        ILogger<RuntimePressureReporter> logger,
        TelemetryClient? telemetry = null)
    {
        ArgumentNullException.ThrowIfNull(connections);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _connections = connections;
        _timeProvider = timeProvider;
        _logger = logger;
        _telemetry = telemetry;
    }

    /// <summary>Takes one reading.</summary>
    /// <param name="sqlCounters">SqlClient's latest pool counters.</param>
    /// <returns>Metric names and values.</returns>
    internal static async Task<IReadOnlyDictionary<string, double>> ReadAsync(
        IReadOnlyDictionary<string, double> sqlCounters)
    {
        // How long a new work item waits for a thread: the direct measure of thread pool starvation. It must go to the
        // global queue, where requests wait. Task.Run would use this thread's own queue, which is served first.
        var started = new TaskCompletionSource<TimeSpan>(TaskCreationOptions.RunContinuationsAsynchronously);
        ThreadPool.UnsafeQueueUserWorkItem(
            static state => state.Started.SetResult(Stopwatch.GetElapsedTime(state.Queued)),
            (Started: started, Queued: Stopwatch.GetTimestamp()),
            preferLocal: false);
        var delay = await started.Task.ConfigureAwait(false);

        var values = new Dictionary<string, double>(StringComparer.Ordinal)
        {
            ["pulse.threadpool.delay_ms"] = delay.TotalMilliseconds,
            ["pulse.threadpool.queue_length"] = ThreadPool.PendingWorkItemCount,
            ["pulse.threadpool.threads"] = ThreadPool.ThreadCount,
            ["pulse.gc.pause_total_ms"] = GC.GetTotalPauseDuration().TotalMilliseconds,
            ["pulse.gc.gen2_total"] = GC.CollectionCount(2),
        };
        foreach (var (name, value) in sqlCounters)
        {
            values["pulse.sql." + name] = value;
        }

        return values;
    }

    /// <inheritdoc />
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (_telemetry is null || !_telemetry.IsEnabled())
        {
            return;
        }

        using var sql = SqlPoolCounterListener.Start();
        var cpu = new ServerCpuReadings();
        var lastSent = _timeProvider.GetTimestamp();
        using var timer = new PeriodicTimer(CpuSampleInterval, _timeProvider);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
            {
                if (_connections.Count == 0)
                {
                    // Start over, or the next person to connect would bring up a peak from before they came.
                    cpu = new ServerCpuReadings();
                    lastSent = _timeProvider.GetTimestamp();
                    continue;
                }

                try
                {
                    cpu.Sample();

                    // Half a sample of slack, so that timer jitter does not stretch a report to 11 seconds.
                    if (_timeProvider.GetElapsedTime(lastSent) < Interval - (CpuSampleInterval / 2))
                    {
                        continue;
                    }

                    lastSent = _timeProvider.GetTimestamp();
                    foreach (var (name, value) in (await ReadAsync(sql.Latest).ConfigureAwait(false)).Concat(cpu.TakeWorst()))
                    {
                        _telemetry.TrackMetric(name, value);
                    }
                }
#pragma warning disable CA1031 // Diagnostics must never stop the host, which an escaping exception would.
                catch (Exception exception)
#pragma warning restore CA1031
                {
                    LogReadingFailed(_logger, exception);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutting down.
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Could not send the runtime pressure metrics.")]
    private static partial void LogReadingFailed(ILogger logger, Exception exception);

    /// <summary>Keeps the latest value of the SqlClient pool counters that show a growing or exhausted pool.</summary>
    internal sealed class SqlPoolCounterListener : EventListener
    {
        private const string SqlClientSource = "Microsoft.Data.SqlClient.EventSource";

        private static readonly HashSet<string> Wanted = new(StringComparer.Ordinal)
        {
            "active-hard-connections", "hard-connects", "number-of-active-connections", "number-of-free-connections",
        };

        private readonly ConcurrentDictionary<string, double> _latest = new(StringComparer.Ordinal);

        private SqlPoolCounterListener()
        {
        }

        /// <summary>The latest value per counter.</summary>
        public IReadOnlyDictionary<string, double> Latest => _latest;

        /// <summary>
        /// Starts listening. SqlClient must have been used first: enabling its counters while its event source is still
        /// being created fails inside SqlClient, and then no counter ever arrives.
        /// </summary>
        /// <returns>The listener.</returns>
        public static SqlPoolCounterListener Start()
        {
            // The cheapest first use that touches no database. At startup it costs one extra login at most.
            SqlConnection.ClearAllPools();
            return new SqlPoolCounterListener();
        }

        /// <inheritdoc />
        protected override void OnEventSourceCreated(EventSource eventSource)
        {
            ArgumentNullException.ThrowIfNull(eventSource);

            if (string.Equals(eventSource.Name, SqlClientSource, StringComparison.Ordinal))
            {
                // Critical, because no keywords means ALL keywords: a lower level turns on SqlClient's tracing, hundreds
                // of events per query. Counters arrive at any level.
                EnableEvents(eventSource, EventLevel.Critical, EventKeywords.None, new Dictionary<string, string?>
                {
                    ["EventCounterIntervalSec"] = Interval.TotalSeconds.ToString(CultureInfo.InvariantCulture),
                });
            }
        }

        /// <inheritdoc />
        protected override void OnEventWritten(EventWrittenEventArgs eventData)
        {
            ArgumentNullException.ThrowIfNull(eventData);

            if (!string.Equals(eventData.EventName, "EventCounters", StringComparison.Ordinal)
                || eventData.Payload is not [IDictionary<string, object> counter, ..]
                || counter["Name"] is not string name
                || !Wanted.Contains(name))
            {
                return;
            }

            if ((counter.TryGetValue("Mean", out var value) || counter.TryGetValue("Increment", out value)) && value is double number)
            {
                _latest[name] = number;
            }
        }
    }
}
