namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Xunit;

/// <summary>
/// The ONE way production code may use raw SQL (product-owner decision 2026-12-15, weather story 03 cold review), shared
/// by the two sweeps that ban it, <c>OrganizationScopeSweepTests</c> and <c>ActiveEnrollmentSweepTests</c>.
/// </summary>
/// <remarks>
/// <para>
/// <b>What is swept.</b> Hand-written production source, lexed by <see cref="CSharpSourceLexer"/> so string literals and
/// comments are never mistaken for code and a marker counts only in a real <c>//</c> comment. <c>Migrations/</c> and build
/// output are excluded BY DESIGN, so <c>migrationBuilder.Sql</c> is not swept. (1) These raw-SQL entry points
/// (<see cref="RawSqlCall"/>): <c>FromSql</c>, <c>FromSqlRaw</c>, <c>FromSqlInterpolated</c>, <c>SqlQuery</c>,
/// <c>SqlQueryRaw</c>, <c>ExecuteSql</c>, <c>ExecuteSqlRaw</c>, <c>ExecuteSqlInterpolated</c> (and the <c>Async</c> forms
/// of the <c>ExecuteSql*</c> calls), and the model-level <c>ToSqlQuery</c> and <c>ToFunction</c>; counted per call (two on
/// one line are two). (<c>HasDefiningQuery</c> does not exist in EF Core 10.) (2) Raw ADO.NET (<see cref="RawAdoNet"/>):
/// <c>GetDbConnection</c>, <c>CreateCommand</c>, <c>DbCommand</c>, <c>SqlCommand</c>, <c>IDbCommand</c>,
/// <c>SqlBulkCopy</c>, <c>new SqlConnection</c> / <c>SqlConnection x = new(</c>, <c>ExecuteReader</c> /
/// <c>ExecuteNonQuery</c> / <c>ExecuteScalar</c>, and Dapper-style <c>Query*</c> / <c>Execute*</c> on a receiver named like
/// a connection. Raw ADO.NET has NO exemption.
/// </para>
/// <para>
/// <b>The rule.</b> A raw-SQL call is accepted only when: it claims a marker
/// <c>// raw-sql-exempt(&lt;Reason&gt;): &lt;justification of 20+ characters&gt;</c> placed on the call's line, on the
/// statement's lines above the call, or in the unbroken comment lines directly above the statement (one marker covers one
/// call); the reason is in <see cref="Reasons"/>; the reason's automatic check below passes; and the count of accepted
/// calls per (exact repository-relative path, reason) equals <see cref="Inventory"/>. A marker that no call claims fails.
/// There is no file carve-out.
/// </para>
/// <para>
/// <b>The reasons and what each enforces automatically.</b>
/// <c>ExerciseFilteredComposable</c>: the call is <c>FromSql</c> or <c>FromSqlInterpolated</c> (parameterized, composable);
/// its receiver is <c>root.&lt;DbSet property&gt;</c> or <c>root.Set&lt;T&gt;()</c> whose entity implements
/// <c>IExerciseScoped</c> (resolved from <see cref="PulseDbContext"/>'s DbSet properties), and <c>root</c> is declared as
/// <c>PulseDbContext</c> (field or parameter) in the same file; the FILE contains no <c>IgnoreQueryFilters</c> in code at
/// all; and the inventory entry names a guard class whose source uses the production class (<c>File.</c> with the file's
/// name) and whose listed methods exist as xUnit facts.
/// <c>NoTableAccess</c>: the call is <c>SqlQuery*</c> or <c>ExecuteSql*</c>; the SQL argument is ONE string literal (no
/// concatenation, no variable; holes only in the parameterized forms); the text contains no <c>--</c> or <c>/*</c>; and,
/// after normalising, EVERY <c>;</c>-separated statement fully matches an ALLOWLIST of statement shapes
/// (<see cref="LockStatementShapes"/>: <c>DECLARE @x int</c>, <c>EXEC [@x =] sp_getapplock|sp_releaseapplock @Name = value, ...</c>
/// with values a parameter, a quoted word or an integer, and <c>SELECT @x AS [Value]</c>), at least one being the lock call.
/// </para>
/// <para>
/// <b>Known limit.</b> A source sweep cannot see a method invoked by a string-built name or through reflection; review must.
/// </para>
/// </remarks>
internal static class RawSqlExemptions
{
    /// <summary>The composable-over-an-exercise-scoped-set reason.</summary>
    public const string ExerciseFilteredComposable = "ExerciseFilteredComposable";

