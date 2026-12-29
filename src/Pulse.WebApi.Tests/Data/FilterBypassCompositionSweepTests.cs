namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Xunit;

/// <summary>
/// COR-001 / XC-001: EF Core's <c>IgnoreQueryFilters()</c> applies to the WHOLE statement, not to the set it is written on.
/// So <c>IncludingSoftDeleted&lt;T&gt;()</c> (or a bare <c>IgnoreQueryFilters()</c>) used as a subquery, join or union arm
/// silently switches off the central exercise filter of every OTHER table in the query: the evaluator timeline search
/// returned another exercise's news items that way (PR 1055). This sweep flags each production statement that COMPOSES a
/// bypass with another table, or leaves it as an unexecuted query a caller could compose, unless it is in
/// <see cref="Vetted"/>. Source-only (no host, no SQL), so it runs on every machine.
/// </summary>
/// <remarks>
/// <para>
/// <b>When this fails on your change:</b> read the bypassed rows in their own awaited query and pass the ids on (the shape
/// of <c>TimelineService</c>'s outlet match). If the statement really must be composed, give EVERY exercise-scoped table in it
/// an explicit <c>ExerciseId</c> predicate (and <c>DeletedAt == null</c> where deleted rows must stay hidden), then add it here
/// with the reason.
/// </para>
/// <para>
/// <b>Not covered:</b> a single-table <c>IgnoreQueryFilters()</c> with no exercise predicate, and a bypass composed with a query
/// that a helper method returns or a parameter carries. Review still has to catch those. A query held in a local variable is
/// matched by name within the file, so a second local of that name can be flagged for nothing: rename it.
/// </para>
/// </remarks>
public sealed class FilterBypassCompositionSweepTests
{
    private const string OrgJoin = "joined only to Exercises / StaffUsers, which have no global filter and are bound by InOrganization";
    private const string SweepIds = "a trusted background sweep that returns ids only; each exercise is then worked in its own scope";
    private const string OwnFilterOnly = "a single-table query (its exercise predicate is on it), only ever executed on its own";

    /// <summary>Every audited statement: file (under <c>src/Pulse.WebApi</c>), how many it holds, and why it is safe.</summary>
    private static readonly (string Path, int Count, string Why)[] Vetted =
    [
        ("Data/PulseDbContext.cs", 2, "the definition of IncludingSoftDeleted itself (its signature and its body)"),
        ("Features/CadenceLink/CadenceLinkMiddleware.cs", 1, "People has no global filter; the row is found by a unique secret hash"),
        ("Features/CadenceLink/CadenceSignOnService.cs", 1, OrgJoin),
        ("Features/ExerciseLifecycleAdmin/ExerciseListService.cs", 1, OrgJoin),
        ("Features/ExerciseLifecycleAdmin/OrgStaffDirectoryService.cs", 1, OrgJoin),
        ("Features/Identity/Credentials/CredentialTokenService.cs", 1, OrgJoin),
        ("Features/Identity/Credentials/PasswordResetService.Account.cs", 1, OrgJoin),
        ("Features/Identity/Credentials/PasswordResetService.cs", 1, OrgJoin),
        ("Features/Identity/Enrollments/EnrollmentService.cs", 2, OrgJoin),
        ("Features/Identity/Staff/OrgStaffLoginService.cs", 1, OrgJoin),
        ("Features/Identity/Staff/StaffAssignmentService.cs", 1, OrgJoin),
        ("Features/Injects/InjectBurstRunner.cs", 1, SweepIds),
        ("Features/Ops/Bootstrap/BootstrapService.cs", 1, "the account is bound by ExerciseId; its enrollment is created with it, in the same exercise"),
        ("Features/Ops/Bootstrap/ParticipantPersonaBindingService.cs", 1, "the account is bound by ExerciseId; its enrollment is created with it, in the same exercise"),
        ("Features/Org/PeopleDirectory/OrgPeopleService.cs", 1, OrgJoin),
        ("Features/Portal/Seed/FillerSeedService.cs", 1, OwnFilterOnly),
        ("Features/Press/Approval/PressApprovalSettingsService.cs", 1, "the subquery restates ExerciseId and DeletedAt"),
        ("Features/Press/Evaluation/ReleaseEvaluationService.cs", 1, OwnFilterOnly),
        ("Features/Social/PersonaAdmin/PersonaAdminQueries.cs", 1, "separate awaited queries chained with ||, not one composed query"),
        ("Features/Social/PersonaLibrary/PersonaLibraryAccess.cs", 1, OrgJoin),
        ("Features/Weather/Delivery/WeatherAlertReconcileSweeper.cs", 2, SweepIds),
        ("Features/Weather/Kinds/WeatherSupersessionPublishGate.cs", 1, "both sides of the join are IncludingSoftDeleted, so both restate the exercise"),
        ("Features/Weather/Zones/WeatherZoneCatalog.cs", 1, OwnFilterOnly),
        ("Features/WhiteNoise/WhiteNoisePacer.cs", 1, SweepIds),
    ];

