namespace Pulse.WebApi.Features.Exports;

using System.Collections.Generic;
using System.Globalization;
using System.Linq;

/// <summary>
/// The report's filters (demo-feedback stories 30 and 31, DF-44/DF-45): which sources are listed and an inclusive
/// scenario-time window in the exercise zone. The sources narrow only the post record (DF-44); the window scopes the
/// whole report (DF-45), so the service tests every section's posts with <see cref="InWindow"/>.
/// </summary>
/// <remarks>
/// The window is compared against each post's scenario time as the report prints it: converted to the exercise zone
/// and truncated to the minute. So <c>to = 10:00</c> keeps a post at 10:00:59, and a daylight-saving gap or fold never
/// moves a boundary.
/// </remarks>
public sealed class ExerciseReportFilter
{
    /// <summary>The query and wire format of <see cref="From"/> and <see cref="To"/>.</summary>
    public const string TimeFormat = "yyyy-MM-dd HH:mm";

    /// <summary>The wire name of the participant source.</summary>
    public const string ParticipantSource = "participant";

    /// <summary>The wire name of the controller source (posts staff made as a persona, #1115).</summary>
    public const string ControllerSource = "controller";

    /// <summary>The wire name of the scripted source (inject posts).</summary>
    public const string ScriptedSource = "scripted";

    /// <summary>The wire name of the engine source.</summary>
    public const string EngineSource = "engine";

    /// <summary>The wire name of the background-noise source.</summary>
    public const string NoiseSource = "noise";

    /// <summary>The sources in canonical order, each with the chart series it selects.</summary>
    private static readonly (string Name, ReportSeries Series)[] Canonical =
    [
        (ParticipantSource, ReportSeries.Participant),
        (ControllerSource, ReportSeries.Controller),
        (ScriptedSource, ReportSeries.Scripted),
        (EngineSource, ReportSeries.Engine),
        (NoiseSource, ReportSeries.Noise),
    ];

    private readonly HashSet<ReportSeries> _series;

    private ExerciseReportFilter(HashSet<ReportSeries> series, DateTime? from, DateTime? to)
    {
        _series = series;
        From = from;
        To = to;
        Sources = Canonical.Where(entry => series.Contains(entry.Series)).Select(entry => entry.Name).ToArray();
    }

    /// <summary>The default filter: every source but noise (DF-41), no window.</summary>
    public static ExerciseReportFilter Default { get; } =
        new([ReportSeries.Participant, ReportSeries.Controller, ReportSeries.Scripted, ReportSeries.Engine], null, null);

    /// <summary>The applied sources, in canonical order (<c>participant, scripted, engine, noise</c>).</summary>
    public IReadOnlyList<string> Sources { get; }

    /// <summary>The inclusive window start, an exercise-zone wall time to the minute; <c>null</c> when open.</summary>
    public DateTime? From { get; }

    /// <summary>The inclusive window end, an exercise-zone wall time to the minute; <c>null</c> when open.</summary>
    public DateTime? To { get; }

    /// <summary>Whether noise posts are listed.</summary>
    public bool IncludesNoise => _series.Contains(ReportSeries.Noise);

    /// <summary>Whether a window bound is set (either end); without one, <see cref="InWindow"/> admits every post.</summary>
    public bool HasWindow => From is not null || To is not null;

    /// <summary>
    /// Parses the query parameters. A missing <paramref name="sources"/> means the default sources;
    /// <paramref name="includeNoise"/> <c>true</c> adds <c>noise</c> to whatever the sources are (the story 29 alias).
    /// </summary>
    /// <param name="sources">The comma list of sources, or <c>null</c> when absent.</param>
    /// <param name="includeNoise">The story 29 noise toggle.</param>
    /// <param name="from">The window start, <see cref="TimeFormat"/>; <c>null</c> or empty when open.</param>
    /// <param name="to">The window end, <see cref="TimeFormat"/>; <c>null</c> or empty when open.</param>
    /// <param name="filter">The parsed filter, when valid.</param>
    /// <param name="error">A readable reason, when invalid.</param>
    /// <returns><c>true</c> when the parameters are valid.</returns>
    public static bool TryParse(
        string? sources,
        bool? includeNoise,
        string? from,
        string? to,
        out ExerciseReportFilter filter,
        out string? error)
    {
        filter = Default;
        error = null;

        HashSet<ReportSeries> series;
        if (sources is null)
        {
            series = [ReportSeries.Participant, ReportSeries.Controller, ReportSeries.Scripted, ReportSeries.Engine];
        }
        else
        {
            series = [];
            var names = sources.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
            foreach (var name in names)
            {
                var match = Canonical.FirstOrDefault(entry => string.Equals(entry.Name, name, StringComparison.OrdinalIgnoreCase));
                if (match.Name is null)
                {
                    error = $"\"{name}\" is not a report source. Use participant, controller, scripted, engine or noise.";
                    return false;
                }

                series.Add(match.Series);
            }

            if (series.Count == 0)
            {
                error = "Choose at least one source: participant, controller, scripted, engine or noise.";
                return false;
            }
        }

        if (includeNoise == true)
        {
            series.Add(ReportSeries.Noise);
        }

        if (!TryParseTime(from, "from", out var fromTime, out error) || !TryParseTime(to, "to", out var toTime, out error))
        {
            return false;
        }

        if (fromTime is { } start && toTime is { } end && start > end)
        {
            error = $"The window starts at {Format(start)}, after it ends at {Format(end)}. Swap the two times.";
            return false;
        }

        filter = new ExerciseReportFilter(series, fromTime, toTime);
        return true;
    }