    /// <summary>The application-lock-only reason.</summary>
    public const string NoTableAccess = "NoTableAccess";

    /// <summary>The closed vocabulary of reasons.</summary>
    public static readonly IReadOnlyDictionary<string, string> Reasons = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        [ExerciseFilteredComposable] =
            "a composable FromSql/FromSqlInterpolated over an IExerciseScoped DbSet: EF wraps it as a subquery, so the central "
            + "exercise + soft-delete filter applies, and every value is a parameter (pinned by named ToQueryString guards).",
        [NoTableAccess] =
            "one literal SQL text that only takes or releases an application lock (sp_getapplock / sp_releaseapplock): it "
            + "reads and writes no table, so there is no row to scope.",
    };

    /// <summary>
    /// The pinned inventory: accepted raw-SQL calls per exact repository-relative path and reason, with the guard tests
    /// (<c>Namespace.Type.Method</c>) that keep an <c>ExerciseFilteredComposable</c> justification true.
    /// </summary>
    public static readonly IReadOnlyList<RawSqlInventoryEntry> Inventory =
    [
        // weather-source/03 (#754): products in force, superseders of loaded products, the zone's forecasts. EF Core 10 has no
        // LINQ JSON_VALUE over the opaque PayloadJson column.
        new(
            "src/Pulse.WebApi/Features/Weather/Read/WeatherCandidateQueries.cs",
            ExerciseFilteredComposable,
            3,
            "Pulse.WebApi.Tests.Features.Weather.Read.WeatherRawSqlFilterGuardTests",
            [
                "TheProductsInForceQuery_KeepsTheCentralFilter_AndParameterizesNow",
                "TheSupersedersQuery_KeepsTheCentralFilter_AndParameterizesThePermalinks",
                "TheZoneForecastsQuery_KeepsTheCentralFilter_AndParameterizesTheZone",
            ]),

        // The transaction-owned application lock (sp_getapplock), formerly a whole-file carve-out in both sweeps.
        new("src/Pulse.WebApi/Data/SqlApplicationLock.cs", NoTableAccess, 1, null, []),
    ];

    /// <summary>Every EF Core 10 raw-SQL entry point.</summary>
    public static readonly Regex RawSqlCall = new(
        @"\b(?<method>FromSql(?:Raw|Interpolated)?|SqlQuery(?:Raw)?|ExecuteSql(?:Raw|Interpolated)?(?:Async)?|ToSqlQuery|ToFunction)\b",
        RegexOptions.CultureInvariant);

    /// <summary>Raw ADO.NET and Dapper-style access: never exempt.</summary>
    public static readonly Regex RawAdoNet = new(
        @"\bGetDbConnection\b|\bCreateCommand\b|\b(?:Db|Sql|IDb)Command\b|\bSqlBulkCopy\b|\bnew\s+SqlConnection\b|\bSqlConnection\s*\("
        + @"|\bSqlConnection\s+\w+\s*=\s*new\s*\("
        + @"|\b(?:ExecuteReader|ExecuteNonQuery|ExecuteScalar)(?:Async)?\b"
        + @"|\b(?i:\w*conn\w*)\s*\.\s*(?:Query|Execute)\w*\s*(?:<[^<>()]*>)?\s*\(",
        RegexOptions.CultureInvariant);

    private static readonly Regex Marker = new(
        @"^//.*\braw-sql-exempt\(\s*(?<reason>\w+)\s*\)\s*:\s*(?<justification>\S.*)$",
        RegexOptions.CultureInvariant);

    private static readonly Regex Receiver = new(
        @"\b(?<root>\w+)\s*\.\s*(?:Set\s*<\s*(?<type>[\w.]+)\s*>\s*\(\s*\)|(?<set>\w+))\s*\.\s*$",
        RegexOptions.CultureInvariant);

    private static readonly Regex ContextDeclaration = new(
        @"\b(?:[\w.]+\.)?PulseDbContext\s+(?<name>\w+)\b", RegexOptions.CultureInvariant);

    /// <summary>
    /// The CLOSED allowlist of <c>NoTableAccess</c> statement shapes, matched against each normalised statement (holes as
    /// <c>@p</c>, whitespace collapsed, spaces around <c>=</c> and <c>,</c> normalised). Values are a hole, a simple quoted
    /// word or an integer; nothing else.
    /// </summary>
    private static readonly Regex[] LockStatementShapes =
    [
        new(@"\ADECLARE @\w+ int\z", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase),
        new(
            @"\AEXEC(?:UTE)? (?:@\w+ = )?sp_(?:get|release)applock @\w+ = (?:@p|'[A-Za-z]+'|-?\d+)(?:, @\w+ = (?:@p|'[A-Za-z]+'|-?\d+))*\z",
            RegexOptions.CultureInvariant | RegexOptions.IgnoreCase),
        new(@"\ASELECT @\w+ AS \[Value\]\z", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase),
    ];

    private static readonly Regex LockCall = new(@"\AEXEC(?:UTE)? ", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);

    private static readonly HashSet<string> NoTableAccessMethods = new(StringComparer.Ordinal)
    {
        "SqlQuery", "SqlQueryRaw", "ExecuteSql", "ExecuteSqlAsync", "ExecuteSqlRaw", "ExecuteSqlRawAsync",
        "ExecuteSqlInterpolated", "ExecuteSqlInterpolatedAsync",
    };

    private static readonly Lazy<(HashSet<string> ScopedSets, HashSet<string> ScopedTypes)> Scoped = new(() =>
    {
        var sets = typeof(PulseDbContext).GetProperties()
            .Where(p => p.PropertyType.IsGenericType && p.PropertyType.GetGenericTypeDefinition() == typeof(DbSet<>))
            .Select(p => (p.Name, Entity: p.PropertyType.GetGenericArguments()[0]))
            .Where(p => typeof(IExerciseScoped).IsAssignableFrom(p.Entity))
            .ToList();
        return (sets.Select(p => p.Name).ToHashSet(StringComparer.Ordinal), sets.Select(p => p.Entity.Name).ToHashSet(StringComparer.Ordinal));
    });

    /// <summary>Checks <paramref name="files"/> against the rule; returns every violation (empty when clean).</summary>
    /// <param name="files">The production source files (repository-relative path, lines).</param>
    /// <param name="inventory">The pinned inventory (defaults to <see cref="Inventory"/>).</param>
    /// <returns>The violations.</returns>
    public static List<string> Violations(
        IEnumerable<(string RelativePath, string[] Lines)> files, IReadOnlyList<RawSqlInventoryEntry>? inventory = null)
    {
        ArgumentNullException.ThrowIfNull(files);
        inventory ??= Inventory;

        var violations = new List<string>();
        var counts = new Dictionary<(string Path, string Reason), int>();
        foreach (var (relativePath, lines) in files)
        {
            var path = relativePath.Replace('\\', '/');
            var source = CSharpSourceLexer.Lex(string.Join('\n', lines));

            foreach (Match ado in RawAdoNet.Matches(source.Code))
            {
                violations.Add($"{path}:{source.LineOf(ado.Index) + 1}: raw ADO.NET (`{ado.Value.Trim()}`) has no exemption; use EF");
            }

            var markers = source.Comments
                .Select(comment => (Match: Marker.Match(comment.Text), Line: source.LineOf(comment.Start)))
                .Where(marker => marker.Match.Success)
                .ToList();
            var claimed = new bool[markers.Count];

            foreach (Match call in RawSqlCall.Matches(source.Code))
            {
                var where = $"{path}:{source.LineOf(call.Index) + 1}";
                var statementStart = StatementStart(source.Code, call.Index);
                var statementEnd = source.Code.IndexOf(';', call.Index) is var semicolon and >= 0 ? semicolon : source.Code.Length;
                var top = TopOfMarkerRegion(source, statementStart);
                var callLine = source.LineOf(call.Index);
                var index = -1;
                for (var m = 0; m < markers.Count && index < 0; m++)
                {
                    if (!claimed[m] && markers[m].Line >= top && markers[m].Line <= callLine)
                    {
                        index = m;
                    }
                }

                if (index < 0)
                {
                    violations.Add($"{where}: raw SQL (`{call.Value}`) with no `// raw-sql-exempt(<Reason>): <why>` marker of its own");
                    continue;
                }

                claimed[index] = true;
                var reason = markers[index].Match.Groups["reason"].Value;
                var justification = markers[index].Match.Groups["justification"].Value.Trim();
                var problem = !Reasons.ContainsKey(reason)
                    ? $"raw-sql-exempt({reason}) is not in the vocabulary [{string.Join(", ", Reasons.Keys)}]"
                    : justification.Length < 20
                        ? $"raw-sql-exempt({reason}) carries no written justification"
                        : reason == ExerciseFilteredComposable
                            ? CheckComposable(source, call, statementStart, statementEnd)
                            : CheckNoTableAccess(source, call);
                if (problem is not null)
                {
                    violations.Add($"{where}: {problem}");
                    continue;
                }

                counts[(path, reason)] = counts.GetValueOrDefault((path, reason)) + 1;
            }

            var holdsComposable = counts.ContainsKey((path, ExerciseFilteredComposable))
                || inventory.Any(entry => entry.Path == path && entry.Reason == ExerciseFilteredComposable);
            if (holdsComposable && source.Code.Contains("IgnoreQueryFilters", StringComparison.Ordinal))
            {
                violations.Add($"{path}: a file holding {ExerciseFilteredComposable} raw SQL may not use IgnoreQueryFilters anywhere");
            }

            for (var m = 0; m < markers.Count; m++)
            {
                if (!claimed[m])
                {
                    violations.Add($"{path}:{markers[m].Line + 1}: a raw-sql-exempt marker that no raw-SQL call claims");
                }
            }
        }

        var pinned = inventory.ToDictionary(entry => (entry.Path, entry.Reason), entry => entry.Count);
        foreach (var key in counts.Keys.Union(pinned.Keys).OrderBy(k => k.Path, StringComparer.Ordinal).ThenBy(k => k.Reason, StringComparer.Ordinal))
        {
            var actual = counts.GetValueOrDefault(key);
            var expected = pinned.GetValueOrDefault(key);
            if (actual != expected)
            {
                violations.Add($"{key.Path}: {actual} accepted raw-SQL call(s) for {key.Reason}, but the pinned inventory says {expected}");
            }
        }

        violations.AddRange(MissingGuards(inventory));
        return violations;
    }

    /// <summary>Every <c>ExerciseFilteredComposable</c> entry must name guard tests that exist as xUnit facts.</summary>
    private static IEnumerable<string> MissingGuards(IReadOnlyList<RawSqlInventoryEntry> inventory)
    {
        foreach (var entry in inventory.Where(entry => entry.Reason == ExerciseFilteredComposable))
        {
            if (entry.Guards.Length == 0)
            {
                yield return $"{entry.Path}: an {ExerciseFilteredComposable} entry must name its ToQueryString guard test(s)";
            }

            var guardClass = entry.GuardClass is null ? null : typeof(RawSqlExemptions).Assembly.GetType(entry.GuardClass);
            var productionClass = System.IO.Path.GetFileNameWithoutExtension(entry.Path);
            if (guardClass is null || !GuardSourceNames(guardClass.Name, productionClass))
            {
                yield return $"{entry.Path}: guard class `{entry.GuardClass}` must exist and its source must use `{productionClass}`";
            }

            foreach (var guard in entry.Guards)
            {
                var method = guardClass?.GetMethod(guard);
                if (method?.GetCustomAttribute<FactAttribute>(inherit: true) is null)
                {
                    yield return $"{entry.Path}: guard test `{guard}` does not exist as an xUnit fact";
                }
            }
        }
    }

    /// <summary>Whether the test source file declaring <paramref name="guardClass"/> names <paramref name="productionClass"/> in code.</summary>
    private static bool GuardSourceNames(string guardClass, string productionClass)
    {
        var declaration = new Regex($@"\bclass\s+{Regex.Escape(guardClass)}\b", RegexOptions.CultureInvariant);
        var uses = new Regex($@"\b{Regex.Escape(productionClass)}\s*\.", RegexOptions.CultureInvariant);
        return TestSources.Value
            .Select(text => CSharpSourceLexer.Lex(text).Code)
            .Any(code => declaration.IsMatch(code) && uses.IsMatch(code));
    }

    private static readonly Lazy<List<string>> TestSources = new(() =>
    {
        var directory = new System.IO.DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !System.IO.File.Exists(System.IO.Path.Combine(directory.FullName, "pulse.slnx")))
        {
            directory = directory.Parent;
        }

        if (directory is null)
        {
            return [];
        }

        return System.IO.Directory.EnumerateFiles(System.IO.Path.Combine(directory.FullName, "src", "Pulse.WebApi.Tests"), "*.cs", System.IO.SearchOption.AllDirectories)
            .Where(path => !path.Replace('\\', '/').Contains("/obj/", StringComparison.Ordinal) && !path.Replace('\\', '/').Contains("/bin/", StringComparison.Ordinal))
            .Select(System.IO.File.ReadAllText)
            .ToList();
    });

    private static string? CheckComposable(LexedSource source, Match call, int statementStart, int statementEnd)
    {
        var method = call.Groups["method"].Value;
        if (method is not ("FromSql" or "FromSqlInterpolated"))
        {
            return $"{ExerciseFilteredComposable} covers only FromSql / FromSqlInterpolated, not {method}";
        }

        var prefix = source.Code[statementStart..call.Index];
        var receiver = Receiver.Match(prefix);
        var scoped = Scoped.Value;
        var ok = receiver.Success
            && (receiver.Groups["type"].Success
                ? scoped.ScopedTypes.Contains(receiver.Groups["type"].Value.Split('.')[^1])
                : scoped.ScopedSets.Contains(receiver.Groups["set"].Value));
        if (!ok)
        {
            return $"{ExerciseFilteredComposable} needs a receiver that is an IExerciseScoped DbSet (`db.<Set>.` or `db.Set<T>()`), found `{prefix.Trim()}`";
        }

        var root = receiver.Groups["root"].Value;
        if (!ContextDeclaration.Matches(source.Code).Any(declaration => declaration.Groups["name"].Value == root))
        {
            return $"{ExerciseFilteredComposable} needs the receiver root `{root}` to be a field or parameter declared as PulseDbContext in this file";
        }

        return source.Code[statementStart..statementEnd].Contains("IgnoreQueryFilters", StringComparison.Ordinal)
            ? $"{ExerciseFilteredComposable} may not be combined with IgnoreQueryFilters"
            : null;
    }

    private static string? CheckNoTableAccess(LexedSource source, Match call)
    {
        if (!NoTableAccessMethods.Contains(call.Groups["method"].Value))
        {
            return $"{NoTableAccess} covers only SqlQuery / ExecuteSql calls, not {call.Groups["method"].Value}";
        }

        var code = source.Code;
        var k = SkipWhitespace(code, call.Index + call.Length);
        if (k < code.Length && code[k] == '<')
        {
            var close = code.IndexOf('>', k);
            k = close < 0 ? code.Length : SkipWhitespace(code, close + 1);
        }

        if (k >= code.Length || code[k] != '(')
        {
            return $"{NoTableAccess}: could not read the SQL argument";
        }

        var argumentStart = k + 1;
        var argumentEnd = argumentStart;
        for (var depth = 0; argumentEnd < code.Length; argumentEnd++)
        {
            var c = code[argumentEnd];
            if (c is '(' or '[' or '{')
            {
                depth++;
            }
            else if (c is ')' or ']' or '}')
            {
                if (depth-- == 0)
                {
                    break;
                }
            }
            else if (c == ',' && depth == 0)
            {
                break;
            }
        }

        var literals = source.Literals.Where(l => l.Start >= argumentStart && l.End <= argumentEnd).ToList();
        if (literals.Count != 1)
        {
            return $"{NoTableAccess}: the SQL argument must be exactly one string literal";
        }

        var literal = literals[0];
        for (var p = argumentStart; p < argumentEnd; p++)
        {
            if ((p < literal.Start || p >= literal.End) && !char.IsWhiteSpace(code[p]))
            {
                return $"{NoTableAccess}: the SQL argument must be a single literal (no concatenation or expression)";
            }
        }

        if (call.Groups["method"].Value.Contains("Raw", StringComparison.Ordinal) && literal.Holes > 0)
        {
            return $"{NoTableAccess}: a *Raw call would inline its interpolation holes; use the parameterized form";
        }

        return CheckLockSql(literal.Content);
    }

    /// <summary>
    /// The <c>NoTableAccess</c> allowlist: no comment markers at all; after normalising, EVERY statement must fully match
    /// one of <see cref="LockStatementShapes"/>, and at least one must be the lock call itself.
    /// </summary>
    private static string? CheckLockSql(string sql)
    {
        if (sql.Contains("--", StringComparison.Ordinal) || sql.Contains("/*", StringComparison.Ordinal))
        {
            return $"{NoTableAccess}: the SQL may not contain a comment (`--` or `/*`)";
        }

        var normalised = Regex.Replace(sql, @"\s+", " ", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Trim();
        normalised = Regex.Replace(normalised, @"\s*=\s*", " = ", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
        normalised = Regex.Replace(normalised, @"\s*,\s*", ", ", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).TrimEnd(';', ' ');
        var statements = normalised.Split(';').Select(statement => statement.Trim()).ToList();
        foreach (var statement in statements)
        {
            if (!LockStatementShapes.Any(shape => shape.IsMatch(statement)))
            {
                return $"{NoTableAccess}: `{statement}` is not an allowed application-lock statement shape";
            }
        }

        return statements.Any(statement => LockCall.IsMatch(statement))
            ? null
            : $"{NoTableAccess}: the SQL must EXEC sp_getapplock or sp_releaseapplock";
    }

    /// <summary>Where the statement holding <paramref name="index"/> starts: after the previous <c>;</c>, <c>{</c> or <c>}</c> in code.</summary>
    private static int StatementStart(string code, int index)
    {
        var k = index - 1;
        while (k >= 0 && code[k] is not (';' or '{' or '}'))
        {
            k--;
        }

        return SkipWhitespace(code, k + 1);
    }

    /// <summary>The first line a marker may sit on: the unbroken run of comment-only lines directly above the statement.</summary>
    private static int TopOfMarkerRegion(LexedSource source, int statementStart)
    {
        var commentLines = source.Comments.Select(c => source.LineOf(c.Start)).ToHashSet();
        var top = source.LineOf(statementStart);
        while (top - 1 >= 0 && string.IsNullOrWhiteSpace(source.CodeLines[top - 1]) && commentLines.Contains(top - 1))
        {
            top--;
        }

        return top;
    }

    private static int SkipWhitespace(string code, int k)
    {
        while (k < code.Length && char.IsWhiteSpace(code[k]))
        {
            k++;
        }

        return k;
    }
}

/// <summary>One pinned inventory entry.</summary>
/// <param name="Path">The exact repository-relative path (forward slashes).</param>
/// <param name="Reason">The reason the calls are accepted under.</param>
/// <param name="Count">How many accepted calls the file holds for that reason.</param>
/// <param name="GuardClass">The full name of the test class holding the guards (null when the reason needs none).</param>
/// <param name="Guards">The guard test methods of <paramref name="GuardClass"/> that keep the justification true.</param>
internal sealed record RawSqlInventoryEntry(string Path, string Reason, int Count, string? GuardClass, string[] Guards);
