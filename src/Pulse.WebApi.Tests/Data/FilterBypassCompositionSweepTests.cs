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
/// <b>Not covered:</b> a single-table <c>IgnoreQueryFilters()</c> with no exercise predicate; a bypass composed with a query that
/// a helper method returns or a parameter carries (<c>ReleaseEvaluationService.Releases()</c>, say); a predicate removed from a
/// vetted statement, or another use of a table it already names. Locals are followed by simple text rules, so an assignment
/// without braces, in one branch of an <c>if</c>, or inside a <c>using</c> block can be missed. Review still has to catch those.
/// </para>
/// <para>
/// <b>False alarms:</b> this reads text up to the next <c>;</c>, so it can flag a bypass in an <c>if</c> or <c>foreach</c> header
/// together with the block's first statement: await the bypass into a local of its own first. It can also flag in-memory data
/// whose property is named like a DbSet (<c>request.Posts</c>), even through a local: vet that as "not one composed query".
/// </para>
/// </remarks>
public sealed class FilterBypassCompositionSweepTests
{
    private const string OrgJoin = "joined only to Exercises / StaffUsers, which have no global filter and are bound by InOrganization";
    private const string SweepIds = "a trusted background sweep that returns ids only; each exercise is then worked in its own scope";
    private const string OneTable = "a single-table query that carries its own exercise predicate and is only ever run on its own";
    private const string OwnEnrollment = "the account is bound by ExerciseId, and its enrollment is created with it in the same exercise";

    /// <summary>
    /// Every audited statement: file (under <c>src/Pulse.WebApi</c>), the tables it names (so a table added to a vetted statement
    /// fails too), and why it is safe.
    /// </summary>
    private static readonly (string Path, string Tables, string Why)[] Vetted =
    [
        ("Data/PulseDbContext.cs", "TEntity", "the definition of IncludingSoftDeleted: its signature"),
        ("Data/PulseDbContext.cs", "TEntity", "the definition of IncludingSoftDeleted: its body, which restates the exercise"),
        ("Features/CadenceLink/CadenceLinkMiddleware.cs", "CadenceLinkKeys+People", "People has no global filter; the key row is found by a unique secret hash"),
        ("Features/CadenceLink/CadenceSignOnService.cs", "Enrollments+StaffUsers", OrgJoin),
        ("Features/DirectMessages/Staff/StaffDmSendService.cs", "DmConversations+DmMessage", "the conversation subquery restates ExerciseId"),
        ("Features/ExerciseLifecycleAdmin/ExerciseCopier.cs", "TEntity", "the reader of one table of the copied exercise: it restates ExerciseId, and each caller runs it on its own"),
        ("Features/ExerciseLifecycleAdmin/ExerciseListService.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/ExerciseLifecycleAdmin/ExerciseResetter.cs", "TEntity", "the reader of one table of the exercise being reset: it restates ExerciseId, and each caller runs it on its own"),
        ("Features/ExerciseLifecycleAdmin/ExerciseRowSet.cs", "Accounts+CredentialTokens", "the accounts subquery restates ExerciseId, and nothing else is read"),
        ("Features/ExerciseLifecycleAdmin/ExerciseRowSet.cs", "TEntity", "one table of the exercise being deleted or reset: it restates ExerciseId, and only that table is read"),
        ("Features/ExerciseLifecycleAdmin/ExerciseRowSet.cs", "TEntity", "one table of the exercise being deleted or reset: it restates ExerciseId, and only that table is read"),
        ("Features/ExerciseLifecycleAdmin/OrgStaffDirectoryService.cs", "Enrollments+Exercises+StaffUsers", OrgJoin),
        ("Features/Identity/Credentials/CredentialTokenService.cs", "Accounts+Exercises", OrgJoin),
        ("Features/Identity/Credentials/PasswordResetService.Account.cs", "Accounts+Exercises", OrgJoin),
        ("Features/Identity/Credentials/PasswordResetService.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/Identity/Enrollments/EnrollmentService.cs", "Enrollments", "held in a local, used only by the organization-bound join below it"),
        ("Features/Identity/Enrollments/EnrollmentService.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/Identity/Enrollments/EnrollmentService.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/Identity/Staff/OrgStaffLoginService.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/Identity/Staff/StaffAssignmentService.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/Injects/InjectBurstRunner.cs", "Exercises+InjectItems", SweepIds),
        ("Features/Ops/Bootstrap/BootstrapService.cs", "Accounts+Enrollment+Include", OwnEnrollment),
        ("Features/Ops/Bootstrap/ParticipantPersonaBindingService.cs", "Accounts+Enrollment+Include", OwnEnrollment),
        ("Features/Org/PeopleDirectory/OrgPeopleService.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/Portal/Seed/FillerSeedService.cs", "ContentItem", OneTable),
        ("Features/Press/Approval/PressApprovalSettingsService.cs", "PressReleaseEvent+PressReleaseEvents", "the subquery restates ExerciseId and DeletedAt"),
        ("Features/Press/Evaluation/ReleaseEvaluationService.cs", "ContentItem", OneTable),
        ("Features/Social/PersonaAdmin/PersonaAdminQueries.cs", "ContentItem+Enrollments+Follows+InjectItemPosts+NoisePosts+Outlet+Personas+PostReactions+Posts+Sessions", "separate awaited queries chained with ||, not one composed query (composition inside it is not checked)"),
        ("Features/Social/PersonaLibrary/PersonaLibraryAccess.cs", "Enrollments+Exercises", OrgJoin),
        ("Features/Weather/Delivery/WeatherAlertReconcileSweeper.cs", "ContentItems", SweepIds),
        ("Features/Weather/Delivery/WeatherAlertReconcileSweeper.cs", "ChannelAlerts", SweepIds),
        ("Features/Weather/Delivery/WeatherAlertReconcileSweeper.cs", "ChannelAlerts+ContentItems", SweepIds),
        ("Features/Weather/Kinds/WeatherSupersessionPublishGate.cs", "ContentItem+Outlet", "both sides of the join are IncludingSoftDeleted, so both restate the exercise"),
        ("Features/Weather/Zones/WeatherZoneCatalog.cs", "WeatherZone+WeatherZones", "either the bypassed set or the filtered one, never both in one query"),
        ("Features/Weather/Zones/WeatherZoneCatalog.cs", "WeatherZone+WeatherZones", "the lookup that runs that one set on its own"),
        ("Features/WhiteNoise/WhiteNoisePacer.cs", "Exercises+NoisePosts", SweepIds),
    ];