    /// <summary>Formats a window bound as <see cref="TimeFormat"/>.</summary>
    /// <param name="value">The bound, or <c>null</c>.</param>
    /// <returns>The formatted bound, or <c>null</c>.</returns>
    public static string? Format(DateTime? value) =>
        value?.ToString(TimeFormat, CultureInfo.InvariantCulture);

    /// <summary>Whether a post is in the record: its source is selected and its printed minute is inside the window.</summary>
    /// <param name="origin">The stored <c>Post.Origin</c>.</param>
    /// <param name="scenarioTime">The post's scenario instant.</param>
    /// <param name="zone">The exercise zone.</param>
    /// <returns><c>true</c> when the post is listed.</returns>
    public bool Matches(string? origin, DateTimeOffset scenarioTime, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(zone);
        return _series.Contains(ExerciseReportBuilder.Series(origin)) && InWindow(scenarioTime, zone);
    }

    /// <summary>
    /// Whether a scenario instant's printed minute (exercise zone, truncated to the minute) is inside the window, both
    /// ends inclusive; always <c>true</c> without a window. Time only: the sources play no part (DF-45).
    /// </summary>
    /// <param name="scenarioTime">The scenario instant.</param>
    /// <param name="zone">The exercise zone.</param>
    /// <returns><c>true</c> when the instant is in the window.</returns>
    public bool InWindow(DateTimeOffset scenarioTime, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(zone);

        if (!HasWindow)
        {
            return true;
        }

        var local = TimeZoneInfo.ConvertTime(scenarioTime, zone).DateTime;
        var minute = new DateTime(local.Ticks - (local.Ticks % TimeSpan.TicksPerMinute), DateTimeKind.Unspecified);
        return (From is not { } start || minute >= start) && (To is not { } end || minute <= end);
    }

    /// <summary>
    /// The window as instants, so SQL can do the narrowing: <c>From</c> inclusive, <c>Before</c> exclusive (the end of
    /// the <see cref="To"/> minute); <c>null</c> where the window is open. Around a clock change it is up to an hour
    /// wider than <see cref="InWindow"/>, never narrower, so a caller still tests what it read.
    /// </summary>
    /// <param name="zone">The exercise zone.</param>
    /// <returns>The bounds.</returns>
    public (DateTimeOffset? From, DateTimeOffset? Before) InstantBounds(TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(zone);
        return (
            From is { } start ? Instant(start, Offsets(start, zone).Max()) : null,
            To is { } end ? Instant(end, Offsets(end, zone).Min()).AddClamped(TimeSpan.FromMinutes(1)) : null);
    }

    /// <summary>The offsets a wall time can stand for: two where the clocks go back over it or skip it.</summary>
    private static TimeSpan[] Offsets(DateTime local, TimeZoneInfo zone)
    {
        if (zone.IsAmbiguousTime(local))
        {
            return zone.GetAmbiguousTimeOffsets(local);
        }

        return zone.IsInvalidTime(local)
            ? [zone.GetUtcOffset(local.AddDays(-1)), zone.GetUtcOffset(local.AddDays(1))]
            : [zone.GetUtcOffset(local)];
    }

    private static DateTimeOffset Instant(DateTime local, TimeSpan offset) =>
        new(Math.Clamp(local.Ticks - offset.Ticks, DateTime.MinValue.Ticks, DateTime.MaxValue.Ticks), TimeSpan.Zero);

    private static bool TryParseTime(string? value, string name, out DateTime? time, out string? error)
    {
        time = null;
        error = null;
        if (string.IsNullOrEmpty(value))
        {
            return true;
        }

        if (!DateTime.TryParseExact(value, TimeFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed))
        {
            error = $"\"{value}\" is not a valid {name} time. Use yyyy-MM-dd HH:mm, in the exercise's time zone.";
            return false;
        }

        time = DateTime.SpecifyKind(parsed, DateTimeKind.Unspecified);
        return true;
    }
}

/// <summary>Instant arithmetic that stops at the end of time instead of throwing (scenario times are client-supplied).</summary>
internal static class ClampedInstant
{
    /// <summary>Adds <paramref name="span"/> (not negative), stopping at <see cref="DateTimeOffset.MaxValue"/>.</summary>
    /// <param name="instant">The instant.</param>
    /// <param name="span">What to add.</param>
    /// <returns>The later instant.</returns>
    public static DateTimeOffset AddClamped(this DateTimeOffset instant, TimeSpan span) =>
        instant <= DateTimeOffset.MaxValue - span ? instant + span : DateTimeOffset.MaxValue;
}

/// <summary>
/// The size limits of the report and the post export. Not registered by default (the service uses <see cref="Default"/>); a test host registers
/// lower values so the limits are exercised without inserting thousands of rows.
/// </summary>
public sealed class ExerciseReportLimits
{
    /// <summary>The production limits: 5,000 listed posts, 50,000 posts read.</summary>
    public static ExerciseReportLimits Default { get; } = new();

    /// <summary>The most posts the record lists; above it the record is withheld.</summary>
    public int MaxListedPosts { get; init; } = ExerciseReportService.MaxListedPosts;

    /// <summary>
    /// The most posts one request reads: those in its time window, or in the whole exercise without one. Above it the
    /// request is refused with 413.
    /// </summary>
    public int MaxExercisePosts { get; init; } = ExerciseReportService.MaxExercisePosts;

    /// <summary>Post ids per batched engagement or media read (at least 1).</summary>
    public int IdChunk { get; init; } = ExerciseReportService.IdChunk;
}
