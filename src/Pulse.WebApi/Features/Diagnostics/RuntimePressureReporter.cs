namespace Pulse.WebApi.Features.Diagnostics;

using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.Tracing;
using System.Globalization;
using Microsoft.ApplicationInsights;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// Sends what #1013 could not be settled without to Application Insights while anyone is connected: thread pool queueing,
/// GC pauses and SqlClient's own pool counters. They go as custom METRICS, which adaptive sampling never drops (it kept
/// about 1 request in 20 during the load test). No request, user or exercise data is included.
/// </summary>
public sealed class RuntimePressureReporter : BackgroundService
{
    /// <summary>How often the metrics are sent.</summary>
    public static readonly TimeSpan Interval = TimeSpan.FromSeconds(10);

    private readonly SessionConnectionRegistry _connections;
    private readonly TimeProvider _timeProvider;
    private readonly TelemetryClient? _telemetry;

    /// <summary>Creates the reporter.</summary>
    /// <param name="connections">The live hub connections; nothing is sent when there are none.</param>
    /// <param name="timeProvider">The clock.</param>
    /// <param name="telemetry">Application Insights; without it the reporter does nothing.</param>
    public RuntimePressureReporter(
        SessionConnectionRegistry connections, TimeProvider timeProvider, TelemetryClient? telemetry = null)
    {
        ArgumentNullException.ThrowIfNull(connections);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _connections = connections;
        _timeProvider = timeProvider;
        _telemetry = telemetry;
    }

    /// <summary>Takes one reading.</summary>
    /// <param name="sqlCounters">SqlClient's latest pool counters.</param>
    /// <returns>Metric names and values.</returns>
    internal static async Task<IReadOnlyDictionary<string, double>> ReadAsync(
        IReadOnlyDictionary<string, double> sqlCounters)
    {
        // How long a new work item waits for a thread: the direct measure of thread pool starvation.
        var queued = Stopwatch.GetTimestamp();
        var delay = await Task.Run(() => Stopwatch.GetElapsedTime(queued)).ConfigureAwait(false);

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

        using var sql = new SqlPoolCounterListener();
        using var timer = new PeriodicTimer(Interval, _timeProvider);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
            {
                if (_connections.Count == 0)
                {
                    continue;
                }

                foreach (var (name, value) in await ReadAsync(sql.Latest).ConfigureAwait(false))
                {
                    _telemetry.TrackMetric(name, value);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutting down.
        }
    }

    /// <summary>Keeps the latest value of the SqlClient pool counters that show a growing or exhausted pool.</summary>
    internal sealed class SqlPoolCounterListener : EventListener
    {
        private const string SqlClientSource = "Microsoft.Data.SqlClient.EventSource";

        private static readonly HashSet<string> Wanted = new(StringComparer.Ordinal)
        {
            "active-hard-connections", "hard-connects", "number-of-active-connections", "number-of-free-connections",
        };

        private readonly ConcurrentDictionary<string, double> _latest = new(StringComparer.Ordinal);

        /// <summary>The latest value per counter.</summary>
        public IReadOnlyDictionary<string, double> Latest => _latest;

        /// <inheritdoc />
        protected override void OnEventSourceCreated(EventSource eventSource)
        {
            ArgumentNullException.ThrowIfNull(eventSource);

            if (string.Equals(eventSource.Name, SqlClientSource, StringComparison.Ordinal))
            {
                // No keywords: the counters only, none of SqlClient's (verbose) trace events.
                EnableEvents(eventSource, EventLevel.Informational, EventKeywords.None, new Dictionary<string, string?>
                {
                    ["EventCounterIntervalSec"] = Interval.TotalSeconds.ToString(CultureInfo.InvariantCulture),
                });
            }
        }

        /// <inheritdoc />
        protected override void OnEventWritten(EventWrittenEventArgs eventData)
        {
            ArgumentNullException.ThrowIfNull(eventData);

            // _latest is null while the base constructor replays existing sources, before this type's fields are set.
            if (_latest is null
                || !string.Equals(eventData.EventName, "EventCounters", StringComparison.Ordinal)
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