    private static readonly Regex Bypass = new(
        @"\bIgnoreQueryFilters\s*\(|\bIncludingSoftDeleted\s*<", RegexOptions.CultureInvariant);

    /// <summary>
    /// A table the statement names: a DbSet property, <c>Set&lt;T&gt;()</c>, the soft-delete reader, an <c>Include</c>, or the
    /// <c>Account.Enrollment</c> navigation (the one navigation between exercise-scoped tables not named like a DbSet).
    /// </summary>
    private static readonly Regex Source = new(
        @"\.(?<table>" + string.Join('|', DbSetNames()) + @"|Enrollment)\b|\b(?:IncludingSoftDeleted|Set)\s*<\s*(?<table>\w+)|\.(?<table>(?:Then)?Include)\s*\(",
        RegexOptions.CultureInvariant);

    /// <summary>A call that runs the query here. Production runs queries asynchronously; a synchronous one is flagged.</summary>
    private static readonly Regex Executes = new(@"\b\w+Async\s*(?:<[^<>]*>)?\s*\(", RegexOptions.CultureInvariant);

    /// <summary>A local being declared or assigned (not a property in an object initializer); <c>name</c> is the local.</summary>
    private static readonly Regex Assignment = new(
        @"(?:\b(?:var|\w*Queryable<[^=]*>)\s+|(?:^|(?<!\bnew\b[^;{}]*)[{}])\s*)(?<name>\w+)\s*=(?![=>])", RegexOptions.CultureInvariant);

    /// <summary>The start of a type member.</summary>
    private static readonly Regex Member = new(@"\b(?:public|private|protected|internal)\s", RegexOptions.CultureInvariant);

    /// <summary>An identifier that is not a member access, so it can be a local.</summary>
    private static readonly Regex Word = new(@"(?<![.\w])[A-Za-z_]\w*", RegexOptions.CultureInvariant);