    private static readonly Regex Bypass = new(
        @"\bIgnoreQueryFilters\s*\(\s*\)|\bIncludingSoftDeleted\s*<", RegexOptions.CultureInvariant);

    /// <summary>A table reached by the statement: a DbSet property, <c>Set&lt;T&gt;()</c>, the soft-delete reader, or an included navigation.</summary>
    private static readonly Regex Source = new(
        @"\.(?:" + string.Join('|', DbSetNames()) + @")\b|\bIncludingSoftDeleted\s*<|\bSet\s*<|\.(?:Then)?Include\s*\(",
        RegexOptions.CultureInvariant);

    /// <summary>A call that runs the query here (every EF Core async operator, and the synchronous ones production could use).</summary>
    private static readonly Regex Executes = new(
        @"\b(?:\w+Async|ToList|ToArray|ToDictionary|ExecuteUpdate|ExecuteDelete)\s*(?:<[^<>]*>)?\s*\(", RegexOptions.CultureInvariant);

    /// <summary>A local holding a value: its name, and the expression assigned to it.</summary>
    private static readonly Regex Local = new(
        @"\b(?:var|IQueryable<[^;=]*>)\s+(?<name>\w+)\s*=(?!=)(?<value>[^;]*);", RegexOptions.CultureInvariant);

    [Fact]
    public void EveryFilterBypassComposedWithAnotherQuery_IsVetted()
    {
        var found = ProductionSource()
            .SelectMany(file => ComposedBypasses(file.Text).Select(line => (file.Path, Line: line)))
            .ToLookup(site => site.Path, site => site.Line, StringComparer.Ordinal);
        var vetted = Vetted.ToDictionary(entry => entry.Path, entry => entry.Count, StringComparer.Ordinal);

        var problems = found.Select(group => group.Key).Union(vetted.Keys, StringComparer.Ordinal)
            .Where(path => found[path].Count() != vetted.GetValueOrDefault(path))
            .Select(path => $"{path}: vetted {vetted.GetValueOrDefault(path)}, found {found[path].Count()} (line {string.Join(", ", found[path])})")
            .ToList();

        problems.Should().BeEmpty(
            "IgnoreQueryFilters (and so IncludingSoftDeleted) switches off the exercise filter of the WHOLE statement, so composing "
            + "it with another table can return another exercise's rows (COR-001). Read the bypassed rows in their own awaited "
            + "query, or see this class's remarks for how to vet the statement: " + string.Join(" | ", problems));
    }

