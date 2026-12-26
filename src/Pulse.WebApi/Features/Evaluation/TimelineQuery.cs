namespace Pulse.WebApi.Features.Evaluation;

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

    /// <summary>Whether a row of <paramref name="channel"/> passes the channel filter.</summary>
    /// <param name="channel">A wire channel.</param>
    /// <returns><c>true</c> when no channel is selected or the channel is.</returns>
    public bool AdmitsChannel(string channel) => Channels.Count == 0 || Channels.Contains(channel);

    /// <summary>Whether a row of the wire <paramref name="origin"/> passes the origin and noise filters.</summary>
    /// <param name="origin">A wire origin.</param>
    /// <returns>The verdict.</returns>
    public bool AdmitsOrigin(string origin) =>
        (IncludeNoise || !string.Equals(origin, TimelineVocabulary.OriginNoise, StringComparison.Ordinal))
        && (Origins.Count == 0 || Origins.Contains(origin));

    /// <summary>Parses and validates the request's query string.</summary>
    /// <param name="query">The query string.</param>
    /// <param name="parsed">The parsed query, when valid.</param>
    /// <param name="error">A readable reason, when invalid.</param>
    /// <returns>Whether the query is valid.</returns>
    public static bool TryParse(IQueryCollection query, out TimelineQuery? parsed, out string? error)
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

        if (!DateTimeOffset.TryParse(
                text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AllowWhiteSpaces, out var value))
        {
            error = $"{name} must be an ISO 8601 date and time.";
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
