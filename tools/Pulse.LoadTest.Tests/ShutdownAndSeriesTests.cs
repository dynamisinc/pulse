namespace Pulse.LoadTest.Tests;

using FluentAssertions;

/// <summary>What the 23 December run got wrong: ramp load mixed into a step, and a cleanup call tried only once.</summary>
public class ShutdownAndSeriesTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 23, 15, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Soon = TimeSpan.FromMilliseconds(1);

    private static RequestSample Sample(int secondsFromStart, string metric, double ms, bool ok = true) =>
        new(Start.AddSeconds(secondsFromStart), 0, metric, ms, ok ? 200 : 0, ok);

    [Fact]
    public void SplitSeries_KeepsRampLoadOutOfTheStep_ButKeepsItsJoins()
    {
        var (measured, ramp) = LoadTestRunner.SplitSeries(
            [Sample(-60, "join", 100), Sample(-30, "feed", 200), Sample(-20, "post", 200), Sample(0, "feed", 30000, false), Sample(5, "controller-post", 30000, false)], Start);

        measured["join"].Count.Should().Be(1);
        measured["feed"].Should().Match<SeriesSummary>(s => s.Count == 1 && s.Errors == 1);
        measured["post-all"].Should().Match<SeriesSummary>(s => s.Count == 1 && s.Errors == 1);
        ramp["feed"].Should().Match<SeriesSummary>(s => s.Count == 1 && s.Errors == 0);
        ramp["post-all"].Count.Should().Be(1);
        ramp.Should().NotContainKey("join");
    }

    [Fact]
    public void SplitSeries_OfAStepStoppedInItsRamp_HasOnlyRampFigures()
    {
        var (measured, ramp) = LoadTestRunner.SplitSeries([Sample(0, "feed", 200)], startedAt: null);
        measured.Should().NotContainKey("feed");
        ramp["feed"].Count.Should().Be(1);
    }

    [Fact]
    public async Task Retry_KeepsGoingThroughTimeoutsAndServerErrors_UntilItSucceeds()
    {
        var answers = new Queue<int>([0, 503, 429, 200]);
        (await LoadTestRunner.RetryAsync(_ => Task.FromResult(new ApiResult(answers.Dequeue(), null)), TimeSpan.FromSeconds(30), Soon)).Should().BeTrue();
        answers.Should().BeEmpty();
    }

    [Theory]
    [InlineData(401)]
    [InlineData(403)]
    public async Task Retry_StopsAtOnce_OnARefusalThatWillNotChange(int status)
    {
        var calls = 0;
        (await LoadTestRunner.RetryAsync(_ => { calls++; return Task.FromResult(new ApiResult(status, null)); }, TimeSpan.FromSeconds(30), Soon)).Should().BeFalse();
        calls.Should().Be(1);
    }

    [Fact]
    public async Task Retry_GivesUp_WhenPatienceRunsOut() =>
        (await LoadTestRunner.RetryAsync(_ => Task.FromResult(new ApiResult(0, null)), TimeSpan.FromMilliseconds(50), Soon)).Should().BeFalse();
}
