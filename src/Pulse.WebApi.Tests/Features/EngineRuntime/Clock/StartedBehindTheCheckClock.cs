namespace Pulse.WebApi.Tests.Features.EngineRuntime.Clock;

using Pulse.WebApi.Features.EngineRuntime.Clock;

/// <summary>Reads as cold once, then lets another path start the clock before the caller acts on that read.</summary>
internal sealed class StartedBehindTheCheckClock(IExerciseClock inner, Action startBehind) : IExerciseClock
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