    [Theory]
    [InlineData("var x = await _db.IncludingSoftDeleted<Outlet>().Where(o => o.Name == q).ToListAsync(ct);", false)]
    [InlineData("var x = await _db.Personas.IgnoreQueryFilters().FirstOrDefaultAsync(p => p.ExerciseId == id, ct);", false)]
    [InlineData("var x = await _db.ContentItems.Where(i => _db.IncludingSoftDeleted<Outlet>().Any(o => o.Id == i.OutletId)).ToListAsync(ct);", true)]
    [InlineData("var x = await _db.IncludingSoftDeleted<Outlet>()\n  .Where(o => _db.ContentItems.Any(i => i.OutletId == o.Id))\n  .ToListAsync(ct);", true)]
    [InlineData("var x = await _db.Accounts.IgnoreQueryFilters().Include(a => a.Enrollment).FirstOrDefaultAsync(ct);", true)]
    [InlineData("var ids = _db.ContentItems.Select(i => i.OutletId);\nvar x = await _db.IncludingSoftDeleted<Outlet>().Where(o => ids.Contains(o.Id)).ToListAsync(ct);", true)]
    [InlineData("var ids = await _db.ContentItems.Select(i => i.OutletId).ToListAsync(ct);\nvar x = await _db.IncludingSoftDeleted<Outlet>().Where(o => ids.Contains(o.Id)).ToListAsync(ct);", false)]
    [InlineData("var outlets = _db.IncludingSoftDeleted<Outlet>().Select(o => o.Id);", true)]
    [InlineData("// _db.ContentItems with IncludingSoftDeleted<Outlet>()\nvar x = 1;", false)]
    public void TheSweep_SeesAComposedOrUnexecutedBypass_AndNotAStandaloneOne(string code, bool flagged) =>
        ComposedBypasses(code).Any().Should().Be(flagged);

    /// <summary>The 1-based line of each statement in <paramref name="text"/> that composes a bypass, or leaves it unexecuted.</summary>
    private static List<int> ComposedBypasses(string text)
    {
        var code = Regex.Replace(text, @"//[^\r\n]*", string.Empty, RegexOptions.CultureInvariant);
        var heldQueries = Local.Matches(code)
            .Where(local => Source.IsMatch(local.Groups["value"].Value) && !Executes.IsMatch(local.Groups["value"].Value))
            .Select(local => local.Groups["name"].Value)
            .ToHashSet(StringComparer.Ordinal);
        var lines = new List<int>();
        var statementEnd = -1;
        foreach (Match bypass in Bypass.Matches(code))
        {
            if (bypass.Index < statementEnd)
            {
                continue; // the same statement, already judged.
            }

            var start = code.LastIndexOf(';', bypass.Index) + 1;
            var end = code.IndexOf(';', bypass.Index);
            statementEnd = end < 0 ? code.Length : end;
            var statement = code[start..statementEnd];
            if (Source.Matches(statement).Count > 1
                || !Executes.IsMatch(code[bypass.Index..statementEnd])
                || Regex.Matches(statement, @"(?<!\.)\b\w+\b", RegexOptions.CultureInvariant).Any(word => heldQueries.Contains(word.Value)))
            {
                lines.Add(code[..bypass.Index].Count(c => c == '\n') + 1);
            }
        }

        return lines;
    }

    private static IEnumerable<string> DbSetNames() => typeof(PulseDbContext).GetProperties()
        .Where(property => property.PropertyType.IsGenericType && property.PropertyType.GetGenericTypeDefinition() == typeof(DbSet<>))
        .Select(property => property.Name);

    private static List<(string Path, string Text)> ProductionSource()
    {
        var root = new DirectoryInfo(AppContext.BaseDirectory);
        while (root is not null && !File.Exists(Path.Combine(root.FullName, "pulse.slnx")))
        {
            root = root.Parent;
        }

        root.Should().NotBeNull("the sweep reads the production source, found from pulse.slnx");
        var tree = Path.Combine(root!.FullName, "src", "Pulse.WebApi");
        return Directory.EnumerateFiles(tree, "*.cs", SearchOption.AllDirectories)
            .Select(path => (Path: Path.GetRelativePath(tree, path).Replace('\\', '/'), Full: path))
            .Where(file => !file.Path.Split('/').Any(segment => segment is "obj" or "bin" or "Migrations"))
            .Select(file => (file.Path, File.ReadAllText(file.Full)))
            .ToList();
    }
}
