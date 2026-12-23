namespace Pulse.WebApi.Tests.Features.Diagnostics;

using System;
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
        using var listener = new RuntimePressureReporter.SqlPoolCounterListener();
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
}
