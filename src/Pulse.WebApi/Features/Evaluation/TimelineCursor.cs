namespace Pulse.WebApi.Features.Evaluation;

using System.Buffers.Text;
using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text;

/// <summary>
/// One row's position in the timeline order (evaluation-timeline story 05): scenario time, then wall clock (null first),
/// then the row id, newest first.
/// </summary>
/// <param name="ScenarioUtcTicks">The scenario instant, as UTC ticks.</param>
/// <param name="WallUtcTicks">The wall-clock instant as UTC ticks, or <c>null</c> where the source has none.</param>
/// <param name="Id">The stable row id, <c>{kind}:{entityId}</c>.</param>
public sealed record TimelineKey(long ScenarioUtcTicks, long? WallUtcTicks, string Id);

/// <summary>
/// The timeline order and the opaque <c>before</c> / <c>nextBefore</c> cursor.
/// </summary>
/// <remarks>
/// <para>
/// <b>Order.</b> Newest first by <c>(scenarioTime, wallClockTime (null first), id)</c>: scenario descending; within one
/// scenario instant, rows WITHOUT a wall clock (takedowns, retractions, alerts) come first, treated as newest, then rows
/// with one, wall clock descending; the row id breaks every remaining tie by ordinal comparison, descending. Null first is
/// deliberate: during a clock freeze every new row shares one scenario instant, and a takedown, retraction or alert must
/// land on the newest page, or a newest-page poll never sees it and a taken-down original looks live. The comparison is
/// done in memory, never by SQL GUID ordering.
/// </para>
/// <para>
/// <b>Cursor (XC-001).</b> The cursor is the last returned row's key, base64url-encoded. It carries a position only:
/// it is applied as a bound over rows the central exercise filter already confined to the caller's exercise, so a cursor
/// taken from another exercise selects nothing but this exercise's rows after that position. It names no exercise, and
/// nothing in it is ever looked up.
/// </para>
/// </remarks>
public static class TimelineCursor
{
    private const string Version = "v1";
    private const char Separator = '|';
    private const string NoWall = "-";

    /// <summary>The largest encoded cursor accepted (a well-formed one is about 100 characters).</summary>
    public const int MaxEncodedLength = 256;

    /// <summary>The newest-first comparer over <see cref="TimelineKey"/>.</summary>
    public static IComparer<TimelineKey> NewestFirst { get; } = Comparer<TimelineKey>.Create(Compare);

    /// <summary>The newest-first comparer over a key's <c>(scenarioTime, wallClockTime)</c> position, ignoring the id.</summary>
    public static IComparer<TimelineKey> NewestPositionFirst { get; } = Comparer<TimelineKey>.Create(ComparePosition);

    /// <summary>Compares two keys in timeline order: negative when <paramref name="x"/> comes first (is newer).</summary>
    /// <param name="x">The first key.</param>
    /// <param name="y">The second key.</param>
    /// <returns>The order.</returns>
    public static int Compare(TimelineKey? x, TimelineKey? y)
    {
        if (ReferenceEquals(x, y))
        {
            return 0;
        }

        if (x is null)
        {
            return 1;
        }

        if (y is null)
        {
            return -1;
        }

        var position = ComparePosition(x, y);
        return position != 0 ? position : string.CompareOrdinal(y.Id, x.Id);
    }

    /// <summary>
    /// Compares two keys by <c>(scenarioTime, wallClockTime (null first))</c> only, newest first: the part of the order the
    /// source queries apply in SQL. Zero means the keys share a position, and only their ids order them.
    /// </summary>
    /// <param name="x">The first key.</param>
    /// <param name="y">The second key.</param>
    /// <returns>The order.</returns>
    public static int ComparePosition(TimelineKey? x, TimelineKey? y)
    {
        if (ReferenceEquals(x, y))
        {
            return 0;
        }

        if (x is null)
        {
            return 1;
        }

        if (y is null)
        {
            return -1;
        }

        var scenario = y.ScenarioUtcTicks.CompareTo(x.ScenarioUtcTicks);
        if (scenario != 0)
        {
            return scenario;
        }

        return (x.WallUtcTicks, y.WallUtcTicks) switch
        {
            ({ } a, { } b) => b.CompareTo(a),
            (null, not null) => -1,
            (not null, null) => 1,
            _ => 0,
        };
    }

    /// <summary>Encodes a key as an opaque cursor.</summary>
    /// <param name="key">The last returned row's key.</param>
    /// <returns>The cursor.</returns>
    public static string Encode(TimelineKey key)
    {
        ArgumentNullException.ThrowIfNull(key);
        var raw = string.Join(
            Separator,
            Version,
            key.ScenarioUtcTicks.ToString(CultureInfo.InvariantCulture),
            key.WallUtcTicks?.ToString(CultureInfo.InvariantCulture) ?? NoWall,
            key.Id);
        return Base64Url.EncodeToString(Encoding.UTF8.GetBytes(raw));
    }

    /// <summary>Decodes a cursor; any malformed value is refused (the endpoint answers 400).</summary>
    /// <param name="cursor">The client's <c>before</c> value.</param>
    /// <param name="key">The decoded key.</param>
    /// <returns>Whether the cursor is well formed.</returns>
    public static bool TryDecode(string? cursor, [NotNullWhen(true)] out TimelineKey? key)
    {
        key = null;
        if (string.IsNullOrEmpty(cursor) || cursor.Length > MaxEncodedLength)
        {
            return false;
        }

        string raw;
        try
        {
            raw = Encoding.UTF8.GetString(Base64Url.DecodeFromChars(cursor));
        }
        catch (FormatException)
        {
            return false;
        }

        var parts = raw.Split(Separator);
        if (parts.Length != 4 || !string.Equals(parts[0], Version, StringComparison.Ordinal))
        {
            return false;
        }

        if (!TryTicks(parts[1], out var scenario))
        {
            return false;
        }

        long? wall = null;
        if (!string.Equals(parts[2], NoWall, StringComparison.Ordinal))
        {
            if (!TryTicks(parts[2], out var wallTicks))
            {
                return false;
            }

            wall = wallTicks;
        }

        if (!IsRowId(parts[3]))
        {
            return false;
        }

        key = new TimelineKey(scenario, wall, parts[3]);
        return true;
    }

    /// <summary>The row id of an entity: <c>{kind}:{entityId}</c>, lower-case <c>D</c> GUID.</summary>
    /// <param name="kind">The row kind.</param>
    /// <param name="entityId">The source entity id.</param>
    /// <returns>The row id.</returns>
    public static string RowId(string kind, Guid entityId) =>
        string.Create(CultureInfo.InvariantCulture, $"{kind}:{entityId:D}");

    private static bool IsRowId(string id)
    {
        var colon = id.IndexOf(':', StringComparison.Ordinal);
        return colon > 0
            && TimelineVocabulary.Kinds.Contains(id[..colon])
            && Guid.TryParseExact(id[(colon + 1)..], "D", out _);
    }

    private static bool TryTicks(string text, out long ticks) =>
        long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out ticks)
        && ticks >= DateTimeOffset.MinValue.UtcTicks
        && ticks <= DateTimeOffset.MaxValue.UtcTicks;
}
