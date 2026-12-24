namespace Pulse.WebApi.Tests.Features.Diagnostics;

using System;
using System.Diagnostics.Tracing;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Diagnostics;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>#1013: the diagnostics must really receive SqlClient's counters, whose names are strings SqlClient owns.</summary>
[Collection(MsSqlCollection.Name)]
public sealed class RuntimePressureReporterTests(MsSqlContainerFixture sql)
{
    [RequiresDockerFact]
    public async Task TheSqlClientPoolCounters_AreReported()
    {
        using var listener = RuntimePressureReporter.SqlPoolCounterListener.Start();
        await using var db = sql.CreateContext();
        await db.Database.CanConnectAsync();
        for (var i = 0; i < 150 && listener.Latest.Count < 4; i++)
        {
            await Task.Delay(100);
        }

        var reading = await RuntimePressureReporter.ReadAsync(listener.Latest);

        reading.Should().ContainKeys(
            "pulse.sql.active-hard-connections", "pulse.sql.hard-connects",
            "pulse.sql.number-of-active-connections", "pulse.sql.number-of-free-connections",
            "pulse.threadpool.delay_ms", "pulse.threadpool.queue_length", "pulse.gc.pause_total_ms");
        reading["pulse.sql.active-hard-connections"].Should().BeGreaterThan(0);
    }

    [Fact]
    public void ListeningForTheCounters_DoesNotTurnOnSqlClientsTracing()
    {
        using var listener = RuntimePressureReporter.SqlPoolCounterListener.Start();

        var source = EventSource.GetSources().Single(s => s.Name == "Microsoft.Data.SqlClient.EventSource");
        source.IsEnabled().Should().BeTrue("the counters are on");
        source.IsEnabled(EventLevel.Informational, EventKeywords.All).Should().BeFalse(
            "tracing costs hundreds of events per query");
    }

    [Fact]
    public async Task TheThreadPoolDelay_IncludesTheQueueRequestsWaitIn()
    {
        // Run on a pool thread, as the reporter does: work queued from one can jump the queue.
        var reading = await Task.Run(async () =>
        {
            var blockers = Math.Max(ThreadPool.ThreadCount, Environment.ProcessorCount) * 4;
            for (var i = 0; i < blockers; i++)
            {
                ThreadPool.UnsafeQueueUserWorkItem(static _ => Thread.Sleep(50), 0, preferLocal: false);
            }

            return await RuntimePressureReporter.ReadAsync(new System.Collections.Generic.Dictionary<string, double>());
        });

        reading["pulse.threadpool.delay_ms"].Should().BeGreaterThan(40);
    }
}
