namespace Pulse.WebApi.Tests.Features.EngineRuntime.Clock;

using System.Threading;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// engine-runtime/09: going live runs a cold scenario clock, and never restarts, moves or unfreezes one that is already
/// running or frozen. Model-only; the endpoint, persistence and restart paths are in <c>RuntimeStateResetEndpointTests</c>.
/// </summary>
public sealed class StartClockOnLiveObserverTests
{
    private static readonly DateTimeOffset Now = new(2027, 1, 12, 15, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset World = new(2033, 6, 1, 9, 0, 0, TimeSpan.Zero);

    private readonly ManualTimeProvider _time = new(Now);
    private readonly ExerciseClockService _clock;

    public StartClockOnLiveObserverTests() => _clock = new ExerciseClockService(_time);

    [Fact]
    public async Task GoingLive_StartsAColdClock_AtNow_InTheExerciseTimeZone()
    {
        var exercise = ExerciseIn("live", timeZone: "America/Chicago");

        await NotifyAsync(exercise);

        _clock.IsRunning(exercise.Id).Should().BeTrue();
        var scenarioNow = _clock.CurrentScenarioTime(exercise.Id);
        scenarioNow.Should().Be(Now);
        scenarioNow!.Value.Offset.Should().Be(TimeSpan.FromHours(-6), "January in Chicago");
    }

    [Fact]
    public async Task GoingLive_PrefersTheStoredScenarioInstant_AsAFreezeOnAColdClockDoes()
    {
        var exercise = ExerciseIn("live");
        exercise.CurrentScenarioTime = World;

        await NotifyAsync(exercise);

        _clock.CurrentScenarioTime(exercise.Id).Should().Be(World);
    }

    [Fact]
    public async Task GoingLive_IgnoresTheScheduledStart_WhichIsAPlanningValue()
    {
        var exercise = ExerciseIn("live");
        exercise.ScheduledStartAt = World;

        await NotifyAsync(exercise);

        _clock.CurrentScenarioTime(exercise.Id).Should().Be(Now);
    }

    [Fact]
    public async Task GoingLive_NeverRestartsOrMovesARunningClock()
    {
        var exercise = ExerciseIn("live");
        _clock.Start(exercise.Id, World, TimeZoneInfo.Utc);
        _time.Advance(TimeSpan.FromMinutes(7));

        await NotifyAsync(exercise);

        _clock.CurrentScenarioTime(exercise.Id).Should().Be(World.AddMinutes(7));
    }

    [Fact]
    public async Task GoingLive_NeverUnfreezesOrMovesAFrozenClock()
    {
        var exercise = ExerciseIn("live");
        _clock.Start(exercise.Id, World, TimeZoneInfo.Utc);
        _clock.Freeze(exercise.Id);
        _time.Advance(TimeSpan.FromMinutes(7));

        await NotifyAsync(exercise);

        _clock.IsFrozen(exercise.Id).Should().BeTrue();
        _clock.CurrentScenarioTime(exercise.Id).Should().Be(World);
    }

    [Theory]
    [InlineData("staged")]
    [InlineData("paused")]
    [InlineData("completed")]
    [InlineData("archived")]
    public async Task AnyOtherTransition_LeavesTheClockCold(string status)
    {
        var exercise = ExerciseIn(status);

        await NotifyAsync(exercise);

        _clock.CurrentScenarioTime(exercise.Id).Should().BeNull();
    }

    [Fact]
    public async Task GoingLive_StartsOnlyTheTransitionedExercisesClock()
    {
        var cold = Guid.NewGuid();
        var frozen = Guid.NewGuid();
        _clock.Start(frozen, World, TimeZoneInfo.Utc);
        _clock.Freeze(frozen);

        await NotifyAsync(ExerciseIn("live"));

        _clock.CurrentScenarioTime(cold).Should().BeNull("another exercise's clock is never started (COR-001)");
        _clock.IsFrozen(frozen).Should().BeTrue("nor resumed");
    }

    [Theory]
    [InlineData("Not/AZone")]
    [InlineData("")]
    public async Task AnUnrecognisedTimeZone_StillStartsTheClock_InUtc(string timeZone)
    {
        var exercise = ExerciseIn("live", timeZone);

        await NotifyAsync(exercise);

        _clock.CurrentScenarioTime(exercise.Id)!.Value.Offset.Should().Be(TimeSpan.Zero);
    }

    [Fact]
    public void StartIfUnstarted_StartsOnce_AndStartsAgainAfterAClear()
    {
        var exerciseId = Guid.NewGuid();

        _clock.StartIfUnstarted(exerciseId, World, TimeZoneInfo.Utc).Should().BeTrue();
        _clock.StartIfUnstarted(exerciseId, Now, TimeZoneInfo.Utc).Should().BeFalse();
        _clock.CurrentScenarioTime(exerciseId).Should().Be(World);

        _clock.Clear(exerciseId);
        _clock.StartIfUnstarted(exerciseId, Now, TimeZoneInfo.Utc).Should().BeTrue();
        _clock.CurrentScenarioTime(exerciseId).Should().Be(Now);
    }

    /// <summary>A Freeze that read "cold" just before Start ran the clock freezes that clock where it is.</summary>
    [Fact]
    public async Task AFreezeRacingStart_FreezesTheClockStartRan_WithoutMovingIt()
    {
        var exerciseId = Guid.NewGuid();
        var racing = new StartedBehindTheCheckClock(_clock, () => _clock.Start(exerciseId, World, TimeZoneInfo.Utc));
        var registry = new PauseTierRegistry(
            racing, new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance);

        var result = await registry.SetTierAsync(
            exerciseId, PauseTier.Freeze, "controller-1", new PauseClockStart(Now, TimeZoneInfo.Utc));

        result.Outcome.Should().Be(PauseTierOutcome.Applied);
        _clock.IsFrozen(exerciseId).Should().BeTrue();
        _clock.CurrentScenarioTime(exerciseId).Should().Be(World, "the Freeze must not restart the clock at its own start point");
    }

    private Task NotifyAsync(Exercise exercise) =>
        new StartClockOnLiveObserver(_clock, _time, NullLogger<StartClockOnLiveObserver>.Instance)
            .OnTransitionedAsync(exercise, ExerciseLifecycleStates.Staged, CancellationToken.None);

    private static Exercise ExerciseIn(string status, string timeZone = "UTC") => new()
    {
        OrganizationId = Organization.DefaultOrganizationId,
        Id = Guid.NewGuid(),
        Name = "Start Clock Test Exercise",
        TimeZone = timeZone,
        Status = status,
    };

    /// <summary>Reads as cold once, then lets another path start the clock before the caller acts on that read.</summary>
    private sealed class StartedBehindTheCheckClock(IExerciseClock inner, Action startBehind) : IExerciseClock
    {
        private bool _raced;

        public bool IsRunning(Guid exerciseId) => inner.IsRunning(exerciseId);

        public bool IsFrozen(Guid exerciseId)
        {
            var frozen = inner.IsFrozen(exerciseId);
            if (!_raced)
            {
                _raced = true;
                startBehind();
            }

            return frozen;
        }

        public void Start(Guid exerciseId, DateTimeOffset scenarioStart, TimeZoneInfo timeZone) =>
            inner.Start(exerciseId, scenarioStart, timeZone);

        public bool StartIfUnstarted(Guid exerciseId, DateTimeOffset scenarioStart, TimeZoneInfo timeZone) =>
            inner.StartIfUnstarted(exerciseId, scenarioStart, timeZone);

        public void Freeze(Guid exerciseId) => inner.Freeze(exerciseId);

        public void Unfreeze(Guid exerciseId) => inner.Unfreeze(exerciseId);

        public void Jump(Guid exerciseId, int scenarioMinutes) => inner.Jump(exerciseId, scenarioMinutes);

        public int CurrentScenarioMinute(Guid exerciseId) => inner.CurrentScenarioMinute(exerciseId);

        public DateTimeOffset? CurrentScenarioTime(Guid exerciseId) => inner.CurrentScenarioTime(exerciseId);
    }
}
