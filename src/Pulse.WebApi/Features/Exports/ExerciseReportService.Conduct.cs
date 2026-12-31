namespace Pulse.WebApi.Features.Exports;

using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// When the exercise was run (#1115): the report covers conduct, so set-up posts are left out of it, and its dates come
/// from the start and the end rather than from the earliest post.
/// </summary>
public sealed partial class ExerciseReportService
{
    /// <summary>Reads the run from the recorded lifecycle changes; the first start on the exercise row is the fallback.</summary>
    private async Task<ConductWindow> ReadConductAsync(
        Guid exerciseId, ExerciseFacts facts, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // Being prepared, for the first time or again after a reset (which keeps the first start on the exercise row).
        if (facts.Status is ExerciseLifecycleStates.Build or ExerciseLifecycleStates.Staged or ExerciseLifecycleStates.LegacyScheduled)
        {
            return new ConductWindow(null, null, null, NotStarted: true);
        }

        var changes = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(change => change.EventType == ExerciseLifecycleService.TransitionedEventType)
            .OrderBy(change => change.WallClockTime)
            .Select(change => new { change.WallClockTime, change.ScenarioTime, change.Payload })
            .ToListAsync(cancellationToken);

        DateTimeOffset? started = null;
        DateTimeOffset? scenarioStart = null;
        DateTimeOffset? ended = null;
        foreach (var change in changes)
        {
            var move = ReadMove(change.Payload);
            if (move?.To == ExerciseLifecycleStates.Live)
            {
                // Out of staged is a start, and the latest one is this run's. Out of paused or completed goes on with it.
                if (move.From == ExerciseLifecycleStates.Staged)
                {
                    started = change.WallClockTime;
                    scenarioStart = change.ScenarioTime;
                }

                ended = null;
            }
            else if (move is
                {
                    From: ExerciseLifecycleStates.Live or ExerciseLifecycleStates.Paused,
                    To: ExerciseLifecycleStates.Completed,
                })
            {
                // Not a restore from the archive, which also makes it completed, long after the end.
                ended = change.WallClockTime;
            }
        }

        if (started is null && facts.FirstLiveAt is { } firstLive)
        {
            started = firstLive;
            scenarioStart = facts.StoredScenarioTime ?? firstLive;
        }

        return new ConductWindow(started, scenarioStart, ScenarioEnd(exerciseId, started, ended, now), NotStarted: false);
    }

    /// <summary>
    /// The scenario time at the end. The scenario clock is not stopped by the end, so it is wound back by the time since;
    /// <c>null</c> while the exercise runs, or when no clock is held for it (the last post is used then).
    /// </summary>
    private DateTimeOffset? ScenarioEnd(Guid exerciseId, DateTimeOffset? started, DateTimeOffset? ended, DateTimeOffset now)
    {
        if (started is null || ended is not { } end || _exerciseClock?.CurrentScenarioTime(exerciseId) is not { } clock)
        {
            return null;
        }

        return _exerciseClock.IsFrozen(exerciseId) || now < end ? clock : clock - (now - end);
    }

    private static LifecycleMove? ReadMove(string? payload)
    {
        if (string.IsNullOrEmpty(payload))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<LifecycleMove>(payload);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>The header's window: the run itself, widened to any post outside it; the posts' own span under a filter.</summary>
    private static (DateTimeOffset? Start, DateTimeOffset? End) HeaderWindow(
        List<PostRow> scoped, ConductWindow conduct, bool filtered)
    {
        DateTimeOffset? first = scoped.Count == 0 ? null : scoped.Min(post => post.CreatedScenarioTime);
        DateTimeOffset? last = scoped.Count == 0 ? null : scoped.Max(post => post.CreatedScenarioTime);
        if (filtered || conduct.ScenarioStart is not { } start)
        {
            return (first, last);
        }

        var from = first is { } early && early < start ? early : start;
        var ends = new[] { conduct.ScenarioEnd, last }.OfType<DateTimeOffset>().Where(end => end >= from).ToArray();
        return (from, ends.Length == 0 ? from : ends.Max());
    }

    /// <summary>One run of the exercise.</summary>
    /// <param name="Started">When it was started (server time); <c>null</c> when that was never recorded.</param>
    /// <param name="ScenarioStart">The scenario time it started at.</param>
    /// <param name="ScenarioEnd">The scenario time it ended at, when known.</param>
    /// <param name="NotStarted">Still in build or staged: everything in it is set-up.</param>
    private sealed record ConductWindow(
        DateTimeOffset? Started, DateTimeOffset? ScenarioStart, DateTimeOffset? ScenarioEnd, bool NotStarted)
    {
        /// <summary>Whether a post was made while the exercise was being prepared.</summary>
        public bool IsSetup(PostRow post) =>
            NotStarted || post.IsSetupContent || (Started is { } started && post.CreatedWallClock < started);
    }

    private sealed class LifecycleMove
    {
        [JsonPropertyName("from")]
        public string? From { get; init; }

        [JsonPropertyName("to")]
        public string? To { get; init; }
    }
}
