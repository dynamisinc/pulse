namespace Pulse.WebApi.Features.EngineRuntime.Clock;

/// <summary>
/// Where an unstarted scenario clock begins, for every path that starts one: going live
/// (<see cref="StartClockOnLiveObserver"/>, engine-runtime/09), a Freeze on a cold clock (<c>PauseTierEndpoints</c>), the
/// engine content seed's registration, and a runtime reset, which moves that registration on so the reaction loop
/// restarts the clock from the reset. One rule, so which of them runs first never changes the exercise's scenario epoch.
/// </summary>
/// <remarks>
/// The instant is the exercise's stored scenario time when it has one, otherwise the server's wall-clock now. Nothing
/// writes that column today, so in practice every path starts at now. Starting at the world's
/// latest post instead (CLK-1) belongs to story 08 (#654), which changes every path together.
/// <c>Exercise.ScheduledStartAt</c> is deliberately not used: it is a real-world planning value and does not start the
/// clock.
/// </remarks>
/// <param name="ScenarioStart">The scenario instant the clock reads as minute 0.</param>
/// <param name="TimeZone">The exercise time zone, or UTC when its id is not recognised.</param>
/// <param name="TimeZoneFailure">
/// Why <paramref name="TimeZone"/> fell back to UTC, or <c>null</c> when it did not. The caller logs it: a bad zone must
/// never block a Start or a Freeze, but it must not be silent either.
/// </param>
public sealed record ColdClockStart(DateTimeOffset ScenarioStart, TimeZoneInfo TimeZone, Exception? TimeZoneFailure)
{
    /// <summary>The start instant alone, for a caller that already holds the exercise's time zone.</summary>
    /// <param name="storedScenarioTime">The row's <c>CurrentScenarioTime</c>.</param>
    /// <param name="now">The server's wall-clock now.</param>
    /// <returns>The stored scenario time when there is one, otherwise <paramref name="now"/>.</returns>
    public static DateTimeOffset ResolveInstant(DateTimeOffset? storedScenarioTime, DateTimeOffset now) =>
        storedScenarioTime ?? now;

    /// <summary>Resolves the start point from the exercise row's own values, never from client input (COR-001).</summary>
    /// <param name="storedScenarioTime">The row's <c>CurrentScenarioTime</c>.</param>
    /// <param name="timeZoneId">The row's IANA time zone id.</param>
    /// <param name="now">The server's wall-clock now.</param>
    /// <returns>The start point.</returns>
    public static ColdClockStart Resolve(DateTimeOffset? storedScenarioTime, string timeZoneId, DateTimeOffset now)
    {
        var scenarioStart = ResolveInstant(storedScenarioTime, now);
        try
        {
            return new ColdClockStart(scenarioStart, TimeZoneInfo.FindSystemTimeZoneById(timeZoneId), null);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            return new ColdClockStart(scenarioStart, TimeZoneInfo.Utc, ex);
        }
    }
}
