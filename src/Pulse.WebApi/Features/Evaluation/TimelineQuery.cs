namespace Pulse.WebApi.Features.Evaluation;

using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Primitives;

/// <summary>
/// The parsed query of <c>GET /api/evaluation/timeline</c> (evaluation-timeline story 05). Built only by
/// <see cref="TryParse"/>, which refuses every malformed or unknown value (the endpoint answers 400).
/// </summary>
/// <remarks>
/// It carries no exercise: the scope comes only from <c>IExerciseContext</c> (XC-001). An <c>exerciseId</c> (or any other
/// parameter this type does not name) is never read.
/// </remarks>
public sealed class TimelineQuery
{
    /// <summary>The page size when <c>limit</c> is absent.</summary>
    public const int DefaultLimit = 200;

    /// <summary>The largest accepted <c>limit</c>.</summary>
    public const int MaxLimit = 500;

    /// <summary>The longest accepted <c>q</c>.</summary>
    public const int MaxSearchLength = 100;

    /// <summary>
    /// The accepted ISO 8601 shapes for <c>from</c> / <c>to</c>: date, <c>T</c>, time to the minute or second with an optional
    /// fraction, then <c>Z</c>, an offset, or nothing (read as UTC). Covers the frontend's <c>toISOString()</c> and the
    /// round-trip <c>"O"</c> form.
    /// </summary>
    private static readonly string[] InstantFormats =
    [
        "yyyy-MM-dd'T'HH:mm:ss.FFFFFFFK",
        "yyyy-MM-dd'T'HH:mmK",
    ];

    private TimelineQuery()
    {
    }

    /// <summary>The position to read before (exclusive), or <c>null</c> for the newest page.</summary>
    public TimelineKey? Before { get; private init; }

    /// <summary>The page size, 1..<see cref="MaxLimit"/>.</summary>
    public int Limit { get; private init; } = DefaultLimit;

    /// <summary>The inclusive lower scenario-time bound, or <c>null</c>.</summary>
    public DateTimeOffset? From { get; private init; }

    /// <summary>The inclusive upper scenario-time bound, or <c>null</c>.</summary>
    public DateTimeOffset? To { get; private init; }

    /// <summary>The selected channels; empty means all.</summary>
    public IReadOnlySet<string> Channels { get; private init; } = new HashSet<string>(StringComparer.Ordinal);

    /// <summary>The selected origins; empty means all.</summary>
    public IReadOnlySet<string> Origins { get; private init; } = new HashSet<string>(StringComparer.Ordinal);

    /// <summary>Whether white-noise posts (and their takedowns) and background content items are listed.</summary>
    public bool IncludeNoise { get; private init; }

    /// <summary>The trimmed search text, or <c>null</c>.</summary>
    public string? Search { get; private init; }

    /// <summary>The newest page with every default.</summary>
    public static TimelineQuery Default { get; } = new();

    /// <summary>Parses and validates the request's query string.</summary>
    /// <param name="query">The query string.</param>
    /// <param name="parsed">The parsed query, when valid.</param>
    /// <param name="error">A readable reason, when invalid.</param>
    /// <returns>Whether the query is valid.</returns>
    public static bool TryParse(
        IQueryCollection query, [NotNullWhen(true)] out TimelineQuery? parsed, out string? error)
    {
        ArgumentNullException.ThrowIfNull(query);
        parsed = null;

        if (!TrySingle(query, "before", out var beforeText, out error)
            || !TrySingle(query, "limit", out var limitText, out error)
            || !TrySingle(query, "from", out var fromText, out error)
            || !TrySingle(query, "to", out var toText, out error)
            || !TrySingle(query, "includeNoise", out var noiseText, out error)
            || !TrySingle(query, "q", out var searchText, out error))
        {
            return false;
        }

        TimelineKey? before = null;
        if (beforeText is not null && !TimelineCursor.TryDecode(beforeText, out before))
        {
            error = "before is not a cursor this endpoint issued.";
            return false;
        }

        var limit = DefaultLimit;
        if (limitText is not null
            && (!int.TryParse(limitText, NumberStyles.None, CultureInfo.InvariantCulture, out limit) || limit < 1 || limit > MaxLimit))
        {
            error = $"limit must be a whole number from 1 to {MaxLimit}.";
            return false;
        }

        if (!TryInstant(fromText, "from", out var from, out error) || !TryInstant(toText, "to", out var to, out error))
        {
            return false;
        }

        if (from is { } lower && to is { } upper && lower > upper)
        {
            error = "from must not be later than to.";
            return false;
        }

        var includeNoise = false;
        if (noiseText is not null && !bool.TryParse(noiseText, out includeNoise))
        {
            error = "includeNoise must be true or false.";
            return false;
        }

        string? search = null;
        if (searchText is not null)
        {
            if (searchText.Length > MaxSearchLength)
            {
                error = $"q must be at most {MaxSearchLength} characters.";
                return false;
            }

            search = string.IsNullOrWhiteSpace(searchText) ? null : searchText.Trim();
        }

        if (!TrySet(query["channel"], TimelineVocabulary.Channels, "channel", out var channels, out error)
            || !TrySet(query["origin"], TimelineVocabulary.Origins, "origin", out var origins, out error))
        {
            return false;
        }

        parsed = new TimelineQuery
        {
            Before = before,
            Limit = limit,
            From = from,
            To = to,
            Channels = channels,
            Origins = origins,
            IncludeNoise = includeNoise,
            Search = search,
        };
        return true;
    }

    private static bool TrySingle(IQueryCollection query, string name, out string? value, out string? error)
    {
        value = null;
        error = null;
        if (!query.TryGetValue(name, out var values) || values.Count == 0)
        {
            return true;
        }

        if (values.Count > 1)
        {
            error = $"{name} may be given once.";
            return false;
        }

        value = values[0];
        if (string.IsNullOrEmpty(value) && !string.Equals(name, "q", StringComparison.Ordinal))
        {
            error = $"{name} must not be empty.";
            return false;
        }

        return true;
    }

    private static bool TryInstant(string? text, string name, out DateTimeOffset? instant, out string? error)
    {
        instant = null;
        error = null;
        if (text is null)
        {
            return true;
        }

        if (!DateTimeOffset.TryParseExact(
                text, InstantFormats, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var value))
        {
            error = $"{name} must be an ISO 8601 date and time, such as 2033-09-04T13:00:00Z.";
            return false;
        }

        instant = value;
        return true;
    }

    private static bool TrySet(
        StringValues values, IReadOnlySet<string> vocabulary, string name, out IReadOnlySet<string> set, out string? error)
    {
        var parsed = new HashSet<string>(StringComparer.Ordinal);
        set = parsed;
        error = null;
        // Repeatable (channel=news&channel=press); each value must be one word of the vocabulary, exactly.
        foreach (var value in values)
        {
            if (value is null || !vocabulary.Contains(value))
            {
                error = $"{name} must be one of: {string.Join(", ", vocabulary.Order(StringComparer.Ordinal))}.";
                return false;
            }

            parsed.Add(value);
        }

        return true;
    }
}
