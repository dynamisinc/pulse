namespace Pulse.WebApi.Tests.Features.Diagnostics;

using FluentAssertions;
using Pulse.WebApi.Features.Diagnostics;
using Xunit;

/// <summary>#1039: one-minute averages hide a slow spell of a few seconds, so the worst second is what gets reported.</summary>
public sealed class ServerCpuReadingsTests
{
    [Fact]
    public void TheWorstSecond_IsReported_ThenForgotten()
    {
        var lines = new Queue<string>(
        [
            "cpu  100 0 0 1000 0 0 0 0 0 0",
            "cpu  110 0 0 1090 0 0 0 0 0 0", // 10% busy
            "cpu  150 10 10 1100 0 5 5 20 0 0", // 70% busy, 20% withheld
            "cpu  150 10 10 1200 0 5 5 20 0 0", // idle
            "cpu  175 10 10 1275 0 5 5 20 0 0", // 25% busy
        ]);
        var readings = new ServerCpuReadings(lines.Dequeue);

        for (var second = 0; second < 4; second++)
        {
            readings.Sample();
        }

        var worst = readings.TakeWorst();
        worst["pulse.server.cpu_worst_second_pct"].Should().BeApproximately(70, 0.01);
        worst["pulse.server.steal_worst_second_pct"].Should().BeApproximately(20, 0.01);

        readings.Sample();
        readings.TakeWorst()["pulse.server.cpu_worst_second_pct"].Should().BeApproximately(25, 0.01);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("cpu0 1 2 3 4 5 6 7 8")]
    [InlineData("cpu  1 2 3")]
    [InlineData("cpu  a b c d e f g h")]
    public void WhereTheServerDoesNotSay_NothingIsReported(string? line)
    {
        var readings = new ServerCpuReadings(() => line);

        readings.Sample();
        readings.Sample();

        readings.TakeWorst().Should().BeEmpty();
    }
}