    [Fact]
    public void EveryFilterBypassComposedWithAnotherQuery_IsVetted()
    {
        var found = ProductionSource()
            .SelectMany(file => ComposedBypasses(file.Text).Select(site => (Key: $"{file.Path}: {site.Tables}", site.Line)))
            .ToLookup(site => site.Key, site => site.Line, StringComparer.Ordinal);
        var vetted = Vetted.ToLookup(entry => $"{entry.Path}: {entry.Tables}", StringComparer.Ordinal);

        var problems = found.Select(group => group.Key).Union(vetted.Select(group => group.Key), StringComparer.Ordinal)
            .Where(key => found[key].Count() != vetted[key].Count())
            .Select(key => $"{key} (vetted {vetted[key].Count()}, found {found[key].Count()} at line {string.Join(", ", found[key])})")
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
    [InlineData("var x = await _db.Accounts.IgnoreQueryFilters().Select(a => a.Enrollment.PersonaId).ToListAsync(ct);", true)]
    [InlineData("var a = _db.ContentItems.Where(i => w.ToList().Contains(i.Id));\nvar b = a.Select(i => i.OutletId);\nvar x = await _db.IncludingSoftDeleted<Outlet>().Where(o => b.Contains(o.Id)).ToListAsync(ct);", true)]
    [InlineData("IQueryable<Guid> ids;\nids = _db.ContentItems.Select(i => i.OutletId);\nvar x = await _db.IncludingSoftDeleted<Outlet>().Where(o => ids.Contains(o.Id)).ToListAsync(ct);", true)]
    [InlineData("_db.PostEdits.Add(new PostEdit { Id = a });\nvar x = await _db.IncludingSoftDeleted<Outlet>().Select(o => new Row { Name = o.Name, Id = o.Id }).ToListAsync(ct);", false)]
    [InlineData("// _db.ContentItems with IncludingSoftDeleted<Outlet>()\nvar x = 1;", false)]
    public void TheSweep_SeesAComposedOrUnexecutedBypass_AndNotAStandaloneOne(string code, bool flagged) =>
        ComposedBypasses(code).Any().Should().Be(flagged);

    [Fact]
    public void TheSweep_NamesEveryTable_IncludingThoseOfABypassHeldInALocal() =>
        ComposedBypasses("var deleted = _db.IncludingSoftDeleted<Outlet>().Select(o => o.Id);\n"
                + "var x = await _db.ContentItems.Where(i => deleted.Contains(i.OutletId)).ToListAsync(ct);")
            .Should().Equal((1, "Outlet"), (2, "ContentItems+Outlet"));

    /// <summary>
    /// The 1-based line, and the tables, of each statement in <paramref name="text"/> that composes a bypass or leaves it
    /// unexecuted. Statements are read in order, so a local means what it was last assigned.
    /// </summary>
    private static List<(int Line, string Tables)> ComposedBypasses(string text)
    {
        var code = Regex.Replace(text, @"(?<!:)//[^\r\n]*", string.Empty, RegexOptions.CultureInvariant);
        var held = new Dictionary<string, (string[] Tables, bool Bypassed)>(StringComparer.Ordinal);
        var sites = new List<(int Line, string Tables)>();
        for (int start = 0, end; start < code.Length; start = end + 1)
        {
            end = code.IndexOf(';', start);
            end = end < 0 ? code.Length : end;
            var statement = code[start..end];
            if (Member.IsMatch(statement))
            {
                held.Clear(); // a new member: the previous one's locals are gone.
            }

            var target = Assignment.Match(statement).Groups["name"];

            var bypass = Bypass.Match(statement);
            var bypassAt = bypass.Success ? bypass.Index : -1;
            var tables = Source.Matches(statement).Select(source => source.Groups["table"].Value).ToList();
            foreach (var word in Word.Matches(statement).Where(word => !target.Success || word.Index != target.Index))
            {
                if (held.TryGetValue(word.Value, out var query))
                {
                    tables.AddRange(query.Tables);
                    bypassAt = bypassAt < 0 && query.Bypassed ? word.Index : bypassAt;
                }
            }

            if (bypassAt >= 0 && (tables.Count > 1 || !Executes.IsMatch(statement[bypassAt..])))
            {
                var names = string.Join('+', tables.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal));
                sites.Add((code[..(start + bypassAt)].Count(c => c == '\n') + 1, names));
            }

            if (target.Success)
            {
                held.Remove(target.Value);
                if (tables.Count > 0 && !Executes.IsMatch(statement[target.Index..]))
                {
                    held[target.Value] = ([.. tables], bypassAt >= 0);
                }
            }
        }

        return sites;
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
