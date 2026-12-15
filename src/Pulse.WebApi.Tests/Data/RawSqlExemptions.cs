namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

/// <summary>
/// The ONE way production code may use raw SQL (product-owner decision 2026-12-15, weather story 03 cold review). It is
/// shared by the two source sweeps that ban raw SQL, <c>OrganizationScopeSweepTests</c> and
/// <c>ActiveEnrollmentSweepTests</c>, so both apply the same rule.
/// </summary>
/// <remarks>
/// <para>
/// <b>What counts as raw SQL.</b> Every EF Core 10 raw-SQL entry point: <c>FromSql</c>, <c>FromSqlRaw</c>,
/// <c>FromSqlInterpolated</c>, <c>SqlQuery</c>, <c>SqlQueryRaw</c>, <c>ExecuteSql</c>, <c>ExecuteSqlRaw</c>,
/// <c>ExecuteSqlInterpolated</c> (and their <c>Async</c> forms), outside a <c>//</c> comment, in hand-written production
/// source (migrations and build output are excluded, as they are for the sweeps).
/// </para>
/// <para>
/// <b>The rule.</b> A raw-SQL call is accepted only when ALL of these hold:
/// (1) it carries the marker <c>// raw-sql-exempt(&lt;Reason&gt;): &lt;justification&gt;</c> on its own line or in the unbroken
/// run of comment lines directly above it (the <c>org-scope-exempt</c> placement rule);
/// (2) <c>&lt;Reason&gt;</c> is in <see cref="Reasons"/>, a closed vocabulary;
/// (3) the justification is written prose (at least 20 characters), not just the reason code;
/// (4) the file's count of marked calls equals its entry in <see cref="Inventory"/>, so a new raw-SQL site is a visible,
/// deliberate edit to this file.
/// A marker that is not attached to a raw-SQL call fails too, so a marker cannot outlive its call. The existing
/// file carve-outs in the two sweeps (<c>Data/SqlApplicationLock.cs</c>, whose <c>sp_getapplock</c> reads no table) are
/// unchanged and sit outside this rule.
/// </para>
/// <para>
/// <b>The vocabulary.</b> <c>ExerciseFilteredComposable</c>: a composable <c>FromSql</c> over an <c>IExerciseScoped</c>
/// entity that selects only that entity's own table. EF wraps it as a subquery, so the central exercise and soft-delete
/// filter still applies, and every value is an interpolated parameter. <c>WeatherRawSqlFilterGuardTests</c> proves this
/// for each inventoried site with <c>ToQueryString()</c>; a new site under this reason needs the same guard.
/// </para>
/// </remarks>
internal static class RawSqlExemptions
{
    /// <summary>The closed vocabulary of reasons a raw-SQL call may be exempted for.</summary>
    public static readonly IReadOnlyDictionary<string, string> Reasons = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["ExerciseFilteredComposable"] =
            "a composable FromSql over an IExerciseScoped entity's own table: EF wraps it as a subquery, so the central "
            + "exercise + soft-delete filter applies, and every value is a parameter (pinned by a ToQueryString guard).",
    };

    /// <summary>
    /// The pinned inventory: marked raw-SQL calls per file (repository-relative, forward slashes). Bump a count only
    /// together with the reasoned marker at the new call site.
    /// </summary>
    public static readonly IReadOnlyDictionary<string, int> Inventory = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase)
    {
        // weather-source/03 (#754): products in force, superseders of loaded products, the zone's forecasts. EF Core 10 has
        // no LINQ JSON_VALUE over the opaque PayloadJson column; WeatherRawSqlFilterGuardTests pins the filter.
        ["src/Pulse.WebApi/Features/Weather/Read/WeatherCandidateQueries.cs"] = 3,
    };

    /// <summary>Every EF Core 10 raw-SQL entry point.</summary>
    public static readonly Regex RawSqlCall = new(
        @"\b(?:FromSql(?:Raw|Interpolated)?|SqlQuery(?:Raw)?|ExecuteSql(?:Raw|Interpolated)?(?:Async)?)\b",
        RegexOptions.CultureInvariant);

    private static readonly Regex Marker = new(
        @"//.*\braw-sql-exempt\(\s*(?<reason>\w+)\s*\)\s*:\s*(?<justification>\S.*)$",
        RegexOptions.CultureInvariant);

    private static readonly Regex CommentOnlyLine = new(@"^\s*//", RegexOptions.CultureInvariant);

    /// <summary>
    /// Checks <paramref name="files"/> against the rule and returns every violation (empty when clean). Files for which
    /// <paramref name="isCarvedOut"/> is true are skipped (the sweeps' existing carve-outs).
    /// </summary>
    /// <param name="files">The production source files (repository-relative path, lines).</param>
    /// <param name="isCarvedOut">The calling sweep's existing file carve-outs.</param>
    /// <param name="inventory">The pinned inventory (defaults to <see cref="Inventory"/>).</param>
    /// <returns>The violations.</returns>
    public static List<string> Violations(
        IEnumerable<(string RelativePath, string[] Lines)> files,
        Func<string, bool> isCarvedOut,
        IReadOnlyDictionary<string, int>? inventory = null)
    {
        ArgumentNullException.ThrowIfNull(files);
        ArgumentNullException.ThrowIfNull(isCarvedOut);
        inventory ??= Inventory;

        var violations = new List<string>();
        var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var (relativePath, lines) in files)
        {
            var path = relativePath.Replace('\\', '/');
            if (isCarvedOut(path))
            {
                continue;
            }

            for (var i = 0; i < lines.Length; i++)
            {
                if (Marker.IsMatch(lines[i]) && !IsAttachedToACall(lines, i))
                {
                    violations.Add($"{path}:{i + 1}: a raw-sql-exempt marker with no raw-SQL call on its line or its statement");
                }

                if (!RawSqlCall.IsMatch(StripLineComment(lines[i])))
                {
                    continue;
                }

                var (reason, justification) = FindMarker(lines, i);
                if (reason is null)
                {
                    violations.Add($"{path}:{i + 1}: raw SQL with no `// raw-sql-exempt(<Reason>): <why>` marker");
                }
                else if (!Reasons.ContainsKey(reason))
                {
                    violations.Add($"{path}:{i + 1}: raw-sql-exempt({reason}) is not in the vocabulary [{string.Join(", ", Reasons.Keys)}]");
                }
                else if ((justification?.Trim().Length ?? 0) < 20)
                {
                    violations.Add($"{path}:{i + 1}: raw-sql-exempt({reason}) carries no written justification");
                }
                else
                {
                    counts[path] = counts.GetValueOrDefault(path) + 1;
                }
            }
        }

        foreach (var path in counts.Keys.Union(inventory.Keys, StringComparer.OrdinalIgnoreCase).Order(StringComparer.Ordinal))
        {
            var actual = counts.GetValueOrDefault(path);
            var pinned = inventory.GetValueOrDefault(path);
            if (actual != pinned)
            {
                violations.Add($"{path}: {actual} marked raw-SQL call(s), but the pinned inventory says {pinned}");
            }
        }

        return violations;
    }

    /// <summary>The marker on the call's line or in the unbroken comment run directly above it.</summary>
    private static (string? Reason, string? Justification) FindMarker(string[] lines, int line)
    {
        for (var i = line; i >= 0; i--)
        {
            if (i != line && !CommentOnlyLine.IsMatch(lines[i]))
            {
                break;
            }

            var match = Marker.Match(lines[i]);
            if (match.Success)
            {
                return (match.Groups["reason"].Value, match.Groups["justification"].Value);
            }
        }

        return (null, null);
    }

    /// <summary>Whether the marker's own line, or the first non-comment line after its comment run, holds a raw-SQL call.</summary>
    private static bool IsAttachedToACall(string[] lines, int markerLine)
    {
        if (RawSqlCall.IsMatch(StripLineComment(lines[markerLine])))
        {
            return true;
        }

        for (var i = markerLine + 1; i < lines.Length; i++)
        {
            if (!CommentOnlyLine.IsMatch(lines[i]))
            {
                return RawSqlCall.IsMatch(StripLineComment(lines[i]));
            }
        }

        return false;
    }

    private static string StripLineComment(string line)
    {
        var index = line.IndexOf("//", StringComparison.Ordinal);
        return index >= 0 ? line[..index] : line;
    }
}
