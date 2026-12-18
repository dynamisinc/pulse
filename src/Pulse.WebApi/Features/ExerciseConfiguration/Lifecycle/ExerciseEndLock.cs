namespace Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

using System.Collections.Generic;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

/// <summary>
/// Configuration for exercises whose End (EndEx) is turned off (#941): section <c>Lifecycle</c>, key
/// <c>EndLockedExerciseIds</c> — in App Service, the app setting <c>Lifecycle__EndLockedExerciseIds</c>.
/// </summary>
/// <remarks>
/// One comma-separated string of exercise ids rather than an array, so it is a single app setting that is easy to
/// set by hand and to thread through Bicep. Empty or missing (the default) locks nothing, so every environment that
/// does not set it behaves exactly as before.
/// </remarks>
public sealed class ExerciseEndLockOptions
{
    /// <summary>The configuration section.</summary>
    public const string SectionName = "Lifecycle";

    /// <summary>Comma-separated exercise ids whose End is turned off. Whitespace around each id is ignored.</summary>
    public string? EndLockedExerciseIds { get; set; }
}

/// <summary>
/// Which exercises have End turned off (#941). An exercise that has ended cannot be reopened (the COR-032 machine
/// only allows <c>completed → archived</c>), so a showcase exercise that must survive many runs is protected by
/// never offering, and never accepting, its End.
/// </summary>
/// <remarks>
/// <para>
/// Read once at start-up: changing the App Service setting restarts the app, so there is nothing to watch.
/// An entry that is not a GUID is logged and ignored rather than failing start-up — one typo must not take the API
/// down — and the start-up log names how many exercises are locked, so a mistyped setting is visible.
/// </para>
/// <para>
/// The lock is deliberately NOT an exercise column: nothing inside the app (a planner's settings page, a controller's
/// console) can switch it off, so a hands-on user cannot undo it.
/// </para>
/// </remarks>
public sealed partial class ExerciseEndLock
{
    private readonly HashSet<Guid> _locked;

    /// <summary>Builds the lock set from configuration.</summary>
    /// <param name="options">The bound <see cref="ExerciseEndLockOptions"/>.</param>
    /// <param name="logger">Logs ignored entries and the locked count.</param>
    public ExerciseEndLock(IOptions<ExerciseEndLockOptions> options, ILogger<ExerciseEndLock> logger)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(logger);

        _locked = Parse(options.Value.EndLockedExerciseIds, out var ignored);

        foreach (var entry in ignored)
        {
            LogIgnoredEntry(logger, entry);
        }

        if (_locked.Count > 0)
        {
            LogLockedCount(logger, _locked.Count);
        }
    }

    private ExerciseEndLock(HashSet<Guid> locked) => _locked = locked;

    /// <summary>A lock that locks nothing — the behaviour when the setting is absent.</summary>
    public static ExerciseEndLock None { get; } = new([]);

    /// <summary>The number of exercises whose End is off.</summary>
    public int Count => _locked.Count;

    /// <summary>Whether End is turned off for <paramref name="exerciseId"/>.</summary>
    /// <param name="exerciseId">A server-resolved exercise id.</param>
    /// <returns><c>true</c> when the exercise is listed.</returns>
    public bool IsLocked(Guid exerciseId) => exerciseId != Guid.Empty && _locked.Contains(exerciseId);

    /// <summary>
    /// Parses the comma-separated setting. Empty entries are skipped silently (a trailing comma is harmless); an entry
    /// that is not a GUID, or is the empty GUID, is returned in <paramref name="ignored"/>.
    /// </summary>
    /// <param name="raw">The raw setting value.</param>
    /// <param name="ignored">Entries that were not usable exercise ids.</param>
    /// <returns>The locked exercise ids.</returns>
    internal static HashSet<Guid> Parse(string? raw, out IReadOnlyList<string> ignored)
    {
        var locked = new HashSet<Guid>();
        var bad = new List<string>();

        foreach (var part in (raw ?? string.Empty).Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
        {
            if (Guid.TryParse(part, out var id) && id != Guid.Empty)
            {
                locked.Add(id);
            }
            else
            {
                bad.Add(part);
            }
        }

        ignored = bad;
        return locked;
    }

    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "Lifecycle:EndLockedExerciseIds has an entry that is not an exercise id and was ignored: '{Entry}'.")]
    private static partial void LogIgnoredEntry(ILogger logger, string entry);

    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "End (EndEx) is turned off for {Count} exercise(s) by Lifecycle:EndLockedExerciseIds.")]
    private static partial void LogLockedCount(ILogger logger, int count);
}
